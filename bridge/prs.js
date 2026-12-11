// Each agent's pull request: the one GitHub has for the branch its checkout pushed, with its checks and review, for
// the agent's card. GitHub CLI (gh) asks with its own sign-in, so the office keeps no GitHub token. This asks the
// internet, so it is off until you turn it on in Customize. Then the server asks only while an office page is on
// screen, only about branches pushed to github.com from checkouts in your home or temp folder, at most 12 of them, and
// keeps what it reads in memory only. desktop/src-tauri/src/prs.rs does the same.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { upstreamOf } from './changes.js';
import { trustedFolder } from './store.js';

const GH_MS = 8000;
const GIT_MS = 60_000;             // how long a checkout's branch reading is used
const SOON_MS = 5000;              // a push or a pull request command: read again this much later, when GitHub has it
const BUSY_MS = 60_000;            // checks still running, or pushed in the last RECENT_MS
const SETTLED_MS = 5 * 60_000;
const RECENT_MS = 10 * 60_000;
const RETRY_MS = 60_000;           // after gh failed
const MAX_BRANCHES = 12, MAX_TITLE = 120;
const FIELDS = 'number,title,url,state,isDraft,reviewDecision,statusCheckRollup,headRefOid,updatedAt';
// A pull request goes from another branch into one of these, so they have none of their own.
const BASE_BRANCHES = new Set(['main', 'master', 'develop', 'trunk']);
// GitHub's own rules: an account starts with a letter or digit, a repository name has letters, digits, - . and _.
const REPO = /^[A-Za-z0-9][\w-]{0,38}\/[\w.-]{1,100}$/;
// Where gh usually is, for an office started without a shell's PATH (the desktop app, opened from Finder).
const GH_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', path.join(os.homedir(), '.local/bin')];

// owner/name of a remote on github.com, in any form git takes it (https://, ssh://, git@github.com:owner/name), with
// or without .git; null for another host. prs.rs reads remotes the same way.
const GITHUB_HOSTS = ['github.com', 'www.github.com'], REMOTE_SCHEMES = ['https', 'http', 'ssh', 'git', 'git+ssh'];
export function repoOfRemote(url) {
  const s = String(url ?? '').trim(), scheme = s.indexOf('://');
  let host, rest;
  if (scheme >= 0) {
    if (!REMOTE_SCHEMES.includes(s.slice(0, scheme).toLowerCase())) return null;
    const after = s.slice(scheme + 3), slash = after.indexOf('/');
    if (slash < 0) return null;
    [host, rest] = [after.slice(0, slash), after.slice(slash + 1)];
  } else {
    const colon = s.indexOf(':');
    if (colon < 0 || s.slice(0, colon).includes('/')) return null;
    [host, rest] = [s.slice(0, colon), s.slice(colon + 1)];
  }
  host = host.slice(host.lastIndexOf('@') + 1).split(':')[0].toLowerCase();   // without a user, a password or a port
  const name = rest.replace(/\/$/, '').replace(/\.git$/, '');
  return GITHUB_HOSTS.includes(host) && REPO.test(name) ? name : null;
}

// The branch a checkout pushed, as upstreamOf (changes.js) reads it: { key, repo, branch, head, pushed }, or null when
// there is no pull request to look for: a base branch, or an origin that isn't on github.com.
export function branchOf(up) {
  const repo = up && repoOfRemote(up.origin);
  return repo && !BASE_BRANCHES.has(up.branch) ? { key: `${repo}#${up.branch}`, repo, branch: up.branch, head: up.head, pushed: up.pushed } : null;
}

// A shell command that pushes, or opens or merges a pull request: GitHub has news about the branch a moment later.
// Like isMerge in store.js, it reads each command of a line, after any VAR=value.
export function changesPr(command) {
  return String(command ?? '').split(/&&|\|\||[;|\n]/).some(part => {
    const w = part.trim().split(/\s+/); while (w.length && /^\w+=/.test(w[0])) w.shift();
    if (w[0] === 'gh') return w[1] === 'pr' && (w[2] === 'create' || w[2] === 'merge');
    if (w[0] !== 'git') return false;
    let i = 1; while (i < w.length && w[i].startsWith('-')) i += w[i] === '-C' || w[i] === '-c' ? 2 : 1;
    return w[i] === 'push';
  });
}

