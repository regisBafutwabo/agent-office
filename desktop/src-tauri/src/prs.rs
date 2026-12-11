//! Each agent's pull request: the one GitHub has for the branch its checkout pushed, with its checks and review, for
//! the agent's card. GitHub CLI (gh) asks with its own sign-in, so the office keeps no GitHub token. This asks the
//! internet, so it is off until you turn it on in Customize. Then the server asks only while an office page is on
//! screen, only about branches pushed to github.com from checkouts in your home or temp folder, at most 12 of them,
//! and keeps what it reads in memory only. bridge/prs.js does the same.
use crate::changes::{self, Upstream};
use crate::store;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

const GH_TIMEOUT: Duration = if cfg!(test) { Duration::from_secs(2) } else { Duration::from_secs(8) };
/// How long a checkout's branch reading is used.
const GIT_MS: u64 = 60_000;
/// A push or a pull request command: read again this much later, when GitHub has it.
const SOON_MS: u64 = 5000;
/// Checks still running, or pushed in the last RECENT_MS.
const BUSY_MS: u64 = 60_000;
const SETTLED_MS: u64 = 5 * 60_000;
const RECENT_MS: u64 = 10 * 60_000;
/// After gh failed.
const RETRY_MS: u64 = 60_000;
const MAX_BRANCHES: usize = 12;
const MAX_TITLE: usize = 120;
/// Bytes of gh's output read at most, as bridge/prs.js's maxBuffer.
const MAX_OUT: usize = 16 * 1024 * 1024;
const FIELDS: &str = "number,title,url,state,isDraft,reviewDecision,statusCheckRollup,headRefOid,updatedAt";
/// A pull request goes from another branch into one of these, so they have none of their own.
const BASE_BRANCHES: [&str; 4] = ["main", "master", "develop", "trunk"];
/// Where gh usually is, for an app opened from Finder, which gets no shell's PATH.
const GH_DIRS: [&str; 3] = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];
const GH: &str = if cfg!(windows) { "gh.exe" } else { "gh" };

