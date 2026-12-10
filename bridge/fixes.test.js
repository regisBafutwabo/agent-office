import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { parseConfig, fixConfig, saveConfig, checksOf, parseOpen, parseMerged, reasonOf, ghPath, fixes, repoOfRemote, mergeRepos, repoChoices, parseAuthors, authorChoices } from './fixes.js';

// A stand-in for gh that answers from tests/fixtures/gh-prs.json, the shape `gh pr list --json` gives, with made-up pull requests.
const GH = fileURLToPath(new URL('../tests/fixtures/gh', import.meta.url));
const PRS = JSON.parse(fs.readFileSync(new URL('../tests/fixtures/gh-prs.json', import.meta.url), 'utf8'));
const DAY = 24 * 3600_000, NOW = Date.parse('2026-12-10T12:00:00Z');
function office() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-fixes-')), fake = path.join(dir, 'fake');
  fs.mkdirSync(fake); process.env.FAKE_GH_DIR = fake;
  return { dir, gh: (mode = 'ok') => fs.writeFileSync(path.join(fake, 'mode'), mode), calls: () => { try { return fs.readFileSync(path.join(fake, 'calls'), 'utf8').trim().split('\n'); } catch { return []; } },
    done: () => { delete process.env.FAKE_GH_DIR; fs.rmSync(dir, { recursive: true, force: true }); } };
}

const by = author => ({ kind: 'author', author }), REVIEW = { kind: 'review' };
test('a repository and an author must be names GitHub could have; no author means Cursor', () => {
  assert.deepEqual(parseConfig({ repo: ' acme/shop ' }), { repo: 'acme/shop', filter: by('app/cursor') });
  assert.deepEqual(parseConfig({ repo: 'my-org/web.app_2', filter: by(' octocat ') }), { repo: 'my-org/web.app_2', filter: by('octocat') });
  assert.deepEqual(parseConfig({ repo: 'acme/shop', filter: { kind: 'author' } }).filter, by('app/cursor'));
  assert.deepEqual(parseConfig({ repo: 'acme/shop', filter: { kind: 'review', author: 'octocat' } }), { repo: 'acme/shop', filter: REVIEW });
  assert.deepEqual(parseConfig({ repo: 'acme/shop', author: 'app/renovate' }).filter, by('app/renovate'), 'a file saved before there were filters');
  for (const repo of ['', 'shop', 'acme/shop/pulls', 'https://github.com/acme/shop', 'acme/ shop', 'acme/shop;rm', 'ácme/shop', '-x/shop', 'acme.co/shop', `a/${'x'.repeat(101)}`, null])
    assert.equal(parseConfig({ repo }), null, String(repo));
  for (const author of ['bot/cursor', 'app/', 'me me', '--help', 'app/cursor;x']) {
    assert.equal(parseConfig({ repo: 'acme/shop', author }), null, author);
    assert.equal(parseConfig({ repo: 'acme/shop', filter: by(author) }), null, author);
  }
  for (const filter of ['review', { kind: 'mine' }, {}, [], 1])
    assert.equal(parseConfig({ repo: 'acme/shop', filter }), null, JSON.stringify(filter));
});

