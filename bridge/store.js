// Turns raw Claude Code hook payloads into a small, UI-friendly model of sessions and subagents.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validTty, validChat, validUuid, validT3Thread } from './focus.js';
import { readTranscript, MESSAGE_CHARS } from './transcript.js';
import { FOUND_WINDOW_MS, promptTitle, delegatedBy } from './discover.js';
import { editOf } from './changes.js';

const STALE_MS = 6 * 60 * 60 * 1000;   // forget sessions that went silent (crashed without SessionEnd)
const RECENT_MAX = 200;
const TOUCHED_MAX = 500;               // edited files remembered per session, over all its agents
const TRANSCRIPT_RECHECK_MS = 5_000;    // between prompts and stops, re-read the transcript at most this often
const TASK_WAIT_MS = 2 * 60 * 1000;    // how long a launched Task/Agent call waits for its subagent to show up
const LATE_HOOK_MS = 10 * 1000;        // hooks post in parallel: a stopped subagent's last tool event can land after its SubagentStop
// An agent that says it works but sends no news this long has gone quiet: a command that hangs, or an agent that died.
const QUIET_MS = 5 * 60 * 1000;        // thinking, or any tool call but a command
const QUIET_BASH_MS = 10 * 60 * 1000;  // a command: Claude Code moves one to the background after its timeout, 10 minutes at most
const QUIET_SPARE_MS = 60 * 1000;      // a command given a longer timeout gets that long and this much more
const SLEPT_MS = 60 * 1000;            // rescans this far apart: the computer slept, and silence from before then doesn't count

const clip = (s, n = 140) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// No project folder: a tool's background helper (Codex's app runs one in "/" when it opens), not a chat you started.
const isHelperDir = cwd => !cwd || cwd === '/';

// A git worktree (T3 Code's delegates, Claude Code's --worktree) points back to its main checkout in its .git file.
// Agents in any checkout of one repo share that repo's floor and name; their own folder stays their cwd.
// Read once per folder, like desktop/src-tauri/src/store.rs: there a read in Documents waits on macOS's folder prompt.
const checkouts = new Map();
export function mainCheckout(cwd) {
  if (!checkouts.has(cwd)) checkouts.set(cwd, readCheckout(cwd));
  return checkouts.get(cwd);
}
// cwd comes from a hook payload, so only a plain absolute folder inside the home or temp folder is read.
// A repo elsewhere (another disk, /opt) keeps its worktrees on floors of their own. Matches store.rs trusted_folder.
function readCheckout(cwd) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || cwd.split(/[\\/]/).includes('..')) return cwd;
  const dir = path.resolve(cwd);
  for (const root of [os.homedir(), os.tmpdir()]) {
    if (root && dir.startsWith(root + path.sep)) {
      try {
        const m = /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/][^\\/]+[\\/]?\s*$/.exec(fs.readFileSync(path.join(dir, '.git'), 'utf8'));
        return m ? m[1] : cwd;
      } catch (_) { return cwd; }
    }
  }
  return cwd;
}
// The same rule, for the folders prs.js runs git in. readCheckout keeps its own copy of the check right before the
// read, where code scanning can see it.
export function trustedFolder(cwd) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || cwd.split(/[\\/]/).includes('..')) return false;
  const dir = path.resolve(cwd);
  return [os.homedir(), os.tmpdir()].some(root => root && dir.startsWith(root + path.sep));
}

// T3 Code runs delegates in ~/.t3/worktrees/<project>/t3-<id>: name those after the project, not the id, even once the worktree is gone.
export function projectName(cwd) {
  const t3 = /[\\/]\.t3[\\/]worktrees[\\/]([^\\/]+)[\\/][^\\/]+[\\/]?$/.exec(cwd || '');
  return t3 ? t3[1] : path.basename(cwd || '') || 'session';
}

