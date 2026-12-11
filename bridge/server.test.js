// The bridge as a separate process with its own HOME, data folder, packs and port: who may read it, who may
// answer for you, and that no request can stop it. Never touches a running office.
import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { issueCode, codeFile } from './auth.js';

const SERVER = fileURLToPath(new URL('./server.js', import.meta.url));
let root, data, port, child, ui, hook, repo, outside, started, ghDir, shop;
// GitHub CLI is the fake in tests/fixtures, first on the PATH: your own gh would ask GitHub as you.
const FAKE_GH = fileURLToPath(new URL('../tests/fixtures', import.meta.url));

const freePort = () => new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
function request(method, url, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { host: `127.0.0.1:${port}`, ...headers } }, res => {
      const chunks = []; res.on('data', c => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); resolve({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) }); });
    });
    req.on('error', reject);
    req.end(body);
  });
}
const page = (h = {}) => ({ authorization: `Bearer ${ui}`, ...h });
const hookHeaders = (h = {}) => ({ 'x-agent-office-token': hook, 'content-type': 'application/json', ...h });
const sendHook = (payload, h) => request('POST', '/hook', { headers: hookHeaders(h), body: JSON.stringify(payload) });
const alive = async () => assert.equal((await request('GET', '/api/auth', { headers: page() })).status, 204);
// What Cloudflare adds to each request it sends through the tunnel: the visitor came over https.
const TUNNEL = { 'x-forwarded-proto': 'https', 'cf-visitor': '{"scheme":"https"}' };
function socket({ key = ui, origin, host, headers: extra = {} } = {}) {
  const headers = { ...extra, host: host || `127.0.0.1:${port}` }; if (origin) headers.origin = origin;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, key ? ['agent-office', `agent-office.token.${key}`] : ['agent-office'], { headers });
  const messages = []; ws.on('message', m => messages.push(JSON.parse(m)));
  const opened = new Promise(resolve => { ws.on('open', () => resolve({ ok: true })); ws.on('unexpected-response', (_, res) => resolve({ ok: false, status: res.statusCode })); ws.on('error', () => resolve({ ok: false })); });
  const next = type => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no ${type}`)), 5000);
    const check = () => { const m = messages.find(x => x.type === type); if (m) { clearTimeout(t); resolve(m); } else setTimeout(check, 20); }; check();
  });
  return { ws, opened, next, messages };
}

before(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'office-server-')));
  data = path.join(root, 'data'); port = await freePort();
  // A checkout with a changed, an unchanged, an ignored and an untracked file, and an untracked symlink out of it.
  repo = path.join(root, 'repo'); outside = path.join(root, 'outside.txt');
  fs.mkdirSync(repo); fs.writeFileSync(outside, 'AUDIT_FIXTURE_ONLY outside the checkout\n');
  const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'changed.txt'), 'one\n'); fs.writeFileSync(path.join(repo, 'same.txt'), 'AUDIT_FIXTURE_ONLY unchanged\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'secret.env\n');
  git('add', '.'); git('commit', '-q', '-m', 'base');
  fs.writeFileSync(path.join(repo, 'changed.txt'), 'one\ntwo\n');
  fs.writeFileSync(path.join(repo, 'secret.env'), 'AUDIT_FIXTURE_ONLY ignored\n');
  fs.writeFileSync(path.join(repo, 'new.txt'), 'brand new\n');
  fs.symlinkSync(outside, path.join(repo, 'escape.txt'));
  // A pack with a model, plus things a malicious pack might carry.
  const pack = path.join(root, 'packs', 'kit'); fs.mkdirSync(pack, { recursive: true });
  fs.writeFileSync(path.join(pack, 'pack.json'), JSON.stringify({ name: 'Kit', slots: { sofa: { model: 'sofa.glb' } } }));
  fs.writeFileSync(path.join(pack, 'sofa.glb'), 'glTF-fixture');
  fs.writeFileSync(path.join(pack, 'evil.html'), '<script>fetch("/api/state")</script>');
  fs.writeFileSync(path.join(pack, 'evil.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  fs.writeFileSync(path.join(root, 'outside.png'), 'AUDIT_FIXTURE_ONLY');
  fs.symlinkSync(path.join(root, 'outside.png'), path.join(pack, 'escape.png'));

  const home = path.join(root, 'home'); fs.mkdirSync(home);
  // A checkout in the home folder whose branch is pushed to GitHub, for its pull request.
  shop = path.join(home, 'code', 'shop'); ghDir = path.join(root, 'gh'); fs.mkdirSync(shop, { recursive: true }); fs.mkdirSync(ghDir);
  const inShop = (...a) => execFileSync('git', a, { cwd: shop, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  inShop('init', '-q', '-b', 'feat/coupon'); inShop('commit', '-q', '--allow-empty', '-m', 'base'); inShop('remote', 'add', 'origin', 'git@github.com:acme/shop.git');
  inShop('update-ref', 'refs/remotes/origin/feat/coupon', 'HEAD'); inShop('branch', '-q', '-u', 'origin/feat/coupon');
  fs.writeFileSync(path.join(ghDir, 'prs.json'), JSON.stringify({ 'feat/coupon': [{ number: 112, title: 'Keep the cart total', url: 'https://github.com/acme/shop/pull/112', state: 'OPEN', isDraft: false, reviewDecision: '', statusCheckRollup: [], headRefOid: '', updatedAt: '' }] }));
  child = spawn(process.execPath, [SERVER], { env: { ...process.env, HOME: home, AGENT_OFFICE_DATA: data, AGENT_OFFICE_PACKS: path.join(root, 'packs'), AGENT_OFFICE_PORT: String(port), AGENT_OFFICE_HOST: '127.0.0.1',
    PATH: `${FAKE_GH}${path.delimiter}${process.env.PATH}`, FAKE_GH_DIR: ghDir, AGENT_OFFICE_PR_MS: '100' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { out += d; });
  for (let i = 0; i < 100 && !/Waiting for/.test(out); i++) await new Promise(r => setTimeout(r, 50));
  ui = fs.readFileSync(path.join(data, 'ui-token'), 'utf8').trim();
  hook = fs.readFileSync(path.join(data, 'hook-token'), 'utf8').trim().split(': ')[1];
  started = out;
  assert.equal((await sendHook({ hook_event_name: 'SessionStart', session_id: 'sec-test', cwd: repo })).status, 204);
});
after(() => { child?.kill(); fs.rmSync(root, { recursive: true, force: true }); });

test('the office prints a one-time link, never its key: it works once, on this computer only', async () => {
  assert.ok(!started.includes(ui) && !started.includes(hook), started);
  const code = new RegExp(`http://127\\.0\\.0\\.1:${port}/#code=([0-9a-f]{64})`).exec(started)?.[1];
  assert.ok(code, started);
  const login = h => request('POST', '/api/login', { headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify({ code }) });
  const file = path.join(data, 'public-url');
  fs.writeFileSync(file, 'https://office.example.com\n');
  try { assert.equal((await login({ ...TUNNEL, host: 'office.example.com' })).status, 401, 'not through the tunnel'); } finally { fs.rmSync(file, { force: true }); }
  const r = await login({});
  assert.equal(r.status, 200); assert.equal(r.json().token, ui);
  assert.equal((await login({})).status, 401, 'once');
});