test('the setting lives in a private file, never read through a link, and an empty repository turns the bench off', () => {
  const o = office(), file = path.join(o.dir, 'fix-bench.json');
  try {
    assert.equal(fixConfig(o.dir), null, 'off until a repository is set');
    assert.equal(saveConfig({ repo: 'acme/shop;rm -rf' }, o.dir), null);
    assert.ok(!fs.existsSync(file));
    assert.deepEqual(saveConfig({ repo: 'acme/shop', filter: by('') }, o.dir), { repo: 'acme/shop', filter: by('app/cursor') });
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(file, 'utf8'), '{"repo":"acme/shop","filter":{"kind":"author","author":"app/cursor"}}\n', 'the file fixes.rs writes');
    assert.deepEqual(fixConfig(o.dir), { repo: 'acme/shop', filter: by('app/cursor') });
    saveConfig({ repo: 'acme/shop', filter: REVIEW }, o.dir);
    assert.deepEqual(fixConfig(o.dir), { repo: 'acme/shop', filter: REVIEW });
    fs.writeFileSync(file, '{"repo":"acme/shop","author":"octocat"}\n');
    assert.deepEqual(fixConfig(o.dir), { repo: 'acme/shop', filter: by('octocat') }, 'a file saved before there were filters');
    const elsewhere = path.join(o.dir, 'elsewhere.json');
    fs.writeFileSync(elsewhere, JSON.stringify({ repo: 'planted/repo' })); fs.rmSync(file); fs.symlinkSync(elsewhere, file);
    assert.equal(fixConfig(o.dir), null, 'a link is not followed');
    saveConfig({ repo: 'acme/shop' }, o.dir);
    assert.equal(JSON.parse(fs.readFileSync(elsewhere, 'utf8')).repo, 'planted/repo', 'the file the link named is untouched');
    assert.ok(fs.lstatSync(file).isFile());
    assert.deepEqual(saveConfig({ repo: '' }, o.dir), { repo: null, filter: by('app/cursor') });
    assert.ok(!fs.existsSync(file)); assert.equal(fixConfig(o.dir), null);
    process.env.AGENT_OFFICE_FIX_REPO = 'acme/api';
    assert.deepEqual(fixConfig(o.dir), { repo: 'acme/api', filter: by('app/cursor'), env: true });
  } finally { delete process.env.AGENT_OFFICE_FIX_REPO; o.done(); }
});

test('checks sum up the way GitHub shows them, and long titles are cut', () => {
  assert.equal(checksOf([]), 'none'); assert.equal(checksOf(undefined), 'none');
  const run = (conclusion, status = 'COMPLETED') => ({ __typename: 'CheckRun', status, conclusion });
  assert.equal(checksOf([run('SUCCESS'), run('SKIPPED'), { __typename: 'StatusContext', state: 'SUCCESS' }]), 'pass');
  assert.equal(checksOf([run('SUCCESS'), run('', 'QUEUED')]), 'running');
  assert.equal(checksOf([run('', 'IN_PROGRESS'), run('TIMED_OUT')]), 'fail', 'a failure wins over a check still running');
  assert.equal(checksOf([{ __typename: 'StatusContext', state: 'PENDING' }]), 'running');
  assert.equal(checksOf([{ __typename: 'StatusContext', state: 'ERROR' }, run('SUCCESS')]), 'fail');
  const { open, openCount } = parseOpen(JSON.stringify(PRS.open));
  assert.equal(openCount, 5);
  assert.deepEqual(open.map(p => [p.number, p.checks, p.draft]), [[412, 'pass', false], [411, 'fail', false], [409, 'running', false], [407, 'none', true], [405, 'running', false]]);
  assert.deepEqual(open[0], { number: 412, title: 'fix: keep the cart total when a coupon expires mid-checkout', url: 'https://github.com/acme/shop/pull/412', branch: 'cursor/cart-coupon-expiry-7f3a', draft: false, checks: 'pass', updatedAt: '2026-12-09T08:12:40Z' });
  assert.equal([...open[4].title].length, 120); assert.ok(open[4].title.endsWith('…'));
  const many = Array.from({ length: 30 }, (_, i) => ({ ...PRS.open[0], number: i }));
  assert.deepEqual([parseOpen(JSON.stringify(many)).open.length, parseOpen(JSON.stringify(many)).openCount], [20, 30]);
  assert.deepEqual(parseMerged(JSON.stringify(PRS.merged)).merged.map(p => p.number), [404, 403], 'latest merge first');
  assert.throws(() => parseOpen('{"message":"nope"}'));
});