// Multica (multica.ai) runs each task in <root>/<workspace>-<12 hex>/<issue or "task">-<12 hex>/workdir, where the root
// is multica_workspaces plus the profile it serves. Its tasks share their workspace's floor, and a task names its issue.
// Returns { home, workspace, issue } or null. Matches desktop/src-tauri/src/store.rs multica_task.
const MULTICA_TASK = /^(.*[\\/]multica_workspaces[^\\/]*[\\/]([^\\/]+)-[0-9a-f]{12})[\\/]([^\\/]+)-[0-9a-f]{12}[\\/]workdir[\\/]?$/;
export function multicaTask(cwd) {
  const m = MULTICA_TASK.exec(cwd || '');
  return m ? { home: m[1], workspace: m[2], issue: /^[a-z][a-z0-9]*-[0-9]+$/i.test(m[3]) ? m[3].toUpperCase() : null } : null;
}

// The Multica agent's name and the issue, in place of the long system prompt Multica starts every task with.
export function multicaTitle({ agent, issue }) {
  return [agent, issue].filter(Boolean).join(' · ') || null;
}

export function entrypointLabel(raw) {
  if (!raw || raw === 'unknown') return 'unknown';
  if (/^t3[- ]?code$/i.test(raw)) return 't3-code';   // Claude's CLAUDE_CODE_ENTRYPOINT and Codex's originator ("T3 Code")
  if (raw.includes('desktop')) return 'desktop';
  if (raw === 'cli') return 'terminal';
  if (raw.startsWith('sdk')) return 'sdk';
  return raw;
}

// A short human description of what a tool call is doing.
export function summarizeTool(name, input = {}, cwd = '') {
  const rel = p => { if (!p) return ''; const r = cwd ? path.relative(cwd, p) : p; return r && !r.startsWith('..') ? r : p; };
  switch (name) {
    case 'Bash': return clip(input.command, 120);
    case 'Read': case 'Edit': case 'Write': case 'NotebookEdit': return rel(input.file_path || input.notebook_path);
    case 'Grep': return `"${clip(input.pattern, 60)}"${input.path ? ' in ' + rel(input.path) : ''}`;
    case 'Glob': return clip(input.pattern, 80);
    case 'WebFetch': return clip(input.url, 100);
    case 'WebSearch': return `"${clip(input.query, 80)}"`;
    case 'Task': case 'Agent': return clip(`${input.subagent_type || 'agent'}: ${input.description || ''}`, 100);
    case 'TodoWrite': return 'updating the task list';
    default:
      if (name?.startsWith('mcp__')) { const [, server, tool] = name.split('__'); return `${server} · ${tool}`; }
      return '';
  }
}

// The files a finished edit changed, named like summarizeTool names them. A Codex patch can change several (adapters.js).
const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit']);
function editedFiles(tool, input, cwd) {
  if (!EDIT_TOOLS.has(tool)) return [];
  const paths = Array.isArray(input?.file_paths) ? input.file_paths : [input?.file_path || input?.notebook_path];
  return [...new Set(paths.filter(p => typeof p === 'string' && p).map(p => summarizeTool('Edit', { file_path: p }, cwd)))];
}

// How long a tool call may run with no news. A command sent to the background returns at once, so its timeout doesn't count.
function callLimit(tool, input = {}) {
  if (tool !== 'Bash') return QUIET_MS;
  const timeout = typeof input?.timeout === 'number' && !input.run_in_background ? input.timeout : 0;
  return Math.max(QUIET_BASH_MS, timeout + QUIET_SPARE_MS);
}

