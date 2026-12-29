// Turns raw Claude Code hook payloads into a small, UI-friendly model of sessions and subagents.
// Mirrors bridge/store.js so the browser office works the same with either server.
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::discover::{Found, FoundSub, FOUND_WINDOW_MS};
use crate::transcript::{read_transcript, Context, Message, Transcript, MESSAGE_CHARS};

const STALE_MS: u64 = 6 * 60 * 60 * 1000; // forget sessions that went silent (crashed without SessionEnd)
const RECENT_MAX: usize = 200;
const TOUCHED_MAX: usize = 500; // edited files remembered per session, over all its agents
const TRANSCRIPT_RECHECK_MS: u64 = 5_000; // between prompts and stops, re-read the transcript at most this often
const TASK_WAIT_MS: u64 = 2 * 60 * 1000; // how long a launched Task/Agent call waits for its subagent to show up
const LATE_HOOK_MS: u64 = 10 * 1000; // hooks post in parallel: a stopped subagent's last tool event can land after its SubagentStop
// An agent that says it works but sends no news this long has gone quiet: a command that hangs, or an agent that died.
const QUIET_MS: u64 = 5 * 60 * 1000; // thinking, or any tool call but a command
const QUIET_BASH_MS: u64 = 10 * 60 * 1000; // a command: Claude Code moves one to the background after its timeout, 10 minutes at most
const QUIET_SPARE_MS: u64 = 60 * 1000; // a command given a longer timeout gets that long and this much more
const SLEPT_MS: u64 = 60 * 1000; // rescans this far apart: the computer slept, and silence from before then doesn't count

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn clip(s: &str, n: usize) -> String {
    let collapsed = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() > n {
        let mut t: String = collapsed.chars().take(n - 1).collect();
        t.push('…');
        t
    } else {
        collapsed
    }
}

/// A hook-driven session the log can still correct, since a hook never reports these:
/// where it runs (Codex hooks don't say, its log does), and a turn that ended without a Stop hook (a failed run).
/// Only a log written after the last hook can end a turn, so an earlier turn's end never cuts a new one short.
fn correct_from_log(s: &mut Session, f: &Found) -> bool {
    let place = if s.entrypoint == "unknown" { entrypoint_label(f.entrypoint.as_deref()) } else { "unknown".into() };
    let over = f.ended && f.at > s.last_event_at && !matches!(s.status.as_str(), "done" | "idle");
    if place == "unknown" && !over { return false; }
    if place != "unknown" { s.entrypoint = place; }
    if over { (s.status, s.activity, s.tool, s.call, s.quiet, s.last_event_at) = ("done".into(), "Finished".into(), None, None, None, f.at); }
    true
}

/// A Multica task's workspace folder (its floor), the workspace's name and the issue it works on.
#[derive(Clone, Debug, PartialEq)]
pub struct MulticaTask {
    pub home: String,
    pub workspace: String,
    pub issue: Option<String>,
}

/// Multica (multica.ai) runs each task in <root>/<workspace>-<12 hex>/<issue or "task">-<12 hex>/workdir, where the root
/// is multica_workspaces plus the profile it serves. Its tasks share their workspace's floor, and a task names its issue.
/// Matches bridge/store.js multicaTask.
pub fn multica_task(cwd: &str) -> Option<MulticaTask> {
    const SEP: [char; 2] = ['/', '\\'];
    let path = cwd.strip_suffix(SEP).unwrap_or(cwd);
    let mut parts = path.rsplitn(4, SEP);
    let (leaf, task_dir, workspace_dir, rest) = (parts.next()?, parts.next()?, parts.next()?, parts.next()?);
    let (_, root) = rest.rsplit_once(SEP)?;
    if leaf != "workdir" || !root.starts_with("multica_workspaces") { return None; }
    // "<name>-<12 lowercase hex>": the name, without Multica's id.
    let name = |dir: &str| dir.rsplit_once('-')
        .filter(|(n, hex)| !n.is_empty() && hex.len() == 12 && hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
        .map(|(n, _)| n.to_string());
    let (workspace, task) = (name(workspace_dir)?, name(task_dir)?);
    let issue = task.split_once('-')
        .filter(|(key, num)| key.starts_with(|c: char| c.is_ascii_alphabetic()) && key.chars().all(|c| c.is_ascii_alphanumeric())
            && !num.is_empty() && num.chars().all(|c| c.is_ascii_digit()))
        .map(|_| task.to_ascii_uppercase());
    let home = path[..rest.len() + 1 + workspace_dir.len()].to_string();
    Some(MulticaTask { home, workspace, issue })
}

/// The agent and the issue of a session Multica runs.
#[derive(Clone, Debug, Default)]
pub struct Multica {
    pub agent: Option<String>,
    pub issue: Option<String>,
}

/// The Multica agent's name and the issue, in place of the long system prompt Multica starts every task with.
pub fn multica_title(m: &Multica) -> Option<String> {
    let parts: Vec<&str> = [m.agent.as_deref(), m.issue.as_deref()].into_iter().flatten().filter(|p| !p.is_empty()).collect();
    if parts.is_empty() { None } else { Some(parts.join(" · ")) }
}

pub fn entrypoint_label(raw: Option<&str>) -> String {
    match raw {
        None | Some("") | Some("unknown") => "unknown".into(),
        // Claude's CLAUDE_CODE_ENTRYPOINT and Codex's originator ("T3 Code").
        Some(r) if matches!(r.to_ascii_lowercase().as_str(), "t3-code" | "t3 code" | "t3code") => "t3-code".into(),
        Some(r) if r.contains("desktop") => "desktop".into(),
        Some("cli") => "terminal".into(),
        Some(r) if r.starts_with("sdk") => "sdk".into(),
        Some(r) => r.into(),
    }
}

/// No project folder: a tool's background helper (Codex's app runs one in "/" when it opens), not a chat you started.
fn is_helper_dir(cwd: &str) -> bool {
    cwd.is_empty() || cwd == "/"
}

/// A git worktree (T3 Code's delegates, Claude Code's --worktree) points back to its main checkout in its .git file.
/// Agents in any checkout of one repo share that repo's floor and name; their own folder stays their cwd.
pub fn main_checkout(cwd: &str) -> String {
    if !trusted_folder(Path::new(cwd)) { return cwd.into(); }
    let Ok(text) = std::fs::read_to_string(Path::new(cwd).join(".git")) else { return cwd.into() };
    let Some(gitdir) = text.trim().strip_prefix("gitdir:").map(str::trim) else { return cwd.into() };
    let dir = Path::new(gitdir);
    match (dir.parent(), dir.parent().and_then(Path::parent)) {
        (Some(w), Some(git)) if w.file_name().is_some_and(|n| n == "worktrees") && git.file_name().is_some_and(|n| n == ".git") =>
            git.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|| cwd.into()),
        _ => cwd.into(),
    }
}

/// cwd comes from a hook payload, so only a plain absolute folder inside the home or temp folder is read.
/// A repo elsewhere (another disk, /opt) keeps its worktrees on floors of their own. Matches bridge/store.js readCheckout.
pub fn trusted_folder(cwd: &Path) -> bool {
    let home = std::env::var_os("HOME").filter(|h| !h.is_empty()).map(PathBuf::from);
    cwd.is_absolute() && !cwd.components().any(|c| c == Component::ParentDir)
        && home.into_iter().chain([std::env::temp_dir()]).any(|root| cwd.starts_with(&root) && cwd != root)
}

/// Each folder's main checkout, read once. macOS holds a read in Documents, Desktop or Downloads until someone answers
/// its folder prompt, so the server looks a folder up here (learn_checkout) off the store's lock and off its async
/// threads first: the office keeps answering while the prompt waits. bridge/store.js keeps the same cache.
static CHECKOUTS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn checkouts() -> std::sync::MutexGuard<'static, HashMap<String, String>> {
    CHECKOUTS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// Reads a folder's .git now (it may wait on macOS), without holding any lock while it does.
pub fn learn_checkout(cwd: &str) {
    if is_helper_dir(cwd) || checkouts().contains_key(cwd) { return; }
    let home = main_checkout(cwd);
    checkouts().insert(cwd.to_string(), home);
}

/// The main checkout as learned; a folder nobody looked up yet is read here.
fn checkout_of(cwd: &str) -> String {
    if let Some(home) = checkouts().get(cwd) { return home.clone(); }
    learn_checkout(cwd);
    checkouts().get(cwd).cloned().unwrap_or_else(|| cwd.to_string())
}

/// The folder's name, except T3 Code's ~/.t3/worktrees/<project>/t3-<id>, named after the project even once the worktree is gone.
pub fn project_name(home: &str) -> String {
    let p = Path::new(home);
    let t3 = p.parent().filter(|w| w.parent().is_some_and(|x| x.ends_with(".t3/worktrees")));
    t3.unwrap_or(p).file_name().map(|f| f.to_string_lossy().to_string()).filter(|s| !s.is_empty()).unwrap_or_else(|| "session".into())
}

fn str_of<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}

/// A short human description of what a tool call is doing.
/// A tool call that merges work: a PR merge (gh or a GitHub MCP tool), or merging a branch. Mirrors isMerge in bridge/store.js:
/// pulling main into a branch is only syncing, and `gh pr merge --auto` merges later, so neither counts.
pub fn is_merge(tool: &str, input: &Value) -> bool {
    if tool.starts_with("mcp__") {
        return tool.contains("merge_pull_request") || tool.ends_with("merge_pr");
    }
    if tool != "Bash" {
        return false;
    }
    let is_sync = |r: &str| matches!(r, "main" | "master" | "trunk" | "develop") || r.starts_with("origin/") || r.starts_with("upstream/");
    let cmd = str_of(input, "command").replace("&&", ";").replace("||", ";").replace(['|', '\n'], ";");
    cmd.split(';').any(|part| {
        let mut w: Vec<&str> = part.split_whitespace().collect();
        while w.first().is_some_and(|t| t.split_once('=').is_some_and(|(k, _)| !k.is_empty() && k.chars().all(|c| c.is_alphanumeric() || c == '_'))) {
            w.remove(0);
        }
        match w.first().copied() {
            Some("gh") => w.get(1) == Some(&"pr") && w.get(2) == Some(&"merge") && !w.contains(&"--auto") && !w.contains(&"--disable-auto"),
            Some("git") => {
                let mut i = 1;
                while i < w.len() && w[i].starts_with('-') {
                    i += if w[i] == "-C" || w[i] == "-c" { 2 } else { 1 };
                }
                if w.get(i) != Some(&"merge") {
                    return false;
                }
                let args = &w[i + 1..];
                if args.contains(&"--abort") || args.contains(&"--quit") {
                    return false;
                }
                let refs: Vec<&str> = args.iter().filter(|x| !x.starts_with('-')).map(|x| x.trim_matches(|c| c == '"' || c == '\'')).collect();
                args.contains(&"--continue") || (!refs.is_empty() && !refs.iter().any(|r| is_sync(r)))
            }
            _ => false,
        }
    })
}