// One pull request's checks, the way GitHub sums them up: any failure fails, else any still running runs.
const CHECK = { SUCCESS: 'pass', NEUTRAL: 'pass', SKIPPED: 'pass', STALE: 'pass',
  FAILURE: 'fail', ERROR: 'fail', TIMED_OUT: 'fail', CANCELLED: 'fail', ACTION_REQUIRED: 'fail', STARTUP_FAILURE: 'fail',
  PENDING: 'running', EXPECTED: 'running', QUEUED: 'running', IN_PROGRESS: 'running', WAITING: 'running', REQUESTED: 'running' };
const RANK = ['none', 'pass', 'running', 'fail'];
export function checksOf(rollup) {
  let worst = 0;
  for (const c of Array.isArray(rollup) ? rollup : []) {
    const end = c?.__typename === 'StatusContext' ? c.state : c?.status === 'COMPLETED' ? c.conclusion : c?.status;
    worst = Math.max(worst, RANK.indexOf(CHECK[end] || 'pass'));
  }
  return RANK[worst];
}
const STATE = { OPEN: 'open', MERGED: 'merged', CLOSED: 'closed' };
const REVIEW = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes', REVIEW_REQUIRED: 'waiting' };
const cut = s => { const c = [...String(s ?? '')]; return c.length > MAX_TITLE ? c.slice(0, MAX_TITLE - 1).join('') + '…' : c.join(''); };

// `gh pr list --head <branch> --state all --json …FIELDS`, newest first: the open pull request, else the newest merged
// or closed one, but only while the checkout is still on the commit it had. A branch name used again for new work has
// no pull request yet. null when there is none; throws when gh's answer isn't a list.
export function pickPr(out, head) {
  const list = JSON.parse(out);
  if (!Array.isArray(list)) throw new Error('not a list');
  const prs = list.filter(p => p && typeof p === 'object' && STATE[p.state] && Number.isSafeInteger(p.number) && p.number > 0);
  const last = prs.filter(p => p.state !== 'OPEN').sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))[0];
  const p = prs.find(p => p.state === 'OPEN') || (last?.headRefOid === head ? last : null);
  if (!p) return null;
  // The card links to it, so only a page on GitHub.
  const url = typeof p.url === 'string' && p.url.startsWith('https://github.com/') ? p.url : '';
  return { number: p.number, title: cut(p.title), url, state: STATE[p.state], draft: p.isDraft === true, checks: checksOf(p.statusCheckRollup), review: REVIEW[p.reviewDecision] || 'none' };
}