/// String(v ?? '') in bridge/prs.js.
fn text(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

/// GitHub's own rules: an account starts with a letter or digit, a repository name has letters, digits, - . and _.
fn account_ok(s: &str) -> bool {
    s.len() <= 39 && s.bytes().next().is_some_and(|b| b.is_ascii_alphanumeric()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
fn repo_ok(s: &str) -> bool {
    s.split_once('/').is_some_and(|(owner, name)| {
        account_ok(owner) && (1..=100).contains(&name.len()) && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
    })
}

const GITHUB_HOSTS: [&str; 2] = ["github.com", "www.github.com"];
const REMOTE_SCHEMES: [&str; 5] = ["https", "http", "ssh", "git", "git+ssh"];
/// owner/name of a remote on github.com, in any form git takes it (https://, ssh://, git@github.com:owner/name), with
/// or without .git; None for another host. bridge/prs.js reads remotes the same way.
fn repo_of_remote(url: &str) -> Option<String> {
    let s = url.trim();
    let (host, rest) = match s.split_once("://") {
        Some((scheme, after)) => {
            if !REMOTE_SCHEMES.contains(&scheme.to_lowercase().as_str()) { return None; }
            after.split_once('/')?
        }
        None => s.split_once(':').filter(|(host, _)| !host.contains('/'))?,
    };
    // Without a user, a password or a port.
    let host = host.rsplit_once('@').map_or(host, |(_, h)| h).split(':').next().unwrap_or_default().to_lowercase();
    let name = rest.strip_suffix('/').unwrap_or(rest);
    let name = name.strip_suffix(".git").unwrap_or(name);
    (GITHUB_HOSTS.contains(&host.as_str()) && repo_ok(name)).then(|| name.to_string())
}

/// The branch a checkout pushed, keyed `owner/name#branch`.
#[derive(Clone, Debug, PartialEq)]
struct Branch {
    key: String,
    repo: String,
    branch: String,
    head: String,
    pushed: String,
}
/// None when there is no pull request to look for: nothing pushed, a base branch, or an origin not on github.com.
fn branch_of(up: Option<Upstream>) -> Option<Branch> {
    let up = up?;
    let repo = repo_of_remote(&up.origin)?;
    (!BASE_BRANCHES.contains(&up.branch.as_str())).then(|| Branch { key: format!("{repo}#{}", up.branch), repo, branch: up.branch, head: up.head, pushed: up.pushed })
}

/// A shell command that pushes, or opens or merges a pull request: GitHub has news about the branch a moment later.
/// Like store::is_merge, it reads each command of a line, after any VAR=value.
fn changes_pr(command: &str) -> bool {
    let cmd = command.replace("&&", ";").replace("||", ";").replace(['|', '\n'], ";");
    cmd.split(';').any(|part| {
        let mut w: Vec<&str> = part.split_whitespace().collect();
        while w.first().is_some_and(|t| t.split_once('=').is_some_and(|(k, _)| !k.is_empty() && k.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_'))) {
            w.remove(0);
        }
        match w.first().copied() {
            Some("gh") => w.get(1) == Some(&"pr") && matches!(w.get(2), Some(&"create") | Some(&"merge")),
            Some("git") => {
                let mut i = 1;
                while i < w.len() && w[i].starts_with('-') {
                    i += if w[i] == "-C" || w[i] == "-c" { 2 } else { 1 };
                }
                w.get(i) == Some(&"push")
            }
            _ => false,
        }
    })
}

/// One pull request's checks, the way GitHub sums them up: any failure fails, else any still running runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Checks { None, Pass, Running, Fail }
impl Checks {
    fn of(end: Option<&str>) -> Checks {
        match end.unwrap_or("") {
            "FAILURE" | "ERROR" | "TIMED_OUT" | "CANCELLED" | "ACTION_REQUIRED" | "STARTUP_FAILURE" => Checks::Fail,
            "PENDING" | "EXPECTED" | "QUEUED" | "IN_PROGRESS" | "WAITING" | "REQUESTED" => Checks::Running,
            // SUCCESS, NEUTRAL, SKIPPED, STALE, and any state GitHub adds later.
            _ => Checks::Pass,
        }
    }
    fn as_str(self) -> &'static str {
        match self { Checks::None => "none", Checks::Pass => "pass", Checks::Running => "running", Checks::Fail => "fail" }
    }
}
fn checks_of(rollup: &Value) -> Checks {
    rollup.as_array().into_iter().flatten().map(|c| {
        let end = if c["__typename"] == "StatusContext" { &c["state"] } else if c["status"] == "COMPLETED" { &c["conclusion"] } else { &c["status"] };
        Checks::of(end.as_str())
    }).max().unwrap_or(Checks::None)
}

fn cut(v: &Value) -> String {
    let s = text(v);
    if s.chars().count() > MAX_TITLE { s.chars().take(MAX_TITLE - 1).chain(['…']).collect() } else { s }
}

/// One pull request, as the card shows it.
#[derive(Clone, Debug, PartialEq, Serialize)]
struct Pr {
    number: u64,
    title: String,
    url: String,
    state: &'static str,
    draft: bool,
    checks: &'static str,
    review: &'static str,
}
/// The pull request of a branch the office watches, as the pages get it.
#[derive(Clone, Debug, PartialEq, Serialize)]
struct Entry {
    repo: String,
    branch: String,
    #[serde(flatten)]
    pr: Pr,
    /// When it was read last, by the server's clock.
    at: u64,
    /// gh failed since: this is the last good reading.
    stale: bool,
    reason: Option<&'static str>,
}

/// A page on GitHub: the only link a card offers, and the only one the app's window opens in your browser (main.rs).
pub fn github_page(url: &str) -> bool {
    url.starts_with("https://github.com/")
}

fn state_of(p: &Value) -> Option<&'static str> {
    match p["state"].as_str() { Some("OPEN") => Some("open"), Some("MERGED") => Some("merged"), Some("CLOSED") => Some("closed"), _ => None }
}
/// `gh pr list --head <branch> --state all --json …FIELDS`, newest first: the open pull request, else the newest merged
/// or closed one, but only while the checkout is still on the commit it had. A branch name used again for new work has
/// no pull request yet. Err when gh's answer isn't a list.
fn pick_pr(out: &str, head: &str) -> Result<Option<Pr>, Reason> {
    let Ok(Value::Array(list)) = serde_json::from_str::<Value>(out) else { return Err(Reason::Failed) };
    let prs: Vec<&Value> = list.iter().filter(|p| p.is_object() && state_of(p).is_some() && p["number"].as_u64().is_some_and(|n| n > 0)).collect();
    // The first of those updated last, as a stable sort would give it.
    let last = prs.iter().filter(|p| p["state"] != "OPEN").min_by(|a, b| text(&b["updatedAt"]).cmp(&text(&a["updatedAt"])));
    let Some(p) = prs.iter().find(|p| p["state"] == "OPEN").or(last.filter(|p| p["headRefOid"].as_str() == Some(head))) else { return Ok(None) };
    // The card links to it, so only a page on GitHub.
    let url = p["url"].as_str().filter(|u| github_page(u)).unwrap_or_default();
    let review = match p["reviewDecision"].as_str() { Some("APPROVED") => "approved", Some("CHANGES_REQUESTED") => "changes", Some("REVIEW_REQUIRED") => "waiting", _ => "none" };
    Ok(Some(Pr { number: p["number"].as_u64().unwrap_or_default(), title: cut(&p["title"]), url: url.into(), state: state_of(p).unwrap_or("open"), draft: p["isDraft"] == true,
        checks: checks_of(&p["statusCheckRollup"]).as_str(), review }))
}

fn usual_dirs() -> Vec<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path).chain(GH_DIRS.map(PathBuf::from))
        .chain(std::env::var_os("HOME").filter(|h| !h.is_empty()).map(|h| PathBuf::from(h).join(".local/bin"))).collect()
}
/// The first gh in `dirs` that can run.
fn gh_path(dirs: &[PathBuf]) -> Option<PathBuf> {
    dirs.iter().filter(|d| !d.as_os_str().is_empty()).map(|d| d.join(GH)).find(|p| {
        let Ok(meta) = std::fs::metadata(p) else { return false };
        #[cfg(unix)]
        let runnable = std::os::unix::fs::PermissionsExt::mode(&meta.permissions()) & 0o111 != 0;
        #[cfg(not(unix))]
        let runnable = true;
        meta.is_file() && runnable
    })
}
/// Where gh is, looked for again on each read, so installing it needs no restart. Tests never run your own gh: it
/// would ask GitHub as you.
pub fn find_gh() -> Option<PathBuf> {
    if cfg!(test) { None } else { gh_path(&usual_dirs()) }
}