pub fn summarize_tool(name: &str, input: &Value, cwd: &str) -> String {
    let rel = |p: &str| -> String {
        if p.is_empty() {
            return String::new();
        }
        if !cwd.is_empty() {
            if let Ok(r) = Path::new(p).strip_prefix(cwd) {
                let r = r.to_string_lossy().to_string();
                if !r.is_empty() {
                    return r;
                }
            }
        }
        p.to_string()
    };
    match name {
        "Bash" => clip(str_of(input, "command"), 120),
        "Read" | "Edit" | "Write" | "NotebookEdit" => {
            let p = str_of(input, "file_path");
            rel(if p.is_empty() { str_of(input, "notebook_path") } else { p })
        }
        "Grep" => {
            let mut s = format!("\"{}\"", clip(str_of(input, "pattern"), 60));
            let p = str_of(input, "path");
            if !p.is_empty() {
                s.push_str(&format!(" in {}", rel(p)));
            }
            s
        }
        "Glob" => clip(str_of(input, "pattern"), 80),
        "WebFetch" => clip(str_of(input, "url"), 100),
        "WebSearch" => format!("\"{}\"", clip(str_of(input, "query"), 80)),
        "Task" | "Agent" => {
            let t = str_of(input, "subagent_type");
            clip(&format!("{}: {}", if t.is_empty() { "agent" } else { t }, str_of(input, "description")), 100)
        }
        "TodoWrite" => "updating the task list".into(),
        _ => match name.strip_prefix("mcp__") {
            Some(rest) => {
                let mut it = rest.splitn(2, "__");
                format!("{} · {}", it.next().unwrap_or(""), it.next().unwrap_or(""))
            }
            None => String::new(),
        },
    }
}

/// A tool call an agent started and hasn't finished, and how long it may run with no news (see call_limit).
#[derive(Clone, Debug)]
pub struct Call {
    tool: String,
    summary: String,
    limit: u64,
}

/// How long a tool call may run with no news. A command sent to the background returns at once, so its timeout doesn't count.
fn call_limit(tool: &str, input: &Value) -> u64 {
    if tool != "Bash" { return QUIET_MS; }
    let background = input.get("run_in_background").and_then(Value::as_bool).unwrap_or(false);
    let timeout = if background { 0 } else { input.get("timeout").and_then(Value::as_f64).filter(|t| *t > 0.0).map_or(0, |t| t as u64) };
    QUIET_BASH_MS.max(timeout.saturating_add(QUIET_SPARE_MS))
}

/// Set while an agent that says it works has sent no news for too long (see Store::quiet): since when, and the call it
/// last started.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Quiet {
    pub since: u64,
    pub tool: Option<String>,
    pub summary: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Subagent {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    /// What the parent asked it to do (the Task/Agent call's description).
    pub task: Option<String>,
    pub status: String,
    pub activity: String,
    pub started_at: u64,
    /// Found in its log, with no hook heard from it yet: its log decides when it leaves (see Store::adopt_subs).
    #[serde(skip)]
    pub from_log: bool,
    #[serde(skip)]
    pub last_event_at: u64,
    pub quiet: Option<Quiet>,
    #[serde(skip)]
    pub call: Option<Call>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    /// Which tool the session runs in: claude-code, codex, cursor, gemini…
    pub agent: String,
    pub cwd: String,
    /// The repo's main checkout when cwd is one of its worktrees, otherwise cwd: the office's floor.
    pub home: String,
    pub project: String,
    pub entrypoint: String,
    pub started_at: u64,
    pub last_event_at: u64,
    pub status: String,
    pub activity: String,
    pub permission_mode: String,
    pub subagents: Vec<Subagent>,
    pub tool: Option<String>,
    /// Where the agent runs, for "Open in …": macOS bundle id, TERM_PROGRAM and tty.
    pub app: Option<String>,
    pub term: Option<String>,
    pub tty: Option<String>,
    /// The Claude desktop app's chat id, so "Open chat" lands on this exact conversation.
    pub chat: Option<String>,
    /// The T3 Code thread (T3CODE_THREAD_ID), so "Open chat" lands on that thread in T3 Code.
    pub t3_thread: Option<String>,
    /// The T3 Code thread of the agent that handed this session its task: the office shows it as that agent's subagent.
    pub delegated_by: Option<String>,
    /// The chat's title (from its transcript), or its first prompt until it has one.
    pub title: Option<String>,
    /// A merge ran since the last prompt (see is_merge).
    pub merged: bool,
    /// Which of its agents edited which file, newest last (see touch).
    pub touched: Vec<Touch>,
    /// The chat's last few messages (see transcript.rs).
    pub messages: Vec<Message>,
    /// How full the context window is (see transcript.rs).
    pub context: Option<Context>,
    pub quiet: Option<Quiet>,
    #[serde(skip)]
    pub call: Option<Call>,
    /// It sent a tool event once, so silence means something (LearnHarness reports only turns).
    #[serde(skip)]
    pub reports_tools: bool,
    #[serde(skip)]
    pub transcript_title: Option<String>,
    #[serde(skip)]
    pub first_prompt: Option<String>,
    #[serde(skip)]
    pub transcript_checked_at: u64,
    /// Task/Agent calls whose subagent hasn't started yet (see claim_task).
    #[serde(skip)]
    pub pending_tasks: Vec<PendingTask>,
    /// Known only from its log (see discover.rs) until its first hook arrives.
    #[serde(skip)]
    pub from_log: bool,
    /// Set when Multica runs the session (see multica_task): it names the session and labels where it runs.
    #[serde(skip)]
    pub multica: Option<Multica>,
}

/// One file one agent of a session edited, and when last. `agent_id` is None for the session itself.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Touch {
    pub file: String,
    pub agent_id: Option<String>,
    pub agent: Option<String>,
    pub at: u64,
}

/// `recent` forgets edits after a while and a subagent leaves when it is done, but the war room still shows who touched a file.
fn touch(s: &mut Session, sub: Option<usize>, files: &[String], at: u64) {
    let agent_id = sub.map(|i| s.subagents[i].id.clone());
    let agent = sub.map(|i| { let a = &s.subagents[i]; a.task.clone().unwrap_or_else(|| a.kind.clone()) });
    s.touched.retain(|t| t.agent_id != agent_id || !files.contains(&t.file));
    s.touched.extend(files.iter().map(|f| Touch { file: f.clone(), agent_id: agent_id.clone(), agent: agent.clone(), at }));
    let over = s.touched.len().saturating_sub(TOUCHED_MAX);
    s.touched.drain(..over);
}

/// The files a finished edit changed, named like summarize_tool names them. A Codex patch can change several (adapters.rs).
fn edited_files(tool: &str, input: &Value, cwd: &str) -> Vec<String> {
    if !matches!(tool, "Edit" | "Write" | "NotebookEdit") { return vec![]; }
    let paths: Vec<&str> = match input["file_paths"].as_array() {
        Some(list) => list.iter().filter_map(Value::as_str).collect(),
        None => vec![[str_of(input, "file_path"), str_of(input, "notebook_path")].into_iter().find(|p| !p.is_empty()).unwrap_or("")],
    };
    let mut files: Vec<String> = vec![];
    for p in paths.into_iter().filter(|p| !p.is_empty()) {
        let f = summarize_tool("Edit", &json!({ "file_path": p }), cwd);
        if !files.contains(&f) { files.push(f); }
    }
    files
}

#[derive(Clone, Debug)]
pub struct PendingTask {
    kind: String,
    task: String,
    at: u64,
}

/// SubagentStart has no task description, but the parent's Task/Agent call just before it does.
/// Hand each new subagent the oldest remembered call of its type.
fn claim_task(s: &mut Session, kind: &str, now: u64) -> Option<String> {
    s.pending_tasks.retain(|t| now - t.at < TASK_WAIT_MS);
    let i = s.pending_tasks.iter().position(|t| !t.kind.is_empty() && t.kind == kind)
        .or_else(|| s.pending_tasks.iter().position(|t| t.kind.is_empty() || kind.is_empty()))?;
    let t = s.pending_tasks.remove(i);
    if t.task.is_empty() { None } else { Some(t.task) }
}

/// Where a hook came from (headers sent by the hook scripts).
#[derive(Default, Clone, Copy)]
pub struct Origin<'a> {
    pub app: Option<&'a str>,
    pub term: Option<&'a str>,
    pub tty: Option<&'a str>,
    pub chat: Option<&'a str>,
    pub t3_thread: Option<&'a str>,
    /// The name of the Multica agent that runs the session (MULTICA_AGENT_NAME).
    pub multica_agent: Option<&'a str>,
}

#[derive(Default)]
pub struct Store {
    pub sessions: Vec<Session>,
    recent: VecDeque<Value>,
    /// Reads a transcript's title and messages; tests swap in a fake.
    pub read: Option<fn(&str) -> Option<Transcript>>,
    /// Sessions that reported SessionEnd: their logs are still fresh, but they mustn't come back.
    ended: HashSet<String>,
    /// Thread ids confirmed as Codex by its adapter or log discovery.
    codex_ids: HashSet<String>,
    /// Sessions sent home because you settled their T3 Code thread → when you did (see drop_settled).
    settled: HashMap<String, u64>,
    /// (session id, agent id) → when that subagent reported SubagentStop.
    stopped_subs: HashMap<(String, String), u64>,
    /// "Show code" turned off in Customize: edited lines are never kept or sent, only file names.
    hide_code: bool,
    /// The last rescan's quiet check, and when the computer last woke from sleep (see quiet).
    quiet_tick: u64,
    woke_at: u64,
}

fn set_status(s: &mut Session, sub: Option<usize>, status: &str, activity: String) {
    match sub {
        Some(i) => {
            s.subagents[i].status = status.into();
            s.subagents[i].activity = activity;
        }
        None => {
            s.status = status.into();
            s.activity = activity;
        }
    }
}

fn quiet_event(s: &Session, sub: Option<&Subagent>, q: &Quiet, now: u64) -> Value {
    json!({
        "type": "Quiet", "sessionId": s.id, "at": now, "agentId": sub.map(|a| &a.id), "agentType": sub.map(|a| &a.kind), "agentTask": sub.and_then(|a| a.task.as_ref()),
        "since": q.since, "tool": q.tool, "summary": q.summary,
        "session": { "id": s.id, "agent": s.agent, "cwd": s.cwd, "home": s.home, "project": s.project, "title": s.title, "entrypoint": s.entrypoint,
                     "permissionMode": s.permission_mode, "status": s.status, "activity": s.activity },
    })
}

impl Store {
    fn claim_codex(&mut self, agent: &str, id: &str) -> Option<String> {
        if agent != "codex" { return None; }
        let raw = id.strip_prefix("codex:")?;
        self.codex_ids.insert(raw.into());
        if !self.sessions.iter().any(|s| s.id == raw && s.agent == "claude-code") { return None; }
        self.sessions.retain(|s| !(s.id == raw && s.agent == "claude-code"));
        self.recent.retain(|e| e["sessionId"].as_str() != Some(raw));
        Some(raw.into())
    }

    /// No pruning here: the server's rescan prunes and tells every open page who left. Dropped here, they'd stay on the others.
    pub fn snapshot(&mut self) -> Value {
        // recentMax and now let a page tell how far back `recent` reaches, on its own clock.
        json!({ "sessions": self.sessions, "recent": self.recent, "recentMax": RECENT_MAX, "now": now_ms() })
    }

