//! The Fix Bench: the pull requests on one GitHub repository that one author, such as Cursor's cloud agents
//! (app/cursor), opens, or that wait for your review. GitHub CLI (gh) reads them with its own sign-in, so the office
//! keeps no GitHub token. This is the one place the office asks the internet for something: the bench only once you
//! pick a repository, only while a page asks, and at most once a minute; the repositories and authors to pick from
//! only while you choose them in Customize. bridge/fixes.js does the same.
use crate::auth;
use serde_json::{json, Map, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

const GH_TIMEOUT: Duration = if cfg!(test) { Duration::from_secs(2) } else { Duration::from_secs(8) };
/// Every page shares a reading this fresh.
const CACHE_MS: u64 = 60_000;
/// Your repositories on GitHub change seldom.
const REPOS_MS: u64 = 5 * 60_000;
const MAX_REPOS: usize = 100;
/// Pull requests asked for, of each kind, to count them.
const FETCH: usize = 100;
const MAX_OPEN: usize = 20;
const MAX_MERGED: usize = 10;
const MAX_TITLE: usize = 120;
/// Bytes of gh's output read at most, as bridge/fixes.js's maxBuffer.
const MAX_OUT: usize = 16 * 1024 * 1024;
const DAY_MS: u64 = 24 * 3600_000;
const CONFIG_FILE: &str = "fix-bench.json";
const DEFAULT_AUTHOR: &str = "app/cursor";
/// Where gh usually is, for an app opened from Finder, which gets no shell's PATH.
const GH_DIRS: [&str; 3] = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];
const GH: &str = if cfg!(windows) { "gh.exe" } else { "gh" };

