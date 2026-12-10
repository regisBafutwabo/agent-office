// The Fix Bench: the pull requests on one GitHub repository that one author, such as Cursor's cloud agents (app/cursor),
// opens, or that wait for your review. GitHub CLI (gh) reads them with its own sign-in, so the office keeps no GitHub
// token. This is the one place the office asks the internet for something: only once you pick a repository, only while
// a page asks, and at most once a minute. desktop/src-tauri/src/fixes.rs does the same.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dataDir, readOwnFile, writeOwnFile } from './auth.js';

const GH_MS = 8000;
const CACHE_MS = 60_000;           // every page shares a reading this fresh
const FETCH = 100;                 // pull requests asked for, of each kind, to count them
const MAX_OPEN = 20, MAX_MERGED = 10, MAX_TITLE = 120;
const WEEK_MS = 7 * 24 * 3600_000;
const CONFIG_FILE = 'fix-bench.json';
export const DEFAULT_AUTHOR = 'app/cursor';
// Which pull requests: { kind: 'author', author } opens, or { kind: 'review' }, the ones waiting for gh's account.
export const DEFAULT_FILTER = { kind: 'author', author: DEFAULT_AUTHOR };
// GitHub's own rules: an account starts with a letter or digit, a repository name has letters, digits, - . and _.
const REPO = /^[A-Za-z0-9][\w-]{0,38}\/[\w.-]{1,100}$/, AUTHOR = /^(app\/)?[A-Za-z0-9][\w-]{0,38}$/;
// Where gh usually is, for an office started without a shell's PATH (the desktop app, opened from Finder).
const GH_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', path.join(os.homedir(), '.local/bin')];

