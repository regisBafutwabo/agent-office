// Who may talk to the office. Two per-user secrets live in the data folder, readable only by their owner:
//   ui-token    the office page's key: read state, see code, answer permission requests (Authorization: Bearer …)
//   hook-token  the hooks' key, kept as a curl header line: report events and ask for permission, nothing else
// The desktop app and this bridge share both files, so hooks and open pages work with whichever is running.
// Requests must also name this office in Host (an IP address, localhost, a name you allowed, or its public address),
// so a web page that rebinds its own domain to 127.0.0.1 can't reach it, and browsers' Origin must be the office itself.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const SUPPORT = { darwin: 'Library/Application Support/Agent Office', win32: 'AppData/Roaming/Agent Office', linux: '.config/agent-office' };
export const dataDir = (home = os.homedir()) => process.env.AGENT_OFFICE_DATA || path.join(home, SUPPORT[process.platform] || SUPPORT.linux);

export const HOOK_HEADER = 'X-Agent-Office-Token';
export const WS_PROTOCOL = 'agent-office';
const WS_TOKEN = 'agent-office.token.';
const TOKEN = /^[0-9a-f]{64}$/;

const formats = {
  'ui-token': { write: t => `${t}\n`, read: s => s.trim() },
  'hook-token': { write: t => `${HOOK_HEADER}: ${t}\n`, read: s => s.trim().replace(new RegExp(`^${HOOK_HEADER}:\\s*`, 'i'), '') },
};

// The secret in <dir>/<name>, created on first use. Only its owner may read it; looser permissions are tightened.
export function secret(name, dir = dataDir()) {
  const { write, read } = formats[name], file = path.join(dir, name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      try {
        const st = fs.fstatSync(fd);
        if (process.platform !== 'win32' && st.uid !== process.getuid()) throw new Error(`${file} belongs to another user`);
        if (process.platform !== 'win32' && st.mode & 0o077) fs.fchmodSync(fd, 0o600);
        const token = read(fs.readFileSync(fd, 'utf8'));
        if (TOKEN.test(token)) return token;
      } finally { fs.closeSync(fd); }
      fs.rmSync(file, { force: true });                         // unreadable or not one of ours: replace it
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    const token = crypto.randomBytes(32).toString('hex');
    try {
      const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
      try { fs.writeFileSync(fd, write(token)); } finally { fs.closeSync(fd); }
      return token;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;                     // the other server made it first: read theirs
    }
  }
  throw new Error(`Could not create ${file}`);
}
export const credentials = (dir = dataDir()) => ({ ui: secret('ui-token', dir), hook: secret('hook-token', dir) });