/// Which pull requests the bench shows.
#[derive(Clone, Debug, PartialEq)]
enum Filter {
    /// The ones this author opens: a GitHub user, or app/ and a GitHub app's name.
    Author(String),
    /// The open ones that wait for a review from the account gh is signed in with.
    Review,
}
impl Filter {
    fn by_default() -> Filter {
        Filter::Author(DEFAULT_AUTHOR.into())
    }
    fn to_json(&self) -> Value {
        match self {
            Filter::Author(author) => json!({ "kind": "author", "author": author }),
            Filter::Review => json!({ "kind": "review" }),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
struct Config {
    repo: String,
    filter: Filter,
    /// Set by AGENT_OFFICE_FIX_REPO, which the page can't change.
    env: bool,
}

/// String(v ?? '') in bridge/fixes.js.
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
fn author_ok(s: &str) -> bool {
    account_ok(s.strip_prefix("app/").unwrap_or(s))
}

/// {repo, filter}, or None when a name isn't one GitHub could have. No author means app/cursor, and a file saved before
/// there were filters, {repo, author}, is read as that author's.
fn parse_config(v: &Value) -> Option<Config> {
    let repo = text(&v["repo"]).trim().to_string();
    let author_of = |a: &Value| Some(text(a).trim().to_string()).filter(|a| !a.is_empty()).unwrap_or_else(|| DEFAULT_AUTHOR.into());
    let filter = match &v["filter"] {
        Value::Null => Filter::Author(author_of(&v["author"])),
        f if f["kind"] == "review" => Filter::Review,
        f if f["kind"] == "author" => Filter::Author(author_of(&f["author"])),
        _ => return None,
    };
    let names_ok = repo_ok(&repo) && match &filter { Filter::Author(author) => author_ok(author), Filter::Review => true };
    names_ok.then_some(Config { repo, filter, env: false })
}

pub fn env_repo() -> Option<String> {
    std::env::var_os("AGENT_OFFICE_FIX_REPO").filter(|v| !v.is_empty()).map(|v| v.to_string_lossy().into_owned())
}
/// AGENT_OFFICE_FIX_REPO (`env`), else the file the page saves, never read through a link; None while the bench is off.
fn config(env: Option<String>, dir: &Path) -> Option<Config> {
    if let Some(repo) = env {
        return parse_config(&json!({ "repo": repo })).map(|c| Config { env: true, ..c });
    }
    let saved: Value = serde_json::from_str(&auth::read_own_file(&dir.join(CONFIG_FILE)).ok()?).ok()?;
    parse_config(&saved)
}

/// What the page saved: an empty repository turns the bench off. None when the names aren't valid.
pub fn save_config(dir: &Path, v: &Value) -> std::io::Result<Option<Value>> {
    BENCH.forget();
    if text(&v["repo"]).trim().is_empty() {
        match std::fs::remove_file(dir.join(CONFIG_FILE)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
            _ => return Ok(Some(json!({ "repo": null, "filter": Filter::by_default().to_json() }))),
        }
    }
    let Some(c) = parse_config(v) else { return Ok(None) };
    let saved = json!({ "repo": c.repo, "filter": c.filter.to_json() });
    auth::write_own_file(dir, CONFIG_FILE, &format!("{saved}\n"))?;
    Ok(Some(saved))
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
fn list(out: &str) -> Option<Vec<Value>> {
    let Value::Array(all) = serde_json::from_str(out).ok()? else { return None };
    Some(all.into_iter().filter(Value::is_object).collect())
}
fn number(v: &Value) -> Value {
    if v.is_number() { v.clone() } else { Value::Null }
}
/// `gh pr list --json number,title,url,headRefName,isDraft,updatedAt,statusCheckRollup --state open`, newest first.
fn parse_open(out: &str) -> Option<Map<String, Value>> {
    let all = list(out)?;
    let open: Vec<Value> = all.iter().take(MAX_OPEN).map(|p| json!({ "number": number(&p["number"]), "title": cut(&p["title"]), "url": text(&p["url"]),
        "branch": text(&p["headRefName"]), "draft": p["isDraft"] == true, "checks": checks_of(&p["statusCheckRollup"]).as_str(), "updatedAt": text(&p["updatedAt"]) })).collect();
    Some(Map::from_iter([("openCount".into(), all.len().into()), ("open".into(), open.into())]))
}
/// `gh pr list --json number,title,url,mergedAt --state merged --search merged:>=…`: the last week's, latest first.
fn parse_merged(out: &str) -> Option<Map<String, Value>> {
    let mut all = list(out)?;
    all.sort_by_key(|p| std::cmp::Reverse(text(&p["mergedAt"])));
    let merged: Vec<Value> = all.iter().take(MAX_MERGED)
        .map(|p| json!({ "number": number(&p["number"]), "title": cut(&p["title"]), "url": text(&p["url"]), "mergedAt": text(&p["mergedAt"]) })).collect();
    Some(Map::from_iter([("mergedCount".into(), all.len().into()), ("merged".into(), merged.into())]))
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
/// Tests never run your own gh: it would ask GitHub as you.
fn find_gh() -> Option<PathBuf> {
    if cfg!(test) { None } else { gh_path(&usual_dirs()) }
}

/// Why gh gave no list, for the page to say in plain words.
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
/// Arguments only, never a shell, and every value joined to its flag, so a name can't pass for an option.
fn run(gh: &Path, args: &[String]) -> Result<String, Reason> {
    let mut child = Command::new(gh).args(args).envs([("GH_PROMPT_DISABLED", "1"), ("GH_NO_UPDATE_NOTIFIER", "1"), ("NO_COLOR", "1")])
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
    Ok(String::from_utf8_lossy(&out).into_owned())
}

/// (year, month, day) of a day counted from 1970-01-01, in the proleptic Gregorian calendar (Howard Hinnant's
/// civil_from_days).
fn civil(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (d, m) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}
/// The UTC date a week before `now`, as GitHub's merged:>= search takes it.
fn since(now: u64) -> String {
    let (y, m, d) = civil((now.saturating_sub(7 * DAY_MS) / DAY_MS) as i64);
    format!("{y:04}-{m:02}-{d:02}")
}

fn fetch(repo: &str, filter: &Filter, gh: Option<PathBuf>, now: u64) -> Result<Map<String, Value>, Reason> {
    let gh = gh.ok_or(Reason::NoGh)?;
    // gh's search reads @me as the account gh is signed in with.
    let by = match filter { Filter::Author(author) => format!("--author={author}"), Filter::Review => "--search=review-requested:@me".into() };
    let ask = |rest: &[String]| [&["pr".into(), "list".into(), format!("--repo={repo}"), by.clone(), format!("--limit={FETCH}")][..], rest].concat();
    let open_args = ask(&["--state=open".into(), "--json=number,title,url,headRefName,isDraft,updatedAt,statusCheckRollup".into()]);
    let merged_args = ask(&["--state=merged".into(), format!("--search=merged:>={}", since(now)), "--json=number,title,url,mergedAt".into()]);
    // A merged pull request waits for no one's review, so the review view has no merged list.
    let (open, merged) = std::thread::scope(|s| {
        let open = s.spawn(|| run(&gh, &open_args));
        let merged = matches!(filter, Filter::Author(_)).then(|| run(&gh, &merged_args));
        (open.join().unwrap_or(Err(Reason::Failed)), merged)
    });
    let (open, merged) = (open?, merged.transpose()?);
    let mut got = parse_open(&open).ok_or(Reason::Failed)?;
    if let Some(merged) = merged {
        got.extend(parse_merged(&merged).ok_or(Reason::Failed)?);
    }
    // Asked by author or review, GitHub searches, and a search finds nothing in a repository it can't see too: tell
    // those apart.
    if got["openCount"] == 0 && got.get("mergedCount").is_none_or(|n| *n == 0) {
        run(&gh, &["api".into(), format!("repos/{repo}"), "--jq=.full_name".into()])?;
    }
    Ok(got)
}

struct Reading {
    key: String,
    /// Bench::saves when it was read: a save since makes it no use.
    saves: u64,
    at: u64,
    answer: Value,
    /// The last good list for this key, with its own `at`, shown while gh fails.
    good: Option<Map<String, Value>>,
}
/// The last reading, shared by every page. One lock across gh's run, so pages that ask at once share one run.
struct Bench {
    last: Mutex<Option<Reading>>,
    saves: AtomicU64,
}
static BENCH: Bench = Bench::new();

fn with(mut head: Value, tail: &Map<String, Value>) -> Value {
    if let Value::Object(m) = &mut head { m.extend(tail.clone()); }
    head
}
impl Bench {
    const fn new() -> Bench {
        Bench { last: Mutex::new(None), saves: AtomicU64::new(0) }
    }
    /// A save is read fresh, without the list from before it. Counted, not locked, so a save never waits on gh.
    fn forget(&self) {
        self.saves.fetch_add(1, Ordering::SeqCst);
    }
    /// The bench for the page. A reading that fails keeps showing the last good one, marked stale, with the reason.
    fn read(&self, cfg: Option<Config>, gh: impl FnOnce() -> Option<PathBuf>, now: u64) -> Value {
        let Some(Config { repo, filter, env }) = cfg else { return json!({ "ok": false, "reason": "off", "repo": null, "filter": Filter::by_default().to_json() }) };
        let key = json!([repo, filter.to_json()]).to_string();
        let saves = self.saves.load(Ordering::SeqCst);
        let mut last = self.last.lock().unwrap();
        let same = last.as_ref().filter(|r| r.key == key && r.saves == saves);
        if let Some(r) = same.filter(|r| now.saturating_sub(r.at) < CACHE_MS) {
            return r.answer.clone();
        }
        let good = same.and_then(|r| r.good.clone());
        let reading = fetch(&repo, &filter, gh(), now).map(|mut got| { got.insert("at".into(), crate::store::now_ms().into()); got });
        let filter = filter.to_json();
        let answer = match (&reading, &good) {
            (Ok(got), _) => with(json!({ "ok": true, "repo": repo, "filter": filter, "env": env, "stale": false }), got),
            (Err(why), Some(good)) => with(json!({ "ok": true, "repo": repo, "filter": filter, "env": env, "stale": true, "reason": why.as_str() }), good),
            (Err(why), None) => json!({ "ok": false, "repo": repo, "filter": filter, "env": env, "reason": why.as_str(), "at": crate::store::now_ms() }),
        };
        *last = Some(Reading { key, saves, at: now, answer: answer.clone(), good: reading.ok().or(good) });
        answer
    }
}

/// Blocking: gh may take up to 8 seconds. Call it off the async runtime.
pub fn fixes(dir: &Path) -> Value {
    BENCH.read(config(env_repo(), dir), find_gh, crate::store::now_ms())
}

// What Customize offers to pick from, so no one has to type a name. Read only while you choose there.

const GITHUB_HOSTS: [&str; 2] = ["github.com", "www.github.com"];
const REMOTE_SCHEMES: [&str; 5] = ["https", "http", "ssh", "git", "git+ssh"];
/// owner/name of a remote on github.com, in any form git takes it (https://, ssh://, git@github.com:owner/name), with
/// or without .git; None for another host. bridge/fixes.js reads remotes the same way.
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
/// The office's checkouts first, then GitHub's, each name once whatever its case, at most MAX_REPOS.
fn merge_repos(office: &[String], github: &[String]) -> Vec<Value> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for (from, names) in [("office", office), ("github", github)] {
        for repo in names {
            if out.len() < MAX_REPOS && seen.insert(repo.to_lowercase()) { out.push(json!({ "repo": repo, "from": from })); }
        }
    }
    out
}

/// `gh pr list --state all --json author`, newest first: who opens pull requests there, the most first, each once. A bot
/// comes as app/ and its name, which is what --author takes.
fn parse_authors(out: &str) -> Option<Vec<Value>> {
    let mut by: Vec<(String, bool, u64)> = Vec::new();
    for p in list(out)? {
        let login = text(&p["author"]["login"]);
        if !author_ok(&login) { continue; }
        match by.iter_mut().find(|(seen, _, _)| *seen == login) {
            Some(seen) => seen.2 += 1,
            None => by.push((login, p["author"]["is_bot"] == true, 1)),
        }
    }
    // A stable sort: of two with as many, the latest first.
    by.sort_by_key(|(_, _, count)| std::cmp::Reverse(*count));
    Some(by.into_iter().map(|(author, bot, count)| json!({ "author": author, "bot": bot, "count": count })).collect())
}

/// Your repositories on GitHub with when they were read, and the authors of the last repository asked about. A failed
/// reading isn't kept, so a list comes as soon as gh is signed in. One lock each across gh's run, as Bench does.
struct Lists {
    mine: Mutex<Option<(u64, Vec<String>)>>,
    authors: Mutex<Option<(String, u64, Value)>>,
}
static LISTS: Lists = Lists::new();
impl Lists {
    const fn new() -> Lists {
        Lists { mine: Mutex::new(None), authors: Mutex::new(None) }
    }
    /// Yours on GitHub, your organizations' and the ones you work on, the last pushed to first: one page of 100.
    fn github_repos(&self, gh: impl FnOnce() -> Option<PathBuf>, now: u64) -> Result<Vec<String>, Reason> {
        let mut mine = self.mine.lock().unwrap();
        if let Some((_, repos)) = mine.as_ref().filter(|(at, _)| now.saturating_sub(*at) < REPOS_MS) {
            return Ok(repos.clone());
        }
        let args = ["api".into(), "user/repos?affiliation=owner,collaborator,organization_member&sort=pushed&per_page=100".into(), "--jq=.[].full_name".into()];
        let got = gh().ok_or(Reason::NoGh).and_then(|gh| run(&gh, &args))
            .map(|out| out.lines().map(str::trim).filter(|s| repo_ok(s)).map(String::from).collect::<Vec<_>>());
        *mine = got.as_ref().ok().map(|repos| (now, repos.clone()));
        got
    }
    /// The repositories to pick from: those of the checkouts the office's agents work in (`cwds`, the latest first),
    /// read from git alone, then yours on GitHub. When gh can't answer, the office's still come, with the reason.
    fn repos(&self, cwds: &[String], gh: impl FnOnce() -> Option<PathBuf>, now: u64) -> Value {
        let mut unique: Vec<&String> = Vec::new();
        for cwd in cwds {
            if !unique.contains(&cwd) { unique.push(cwd); }
        }
        let (remotes, github) = std::thread::scope(|s| {
            let reads: Vec<_> = unique.iter().map(|cwd| s.spawn(move || crate::changes::origin_url(cwd))).collect();
            let github = self.github_repos(gh, now);
            (reads.into_iter().map(|r| r.join().unwrap_or_default()).collect::<Vec<_>>(), github)
        });
        let office: Vec<String> = remotes.iter().filter_map(|url| repo_of_remote(url)).collect();
        let (repos, reason) = match github { Ok(repos) => (repos, None), Err(why) => (Vec::new(), Some(why.as_str())) };
        json!({ "repos": merge_repos(&office, &repos), "reason": reason })
    }
    /// The authors to pick from on one repository, read again after a minute; None when `repo` isn't a name GitHub
    /// could have.
    fn authors(&self, repo: &str, gh: impl FnOnce() -> Option<PathBuf>, now: u64) -> Option<Value> {
        let repo = repo.trim();
        if !repo_ok(repo) { return None; }
        let mut last = self.authors.lock().unwrap();
        if let Some((_, _, answer)) = last.as_ref().filter(|(r, at, _)| r == repo && now.saturating_sub(*at) < CACHE_MS) {
            return Some(answer.clone());
        }
        let args = ["pr".into(), "list".into(), format!("--repo={repo}"), "--state=all".into(), format!("--limit={FETCH}"), "--json=author".into()];
        let got = gh().ok_or(Reason::NoGh).and_then(|gh| run(&gh, &args)).and_then(|out| parse_authors(&out).ok_or(Reason::Failed));
        let answer = match &got {
            Ok(authors) => json!({ "repo": repo, "authors": authors, "reason": null }),
            Err(why) => json!({ "repo": repo, "authors": [], "reason": why.as_str() }),
        };
        *last = got.is_ok().then(|| (repo.to_string(), now, answer.clone()));
        Some(answer)
    }
}

/// Blocking, like fixes(): the repositories for Customize, given the office's checkouts, the latest first.
pub fn repo_choices(cwds: &[String]) -> Value {
    LISTS.repos(cwds, find_gh, crate::store::now_ms())
}
/// Blocking, like fixes(): who opens pull requests on `repo`. None when it isn't a repository name.
pub fn author_choices(repo: &str) -> Option<Value> {
    LISTS.authors(repo, find_gh, crate::store::now_ms())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// tests/fixtures/gh-prs.json, the shape `gh pr list --json` gives, with made-up pull requests.
    const PRS: &str = include_str!("../../../tests/fixtures/gh-prs.json");
    const NOW: u64 = 1_796_904_000_000; // 2026-12-10T12:00:00Z

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("office-{name}-{}-{}", std::process::id(), auth::random_hex()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A stand-in for gh, as tests/fixtures/gh is for the bridge, in a folder of its own: tests run at once in one
    /// process, so none of them can share a fake through the environment. <dir>/mode picks how it answers (ok, empty,
    /// no-repo, signed-out, garbage, slow), and each call is added to <dir>/calls. The bench's file is in <dir> too.
    #[cfg(unix)]
    struct FakeGh { dir: PathBuf, gh: PathBuf }
    #[cfg(unix)]
    impl FakeGh {
        fn new() -> FakeGh {
            use std::os::unix::fs::PermissionsExt;
            let dir = temp("fixes");
            let prs: Value = serde_json::from_str(PRS).unwrap();
            for kind in ["open", "merged", "review", "authors"] {
                std::fs::write(dir.join(format!("{kind}.json")), prs[kind].to_string()).unwrap();
            }
            let repos: Vec<&str> = prs["repos"].as_array().unwrap().iter().filter_map(Value::as_str).collect();
            std::fs::write(dir.join("repos.txt"), repos.join("\n") + "\n").unwrap();
            let gh = dir.join("gh");
            std::fs::write(&gh, r#"#!/bin/sh
here=$(dirname "$0")
echo "$*" >> "$here/calls"
mode=$(cat "$here/mode")
case "$mode" in
  signed-out) printf 'To get started with GitHub CLI, please run:  gh auth login\n' >&2; exit 4 ;;
  garbage) echo 'not json'; exit 0 ;;
  slow) exec sleep 10 ;;
esac
case "$1 $2" in "api user/repos?"*)
  if [ "$mode" = ok ]; then cat "$here/repos.txt"; fi
  exit 0 ;;
esac
if [ "$1" = api ]; then
  if [ "$mode" = no-repo ]; then echo 'gh: Not Found (HTTP 404)' >&2; exit 1; fi
  echo acme/shop; exit 0
fi
case "$*" in
  *--json=author*) kind=authors
    if [ "$mode" = no-repo ]; then echo "GraphQL: Could not resolve to a Repository with the name 'acme/gone'. (repository)" >&2; exit 1; fi ;;
  *--search=review-requested:@me*) kind=review ;;
  *--state=merged*) kind=merged ;;
  *) kind=open ;;
esac
if [ "$mode" != ok ]; then echo '[]'; exit 0; fi
cat "$here/$kind.json"
"#).unwrap();
            std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();
            let fake = FakeGh { dir, gh };
            fake.mode("ok");
            fake
        }
        fn mode(&self, mode: &str) {
            std::fs::write(self.dir.join("mode"), mode).unwrap();
        }
        fn calls(&self) -> Vec<String> {
            std::fs::read_to_string(self.dir.join("calls")).unwrap_or_default().lines().map(String::from).collect()
        }
        /// As the page saves it: the shared bench forgets, and so does this test's own.
        fn save(&self, bench: &Bench, v: Value) -> Option<Value> {
            let saved = save_config(&self.dir, &v).unwrap();
            bench.forget();
            saved
        }
        fn read(&self, bench: &Bench, now: u64) -> Value {
            bench.read(config(None, &self.dir), || Some(self.gh.clone()), now)
        }
    }
    #[cfg(unix)]
    impl Drop for FakeGh {
        fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.dir); }
    }

    fn by(author: &str) -> Value {
        json!({ "kind": "author", "author": author })
    }

    #[test]
    fn a_repository_and_an_author_must_be_names_github_could_have_and_no_author_means_cursor() {
        let c = |repo: &str, author: &str| Some(Config { repo: repo.into(), filter: Filter::Author(author.into()), env: false });
        assert_eq!(parse_config(&json!({ "repo": " acme/shop " })), c("acme/shop", "app/cursor"));
        assert_eq!(parse_config(&json!({ "repo": "my-org/web.app_2", "filter": by(" octocat ") })), c("my-org/web.app_2", "octocat"));
        assert_eq!(parse_config(&json!({ "repo": "acme/shop", "filter": { "kind": "author" } })), c("acme/shop", "app/cursor"));
        assert_eq!(parse_config(&json!({ "repo": "acme/shop", "filter": { "kind": "review", "author": "octocat" } })),
            Some(Config { repo: "acme/shop".into(), filter: Filter::Review, env: false }));
        assert_eq!(parse_config(&json!({ "repo": "acme/shop", "author": "app/renovate" })), c("acme/shop", "app/renovate"), "a file saved before there were filters");
        let long = format!("a/{}", "x".repeat(101));
        for repo in [json!(""), json!("shop"), json!("acme/shop/pulls"), json!("https://github.com/acme/shop"), json!("acme/ shop"), json!("acme/shop;rm"),
            json!("ácme/shop"), json!("-x/shop"), json!("acme.co/shop"), json!(long), json!(format!("{}/shop", "a".repeat(40))), json!(null)] {
            assert_eq!(parse_config(&json!({ "repo": repo })), None, "{repo}");
        }
        for author in ["bot/cursor", "app/", "me me", "--help", "app/cursor;x"] {
            assert_eq!(parse_config(&json!({ "repo": "acme/shop", "author": author })), None, "{author}");
            assert_eq!(parse_config(&json!({ "repo": "acme/shop", "filter": by(author) })), None, "{author}");
        }
        for filter in [json!("review"), json!({ "kind": "mine" }), json!({}), json!([]), json!(1)] {
            assert_eq!(parse_config(&json!({ "repo": "acme/shop", "filter": filter })), None, "{filter}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_setting_lives_in_a_private_file_never_read_through_a_link_and_an_empty_repository_turns_the_bench_off() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp("fix-config");
        let file = dir.join("fix-bench.json");
        assert_eq!(config(None, &dir), None, "off until a repository is set");
        assert_eq!(save_config(&dir, &json!({ "repo": "acme/shop;rm -rf" })).unwrap(), None);
        assert!(!file.exists());
        assert_eq!(save_config(&dir, &json!({ "repo": "acme/shop", "filter": by("") })).unwrap(), Some(json!({ "repo": "acme/shop", "filter": by("app/cursor") })));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "{\"repo\":\"acme/shop\",\"filter\":{\"kind\":\"author\",\"author\":\"app/cursor\"}}\n", "the file bridge/fixes.js writes");
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(config(None, &dir), Some(Config { repo: "acme/shop".into(), filter: Filter::by_default(), env: false }));
        save_config(&dir, &json!({ "repo": "acme/shop", "filter": { "kind": "review" } })).unwrap();
        assert_eq!(config(None, &dir), Some(Config { repo: "acme/shop".into(), filter: Filter::Review, env: false }));
        std::fs::write(&file, "{\"repo\":\"acme/shop\",\"author\":\"octocat\"}\n").unwrap();
        assert_eq!(config(None, &dir), Some(Config { repo: "acme/shop".into(), filter: Filter::Author("octocat".into()), env: false }), "a file saved before there were filters");

        let elsewhere = dir.join("elsewhere.json");
        std::fs::write(&elsewhere, r#"{"repo":"planted/repo"}"#).unwrap();
        std::fs::remove_file(&file).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &file).unwrap();
        assert_eq!(config(None, &dir), None, "a link is not followed");
        save_config(&dir, &json!({ "repo": "acme/shop" })).unwrap();
        assert_eq!(std::fs::read_to_string(&elsewhere).unwrap(), r#"{"repo":"planted/repo"}"#, "the file the link named is untouched");
        assert!(std::fs::symlink_metadata(&file).unwrap().is_file(), "the link was replaced by a plain file");

        assert_eq!(save_config(&dir, &json!({ "repo": "" })).unwrap(), Some(json!({ "repo": null, "filter": by("app/cursor") })));
        assert!(!file.exists());
        assert_eq!(config(None, &dir), None);
        assert_eq!(save_config(&dir, &json!({ "repo": " " })).unwrap(), Some(json!({ "repo": null, "filter": by("app/cursor") })), "already off");
        // Not through the process environment: tests share it, and the bridge's test covers AGENT_OFFICE_FIX_REPO itself.
        assert_eq!(config(Some("acme/api".into()), &dir), Some(Config { repo: "acme/api".into(), filter: Filter::by_default(), env: true }));
        assert_eq!(config(Some("not a repo".into()), &dir), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn checks_sum_up_the_way_github_shows_them_and_long_titles_are_cut() {
        assert_eq!(checks_of(&json!([])), Checks::None);
        assert_eq!(checks_of(&Value::Null), Checks::None);
        let run = |conclusion: &str, status: &str| json!({ "__typename": "CheckRun", "status": status, "conclusion": conclusion });
        assert_eq!(checks_of(&json!([run("SUCCESS", "COMPLETED"), run("SKIPPED", "COMPLETED"), { "__typename": "StatusContext", "state": "SUCCESS" }])), Checks::Pass);
        assert_eq!(checks_of(&json!([run("SUCCESS", "COMPLETED"), run("", "QUEUED")])), Checks::Running);
        assert_eq!(checks_of(&json!([run("", "IN_PROGRESS"), run("TIMED_OUT", "COMPLETED")])), Checks::Fail, "a failure wins over a check still running");
        assert_eq!(checks_of(&json!([{ "__typename": "StatusContext", "state": "PENDING" }])), Checks::Running);
        assert_eq!(checks_of(&json!([{ "__typename": "StatusContext", "state": "ERROR" }, run("SUCCESS", "COMPLETED")])), Checks::Fail);
        assert_eq!(checks_of(&json!([run("SOMETHING_NEW", "COMPLETED")])), Checks::Pass, "a state GitHub adds later counts as passed");

        let prs: Value = serde_json::from_str(PRS).unwrap();
        let got = parse_open(&prs["open"].to_string()).unwrap();
        assert_eq!(got["openCount"], 5);
        let open = got["open"].as_array().unwrap();
        let summary: Vec<Value> = open.iter().map(|p| json!([p["number"], p["checks"], p["draft"]])).collect();
        assert_eq!(json!(summary), json!([[412, "pass", false], [411, "fail", false], [409, "running", false], [407, "none", true], [405, "running", false]]));
        assert_eq!(open[0], json!({ "number": 412, "title": "fix: keep the cart total when a coupon expires mid-checkout", "url": "https://github.com/acme/shop/pull/412",
            "branch": "cursor/cart-coupon-expiry-7f3a", "draft": false, "checks": "pass", "updatedAt": "2026-12-09T08:12:40Z" }));
        let title = open[4]["title"].as_str().unwrap();
        assert_eq!(title.chars().count(), 120);
        assert!(title.ends_with('…'));
        let many: Vec<Value> = (0..30).map(|i| { let mut p = prs["open"][0].clone(); p["number"] = i.into(); p }).collect();
        let many = parse_open(&json!(many).to_string()).unwrap();
        assert_eq!((many["open"].as_array().unwrap().len(), many["openCount"].clone()), (20, json!(30)));
        let merged = parse_merged(&prs["merged"].to_string()).unwrap();
        assert_eq!(merged["merged"].as_array().unwrap().iter().map(|p| p["number"].clone()).collect::<Vec<_>>(), [json!(404), json!(403)], "latest merge first");
        assert_eq!(parse_open(r#"{"message":"nope"}"#), None);
    }

    #[test]
    fn the_merged_list_asks_from_the_utc_date_a_week_ago_leap_days_included() {
        assert_eq!(since(NOW), "2026-12-03");
        assert_eq!(since(1_709_769_600_000), "2024-02-29"); // 2024-03-07T00:00:00Z
        assert_eq!(since(951_955_199_000), "2000-02-23"); // 2000-03-01T23:59:59Z
        assert_eq!(since(4_108_060_800_000), "2100-02-28"); // 2100-03-07T00:00:00Z: 2100 has no leap day
        assert_eq!(since(604_800_000), "1970-01-01");
    }

    #[cfg(unix)]
    #[test]
    fn gh_reads_both_lists_for_the_last_week_and_pages_share_one_reading_for_a_minute() {
        let (f, bench) = (FakeGh::new(), Bench::new());
        f.save(&bench, json!({ "repo": "acme/shop" }));
        let r = f.read(&bench, NOW);
        assert_eq!((r["ok"].clone(), r["stale"].clone(), r["env"].clone()), (json!(true), json!(false), json!(false)));
        assert_eq!(json!([r["repo"], r["filter"], r["openCount"], r["mergedCount"], r["open"].as_array().unwrap().len(), r["merged"][0]["number"]]),
            json!(["acme/shop", by("app/cursor"), 5, 2, 5, 404]));
        assert!(r["at"].is_u64());
        let calls = f.calls();
        assert_eq!(calls.len(), 2, "{calls:?}");
        assert!(calls.iter().all(|c| c.starts_with("pr list --repo=acme/shop --author=app/cursor --limit=100 ")), "{calls:?}");
        assert!(calls.iter().any(|c| c.contains("--state=merged --search=merged:>=2026-12-03 ")), "{calls:?}");
        assert_eq!(f.read(&bench, NOW + 59_000), r, "within a minute: the same reading");
        assert_eq!(f.calls().len(), 2);
        f.read(&bench, NOW + 61_000);
        assert_eq!(f.calls().len(), 4);

        bench.forget();
        std::thread::scope(|s| {
            let pages: Vec<_> = (0..3).map(|_| s.spawn(|| f.read(&bench, NOW))).collect();
            for p in pages { assert_eq!(p.join().unwrap()["ok"], true); }
        });
        assert_eq!(f.calls().len(), 6, "pages that ask at once share one run of gh");

        f.mode("empty");
        f.save(&bench, json!({ "repo": "acme/shop", "filter": by("app/renovate") }));
        let none = f.read(&bench, NOW);
        assert_eq!(json!([none["ok"], none["openCount"], none["mergedCount"], none["filter"]]), json!([true, 0, 0, by("app/renovate")]));
        assert!(f.calls().last().unwrap().starts_with("api repos/acme/shop "), "nothing found: the repository is checked");
    }

    #[cfg(unix)]
    #[test]
    fn the_review_view_reads_the_open_pull_requests_that_wait_for_ghs_account_and_no_merged_list() {
        let (f, bench) = (FakeGh::new(), Bench::new());
        f.save(&bench, json!({ "repo": "acme/shop", "filter": { "kind": "review" } }));
        let r = f.read(&bench, NOW);
        let open: Vec<Value> = r["open"].as_array().unwrap().iter().map(|p| json!([p["number"], p["checks"]])).collect();
        assert_eq!(json!([r["ok"], r["filter"], r["openCount"], open]), json!([true, { "kind": "review" }, 2, [[415, "pass"], [398, "running"]]]));
        assert!(r.get("mergedCount").is_none() && r.get("merged").is_none(), "a merged pull request waits for no one");
        assert_eq!(f.calls(), ["pr list --repo=acme/shop --search=review-requested:@me --limit=100 --state=open --json=number,title,url,headRefName,isDraft,updatedAt,statusCheckRollup"]);
        f.mode("empty");
        f.save(&bench, json!({ "repo": "acme/shop", "filter": { "kind": "review" } }));
        assert_eq!(f.read(&bench, NOW)["openCount"], 0);
        assert_eq!(f.calls().last().unwrap(), "api repos/acme/shop --jq=.full_name", "nothing found: the repository is checked");
    }

    #[cfg(unix)]
    #[test]
    fn each_way_gh_fails_has_its_reason_and_after_a_good_reading_the_list_stays_marked_stale() {
        let (f, bench) = (FakeGh::new(), Bench::new());
        for (mode, reason) in [("signed-out", "signed-out"), ("no-repo", "no-repo"), ("garbage", "failed")] {
            f.mode(mode);
            f.save(&bench, json!({ "repo": "acme/shop" }));
            let mut r = f.read(&bench, NOW);
            assert!(r.as_object_mut().unwrap().remove("at").is_some_and(|at| at.is_u64()), "{mode}");
            assert_eq!(r, json!({ "ok": false, "repo": "acme/shop", "filter": by("app/cursor"), "env": false, "reason": reason }), "{mode}");
        }
        f.save(&bench, json!({ "repo": "acme/shop" }));
        assert_eq!(bench.read(config(None, &f.dir), || Some(f.dir.join("no-such-gh")), NOW)["reason"], "no-gh");
        f.save(&bench, json!({ "repo": "acme/shop" }));
        assert_eq!(bench.read(config(None, &f.dir), || None, NOW)["reason"], "no-gh", "gh is in none of the usual places");
        assert_eq!(reason_of(Some(1), "HTTP 401: Bad credentials (https://api.github.com/graphql)"), Reason::SignedOut);
        assert_eq!(reason_of(Some(1), "GraphQL: Could not resolve to a Repository with the name 'a/b'. (repository)"), Reason::NoRepo);
        assert_eq!(reason_of(Some(4), ""), Reason::SignedOut);
        assert_eq!(reason_of(Some(1), "something else"), Reason::Failed);

        f.mode("ok");
        f.save(&bench, json!({ "repo": "acme/shop" }));
        let good = f.read(&bench, NOW);
        f.mode("signed-out");
        let stale = f.read(&bench, NOW + 61_000);
        assert_eq!((stale["stale"].clone(), stale["reason"].clone()), (json!(true), json!("signed-out")));
        let mut shown = stale.clone();
        shown["stale"] = false.into();
        shown.as_object_mut().unwrap().remove("reason");
        assert_eq!(shown, good, "the last good list, read at its own time");
        f.save(&bench, json!({ "repo": "" }));
        assert_eq!(f.read(&bench, NOW), json!({ "ok": false, "reason": "off", "repo": null, "filter": by("app/cursor") }));
    }

    #[cfg(unix)]
    #[test]
    fn gh_that_takes_too_long_is_stopped_and_the_page_is_told() {
        let (f, bench) = (FakeGh::new(), Bench::new());
        f.mode("slow");
        f.save(&bench, json!({ "repo": "acme/shop" }));
        let started = Instant::now();
        assert_eq!(f.read(&bench, NOW)["reason"], "timeout");
        assert!(started.elapsed() < GH_TIMEOUT + Duration::from_secs(2), "{:?}", started.elapsed());
    }

    #[test]
    fn a_github_remote_gives_its_owner_and_name_in_any_form_git_takes_and_other_hosts_give_none() {
        for url in ["https://github.com/acme/shop.git", "https://github.com/acme/shop", "https://github.com/acme/shop/", "http://www.github.com/acme/shop.git/",
            "https://x-access-token:s3cret@github.com/acme/shop.git", "git@github.com:acme/shop.git", "github.com:acme/shop", "ssh://git@github.com/acme/shop",
            "ssh://git@GitHub.com:22/acme/shop.git", "git://github.com/acme/shop.git", " git+ssh://git@github.com/acme/shop.git\n"] {
            assert_eq!(repo_of_remote(url).as_deref(), Some("acme/shop"), "{url}");
        }
        assert_eq!(repo_of_remote("git@github.com:My-Org/web.app.git").as_deref(), Some("My-Org/web.app"), "the case GitHub gave, and dots in the name");
        for url in ["git@gitlab.com:acme/shop.git", "https://github.example.com/acme/shop.git", "https://github.com.evil.test/acme/shop", "https://notgithub.com/acme/shop",
            "file:///srv/git/shop.git", "/srv/git/shop.git", "../shop", "https://github.com/acme", "https://github.com/acme/shop/pulls", "https://github.com/acme/shop;rm",
            "git@github.com:/acme/shop", ""] {
            assert_eq!(repo_of_remote(url), None, "{url}");
        }
    }

    #[test]
    fn the_offices_repositories_come_first_then_githubs_each_once_whatever_its_case_at_most_100() {
        let names = |l: &[&str]| l.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(json!(merge_repos(&names(&["acme/shop", "acme/api", "acme/shop"]), &names(&["acme/docs", "ACME/Shop", "acme/API", "octo-org/infra"]))),
            json!([{ "repo": "acme/shop", "from": "office" }, { "repo": "acme/api", "from": "office" }, { "repo": "acme/docs", "from": "github" }, { "repo": "octo-org/infra", "from": "github" }]));
        let many = merge_repos(&names(&["a/office"]), &(0..150).map(|i| format!("a/r{i}")).collect::<Vec<_>>());
        assert_eq!((many.len(), many[0].clone(), many[99].clone()), (100, json!({ "repo": "a/office", "from": "office" }), json!({ "repo": "a/r98", "from": "github" })));
    }

    #[cfg(unix)]
    #[test]
    fn the_repositories_to_pick_from_are_the_offices_checkouts_by_their_origin_then_ghs_read_again_after_five_minutes() {
        let (f, lists) = (FakeGh::new(), Lists::new());
        let checkout = |name: &str, remote: Option<&str>| {
            let d = f.dir.join(name);
            std::fs::create_dir_all(&d).unwrap();
            let git = |args: &[&str]| assert!(Command::new("git").args(args).current_dir(&d).stdout(Stdio::null()).status().unwrap().success());
            git(&["init", "-q"]);
            if let Some(r) = remote { git(&["remote", "add", "origin", r]); }
            d.to_string_lossy().into_owned()
        };
        let cwds = [checkout("api", Some("https://github.com/acme/api.git")), checkout("lab", Some("git@gitlab.com:acme/lab.git")), checkout("none", None),
            checkout("shop", Some("git@github.com:acme/shop.git")), f.dir.join("gone").to_string_lossy().into_owned(), f.dir.join("api").to_string_lossy().into_owned()];
        let gh = || Some(f.gh.clone());
        assert_eq!(lists.repos(&cwds, gh, NOW), json!({ "repos": [{ "repo": "acme/api", "from": "office" }, { "repo": "acme/shop", "from": "office" },
            { "repo": "octo-org/infra", "from": "github" }, { "repo": "acme/docs", "from": "github" }], "reason": null }), "ACME/Shop and acme/api are in the office already");
        assert_eq!(f.calls(), ["api user/repos?affiliation=owner,collaborator,organization_member&sort=pushed&per_page=100 --jq=.[].full_name"]);
        lists.repos(&cwds, gh, NOW + 4 * 60_000);
        assert_eq!(f.calls().len(), 1, "within five minutes: the same list from GitHub");
        lists.repos(&cwds, gh, NOW + 6 * 60_000);
        assert_eq!(f.calls().len(), 2);

        f.mode("signed-out");
        let later = NOW + DAY_MS;
        assert_eq!(lists.repos(&cwds, gh, later), json!({ "repos": [{ "repo": "acme/api", "from": "office" }, { "repo": "acme/shop", "from": "office" }], "reason": "signed-out" }));
        assert_eq!(lists.repos(&[], || None, later)["reason"], "no-gh");
        f.mode("ok");
        assert_eq!(lists.repos(&[], gh, later + 1000)["repos"].as_array().unwrap().len(), 4, "a failure is not kept: signed in, the list comes at once");
    }

    #[cfg(unix)]
    #[test]
    fn the_authors_to_pick_from_are_who_opens_pull_requests_on_the_repository_the_most_first_bots_marked() {
        let prs: Value = serde_json::from_str(PRS).unwrap();
        assert_eq!(json!(parse_authors(&prs["authors"].to_string()).unwrap()), json!([{ "author": "app/cursor", "bot": true, "count": 4 },
            { "author": "octocat", "bot": false, "count": 2 }, { "author": "app/dependabot", "bot": true, "count": 2 }, { "author": "hubot", "bot": false, "count": 1 }]),
            "octocat's newest is newer than dependabot's");
        assert_eq!(json!(parse_authors(r#"[{"author":null},{"author":{"login":"--help"}},{"author":{"login":"ok-name"}},7]"#).unwrap()),
            json!([{ "author": "ok-name", "bot": false, "count": 1 }]));
        assert_eq!(parse_authors("not json"), None);

        let (f, lists) = (FakeGh::new(), Lists::new());
        let gh = || Some(f.gh.clone());
        for bad in ["", "acme", "acme/shop;rm", "--repo=x/y"] {
            assert_eq!(lists.authors(bad, gh, NOW), None, "{bad}");
        }
        let r = lists.authors(" acme/shop ", gh, NOW).unwrap();
        let names: Vec<Value> = r["authors"].as_array().unwrap().iter().map(|a| a["author"].clone()).collect();
        assert_eq!(json!([r["repo"], r["reason"], names]), json!(["acme/shop", null, ["app/cursor", "octocat", "app/dependabot", "hubot"]]));
        assert_eq!(f.calls(), ["pr list --repo=acme/shop --state=all --limit=100 --json=author"]);
        lists.authors("acme/shop", gh, NOW + 59_000);
        assert_eq!(f.calls().len(), 1, "within a minute: the same list");
        lists.authors("acme/api", gh, NOW + 59_000);
        assert_eq!(f.calls().len(), 2, "another repository: its own list");
        f.mode("no-repo");
        assert_eq!(lists.authors("acme/gone", gh, NOW), Some(json!({ "repo": "acme/gone", "authors": [], "reason": "no-repo" })));
        f.mode("garbage");
        assert_eq!(lists.authors("acme/gone", gh, NOW).unwrap()["reason"], "failed", "a failure is not kept");
    }

    #[cfg(unix)]
    #[test]
    fn gh_is_found_on_the_path_first_then_where_it_is_usually_installed() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp("gh-path");
        let (plain, bin) = (dir.join("plain"), dir.join("bin"));
        std::fs::create_dir_all(&plain).unwrap();
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(plain.join("gh"), "not runnable").unwrap();
        std::fs::set_permissions(plain.join("gh"), std::fs::Permissions::from_mode(0o644)).unwrap();
        std::fs::write(bin.join("gh"), "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(bin.join("gh"), std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(gh_path(&[PathBuf::new(), plain.clone(), dir.join("none"), bin.clone()]), Some(bin.join("gh")));
        assert_eq!(gh_path(&[plain]), None);
        std::fs::remove_dir_all(&dir).unwrap();

        let path: Vec<PathBuf> = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect();
        let usual = usual_dirs();
        assert_eq!(usual[..path.len()], path[..], "PATH first");
        assert_eq!(usual[path.len()..path.len() + 3], GH_DIRS.map(PathBuf::from), "then where gh is usually installed");
    }
}