test('reading the office needs the page key; the hook key and no key are refused', async () => {
  assert.equal((await request('GET', '/api/state')).status, 401);
  assert.equal((await request('GET', '/api/state', { headers: { authorization: `Bearer ${hook}` } })).status, 401);
  assert.equal((await request('GET', '/api/state', { headers: { 'x-agent-office-token': hook } })).status, 401);
  assert.equal((await request('GET', '/api/state', { headers: { authorization: 'Bearer ' + 'f'.repeat(64) } })).status, 401);
  for (const url of ['/api/changes?session=sec-test', '/api/changes/diff?session=sec-test&path=changed.txt', '/api/packs', '/api/auth'])
    assert.equal((await request('GET', url)).status, 401, url);
  assert.equal((await request('POST', '/api/log', { body: 'x' })).status, 401);
  const state = await request('GET', '/api/state', { headers: page() });
  assert.equal(state.status, 200);
  assert.ok(state.json().sessions.some(s => s.id === 'sec-test'));
});

test('only the hook key may report events', async () => {
  const ev = { hook_event_name: 'UserPromptSubmit', session_id: 'sec-test', cwd: repo, prompt: 'hi' };
  assert.equal((await request('POST', '/hook', { body: JSON.stringify(ev) })).status, 401);
  assert.equal((await request('POST', '/hook', { headers: page(), body: JSON.stringify(ev) })).status, 401);
  assert.equal((await request('POST', '/permission', { body: JSON.stringify(ev) })).status, 401);
  assert.equal((await sendHook(ev)).status, 204);
});

test('a foreign Host or Origin is refused even with the key', async () => {
  for (const host of ['evil.example:' + port, `localhost.evil.example:${port}`, `127.0.0.1:${port + 1}`, 'localhost'])
    assert.equal((await request('GET', '/api/state', { headers: page({ host }) })).status, 403, host);
  assert.equal((await request('GET', '/', { headers: { host: 'rebind.example:' + port } })).status, 403);
  assert.equal((await sendHook({ hook_event_name: 'Stop', session_id: 'x' }, { host: 'evil.example:' + port })).status, 403);
  for (const origin of ['http://evil.example', `http://localhost:${port + 1}`, 'null'])
    assert.equal((await request('GET', '/api/state', { headers: page({ origin }) })).status, 403, origin);
  assert.equal((await request('GET', '/api/state', { headers: page({ host: `localhost:${port}`, origin: `http://localhost:${port}` }) })).status, 200);
  assert.equal((await request('GET', '/api/state', { headers: page({ host: `192.168.7.7:${port}` }) })).status, 200);   // a phone on the LAN
});

test('through a tunnel, the office answers at its public address, and only there', async () => {
  const pub = 'office.example.com', file = path.join(data, 'public-url'), state = h => request('GET', '/api/state', { headers: page({ ...TUNNEL, ...h }) });
  try {
    assert.equal((await state({ host: pub })).status, 403, 'no public address set: refused');
    fs.writeFileSync(file, 'https://office.example.com\n');   // what the page saves; read on each request, no restart
    assert.equal((await state({ host: pub })).status, 200);
    assert.equal((await state({ host: pub, origin: 'https://office.example.com' })).status, 200);
    for (const h of [{ host: pub, origin: 'http://office.example.com' }, { host: pub, origin: 'https://evil.example' }, { host: 'evil.example' }, { host: `${pub}:${port}` }, { host: 'evil.example', origin: 'https://office.example.com' }])
      assert.equal((await state(h)).status, 403, JSON.stringify(h));
    assert.equal((await request('GET', '/api/state', { headers: { ...TUNNEL, host: pub } })).status, 401, 'the key is still needed');
    const r = await request('GET', '/', { headers: { ...TUNNEL, host: pub } });
    assert.equal(r.status, 200);
    assert.ok(r.headers['content-security-policy'].includes(`connect-src 'self' wss://${pub} `), r.headers['content-security-policy']);
    const s = socket({ host: pub, origin: 'https://office.example.com', headers: TUNNEL });
    assert.equal((await s.opened).ok, true, 'the live socket opens through the tunnel');
    assert.ok(Array.isArray((await s.next('snapshot')).sessions)); s.ws.close();
    const plain = socket({ host: pub, origin: 'http://office.example.com', headers: TUNNEL }); assert.equal((await plain.opened).ok, false); plain.ws.terminate();
    // Hooks run on this computer: the internet can't report events, even with the hook key, or make the office say hooks are outdated.
    assert.equal((await sendHook({ hook_event_name: 'SessionStart', session_id: 'from-afar', cwd: repo }, { ...TUNNEL, host: pub })).status, 403);
    assert.equal((await request('POST', '/permission', { headers: hookHeaders({ ...TUNNEL, host: pub }), body: '{}' })).status, 403);
    // App icons: keyless on this computer, as <img> tags; through the tunnel each new one would ask macOS, so the key.
    const icon = h => request('GET', '/api/app-icon/nope.png', { headers: h });
    assert.equal((await icon({ ...TUNNEL, host: pub })).status, 401);
    const looked = await icon(page({ ...TUNNEL, host: pub }));
    assert.equal(looked.status, 404, 'with the key it is looked up: no such app');
    assert.equal(looked.headers['cache-control'], 'no-store', 'nothing on the way keeps an answer through the tunnel');
    assert.equal((await icon({})).status, 404, 'on this computer no key is needed');
    if (process.platform === 'darwin') {                               // a real icon, where macOS can look one up
      const finder = h => request('GET', '/api/app-icon/com.apple.finder.png', { headers: h }), here = await finder({});
      if (here.status === 200) {
        assert.equal(here.headers['cache-control'], 'max-age=86400', 'this computer keeps icons a day');
        const far = await finder(page({ ...TUNNEL, host: pub }));
        assert.deepEqual([far.status, far.headers['cache-control']], [200, 'no-store']);
      }
    }
    fs.writeFileSync(file, 'http://office.example.com\n');
    assert.equal((await state({ host: pub })).status, 403, 'an http address is ignored');
  } finally { fs.rmSync(file, { force: true }); }
  assert.equal((await state({ host: pub })).status, 403, 'removing the address closes it again');
  assert.equal((await state()).status, 200);
});