test('gh reads both lists for the last week, and pages share one reading for a minute', async () => {
  const o = office();
  try {
    o.gh('ok'); saveConfig({ repo: 'acme/shop' }, o.dir);
    const r = await fixes(o.dir, { gh: GH, now: NOW });
    assert.equal(r.ok, true); assert.equal(r.stale, false);
    assert.deepEqual([r.repo, r.filter, r.openCount, r.mergedCount, r.open.length, r.merged[0].number], ['acme/shop', by('app/cursor'), 5, 2, 5, 404]);
    const calls = o.calls();
    assert.equal(calls.length, 2, calls.join('\n'));
    assert.ok(calls.every(c => c.startsWith('pr list --repo=acme/shop --author=app/cursor --limit=100 ')), calls.join('\n'));
    assert.ok(calls.some(c => c.includes('--state=merged --search=merged:>=2026-12-03 ')), calls.join('\n'));
    await fixes(o.dir, { gh: GH, now: NOW + 59_000 });
    assert.equal(o.calls().length, 2, 'within a minute: the same reading');
    await fixes(o.dir, { gh: GH, now: NOW + 61_000 });
    assert.equal(o.calls().length, 4);
    o.gh('empty'); saveConfig({ repo: 'acme/shop', filter: by('app/renovate') }, o.dir);
    const none = await fixes(o.dir, { gh: GH, now: NOW });
    assert.deepEqual([none.ok, none.openCount, none.mergedCount, none.filter], [true, 0, 0, by('app/renovate')]);
    assert.match(o.calls().at(-1), /^api repos\/acme\/shop /, 'nothing found: the repository is checked');
  } finally { o.done(); }
});

test('the review view reads the open pull requests that wait for gh\'s account, and no merged list', async () => {
  const o = office();
  try {
    o.gh('ok'); saveConfig({ repo: 'acme/shop', filter: REVIEW }, o.dir);
    const r = await fixes(o.dir, { gh: GH, now: NOW });
    assert.deepEqual([r.ok, r.filter, r.openCount, r.open.map(p => [p.number, p.checks])], [true, REVIEW, 2, [[415, 'pass'], [398, 'running']]]);
    assert.ok(!('mergedCount' in r) && !('merged' in r), 'a merged pull request waits for no one');
    assert.deepEqual(o.calls(), ['pr list --repo=acme/shop --search=review-requested:@me --limit=100 --state=open --json=number,title,url,headRefName,isDraft,updatedAt,statusCheckRollup']);
    o.gh('empty'); saveConfig({ repo: 'acme/shop', filter: REVIEW }, o.dir);
    assert.deepEqual([(await fixes(o.dir, { gh: GH, now: NOW })).openCount, o.calls().at(-1)], [0, 'api repos/acme/shop --jq=.full_name'], 'nothing found: the repository is checked');
  } finally { o.done(); }
});

test('each way gh fails has its reason; after a good reading the list stays, marked stale', async () => {
  const o = office();
  try {
    saveConfig({ repo: 'acme/shop' }, o.dir);
    for (const [mode, reason] of [['signed-out', 'signed-out'], ['no-repo', 'no-repo'], ['garbage', 'failed']]) {
      o.gh(mode); saveConfig({ repo: 'acme/shop' }, o.dir);
      const r = await fixes(o.dir, { gh: GH, now: NOW });
      assert.deepEqual({ ...r, at: typeof r.at }, { ok: false, repo: 'acme/shop', filter: by('app/cursor'), env: false, reason, at: 'number' }, mode);
    }
    saveConfig({ repo: 'acme/shop' }, o.dir);
    assert.equal((await fixes(o.dir, { gh: path.join(o.dir, 'no-such-gh'), now: NOW })).reason, 'no-gh');
    assert.equal(reasonOf(Object.assign(new Error('x'), { killed: true, signal: 'SIGTERM' })), 'timeout');
    assert.equal(reasonOf(Object.assign(new Error('x'), { code: 1 }), 'HTTP 401: Bad credentials (https://api.github.com/graphql)'), 'signed-out');
    assert.equal(reasonOf(Object.assign(new Error('x'), { code: 1 }), "GraphQL: Could not resolve to a Repository with the name 'a/b'. (repository)"), 'no-repo');

    o.gh('ok'); saveConfig({ repo: 'acme/shop' }, o.dir);
    const good = await fixes(o.dir, { gh: GH, now: NOW });
    o.gh('signed-out');
    const stale = await fixes(o.dir, { gh: GH, now: NOW + 61_000 });
    assert.deepEqual({ ...stale, stale: false, reason: undefined }, { ...good, reason: undefined }, 'the last good list, read at its own time');
    assert.deepEqual([stale.stale, stale.reason], [true, 'signed-out']);
    saveConfig({ repo: '' }, o.dir);
    assert.deepEqual(await fixes(o.dir, { gh: GH }), { ok: false, reason: 'off', repo: null, filter: by('app/cursor') });
  } finally { o.done(); }
});

