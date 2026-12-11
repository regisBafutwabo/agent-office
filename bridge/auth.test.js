import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { secret, credentials, hostOk, originOk, parsePublicUrl, publicUrl, savePublicUrl, publicOk, visitorHttps, same, wsToken, CODES, codeKind, codeFile, issueCode, redeemCode, forgetCodes, wrongCodes, pairingClient, inlineScriptHashes } from './auth.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'office-auth-'));

test('keys are made once, kept in files only their owner can read, and the hook key is a curl header line', { skip: process.platform === 'win32' }, () => {
  const dir = path.join(tmp(), 'data');
  try {
    const first = credentials(dir);
    assert.match(first.ui, /^[0-9a-f]{64}$/); assert.match(first.hook, /^[0-9a-f]{64}$/); assert.notEqual(first.ui, first.hook);
    assert.deepEqual(credentials(dir), first);
    for (const name of ['ui-token', 'hook-token']) assert.equal(fs.statSync(path.join(dir, name)).mode & 0o777, 0o600);
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    assert.equal(fs.readFileSync(path.join(dir, 'hook-token'), 'utf8'), `X-Agent-Office-Token: ${first.hook}\n`);
    fs.chmodSync(path.join(dir, 'ui-token'), 0o644);                 // loosened by someone: tightened, same key
    assert.equal(secret('ui-token', dir), first.ui);
    assert.equal(fs.statSync(path.join(dir, 'ui-token')).mode & 0o777, 0o600);
    fs.writeFileSync(path.join(dir, 'ui-token'), 'not a key');        // garbage: replaced with a fresh key
    assert.match(secret('ui-token', dir), /^[0-9a-f]{64}$/);
    assert.notEqual(secret('ui-token', dir), first.ui);
  } finally { fs.rmSync(path.dirname(dir), { recursive: true, force: true }); }
});

test('a key file that is a symlink is not followed', { skip: process.platform === 'win32' }, () => {
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'elsewhere'), 'a'.repeat(64));
    fs.symlinkSync(path.join(dir, 'elsewhere'), path.join(dir, 'ui-token'));
    assert.throws(() => secret('ui-token', dir), /ELOOP|EMLINK|symbolic/i);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Host must name this office on its port; Origin must be the office itself', () => {
  for (const h of ['localhost:4747', '127.0.0.1:4747', '[::1]:4747', '192.168.1.20:4747', 'LOCALHOST:4747']) assert.equal(hostOk(h, 4747), true, h);
  for (const h of [undefined, '', 'evil.example:4747', 'localhost.evil.example:4747', 'localhost:4748', 'localhost', '127.0.0.1:4747:1', 'a b:4747', 'localhost:4747/x', '[zz]:4747'])
    assert.equal(hostOk(h, 4747), false, String(h));
  assert.equal(hostOk('my-mac.local:4747', 4747, ['my-mac.local']), true);
  assert.equal(originOk(undefined, 'localhost:4747'), true);
  assert.equal(originOk('http://localhost:4747', 'localhost:4747'), true);
  for (const o of ['http://localhost:5000', 'http://evil.example', 'null', 'https://localhost:4747', 'http://127.0.0.1:4747']) assert.equal(originOk(o, 'localhost:4747'), false, o);
});