// One-time codes that trade for the page's key at POST /api/login. Whichever office holds the port must redeem them,
// so they live in the data folder, not in one process: <folder>/<sha256 of the code>, an empty file made 0600 in a
// folder kept 0700. Redeeming deletes the file, and only one deletion can succeed, so a code works once, and only
// for its life after the file's modification time. desktop/src-tauri/src/auth.rs writes the same files.
//   login  the desktop app's "Open in browser" link. That link passes through `open`'s command line, which other users
//          can read, so it carries a code instead of the key: 64 hex characters, for a minute.
//   pair   a phone, tablet or TV that signs in through the tunnel: 8 characters a person reads on this Mac and types,
//          shown as ABCD-EFGH, from letters and digits nobody mixes up, for 5 minutes. Any case, dash or not.
const PAIR_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', PAIR_CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;
export const CODES = {
  login: { folder: 'login-codes', lifeMs: 60_000, make: () => crypto.randomBytes(32).toString('hex'), read: c => TOKEN.test(c) ? c : null },
  pair: { folder: 'pair-codes', lifeMs: 5 * 60_000, make: () => Array.from({ length: 8 }, () => PAIR_ALPHABET[crypto.randomInt(PAIR_ALPHABET.length)]).join(''),
    read: c => { const s = c.replace(/[\s-]/g, '').toUpperCase(); return PAIR_CODE.test(s) ? s : null; } },
};
const ownedByMe = st => process.platform === 'win32' || st.uid === process.getuid();
export const codeFile = (kind, code, dir = dataDir()) => path.join(dir, CODES[kind].folder, crypto.createHash('sha256').update(code).digest('hex'));
function codesDir(kind, dir) {
  const d = path.join(dir, CODES[kind].folder);
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(d);
  if (!st.isDirectory() || !ownedByMe(st)) throw new Error(`${d} is not this user's folder`);
  if (process.platform !== 'win32' && st.mode & 0o077) fs.chmodSync(d, 0o700);
  return d;
}
// Removes the codes of this kind that are older than `ageMs`: all of them by default.
export function forgetCodes(kind, dir = dataDir(), ageMs = -Infinity) {
  const d = codesDir(kind, dir), now = Date.now();
  for (const name of fs.readdirSync(d)) {
    try { if (now - fs.lstatSync(path.join(d, name)).mtimeMs > ageMs) fs.rmSync(path.join(d, name), { force: true }); } catch {}
  }
}
export function issueCode(kind, dir = dataDir()) {
  forgetCodes(kind, dir, CODES[kind].lifeMs);                    // forget codes nobody used
  const code = CODES[kind].make();
  fs.closeSync(fs.openSync(codeFile(kind, code, dir), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600));
  return code;
}
// Wrong pairing codes typed at /api/login, counted for each client (pairingClient). Five from one client within a
// code's life make that client wait a minute (429), so a stranger who guesses can't lock out the device a person is
// signing in, or this computer. The codes are kept, so a guesser can't wipe the one a person is about to type. Only
// well-formed pairing codes count: a garbled request or a launch code says nothing about guessing.
// A guesser with many internet addresses gets 5 tries from each, so wrong codes from every client through the tunnel
// count together too: 50 of them pause pairing through the tunnel for a minute. That is about 50 guesses a minute at
// most, however many addresses they have: against 31^8 codes that each live 5 minutes, about one chance in three
// billion for each code. It is high enough that one guesser can't set it off alone, and it never pauses this
// computer. Clients are forgotten once they have nothing left to count; at most `maxClients` are kept, and the one
// heard from longest ago goes first, so a flood of addresses can't fill the memory. Kept in memory, which is enough:
// only the office holding the port sees the guesses, and resetting the count means restarting the office on this
// computer. desktop/src-tauri/src/auth.rs counts the same.
export function wrongCodes({ limit = 5, tunnelLimit = 50, windowMs = CODES.pair.lifeMs, pauseMs = 60_000, maxClients = 1024 } = {}) {
  const clients = new Map(), tunnel = { times: [], until: 0 };      // clients: in the order they were last heard from
  const isTunnel = client => client.startsWith('tunnel');
  // Counts one in `b`; true when that starts a pause, and the count starts over.
  const count = (b, max, now) => {
    b.times = [...b.times.filter(t => now - t < windowMs), now];
    if (b.times.length < max) return false;
    b.times = []; b.until = now + pauseMs;
    return true;
  };
  const idle = (b, now) => b.until <= now && b.times.every(t => now - t >= windowMs);
  return {
    pauseMs, tunnelLimit,
    // How long until `client` may type a pairing code again, in milliseconds; 0 when it may now.
    paused: (client, now = Date.now()) => Math.max(0, (clients.get(client)?.until ?? 0) - now, isTunnel(client) ? tunnel.until - now : 0),
    // Counts one wrong pairing code from `client`. 'tunnel' when that pauses every client through the tunnel,
    // 'client' when it pauses this client, else null.
    add(client, now = Date.now()) {
      let b = clients.get(client);
      clients.delete(client);
      if (!b) {
        if (clients.size >= maxClients) for (const [k, old] of clients) if (idle(old, now)) clients.delete(k);
        while (clients.size >= maxClients) clients.delete(clients.keys().next().value);
        b = { times: [], until: 0 };
      }
      clients.set(client, b);
      const mine = count(b, limit, now), all = isTunnel(client) && count(tunnel, tunnelLimit, now);
      return all ? 'tunnel' : mine ? 'client' : null;
    },
    size: () => clients.size,
  };
}
// Who typed a pairing code, for wrongCodes: this computer, or a visitor through the tunnel, told apart by the address
// Cloudflare puts in Cf-Connecting-IP. Only the tunnel reaches the public address (the office listens on this computer
// only), and Cloudflare sets that header itself. Without it, or with something that isn't an address, visitors share
// one count.
export function pairingClient(via, headers) {
  if (via === 'local') return 'local';
  const ip = String(headers['cf-connecting-ip'] ?? '').trim().toLowerCase();
  return /^[0-9a-f:.]{2,45}$/.test(ip) ? `tunnel:${ip}` : 'tunnel';
}
// The kind of code `given` looks like, without touching any file, so a caller can refuse a kind before using it up.
export const codeKind = given => typeof given === 'string' && Object.keys(CODES).find(kind => CODES[kind].read(given)) || null;
// The kind of code this was, once; null for anything else.
export function redeemCode(given, dir = dataDir(), now = Date.now()) {
  if (typeof given !== 'string') return null;
  for (const [kind, { read, lifeMs }] of Object.entries(CODES)) {
    const code = read(given);
    if (!code) continue;
    let file, st;
    try { codesDir(kind, dir); file = codeFile(kind, code, dir); st = fs.lstatSync(file); } catch { return null; }
    try { fs.unlinkSync(file); } catch { return null; }          // someone else redeemed it first
    const age = now - st.mtimeMs;
    return st.isFile() && ownedByMe(st) && age >= -5_000 && age < lifeMs ? kind : null;
  }
  return null;
}