test('a GitHub remote gives its owner/name in any form git takes; other hosts give none', () => {
  for (const url of ['https://github.com/acme/shop.git', 'https://github.com/acme/shop', 'https://github.com/acme/shop/', 'http://www.github.com/acme/shop.git/',
    'https://x-access-token:s3cret@github.com/acme/shop.git', 'git@github.com:acme/shop.git', 'github.com:acme/shop', 'ssh://git@github.com/acme/shop',
    'ssh://git@GitHub.com:22/acme/shop.git', 'git://github.com/acme/shop.git', ' git+ssh://git@github.com/acme/shop.git\n'])
    assert.equal(repoOfRemote(url), 'acme/shop', url);
  assert.equal(repoOfRemote('git@github.com:My-Org/web.app.git'), 'My-Org/web.app', 'the case GitHub gave, and dots in the name');
  for (const url of ['git@gitlab.com:acme/shop.git', 'https://github.example.com/acme/shop.git', 'https://github.com.evil.test/acme/shop', 'https://notgithub.com/acme/shop',
    'file:///srv/git/shop.git', '/srv/git/shop.git', '../shop', 'https://github.com/acme', 'https://github.com/acme/shop/pulls', 'https://github.com/acme/shop;rm', 'git@github.com:/acme/shop', '', null])
    assert.equal(repoOfRemote(url), null, String(url));
});

test('the office\'s repositories come first, then GitHub\'s, each once whatever its case, at most 100', () => {
  assert.deepEqual(mergeRepos(['acme/shop', 'acme/api', 'acme/shop'], ['acme/docs', 'ACME/Shop', 'acme/API', 'octo-org/infra']),
    [{ repo: 'acme/shop', from: 'office' }, { repo: 'acme/api', from: 'office' }, { repo: 'acme/docs', from: 'github' }, { repo: 'octo-org/infra', from: 'github' }]);
  const many = mergeRepos(['a/office'], Array.from({ length: 150 }, (_, i) => `a/r${i}`));
  assert.deepEqual([many.length, many[0], many[99]], [100, { repo: 'a/office', from: 'office' }, { repo: 'a/r98', from: 'github' }]);
});