// A tool call that merges work: a PR merge (gh or a GitHub MCP tool), or merging a branch.
// Pulling main into a branch is only syncing, and `gh pr merge --auto` merges later, so neither counts.
const SYNC_REF = /^(main|master|trunk|develop|(origin|upstream)\/.+)$/;
export function isMerge(tool, input = {}) {
  if (tool?.startsWith('mcp__')) return /merge_pull_request|merge_pr$/.test(tool);
  if (tool !== 'Bash') return false;
  return String(input.command || '').split(/&&|\|\||[;|\n]/).some(part => {
    const w = part.trim().split(/\s+/); while (w.length && /^\w+=/.test(w[0])) w.shift();
    if (w[0] === 'gh') return w[1] === 'pr' && w[2] === 'merge' && !w.includes('--auto') && !w.includes('--disable-auto');
    if (w[0] !== 'git') return false;
    let i = 1; while (i < w.length && w[i].startsWith('-')) i += w[i] === '-C' || w[i] === '-c' ? 2 : 1;
    if (w[i] !== 'merge') return false;
    const args = w.slice(i + 1), refs = args.filter(x => !x.startsWith('-')).map(x => x.replace(/^['"]|['"]$/g, ''));
    if (args.includes('--abort') || args.includes('--quit')) return false;
    return args.includes('--continue') || (refs.length > 0 && !refs.some(r => SYNC_REF.test(r)));
  });
}

export class Store {
  constructor(read = readTranscript) { this.sessions = new Map(); this.recent = []; this.read = read; this.transcriptChecks = new Map(); this.pendingTasks = new Map();
    this.ended = new Set(); this.codexIds = new Set(); this.stoppedSubs = new Map(); this.settled = new Map();
    this.showCode = true;   // off: edited lines are never kept or sent, only file names   // ended logs and imported hooks mustn't bring sessions back
    this.quietTick = 0; this.wokeAt = 0; this.quietMs = null; }   // see quiet(); quietMs replaces every limit there (browser tests)

  // Imported Claude hooks can report a Codex thread without the tool header. Only an exact
  // thread-id match proves it's the same session; sharing a project or terminal doesn't.
  claimCodex(agent, id) {
    if (agent !== 'codex' || !id.startsWith('codex:')) return null;
    const raw = id.slice(6); this.codexIds.add(raw);
    if (this.sessions.get(raw)?.agent !== 'claude-code') return null;
    this.sessions.delete(raw); this.transcriptChecks.delete(raw); this.pendingTasks.delete(raw);
    this.recent = this.recent.filter(e => e.sessionId !== raw);
    return raw;
  }

  // Which of the session's agents edited which file, and when last: { file, agentId, agent, at }, newest last. `recent`
  // forgets edits after a while and a subagent leaves when it is done, but the war room still shows who touched a file.
  touch(s, sub, files, at) {
    const agentId = sub ? sub.id : null;
    s.touched = [...(s.touched || []).filter(t => t.agentId !== agentId || !files.includes(t.file)),
      ...files.map(file => ({ file, agentId, agent: sub ? sub.task || sub.type : null, at }))].slice(-TOUCHED_MAX);
  }

  // SubagentStart has no task description, but the parent's Task/Agent call just before it does.
  // Remember those calls and hand each new subagent the oldest one of its type.
  rememberTask(sid, input, now) {
    const q = (this.pendingTasks.get(sid) || []).filter(t => now - t.at < TASK_WAIT_MS);
    q.push({ type: input?.subagent_type || '', task: clip(input?.description, 40), at: now });
    this.pendingTasks.set(sid, q);
  }

  claimTask(sid, type, now) {
    const q = (this.pendingTasks.get(sid) || []).filter(t => now - t.at < TASK_WAIT_MS);
    let i = q.findIndex(t => t.type && t.type === type);
    if (i < 0) i = q.findIndex(t => !t.type || !type);
    const [t] = i < 0 ? [] : q.splice(i, 1);
    this.pendingTasks.set(sid, q);
    return t?.task || null;
  }

  // The chat's title and last messages from its transcript; until it has a title, its first prompt stands in.
  // Returns true when the messages changed, so only those events carry them.
  refreshTranscript(s, p, type) {
    const before = JSON.stringify(s.messages || []);
    if (type === 'UserPromptSubmit' && p.prompt) {
      if (!s.firstPrompt) s.firstPrompt = promptTitle(p.prompt);
      if (!s.delegatedBy) s.delegatedBy = delegatedBy(p.prompt);
      // The hook can fire before the prompt reaches the transcript: show it right away.
      const text = clip(p.prompt, MESSAGE_CHARS), m = s.messages || (s.messages = []);
      if (!m.length || m[m.length - 1].role !== 'user' || m[m.length - 1].text !== text) m.push({ role: 'user', text });
    }
    const now = Date.now(), last = this.transcriptChecks.get(s.id) || 0;
    const due = ['SessionStart', 'UserPromptSubmit', 'Stop'].includes(type) || now - last > TRANSCRIPT_RECHECK_MS;
    if (p.transcript_path && due) {
      this.transcriptChecks.set(s.id, now);
      const t = this.read(p.transcript_path);
      if (t) { if (t.title) s.transcriptTitle = t.title; if (t.messages.length && type !== 'UserPromptSubmit') s.messages = t.messages; if (t.context) s.context = t.context; }
    }
    s.title = s.multica ? multicaTitle(s.multica) || s.transcriptTitle || 'Multica task' : s.transcriptTitle || s.firstPrompt || null;
    return JSON.stringify(s.messages || []) !== before;
  }

  // No pruning here: the server's rescan prunes and tells every open page who left. Dropped here, they'd stay on the others.
  snapshot() {
    // recentMax and now let a page tell how far back `recent` reaches, on its own clock.
    return { sessions: [...this.sessions.values()].map(s => ({ ...s, subagents: Object.values(s.subagents) })), recent: this.recent.slice(), recentMax: RECENT_MAX, now: Date.now() };
  }

  // Returns the ids of the sessions it dropped, for the server to tell the pages.
  prune() {
    const now = Date.now(), gone = [];
    // Found in a log and never heard from (fromLog): gone once the log goes quiet (it may have been a closed chat).
    for (const [id, s] of this.sessions) if (now - s.lastEventAt > (s.fromLog ? FOUND_WINDOW_MS : STALE_MS)) { this.sessions.delete(id); this.transcriptChecks.delete(id); this.pendingTasks.delete(id); gone.push(id); }
    for (const [k, at] of this.stoppedSubs) if (now - at > LATE_HOOK_MS) this.stoppedSubs.delete(k);
    return gone;
  }

  // A permission request answered from the office: the session (or subagent) stops waiting.
  resolveWaiting(sessionId, agentId, activity) {
    const s = this.sessions.get(sessionId); if (!s) return null;
    const target = agentId ? s.subagents[agentId] : s; if (!target) return null;
    target.status = 'thinking'; target.activity = activity;
    target.lastEventAt = s.lastEventAt = Date.now();               // its silence starts now, not when it asked
    const e = { type: 'PermissionResolved', sessionId, at: Date.now(), agentId: agentId || null, agentType: null, message: activity,
      session: { id: s.id, agent: s.agent, cwd: s.cwd, home: s.home || s.cwd, project: s.project, title: s.title || null, entrypoint: s.entrypoint, permissionMode: s.permissionMode, status: s.status, activity: s.activity } };
    this.recent.push(e); if (this.recent.length > RECENT_MAX) this.recent.shift();
    return e;
  }

  // Chats archived in the Claude desktop app (discover.js archivedChats) leave now: no SessionEnd arrives for them.
  // Not added to `ended`, so a chat you unarchive and pick up again comes back with its next hook. Returns their ids.
  dropArchived(ids) {
    const gone = [...this.sessions.keys()].filter(id => ids.has(id));
    for (const id of gone) { this.sessions.delete(id); this.transcriptChecks.delete(id); this.pendingTasks.delete(id); }
    return gone;
  }

  // Sessions whose T3 Code thread you settled, archived or deleted (t3.js threadsGone: thread → when) leave now: T3 Code
  // sends no SessionEnd. Only when that came after the session's last news, so an agent that works on in a thread you
  // put away earlier stays. Its log can't bring it back until it writes again; its next hook can. Returns their ids.
  dropSettled(goneAt) {
    const gone = [...this.sessions.values()].filter(s => goneAt.get(s.t3Thread) > s.lastEventAt);
    for (const s of gone) { this.settled.set(s.id, goneAt.get(s.t3Thread)); this.sessions.delete(s.id); this.transcriptChecks.delete(s.id); this.pendingTasks.delete(s.id); }
    return gone.map(s => s.id);
  }

  // A hook-driven session the log can still correct, since a hook never reports these:
  // where it runs (Codex hooks don't say, its log does), and a turn that ended without a Stop hook (a failed run).
  // Only a log written after the last hook can end a turn, so an earlier turn's end never cuts a new one short.
  correctFromLog(s, f) {
    const where = s.entrypoint === 'unknown' ? entrypointLabel(f.entrypoint) : 'unknown';
    const over = f.ended && f.at > s.lastEventAt && !['done', 'idle'].includes(s.status);
    if (where === 'unknown' && !over) return false;
    if (where !== 'unknown') s.entrypoint = where;
    if (over) { s.status = 'done'; s.activity = 'Finished'; s.tool = s.call = s.quiet = null; s.lastEventAt = f.at; }
    return true;
  }

  // A chat found in its log (discover.js): add it, or refresh it while no hook has reported on it.
  // Returns a SessionFound event when something on screen changes; otherwise hooks win over logs (but see correctFromLog).
  adopt(f) {
    if (f.agent === 'claude-code' && this.codexIds.has(f.id)) return null;
    const replacesSessionId = !isHelperDir(f.cwd) ? this.claimCodex(f.agent, f.id) : null;
    if (this.ended.has(f.id) || f.at <= (this.settled.get(f.id) ?? -Infinity)) return null;
    let s = this.sessions.get(f.id), isNew = !s;
    if (s && !s.fromLog && !this.correctFromLog(s, f)) return null;
    if (isNew && isHelperDir(f.cwd)) return null;
    if (isNew) {
      const home = mainCheckout(f.cwd);
      s = { id: f.id, agent: f.agent, cwd: f.cwd, home, project: f.project || projectName(home), entrypoint: entrypointLabel(f.entrypoint),
            startedAt: f.at, lastEventAt: f.at, status: f.status, activity: f.activity, permissionMode: 'default', subagents: {}, tool: null,
            title: f.title || null, transcriptTitle: f.title || null, messages: f.messages, fromLog: true, delegatedBy: f.delegatedBy || null };
      this.sessions.set(f.id, s);
    } else if (s.fromLog) {
      s.lastEventAt = Math.max(s.lastEventAt, f.at);
      if (!s.delegatedBy && f.delegatedBy) s.delegatedBy = f.delegatedBy;
      const title = f.title || s.transcriptTitle || null, messages = f.messages.length ? f.messages : s.messages;
      const changed = s.status !== f.status || s.activity !== f.activity || JSON.stringify(s.messages) !== JSON.stringify(messages) || s.title !== title;
      Object.assign(s, { status: f.status, activity: f.activity, messages, transcriptTitle: title, title });
      if (!changed) return null;
    }
    const e = { type: 'SessionFound', sessionId: s.id, at: Date.now(), agentId: null, agentType: null, message: isNew ? 'Already running' : null,
      session: { id: s.id, agent: s.agent, app: s.app || null, term: s.term || null, chat: s.chat || null, t3Thread: s.t3Thread || null, delegatedBy: s.delegatedBy || null, cwd: s.cwd, home: s.home || s.cwd, project: s.project, title: s.title, merged: !!s.merged,
                 entrypoint: s.entrypoint, permissionMode: s.permissionMode, status: s.status, activity: s.activity, messages: s.messages } };
    if (replacesSessionId) e.replacesSessionId = replacesSessionId;
    if (isNew) { this.recent.push(e); if (this.recent.length > RECENT_MAX) this.recent.shift(); }   // only the arrival goes in the feed
    return e;
  }

  // Subagents a found chat's logs show at work (discover.js runningSubs) that no hook told us about walk in, and leave
  // once the logs say they finished. Returns the events to pass on.
  adoptSubs(f) {
    const s = this.sessions.get(f.id), now = Date.now(), subs = f.subs || [], events = []; if (!s) return events;
    const ev = (type, sub) => ({ type, sessionId: s.id, at: now, agentId: sub.id, agentType: sub.type, agentTask: sub.task, message: null });
    for (const x of subs) {
      if (s.subagents[x.id] || now - (this.stoppedSubs.get(`${s.id}\n${x.id}`) ?? -Infinity) < LATE_HOOK_MS) continue;
      s.subagents[x.id] = { id: x.id, type: x.type, task: x.task, status: 'working', activity: 'Working', startedAt: x.at, fromLog: true };
      events.push(ev('SubagentStart', x));
    }
    for (const sub of Object.values(s.subagents)) if (sub.fromLog && !subs.some(x => x.id === sub.id)) { delete s.subagents[sub.id]; events.push(ev('SubagentStop', sub)); }
    return events;
  }

  // Found agents a poll no longer reports (Ollama unloaded the model) leave now, not after the usual quiet spell.
  // Returns their ids.
  retire(agent, keep) {
    const gone = [...this.sessions.values()].filter(s => s.agent === agent && s.fromLog && !keep.includes(s.id)).map(s => s.id);
    for (const id of gone) { this.sessions.delete(id); this.transcriptChecks.delete(id); this.pendingTasks.delete(id); }
    return gone;
  }

  // Agents that say they work but sent no news for too long. The rescan calls this; it returns a Quiet event for each one
  // that just went quiet, once a spell. Its next hook ends the spell (ingest), and so does a log that ends its turn.
  quiet(now = Date.now()) {
    if (this.quietTick && now - this.quietTick > SLEPT_MS) this.wokeAt = now;
    this.quietTick = now;
    // Silence is normal while it waits on you, rests, or only its log reports on it, and for a main agent waiting on its
    // subagents: they keep their own clocks.
    const limit = (s, a) => {
      if (a.fromLog || !['thinking', 'working'].includes(a.status)) return null;
      const delegating = a === s && ['Task', 'Agent'].includes(a.call?.tool)
        && (Object.keys(s.subagents).length > 0 || (this.pendingTasks.get(s.id) || []).some(t => now - t.at < TASK_WAIT_MS));
      return delegating ? null : this.quietMs ?? a.call?.limit ?? QUIET_MS;
    };
    const events = [];
    for (const s of this.sessions.values()) {
      if (!s.reportsTools) continue;   // a tool that reports only turns (LearnHarness): its silence says nothing
      for (const a of [s, ...Object.values(s.subagents)]) {
        const max = limit(s, a), since = Math.max(a.lastEventAt, this.wokeAt), sub = a === s ? null : a;
        if (a.quiet || max == null || now - since <= max) continue;
        a.quiet = { since, tool: a.call?.tool || null, summary: a.call?.summary || null };
        const e = { type: 'Quiet', sessionId: s.id, at: now, agentId: sub?.id || null, agentType: sub?.type || null, agentTask: sub?.task || null, ...a.quiet,
          session: { id: s.id, agent: s.agent, cwd: s.cwd, home: s.home || s.cwd, project: s.project, title: s.title || null, entrypoint: s.entrypoint, permissionMode: s.permissionMode, status: s.status, activity: s.activity } };
        this.recent.push(e); if (this.recent.length > RECENT_MAX) this.recent.shift();
        events.push(e);
      }
    }
    return events;
  }

  // Returns the normalized event (or null if the payload is unusable).
  // projectDir is CLAUDE_PROJECT_DIR from the hook; it stays put when the session cds into a subfolder.
  // origin: { app, term, tty, chat, t3Thread } from the hook scripts, used for "Open in …" and "Open chat",
  // and multicaAgent, the name of the Multica agent that runs the session.
  ingest(p, entrypoint, projectDir, agent = 'claude-code', origin = {}) {
    const type = p.hook_event_name, sid = p.session_id;
    if (!type || !sid) return null;
    if (agent === 'claude-code' && this.codexIds.has(sid)) return null;
    const replacesSessionId = !isHelperDir(projectDir || p.cwd || '') ? this.claimCodex(agent, sid) : null;
    const now = Date.now();
    let s = this.sessions.get(sid);
    if (!s) {
      const root = projectDir || p.cwd || '';
      if (isHelperDir(root)) return null;
      const task = multicaTask(root), home = task ? task.home : mainCheckout(root);
      s = { id: sid, agent, cwd: root, home, project: task ? task.workspace : projectName(home), entrypoint: entrypointLabel(entrypoint),
            startedAt: now, lastEventAt: now, status: 'idle', activity: 'Session started', permissionMode: p.permission_mode || 'default',
            subagents: {}, tool: null, multica: task ? { agent: null, issue: task.issue } : null };
      this.sessions.set(sid, s);
    }
    const multicaAgent = clip(origin.multicaAgent, 40);
    if (multicaAgent) (s.multica ||= { agent: null, issue: null }).agent = multicaAgent;
    s.lastEventAt = now; s.fromLog = false; this.settled.delete(sid);
    if (p.permission_mode) s.permissionMode = p.permission_mode;
    if (s.multica) s.entrypoint = 'multica';
    else if (entrypoint && entrypoint !== 'unknown') s.entrypoint = entrypointLabel(entrypoint);
    if (origin.app) s.app = origin.app;
    if (origin.term) s.term = origin.term;
    if (validTty(origin.tty)) s.tty = origin.tty;
    if (validChat(origin.chat)) s.chat = origin.chat;
    if (validT3Thread(origin.t3Thread)) s.t3Thread = origin.t3Thread;
    const chatChanged = this.refreshTranscript(s, p, type);

    const e = { type, sessionId: sid, at: now, agentId: p.agent_id || null, agentType: p.agent_type || null };
    if (replacesSessionId) e.replacesSessionId = replacesSessionId;
    // Internal helper agents (e.g. the desktop app's prompt suggestions) only report SubagentStop. They never did visible work, so skip them.
    if (type === 'SubagentStop' && e.agentId && !s.subagents[e.agentId]) return null;
    // A straggler from a subagent that just stopped mustn't bring it back, stuck "thinking". A later one is a real resume.
    if (e.agentId && type !== 'SubagentStart' && now - (this.stoppedSubs.get(`${sid}\n${e.agentId}`) ?? -Infinity) < LATE_HOOK_MS) return null;
    const sub = e.agentId ? (s.subagents[e.agentId] ||= { id: e.agentId, type: e.agentType || 'subagent', task: this.claimTask(sid, e.agentType, now),
                                                          status: 'thinking', activity: 'Starting', startedAt: now }) : null;
    if (sub) { e.agentTask = sub.task; delete sub.fromLog; sub.lastEventAt = now; }   // a hook reports on it: hooks decide when it leaves
    const target = sub || s;
    target.quiet = null;                                                  // news from it; a subagent's news isn't its main agent's

    switch (type) {
      case 'SessionStart': e.source = p.source; s.status = 'idle'; s.activity = p.source === 'resume' ? 'Session resumed' : 'Session started'; break;
      case 'UserPromptSubmit':
        s.merged = false; s.status = 'thinking'; s.call = null;
        // Multica's prompt is its own long system prompt, not words a person typed: show that a task began instead.
        if (s.multica) { e.message = 'New task'; s.activity = e.message; } else { e.prompt = clip(p.prompt, 160); s.activity = e.prompt || 'New prompt'; }
        break;
      case 'PreToolUse':
        e.tool = p.tool_name; e.summary = summarizeTool(p.tool_name, p.tool_input, s.cwd);
        target.status = 'working'; target.activity = `${e.tool}${e.summary ? ' ' + e.summary : ''}`; target.tool = e.tool;
        target.call = { tool: e.tool, summary: e.summary, limit: callLimit(e.tool, p.tool_input) }; s.reportsTools = true;
        if (!sub && (e.tool === 'Task' || e.tool === 'Agent')) this.rememberTask(sid, p.tool_input, now);
        break;
      case 'PostToolUse': case 'PostToolUseFailure':
        e.tool = p.tool_name; e.summary = summarizeTool(p.tool_name, p.tool_input, s.cwd); e.failed = type === 'PostToolUseFailure';
        target.status = 'thinking'; target.activity = e.failed ? `${e.tool} failed` : 'Thinking'; target.tool = target.call = null; s.reportsTools = true;
        if (!e.failed && isMerge(e.tool, p.tool_input)) { e.merged = true; s.merged = true; }
        if (!e.failed) { const files = editedFiles(e.tool, p.tool_input, s.cwd); if (files.length) { e.files = files; this.touch(s, sub, files, now); } }
        if (!e.failed && this.showCode) { const edit = editOf(e.tool, p.tool_input); if (edit) e.edit = edit; }
        break;
      case 'PermissionRequest':
        e.tool = p.tool_name; e.summary = summarizeTool(p.tool_name, p.tool_input, s.cwd);
        target.status = 'waiting'; target.activity = `Needs permission: ${e.tool}${e.summary ? ' ' + e.summary : ''}`; break;
      case 'Notification':
        e.message = clip(p.message, 160); e.notificationType = p.notification_type || null;
        // The prompt names no agent. When a subagent has just asked, it's that subagent's, and the session itself isn't blocked.
        if (e.notificationType === 'permission_prompt') { if (!Object.values(s.subagents).some(x => x.status === 'waiting')) { s.status = 'waiting'; s.activity = e.message || 'Needs your permission'; } }
        else if (e.notificationType === 'idle_prompt') { s.status = 'idle'; s.activity = 'Waiting for your input'; }
        break;
      case 'Stop': s.status = 'done'; s.activity = s.merged ? 'Finished · merged' : 'Finished'; s.tool = s.call = null; break;
      case 'SubagentStart': if (sub) { sub.status = 'thinking'; sub.activity = 'Starting'; } break;
      case 'SubagentStop': if (sub) { sub.status = 'done'; sub.activity = 'Reported back'; e.message = clip(p.last_assistant_message, 160); delete s.subagents[e.agentId]; this.stoppedSubs.set(`${sid}\n${e.agentId}`, now); } break;
      case 'PreCompact': s.status = 'working'; s.activity = 'Compacting context'; break;
      case 'SessionEnd': e.reason = p.reason; this.ended.add(sid); this.sessions.delete(sid); this.transcriptChecks.delete(sid); this.pendingTasks.delete(sid); break;
      default: break;
    }
    e.session = { id: s.id, agent: s.agent, app: s.app || null, term: s.term || null, chat: s.chat || null, t3Thread: s.t3Thread || null, delegatedBy: s.delegatedBy || null, cwd: s.cwd, home: s.home || s.cwd, project: s.project, title: s.title || null, merged: !!s.merged, entrypoint: s.entrypoint, permissionMode: s.permissionMode, status: s.status, activity: s.activity, context: s.context || null };
    if (chatChanged) e.session.messages = s.messages;
    this.recent.push(e); if (this.recent.length > RECENT_MAX) this.recent.shift();
    return e;
  }
}