    /// Returns the ids of the sessions it dropped, for the server to tell the pages.
    pub fn prune(&mut self) -> Vec<String> {
        let now = now_ms();
        // Found in a log and never heard from: gone once the log goes quiet (it may have been a closed chat).
        let quiet = |s: &Session| now.saturating_sub(s.last_event_at) > if s.from_log { FOUND_WINDOW_MS } else { STALE_MS };
        let gone: Vec<String> = self.sessions.iter().filter(|s| quiet(s)).map(|s| s.id.clone()).collect();
        self.sessions.retain(|s| !quiet(s));
        self.stopped_subs.retain(|_, at| now.saturating_sub(*at) <= LATE_HOOK_MS);
        gone
    }

    /// Sessions and subagents currently waiting on the user.
    pub fn waiting_count(&self) -> usize {
        self.sessions.iter().map(|s| (s.status == "waiting") as usize + s.subagents.iter().filter(|a| a.status == "waiting").count()).sum()
    }

    /// A permission request answered from the office: the session (or subagent) stops waiting.
    pub fn resolve_waiting(&mut self, session_id: &str, agent_id: Option<&str>, activity: &str) -> Option<Value> {
        let s = self.sessions.iter_mut().find(|s| s.id == session_id)?;
        let now = now_ms();
        match agent_id {
            Some(aid) => {
                let a = s.subagents.iter_mut().find(|a| a.id == aid)?;
                a.status = "thinking".into();
                a.activity = activity.into();
                a.last_event_at = now;
            }
            None => {
                s.status = "thinking".into();
                s.activity = activity.into();
            }
        }
        s.last_event_at = now; // its silence starts now, not when it asked
        let event = json!({
            "type": "PermissionResolved", "sessionId": session_id, "at": now_ms(), "agentId": agent_id, "agentType": null, "message": activity,
            "session": { "id": s.id, "agent": s.agent, "cwd": s.cwd, "home": s.home, "project": s.project, "title": s.title, "entrypoint": s.entrypoint,
                         "permissionMode": s.permission_mode, "status": s.status, "activity": s.activity },
        });
        self.recent.push_back(event.clone());
        if self.recent.len() > RECENT_MAX {
            self.recent.pop_front();
        }
        Some(event)
    }

    /// Found agents a poll no longer reports (Ollama unloaded the model) leave now, not after the usual quiet spell.
    /// Returns their ids.
    pub fn retire(&mut self, agent: &str, keep: &[String]) -> Vec<String> {
        let gone: Vec<String> = self.sessions.iter().filter(|s| s.agent == agent && s.from_log && !keep.contains(&s.id)).map(|s| s.id.clone()).collect();
        self.sessions.retain(|s| !gone.contains(&s.id));
        gone
    }

    /// Chats archived in the Claude desktop app (discover::archived_chats) leave now: no SessionEnd arrives for them.
    /// Not added to `ended`, so a chat you unarchive and pick up again comes back with its next hook. Returns their ids.
    pub fn drop_archived(&mut self, ids: &HashSet<String>) -> Vec<String> {
        let gone: Vec<String> = self.sessions.iter().filter(|s| ids.contains(&s.id)).map(|s| s.id.clone()).collect();
        self.sessions.retain(|s| !ids.contains(&s.id));
        gone
    }

    /// The T3 Code threads of the sessions in the office, for t3::threads_gone.
    pub fn t3_threads(&self) -> Vec<String> {
        self.sessions.iter().filter_map(|s| s.t3_thread.clone()).collect()
    }

    /// Sessions whose T3 Code thread you settled, archived or deleted (t3::threads_gone: thread → when) leave now: T3 Code
    /// sends no SessionEnd. Only when that came after the session's last news, so an agent that works on in a thread you
    /// put away earlier stays. Its log can't bring it back until it writes again; its next hook can. Returns their ids.
    pub fn drop_settled(&mut self, gone_at: &HashMap<String, u64>) -> Vec<String> {
        let at = |s: &Session| s.t3_thread.as_ref().and_then(|t| gone_at.get(t)).copied().filter(|at| *at > s.last_event_at);
        let gone: Vec<(String, u64)> = self.sessions.iter().filter_map(|s| at(s).map(|at| (s.id.clone(), at))).collect();
        self.sessions.retain(|s| at(s).is_none());
        self.settled.extend(gone.iter().cloned());
        gone.into_iter().map(|(id, _)| id).collect()
    }

    /// A chat found in its log (discover.rs): add it, or refresh it while no hook has reported on it.
    /// Subagents a found chat's logs show at work (discover::running_subs) that no hook told us about walk in, and
    /// leave once the logs say they finished. Returns the events to pass on.
    pub fn adopt_subs(&mut self, id: &str, subs: &[FoundSub]) -> Vec<Value> {
        let now = now_ms();
        let Some(s) = self.sessions.iter_mut().find(|s| s.id == id) else { return vec![] };
        let event = |kind: &str, a: &Subagent| json!({ "type": kind, "sessionId": id, "at": now, "agentId": a.id, "agentType": a.kind, "agentTask": a.task, "message": null });
        let mut events = vec![];
        for x in subs {
            let stopped = self.stopped_subs.get(&(id.to_string(), x.id.clone())).is_some_and(|at| now.saturating_sub(*at) < LATE_HOOK_MS);
            if stopped || s.subagents.iter().any(|a| a.id == x.id) { continue; }
            s.subagents.push(Subagent { id: x.id.clone(), kind: x.kind.clone(), task: x.task.clone(), status: "working".into(), activity: "Working".into(), started_at: x.at, from_log: true,
                                        last_event_at: x.at, quiet: None, call: None });
            events.push(event("SubagentStart", s.subagents.last().unwrap()));
        }
        let (stay, gone): (Vec<_>, Vec<_>) = std::mem::take(&mut s.subagents).into_iter().partition(|a| !a.from_log || subs.iter().any(|x| x.id == a.id));
        s.subagents = stay;
        events.extend(gone.iter().map(|a| event("SubagentStop", a)));
        events
    }