// A phone saves the office to its home screen without the key: iOS fetches the icon with no cookie or key at all.
test('the home-screen icons and manifest load without the key, here and through the tunnel', async () => {
  const file = path.join(data, 'public-url'), files = { '/manifest.webmanifest': 'application/manifest+json', '/icons/apple-touch-icon.png': 'image/png',
    '/icons/icon-192.png': 'image/png', '/icons/icon-512.png': 'image/png', '/icons/maskable-512.png': 'image/png', '/icons/favicon-32.png': 'image/png' };
  fs.writeFileSync(file, 'https://office.example.com\n');
  try {
    for (const h of [{}, { ...TUNNEL, host: 'office.example.com' }]) for (const [url, type] of Object.entries(files)) {
      const r = await request('GET', url, { headers: h });
      assert.equal(r.status, 200, `${url} ${JSON.stringify(h)}`);
      assert.equal(r.headers['content-type'], type, url);
    }
    const manifest = (await request('GET', '/manifest.webmanifest')).json();
    assert.equal(manifest.name, 'Agent Office'); assert.equal(manifest.display, 'standalone');
    for (const icon of manifest.icons) assert.equal((await request('GET', '/' + icon.src)).status, 200, icon.src);
    assert.equal((await request('GET', '/api/state', { headers: { ...TUNNEL, host: 'office.example.com' } })).status, 401, 'the rest still needs the key');
  } finally { fs.rmSync(file, { force: true }); }
});

test('through a tunnel, a visitor who reached Cloudflare over plain http is refused, even with the key', async () => {
  const file = path.join(data, 'public-url'), state = h => request('GET', '/api/state', { headers: page({ host: 'office.example.com', ...h }) });
  fs.writeFileSync(file, 'https://office.example.com\n');
  try {
    for (const h of [{}, { 'x-forwarded-proto': 'http' }, { 'cf-visitor': '{"scheme":"http"}' }, { 'cf-visitor': 'https' }, { 'x-forwarded-proto': 'http', 'cf-visitor': '{"scheme":"http"}' }])
      assert.equal((await state(h)).status, 403, JSON.stringify(h));
    for (const h of [{ 'x-forwarded-proto': 'https' }, { 'x-forwarded-proto': 'HTTPS' }, { 'cf-visitor': '{"scheme":"https"}' }])
      assert.equal((await state(h)).status, 200, JSON.stringify(h));
    const login = await request('POST', '/api/login', { headers: { host: 'office.example.com', 'x-forwarded-proto': 'http', 'content-type': 'application/json' }, body: JSON.stringify({ code: 'ABCD-EFGH' }) });
    assert.equal(login.status, 403, 'a pairing code typed over http is refused');
    const s = socket({ host: 'office.example.com', origin: 'https://office.example.com', headers: { 'x-forwarded-proto': 'http' } });
    assert.equal((await s.opened).ok, false, 'and so is the live socket'); s.ws.terminate();
    assert.equal((await state({ host: `127.0.0.1:${port}` })).status, 200, 'this computer needs no such header');
  } finally { fs.rmSync(file, { force: true }); }
});

test('a socket that came through the tunnel closes when the public address changes or goes; one on this computer stays', async () => {
  const file = path.join(data, 'public-url'), OPEN = 1;
  const closes = (s, ms, why) => Promise.race([new Promise(r => s.ws.on('close', r)), new Promise((_, reject) => setTimeout(() => reject(new Error(why)), ms))]);
  const through = async () => {
    const s = socket({ host: 'office.example.com', origin: 'https://office.example.com', headers: TUNNEL });
    assert.equal((await s.opened).ok, true); await s.next('snapshot'); return s;
  };
  fs.writeFileSync(file, 'https://office.example.com\n');
  try {
    const here = socket(); await here.opened;
    const first = await through();
    await new Promise(r => setTimeout(r, 1500));
    assert.equal(first.ws.readyState, OPEN, 'the same address keeps it open');
    fs.writeFileSync(file, 'https://elsewhere.example.com\n');
    await closes(first, 5000, 'a new address did not close it');
    fs.writeFileSync(file, 'https://office.example.com\n');
    const second = await through();
    fs.rmSync(file);
    await closes(second, 5000, 'removing the address did not close it');
    assert.equal(here.ws.readyState, OPEN, 'a socket on this computer stays');
    here.ws.close();
  } finally { fs.rmSync(file, { force: true }); }
});

test('the page\'s files are served only from web/: never through a link out of it', async () => {
  const web = fileURLToPath(new URL('../web/', import.meta.url)), name = `escape-test-${process.pid}.txt`, link = path.join(web, name);
  fs.symlinkSync(outside, link);
  try {
    const r = await request('GET', `/${name}`);
    assert.equal(r.status, 403); assert.ok(!r.text.includes('AUDIT_FIXTURE_ONLY'));
    assert.equal((await request('GET', '/no-such-file.js')).status, 404);
    assert.equal((await request('GET', '/js/core.js')).status, 200, 'files really in web/ are still served');
  } finally { fs.rmSync(link, { force: true }); }
});

test('the page itself is public, carries no key, and cannot be framed', async () => {
  const r = await request('GET', '/');
  assert.equal(r.status, 200);
  assert.ok(!r.text.includes(ui) && !r.text.includes(hook));
  assert.equal(r.headers['x-frame-options'], 'DENY');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
});