test('the repositories to pick from: the office\'s checkouts by their origin, then gh\'s, read again after five minutes', async () => {
  const o = office(), T = NOW + 10 * DAY, git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'ignore' });
  try {
    const checkout = (name, remote) => { const d = path.join(o.dir, name); fs.mkdirSync(d); git(d, 'init', '-q'); if (remote) git(d, 'remote', 'add', 'origin', remote); return d; };
    const cwds = [checkout('api', 'https://github.com/acme/api.git'), checkout('lab', 'git@gitlab.com:acme/lab.git'), checkout('none'), checkout('shop', 'git@github.com:acme/shop.git'),
      path.join(o.dir, 'gone'), path.join(o.dir, 'api')];
    o.gh('ok');
    const r = await repoChoices(cwds, { gh: GH, now: T });
    assert.deepEqual(r, { reason: null, repos: [{ repo: 'acme/api', from: 'office' }, { repo: 'acme/shop', from: 'office' },
      { repo: 'octo-org/infra', from: 'github' }, { repo: 'acme/docs', from: 'github' }] }, 'ACME/Shop and acme/api are in the office already');
    assert.deepEqual(o.calls(), ['api user/repos?affiliation=owner,collaborator,organization_member&sort=pushed&per_page=100 --jq=.[].full_name']);
    await repoChoices(cwds, { gh: GH, now: T + 4 * 60_000 });
    assert.equal(o.calls().length, 1, 'within five minutes: the same list from GitHub');
    await repoChoices(cwds, { gh: GH, now: T + 6 * 60_000 });
    assert.equal(o.calls().length, 2);

    o.gh('signed-out');
    const T2 = T + DAY;
    assert.deepEqual(await repoChoices(cwds, { gh: GH, now: T2 }), { reason: 'signed-out', repos: [{ repo: 'acme/api', from: 'office' }, { repo: 'acme/shop', from: 'office' }] });
    assert.equal((await repoChoices([], { gh: path.join(o.dir, 'no-such-gh'), now: T2 })).reason, 'no-gh');
    o.gh('ok');
    assert.equal((await repoChoices([], { gh: GH, now: T2 + 1000 })).repos.length, 4, 'a failure is not kept: signed in, the list comes at once');
  } finally { o.done(); }
});

test('the authors to pick from: who opens pull requests on the repository, the most first, bots marked', async () => {
  assert.deepEqual(parseAuthors(JSON.stringify(PRS.authors)), [{ author: 'app/cursor', bot: true, count: 4 }, { author: 'octocat', bot: false, count: 2 },
    { author: 'app/dependabot', bot: true, count: 2 }, { author: 'hubot', bot: false, count: 1 }], 'octocat\'s newest is newer than dependabot\'s');
  assert.deepEqual(parseAuthors(JSON.stringify([{ author: null }, { author: { login: '--help' } }, { author: { login: 'ok-name' } }, 7])), [{ author: 'ok-name', bot: false, count: 1 }]);
  assert.throws(() => parseAuthors('not json'));

  const o = office(), T = NOW + 20 * DAY;
  try {
    for (const bad of ['', 'acme', 'acme/shop;rm', '--repo=x/y', null]) assert.equal(authorChoices(bad, { gh: GH, now: T }), null, String(bad));
    o.gh('ok');
    const r = await authorChoices(' acme/shop ', { gh: GH, now: T });
    assert.deepEqual([r.repo, r.reason, r.authors.map(a => a.author)], ['acme/shop', null, ['app/cursor', 'octocat', 'app/dependabot', 'hubot']]);
    assert.deepEqual(o.calls(), ['pr list --repo=acme/shop --state=all --limit=100 --json=author']);
    await authorChoices('acme/shop', { gh: GH, now: T + 59_000 });
    assert.equal(o.calls().length, 1, 'within a minute: the same list');
    await authorChoices('acme/api', { gh: GH, now: T + 59_000 });
    assert.equal(o.calls().length, 2, 'another repository: its own list');
    o.gh('no-repo');
    assert.deepEqual(await authorChoices('acme/gone', { gh: GH, now: T }), { repo: 'acme/gone', authors: [], reason: 'no-repo' });
    o.gh('garbage');
    assert.equal((await authorChoices('acme/gone', { gh: GH, now: T })).reason, 'failed', 'a failure is not kept');
  } finally { o.done(); }
});

test('gh is found on the PATH first, then where it is usually installed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-gh-'));
  try {
    const plain = path.join(dir, 'plain'), bin = path.join(dir, 'bin'); fs.mkdirSync(plain); fs.mkdirSync(bin);
    fs.writeFileSync(path.join(plain, 'gh'), 'not runnable', { mode: 0o644 }); fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\n', { mode: 0o755 });
    assert.equal(ghPath([plain, path.join(dir, 'none'), bin]), path.join(bin, 'gh'));
    assert.equal(ghPath([plain]), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