    /// Returns a SessionFound event when something on screen changes; hooks always win over logs.
    pub fn adopt(&mut self, f: Found) -> Option<Value> {
        if f.agent == "claude-code" && self.codex_ids.contains(&f.id) { return None; }
        let replaces = if !is_helper_dir(&f.cwd) { self.claim_codex(&f.agent, &f.id) } else { None };
        if self.ended.contains(&f.id) || self.settled.get(&f.id).is_some_and(|at| f.at <= *at) {
            return None;
        }
        let (idx, new) = match self.sessions.iter().position(|s| s.id == f.id) {
            Some(i) if !self.sessions[i].from_log => {
                if !correct_from_log(&mut self.sessions[i], &f) { return None; }
                (i, false)
            }
            Some(i) => {
                let s = &mut self.sessions[i];
                s.last_event_at = s.last_event_at.max(f.at);
                if s.delegated_by.is_none() { s.delegated_by = f.delegated_by.clone(); }
                let title = f.title.or(s.transcript_title.take());
                let messages = if f.messages.is_empty() { s.messages.clone() } else { f.messages };
                let changed = s.status != f.status || s.activity != f.activity || s.messages != messages || s.title != title;
                (s.status, s.activity, s.messages) = (f.status, f.activity, messages);
                (s.transcript_title, s.title) = (title.clone(), title);
                if !changed { return None; }
                (i, false)
            }
            None if is_helper_dir(&f.cwd) => return None,
            None => {
                let home = checkout_of(&f.cwd);
                let project = f.project.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| project_name(&home));
                self.sessions.push(Session {
                    id: f.id, agent: f.agent, cwd: f.cwd, home, project, entrypoint: entrypoint_label(f.entrypoint.as_deref()), started_at: f.at, last_event_at: f.at,
                    status: f.status, activity: f.activity, permission_mode: "default".into(), subagents: vec![], tool: None,
                    app: None, term: None, tty: None, chat: None, t3_thread: None, delegated_by: f.delegated_by.clone(), title: f.title.clone(), merged: false, touched: vec![], messages: f.messages, context: None,
                    transcript_title: f.title, first_prompt: None, transcript_checked_at: 0, pending_tasks: vec![], from_log: true, multica: None,
                    quiet: None, call: None, reports_tools: false,
                });
                (self.sessions.len() - 1, true)
            }
        };
        let s = &self.sessions[idx];
        let mut event = json!({
            "type": "SessionFound", "sessionId": s.id, "at": now_ms(), "agentId": null, "agentType": null,
            "message": if new { Value::from("Already running") } else { Value::Null },
            "session": { "id": s.id, "agent": s.agent, "cwd": s.cwd, "home": s.home, "project": s.project, "title": s.title, "merged": s.merged, "entrypoint": s.entrypoint,
                         "permissionMode": s.permission_mode, "status": s.status, "activity": s.activity, "app": s.app, "term": s.term, "chat": s.chat, "t3Thread": s.t3_thread,
                         "delegatedBy": s.delegated_by, "messages": s.messages },
        });
        if let Some(id) = replaces { event["replacesSessionId"] = id.into(); }
        if new {                                   // only the arrival goes in the feed, not every refresh
            self.recent.push_back(event.clone());
            if self.recent.len() > RECENT_MAX {
                self.recent.pop_front();
            }
        }
        Some(event)
    }

    /// Agents that say they work but sent no news for too long. The rescan calls this; it returns a Quiet event for each one
    /// that just went quiet, once a spell. Its next hook ends the spell (ingest_from), and so does a log that ends its turn.
    pub fn quiet(&mut self, now: u64) -> Vec<Value> {
        if self.quiet_tick > 0 && now.saturating_sub(self.quiet_tick) > SLEPT_MS { self.woke_at = now; }
        self.quiet_tick = now;
        let woke_at = self.woke_at;
        // Silence is normal while it waits on you, rests, or only its log reports on it.
        let gone_quiet = |status: &str, from_log: bool, last: u64, call: &Option<Call>| {
            let since = last.max(woke_at);
            let over = now.saturating_sub(since) > call.as_ref().map_or(QUIET_MS, |c| c.limit);
            (over && !from_log && matches!(status, "thinking" | "working"))
                .then(|| Quiet { since, tool: call.as_ref().map(|c| c.tool.clone()), summary: call.as_ref().map(|c| c.summary.clone()) })
        };
        let mut events = vec![];
        // A tool that reports only turns (LearnHarness): its silence says nothing.
        for s in self.sessions.iter_mut().filter(|s| s.reports_tools) {
            // A main agent waiting on its subagents: they keep their own clocks.
            let delegating = s.call.as_ref().is_some_and(|c| c.tool == "Task" || c.tool == "Agent")
                && (!s.subagents.is_empty() || s.pending_tasks.iter().any(|t| now.saturating_sub(t.at) < TASK_WAIT_MS));
            if s.quiet.is_none() && !delegating {
                if let Some(q) = gone_quiet(&s.status, s.from_log, s.last_event_at, &s.call) {
                    events.push(quiet_event(s, None, &q, now));
                    s.quiet = Some(q);
                }
            }
            for i in 0..s.subagents.len() {
                let a = &s.subagents[i];
                if a.quiet.is_some() { continue; }
                if let Some(q) = gone_quiet(&a.status, a.from_log, a.last_event_at, &a.call) {
                    events.push(quiet_event(s, Some(a), &q, now));
                    s.subagents[i].quiet = Some(q);
                }
            }
        }
        for e in &events {
            self.recent.push_back(e.clone());
            if self.recent.len() > RECENT_MAX {
                self.recent.pop_front();
            }
        }
        events
    }

    /// Returns the normalized event, or None if the payload is unusable or not worth showing.
    /// `project_dir` is CLAUDE_PROJECT_DIR from the hook; it stays put when the session cds into a subfolder.
    #[cfg(test)]
    pub fn ingest(&mut self, p: &Value, entrypoint: Option<&str>, project_dir: Option<&str>) -> Option<Value> {
        self.ingest_from(p, entrypoint, project_dir, "claude-code", Origin::default())
    }

    /// Same as `ingest`, for a payload already translated from another tool by adapters.rs.
    pub fn show_code(&self) -> bool {
        !self.hide_code
    }

    /// Turning it off drops the lines already kept, too.
    pub fn set_show_code(&mut self, show: bool) {
        self.hide_code = !show;
        if !show {
            for e in self.recent.iter_mut() {
                if let Some(o) = e.as_object_mut() { o.remove("edit"); }
            }
        }
    }

    pub fn ingest_from(&mut self, p: &Value, entrypoint: Option<&str>, project_dir: Option<&str>, agent: &str, origin: Origin) -> Option<Value> {
        let hide_code = self.hide_code;
        let kind = str_of(p, "hook_event_name");
        let sid = str_of(p, "session_id");
        if kind.is_empty() || sid.is_empty() {
            return None;
        }
        if agent == "claude-code" && self.codex_ids.contains(sid) { return None; }
        let root = project_dir.filter(|d| !d.is_empty()).unwrap_or(str_of(p, "cwd"));
        let replaces = if !is_helper_dir(root) { self.claim_codex(agent, sid) } else { None };
        let now = now_ms();
        let pm = str_of(p, "permission_mode");
        let idx = match self.sessions.iter().position(|s| s.id == sid) {
            Some(i) => i,
            None => {
                let cwd = project_dir.filter(|d| !d.is_empty()).unwrap_or(str_of(p, "cwd")).to_string();
                if is_helper_dir(&cwd) {
                    return None;
                }
                let task = multica_task(&cwd);
                let home = task.as_ref().map_or_else(|| checkout_of(&cwd), |t| t.home.clone());
                let project = task.as_ref().map_or_else(|| project_name(&home), |t| t.workspace.clone());
                self.sessions.push(Session {
                    id: sid.into(), agent: agent.into(), cwd, home, project, entrypoint: entrypoint_label(entrypoint), started_at: now, last_event_at: now,
                    status: "idle".into(), activity: "Session started".into(),
                    permission_mode: if pm.is_empty() { "default".into() } else { pm.into() }, subagents: vec![], tool: None,
                    app: None, term: None, tty: None, chat: None, t3_thread: None, delegated_by: None,
                    title: None, merged: false, touched: vec![], messages: vec![], context: None, transcript_title: None, first_prompt: None, transcript_checked_at: 0, pending_tasks: vec![],
                    from_log: false, multica: task.map(|t| Multica { agent: None, issue: t.issue }), quiet: None, call: None, reports_tools: false,
                });
                self.sessions.len() - 1
            }
        };
        let agent_id = str_of(p, "agent_id");
        let agent_type = str_of(p, "agent_type");
        let read = self.read.unwrap_or(read_transcript);
        let chat_changed;
        {
            let s = &mut self.sessions[idx];
            s.last_event_at = now;
            s.from_log = false;
            self.settled.remove(&s.id);
            if !pm.is_empty() {
                s.permission_mode = pm.into();
            }
            let multica_agent = clip(origin.multica_agent.unwrap_or(""), 40);
            if !multica_agent.is_empty() { s.multica.get_or_insert_with(Multica::default).agent = Some(multica_agent); }
            let label = entrypoint_label(entrypoint);
            if s.multica.is_some() {
                s.entrypoint = "multica".into();
            } else if label != "unknown" {
                s.entrypoint = label;
            }
            if let Some(a) = origin.app.filter(|a| !a.is_empty()) { s.app = Some(a.into()); }
            if let Some(t) = origin.term.filter(|t| !t.is_empty()) { s.term = Some(t.into()); }
            if let Some(t) = origin.tty.filter(|t| crate::focus::valid_tty(t)) { s.tty = Some(t.into()); }
            if let Some(c) = origin.chat.filter(|c| crate::focus::valid_chat(c)) { s.chat = Some(c.into()); }
            if let Some(t) = origin.t3_thread.filter(|t| crate::focus::valid_t3_thread(t)) { s.t3_thread = Some(t.into()); }
            // The chat's title and last messages from its transcript; until it has a title, its first prompt stands in.
            let before = s.messages.clone();
            let prompt = str_of(p, "prompt");
            if kind == "UserPromptSubmit" && !prompt.is_empty() {
                if s.first_prompt.is_none() { s.first_prompt = crate::discover::prompt_title(prompt); }
                if s.delegated_by.is_none() { s.delegated_by = crate::discover::delegated_by(prompt); }
                // The hook can fire before the prompt reaches the transcript: show it right away.
                let text = clip(prompt, MESSAGE_CHARS);
                if s.messages.last().is_none_or(|m| m.role != "user" || m.text != text) {
                    s.messages.push(Message { role: "user".into(), text });
                }
            }
            let tp = str_of(p, "transcript_path");
            let due = matches!(kind, "SessionStart" | "UserPromptSubmit" | "Stop") || now.saturating_sub(s.transcript_checked_at) > TRANSCRIPT_RECHECK_MS;
            if !tp.is_empty() && due {
                s.transcript_checked_at = now;
                if let Some(t) = read(tp) {
                    if t.title.is_some() { s.transcript_title = t.title; }
                    if !t.messages.is_empty() && kind != "UserPromptSubmit" { s.messages = t.messages; }
                    if t.context.is_some() { s.context = t.context; }
                }
            }
            s.title = match &s.multica {
                Some(m) => multica_title(m).or_else(|| s.transcript_title.clone()).or_else(|| Some("Multica task".into())),
                None => s.transcript_title.clone().or_else(|| s.first_prompt.clone()),
            };
            chat_changed = s.messages != before;
            // Internal helper agents (e.g. the desktop app's prompt suggestions) only report SubagentStop. They never did visible work, so skip them.
            if kind == "SubagentStop" && !agent_id.is_empty() && !s.subagents.iter().any(|a| a.id == agent_id) {
                return None;
            }
            // A straggler from a subagent that just stopped mustn't bring it back, stuck "thinking". A later one is a real resume.
            let stopped = self.stopped_subs.get(&(sid.to_string(), agent_id.to_string()));
            if !agent_id.is_empty() && kind != "SubagentStart" && stopped.is_some_and(|at| now.saturating_sub(*at) < LATE_HOOK_MS) {
                return None;
            }
        }

        let mut e = Map::new();
        if let Some(id) = replaces { e.insert("replacesSessionId".into(), id.into()); }
        e.insert("type".into(), kind.into());
        e.insert("sessionId".into(), sid.into());
        e.insert("at".into(), now.into());
        e.insert("agentId".into(), if agent_id.is_empty() { Value::Null } else { agent_id.into() });
        e.insert("agentType".into(), if agent_type.is_empty() { Value::Null } else { agent_type.into() });

        let cwd = self.sessions[idx].cwd.clone();
        let s = &mut self.sessions[idx];
        let sub = if agent_id.is_empty() {
            None
        } else {
            Some(match s.subagents.iter().position(|a| a.id == agent_id) {
                Some(i) => i,
                None => {
                    let task = claim_task(s, agent_type, now);
                    s.subagents.push(Subagent {
                        id: agent_id.into(), kind: if agent_type.is_empty() { "subagent".into() } else { agent_type.into() }, task,
                        status: "thinking".into(), activity: "Starting".into(), started_at: now, from_log: false, last_event_at: now, quiet: None, call: None,
                    });
                    s.subagents.len() - 1
                }
            })
        };
        // News from it; a subagent's news isn't its main agent's.
        if let Some(i) = sub {
            s.subagents[i].from_log = false;       // a hook reports on it: hooks decide when it leaves
            (s.subagents[i].last_event_at, s.subagents[i].quiet) = (now, None);
            e.insert("agentTask".into(), s.subagents[i].task.clone().map_or(Value::Null, Value::from));
        } else {
            s.quiet = None;
        }
        let tool = str_of(p, "tool_name");
        let summary = summarize_tool(tool, p.get("tool_input").unwrap_or(&Value::Null), &cwd);
        let label = if summary.is_empty() { tool.to_string() } else { format!("{tool} {summary}") };
        let mut remove_session = false;

        match kind {
            "SessionStart" => {
                let source = str_of(p, "source");
                e.insert("source".into(), source.into());
                s.status = "idle".into();
                s.activity = if source == "resume" { "Session resumed".into() } else { "Session started".into() };
            }
            // Multica's prompt is its own long system prompt, not words a person typed: show that a task began instead.
            "UserPromptSubmit" if s.multica.is_some() => {
                s.merged = false;
                s.call = None;
                s.status = "thinking".into();
                s.activity = "New task".into();
                e.insert("message".into(), "New task".into());
            }
            "UserPromptSubmit" => {
                let prompt = clip(str_of(p, "prompt"), 160);
                s.merged = false;
                s.call = None;
                s.status = "thinking".into();
                s.activity = if prompt.is_empty() { "New prompt".into() } else { prompt.clone() };
                e.insert("prompt".into(), prompt.into());
            }
            "PreToolUse" => {
                e.insert("tool".into(), tool.into());
                e.insert("summary".into(), summary.clone().into());
                set_status(s, sub, "working", label);
                let call = Some(Call { tool: tool.into(), summary: summary.clone(), limit: call_limit(tool, p.get("tool_input").unwrap_or(&Value::Null)) });
                match sub { Some(i) => s.subagents[i].call = call, None => s.call = call }
                s.reports_tools = true;
                if sub.is_none() {
                    s.tool = Some(tool.into());
                    if tool == "Task" || tool == "Agent" {
                        let input = p.get("tool_input").unwrap_or(&Value::Null);
                        s.pending_tasks.retain(|t| now - t.at < TASK_WAIT_MS);
                        s.pending_tasks.push(PendingTask { kind: str_of(input, "subagent_type").into(), task: clip(str_of(input, "description"), 40), at: now });
                    }
                }
            }
            "PostToolUse" | "PostToolUseFailure" => {
                let failed = kind == "PostToolUseFailure";
                e.insert("tool".into(), tool.into());
                e.insert("summary".into(), summary.clone().into());
                e.insert("failed".into(), failed.into());
                if !failed {
                    let files = edited_files(tool, p.get("tool_input").unwrap_or(&Value::Null), &cwd);
                    if !files.is_empty() { touch(s, sub, &files, now); e.insert("files".into(), files.into()); }
                }
                if !failed && !hide_code {
                    if let Some(edit) = crate::changes::edit_of(tool, p.get("tool_input").unwrap_or(&Value::Null)) { e.insert("edit".into(), edit); }
                }
                set_status(s, sub, "thinking", if failed { format!("{tool} failed") } else { "Thinking".into() });
                match sub { Some(i) => s.subagents[i].call = None, None => s.call = None }
                s.reports_tools = true;
                if !failed && is_merge(tool, p.get("tool_input").unwrap_or(&Value::Null)) {
                    e.insert("merged".into(), true.into());
                    s.merged = true;
                }
                if sub.is_none() {
                    s.tool = None;
                }
            }
            "PermissionRequest" => {
                e.insert("tool".into(), tool.into());
                e.insert("summary".into(), summary.clone().into());
                set_status(s, sub, "waiting", format!("Needs permission: {label}"));
            }
            "Notification" => {
                let message = clip(str_of(p, "message"), 160);
                let nt = str_of(p, "notification_type");
                e.insert("message".into(), message.clone().into());
                e.insert("notificationType".into(), if nt.is_empty() { Value::Null } else { nt.into() });
                if nt == "permission_prompt" {
                    // The prompt names no agent. When a subagent has just asked, it's that subagent's, and the session itself isn't blocked.
                    if !s.subagents.iter().any(|a| a.status == "waiting") {
                        s.status = "waiting".into();
                        s.activity = if message.is_empty() { "Needs your permission".into() } else { message };
                    }
                } else if nt == "idle_prompt" {
                    s.status = "idle".into();
                    s.activity = "Waiting for your input".into();
                }
            }
            "Stop" => {
                s.status = "done".into();
                s.activity = if s.merged { "Finished · merged".into() } else { "Finished".into() };
                s.tool = None;
                s.call = None;
            }
            "SubagentStart" => {
                if let Some(i) = sub {
                    s.subagents[i].status = "thinking".into();
                    s.subagents[i].activity = "Starting".into();
                }
            }
            "SubagentStop" => {
                e.insert("message".into(), clip(str_of(p, "last_assistant_message"), 160).into());
                if let Some(i) = sub {
                    s.subagents.remove(i);
                    self.stopped_subs.insert((sid.to_string(), agent_id.to_string()), now);
                }
            }
            "PreCompact" => {
                s.status = "working".into();
                s.activity = "Compacting context".into();
            }
            "SessionEnd" => {
                e.insert("reason".into(), str_of(p, "reason").into());
                remove_session = true;
            }
            _ => {}
        }
        e.insert("session".into(), json!({
            "id": s.id, "agent": s.agent, "cwd": s.cwd, "home": s.home, "project": s.project, "title": s.title, "merged": s.merged, "entrypoint": s.entrypoint,
            "permissionMode": s.permission_mode, "status": s.status, "activity": s.activity, "app": s.app, "term": s.term, "chat": s.chat, "t3Thread": s.t3_thread,
            "delegatedBy": s.delegated_by, "context": s.context,
        }));
        if chat_changed {
            if let Some(Value::Object(o)) = e.get_mut("session") { o.insert("messages".into(), json!(s.messages)); }
        }
        if remove_session {
            self.ended.insert(self.sessions.remove(idx).id);
        }
        let event = Value::Object(e);
        self.recent.push_back(event.clone());
        if self.recent.len() > RECENT_MAX {
            self.recent.pop_front();
        }
        Some(event)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agents_in_worktrees_of_one_repo_share_its_floor_and_name() {
        let tmp = std::env::temp_dir().join(format!("agent-office-wt-{}-{}", std::process::id(), now_ms()));
        let (repo, wt) = (tmp.join("shop"), tmp.join(".t3/worktrees/shop/t3-abc"));
        std::fs::create_dir_all(repo.join(".git/worktrees/t3-abc")).unwrap();
        std::fs::create_dir_all(&wt).unwrap();
        std::fs::write(wt.join(".git"), format!("gitdir: {}/.git/worktrees/t3-abc\n", repo.display())).unwrap();
        let (repo, wt) = (repo.to_string_lossy().to_string(), wt.to_string_lossy().to_string());
        assert_eq!(main_checkout(&wt), repo);
        assert_eq!(main_checkout(&repo), repo, ".git is a folder: already the main checkout");
        let around = format!("{}/x/../.t3/worktrees/shop/t3-abc", tmp.display());
        assert_eq!(main_checkout(&around), around, "a folder named with .. is not read");
        assert_eq!(project_name("/Users/me/.t3/worktrees/shop/t3-gone"), "shop", "named after the project once the worktree is gone");
        assert_eq!(project_name("/Users/me/code/shop"), "shop");
        let mut st = Store::default();
        st.ingest(&json!({ "session_id": "w1", "cwd": wt, "hook_event_name": "SessionStart" }), Some("t3-code"), None);
        let s = &st.sessions[0];
        assert_eq!((s.cwd.as_str(), s.home.as_str(), s.project.as_str()), (wt.as_str(), repo.as_str(), "shop"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn reads_only_plain_folders_inside_home_or_temp() {
        let (home, tmp) = (PathBuf::from(std::env::var("HOME").unwrap()), std::env::temp_dir());
        assert!(trusted_folder(&home.join("code/shop/.claude/worktrees/a")));
        assert!(trusted_folder(&tmp.join("shop")));
        assert!(!trusted_folder(&home), "the home folder itself is no project");
        assert!(!trusted_folder(&tmp.join("../etc")), ".. can leave the folder");
        assert!(!trusted_folder(Path::new("/etc")));
        assert!(!trusted_folder(Path::new("code/shop")), "a relative folder is not read");
    }

    #[test]
    fn snapshot_carries_every_kept_event_the_limit_and_the_clock() {
        let mut st = Store::default();
        for i in 0..250 {
            st.ingest(&json!({ "session_id": "t1", "cwd": "/repo", "hook_event_name": "PreToolUse", "tool_name": "Read", "tool_input": { "file_path": format!("/repo/f{i}.rs") } }), None, None);
        }
        let snap = st.snapshot();
        assert_eq!(snap["recentMax"], json!(RECENT_MAX));
        assert_eq!(snap["recent"].as_array().unwrap().len(), RECENT_MAX);
        assert!(now_ms().abs_diff(snap["now"].as_u64().unwrap()) < 1000);
    }

    #[test]
    fn codex_replaces_imported_claude_ghost_in_either_order() {
        for claude_first in [true, false] {
            let mut st = Store::default();
            let p = json!({ "session_id": "t1", "cwd": "/repo", "hook_event_name": "UserPromptSubmit", "prompt": "Fix UI" });
            if claude_first { st.ingest(&p, None, None); }
            let mut codex = p.clone(); codex["session_id"] = "codex:t1".into();
            let e = st.ingest_from(&codex, Some("codex-tui"), None, "codex", Origin::default()).unwrap();
            assert_eq!(e["replacesSessionId"].as_str(), if claude_first { Some("t1") } else { None });
            assert!(st.ingest(&p, None, None).is_none());
            assert_eq!(st.sessions.len(), 1);
            assert_eq!((st.sessions[0].id.as_str(), st.sessions[0].agent.as_str()), ("codex:t1", "codex"));
            assert!(st.recent.iter().all(|e| e["sessionId"] != "t1"));
            codex["hook_event_name"] = "SessionEnd".into();
            st.ingest_from(&codex, None, None, "codex", Origin::default());
            assert!(st.ingest(&p, None, None).is_none());
            assert!(st.sessions.is_empty());
        }
    }

    #[test]
    fn codex_discovery_keeps_independent_claude_sessions() {
        let mut st = Store::default();
        st.ingest(&json!({ "session_id": "t1", "cwd": "/repo", "hook_event_name": "SessionStart" }), None, None);
        st.ingest(&json!({ "session_id": "real-claude", "cwd": "/repo", "hook_event_name": "SessionStart" }), Some("cli"), None);
        let f = Found { id: "codex:t1".into(), agent: "codex".into(), cwd: "/repo".into(), project: None, entrypoint: None,
            at: now_ms(), status: "working".into(), activity: "Working".into(), title: None, messages: vec![], ended: false, subs: vec![], delegated_by: None };
        assert_eq!(st.adopt(f).unwrap()["replacesSessionId"], "t1");
        assert_eq!(st.sessions.len(), 2);
        assert!(st.sessions.iter().any(|s| s.id == "real-claude"));
    }

    fn base(extra: Value) -> Value {
        let mut v = json!({ "session_id": "s1", "cwd": "/Users/me/code/shop", "permission_mode": "default" });
        v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        v
    }

    #[test]
    fn labels_where_the_session_runs() {
        assert_eq!(entrypoint_label(Some("claude-desktop")), "desktop");
        assert_eq!(entrypoint_label(Some("cli")), "terminal");
        assert_eq!(entrypoint_label(None), "unknown");
        assert_eq!(entrypoint_label(Some("t3-code")), "t3-code"); // Claude run by T3 Code
        assert_eq!(entrypoint_label(Some("T3 Code")), "t3-code"); // Codex's originator when T3 Code runs it
    }

    #[test]
    fn a_log_that_ended_the_turn_after_the_last_hook_finishes_a_stuck_agent() {
        let mut st = Store::default();
        let prompt = json!({ "session_id": "codex:t1", "cwd": "/repo", "hook_event_name": "UserPromptSubmit", "prompt": "go" });
        st.ingest_from(&prompt, None, None, "codex", Origin::default());
        let last = st.sessions[0].last_event_at;
        let log = |at: u64, ended: bool| Found { agent: "codex".into(), id: "codex:t1".into(), cwd: "/repo".into(), project: None, entrypoint: Some("T3 Code".into()),
            at, status: "done".into(), activity: "Finished".into(), title: None, messages: vec![], ended, subs: vec![], delegated_by: None };
        // An earlier turn's end, written before this prompt, mustn't cut it short; it only fills in where the session runs.
        let e = st.adopt(log(last - 1000, true)).unwrap();
        assert_eq!((e["session"]["entrypoint"].as_str(), e["session"]["status"].as_str()), (Some("t3-code"), Some("thinking")));
        assert!(st.adopt(log(last + 1000, false)).is_none()); // still mid-turn in the log
        // The run failed: no Stop hook, but the log says the turn is over.
        assert_eq!(st.adopt(log(last + 1000, true)).unwrap()["session"]["status"], "done");
        assert!(!st.sessions[0].from_log);
        assert!(st.adopt(log(last + 2000, true)).is_none()); // already done
        let again = json!({ "session_id": "codex:t1", "cwd": "/repo", "hook_event_name": "UserPromptSubmit", "prompt": "again" });
        assert_eq!(st.ingest_from(&again, None, None, "codex", Origin::default()).unwrap()["session"]["status"], "thinking");
    }

    #[test]
    fn summarizes_tool_calls_relative_to_the_project() {
        assert_eq!(summarize_tool("Read", &json!({ "file_path": "/Users/me/code/shop/src/a.ts" }), "/Users/me/code/shop"), "src/a.ts");
        assert_eq!(summarize_tool("Bash", &json!({ "command": "npm   test" }), ""), "npm test");
        assert_eq!(summarize_tool("mcp__github__create_issue", &json!({}), ""), "github · create_issue");
    }

    #[test]
    fn tracks_a_session_through_a_prompt_a_tool_call_and_a_stop() {
        let mut st = Store::default();
        st.ingest(&base(json!({ "hook_event_name": "SessionStart", "source": "startup" })), Some("cli"), None);
        st.ingest(&base(json!({ "hook_event_name": "UserPromptSubmit", "prompt": "fix the cart" })), None, None);
        let pre = st.ingest(&base(json!({ "hook_event_name": "PreToolUse", "tool_name": "Edit", "tool_input": { "file_path": "/Users/me/code/shop/cart.ts" } })), None, None).unwrap();
        assert_eq!(pre["summary"], "cart.ts");
        let s = &st.sessions[0];
        assert_eq!((s.project.as_str(), s.entrypoint.as_str(), s.status.as_str()), ("shop", "terminal", "working"));
        st.ingest(&base(json!({ "hook_event_name": "Stop" })), None, None);
        assert_eq!(st.sessions[0].status, "done");
    }

    #[test]
    fn routes_subagent_tool_calls_and_removes_the_subagent_when_it_stops() {
        let mut st = Store::default();
        st.ingest(&base(json!({ "hook_event_name": "SubagentStart", "agent_id": "x1", "agent_type": "Explore" })), None, None);
        st.ingest(&base(json!({ "hook_event_name": "PreToolUse", "agent_id": "x1", "agent_type": "Explore", "tool_name": "Grep", "tool_input": { "pattern": "cart" } })), None, None);
        assert_eq!(st.sessions[0].subagents[0].status, "working");
        assert_eq!(st.sessions[0].status, "idle");
        st.ingest(&base(json!({ "hook_event_name": "SubagentStop", "agent_id": "x1" })), None, None);
        assert!(st.sessions[0].subagents.is_empty());
    }

    #[test]
    fn a_tool_event_that_lands_after_its_subagent_stop_does_not_bring_it_back() {
        let mut st = Store::default();
        let sub = |ev: &str| base(json!({ "hook_event_name": ev, "agent_id": "x1", "agent_type": "default", "tool_name": "Bash", "tool_input": { "command": "ls" } }));
        st.ingest(&sub("PreToolUse"), None, None);
        st.ingest(&sub("SubagentStop"), None, None);
        assert!(st.ingest(&sub("PostToolUse"), None, None).is_none());
        assert!(st.sessions[0].subagents.is_empty());
        st.ingest(&sub("SubagentStart"), None, None); // resumed for real
        assert_eq!(st.sessions[0].subagents.len(), 1);
    }

    #[test]
    fn names_subagents_after_the_task_they_were_given() {
        let mut st = Store::default();
        let launch = |t: &str, d: &str| base(json!({ "hook_event_name": "PreToolUse", "tool_name": "Agent", "tool_input": { "subagent_type": t, "description": d } }));
        st.ingest(&launch("Explore", "Find cart code"), None, None);
        st.ingest(&launch("Plan", "Plan checkout"), None, None);
        let e = st.ingest(&base(json!({ "hook_event_name": "SubagentStart", "agent_id": "p1", "agent_type": "Plan" })), None, None).unwrap();
        assert_eq!(e["agentTask"], "Plan checkout");
        st.ingest(&base(json!({ "hook_event_name": "SubagentStart", "agent_id": "x1", "agent_type": "Explore" })), None, None);
        assert_eq!(st.sessions[0].subagents[1].task.as_deref(), Some("Find cart code"));
        st.ingest(&base(json!({ "hook_event_name": "SubagentStart", "agent_id": "x2", "agent_type": "Explore" })), None, None);
        assert_eq!(st.sessions[0].subagents[2].task, None);
    }

    #[test]
    fn permission_prompts_count_as_waiting_and_session_end_forgets_the_session() {
        let mut st = Store::default();
        st.ingest(&base(json!({ "hook_event_name": "Notification", "notification_type": "permission_prompt", "message": "Claude needs your permission to use Bash" })), None, None);
        assert_eq!(st.waiting_count(), 1);
        st.ingest(&base(json!({ "hook_event_name": "SessionEnd", "reason": "exit" })), None, None);
        assert!(st.sessions.is_empty());
    }

    #[test]
    fn a_subagents_permission_prompt_leaves_the_main_session_working() {
        let mut st = Store::default();
        st.ingest(&base(json!({ "hook_event_name": "PreToolUse", "tool_name": "Agent", "tool_input": { "subagent_type": "Explore", "description": "Look around" } })), None, None);
        st.ingest(&base(json!({ "hook_event_name": "SubagentStart", "agent_id": "x1", "agent_type": "Explore" })), None, None);
        st.ingest(&base(json!({ "hook_event_name": "PermissionRequest", "agent_id": "x1", "tool_name": "Bash", "tool_input": { "command": "make test" } })), None, None);
        st.ingest(&base(json!({ "hook_event_name": "Notification", "notification_type": "permission_prompt", "message": "Claude needs your permission to use Bash" })), None, None);
        assert_eq!(st.sessions[0].status, "working");
        assert_eq!(st.waiting_count(), 1);
        st.ingest(&base(json!({ "hook_event_name": "PostToolUse", "agent_id": "x1", "tool_name": "Bash", "tool_input": { "command": "make test" } })), None, None);
        assert_eq!(st.waiting_count(), 0);
    }

    #[test]
    fn edited_lines_ride_on_a_finished_edit_and_not_at_all_once_code_is_hidden() {
        let mut st = Store::default();
        let post = |kind: &str| base(json!({ "hook_event_name": kind, "tool_name": "Edit", "tool_input": { "file_path": "/Users/me/code/shop/a.js", "old_string": "x = 1", "new_string": "x = 2" } }));
        assert_eq!(st.ingest(&post("PostToolUse"), None, None).unwrap()["edit"], json!({ "del": ["x = 1"], "add": ["x = 2"], "more": 0 }));
        assert!(st.ingest(&post("PreToolUse"), None, None).unwrap().get("edit").is_none());
        assert!(st.ingest(&post("PostToolUseFailure"), None, None).unwrap().get("edit").is_none());
        st.set_show_code(false);
        assert!(st.ingest(&post("PostToolUse"), None, None).unwrap().get("edit").is_none());
        assert!(st.snapshot()["recent"].as_array().unwrap().iter().all(|e| e.get("edit").is_none()));
    }

    #[test]
    fn remembers_which_agent_edited_which_file_after_the_subagent_left() {
        let mut st = Store::default();
        let post = |extra: Value| { let mut v = base(json!({ "hook_event_name": "PostToolUse", "tool_name": "Edit" })); v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone()); v };
        let file = |f: &str| json!({ "file_path": format!("/Users/me/code/shop/{f}") });
        st.ingest(&base(json!({ "hook_event_name": "SubagentStart", "agent_id": "x1", "agent_type": "Explore" })), None, None);
        assert_eq!(st.ingest(&post(json!({ "tool_input": file("a.js") })), None, None).unwrap()["files"], json!(["a.js"]));
        st.ingest(&post(json!({ "tool_input": file("a.js"), "agent_id": "x1", "agent_type": "Explore" })), None, None);
        st.ingest(&post(json!({ "tool_input": { "file_paths": ["b.js", "a.js"] } })), None, None);
        st.ingest(&post(json!({ "tool_input": file("c.js"), "hook_event_name": "PostToolUseFailure" })), None, None);
        st.ingest(&post(json!({ "tool_input": file("d.js"), "tool_name": "Read" })), None, None);
        st.ingest(&base(json!({ "hook_event_name": "SubagentStop", "agent_id": "x1" })), None, None);
        let snap = st.snapshot();
        let got: Vec<_> = snap["sessions"][0]["touched"].as_array().unwrap().iter().map(|t| json!([t["file"], t["agentId"], t["agent"]])).collect();
        assert_eq!(json!(got), json!([["a.js", "x1", "Explore"], ["b.js", null, null], ["a.js", null, null]]));
    }

    #[test]
    fn files_the_session_under_the_project_folder() {
        let mut st = Store::default();
        st.ingest(&base(json!({ "hook_event_name": "SessionStart", "cwd": "/Users/me/code/shop/src/cart" })), Some("cli"), Some("/Users/me/code/shop"));
        assert_eq!(st.sessions[0].project, "shop");
    }

    #[test]
    fn skips_helper_agents_that_only_report_subagent_stop() {
        let mut st = Store::default();
        assert!(st.ingest(&base(json!({ "hook_event_name": "SubagentStop", "agent_id": "helper" })), None, None).is_none());
        assert!(st.ingest(&json!({ "hook_event_name": "Stop" }), None, None).is_none());
        assert!(st.ingest_from(&json!({ "hook_event_name": "SessionStart", "session_id": "codex:h1", "cwd": "/" }), None, None, "codex", Origin::default()).is_none());
        assert!(!st.sessions.iter().any(|s| s.id == "codex:h1"));
    }

    #[test]
    fn a_session_t3_code_handed_a_task_to_names_the_thread_that_handed_it_over() {
        let mut st = Store::default();
        st.ingest_from(&base(json!({ "hook_event_name": "SessionStart" })), Some("t3-code"), None, "codex", Origin { t3_thread: Some("thread:delegated-task:abc"), ..Origin::default() });
        let prompt = "[T3 Code: the agent in T3 thread \"18f504af-284e-4ee6-823f-f44f9cb7dd8c\" sent this message, not the user.]\n\nCount the lines.";
        let e = st.ingest_from(&base(json!({ "hook_event_name": "UserPromptSubmit", "prompt": prompt })), Some("t3-code"), None, "codex", Origin::default()).unwrap();
        assert_eq!(e["session"]["delegatedBy"], "18f504af-284e-4ee6-823f-f44f9cb7dd8c");
        assert_eq!(e["session"]["t3Thread"], "thread:delegated-task:abc"); // its own thread, kept so the tasks it hands on find it
        assert_eq!(e["session"]["title"], "Count the lines.");
    }

    #[test]
    fn reads_the_workspace_and_the_issue_from_a_multica_task_folder_and_nothing_from_other_folders() {
        let ws = "/Users/me/multica_workspaces_desktop-api.multica.ai/cheiron-loc-f6128da23f02";
        let task = |home: &str, workspace: &str, issue: Option<&str>| Some(MulticaTask { home: home.into(), workspace: workspace.into(), issue: issue.map(String::from) });
        assert_eq!(multica_task(&format!("{ws}/che-200-67e3209151d1/workdir")), task(ws, "cheiron-loc", Some("CHE-200")));
        assert_eq!(multica_task(&format!("{ws}/task-08bf8150ee8e/workdir/")), task(ws, "cheiron-loc", None));
        assert_eq!(multica_task(r"C:\Users\me\multica_workspaces\shop-0123456789ab\web-7-aaaaaaaaaaaa\workdir"),
                   task(r"C:\Users\me\multica_workspaces\shop-0123456789ab", "shop", Some("WEB-7")));
        for cwd in [format!("{ws}/che-200-67e3209151d1"), format!("{ws}/che-200-67e3209151d1/workdir/src"), format!("{ws}/che-200-67E3209151D1/workdir"),
                    "/Users/me/code/shop-0123456789ab/che-1-0123456789ab/workdir".into(), String::new()] {
            assert_eq!(multica_task(&cwd), None, "{cwd}");
        }
    }

    #[test]
    fn multica_tasks_share_their_workspace_floor_and_are_named_after_the_agent_and_the_issue_never_the_system_prompt() {
        let mut st = Store::default();
        let ws = "/Users/me/multica_workspaces_x/shop-0123456789ab";
        let prompt = "You are running as a local coding agent for a Multica workspace.";
        let mut run = |sid: &str, folder: &str, agent: Option<&str>| {
            let dir = format!("{ws}/{folder}/workdir");
            st.ingest_from(&json!({ "hook_event_name": "SessionStart", "session_id": sid, "cwd": dir }), Some("sdk-cli"), Some(&dir), "claude-code", Origin { multica_agent: agent, ..Origin::default() });
            let e = st.ingest_from(&json!({ "hook_event_name": "UserPromptSubmit", "session_id": sid, "cwd": dir, "prompt": prompt }), Some("sdk-cli"), Some(&dir), "claude-code", Origin::default()).unwrap();
            // Its prompt is Multica's own: the robot only says a task began.
            assert_eq!((&e["prompt"], &e["message"], &e["session"]["activity"]), (&Value::Null, &json!("New task"), &json!("New task")));
            let s = &e["session"];
            (s["home"].clone(), s["project"].clone(), s["title"].clone(), s["entrypoint"].clone(), s["cwd"].clone())
        };
        let a = run("m1", "che-200-67e3209151d1", Some("Reviewer"));
        let b = run("m2", "task-08bf8150ee8e", Some("Builder"));
        let c = run("m3", "che-7-aaaaaaaaaaaa", Some(""));
        let d = run("m4", "task-bbbbbbbbbbbb", None);
        for (s, title) in [(&a, "Reviewer · CHE-200"), (&b, "Builder"), (&c, "CHE-7"), (&d, "Multica task")] {
            assert_eq!((s.0.as_str(), s.1.as_str(), s.2.as_str(), s.3.as_str()), (Some(ws), Some("shop"), Some(title), Some("multica")));
        }
        assert_eq!(a.4, format!("{ws}/che-200-67e3209151d1/workdir"), "keeps its own folder");
        // A Multica agent somewhere else still gets its name and label; its folder stays its floor.
        let e = st.ingest_from(&base(json!({ "session_id": "m5", "hook_event_name": "SessionStart" })), Some("sdk-cli"), None, "claude-code", Origin { multica_agent: Some("  Reviewer\t2 "), ..Origin::default() }).unwrap();
        assert_eq!((&e["session"]["project"], &e["session"]["title"], &e["session"]["entrypoint"]), (&json!("shop"), &json!("Reviewer 2"), &json!("multica")));
        // Everyone else is unchanged.
        let e = st.ingest_from(&base(json!({ "session_id": "m6", "hook_event_name": "UserPromptSubmit", "prompt": "Fix the cart" })), Some("sdk-cli"), None, "claude-code", Origin::default()).unwrap();
        assert_eq!((&e["session"]["project"], &e["session"]["title"], &e["session"]["entrypoint"], &e["session"]["activity"]), (&json!("shop"), &json!("Fix the cart"), &json!("sdk"), &json!("Fix the cart")));
    }

    #[test]
    fn keeps_a_valid_t3_code_thread_and_ignores_a_bad_one() {
        let mut st = Store::default();
        let thread = "fceae35e-a7d0-4d26-b667-aa2413567acf";
        let e = st.ingest_from(&base(json!({ "hook_event_name": "SessionStart" })), Some("t3-code"), None, "claude-code", Origin { t3_thread: Some(thread), ..Origin::default() }).unwrap();
        assert_eq!(e["session"]["t3Thread"], thread);
        st.ingest_from(&base(json!({ "hook_event_name": "Stop" })), Some("t3-code"), None, "claude-code", Origin { t3_thread: Some("../x?y"), ..Origin::default() });
        assert_eq!(st.sessions[0].t3_thread.as_deref(), Some(thread));
        assert_eq!(serde_json::to_value(&st.sessions[0]).unwrap()["t3Thread"], thread);
    }

    #[test]
    fn a_settled_t3_code_thread_sends_its_agent_home_and_its_log_cant_bring_it_back_until_it_writes_again() {
        fn untitled(_: &str) -> Option<Transcript> { None }
        let mut st = Store { read: Some(untitled), ..Store::default() };
        let hook = |st: &mut Store, sid: &str, thread: Option<&str>, kind: &str| {
            st.ingest_from(&base(json!({ "session_id": sid, "hook_event_name": kind })), Some("t3-code"), None, "claude-code", Origin { t3_thread: thread, ..Origin::default() });
        };
        hook(&mut st, "s1", Some("aaaaaaaa-0000-4000-8000-000000000001"), "Stop");
        hook(&mut st, "s2", Some("thread:delegated-task:x"), "Stop");
        hook(&mut st, "s3", Some("aaaaaaaa-0000-4000-8000-000000000003"), "Stop");
        hook(&mut st, "s4", None, "Stop");
        let last = st.sessions[0].last_event_at;
        let gone: HashMap<String, u64> = [("aaaaaaaa-0000-4000-8000-000000000001", last + 1000), ("thread:delegated-task:x", last + 1000),
            ("aaaaaaaa-0000-4000-8000-000000000003", last - 1000)]   // settled before its last news: it works on
            .into_iter().map(|(k, v)| (k.to_string(), v)).collect();
        assert_eq!(st.t3_threads().len(), 3);
        assert_eq!(st.drop_settled(&gone), ["s1", "s2"]);
        assert_eq!(st.sessions.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["s3", "s4"]);
        assert!(st.drop_settled(&gone).is_empty());
        let log = |at: u64| Found { at, entrypoint: Some("t3-code".into()), ..found("s1", "done") };
        assert!(st.adopt(log(last + 500)).is_none());                       // the log it left behind
        assert_eq!(st.adopt(log(last + 2000)).unwrap()["type"], "SessionFound");   // it wrote again after you settled
        hook(&mut st, "s2", Some("thread:delegated-task:x"), "UserPromptSubmit");   // unsettled and picked up again
        assert!(st.sessions.iter().any(|s| s.id == "s2"));
    }

    #[test]
    fn names_a_session_after_its_chat_title_or_first_prompt() {
        fn untitled(_: &str) -> Option<Transcript> { None }
        fn titled(_: &str) -> Option<Transcript> { Some(Transcript { title: Some("Fix cart total rounding".into()), messages: vec![], context: None }) }
        let mut st = Store::default();
        st.read = Some(untitled);
        let tp = "/Users/me/.claude/projects/shop/s1.jsonl";
        let e = st.ingest(&base(json!({ "hook_event_name": "UserPromptSubmit", "prompt": "fix the   cart total", "transcript_path": tp })), None, None).unwrap();
        assert_eq!(e["session"]["title"], "fix the cart total");
        st.read = Some(titled);
        let e = st.ingest(&base(json!({ "hook_event_name": "Stop", "transcript_path": tp })), None, None).unwrap();
        assert_eq!(e["session"]["title"], "Fix cart total rounding");
    }

    #[test]
    fn spots_merges_but_not_syncing_with_main_or_auto_merge() {
        let bash = |c: &str| is_merge("Bash", &json!({ "command": c }));
        assert!(bash("gh pr merge 42 --squash --delete-branch"));
        assert!(bash("cd repo && GH_PROMPT_DISABLED=1 gh pr merge --merge"));
        assert!(bash("git merge --no-ff feature/cart"));
        assert!(bash("git -C ../shop merge --continue"));
        assert!(is_merge("mcp__github__merge_pull_request", &json!({})));
        assert!(!bash("gh pr merge 42 --auto --squash"));
        assert!(!bash("git merge origin/main"));
        assert!(!bash("git merge main"));
        assert!(!bash("git merge --abort"));
        assert!(!bash("git merge-base HEAD main"));
        assert!(!bash("echo \"gh pr merge\""));
        assert!(!is_merge("Read", &json!({ "file_path": "merge.ts" })));
    }

    #[test]
    fn marks_the_session_merged_until_the_next_prompt() {
        fn untitled(_: &str) -> Option<Transcript> { None }
        let mut st = Store::default();
        st.read = Some(untitled);
        let e = st.ingest(&base(json!({ "hook_event_name": "PostToolUse", "tool_name": "Bash", "tool_input": { "command": "gh pr merge 7 --squash" } })), None, None).unwrap();
        assert_eq!((e["merged"].clone(), e["session"]["merged"].clone()), (json!(true), json!(true)));
        assert_eq!(st.ingest(&base(json!({ "hook_event_name": "Stop" })), None, None).unwrap()["session"]["activity"], "Finished · merged");
        assert_eq!(st.ingest(&base(json!({ "hook_event_name": "UserPromptSubmit", "prompt": "next" })), None, None).unwrap()["session"]["merged"], false);
    }

    #[test]
    fn a_subagent_already_at_work_walks_in_and_leaves_when_its_log_or_a_hook_says_so() {
        let mut st = Store::default();
        let sub = [FoundSub { id: "a1".into(), kind: "general-purpose".into(), task: Some("Wire the frontend".into()), at: 1 }];
        st.adopt(found("s1", "working"));
        let e = st.adopt_subs("s1", &sub);
        assert_eq!((e[0]["type"].as_str(), e[0]["agentId"].as_str(), e[0]["agentTask"].as_str()), (Some("SubagentStart"), Some("a1"), Some("Wire the frontend")));
        assert!(st.adopt_subs("s1", &sub).is_empty());                              // already here
        assert_eq!(st.adopt_subs("s1", &[])[0]["type"], "SubagentStop");
        st.adopt_subs("s1", &sub);
        st.ingest(&json!({ "session_id": "s1", "cwd": "/Users/me/code/shop", "hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": { "command": "ls" }, "agent_id": "a1" }), None, None);
        assert!(st.adopt_subs("s1", &[]).is_empty());                               // a hook reported on it, so only a hook ends it
        assert_eq!(st.sessions[0].subagents.len(), 1);
        st.ingest(&json!({ "session_id": "s1", "cwd": "/Users/me/code/shop", "hook_event_name": "SubagentStop", "agent_id": "a1" }), None, None);
        assert!(st.adopt_subs("s1", &sub).is_empty());                              // its log still reads mid-turn for a moment: it stays gone
    }

    fn found(id: &str, status: &str) -> Found {
        Found { agent: "claude-code".into(), id: id.into(), cwd: "/Users/me/code/shop".into(), project: None, entrypoint: Some("claude-desktop".into()),
                at: now_ms(), status: status.into(), activity: "Working".into(), title: Some("Fix cart".into()), messages: vec![], ended: false, subs: vec![], delegated_by: None }
    }

    #[test]
    fn adopts_chats_found_in_logs_until_a_hook_takes_over() {
        fn untitled(_: &str) -> Option<Transcript> { None }
        let mut st = Store::default();
        st.read = Some(untitled);
        let e = st.adopt(found("s1", "working")).unwrap();
        assert_eq!((e["type"].as_str(), e["message"].as_str(), e["session"]["title"].as_str()), (Some("SessionFound"), Some("Already running"), Some("Fix cart")));
        assert_eq!((st.sessions[0].project.as_str(), st.sessions[0].entrypoint.as_str()), ("shop", "desktop"));
        assert!(st.adopt(found("s1", "working")).is_none());                       // nothing changed
        assert!(st.adopt(found("s1", "done")).unwrap()["message"].is_null());    // a refresh, not a new arrival
        st.ingest(&base(json!({ "hook_event_name": "UserPromptSubmit", "prompt": "next" })), None, None);
        assert!(st.adopt(found("s1", "done")).is_none());                          // hooks win from now on
        assert_eq!((st.sessions.len(), st.sessions[0].status.as_str(), st.sessions[0].title.as_deref()), (1, "thinking", Some("Fix cart")));
    }

    #[test]
    fn ended_chats_stay_gone_and_unheard_ones_leave_when_their_log_goes_quiet() {
        let mut st = Store::default();
        st.adopt(found("s1", "done"));
        st.ingest(&base(json!({ "hook_event_name": "SessionEnd" })), None, None);
        assert!(st.adopt(found("s1", "done")).is_none());
        let mut old = found("s2", "done");
        old.at = now_ms() - FOUND_WINDOW_MS - 1;
        st.adopt(old);
        st.prune();
        assert!(st.sessions.is_empty());
    }

    #[test]
    fn a_quiet_session_leaves_only_through_prune_which_names_it_never_quietly_in_a_snapshot() {
        let mut st = Store::default();
        st.ingest(&base(json!({ "hook_event_name": "UserPromptSubmit", "prompt": "Fix the queue" })), None, None);
        st.ingest(&base(json!({ "hook_event_name": "UserPromptSubmit", "prompt": "Still going", "session_id": "s2" })), None, None);
        st.sessions[0].last_event_at = now_ms() - STALE_MS - 1;
        let ids = |st: &mut Store| st.snapshot()["sessions"].as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(ids(&mut st), ["s1", "s2"]);   // a page that connects now must not be the only one told
        assert_eq!(st.prune(), ["s1"]);
        assert_eq!(ids(&mut st), ["s2"]);
    }

    #[test]
    fn sends_the_chat_only_when_it_changes_and_shows_a_new_prompt_right_away() {
        fn hi(_: &str) -> Option<Transcript> { Some(Transcript { title: None, messages: vec![Message { role: "assistant".into(), text: "Hi".into() }], context: None }) }
        let mut st = Store::default();
        st.read = Some(hi);
        let tp = json!({ "transcript_path": "/Users/me/.claude/projects/shop/s1.jsonl" });
        let with = |extra: Value| { let mut v = base(tp.clone()); v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone()); v };
        let e = st.ingest(&with(json!({ "hook_event_name": "SessionStart" })), None, None).unwrap();
        assert_eq!(e["session"]["messages"][0]["text"], "Hi");
        let e = st.ingest(&with(json!({ "hook_event_name": "PreToolUse", "tool_name": "Read", "tool_input": {} })), None, None).unwrap();
        assert!(e["session"].get("messages").is_none());
        let e = st.ingest(&with(json!({ "hook_event_name": "UserPromptSubmit", "prompt": "next" })), None, None).unwrap();
        assert_eq!(e["session"]["messages"][1], json!({ "role": "user", "text": "next" }));
    }
    #[test]
    fn chats_archived_in_the_desktop_app_leave_but_come_back_with_their_next_hook() {
        let mut st = Store::default();
        st.ingest(&base(json!({ "hook_event_name": "SessionStart" })), None, None);
        st.ingest(&json!({ "session_id": "s2", "cwd": "/Users/me/code/shop", "hook_event_name": "SessionStart" }), None, None);
        assert_eq!(st.drop_archived(&HashSet::from(["s1".to_string(), "nobody".to_string()])), ["s1"]);
        assert_eq!(st.sessions.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["s2"]);
        st.ingest(&base(json!({ "hook_event_name": "UserPromptSubmit", "prompt": "back again" })), None, None);
        assert!(st.sessions.iter().any(|s| s.id == "s1"));
    }

    const MIN: u64 = 60 * 1000;
    /// A session that asked a tool for something and is now on `call` (a PreToolUse payload's fields), or thinking.
    fn working(st: &mut Store, call: Option<Value>) {
        st.ingest(&base(json!({ "hook_event_name": "UserPromptSubmit", "prompt": "Fix the cart" })), None, None);
        st.ingest(&base(json!({ "hook_event_name": "PostToolUse", "tool_name": "Grep", "tool_input": { "pattern": "total" } })), None, None);
        if let Some(c) = call {
            let mut p = base(json!({ "hook_event_name": "PreToolUse" }));
            p.as_object_mut().unwrap().extend(c.as_object().unwrap().clone());
            st.ingest(&p, None, None);
        }
    }
    /// Backdates the main agent's last news by `ms` and runs the rescan's check: what it reports as gone quiet.
    fn quiet_after(st: &mut Store, ms: u64) -> Vec<Value> {
        st.sessions[0].last_event_at = now_ms() - ms;
        st.quiet(now_ms()).iter().map(|e| json!([e["type"], e["agentId"], e["tool"], e["summary"]])).collect()
    }

    #[test]
    fn an_agent_at_work_with_no_news_goes_quiet_after_5_minutes_10_on_a_command_or_its_timeout_and_a_minute() {
        for (call, minutes, tool, summary) in [
            (None, 5, Value::Null, Value::Null),
            (Some(json!({ "tool_name": "Read", "tool_input": { "file_path": "/Users/me/code/shop/cart.js" } })), 5, json!("Read"), json!("cart.js")),
            (Some(json!({ "tool_name": "Bash", "tool_input": { "command": "npm run dev" } })), 10, json!("Bash"), json!("npm run dev")),
            (Some(json!({ "tool_name": "Bash", "tool_input": { "command": "npm run e2e", "timeout": 20 * MIN } })), 21, json!("Bash"), json!("npm run e2e")),
            // Sent to the background, it returns at once.
            (Some(json!({ "tool_name": "Bash", "tool_input": { "command": "npm run dev", "timeout": 60 * MIN, "run_in_background": true } })), 10, json!("Bash"), json!("npm run dev")),
        ] {
            let mut st = Store::default();
            working(&mut st, call);
            assert_eq!(quiet_after(&mut st, minutes * MIN - 1000), Vec::<Value>::new(), "not yet at {minutes} min");
            assert_eq!(quiet_after(&mut st, minutes * MIN + 1000), vec![json!(["Quiet", null, tool, summary])], "quiet after {minutes} min");
            assert_eq!(st.snapshot()["sessions"][0]["quiet"]["tool"], tool);
        }
    }

    #[test]
    fn an_agent_goes_quiet_once_a_spell_its_next_hook_ends_the_spell_and_the_event_stays_for_pages_that_open_later() {
        let mut st = Store::default();
        working(&mut st, Some(json!({ "tool_name": "Bash", "tool_input": { "command": "npm test" } })));
        assert_eq!(quiet_after(&mut st, 11 * MIN).len(), 1);
        assert!(st.quiet(now_ms()).is_empty()); // still quiet: no second alert
        assert!(st.snapshot()["recent"].as_array().unwrap().iter().any(|e| e["type"] == "Quiet" && e["summary"] == "npm test"));
        st.ingest(&base(json!({ "agent_id": "x1", "agent_type": "Explore", "hook_event_name": "SubagentStart" })), None, None);
        assert_eq!(st.snapshot()["sessions"][0]["quiet"]["tool"], "Bash"); // a subagent's news isn't its own
        st.ingest(&base(json!({ "hook_event_name": "PostToolUse", "tool_name": "Bash", "tool_input": { "command": "npm test" } })), None, None);
        assert_eq!(st.snapshot()["sessions"][0]["quiet"], Value::Null);
        assert_eq!(quiet_after(&mut st, 6 * MIN), vec![json!(["Quiet", null, null, null])]); // silent again: a new spell
    }

    #[test]
    fn a_main_agent_waiting_on_its_subagent_is_never_quiet_but_the_silent_subagent_is() {
        let mut st = Store::default();
        working(&mut st, Some(json!({ "tool_name": "Agent", "tool_input": { "subagent_type": "general-purpose", "description": "Wire the frontend" } })));
        let sub = |extra: Value| { let mut v = base(json!({ "agent_id": "a1", "agent_type": "general-purpose" })); v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone()); v };
        st.ingest(&sub(json!({ "hook_event_name": "SubagentStart" })), None, None);
        st.ingest(&sub(json!({ "hook_event_name": "PreToolUse", "tool_name": "Read", "tool_input": { "file_path": "/Users/me/code/shop/app.js" } })), None, None);
        st.sessions[0].subagents[0].last_event_at = now_ms() - 30 * MIN;
        assert_eq!(quiet_after(&mut st, 30 * MIN), vec![json!(["Quiet", "a1", "Read", "app.js"])]);
        assert_eq!(st.sessions[0].quiet, None);
        assert_eq!(st.snapshot()["sessions"][0]["subagents"][0]["quiet"]["tool"], "Read");
    }

    #[test]
    fn an_agent_waiting_on_you_finished_known_only_from_its_log_or_from_a_tool_that_reports_only_turns_never_goes_quiet() {
        let mut asks = Store::default();
        working(&mut asks, None);
        asks.ingest(&base(json!({ "hook_event_name": "PermissionRequest", "tool_name": "Bash", "tool_input": { "command": "rm -rf dist" } })), None, None);
        assert!(quiet_after(&mut asks, 60 * MIN).is_empty());
        asks.resolve_waiting("s1", None, "Allowed from Agent Office"); // answered now: its silence starts now
        assert!(asks.quiet(now_ms()).is_empty());

        let mut done = Store::default();
        working(&mut done, None);
        done.ingest(&base(json!({ "hook_event_name": "Stop" })), None, None);
        assert!(quiet_after(&mut done, 60 * MIN).is_empty());

        let mut turns = Store::default();
        turns.ingest_from(&base(json!({ "hook_event_name": "UserPromptSubmit", "prompt": "Explain the cart" })), None, None, "learnharness", Origin::default());
        assert!(quiet_after(&mut turns, 60 * MIN).is_empty());

        let mut logged = Store::default();
        working(&mut logged, None);
        logged.adopt_subs("s1", &[FoundSub { id: "x1".into(), kind: "Explore".into(), task: Some("Look around".into()), at: 1 }]);
        assert!(logged.quiet(now_ms()).is_empty());
        logged.adopt(Found { at: now_ms() - 20 * MIN, ..found("s9", "working") });
        assert!(logged.quiet(now_ms()).is_empty());
    }

    #[test]
    fn a_log_that_ends_the_turn_ends_a_quiet_spell() {
        let mut st = Store::default();
        working(&mut st, None);
        assert_eq!(quiet_after(&mut st, 6 * MIN).len(), 1);
        st.adopt(Found { ended: true, ..found("s1", "done") });
        assert_eq!((st.sessions[0].status.as_str(), &st.sessions[0].quiet), ("done", &None));
    }

    #[test]
    fn after_the_computer_sleeps_silence_counts_from_when_it_woke() {
        let mut st = Store::default();
        working(&mut st, None);
        let t0 = now_ms();
        st.quiet(t0);
        st.sessions[0].last_event_at = t0 - 6 * MIN;
        let woke = t0 + 2 * MIN;
        let mut t = woke;
        while t <= woke + 5 * MIN {
            assert!(st.quiet(t).is_empty(), "silent since it woke at {t}");
            t += 10_000;
        }
        let e = st.quiet(woke + 5 * MIN + 10_000);
        assert_eq!((&e[0]["type"], &e[0]["since"]), (&json!("Quiet"), &json!(woke)));
    }
}