test('the WebSocket needs the page key and this office as Origin', async () => {
  for (const opts of [{ key: null }, { key: hook }, { key: 'f'.repeat(64) }, { origin: 'http://evil.example' }, { origin: `http://localhost:${port + 1}` }, { host: 'evil.example:' + port }]) {
    const s = socket(opts); const r = await s.opened; s.ws.terminate();
    assert.equal(r.ok, false, JSON.stringify(opts));
  }
  const s = socket({ origin: `http://127.0.0.1:${port}` });
  assert.equal((await s.opened).ok, true);
  assert.equal(s.ws.protocol, 'agent-office');
  assert.ok(Array.isArray((await s.next('snapshot')).approvals));
  s.ws.close();
});

test('a held permission request is answered only by a page with the key', async () => {
  const watcher = socket(); await watcher.opened; await watcher.next('snapshot');
  watcher.ws.send(JSON.stringify({ type: 'presence', visible: true }));
  await new Promise(r => setTimeout(r, 100));
  const answer = request('POST', '/permission', { headers: hookHeaders(), body: JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: 'sec-test', cwd: repo, tool_name: 'Bash', tool_input: { command: 'echo AUDIT_FIXTURE_ONLY' } }) });
  const { approval } = await watcher.next('approval');
  const intruder = socket({ key: hook }); assert.equal((await intruder.opened).ok, false); intruder.ws.terminate();
  watcher.ws.send(JSON.stringify({ type: 'decide', id: approval.id, decision: 'deny' }));
  const r = await answer;
  assert.equal(r.status, 200);
  assert.equal(r.json().hookSpecificOutput.decision.behavior, 'deny');
  watcher.ws.close();
});

test('a watched office holds a Codex request for an answer, and lets another agent ask as usual at once', async () => {
  const watcher = socket(); await watcher.opened; await watcher.next('snapshot');
  watcher.ws.send(JSON.stringify({ type: 'presence', visible: true }));
  await new Promise(r => setTimeout(r, 100));
  const ask = (agent, session) => request('POST', '/permission', { headers: hookHeaders({ 'x-agent-office-agent': agent }),
    body: JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: session, turn_id: 't1', cwd: repo, tool_name: 'Bash', tool_input: { command: 'npm test' } }) });
  const answer = ask('codex', 'codex-perm');
  const { approval } = await watcher.next('approval');
  assert.deepEqual([approval.sessionId, approval.tool, approval.summary], ['codex:codex-perm', 'Bash', 'npm test']);
  watcher.ws.send(JSON.stringify({ type: 'decide', id: approval.id, decision: 'allow' }));
  const r = await answer;
  assert.equal(r.status, 200);
  assert.deepEqual(r.json(), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
  // Qwen Code sends the same event, but the office doesn't answer for it: the request is reported, never held.
  const started = Date.now(), other = await ask('qwen', 'qwen-perm');
  assert.equal(other.status, 204);
  assert.ok(Date.now() - started < 2000, 'answered at once');
  const state = (await request('GET', '/api/state', { headers: page() })).json();
  assert.equal(state.sessions.find(s => s.id === 'qwen:qwen-perm')?.status, 'waiting');
  assert.equal(state.approvals.length, 0);
  // A hook that names itself like a built-in object property is just another agent the office doesn't answer.
  for (const agent of ['__proto__', 'constructor', 'hasOwnProperty']) assert.equal((await ask(agent, 'odd')).status, 204, agent);
  watcher.ws.close();
});