// {repo, filter}, or null when a name isn't one GitHub could have. No author means app/cursor, and a file saved before
// there were filters, {repo, author}, is read as that author's.
export function parseConfig(v) {
  const repo = String(v?.repo ?? '').trim(), f = v?.filter, authorOf = a => String(a ?? '').trim() || DEFAULT_AUTHOR;
  const filter = f == null ? { kind: 'author', author: authorOf(v?.author) }
    : f.kind === 'review' ? { kind: 'review' } : f.kind === 'author' ? { kind: 'author', author: authorOf(f.author) } : null;
  return REPO.test(repo) && filter && (filter.kind === 'review' || AUTHOR.test(filter.author)) ? { repo, filter } : null;
}
// AGENT_OFFICE_FIX_REPO, else the file the page saves; null while the bench is off.
export function fixConfig(dir = dataDir()) {
  if (process.env.AGENT_OFFICE_FIX_REPO) { const c = parseConfig({ repo: process.env.AGENT_OFFICE_FIX_REPO }); return c && { ...c, env: true }; }
  try { return parseConfig(JSON.parse(readOwnFile(path.join(dir, CONFIG_FILE)))); } catch { return null; }
}
// What the page saved: an empty repository turns the bench off. null when the names aren't valid.
export function saveConfig(v, dir = dataDir()) {
  last = null;
  if (!String(v?.repo ?? '').trim()) { fs.rmSync(path.join(dir, CONFIG_FILE), { force: true }); return { repo: null, filter: DEFAULT_FILTER }; }
  const c = parseConfig(v);
  if (c) writeOwnFile(dir, CONFIG_FILE, JSON.stringify(c) + '\n');
  return c;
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
const cut = s => { const c = [...String(s ?? '')]; return c.length > MAX_TITLE ? c.slice(0, MAX_TITLE - 1).join('') + '…' : c.join(''); };
const list = out => { const l = JSON.parse(out); if (!Array.isArray(l)) throw new Error('not a list'); return l.filter(p => p && typeof p === 'object'); };
// `gh pr list --json number,title,url,headRefName,isDraft,updatedAt,statusCheckRollup --state open`, newest first.
export function parseOpen(out) {
  const all = list(out);
  return { openCount: all.length, open: all.slice(0, MAX_OPEN).map(p => ({ number: Number(p.number), title: cut(p.title), url: String(p.url ?? ''),
    branch: String(p.headRefName ?? ''), draft: !!p.isDraft, checks: checksOf(p.statusCheckRollup), updatedAt: String(p.updatedAt ?? '') })) };
}
// `gh pr list --json number,title,url,mergedAt --state merged --search merged:>=…`: the last week's, latest first.
export function parseMerged(out) {
  const all = list(out).sort((a, b) => String(b.mergedAt ?? '').localeCompare(String(a.mergedAt ?? '')));
  return { mergedCount: all.length, merged: all.slice(0, MAX_MERGED).map(p => ({ number: Number(p.number), title: cut(p.title), url: String(p.url ?? ''), mergedAt: String(p.mergedAt ?? '') })) };
}

export function ghPath(dirs = [...(process.env.PATH || '').split(path.delimiter), ...GH_DIRS]) {
  const exe = process.platform === 'win32' ? 'gh.exe' : 'gh';
  for (const d of dirs.filter(Boolean)) {
    const p = path.join(d, exe);
    try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch {}
  }
  return null;
}
// Why gh gave no list, for the page to say in plain words.
export function reasonOf(err, stderr = '') {
  if (err.code === 'ENOENT') return 'no-gh';
  if (err.killed) return 'timeout';
  if (err.code === 4 || /gh auth login|Bad credentials|HTTP 401/i.test(stderr)) return 'signed-out';
  if (/Could not resolve to a Repository|HTTP 404/i.test(stderr)) return 'no-repo';
  return 'failed';
}
// Arguments only, never a shell, and every value joined to its flag, so a name can't pass for an option.
const run = (gh, args) => new Promise((resolve, reject) => execFile(gh, args,
  { timeout: GH_MS, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' } },
  (err, stdout, stderr) => err ? reject(Object.assign(new Error('gh failed'), { reason: reasonOf(err, String(stderr)) })) : resolve(stdout)));

async function read({ repo, filter }, gh, now) {
  if (!gh) throw Object.assign(new Error('no gh'), { reason: 'no-gh' });
  const since = new Date(now - WEEK_MS).toISOString().slice(0, 10);
  // gh's search reads @me as the account gh is signed in with.
  const ask = [`--repo=${repo}`, filter.kind === 'review' ? '--search=review-requested:@me' : `--author=${filter.author}`, `--limit=${FETCH}`];
  // Both run at once; when both fail, the open list's reason is the one told, as fixes.rs does. A merged pull request
  // waits for no one's review, so the review view has no merged list.
  const [open, merged] = (await Promise.allSettled([
    run(gh, ['pr', 'list', ...ask, '--state=open', '--json=number,title,url,headRefName,isDraft,updatedAt,statusCheckRollup']),
    filter.kind === 'author' && run(gh, ['pr', 'list', ...ask, '--state=merged', `--search=merged:>=${since}`, '--json=number,title,url,mergedAt'])]))
    .map(r => { if (r.status === 'rejected') throw r.reason; return r.value; });
  let got; try { got = { ...parseOpen(open), ...(merged && parseMerged(merged)) }; } catch { throw Object.assign(new Error('unreadable'), { reason: 'failed' }); }
  // Asked by author, GitHub searches, and a search finds nothing in a repository it can't see too: tell those apart.
  if (!got.openCount && !got.mergedCount) await run(gh, ['api', `repos/${repo}`, '--jq=.full_name']);
  return got;
}

// The bench for the page. A reading that fails keeps showing the last good one, marked stale, with the reason.
let last = null;                   // { key, at, promise, good }
export function fixes(dir = dataDir(), { gh, now = Date.now() } = {}) {
  const cfg = fixConfig(dir);
  if (!cfg) return Promise.resolve({ ok: false, reason: 'off', repo: null, filter: DEFAULT_FILTER });
  const { repo, filter } = cfg, env = !!cfg.env, key = JSON.stringify([repo, filter]);
  if (last?.key === key && now - last.at < CACHE_MS) return last.promise;
  const entry = { key, at: now, good: last?.key === key ? last.good : null };
  entry.promise = read(cfg, gh || ghPath(), now).then(
    got => { entry.good = { ...got, at: Date.now() }; return { ok: true, repo, filter, env, stale: false, ...entry.good }; },
    err => entry.good ? { ok: true, repo, filter, env, stale: true, reason: err.reason || 'failed', ...entry.good }
      : { ok: false, repo, filter, env, reason: err.reason || 'failed', at: Date.now() });
  last = entry;
  return entry.promise;
}