export function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// "localhost:4747", "127.0.0.1:4747", "[::1]:4747", a LAN address, or a name listed in `extra`, on this port.
// A rebinding attack needs its own domain name in Host, so IP literals and localhost are safe to accept.
export function hostOk(host, port, extra = []) {
  if (typeof host !== 'string') return false;
  const m = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(host);
  if (!m) return false;
  const name = m[1].toLowerCase(), p = m[2] ? Number(m[2]) : 80;
  if (p !== port) return false;
  return name === 'localhost' || net.isIPv4(name) || (name.startsWith('[') && net.isIPv6(name.slice(1, -1))) || extra.includes(name);
}
// Browsers name the page in Origin; it must be this office, as the page itself addressed it. Hooks send none.
export const originOk = (origin, host) => origin === undefined || (typeof host === 'string' && String(origin).toLowerCase() === `http://${host.toLowerCase()}`);

// The office's address on the internet, when a tunnel such as Cloudflare's forwards it here (docs/remote-access.md):
// AGENT_OFFICE_PUBLIC_URL, else the public-url file the office page saves. The tunnel connects from this computer, so
// only Host and Origin tell its requests apart. https only: the page's key travels with every request, so it must
// cross the internet encrypted. desktop/src-tauri/src/auth.rs reads and writes the same file.
const PUBLIC_URL_FILE = 'public-url', PUBLIC_URL = /^https:\/\/([a-z0-9][a-z0-9.-]*)(?::(\d{1,5}))?\/?$/i;
export function parsePublicUrl(text) {
  const m = PUBLIC_URL.exec(String(text ?? '').trim()), port = m && m[2] ? Number(m[2]) : 443;
  if (!m || port < 1 || port > 65535) return null;
  const host = m[1].toLowerCase() + (port === 443 ? '' : `:${port}`);
  return { origin: `https://${host}`, host };
}
// `local(host)` says whether the office already answers that Host as this computer (hostOk). Such an address is
// ignored: a visitor through the tunnel would pass for you, and reach what only this computer may.
let ignored = '';
const ignore = why => { if (why !== ignored) { ignored = why; console.error(`[office] Ignored ${why}`); } };   // said once, not on every request
export function publicUrl(dir = dataDir(), local = () => false) {
  let raw = process.env.AGENT_OFFICE_PUBLIC_URL || '';
  if (!raw) try { raw = readOwnFile(path.join(dir, PUBLIC_URL_FILE)); } catch (err) {
    if (err.code !== 'ENOENT') ignore(`the file ${path.join(dir, PUBLIC_URL_FILE)}: it must be a plain file of yours, not a link. Save the address again from Connect a device.`);
  }
  const url = parsePublicUrl(raw), mine = !!url && local(url.host);
  if (mine) ignore(`the public address "${raw.trim()}": the office already answers it as this computer, so a visitor through the tunnel would pass for you. Use the address of your tunnel, such as https://office.example.com.`);
  else if (!url && raw.trim()) ignore(`the public address "${raw.trim()}": it must look like https://office.example.com. The office's key must not cross the internet unencrypted.`);
  return mine ? null : url;
}
// Only a plain file of this user's: never through a link someone left in its place, and never another user's file.
function readOwnFile(file) {
  const st = fs.lstatSync(file);
  if (!st.isFile() || !ownedByMe(st)) throw Object.assign(new Error(`${file} is not this user's plain file`), { code: 'EPERM' });
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    if (!fs.fstatSync(fd).isFile()) throw Object.assign(new Error(`${file} is not a plain file`), { code: 'EPERM' });
    return fs.readFileSync(fd, 'utf8');
  } finally { fs.closeSync(fd); }
}
// Written to a new private file, then renamed into place: a link left at the name is replaced, never written through,
// and a reader never sees half an address.
export function savePublicUrl(text, dir = dataDir()) {
  const url = parsePublicUrl(text), file = path.join(dir, PUBLIC_URL_FILE), temp = path.join(dir, `.${PUBLIC_URL_FILE}-${crypto.randomBytes(6).toString('hex')}`);
  if (!url) return null;
  try {
    const fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    try { fs.writeFileSync(fd, `${url.origin}\n`); } finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
  } catch (err) { fs.rmSync(temp, { force: true }); throw err; }
  return url;
}
// A request through the tunnel names the public address in Host, and a browser's Origin is that address too.
export const publicOk = (host, origin, url) => !!url && typeof host === 'string' && host.toLowerCase() === url.host
  && (origin === undefined || String(origin).toLowerCase() === url.origin);