test('GitHub is asked about pull requests only once a page on this computer turns them on, and only while one is on screen', async () => {
  const calls = () => { try { return fs.readFileSync(path.join(ghDir, 'calls'), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const file = path.join(data, 'public-url'), last = s => s.messages.findLast(m => m.type === 'prs');
  const until = async (s, ok) => { for (let i = 0; i < 100 && !(last(s) && ok(last(s))); i++) await wait(50); return last(s); };
  assert.equal((await sendHook({ hook_event_name: 'SessionStart', session_id: 'pr-test', cwd: shop })).status, 204);
  const here = socket(); await here.opened;
  assert.deepEqual((await here.next('snapshot')).prs, { on: false, prs: {}, sessions: {}, reason: null }, 'off, and no page on screen yet');
  fs.writeFileSync(file, 'https://office.example.com\n');
  try {
    const away = socket({ host: 'office.example.com', origin: 'https://office.example.com', headers: TUNNEL });
    assert.equal((await away.opened).ok, true); await away.next('snapshot');
    away.ws.send(JSON.stringify({ type: 'presence', visible: true }));
    away.ws.send(JSON.stringify({ type: 'prs', on: true }));
    await wait(500);
    assert.equal(here.messages.some(m => m.type === 'prs' && m.on), false, 'a device through the tunnel cannot turn them on');
    assert.deepEqual(calls(), []);
    // The office forgets a page on screen only once it reads that page's next message or its close, and nothing
    // tells this test when a close is read. So the device leaves the screen and waits for the reply to a later
    // message: after it, nobody watches, as the next part needs.
    away.ws.send(JSON.stringify({ type: 'presence', visible: false }));
    away.ws.send(JSON.stringify({ type: 'focus', sessionId: 'none' }));
    await away.next('focus-result');
    away.ws.close();
  } finally { fs.rmSync(file, { force: true }); }

  here.ws.send(JSON.stringify({ type: 'prs', on: true }));
  assert.equal((await until(here, m => m.on)).on, true);
  await wait(500);
  assert.deepEqual(calls(), [], 'on, but no page on screen: nothing is asked');
  here.ws.send(JSON.stringify({ type: 'presence', visible: true }));
  const got = await until(here, m => m.prs['acme/shop#feat/coupon']);
  assert.equal(got.prs['acme/shop#feat/coupon']?.number, 112);
  assert.equal(got.sessions['pr-test'], 'acme/shop#feat/coupon');
  assert.deepEqual(calls(), ['pr list --repo=acme/shop --head=feat/coupon --state=all --limit=5 --json=number,title,url,state,isDraft,reviewDecision,statusCheckRollup,headRefOid,updatedAt']);

  here.ws.send(JSON.stringify({ type: 'prs', on: false }));
  assert.deepEqual((await until(here, m => !m.on)).prs, {}, 'off forgets what was read');
  here.ws.close();
  assert.equal((await sendHook({ hook_event_name: 'SessionEnd', session_id: 'pr-test', cwd: shop })).status, 204);
});

test('nobody watching: a permission request falls back to Claude Code at once', async () => {
  const r = await request('POST', '/permission', { headers: hookHeaders(), body: JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: 'sec-test', cwd: repo, tool_name: 'Bash', tool_input: { command: 'ls' } }) });
  assert.equal(r.status, 204);
});

test('malformed URLs, bodies and socket messages are refused without stopping the office', async () => {
  assert.equal((await request('GET', '/%ZZ')).status, 400);
  assert.equal((await request('GET', '/api/app-icon/%ZZ.png')).status, 400);
  assert.equal((await request('GET', '/packs/kit/%ZZ')).status, 403);
  await alive();
  for (const body of ['{', 'null', '5', '"x"', '[1]', '', '{} x', '{}{}'])
    assert.equal((await request('POST', '/hook', { headers: hookHeaders(), body })).status, 400, body);
  for (const body of ['{', 'null', '[]'])
    assert.equal((await request('POST', '/permission', { headers: hookHeaders(), body })).status, 400, body);
  await alive();
  const s = socket(); await s.opened; await s.next('snapshot');
  for (const m of ['null', '5', '"x"', '[]', '{"type":5}', '{"type":"focus","sessionId":{"a":1}}', '{"type":"decide","id":{"x":1},"decision":"allow"}', 'not json']) s.ws.send(m);
  s.ws.send(Buffer.from([1, 2, 3]), { binary: true });
  await new Promise(r => setTimeout(r, 200));
  await alive();
  const closed = new Promise(r => s.ws.on('close', r));
  s.ws.send('x'.repeat(70 * 1024));                                   // over the message limit: this socket ends
  await closed;
  await alive();
});

test('a page that falls too far behind is closed with 4000, so it connects again for a fresh snapshot', async () => {
  const slow = socket(); await slow.opened; await slow.next('snapshot');
  slow.ws.send(JSON.stringify({ type: 'presence', visible: true }));
  await new Promise(r => setTimeout(r, 100));
  slow.ws._socket.pause();                                             // it reads nothing more
  const closed = new Promise(r => slow.ws.on('close', code => r(code)));
  // While the slow page counts as watching, a permission request waits for it; once it is closed, none does.
  const watched = () => new Promise(resolve => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/permission', headers: hookHeaders({ host: `127.0.0.1:${port}` }) }, res => { res.resume(); resolve(res.statusCode !== 204); });
    req.setTimeout(300, () => { req.destroy(); resolve(true); });
    req.on('error', () => resolve(true));
    req.end(JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: 'slow', cwd: repo, tool_name: 'Bash', tool_input: { command: 'ls' } }));
  });
  const write = i => sendHook({ hook_event_name: 'PostToolUse', session_id: 'slow', cwd: repo, tool_name: 'Write', tool_input: { file_path: `${repo}/f${i}.txt`, content: Array.from({ length: 6 }, (_, l) => `${i}-${l} ${'x'.repeat(150)}`).join('\n') }, tool_response: {} });
  let sent = 0;
  while (await watched()) {
    assert.ok(sent < 40_000, 'the slow page was never closed');
    await Promise.all(Array.from({ length: 250 }, () => write(sent++)));
  }
  slow.ws._socket.resume();
  assert.equal(await closed, 4000);
  const again = socket(); await again.opened;
  assert.ok(Array.isArray((await again.next('snapshot')).sessions), 'a new connection starts from a fresh snapshot');
  again.ws.close();
  await alive();
});

test('a diff is only for a file the card lists: not unchanged, ignored, or a symlink out of the checkout', async () => {
  const diff = async p => (await request('GET', `/api/changes/diff?session=sec-test&path=${encodeURIComponent(p)}`, { headers: page() })).json();
  const ok = await diff('changed.txt');
  assert.equal(ok.ok, true); assert.match(ok.text, /^\+two$/m);
  assert.match((await diff('new.txt')).text, /^\+brand new$/m);
  for (const p of ['same.txt', 'secret.env', '.git/config', '../outside.txt', outside, '']) {
    const d = await diff(p);
    assert.equal(d.ok, false, p); assert.ok(!JSON.stringify(d).includes('AUDIT_FIXTURE_ONLY'), p);
  }
  const link = await diff('escape.txt');
  assert.ok(!JSON.stringify(link).includes('AUDIT_FIXTURE_ONLY'));
  const list = (await request('GET', '/api/changes?session=sec-test', { headers: page() })).json();
  assert.deepEqual(list.files.map(f => f.path).sort(), ['changed.txt', 'escape.txt', 'new.txt']);
});

test('packs serve models and textures only, inert, and never through a symlink out', async () => {
  const glb = await request('GET', '/packs/kit/sofa.glb');
  assert.equal(glb.status, 200);
  assert.equal(glb.headers['content-type'], 'model/gltf-binary');
  assert.equal(glb.headers['x-content-type-options'], 'nosniff');
  assert.match(glb.headers['content-security-policy'], /sandbox/);
  for (const p of ['/packs/kit/evil.html', '/packs/kit/evil.svg', '/packs/kit/pack.json', '/packs/kit/escape.png'])
    assert.equal((await request('GET', p)).status, 403, p);
  const up = await request('GET', '/packs/kit/%2e%2e/%2e%2e/outside.png');   // the URL parser resolves the dots first: not a pack file at all
  assert.notEqual(up.status, 200); assert.ok(!up.text.includes('AUDIT_FIXTURE_ONLY'));
  assert.equal((await request('GET', '/api/packs', { headers: page() })).json()[0].id, 'kit');
});

test('through the tunnel, pack files need the page key; on this computer they need none', async () => {
  const file = path.join(data, 'public-url'), glb = h => request('GET', '/packs/kit/sofa.glb', { headers: h });
  fs.writeFileSync(file, 'https://office.example.com\n');
  try {
    const pub = { ...TUNNEL, host: 'office.example.com' };
    assert.equal((await glb(pub)).status, 401);
    assert.equal((await glb({ ...pub, authorization: `Bearer ${hook}` })).status, 401, 'the hook key is not the page key');
    const ok = await glb(page(pub));
    assert.equal(ok.status, 200); assert.equal(ok.text, 'glTF-fixture');
    assert.equal((await glb({})).status, 200, 'on this computer no key is needed');
  } finally { fs.rmSync(file, { force: true }); }
});