/// Why gh gave no answer, for Customize to say in plain words.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Reason { NoGh, Timeout, SignedOut, NoRepo, Failed }
impl Reason {
    fn as_str(self) -> &'static str {
        match self { Reason::NoGh => "no-gh", Reason::Timeout => "timeout", Reason::SignedOut => "signed-out", Reason::NoRepo => "no-repo", Reason::Failed => "failed" }
    }
}
/// For gh that ran and failed: exit code 4 is gh's own "not signed in".
fn reason_of(code: Option<i32>, stderr: &str) -> Reason {
    let stderr = stderr.to_lowercase();
    let says = |phrases: &[&str]| phrases.iter().any(|p| stderr.contains(p));
    if code == Some(4) || says(&["gh auth login", "bad credentials", "http 401"]) {
        Reason::SignedOut
    } else if says(&["could not resolve to a repository", "http 404"]) {
        Reason::NoRepo
    } else {
        Reason::Failed
    }
}

fn drain<R: Read + Send + 'static>(pipe: Option<R>) -> JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(p) = pipe { let _ = p.take(MAX_OUT as u64 + 1).read_to_end(&mut buf); }
        buf
    })
}
/// Arguments only, never a shell, and every value joined to its flag, so a branch named like an option stays a name.
fn ask(gh: Option<&Path>, b: &Branch) -> Result<Option<Pr>, Reason> {
    let gh = gh.ok_or(Reason::NoGh)?;
    let args = ["pr".into(), "list".into(), format!("--repo={}", b.repo), format!("--head={}", b.branch), "--state=all".into(), "--limit=5".into(), format!("--json={FIELDS}")];
    let mut child = Command::new(gh).args(&args).envs([("GH_PROMPT_DISABLED", "1"), ("GH_NO_UPDATE_NOTIFIER", "1"), ("NO_COLOR", "1")])
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()
        .map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { Reason::NoGh } else { Reason::Failed })?;
    let (out, err) = (drain(child.stdout.take()), drain(child.stderr.take()));
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|_| Reason::Failed)?.filter(|_| out.is_finished() && err.is_finished()) {
            break status;
        }
        if started.elapsed() >= GH_TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            return Err(Reason::Timeout);
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    let (out, err) = (out.join().unwrap_or_default(), err.join().unwrap_or_default());
    if !status.success() { return Err(reason_of(status.code(), &String::from_utf8_lossy(&err))); }
    if out.len() > MAX_OUT { return Err(Reason::Failed); }
    pick_pr(&String::from_utf8_lossy(&out), &b.head)
}

/// A session, as far as its pull request goes: `at` is when it was last heard from.
pub struct Seat {
    pub id: String,
    pub cwd: String,
    pub at: u64,
}

struct Watch {
    b: Branch,
    pushed_at: u64,
    /// u64::MAX once merged or closed.
    next_at: u64,
    pr: Option<Entry>,
}

#[derive(Default)]
struct State {
    on: bool,
    /// cwd → (when read, branch_of).
    git: HashMap<String, (u64, Option<Branch>)>,
    /// cwd → when to read its branch again, after a push or a pull request command.
    soon: HashMap<String, u64>,
    /// key → the branch and its pull request, in the order first watched.
    watch: Vec<(String, Watch)>,
    /// session id → key, the sessions heard from last first.
    sessions: Vec<(String, String)>,
    /// Why the last ask failed, until one works.
    reason: Option<Reason>,
}

/// What the office knows: which branch each session is on, and the pull request of each branch it watches. tick reads
/// what is due; payload is what the pages get. The state's lock is never held while git or gh runs, so a snapshot
/// never waits on GitHub.
#[derive(Default)]
pub struct Prs {
    state: Mutex<State>,
    /// A read already under way is not started twice: the next tick catches up.
    busy: Mutex<()>,
}

impl Prs {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Off forgets every pull request; the branches stay, so a card can still offer to turn it on.
    pub fn set_on(&self, on: bool) {
        let mut st = self.state();
        st.on = on;
        if !on {
            st.watch.clear();
            st.reason = None;
        }
    }

    pub fn note_command(&self, cwd: &str, tool: &str, input: &Value, now: u64) {
        if tool == "Bash" && changes_pr(input["command"].as_str().unwrap_or("")) {
            self.state().soon.insert(cwd.into(), now + SOON_MS);
        }
    }

