import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PullRequests, pickPr, checksOf, repoOfRemote, changesPr, reasonOf } from './prs.js';

// tests/fixtures/gh-prs.json: what gh answers and the pull request the office shows. prs.rs checks the same file.
const FIXTURE = JSON.parse(fs.readFileSync(new URL('../tests/fixtures/gh-prs.json', import.meta.url), 'utf8'));
const FAKE_GH = fileURLToPath(new URL('../tests/fixtures/gh', import.meta.url));
const NOW = 1_796_904_000_000;     // 2026-12-10T12:00:00Z
const MIN = 60_000;
const FIELDS = '--json=number,title,url,state,isDraft,reviewDecision,statusCheckRollup,headRefOid,updatedAt';

const GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe', env: GIT_ENV }).toString().trim();
// A checkout on `branch` that tracks origin/`upstream` (null: never pushed), with origin at `remote`. Returns its HEAD.
function checkout(dir, { branch = 'feat/coupon', remote = 'https://github.com/acme/shop.git', upstream = branch } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main'); git(dir, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(dir, 'remote', 'add', 'origin', remote);
  if (branch !== 'main') git(dir, 'checkout', '-q', '-b', branch);
  if (upstream) { git(dir, 'update-ref', `refs/remotes/origin/${upstream}`, 'HEAD'); git(dir, 'branch', '-q', '-u', `origin/${upstream}`); }
  return git(dir, 'rev-parse', 'HEAD');
}
// A commit, pushed when `push`: what an agent's git push leaves in the checkout.
function commit(dir, push) {
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'more');
  if (push) git(dir, 'update-ref', `refs/remotes/origin/${git(dir, 'rev-parse', '--abbrev-ref', '@{u}').slice(7)}`, 'HEAD');
  return git(dir, 'rev-parse', 'HEAD');
}

// A folder with checkouts in it, and the fake gh answering from its prs.json: { branch: [pull requests] }.
function bench() {
  // Not the real path: on macOS that is under /private, outside os.tmpdir().
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'office-prs-')), ghDir = path.join(root, 'gh');
  fs.mkdirSync(ghDir);
  process.env.FAKE_GH_DIR = ghDir;
  const b = {
    root,
    prs: new PullRequests({ findGh: () => FAKE_GH }),
    answer: (branch, list) => { const f = path.join(ghDir, 'prs.json'), all = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {}; fs.writeFileSync(f, JSON.stringify({ ...all, [branch]: list })); },
    mode: m => fs.writeFileSync(path.join(ghDir, 'mode'), m),
    calls: () => { try { return fs.readFileSync(path.join(ghDir, 'calls'), 'utf8').split('\n').filter(Boolean); } catch { return []; } },
    done: () => fs.rmSync(root, { recursive: true, force: true }),
  };
  return b;
}
const pr = (number, state, more = {}) => ({ number, title: `Pull request ${number}`, url: `https://github.com/acme/shop/pull/${number}`, state, isDraft: false, reviewDecision: '',
  statusCheckRollup: [], headRefOid: '', updatedAt: '2026-12-10T09:00:00Z', ...more });