test('a one-time code from the desktop app signs a browser in here too, once', async () => {
  // The desktop app's format (desktop/src-tauri/src/auth.rs): an empty 0600 file named by the code's SHA-256.
  const code = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(path.join(data, 'login-codes'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(data, 'login-codes', crypto.createHash('sha256').update(code).digest('hex')), '', { mode: 0o600 });
  const login = c => request('POST', '/api/login', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: c }) });
  const r = await login(code);
  assert.equal(r.status, 200);
  assert.equal(r.json().token, ui);
  assert.equal((await login(code)).status, 401, 'a code works once');
  for (const c of ['0'.repeat(64), 'nope', null]) assert.equal((await login(c)).status, 401);
  assert.equal((await request('POST', '/api/login', { body: '{' })).status, 401);
  const late = crypto.randomBytes(32).toString('hex'), lateFile = path.join(data, 'login-codes', crypto.createHash('sha256').update(late).digest('hex'));
  fs.writeFileSync(lateFile, '', { mode: 0o600 }); const old = new Date(Date.now() - 120_000); fs.utimesSync(lateFile, old, old);
  assert.equal((await login(late)).status, 401, 'an expired code is refused');
  assert.equal((await login(code)).status, 401);
  assert.equal((await request('POST', '/api/login', { headers: { host: 'evil.example:' + port }, body: JSON.stringify({ code }) })).status, 403);
});

test('through the tunnel only a pairing code signs in: a launch code is refused there, and still works on this computer', async () => {
  const file = path.join(data, 'public-url'), code = issueCode('login', data);
  const login = h => request('POST', '/api/login', { headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify({ code }) });
  fs.writeFileSync(file, 'https://office.example.com\n');
  try {
    assert.equal((await login({ ...TUNNEL, host: 'office.example.com', origin: 'https://office.example.com' })).status, 401);
    const r = await login({});
    assert.equal(r.status, 200, 'the refused code was not used up');
    assert.equal(r.json().token, ui);
  } finally { fs.rmSync(file, { force: true }); }
});

test('a pairing code signs a device in through the tunnel, once', async () => {
  const file = path.join(data, 'public-url'), pub = 'office.example.com';
  const login = (code, h = {}) => request('POST', '/api/login', { headers: { 'content-type': 'application/json', ...TUNNEL, ...h }, body: JSON.stringify({ code }) });
  fs.writeFileSync(file, 'https://office.example.com\n');
  try {
    const a = issueCode('pair', data);                                 // as the desktop app or this office makes them
    const r = await login(`${a.slice(0, 4).toLowerCase()}-${a.slice(4)}`, { host: pub, origin: `https://${pub}` });
    assert.equal(r.status, 200);
    assert.equal(r.json().token, ui);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.equal((await login(a, { host: pub })).status, 401, 'a code works once');
  } finally { fs.rmSync(file, { force: true }); }
});