test('the public address is an https origin, read from the environment first, then the file the page saves', { skip: process.platform === 'win32' }, () => {
  const office = { origin: 'https://office.example.com', host: 'office.example.com' };
  for (const t of ['https://office.example.com', ' HTTPS://Office.Example.com/\n', 'https://office.example.com:443']) assert.deepEqual(parsePublicUrl(t), office, t);
  assert.deepEqual(parsePublicUrl('https://office.example.com:8443'), { origin: 'https://office.example.com:8443', host: 'office.example.com:8443' });
  for (const t of ['http://office.example.com', 'office.example.com', 'https://office.example.com/office', 'https://me@office.example.com', 'https://office.example.com?x=1',
    'https://office.example.com#k=1', 'https://office.example.com:0', 'https://office.example.com:70000', 'https://', 'ws://office.example.com', '', 'https://é.example', undefined, null])
    assert.equal(parsePublicUrl(t), null, String(t));

  const dir = tmp(), was = process.env.AGENT_OFFICE_PUBLIC_URL;
  try {
    delete process.env.AGENT_OFFICE_PUBLIC_URL;
    assert.equal(publicUrl(dir), null, 'none set');
    assert.equal(savePublicUrl('http://office.example.com', dir), null);
    assert.ok(!fs.existsSync(path.join(dir, 'public-url')), 'an http address is never saved');
    assert.deepEqual(savePublicUrl('https://Office.Example.com/', dir), office);
    assert.equal(fs.readFileSync(path.join(dir, 'public-url'), 'utf8'), 'https://office.example.com\n');
    assert.equal(fs.statSync(path.join(dir, 'public-url')).mode & 0o777, 0o600);
    assert.deepEqual(publicUrl(dir), office);
    process.env.AGENT_OFFICE_PUBLIC_URL = 'https://elsewhere.example.com';
    assert.equal(publicUrl(dir).host, 'elsewhere.example.com', 'the environment wins');
    process.env.AGENT_OFFICE_PUBLIC_URL = 'http://elsewhere.example.com';
    assert.equal(publicUrl(dir), null, 'an http address in the environment is ignored, not replaced by the file');
    delete process.env.AGENT_OFFICE_PUBLIC_URL;
    fs.writeFileSync(path.join(dir, 'public-url'), 'http://office.example.com\n');
    assert.equal(publicUrl(dir), null, 'an http address in the file is ignored');
  } finally {
    if (was === undefined) delete process.env.AGENT_OFFICE_PUBLIC_URL; else process.env.AGENT_OFFICE_PUBLIC_URL = was;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a public address this computer already answers to is ignored, so a visitor through the tunnel never passes for you', { skip: process.platform === 'win32' }, () => {
  const dir = tmp(), was = process.env.AGENT_OFFICE_PUBLIC_URL, local = h => hostOk(h, 4747, ['my-mac.local']);
  try {
    delete process.env.AGENT_OFFICE_PUBLIC_URL;
    for (const t of ['https://localhost:4747', 'https://127.0.0.1:4747', 'https://192.168.1.20:4747', 'https://My-Mac.local:4747']) {
      fs.writeFileSync(path.join(dir, 'public-url'), `${t}\n`);
      assert.equal(publicUrl(dir, local), null, t);
      assert.ok(publicUrl(dir), `${t} is a valid address otherwise`);
    }
    for (const t of ['https://office.example.com', 'https://localhost', 'https://my-mac.local:8443']) {
      fs.writeFileSync(path.join(dir, 'public-url'), `${t}\n`);
      assert.deepEqual(publicUrl(dir, local), parsePublicUrl(t), `${t}: not this computer's address on the office's port`);
    }
    process.env.AGENT_OFFICE_PUBLIC_URL = 'https://127.0.0.1:4747';
    assert.equal(publicUrl(dir, local), null, 'from the environment too');
  } finally {
    if (was === undefined) delete process.env.AGENT_OFFICE_PUBLIC_URL; else process.env.AGENT_OFFICE_PUBLIC_URL = was;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the public-url file is read only when it is a plain file, and saved over a link without writing through it', { skip: process.platform === 'win32' }, () => {
  const dir = tmp(), file = path.join(dir, 'public-url'), elsewhere = path.join(dir, 'elsewhere'), was = process.env.AGENT_OFFICE_PUBLIC_URL;
  try {
    delete process.env.AGENT_OFFICE_PUBLIC_URL;
    fs.writeFileSync(elsewhere, 'https://planted.example.com\n');
    fs.symlinkSync(elsewhere, file);
    assert.equal(publicUrl(dir), null, 'a link is not followed');
    fs.rmSync(file); fs.mkdirSync(file);
    assert.equal(publicUrl(dir), null, 'nor is a folder read');
    fs.rmSync(file, { recursive: true }); fs.symlinkSync(elsewhere, file);
    assert.deepEqual(savePublicUrl('https://office.example.com', dir), parsePublicUrl('https://office.example.com'));
    assert.equal(fs.readFileSync(elsewhere, 'utf8'), 'https://planted.example.com\n', 'the file the link named is untouched');
    assert.ok(fs.lstatSync(file).isFile(), 'the link was replaced by a plain file');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['elsewhere', 'public-url'], 'no file is left behind');
    assert.deepEqual(publicUrl(dir), parsePublicUrl('https://office.example.com'));
  } finally {
    if (was === undefined) delete process.env.AGENT_OFFICE_PUBLIC_URL; else process.env.AGENT_OFFICE_PUBLIC_URL = was;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('through the tunnel, Host must be the public address and Origin, if sent, that same https origin', () => {
  const url = parsePublicUrl('https://office.example.com');
  for (const [host, origin] of [['office.example.com', undefined], ['Office.Example.com', 'https://office.example.com'], ['office.example.com', 'HTTPS://OFFICE.EXAMPLE.COM']])
    assert.equal(publicOk(host, origin, url), true, `${host} ${origin}`);
  for (const [host, origin] of [['office.example.com', 'http://office.example.com'], ['office.example.com', 'https://evil.example'], ['office.example.com', 'null'],
    ['office.example.com:4747', undefined], ['evil.example', undefined], ['evil.example', 'https://office.example.com'], [undefined, undefined]])
    assert.equal(publicOk(host, origin, url), false, `${host} ${origin}`);
  assert.equal(publicOk('office.example.com', undefined, null), false, 'no public address: nothing reaches the office through it');
});

test('through the tunnel, the visitor must have reached Cloudflare over https', () => {
  for (const h of [{ 'x-forwarded-proto': 'https' }, { 'x-forwarded-proto': ' HTTPS ' }, { 'cf-visitor': '{"scheme":"https"}' }, { 'x-forwarded-proto': 'wss' },
    { 'x-forwarded-proto': 'http', 'cf-visitor': '{"scheme":"https"}' }])
    assert.equal(visitorHttps(h), true, JSON.stringify(h));
  for (const h of [{}, { 'x-forwarded-proto': 'http' }, { 'x-forwarded-proto': 'https, http' }, { 'cf-visitor': '{"scheme":"http"}' }, { 'cf-visitor': 'https' },
    { 'cf-visitor': '{"scheme":["https"]}' }, { 'cf-visitor': 'null' }, { 'x-forwarded-proto': ['https'] }])
    assert.equal(visitorHttps(h), false, JSON.stringify(h));
});

test('keys compare exactly, and the page offers its key as a WebSocket subprotocol', () => {
  assert.equal(same('abc', 'abc'), true);
  for (const [a, b] of [['abc', 'abd'], ['abc', 'ab'], [undefined, 'abc'], ['abc', undefined], [['abc'], 'abc']]) assert.equal(same(a, b), false);
  assert.equal(wsToken({ headers: { 'sec-websocket-protocol': 'agent-office, agent-office.token.k1' } }), 'k1');
  assert.equal(wsToken({ headers: {} }), undefined);
});

test('one-time sign-in codes are files any office redeems once, within a minute', { skip: process.platform === 'win32' }, () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'office-codes-')), 'data');
  try {
    // The same name the desktop app gives the file (desktop/src-tauri/src/auth.rs checks this vector too).
    assert.equal(codeFile('login', 'ab'.repeat(32), '/d'), '/d/login-codes/271a413bd339c5709fdceaec41f14f11e9fbfb5042d72d331c65f32b284cd09a');
    const code = issueCode('login', dir);
    assert.match(code, /^[0-9a-f]{64}$/);
    assert.equal(fs.statSync(path.join(dir, 'login-codes')).mode & 0o777, 0o700);
    assert.equal(fs.statSync(codeFile('login', code, dir)).mode & 0o777, 0o600);
    assert.ok(!redeemCode('nope', dir) && !redeemCode('0'.repeat(64), dir) && !redeemCode(undefined, dir));
    assert.deepEqual([codeKind(code), codeKind(' abcd-efgh '), codeKind('nope'), codeKind(undefined), codeKind({})], ['login', 'pair', null, null, null]);
    assert.ok(fs.existsSync(codeFile('login', code, dir)), 'telling its kind uses no code up');
    assert.equal(redeemCode(code, dir), 'login');
    assert.equal(redeemCode(code, dir), null, 'a code works once');
    const late = issueCode('login', dir);
    assert.equal(redeemCode(late, dir, Date.now() + 61_000), null, 'an expired code is refused');
    const linked = 'cd'.repeat(32);
    fs.symlinkSync(path.join(dir, 'ui-token'), codeFile('login', linked, dir));
    assert.equal(redeemCode(linked, dir), null, 'a symlink is not a code');
    fs.chmodSync(path.join(dir, 'login-codes'), 0o755);
    issueCode('login', dir);
    assert.equal(fs.statSync(path.join(dir, 'login-codes')).mode & 0o777, 0o700, 'a loosened folder is tightened');
  } finally { fs.rmSync(path.dirname(dir), { recursive: true, force: true }); }
});