    /// Blocking: git and gh run here, gh for up to 8 seconds. Call it off the async runtime.
    pub fn tick(&self, seats: &[Seat], now: u64, gh: impl FnOnce() -> Option<PathBuf>) {
        let Ok(_busy) = self.busy.try_lock() else { return };
        let (read, forced_cwds) = {
            let mut st = self.state();
            let mut cwds: Vec<&String> = Vec::new();
            for s in seats {
                if !cwds.contains(&&s.cwd) && store::trusted_folder(Path::new(&s.cwd)) { cwds.push(&s.cwd); }
            }
            st.git.retain(|cwd, _| cwds.contains(&cwd));
            st.soon.retain(|cwd, _| cwds.contains(&cwd));
            let (mut read, mut forced) = (Vec::new(), HashSet::new());
            for cwd in cwds {
                let soon = st.soon.get(cwd).is_some_and(|t| *t <= now);
                if st.git.get(cwd).is_some_and(|(at, _)| now.saturating_sub(*at) < GIT_MS) && !soon { continue; }
                if soon {
                    st.soon.remove(cwd);
                    forced.insert(cwd.clone());
                }
                read.push(cwd.clone());
            }
            (read, forced)
        };
        let read: Vec<(String, Option<Branch>)> = std::thread::scope(|s| {
            let readers: Vec<_> = read.iter().map(|cwd| s.spawn(move || (cwd.clone(), branch_of(changes::upstream_of(cwd))))).collect();
            readers.into_iter().filter_map(|r| r.join().ok()).collect()
        });

        let due: Vec<Branch> = {
            let mut st = self.state();
            let mut forced = HashSet::new();
            for (cwd, branch) in read {
                if let Some(b) = branch.as_ref().filter(|_| forced_cwds.contains(&cwd)) { forced.insert(b.key.clone()); }
                st.git.insert(cwd, (now, branch));
            }
            // The branches of the sessions heard from last come first.
            let mut order: Vec<&Seat> = seats.iter().collect();
            order.sort_by(|a, b| b.at.cmp(&a.at));
            let (mut sessions, mut watched) = (Vec::new(), Vec::<Branch>::new());
            for s in order {
                let Some(b) = st.git.get(&s.cwd).and_then(|(_, b)| b.clone()) else { continue };
                sessions.push((s.id.clone(), b.key.clone()));
                if watched.len() < MAX_BRANCHES && !watched.iter().any(|w| w.key == b.key) { watched.push(b); }
            }
            st.sessions = sessions;
            if !st.on { return; }
            // No session on it any more.
            st.watch.retain(|(key, _)| watched.iter().any(|b| b.key == *key));
            for b in watched {
                let forced = forced.contains(&b.key);
                match st.watch.iter_mut().find(|(key, _)| *key == b.key) {
                    None => st.watch.push((b.key.clone(), Watch { pushed_at: if forced { now } else { 0 }, next_at: now, pr: None, b })),
                    // A push, a new commit or a command that changed the pull request: read it now, and keep reading it often.
                    Some((_, w)) => {
                        if forced || w.b.pushed != b.pushed { w.pushed_at = now; }
                        if forced || w.b.pushed != b.pushed || w.b.head != b.head {
                            w.b = b;
                            w.next_at = now;
                        }
                    }
                }
            }
            st.watch.iter().filter(|(_, w)| w.next_at <= now).map(|(_, w)| w.b.clone()).collect()
        };
        if due.is_empty() { return; }

        let gh = gh();
        let got: Vec<Result<Option<Pr>, Reason>> = std::thread::scope(|s| {
            let asks: Vec<_> = due.iter().map(|b| s.spawn(|| ask(gh.as_deref(), b))).collect();
            asks.into_iter().map(|a| a.join().unwrap_or(Err(Reason::Failed))).collect()
        });
        let mut st = self.state();
        // Turned off meanwhile: forget what came back.
        if !st.on { return; }
        for (b, got) in due.iter().zip(&got) {
            let Some((_, w)) = st.watch.iter_mut().find(|(key, _)| *key == b.key) else { continue };
            match got {
                Err(reason) => {
                    if let Some(e) = &mut w.pr {
                        e.stale = true;
                        e.reason = Some(reason.as_str());
                    }
                    w.next_at = now + RETRY_MS;
                }
                Ok(pr) => {
                    w.pr = pr.clone().map(|pr| Entry { repo: b.repo.clone(), branch: b.branch.clone(), pr, at: now, stale: false, reason: None });
                    let busy = pr.as_ref().is_some_and(|p| p.checks == "running") || now.saturating_sub(w.pushed_at) < RECENT_MS;
                    w.next_at = match pr {
                        Some(p) if p.state != "open" => u64::MAX,
                        _ => now + if busy { BUSY_MS } else { SETTLED_MS },
                    };
                }
            }
        }
        st.reason = got.iter().find_map(|g| g.as_ref().err().copied());
    }