test('five wrong pairing codes make that device wait a minute and keep the codes; other devices and this computer still sign in', async () => {
  // An office of its own: the pauses would hold up the other tests' pairing codes.
  const dir = path.join(root, 'data-paused'), p = await freePort();
  fs.mkdirSync(dir, { mode: 0o700 }); fs.writeFileSync(path.join(dir, 'public-url'), 'https://office.example.com\n');
  const office = spawn(process.execPath, [SERVER], { env: { ...process.env, HOME: path.join(root, 'home'), AGENT_OFFICE_DATA: dir, AGENT_OFFICE_PORT: String(p), AGENT_OFFICE_HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; office.stdout.on('data', d => { out += d; }); office.stderr.on('data', d => { out += d; });
  try {
    for (let i = 0; i < 100 && !/Waiting for/.test(out); i++) await new Promise(r => setTimeout(r, 50));
    const key = fs.readFileSync(path.join(dir, 'ui-token'), 'utf8').trim();
    // ip: the visitor's address, as Cloudflare names it in Cf-Connecting-IP; null for this computer.
    const login = (body, ip) => new Promise((resolve, reject) => {
      const headers = ip === null ? { host: `127.0.0.1:${p}` } : { ...TUNNEL, host: 'office.example.com', ...(ip ? { 'cf-connecting-ip': ip } : {}) };
      const req = http.request({ host: '127.0.0.1', port: p, method: 'POST', path: '/api/login', headers: { ...headers, 'content-type': 'application/json' } }, res => { res.resume(); res.on('end', () => resolve(res)); });
      req.on('error', reject); req.end(body);
    });
    const code = c => JSON.stringify({ code: c });
    const watcher = new WebSocket(`ws://127.0.0.1:${p}/ws`, ['agent-office', `agent-office.token.${key}`], { headers: { host: `127.0.0.1:${p}` } });
    const notices = []; watcher.on('message', m => { const n = JSON.parse(m); if (n.type === 'pairing-paused') notices.push(n.who); });
    await new Promise(r => watcher.on('open', r));
    const a = issueCode('pair', dir), b = issueCode('pair', dir), launch = issueCode('login', dir);
    for (const body of ['{', 'null', '{"code":5}', '{"code":"nope"}', code(launch), code('0'.repeat(64))])
      for (let i = 0; i < 2; i++) assert.equal((await login(body, '203.0.113.7')).statusCode, 401, body);   // twelve refusals that are not pairing guesses
    for (let i = 0; i < 5; i++) assert.equal((await login(code('ZZZZ-ZZZZ'), '203.0.113.7')).statusCode, 401);
    const paused = await login(code(a), '203.0.113.7');
    assert.equal(paused.statusCode, 429, 'even the right code waits');
    assert.ok(Number(paused.headers['retry-after']) > 55 && Number(paused.headers['retry-after']) <= 60, paused.headers['retry-after']);
    assert.ok(fs.existsSync(codeFile('pair', a, dir)), 'the code is kept for after the pause');
    assert.ok(fs.existsSync(codeFile('login', launch, dir)), 'a launch code refused through the tunnel is kept too');
    assert.equal((await login(code(b), '198.51.100.2')).statusCode, 200, 'another device still signs in');
    assert.equal((await login(code(issueCode('login', dir)), null)).statusCode, 200, 'and so does this computer');
    for (let i = 0; i < 50 && !notices.includes('client'); i++) await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(notices, ['client'], 'the office pages are told that one device waits');
    assert.match(out, /A device typed 5 wrong pairing codes/);

    // Many addresses, one wrong code each: with the five above, 50 through the tunnel pause the tunnel.
    for (let i = 0; i < 44; i++) assert.equal((await login(code('ZZZZ-ZZZZ'), `10.0.0.${i}`)).statusCode, 401, i);
    assert.equal((await login(code('ZZZZ-ZZZZ'), '10.0.1.1')).statusCode, 401);
    const c = issueCode('pair', dir);
    assert.equal((await login(code(c), '192.0.2.50')).statusCode, 429, 'a new address waits too');
    assert.equal((await login(code(c))).statusCode, 429, 'and so does a visitor Cloudflare named no address for');
    assert.equal((await login(code(c), null)).statusCode, 200, 'this computer is never paused by the tunnel');
    for (let i = 0; i < 50 && !notices.includes('tunnel'); i++) await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(notices, ['client', 'tunnel']);
    assert.match(out, /Devices typed 50 wrong pairing codes through the tunnel/);
    watcher.close();
  } finally { office.kill(); }
});

test('this Mac saves the public address and makes pairing codes; a device that came through the tunnel cannot', async () => {
  const file = path.join(data, 'public-url'), pub = { ...TUNNEL, host: 'office.example.com', origin: 'https://office.example.com' };
  const pair = (h = {}) => request('POST', '/api/pair', { headers: page(h) });
  const save = (url, h = page()) => request('PUT', '/api/public-url', { headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify({ url }) });
  try {
    assert.equal((await pair()).status, 409, 'no public address yet: the page asks for one');
    assert.equal((await save('https://office.example.com', {})).status, 401, 'the page key is needed');
    for (const bad of ['http://office.example.com', 'office.example.com', 'https://office.example.com/office', ''])
      assert.equal((await save(bad)).status, 400, bad);
    for (const mine of [`https://127.0.0.1:${port}`, `https://localhost:${port}`]) {   // this computer's own address: a visitor would pass for you
      const r = await save(mine);
      assert.equal(r.status, 400, mine);
      assert.match(r.json().message, /^That is an address of this computer, not of your tunnel\./);
    }
    assert.ok(!fs.existsSync(file));
    fs.writeFileSync(file, `https://127.0.0.1:${port}\n`);                           // or set by hand: ignored all the same
    assert.equal((await pair()).status, 409);
    assert.equal((await request('GET', '/api/state', { headers: page({ ...TUNNEL, origin: `https://127.0.0.1:${port}` }) })).status, 403);
    fs.rmSync(file);
    const saved = await save('https://Office.Example.com/');
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json(), { address: 'https://office.example.com' });
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);

    const r = await pair();
    assert.equal(r.status, 200);
    assert.equal(r.headers['cache-control'], 'no-store');
    const { code, link, address, expiresIn } = r.json();
    assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.equal(link, `https://office.example.com/#code=${code.replace('-', '')}`);
    assert.deepEqual([address, expiresIn], ['https://office.example.com', 300]);
    const login = await request('POST', '/api/login', { headers: { ...pub, 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    assert.equal(login.json().token, ui, 'the code signs the device in through the tunnel');

    assert.equal((await pair(pub)).status, 403, 'a device that came through the tunnel cannot let in more');
    assert.equal((await save('https://elsewhere.example.com', page(pub))).status, 403);
    assert.equal(fs.readFileSync(file, 'utf8'), 'https://office.example.com\n');
  } finally { fs.rmSync(file, { force: true }); }
});

test('AGENT_OFFICE_PUBLIC_URL sets the public address, and the page cannot change it', async () => {
  const p = await freePort(), env = { ...process.env, HOME: path.join(root, 'home'), AGENT_OFFICE_DATA: data, AGENT_OFFICE_PORT: String(p), AGENT_OFFICE_HOST: '127.0.0.1', AGENT_OFFICE_PUBLIC_URL: 'https://office.example.com' };
  const office = spawn(process.execPath, [SERVER], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    let out = ''; office.stdout.on('data', d => { out += d; });
    for (let i = 0; i < 100 && !/Waiting for/.test(out); i++) await new Promise(r => setTimeout(r, 50));
    assert.match(out, /Also open through your tunnel at https:\/\/office\.example\.com/);
    const call = (method, url, headers, body) => new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: p, method, path: url, headers: { host: `127.0.0.1:${p}`, authorization: `Bearer ${ui}`, ...headers } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject); req.end(body);
    });
    assert.equal(await call('PUT', '/api/public-url', { 'content-type': 'application/json' }, JSON.stringify({ url: 'https://elsewhere.example.com' })), 409);
    assert.equal(await call('GET', '/api/state', { ...TUNNEL, host: 'office.example.com' }), 200);
    assert.equal(await call('POST', '/api/pair'), 200);
  } finally { office.kill(); }
});

test('hooks without the key are refused with an empty body, and the office says they need updating', async () => {
  const watcher = socket(); await watcher.opened; await watcher.next('snapshot');
  watcher.ws.send(JSON.stringify({ type: 'presence', visible: true }));
  await new Promise(r => setTimeout(r, 100));
  const ev = { hook_event_name: 'PermissionRequest', session_id: 'old-hook', cwd: repo, tool_name: 'Bash', tool_input: { command: 'echo AUDIT_FIXTURE_ONLY' } };
  // An old permission.sh prints whatever the office answers; an empty answer means Claude Code asks as usual.
  const refused = await request('POST', '/permission', { headers: { 'content-type': 'application/json' }, body: JSON.stringify(ev) });
  assert.equal(refused.status, 401); assert.equal(refused.text, '');
  // Earlier tests already sent keyless Claude Code events, so the first notice of a new kind is a Gemini one.
  await request('POST', '/hook', { headers: { 'content-type': 'application/json', 'x-agent-office-agent': 'gemini' }, body: JSON.stringify(ev) });
  const notice = await watcher.next('hooks-outdated');
  assert.deepEqual(notice.hooks.map(h => `${h.agent}/${h.reason}`).sort(), ['claude-code/no-key', 'gemini/no-key']);
  assert.ok(!JSON.stringify(notice).includes('AUDIT_FIXTURE_ONLY') && !JSON.stringify(notice).includes('old-hook'));
  await request('POST', '/hook', { headers: { 'content-type': 'application/json', 'x-agent-office-agent': 'codex', 'x-agent-office-token': 'f'.repeat(64) }, body: '{}' });
  await request('POST', '/hook', { headers: { 'content-type': 'application/json', 'x-agent-office-agent': '<b>x</b>' }, body: '{}' });
  const state = (await request('GET', '/api/state', { headers: page() })).json();
  assert.deepEqual(state.outdatedHooks.map(h => `${h.agent}/${h.reason}`).sort(), ['claude-code/no-key', 'codex/wrong-key', 'gemini/no-key', 'unknown/no-key']);
  assert.ok(!state.sessions.some(s => s.id === 'old-hook'));
  assert.equal(state.approvals.length, 0, 'nothing was held for a refused request');
  watcher.ws.close();
});

test('the real hook names a Multica task after its agent, even outside plain ASCII', async () => {
  const workdir = path.join(root, 'multica_workspaces_test', 'shop-0123456789ab', 'che-200-67e3209151d1', 'workdir');
  const env = { ...process.env, AGENT_OFFICE_DATA: data, AGENT_OFFICE_PORT: String(port), CLAUDE_CODE_ENTRYPOINT: 'sdk-cli', CLAUDE_PROJECT_DIR: workdir, MULTICA_AGENT_NAME: 'Réviseur' };
  for (const k of ['CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'CODEX_APP_TOOLS_PIPE_PATH']) delete env[k];
  execFileSync('sh', [fileURLToPath(new URL('../plugin/hooks/send.sh', import.meta.url))], { env, input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'multica-1', cwd: workdir }) });
  const s = (await request('GET', '/api/state', { headers: page() })).json().sessions.find(x => x.id === 'multica-1');
  assert.deepEqual([s.project, s.title, s.entrypoint], ['shop', 'Réviseur · CHE-200', 'multica']);
});

test('the real permission hook with a stale key prints nothing, so Claude Code asks as usual', async () => {
  const stale = fs.mkdtempSync(path.join(os.tmpdir(), 'office-stale-'));
  try {
    fs.writeFileSync(path.join(stale, 'hook-token'), `X-Agent-Office-Token: ${'e'.repeat(64)}\n`, { mode: 0o600 });
    const watcher = socket(); await watcher.opened; await watcher.next('snapshot');
    watcher.ws.send(JSON.stringify({ type: 'presence', visible: true }));
    const env = { ...process.env, AGENT_OFFICE_DATA: stale, AGENT_OFFICE_PORT: String(port) };
    for (const k of ['CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'CODEX_APP_TOOLS_PIPE_PATH']) delete env[k];
    const out = await new Promise((resolve, reject) => {
      const p = spawn('sh', [fileURLToPath(new URL('../plugin/hooks/permission.sh', import.meta.url))], { env, stdio: ['pipe', 'pipe', 'pipe'] });
      let o = ''; p.stdout.on('data', d => { o += d; }); p.on('error', reject); p.on('close', code => resolve({ code, o }));
      p.stdin.end(JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: 'stale-key', tool_name: 'Bash', tool_input: { command: 'ls' } }));
    });
    assert.deepEqual(out, { code: 0, o: '' });
    watcher.ws.close();
  } finally { fs.rmSync(stale, { recursive: true, force: true }); }
});

test('the real Codex permission hook prints the answer given in the office', async () => {
  const watcher = socket(); await watcher.opened; await watcher.next('snapshot');
  watcher.ws.send(JSON.stringify({ type: 'presence', visible: true }));
  await new Promise(r => setTimeout(r, 100));
  const out = new Promise((resolve, reject) => {
    const p = spawn('sh', [fileURLToPath(new URL('../adapters/permission.sh', import.meta.url)), 'codex'], { env: { ...process.env, AGENT_OFFICE_DATA: data, AGENT_OFFICE_PORT: String(port) }, stdio: ['pipe', 'pipe', 'pipe'] });
    let o = ''; p.stdout.on('data', d => { o += d; }); p.on('error', reject); p.on('close', code => resolve({ code, o }));
    p.stdin.end(JSON.stringify({ hook_event_name: 'PermissionRequest', session_id: 'codex-real', turn_id: 't1', cwd: repo, tool_name: 'Bash', tool_input: { command: 'rm -rf build' } }));
  });
  const { approval } = await watcher.next('approval');
  assert.equal(approval.sessionId, 'codex:codex-real');
  watcher.ws.send(JSON.stringify({ type: 'decide', id: approval.id, decision: 'deny' }));
  const { code, o } = await out;
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(o), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'Denied from Agent Office' } } });
  watcher.ws.close();
});