test('pairing codes are 8 characters nobody mixes up, typed in any case with or without the dash, once, for 5 minutes', { skip: process.platform === 'win32' }, () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'office-pair-')), 'data');
  try {
    assert.equal(codeFile('pair', 'ABCDEFGH', '/d'), '/d/pair-codes/9ac2197d9258257b1ae8463e4214e4cd0a578bc1517f2415928b91be4283fc48');
    const seen = new Set();
    for (let i = 0; i < 300; i++) { const c = issueCode('pair', dir); assert.match(c, /^[A-Z2-9]{8}$/); for (const ch of c) seen.add(ch); }
    for (const ch of '01ILO') assert.ok(!seen.has(ch), `${ch} is never shown`);
    assert.equal(seen.size, 31, 'every other letter and digit is used');
    forgetCodes('pair', dir);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'pair-codes')), []);
    assert.equal(fs.statSync(path.join(dir, 'pair-codes')).mode & 0o777, 0o700);

    const typed = c => `  ${c.slice(0, 4).toLowerCase()}-${c.slice(4)} `;
    const a = issueCode('pair', dir), b = issueCode('pair', dir);
    assert.equal(fs.statSync(codeFile('pair', a, dir)).mode & 0o777, 0o600);
    assert.equal(redeemCode(typed(a), dir), 'pair');
    assert.equal(redeemCode(a, dir), null, 'a code works once');
    for (const c of ['ABCD-EFG', 'ABCD-EFGHJ', 'ABCD-EFG0', 'ABCD-EFGI', '']) assert.equal(redeemCode(c, dir), null, c);
    assert.equal(redeemCode(b, dir, Date.now() + 4 * 60_000), 'pair', 'still good after 4 minutes');
    const late = issueCode('pair', dir);
    assert.equal(redeemCode(late, dir, Date.now() + CODES.pair.lifeMs + 1000), null, 'an expired code is refused');
    const login = issueCode('login', dir), gone = issueCode('pair', dir);
    forgetCodes('pair', dir);
    assert.equal(redeemCode(gone, dir), null, 'forgotten');
    assert.equal(redeemCode(login, dir), 'login', 'forgetting pairing codes keeps sign-in links');
  } finally { fs.rmSync(path.dirname(dir), { recursive: true, force: true }); }
});