    /// What the pages get: { on, prs: key → pull request, sessions: session id → key, reason }.
    pub fn payload(&self) -> Value {
        let st = self.state();
        let prs: Map<String, Value> = st.watch.iter().filter_map(|(key, w)| w.pr.as_ref().map(|e| (key.clone(), json!(e)))).collect();
        let sessions: Map<String, Value> = st.sessions.iter().map(|(id, key)| (id.clone(), key.clone().into())).collect();
        json!({ "on": st.on, "prs": prs, "sessions": sessions, "reason": st.reason.map(Reason::as_str) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// tests/fixtures/gh-prs.json: what gh answers and the pull request the office shows. bridge/prs.test.js checks
    /// the same file.
    const FIXTURE: &str = include_str!("../../../tests/fixtures/gh-prs.json");
    /// The fake gh that bridge/prs.test.js and the browser tests use.
    const FAKE_GH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests/fixtures/gh");
    const NOW: u64 = 1_796_904_000_000; // 2026-12-10T12:00:00Z
    const MIN: u64 = 60_000;
    const KEY: &str = "acme/shop#feat/coupon";

    fn git(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git").args(args).current_dir(dir).envs([("GIT_AUTHOR_NAME", "t"), ("GIT_AUTHOR_EMAIL", "t@t"), ("GIT_COMMITTER_NAME", "t"), ("GIT_COMMITTER_EMAIL", "t@t")])
            .stderr(Stdio::null()).output().unwrap();
        assert!(out.status.success(), "git {args:?}");
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }
    /// A checkout on `branch` that tracks origin/`upstream` (None: never pushed), with origin at `remote`. Returns
    /// its HEAD.
    fn checkout(dir: &Path, branch: &str, remote: &str, upstream: Option<&str>) -> String {
        std::fs::create_dir_all(dir).unwrap();
        git(dir, &["init", "-q", "-b", "main"]);
        git(dir, &["commit", "-q", "--allow-empty", "-m", "base"]);
        git(dir, &["remote", "add", "origin", remote]);
        if branch != "main" { git(dir, &["checkout", "-q", "-b", branch]); }
        if let Some(up) = upstream {
            git(dir, &["update-ref", &format!("refs/remotes/origin/{up}"), "HEAD"]);
            git(dir, &["branch", "-q", "-u", &format!("origin/{up}")]);
        }
        git(dir, &["rev-parse", "HEAD"])
    }
    fn shop(dir: &Path) -> String {
        checkout(dir, "feat/coupon", "https://github.com/acme/shop.git", Some("feat/coupon"))
    }
    /// A commit, pushed when `push`: what an agent's git push leaves in the checkout.
    fn commit(dir: &Path, push: bool) -> String {
        git(dir, &["commit", "-q", "--allow-empty", "-m", "more"]);
        if push {
            let up = git(dir, &["rev-parse", "--abbrev-ref", "@{u}"]);
            git(dir, &["update-ref", &format!("refs/remotes/{up}"), "HEAD"]);
        }
        git(dir, &["rev-parse", "HEAD"])
    }

    /// A folder with checkouts in it and the fake gh, through a script of its own: tests run at once in one process,
    /// so none of them can share it through the environment. The fake answers from <dir>/prs.json, { branch: [pull
    /// requests] }, the way <dir>/mode says, and adds each call to <dir>/calls.
    #[cfg(unix)]
    struct Bench { dir: PathBuf, gh: PathBuf, prs: Prs }
    #[cfg(unix)]
    impl Bench {
        fn new() -> Bench {
            use std::os::unix::fs::PermissionsExt;
            // Not the real path: on macOS that is under /private, outside the temp folder.
            let dir = std::env::temp_dir().join(format!("office-prs-{}-{}", std::process::id(), crate::auth::random_hex()));
            std::fs::create_dir_all(&dir).unwrap();
            let gh = dir.join("gh");
            std::fs::write(&gh, format!("#!/bin/sh\nFAKE_GH_DIR=\"$(dirname \"$0\")\" exec node '{FAKE_GH}' \"$@\"\n")).unwrap();
            std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();
            Bench { dir, gh, prs: Prs::default() }
        }
        fn answer(&self, branch: &str, list: Value) {
            let file = self.dir.join("prs.json");
            let mut all: Value = std::fs::read_to_string(&file).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(json!({}));
            all[branch] = list;
            std::fs::write(file, all.to_string()).unwrap();
        }
        fn mode(&self, mode: &str) {
            std::fs::write(self.dir.join("mode"), mode).unwrap();
        }
        fn calls(&self) -> Vec<String> {
            std::fs::read_to_string(self.dir.join("calls")).unwrap_or_default().lines().map(String::from).collect()
        }
        fn tick(&self, seats: &[Seat], now: u64) {
            self.prs.tick(seats, now, || Some(self.gh.clone()));
        }
        /// Whether a tick at `now` asked gh.
        fn reads_at(&self, seats: &[Seat], now: u64) -> bool {
            let n = self.calls().len();
            self.tick(seats, now);
            self.calls().len() > n
        }
    }
    #[cfg(unix)]
    impl Drop for Bench {
        fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.dir); }
    }
    fn seat(id: &str, cwd: &Path, at: u64) -> Seat {
        Seat { id: id.into(), cwd: cwd.to_string_lossy().into_owned(), at }
    }
    fn pr(number: u64, state: &str, more: Value) -> Value {
        let mut p = json!({ "number": number, "title": format!("Pull request {number}"), "url": format!("https://github.com/acme/shop/pull/{number}"), "state": state, "isDraft": false,
            "reviewDecision": "", "statusCheckRollup": [], "headRefOid": "", "updatedAt": "2026-12-10T09:00:00Z" });
        for (k, v) in more.as_object().into_iter().flatten() { p[k] = v.clone(); }
        p
    }
    fn running() -> Value { json!({ "statusCheckRollup": [{ "__typename": "CheckRun", "status": "IN_PROGRESS", "conclusion": "" }] }) }
    fn passed() -> Value { json!({ "statusCheckRollup": [{ "__typename": "CheckRun", "status": "COMPLETED", "conclusion": "SUCCESS" }] }) }

    #[test]
    fn the_pull_request_shown_for_each_answer_gh_can_give_is_the_one_the_bridge_shows() {
        let f: Value = serde_json::from_str(FIXTURE).unwrap();
        for c in f["cases"].as_array().unwrap() {
            let got = pick_pr(&c["gh"].to_string(), c["head"].as_str().unwrap()).unwrap();
            assert_eq!(json!(got), c["pr"], "{}", c["name"]);
        }
        assert_eq!(pick_pr("not json", "a1a1"), Err(Reason::Failed));
        assert_eq!(pick_pr(r#"{"message":"nope"}"#, "a1a1"), Err(Reason::Failed));
        for c in f["checks"].as_array().unwrap() {
            assert_eq!(checks_of(&c["rollup"]).as_str(), c["checks"], "{}", c["rollup"]);
        }
        for r in f["remotes"].as_array().unwrap() {
            assert_eq!(json!(repo_of_remote(r[0].as_str().unwrap())), r[1], "{}", r[0]);
        }
    }

    #[test]
    fn a_push_or_a_pull_request_opened_or_merged_is_news_for_github_and_other_commands_are_not() {
        for c in ["git push", "git push -u origin feat/x", "git -C ../shop push", "GIT_SSH=x git push --force-with-lease", "npm test && git push", "gh pr create --fill", "gh pr merge 12 --squash"] {
            assert!(changes_pr(c), "{c}");
        }
        for c in ["git pull", "git commit -m \"push it\"", "echo git push", "gh pr view 12", "gh pr list", "git pushx", ""] {
            assert!(!changes_pr(c), "{c}");
        }
        assert_eq!(reason_of(Some(4), ""), Reason::SignedOut);
        assert_eq!(reason_of(Some(1), "HTTP 401: Bad credentials (https://api.github.com/graphql)"), Reason::SignedOut);
        assert_eq!(reason_of(Some(1), "GraphQL: Could not resolve to a Repository with the name 'a/b'."), Reason::NoRepo);
        assert_eq!(reason_of(Some(1), "something else"), Reason::Failed);
    }

    #[cfg(unix)]
    #[test]
    fn gh_is_asked_about_the_branch_a_checkout_pushed_only_while_turned_on_each_value_joined_to_its_flag() {
        let b = Bench::new();
        let cwd = b.dir.join("shop");
        shop(&cwd);
        let f: Value = serde_json::from_str(FIXTURE).unwrap();
        b.answer("feat/coupon", f["cases"][0]["gh"].clone());
        let seats = [seat("s1", &cwd, NOW)];
        b.tick(&seats, NOW);
        assert!(b.calls().is_empty(), "off: nothing is asked");
        assert_eq!(b.prs.payload(), json!({ "on": false, "prs": {}, "sessions": { "s1": KEY }, "reason": null }), "off, a card still knows its branch was pushed");

        b.prs.set_on(true);
        b.tick(&seats, NOW);
        assert_eq!(b.calls(), [format!("pr list --repo=acme/shop --head=feat/coupon --state=all --limit=5 --json={FIELDS}")]);
        let mut want = json!({ "repo": "acme/shop", "branch": "feat/coupon" });
        for (k, v) in f["cases"][0]["pr"].as_object().unwrap() { want[k] = v.clone(); }
        want["at"] = NOW.into();
        want["stale"] = false.into();
        want["reason"] = Value::Null;
        assert_eq!(b.prs.payload(), json!({ "on": true, "prs": { KEY: want }, "sessions": { "s1": KEY }, "reason": null }));
        assert_eq!(b.prs.payload()["prs"][KEY].to_string(), want.to_string(), "in the bridge's order");

        b.prs.set_on(false);
        assert_eq!(b.prs.payload()["prs"], json!({}), "off forgets what was read");
        b.tick(&seats, NOW + 10 * MIN);
        assert_eq!(b.calls().len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn no_call_for_a_checkout_never_pushed_on_a_base_branch_pushed_elsewhere_than_github_detached_or_outside_the_home_and_temp_folders() {
        let b = Bench::new();
        let at = |n: &str| b.dir.join(n);
        checkout(&at("local"), "feat/coupon", "https://github.com/acme/shop.git", None);
        checkout(&at("main"), "main", "https://github.com/acme/shop.git", Some("main"));
        checkout(&at("lab"), "feat/coupon", "git@gitlab.com:acme/shop.git", Some("feat/coupon"));
        shop(&at("loose"));
        git(&at("loose"), &["checkout", "-q", "--detach"]);
        checkout(&at("fork"), "feat/coupon", "https://github.com/acme/shop.git", None);
        git(&at("fork"), &["remote", "add", "mine", "https://github.com/me/shop.git"]);
        git(&at("fork"), &["update-ref", "refs/remotes/mine/feat/coupon", "HEAD"]);
        git(&at("fork"), &["branch", "-q", "-u", "mine/feat/coupon"]);
        b.prs.set_on(true);
        let seats: Vec<Seat> = ["local", "main", "lab", "loose", "fork"].iter().enumerate().map(|(i, n)| seat(n, &at(n), NOW - i as u64)).collect();
        b.tick(&seats, NOW);
        assert_eq!((b.calls(), b.prs.payload()["sessions"].clone()), (vec![], json!({})));

        // On macOS the temp folder is reached through a link: the same checkout by its real path is outside it.
        shop(&at("away"));
        let real = at("away").canonicalize().unwrap();
        if !store::trusted_folder(&real) {
            b.tick(&[seat("away", &real, NOW)], NOW);
            assert!(b.calls().is_empty(), "a folder outside the home and temp folders is not read");
        }
        b.tick(&[seat("away", &at("away"), NOW)], NOW + 2 * MIN);
        assert_eq!(b.calls().len(), 1, "the same checkout inside them is");
    }

    #[cfg(unix)]
    #[test]
    fn a_branch_named_like_an_option_stays_the_name_given_to_head() {
        let b = Bench::new();
        let cwd = b.dir.join("shop");
        checkout(&cwd, "feat/x", "https://github.com/acme/shop.git", Some("--web"));
        b.answer("--web", json!([pr(7, "OPEN", json!({}))]));
        b.prs.set_on(true);
        b.tick(&[seat("s1", &cwd, NOW)], NOW);
        let call = b.calls()[0].clone();
        let args: Vec<&str> = call.split(' ').collect();
        assert!(args.contains(&"--head=--web") && !args.contains(&"--web"), "{call}");
        assert_eq!(b.prs.payload()["prs"]["acme/shop#--web"]["number"], 7);
    }

    #[cfg(unix)]
    #[test]
    fn a_branch_is_read_every_minute_while_checks_run_or_after_a_push_every_five_minutes_once_settled_and_no_more_once_merged() {
        let b = Bench::new();
        let cwd = b.dir.join("shop");
        let seats = [seat("s1", &cwd, NOW)];
        let head = shop(&cwd);
        b.prs.set_on(true);
        b.answer("feat/coupon", json!([pr(112, "OPEN", running())]));
        assert!(b.reads_at(&seats, NOW));
        assert!(!b.reads_at(&seats, NOW + MIN - 1), "checks running: not before a minute");
        b.answer("feat/coupon", json!([pr(112, "OPEN", passed())]));
        assert!(b.reads_at(&seats, NOW + MIN));
        assert_eq!(b.prs.payload()["prs"][KEY]["checks"], "pass");
        assert!(!b.reads_at(&seats, NOW + 6 * MIN - 1), "settled: not before five minutes");
        assert!(b.reads_at(&seats, NOW + 6 * MIN));

        // The agent pushes, within a minute of the last look at its checkout: its command asks for a reading 5 s
        // later, and the branch is read each minute for ten minutes.
        let mut t = NOW + 6 * MIN + 10_000;
        let pushed = commit(&cwd, true);
        let cwd_s = cwd.to_string_lossy().into_owned();
        b.prs.note_command(&cwd_s, "Bash", &json!({ "command": "git push" }), t);
        assert!(!b.reads_at(&seats, t + 4999));
        assert!(b.reads_at(&seats, t + 5000), "the push is read 5 s later");
        b.prs.note_command(&cwd_s, "Bash", &json!({ "command": "npm test" }), t + 10_000);
        assert!(!b.reads_at(&seats, t + 15_000), "other commands ask for nothing");
        assert!(b.reads_at(&seats, t + 5000 + MIN), "a minute after the push, checks passing or not");

        b.answer("feat/coupon", json!([pr(112, "MERGED", json!({ "headRefOid": pushed }))]));
        t += 5000 + MIN + 10_000;
        b.prs.note_command(&cwd_s, "Bash", &json!({ "command": "gh pr merge 112 --squash" }), t);
        assert!(b.reads_at(&seats, t + 5000));
        assert_eq!(b.prs.payload()["prs"][KEY]["state"], "merged");
        assert!(!b.reads_at(&seats, t + 60 * MIN), "merged: read once, then no more");
        assert_ne!(head, pushed);
    }

    #[cfg(unix)]
    #[test]
    fn the_branch_used_again_after_its_merge_shows_no_pull_request_until_a_new_one_opens() {
        let b = Bench::new();
        let cwd = b.dir.join("shop");
        let seats = [seat("s1", &cwd, NOW)];
        let head = shop(&cwd);
        b.answer("feat/coupon", json!([pr(98, "MERGED", json!({ "headRefOid": head }))]));
        b.prs.set_on(true);
        b.tick(&seats, NOW);
        assert_eq!(b.prs.payload()["prs"][KEY]["state"], "merged");
        commit(&cwd, false);
        b.tick(&seats, NOW + 2 * MIN);
        assert_eq!(b.calls().len(), 2, "a new commit is read again, merged or not");
        assert_eq!(b.prs.payload()["prs"], json!({}));
    }

    #[cfg(unix)]
    #[test]
    fn when_gh_fails_the_last_reading_stays_marked_stale_with_the_reason_until_gh_answers_again() {
        let b = Bench::new();
        let cwd = b.dir.join("shop");
        let seats = [seat("s1", &cwd, NOW)];
        shop(&cwd);
        b.answer("feat/coupon", json!([pr(112, "OPEN", running())]));
        b.prs.set_on(true);
        b.tick(&seats, NOW);
        let good = b.prs.payload()["prs"][KEY].clone();
        for (mode, reason, t) in [("signed-out", "signed-out", NOW + MIN), ("garbage", "failed", NOW + 2 * MIN), ("failed", "failed", NOW + 3 * MIN), ("slow", "timeout", NOW + 4 * MIN)] {
            b.mode(mode);
            let started = Instant::now();
            b.tick(&seats, t);
            assert!(started.elapsed() < GH_TIMEOUT + Duration::from_secs(2), "{mode}: {:?}", started.elapsed());
            let mut want = good.clone();
            want["stale"] = true.into();
            want["reason"] = reason.into();
            assert_eq!(b.prs.payload()["prs"][KEY], want, "{mode}");
            assert_eq!(b.prs.payload()["reason"], reason, "{mode}");
        }
        b.mode("ok");
        b.tick(&seats, NOW + 5 * MIN);
        let mut want = good.clone();
        want["at"] = (NOW + 5 * MIN).into();
        assert_eq!(b.prs.payload()["prs"][KEY], want);
        assert_eq!(b.prs.payload()["reason"], Value::Null);

        let none = Prs::default();
        none.set_on(true);
        none.tick(&seats, NOW, || None);
        assert_eq!(none.payload(), json!({ "on": true, "prs": {}, "sessions": { "s1": KEY }, "reason": "no-gh" }));
    }

    #[cfg(unix)]
    #[test]
    fn a_branch_no_session_is_on_is_dropped_and_at_most_the_12_branches_heard_from_last_are_read() {
        let b = Bench::new();
        let main = b.dir.join("shop");
        checkout(&main, "main", "https://github.com/acme/shop.git", Some("main"));
        let mut cwds = Vec::new();
        for i in 0..13 {
            let wt = b.dir.join(format!("wt{i}"));
            git(&main, &["worktree", "add", "-q", "-b", &format!("feat/{i}"), &wt.to_string_lossy()]);
            git(&wt, &["update-ref", &format!("refs/remotes/origin/feat/{i}"), "HEAD"]);
            git(&wt, &["branch", "-q", "-u", &format!("origin/feat/{i}")]);
            b.answer(&format!("feat/{i}"), json!([pr(100 + i, "OPEN", json!({}))]));
            cwds.push(wt);
        }
        b.prs.set_on(true);
        // s0 was heard from first.
        let seats: Vec<Seat> = cwds.iter().enumerate().map(|(i, cwd)| seat(&format!("s{i}"), cwd, NOW + i as u64)).collect();
        b.tick(&seats, NOW + 20);
        let heads: Vec<String> = b.calls().iter().map(|c| c.split(' ').find_map(|a| a.strip_prefix("--head=")).unwrap().to_string()).collect();
        assert_eq!(heads.len(), 12);
        assert!(!heads.contains(&"feat/0".to_string()), "the one heard from longest ago waits");
        assert_eq!(b.prs.payload()["sessions"].as_object().unwrap().len(), 13, "every card still knows its branch");

        b.tick(&seats[1..2], NOW + 30);
        assert_eq!(b.prs.payload()["prs"].as_object().unwrap().keys().collect::<Vec<_>>(), ["acme/shop#feat/1"], "the sessions on the others left");
        assert_eq!(b.prs.payload()["sessions"], json!({ "s1": "acme/shop#feat/1" }));
        b.tick(&[], NOW + 10 * MIN);
        assert_eq!((b.calls().len(), b.prs.payload()["prs"].clone()), (12, json!({})));
    }
}