const RUNNING = [{ __typename: 'CheckRun', status: 'IN_PROGRESS', conclusion: '' }];
const PASSED = [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' }];

test('the pull request shown for each answer gh can give, the same as prs.rs shows', () => {
  for (const c of FIXTURE.cases) assert.deepEqual(pickPr(JSON.stringify(c.gh), c.head), c.pr, c.name);
  assert.throws(() => pickPr('not json', 'a1a1'));
  assert.throws(() => pickPr('{"message":"nope"}', 'a1a1'));
});

test('checks sum up the way GitHub shows them, and a remote on github.com gives its owner and name', () => {
  for (const c of FIXTURE.checks) assert.equal(checksOf(c.rollup), c.checks, JSON.stringify(c.rollup));
  for (const [url, repo] of FIXTURE.remotes) assert.equal(repoOfRemote(url), repo, url);
});

test('a push, or a pull request opened or merged, is news for GitHub; other commands are not', () => {
  for (const c of ['git push', 'git push -u origin feat/x', 'git -C ../shop push', 'GIT_SSH=x git push --force-with-lease', 'npm test && git push', 'gh pr create --fill', 'gh pr merge 12 --squash'])
    assert.equal(changesPr(c), true, c);
  for (const c of ['git pull', 'git commit -m "push it"', 'echo git push', 'gh pr view 12', 'gh pr list', 'git pushx', '', null])
    assert.equal(changesPr(c), false, String(c));
});

test('each way gh fails has its reason, for Customize to say in plain words', () => {
  assert.equal(reasonOf({ code: 'ENOENT' }), 'no-gh');
  assert.equal(reasonOf({ killed: true }), 'timeout');
  assert.equal(reasonOf({ code: 4 }), 'signed-out');
  assert.equal(reasonOf({ code: 1 }, 'HTTP 401: Bad credentials (https://api.github.com/graphql)'), 'signed-out');
  assert.equal(reasonOf({ code: 1 }, "GraphQL: Could not resolve to a Repository with the name 'a/b'."), 'no-repo');
  assert.equal(reasonOf({ code: 1 }, 'something else'), 'failed');
});

test('gh is asked about the branch a checkout pushed only while turned on, each value joined to its flag', async () => {
  const b = bench(), cwd = path.join(b.root, 'shop');
  try {
    checkout(cwd);
    b.answer('feat/coupon', FIXTURE.cases[0].gh);
    const sessions = [{ id: 's1', cwd, at: NOW }];
    await b.prs.tick(sessions, NOW);
    assert.deepEqual(b.calls(), [], 'off: nothing is asked');
    assert.deepEqual(b.prs.payload(), { on: false, prs: {}, sessions: { s1: 'acme/shop#feat/coupon' }, reason: null }, 'off, a card still knows its branch was pushed');

    b.prs.setOn(true);
    await b.prs.tick(sessions, NOW);
    assert.deepEqual(b.calls(), [`pr list --repo=acme/shop --head=feat/coupon --state=all --limit=5 ${FIELDS}`]);
    assert.deepEqual(b.prs.payload(), { on: true, prs: { 'acme/shop#feat/coupon': { repo: 'acme/shop', branch: 'feat/coupon', ...FIXTURE.cases[0].pr, at: NOW, stale: false, reason: null } },
      sessions: { s1: 'acme/shop#feat/coupon' }, reason: null });

    b.prs.setOn(false);
    assert.deepEqual(b.prs.payload().prs, {}, 'off forgets what was read');
    await b.prs.tick(sessions, NOW + 10 * MIN);
    assert.equal(b.calls().length, 1);
  } finally { b.done(); }
});

test('no call for a checkout never pushed, on a base branch, pushed elsewhere than GitHub, detached, or outside the home and temp folders', async () => {
  const b = bench(), at = name => path.join(b.root, name), saved = { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR };
  // An unset variable must stay unset: process.env turns undefined into the text "undefined". CI has no TMPDIR.
  const restore = () => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  try {
    checkout(at('local'), { upstream: null });
    checkout(at('main'), { branch: 'main' });
    checkout(at('lab'), { remote: 'git@gitlab.com:acme/shop.git' });
    checkout(at('loose')); git(at('loose'), 'checkout', '-q', '--detach');
    checkout(at('fork'), { upstream: null }); git(at('fork'), 'remote', 'add', 'mine', 'https://github.com/me/shop.git');
    git(at('fork'), 'update-ref', 'refs/remotes/mine/feat/coupon', 'HEAD'); git(at('fork'), 'branch', '-q', '-u', 'mine/feat/coupon');
    b.prs.setOn(true);
    await b.prs.tick(['local', 'main', 'lab', 'loose', 'fork'].map((n, i) => ({ id: n, cwd: at(n), at: NOW - i })), NOW);
    assert.deepEqual([b.calls(), b.prs.payload().sessions], [[], {}]);

    checkout(at('away'));
    const elsewhere = fs.mkdtempSync(path.join(b.root, 'elsewhere-'));
    process.env.HOME = process.env.TMPDIR = elsewhere;            // the checkout is now outside both
    await b.prs.tick([{ id: 'away', cwd: at('away'), at: NOW }], NOW);
    assert.deepEqual(b.calls(), [], 'a folder outside the home and temp folders is not read');
    restore();
    await b.prs.tick([{ id: 'away', cwd: at('away'), at: NOW }], NOW + 2 * MIN);
    assert.equal(b.calls().length, 1, 'the same checkout inside them is');
  } finally { restore(); b.done(); }
});

test('a branch named like an option stays the name given to --head', async () => {
  const b = bench(), cwd = path.join(b.root, 'shop');
  try {
    checkout(cwd, { branch: 'feat/x', upstream: '--web' });
    b.answer('--web', [pr(7, 'OPEN')]);
    b.prs.setOn(true);
    await b.prs.tick([{ id: 's1', cwd, at: NOW }], NOW);
    const args = b.calls()[0].split(' ');
    assert.ok(args.includes('--head=--web') && !args.includes('--web'), b.calls()[0]);
    assert.equal(b.prs.payload().prs['acme/shop#--web'].number, 7);
  } finally { b.done(); }
});

test('a branch is read every minute while checks run or after a push, every five minutes once settled, and no more once merged', async () => {
  const b = bench(), cwd = path.join(b.root, 'shop'), sessions = [{ id: 's1', cwd, at: NOW }];
  const readAt = async t => { const n = b.calls().length; await b.prs.tick(sessions, t); return b.calls().length > n; };
  try {
    const head = checkout(cwd);
    b.prs.setOn(true);
    b.answer('feat/coupon', [pr(112, 'OPEN', { statusCheckRollup: RUNNING })]);
    assert.equal(await readAt(NOW), true);
    assert.equal(await readAt(NOW + MIN - 1), false, 'checks running: not before a minute');
    b.answer('feat/coupon', [pr(112, 'OPEN', { statusCheckRollup: PASSED })]);
    assert.equal(await readAt(NOW + MIN), true);
    assert.equal(b.prs.payload().prs['acme/shop#feat/coupon'].checks, 'pass');
    assert.equal(await readAt(NOW + 6 * MIN - 1), false, 'settled: not before five minutes');
    assert.equal(await readAt(NOW + 6 * MIN), true);

    // The agent pushes, within a minute of the last look at its checkout: its command asks for a reading 5 s later,
    // and the branch is read each minute for ten minutes.
    let t = NOW + 6 * MIN + 10_000;
    const pushed = commit(cwd, true);
    b.prs.noteCommand(cwd, 'Bash', { command: 'git push' }, t);
    assert.equal(await readAt(t + 4999), false);
    assert.equal(await readAt(t + 5000), true, 'the push is read 5 s later');
    b.prs.noteCommand(cwd, 'Bash', { command: 'npm test' }, t + 10_000);
    assert.equal(await readAt(t + 15_000), false, 'other commands ask for nothing');
    assert.equal(await readAt(t + 5000 + MIN), true, 'a minute after the push, checks passing or not');

    b.answer('feat/coupon', [pr(112, 'MERGED', { headRefOid: pushed })]);
    t += 5000 + MIN + 10_000;
    b.prs.noteCommand(cwd, 'Bash', { command: 'gh pr merge 112 --squash' }, t);
    assert.equal(await readAt(t + 5000), true);
    assert.equal(b.prs.payload().prs['acme/shop#feat/coupon'].state, 'merged');
    assert.equal(await readAt(t + 60 * MIN), false, 'merged: read once, then no more');
    assert.notEqual(head, pushed);
  } finally { b.done(); }
});

test('the branch used again after its merge shows no pull request until a new one opens', async () => {
  const b = bench(), cwd = path.join(b.root, 'shop'), sessions = [{ id: 's1', cwd, at: NOW }];
  try {
    const head = checkout(cwd);
    b.answer('feat/coupon', [pr(98, 'MERGED', { headRefOid: head })]);
    b.prs.setOn(true);
    await b.prs.tick(sessions, NOW);
    assert.equal(b.prs.payload().prs['acme/shop#feat/coupon'].state, 'merged');
    commit(cwd, false);                                            // new work on the same branch
    await b.prs.tick(sessions, NOW + 2 * MIN);
    assert.equal(b.calls().length, 2, 'a new commit is read again, merged or not');
    assert.deepEqual(b.prs.payload().prs, {});
  } finally { b.done(); }
});

test('when gh fails, the last reading stays, marked stale with the reason, until gh answers again', async () => {
  const b = bench(), cwd = path.join(b.root, 'shop'), sessions = [{ id: 's1', cwd, at: NOW }], key = 'acme/shop#feat/coupon';
  try {
    checkout(cwd);
    b.answer('feat/coupon', [pr(112, 'OPEN', { statusCheckRollup: RUNNING })]);
    b.prs.setOn(true);
    await b.prs.tick(sessions, NOW);
    const good = b.prs.payload().prs[key];
    for (const [mode, reason, t] of [['signed-out', 'signed-out', NOW + MIN], ['garbage', 'failed', NOW + 2 * MIN], ['failed', 'failed', NOW + 3 * MIN]]) {
      b.mode(mode);
      await b.prs.tick(sessions, t);
      assert.deepEqual(b.prs.payload().prs[key], { ...good, stale: true, reason }, mode);
      assert.equal(b.prs.payload().reason, reason, mode);
    }
    b.mode('ok');
    await b.prs.tick(sessions, NOW + 4 * MIN);
    assert.deepEqual(b.prs.payload().prs[key], { ...good, at: NOW + 4 * MIN });
    assert.equal(b.prs.payload().reason, null);

    const none = new PullRequests({ findGh: () => null });
    none.setOn(true);
    await none.tick(sessions, NOW);
    assert.deepEqual(none.payload(), { on: true, prs: {}, sessions: { s1: key }, reason: 'no-gh' });
  } finally { b.done(); }
});

test('a branch no session is on is dropped, and at most the 12 branches heard from last are read', async () => {
  const b = bench(), main = path.join(b.root, 'shop');
  try {
    checkout(main, { branch: 'main' });
    const cwds = [];
    for (let i = 0; i < 13; i++) {
      const wt = path.join(b.root, `wt${i}`);
      git(main, 'worktree', 'add', '-q', '-b', `feat/${i}`, wt);
      git(wt, 'update-ref', `refs/remotes/origin/feat/${i}`, 'HEAD'); git(wt, 'branch', '-q', '-u', `origin/feat/${i}`);
      b.answer(`feat/${i}`, [pr(100 + i, 'OPEN')]);
      cwds.push(wt);
    }
    b.prs.setOn(true);
    const sessions = cwds.map((cwd, i) => ({ id: `s${i}`, cwd, at: NOW + i }));   // s0 was heard from first
    await b.prs.tick(sessions, NOW + 20);
    const heads = b.calls().map(c => /--head=(\S+)/.exec(c)[1]).sort();
    assert.equal(heads.length, 12);
    assert.ok(!heads.includes('feat/0'), 'the one heard from longest ago waits');
    assert.equal(Object.keys(b.prs.payload().sessions).length, 13, 'every card still knows its branch');

    await b.prs.tick(sessions.slice(1, 2), NOW + 30);
    assert.deepEqual(Object.keys(b.prs.payload().prs), ['acme/shop#feat/1'], 'the sessions on the others left');
    assert.deepEqual(b.prs.payload().sessions, { s1: 'acme/shop#feat/1' });
    await b.prs.tick([], NOW + 10 * MIN);
    assert.deepEqual([b.calls().length, b.prs.payload().prs], [12, {}]);
  } finally { b.done(); }
});