export function ghPath(dirs = [...(process.env.PATH || '').split(path.delimiter), ...GH_DIRS]) {
  for (const d of dirs.filter(Boolean)) {
    const p = path.join(d, 'gh');
    try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch {}
  }
  return null;
}
// Why gh gave no answer, for Customize to say in plain words.
export function reasonOf(err, stderr = '') {
  if (err.code === 'ENOENT') return 'no-gh';
  if (err.killed) return 'timeout';
  if (err.code === 4 || /gh auth login|Bad credentials|HTTP 401/i.test(stderr)) return 'signed-out';
  if (/Could not resolve to a Repository|HTTP 404/i.test(stderr)) return 'no-repo';
  return 'failed';
}
// Arguments only, never a shell, and every value joined to its flag, so a branch named like an option stays a name.
function ask(gh, { repo, branch, head }) {
  return new Promise((resolve, reject) => {
    if (!gh) { reject(Object.assign(new Error('no gh'), { reason: 'no-gh' })); return; }
    execFile(gh, ['pr', 'list', `--repo=${repo}`, `--head=${branch}`, '--state=all', '--limit=5', `--json=${FIELDS}`],
      { timeout: GH_MS, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' } },
      (err, stdout, stderr) => {
        if (err) { reject(Object.assign(new Error('gh failed'), { reason: reasonOf(err, String(stderr)) })); return; }
        try { resolve(pickPr(stdout, head)); } catch { reject(Object.assign(new Error('unreadable'), { reason: 'failed' })); }
      });
  });
}

// What the office knows: which branch each session is on, and the pull request of each branch it watches.
// sessions: [{ id, cwd, at }], at being when the session was last heard from. tick reads what is due; payload is what
// the pages get. findGh is where gh is, looked for again on each read, so installing it needs no restart.
export class PullRequests {
  constructor({ findGh = ghPath } = {}) {
    this.on = false;
    this.findGh = findGh;
    this.git = new Map();          // cwd → { at, branch }: branchOf, read at `at`
    this.soon = new Map();         // cwd → when to read its branch again, after a push or a pull request command
    this.watch = new Map();        // key → { ...branchOf, pushedAt, nextAt, pr }; nextAt is Infinity once merged or closed
    this.sessions = new Map();     // session id → key
    this.reason = null;            // why the last ask failed, until one works
    this.busy = false;
  }

  // Off forgets every pull request; the branches stay, so a card can still offer to turn it on.
  setOn(on) {
    this.on = !!on;
    if (!this.on) { this.watch.clear(); this.reason = null; }
  }

  noteCommand(cwd, tool, input, now = Date.now()) {
    if (tool === 'Bash' && changesPr(input?.command)) this.soon.set(cwd, now + SOON_MS);
  }

  // A read already under way is not started twice: the next tick catches up.
  async tick(sessions, now = Date.now()) {
    if (this.busy) return;
    this.busy = true;
    try { await this.read(sessions, now); } finally { this.busy = false; }
  }

  async read(sessions, now) {
    const cwds = new Set(sessions.map(s => s.cwd).filter(trustedFolder)), forced = new Set();
    for (const cwd of this.git.keys()) if (!cwds.has(cwd)) this.git.delete(cwd);
    for (const cwd of this.soon.keys()) if (!cwds.has(cwd)) this.soon.delete(cwd);
    await Promise.all([...cwds].map(async cwd => {
      const soon = (this.soon.get(cwd) ?? Infinity) <= now, last = this.git.get(cwd);
      if (last && now - last.at < GIT_MS && !soon) return;
      if (soon) this.soon.delete(cwd);
      const branch = branchOf(await upstreamOf(cwd));
      this.git.set(cwd, { at: now, branch });
      if (soon && branch) forced.add(branch.key);
    }));

    // The branches of the sessions heard from last come first.
    this.sessions = new Map();
    const watched = new Map();
    for (const s of [...sessions].sort((a, b) => b.at - a.at)) {
      const b = this.git.get(s.cwd)?.branch; if (!b) continue;
      this.sessions.set(s.id, b.key);
      if (watched.size < MAX_BRANCHES && !watched.has(b.key)) watched.set(b.key, b);
    }
    if (!this.on) return;
    for (const key of this.watch.keys()) if (!watched.has(key)) this.watch.delete(key);   // no session on it any more
    for (const [key, b] of watched) {
      const w = this.watch.get(key);
      if (!w) { this.watch.set(key, { ...b, pushedAt: forced.has(key) ? now : 0, nextAt: now, pr: null }); continue; }
      // A push, a new commit or a command that changed the pull request: read it now, and keep reading it often.
      if (forced.has(key) || w.pushed !== b.pushed) w.pushedAt = now;
      if (forced.has(key) || w.pushed !== b.pushed || w.head !== b.head) Object.assign(w, { head: b.head, pushed: b.pushed, nextAt: now });
    }

    const due = [...this.watch.values()].filter(w => w.nextAt <= now);
    if (!due.length) return;
    const gh = this.findGh();
    const got = await Promise.all(due.map(w => ask(gh, w).then(pr => ({ pr }), err => ({ reason: err.reason || 'failed' }))));
    if (!this.on) return;          // turned off meanwhile: forget what came back
    due.forEach((w, i) => {
      if (this.watch.get(w.key) !== w) return;
      const { pr, reason } = got[i];
      if (reason) { if (w.pr) w.pr = { ...w.pr, stale: true, reason }; w.nextAt = now + RETRY_MS; return; }
      w.pr = pr && { repo: w.repo, branch: w.branch, ...pr, at: now, stale: false, reason: null };
      w.nextAt = pr && pr.state !== 'open' ? Infinity
        : now + (pr?.checks === 'running' || now - w.pushedAt < RECENT_MS ? BUSY_MS : SETTLED_MS);
    });
    this.reason = got.find(g => g.reason)?.reason || null;
  }

  // What the pages get: { on, prs: key → pull request, sessions: session id → key, reason }.
  payload() {
    const prs = {};
    for (const [key, w] of this.watch) if (w.pr) prs[key] = w.pr;
    return { on: this.on, prs, sessions: Object.fromEntries(this.sessions), reason: this.reason };
  }
}