// Whether the visitor reached Cloudflare over https. Cloudflare's edge sets X-Forwarded-Proto ("the protocol a visitor
// used to connect to Cloudflare", replacing any value the client sent) and Cf-Visitor ({"scheme":"https"}), and
// cloudflared passes both on unchanged. Without "Always Use HTTPS" a visitor can come in over plain http, and the key
// and pairing codes would cross the internet readable. wss is encrypted too, in case a WebSocket upgrade is named so.
const encrypted = s => typeof s === 'string' && ['https', 'wss'].includes(s.trim().toLowerCase());
export function visitorHttps(headers) {
  if (encrypted(headers['x-forwarded-proto'])) return true;
  try { return encrypted(JSON.parse(headers['cf-visitor'])?.scheme); } catch { return false; }
}

export const bearer = req => /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '')?.[1];
export const hookToken = req => req.headers[HOOK_HEADER.toLowerCase()];
// Browsers can't set headers on a WebSocket, so the page offers its key as a second subprotocol.
export function wsToken(req) {
  const offered = String(req.headers['sec-websocket-protocol'] || '').split(',').map(s => s.trim());
  return offered.find(p => p.startsWith(WS_TOKEN))?.slice(WS_TOKEN.length);
}

// The page's own inline scripts, by hash, for its Content-Security-Policy: what sits between each bare <script> and
// the next </script>. A tag with attributes, such as <script src=…>, loads a file and has nothing to hash.
// desktop/src-tauri/src/server.rs reads the page the same way.
export function inlineScriptHashes(html) {
  const hashes = [];
  for (let at = html.indexOf('<script>'); at !== -1; at = html.indexOf('<script>', at)) {
    const end = html.indexOf('</script>', at + 8);
    if (end === -1) break;
    hashes.push(`'sha256-${crypto.createHash('sha256').update(html.slice(at + 8, end)).digest('base64')}'`);
    at = end;
  }
  return hashes;
}