test('five wrong pairing codes from one client within a code\'s life pause that client for a minute, then the count starts over', () => {
  const wrong = wrongCodes(), t = 1_000_000, me = 'tunnel:203.0.113.7';
  for (let i = 0; i < 4; i++) assert.equal(wrong.add(me, t + i), null);
  assert.equal(wrong.paused(me, t + 4), 0, 'four wrong codes pause nothing');
  assert.equal(wrong.add(me, t + 5), 'client', 'the fifth starts a pause');
  assert.equal(wrong.paused(me, t + 5), 60_000);
  assert.equal(wrong.paused(me, t + 5 + 59_999), 1);
  assert.equal(wrong.paused(me, t + 5 + 60_000), 0, 'over after a minute');
  for (const other of ['tunnel:203.0.113.8', 'tunnel', 'local']) assert.equal(wrong.paused(other, t + 5), 0, `${other} is not paused`);
  assert.equal(wrong.add(me, t + 60_005), null, 'and the count starts over');
  const old = wrongCodes();
  for (let i = 0; i < 4; i++) old.add(me, t);
  assert.equal(old.add(me, t + CODES.pair.lifeMs), null, 'wrong codes older than a code\'s life no longer count');
});

test('wrong codes from many clients through the tunnel pause the tunnel, never this computer', () => {
  const wrong = wrongCodes({ tunnelLimit: 12 }), t = 1_000_000;
  for (let i = 0; i < 11; i++) assert.equal(wrong.add(`tunnel:10.0.0.${i}`, t + i), null, 'each client typed only one');
  for (let i = 0; i < 4; i++) assert.equal(wrong.add('local', t + 20 + i), null, 'this computer does not count toward the tunnel');
  assert.equal(wrong.add('tunnel:10.0.0.99', t + 30), 'tunnel', 'the twelfth from the tunnel pauses the tunnel');
  for (const c of ['tunnel:10.0.0.1', 'tunnel:192.0.2.1', 'tunnel']) assert.equal(wrong.paused(c, t + 30), 60_000, c);
  assert.equal(wrong.paused('local', t + 30), 0, 'this computer can still sign in');
  assert.equal(wrong.paused('tunnel:192.0.2.1', t + 30 + 60_000), 0, 'over after a minute');
  assert.equal(wrongCodes().tunnelLimit, 50);
});