test('the page runs only its own scripts: inline ones by hash, files from this office', async () => {
  const r = await request('GET', '/');
  const csp = r.headers['content-security-policy'];
  const script = csp.split(';').map(s => s.trim()).find(s => s.startsWith('script-src '));
  assert.ok(!/unsafe-inline|unsafe-eval|\*|https?:/.test(script), script);
  const inline = r.text.split('<script>').slice(1).map(s => `'sha256-${crypto.createHash('sha256').update(s.split('</script>')[0]).digest('base64')}'`);
  assert.ok(inline.length >= 1);
  for (const h of inline) assert.ok(script.includes(h), h);
  const tags = r.text.replace(/document\.write\([^)]*\)/g, '');
  assert.ok(!/<script[^>]*\bsrc=["']?https?:/i.test(tags), 'no external script tags');
  assert.ok(!/\son[a-z]+=["']/i.test(r.text), 'no inline event handlers, which the policy would block');
  for (const d of ["object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", `connect-src 'self' ws://127.0.0.1:${port}`]) assert.ok(csp.includes(d), d);
  // And this office serves every one it names, however its tag is written.
  const files = [...tags.matchAll(/<script\b[^>]*?\bsrc=["']?([^"'\s>]+)/gi)].map(m => m[1]);
  assert.ok(files.length >= 1);
  for (const src of files) {
    const js = await request('GET', `/${src}`);
    assert.equal(js.status, 200, src); assert.match(js.headers['content-type'], /javascript/, src);
  }
});

test('the bridge refuses to listen beyond this computer', async () => {
  for (const host of ['0.0.0.0', '192.168.1.20', '::']) {
    const p = spawn(process.execPath, [SERVER], { env: { ...process.env, HOME: path.join(root, 'home'), AGENT_OFFICE_DATA: path.join(root, 'data-lan'), AGENT_OFFICE_PORT: String(await freePort()), AGENT_OFFICE_HOST: host }, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = ''; p.stderr.on('data', d => { err += d; });
    const code = await new Promise(r => p.on('close', r));
    assert.equal(code, 1, host); assert.match(err, /only listens on this computer/);
  }
});