test('at most maxClients clients are kept: idle ones go first, then the one heard from longest ago', () => {
  const wrong = wrongCodes({ maxClients: 3 }), t = 1_000_000, life = CODES.pair.lifeMs;
  wrong.add('tunnel:1', t); wrong.add('tunnel:2', t + life); wrong.add('tunnel:3', t + life);
  wrong.add('tunnel:4', t + life + 1);                               // tunnel:1 has nothing left to count: it goes
  assert.equal(wrong.size(), 3);
  for (let i = 0; i < 3; i++) wrong.add('tunnel:2', t + life + 2);  // tunnel:2 is heard from again: 4 wrong codes
  wrong.add('tunnel:5', t + life + 3);                               // none idle: tunnel:3, heard from longest ago, goes
  assert.equal(wrong.size(), 3);
  assert.equal(wrong.add('tunnel:2', t + life + 4), 'client', 'tunnel:2 kept its count');
  for (let i = 0; i < 10_000; i++) wrong.add(`tunnel:${i}`, t + life + 5);
  assert.equal(wrong.size(), 3, 'a flood of addresses never grows it');
});

test('a pairing client is this computer, or a visitor through the tunnel by the address Cloudflare gives', () => {
  assert.equal(pairingClient('local', { 'cf-connecting-ip': '203.0.113.7' }), 'local', 'the header means nothing on this computer');
  assert.equal(pairingClient('public', { 'cf-connecting-ip': '203.0.113.7' }), 'tunnel:203.0.113.7');
  assert.equal(pairingClient('public', { 'cf-connecting-ip': ' 2001:DB8::1 ' }), 'tunnel:2001:db8::1');
  for (const bad of [undefined, '', 'evil', 'x'.repeat(100), '1.2.3.4, 5.6.7.8', '1'.repeat(46)])
    assert.equal(pairingClient('public', { 'cf-connecting-ip': bad }), 'tunnel', String(bad));
});

test("the page's policy names each inline script by its hash, and no script that loads a file", () => {
  const hash = text => `'sha256-${crypto.createHash('sha256').update(text).digest('base64')}'`;
  const page = '<head><script>window.a = 1;</script><script src="js/app.js"></script></head>\n<body><script>\nif (1 < 2) go("</p>");\n</script></body>';
  assert.deepEqual(inlineScriptHashes(page), [hash('window.a = 1;'), hash('\nif (1 < 2) go("</p>");\n')]);
  assert.deepEqual(inlineScriptHashes('<script src="x.js"></script><p>no inline script</p>'), []);
  assert.deepEqual(inlineScriptHashes('<script>never closed'), []);
});
