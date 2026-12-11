// "Connect agents" without cloning the repo: the app carries the Claude Code plugin and the adapter hook
// script. It installs the plugin with Claude Code's own CLI, and adds Agent Office hooks to Codex and Cursor
// configs (keeping a backup of the original file and every hook that was already there).
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};
use std::process::Command;

const MARKETPLACE_JSON: &str = include_str!("../../../.claude-plugin/marketplace.json");
const PLUGIN_JSON: &str = include_str!("../../../plugin/.claude-plugin/plugin.json");
const HOOKS_JSON: &str = include_str!("../../../plugin/hooks/hooks.json");
const SEND_SH: &str = include_str!("../../../plugin/hooks/send.sh");
const PERMISSION_SH: &str = include_str!("../../../plugin/hooks/permission.sh");
const HOOK_SH: &str = include_str!("../../../adapters/hook.sh");
const PERMISSION_ADAPTER_SH: &str = include_str!("../../../adapters/permission.sh");
/// The scripts the app installs for Codex, Cursor and Antigravity, side by side in its support folder.
const SCRIPTS: [(&str, &str); 2] = [("hook.sh", HOOK_SH), ("permission.sh", PERMISSION_ADAPTER_SH)];

const PLUGIN_ID: &str = "agent-office@agent-office";
const CODEX_EVENTS: &[&str] = &["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PermissionRequest", "SubagentStart", "SubagentStop", "Stop", "SessionEnd"];
const CURSOR_EVENTS: &[&str] = &["sessionStart", "beforeSubmitPrompt", "preToolUse", "postToolUse", "subagentStart", "subagentStop", "stop", "sessionEnd"];

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Tool { Claude, Codex, Cursor, Antigravity }

impl Tool {
    pub const ALL: [Tool; 4] = [Tool::Claude, Tool::Codex, Tool::Cursor, Tool::Antigravity];
    pub fn id(self) -> &'static str { match self { Tool::Claude => "claude-code", Tool::Codex => "codex", Tool::Cursor => "cursor", Tool::Antigravity => "antigravity" } }
    pub fn name(self) -> &'static str { match self { Tool::Claude => "Claude Code", Tool::Codex => "Codex", Tool::Cursor => "Cursor", Tool::Antigravity => "Antigravity" } }
    pub fn from_id(id: &str) -> Option<Tool> { Tool::ALL.into_iter().find(|t| t.id() == id) }
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Status { Connected, NeedsRepair, NotConnected, NotInstalled }

impl Status {
    pub fn id(self) -> &'static str { match self { Status::Connected => "connected", Status::NeedsRepair => "needs-repair", Status::NotConnected => "not-connected", Status::NotInstalled => "not-installed" } }
}

fn home() -> PathBuf { PathBuf::from(std::env::var_os("HOME").unwrap_or_default()) }
pub fn support_dir() -> PathBuf { crate::auth::data_dir() }
fn hook_script() -> PathBuf { support_dir().join("hook.sh") }
fn codex_hooks() -> PathBuf { home().join(".codex/hooks.json") }
fn cursor_hooks() -> PathBuf { home().join(".cursor/hooks.json") }
/// Antigravity reads hooks.json from its customization root: ~/.gemini/config, or the copy T3 Code runs it with
/// (--gemini-dir ~/.t3/userdata/providers/antigravity/<id>/). Every one that exists gets the office's hooks.
fn antigravity_hooks() -> Vec<PathBuf> {
    let mut out = vec![];
    if home().join(".gemini").is_dir() { out.push(home().join(".gemini/config/hooks.json")); }
    if let Ok(dirs) = std::fs::read_dir(home().join(".t3/userdata/providers/antigravity")) {
        let mut t3: Vec<PathBuf> = dirs.flatten().map(|d| d.path().join("config")).filter(|c| c.is_dir()).map(|c| c.join("hooks.json")).collect();
        t3.sort();
        out.extend(t3);
    }
    out
}

// "Connected" means events really reach the office. A hook that points at a script that's gone (the repo was moved
// or deleted) or a plugin from before the hook key fails silently, so those need repair, and Connect repairs them.
pub fn status(tool: Tool) -> Status {
    match tool {
        Tool::Claude => {
            let installed = std::fs::read_to_string(home().join(".claude/plugins/installed_plugins.json")).ok();
            match installed.as_deref().map(plugin_state) {
                Some(PluginState::Working) => Status::Connected,
                Some(PluginState::Broken) => Status::NeedsRepair,
                _ if find_claude().is_some() => Status::NotConnected,
                _ => Status::NotInstalled,
            }
        }
        Tool::Antigravity => {
            let files = antigravity_hooks();
            if files.is_empty() { return Status::NotInstalled; }
            let states: Vec<Status> = files.iter().map(|f| antigravity_state(&std::fs::read_to_string(f).unwrap_or_default(), |p| p.is_file())).collect();
            if states.contains(&Status::NeedsRepair) { Status::NeedsRepair }
            else if states.iter().all(|s| *s == Status::Connected) { Status::Connected }
            else { Status::NotConnected }
        }
        Tool::Codex | Tool::Cursor => {
            let file = if tool == Tool::Codex { codex_hooks() } else { cursor_hooks() };
            if !file.parent().is_some_and(Path::is_dir) { return Status::NotInstalled; }
            let text = std::fs::read_to_string(&file).unwrap_or_default();
            hooks_state(&text, tool.id(), |p| p.is_file())
        }
    }
}

#[derive(PartialEq, Debug)]
enum PluginState { Missing, Working, Broken }

/// The office plugin is installed, and recent enough (it sends the hook key) with its files still in place?
fn plugin_state(installed_plugins: &str) -> PluginState {
    let Ok(v) = serde_json::from_str::<Value>(installed_plugins) else { return PluginState::Missing };
    let Some(list) = v["plugins"][PLUGIN_ID].as_array().filter(|l| !l.is_empty()) else { return PluginState::Missing };
    let working = list.iter().any(|p| {
        p["version"].as_str().is_some_and(|ver| version(ver) >= version(FIRST_KEYED_PLUGIN))
            && p["installPath"].as_str().is_none_or(|dir| Path::new(dir).is_dir())
    });
    if working { PluginState::Working } else { PluginState::Broken }
}

/// Office hooks whose script exists: connected. Office hooks that all point at a missing script: needs repair. So does
/// a Codex connection from before the office could answer Codex: its permission requests only go to hook.sh.
fn hooks_state(text: &str, agent: &str, exists: impl Fn(&Path) -> bool) -> Status {
    let Ok(v) = serde_json::from_str::<Value>(text) else { return Status::NotConnected };
    let scripts: Vec<PathBuf> = commands(&v).iter().filter(|c| is_office_command(c, agent)).filter_map(|c| script_of(c)).collect();
    let reports_only = |c: &String| is_office_command(c, agent) && script_of(c).is_some_and(|p| p.ends_with("hook.sh"));
    if scripts.is_empty() { Status::NotConnected }
    else if !scripts.iter().any(|p| exists(p)) { Status::NeedsRepair }
    else if agent == "codex" && commands(&v["hooks"]["PermissionRequest"]).iter().any(reports_only) { Status::NeedsRepair }
    else { Status::Connected }
}

/// The script a hook command runs: `"/path with spaces/hook.sh" codex` or `/path/hook.sh codex`.
fn script_of(cmd: &str) -> Option<PathBuf> {
    let cmd = cmd.trim();
    let path = match cmd.strip_prefix('"') { Some(rest) => rest.split('"').next()?, None => cmd.split_whitespace().next()? };
    Some(PathBuf::from(path))
}

/// { "tools": [{ "id": "codex", "name": "Codex", "status": "connected" }, …] } for the office page.
pub fn status_json() -> Value {
    json!({ "tools": Tool::ALL.iter().map(|&t| json!({ "id": t.id(), "name": t.name(), "status": status(t).id() })).collect::<Vec<_>>() })
}

/// Returns a short message for the office or the menu bar, or why it couldn't connect.
pub fn connect(tool: Tool) -> Result<String, String> {
    if status(tool) == Status::Connected { return Ok(format!("{} is already connected", tool.name())); }
    match tool {
        Tool::Claude => connect_claude(),
        Tool::Codex => connect_hooks_file(&codex_hooks(), Tool::Codex),
        Tool::Cursor => connect_hooks_file(&cursor_hooks(), Tool::Cursor),
        Tool::Antigravity => connect_antigravity(),
    }
}

pub fn version(v: &str) -> (u32, u32, u32) {
    let mut n = v.trim().split('.').map(|p| p.parse().unwrap_or(0));
    (n.next().unwrap_or(0), n.next().unwrap_or(0), n.next().unwrap_or(0))
}

/// When this app carries a newer plugin than the one installed from it, update it, so app users never need the repo.
/// Leaves plugins installed from anywhere else (a clone of the repo, say) alone. Returns what it did, if anything.
pub fn update_plugin_if_newer() -> Option<String> {
    let bundled = serde_json::from_str::<Value>(PLUGIN_JSON).ok()?["version"].as_str()?.to_string();
    let read = |p: &str| std::fs::read_to_string(home().join(p)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
    let installed = read(".claude/plugins/installed_plugins.json")?["plugins"][PLUGIN_ID][0]["version"].as_str()?.to_string();
    let from_app = read(".claude/plugins/known_marketplaces.json")?["agent-office"]["source"]["path"].as_str()
        .is_some_and(|p| Path::new(p) == support_dir().join("claude-plugin"));
    if !from_app || version(&bundled) <= version(&installed) { return None; }
    let claude = find_claude()?;
    write_marketplace().ok()?;
    run_claude(&claude, &["plugin", "marketplace", "update", "agent-office"]).ok()?;
    run_claude(&claude, &["plugin", "update", PLUGIN_ID]).ok()?;
    Some(format!("Updated the Claude Code plugin from {installed} to {bundled}. New sessions use it."))
}

/// The first plugin that sends the office's hook key; older ones are refused (401) and their sessions can't appear.
const FIRST_KEYED_PLUGIN: &str = "0.5.0";

/// A plugin installed from elsewhere (a clone of the repo) that predates the hook key isn't updated by the app;
/// say how to update it instead of letting its sessions silently vanish.
pub fn outdated_plugin_notice() -> Option<String> {
    let text = std::fs::read_to_string(home().join(".claude/plugins/installed_plugins.json")).ok()?;
    outdated_plugin(&text).map(|v| format!("The Agent Office plugin for Claude Code is {v}, too old to report to this office. Update it: claude plugin marketplace update agent-office && claude plugin update {PLUGIN_ID}, then start new sessions."))
}

fn outdated_plugin(installed: &str) -> Option<String> {
    let v: Value = serde_json::from_str(installed).ok()?;
    v["plugins"][PLUGIN_ID].as_array()?.iter().filter_map(|p| p["version"].as_str())
        .find(|ver| version(ver) < version(FIRST_KEYED_PLUGIN)).map(String::from)
}

/// Codex, Cursor and Antigravity run the app's copies of hook.sh and permission.sh; keep them the ones this app
/// carries, but only where the app installed hook.sh already. Returns what it did, if anything.
pub fn refresh_hook_script() -> Option<String> {
    std::fs::metadata(hook_script()).ok()?;
    if SCRIPTS.iter().all(|(name, text)| std::fs::read_to_string(support_dir().join(name)).ok().as_deref() == Some(*text)) { return None; }
    install_scripts().ok()?;
    Some("Updated the hook scripts for Codex, Cursor and Antigravity.".into())
}

fn install_scripts() -> Result<(), String> {
    SCRIPTS.iter().try_for_each(|(name, text)| write_file(&support_dir().join(name), text, true))
}

fn write_file(path: &Path, text: &str, executable: bool) -> Result<(), String> {
    if let Some(dir) = path.parent() { std::fs::create_dir_all(dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?; }
    std::fs::write(path, text).map_err(|e| format!("Couldn't write {}: {e}", path.display()))?;
    #[cfg(unix)]
    if executable {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// A local copy of the plugin marketplace, the same files as the repo's, for `claude plugin marketplace add`.
fn write_marketplace() -> Result<PathBuf, String> {
    let root = support_dir().join("claude-plugin");
    write_file(&root.join(".claude-plugin/marketplace.json"), MARKETPLACE_JSON, false)?;
    write_file(&root.join("plugin/.claude-plugin/plugin.json"), PLUGIN_JSON, false)?;
    write_file(&root.join("plugin/hooks/hooks.json"), HOOKS_JSON, false)?;
    write_file(&root.join("plugin/hooks/send.sh"), SEND_SH, true)?;
    write_file(&root.join("plugin/hooks/permission.sh"), PERMISSION_SH, true)?;
    Ok(root)
}

/// Apps opened from Finder don't get the shell's PATH, so look where Claude Code installs itself,
/// then ask the login shell, then fall back to the copy inside the Claude desktop app.
fn find_claude() -> Option<PathBuf> {
    let h = home();
    let usual = [h.join(".local/bin/claude"), h.join(".claude/local/claude"), PathBuf::from("/opt/homebrew/bin/claude"), PathBuf::from("/usr/local/bin/claude"), h.join(".npm-global/bin/claude")];
    if let Some(p) = usual.into_iter().find(|p| p.is_file()) { return Some(p); }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    if let Ok(out) = Command::new(shell).args(["-lc", "command -v claude"]).output() {
        let p = PathBuf::from(String::from_utf8_lossy(&out.stdout).trim());
        if p.is_absolute() && p.is_file() { return Some(p); }
    }
    let bundled = h.join("Library/Application Support/Claude/claude-code");
    let newest = std::fs::read_dir(bundled).ok()?.flatten()
        .map(|d| d.path().join("claude.app/Contents/MacOS/claude"))
        .filter(|p| p.is_file())
        .max_by_key(|p| p.metadata().and_then(|m| m.modified()).ok())?;
    Some(newest)
}

fn run_claude(claude: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new(claude).args(args).env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin")
        .output().map_err(|e| format!("Couldn't run Claude Code: {e}"))?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    if out.status.success() { Ok(text) } else { Err(text.trim().to_string()) }
}

fn connect_claude() -> Result<String, String> {
    let claude = find_claude().ok_or("Claude Code wasn't found on this Mac. Install Claude Code (or open the Claude app once), then try again.")?;
    let marketplace = write_marketplace()?;
    let dir = marketplace.to_string_lossy();
    // A marketplace with this name may already exist, from a clone of the repo that has since moved, say. This only
    // runs when the plugin isn't working, so point the name at the app's copy instead.
    if let Err(err) = run_claude(&claude, &["plugin", "marketplace", "add", &dir]) {
        if !err.to_lowercase().contains("already") { return Err(format!("Couldn't add the Agent Office plugin: {err}")); }
        let _ = run_claude(&claude, &["plugin", "marketplace", "remove", "agent-office"]);
        run_claude(&claude, &["plugin", "marketplace", "add", &dir]).map_err(|e| format!("Couldn't add the Agent Office plugin: {e}"))?;
    }
    if let Err(err) = run_claude(&claude, &["plugin", "install", PLUGIN_ID]) {
        if !err.to_lowercase().contains("already") { return Err(format!("Couldn't install the Agent Office plugin: {err}")); }
    }
    // "install" leaves an older copy that's already installed as it is, so update it too.
    let state = || std::fs::read_to_string(home().join(".claude/plugins/installed_plugins.json")).map(|t| plugin_state(&t)).unwrap_or(PluginState::Missing);
    if state() != PluginState::Working {
        run_claude(&claude, &["plugin", "update", PLUGIN_ID]).map_err(|e| format!("Couldn't update the Agent Office plugin: {e}"))?;
    }
    if state() != PluginState::Working {
        return Err("The Agent Office plugin is still out of date. Run: claude plugin update agent-office@agent-office, then start a new session.".into());
    }
    Ok("Claude Code is connected. Start a new session and it walks into the office.".into())
}

fn connect_hooks_file(file: &Path, tool: Tool) -> Result<String, String> {
    install_scripts()?;
    let existing = std::fs::read_to_string(file).ok();
    let merged = merge_hooks(existing.as_deref(), tool, &hook_script())?;
    if let Some(original) = &existing {
        write_file(&file.with_extension("json.agent-office-backup"), original, false)?;
    }
    write_file(file, &merged, false)?;
    Ok(match tool {
        Tool::Codex => "Codex is connected. In Codex, type /hooks and trust the Agent Office hooks. Then new sessions show up in the office, and you can answer Codex's permission requests there.".into(),
        _ => format!("{} is connected. New sessions show up in the office.", tool.name()),
    })
}

/// Is this an Agent Office hook command for `agent`? Matches the app's own scripts and a clone of the repo's, with the
/// agent as the script's first argument (Antigravity's hooks add the event after it).
fn is_office_command(cmd: &str, agent: &str) -> bool {
    let after = match cmd.trim().strip_prefix('"') { Some(rest) => rest.split_once('"').map(|(_, a)| a), None => cmd.trim().split_once(' ').map(|(_, a)| a) };
    let ours = SCRIPTS.iter().any(|(name, _)| cmd.contains(&format!("adapters/{name}")) || (cmd.contains("Agent Office") && cmd.contains(name)));
    ours && after.is_some_and(|a| a.split_whitespace().next() == Some(agent))
}

/// Antigravity's hooks, under the name "agent-office". Only events the office can answer with "no opinion": a
/// PreToolUse hook must decide allow/deny/ask, which would change what the agent does, so tools are reported after.
fn antigravity_hooks_json(script: &Path) -> Value {
    let cmd = |event: &str| json!({ "type": "command", "command": format!("\"{}\" antigravity {event}", script.display()), "timeout": 3 });
    json!({
        "SessionStart": [cmd("SessionStart")],
        "PreInvocation": [cmd("PreInvocation")],
        "PostToolUse": [{ "matcher": "*", "hooks": [cmd("PostToolUse")] }],
        "Stop": [cmd("Stop")],
    })
}

fn antigravity_state(text: &str, exists: impl Fn(&Path) -> bool) -> Status {
    let office = serde_json::from_str::<Value>(text).ok().and_then(|v| v.get("agent-office").cloned()).unwrap_or(Value::Null);
    hooks_state(&office.to_string(), "antigravity", exists)
}

/// Adds the office's named hook to an Antigravity hooks.json, keeping every other named hook as it was.
pub fn merge_antigravity(existing: Option<&str>, script: &Path) -> Result<String, String> {
    let mut root: Value = match existing.map(str::trim).filter(|t| !t.is_empty()) {
        Some(t) => serde_json::from_str(t).map_err(|_| "Your Antigravity hooks.json isn't valid JSON, so it was left alone. Fix it or add the hooks by hand (see docs/adapters.md).".to_string())?,
        None => json!({}),
    };
    let obj = root.as_object_mut().ok_or("Antigravity's hooks.json doesn't hold a JSON object, so it was left alone.")?;
    obj.insert("agent-office".into(), antigravity_hooks_json(script));
    serde_json::to_string_pretty(&root).map(|s| s + "\n").map_err(|e| e.to_string())
}

fn connect_antigravity() -> Result<String, String> {
    install_scripts()?;
    for file in antigravity_hooks() {
        let existing = std::fs::read_to_string(&file).ok();
        let merged = merge_antigravity(existing.as_deref(), &hook_script())?;
        if let Some(original) = &existing { write_file(&file.with_extension("json.agent-office-backup"), original, false)?; }
        write_file(&file, &merged, false)?;
    }
    Ok("Antigravity is connected. New conversations show up in the office.".into())
}

fn commands(v: &Value) -> Vec<String> {
    let mut out = Vec::new();
    match v {
        Value::Object(m) => {
            if let Some(Value::String(c)) = m.get("command") { out.push(c.clone()); }
            for x in m.values() { out.extend(commands(x)); }
        }
        Value::Array(a) => for x in a { out.extend(commands(x)); },
        _ => {}
    }
    out
}

pub fn has_office_hooks(text: &str, agent: &str) -> bool {
    serde_json::from_str::<Value>(text).is_ok_and(|v| commands(&v).iter().any(|c| is_office_command(c, agent)))
}

/// Adds an Agent Office hook for every event the office understands, replacing older Agent Office hooks for
/// this tool and keeping everything else in the file as it was. Codex's permission requests go to permission.sh, beside
/// `script`, so the office can answer them: it may hold one for 45 seconds, longer than the other hooks may take.
pub fn merge_hooks(existing: Option<&str>, tool: Tool, script: &Path) -> Result<String, String> {
    let mut root: Value = match existing.map(str::trim).filter(|t| !t.is_empty()) {
        Some(t) => serde_json::from_str(t).map_err(|_| format!("Your {} hooks file isn't valid JSON, so it was left alone. Fix it or add the hooks by hand (see docs/adapters.md).", tool.name()))?,
        None => json!({}),
    };
    let obj = root.as_object_mut().ok_or("The hooks file doesn't hold a JSON object, so it was left alone.")?;
    if tool == Tool::Cursor { obj.entry("version").or_insert(json!(1)); }
    let hooks = obj.entry("hooks").or_insert_with(|| Value::Object(Map::new())).as_object_mut().ok_or("\"hooks\" isn't an object, so the file was left alone.")?;
    let cmd = format!("\"{}\" {}", script.display(), tool.id());
    let ask = format!("\"{}\" {}", script.with_file_name("permission.sh").display(), tool.id());
    let events = if tool == Tool::Codex { CODEX_EVENTS } else { CURSOR_EVENTS };
    for &event in events {
        let list = hooks.entry(event).or_insert_with(|| json!([]));
        let Some(arr) = list.as_array_mut() else { continue };
        arr.retain(|entry| !commands(entry).iter().any(|c| is_office_command(c, tool.id())));
        arr.push(match tool {
            Tool::Codex if event == "PermissionRequest" => json!({ "hooks": [{ "type": "command", "command": ask, "timeout": 70 }] }),
            Tool::Codex if event.ends_with("ToolUse") => json!({ "matcher": "*", "hooks": [{ "type": "command", "command": cmd }] }),
            Tool::Codex => json!({ "hooks": [{ "type": "command", "command": cmd }] }),
            _ => json!({ "command": cmd }),
        });
    }
    serde_json::to_string_pretty(&root).map(|s| s + "\n").map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCRIPT: &str = "/Users/me/Library/Application Support/Agent Office/hook.sh";

    #[test]
    fn adds_hooks_to_an_empty_codex_config() {
        let out = merge_hooks(None, Tool::Codex, Path::new(SCRIPT)).unwrap();
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["hooks"]["PreToolUse"][0]["matcher"], "*");
        assert_eq!(v["hooks"]["Stop"][0]["hooks"][0]["command"], format!("\"{SCRIPT}\" codex"));
        assert!(has_office_hooks(&out, "codex"));
        assert!(!has_office_hooks(&out, "cursor"));
    }

    #[test]
    fn codex_permission_requests_go_to_the_permission_script_which_replaces_the_reporting_one() {
        let before = format!(r#"{{ "hooks": {{
            "PermissionRequest": [{{ "hooks": [{{ "type": "command", "command": "./audit.sh" }}] }}, {{ "hooks": [{{ "type": "command", "command": "\"{SCRIPT}\" codex" }}] }}],
            "Stop": [{{ "hooks": [{{ "type": "command", "command": "\"{SCRIPT}\" codex" }}] }}] }} }}"#);
        // Events still arrive, but the office can't answer Codex's requests until Connect runs again.
        assert_eq!(hooks_state(&before, "codex", |_| true), Status::NeedsRepair);
        let after = merge_hooks(Some(&before), Tool::Codex, Path::new(SCRIPT)).unwrap();
        let v: Value = serde_json::from_str(&after).unwrap();
        let ask = v["hooks"]["PermissionRequest"].as_array().unwrap();
        assert_eq!(ask.len(), 2, "{after}");
        assert_eq!(ask[0]["hooks"][0]["command"], "./audit.sh");
        assert_eq!(ask[1]["hooks"][0]["command"], "\"/Users/me/Library/Application Support/Agent Office/permission.sh\" codex");
        assert_eq!(ask[1]["hooks"][0]["timeout"], 70);   // over the office's 45 s hold and the script's 65 s limit
        assert_eq!(v["hooks"]["Stop"].as_array().unwrap().len(), 1);
        assert_eq!(hooks_state(&after, "codex", |_| true), Status::Connected);
        // Connecting again finds its own permission hook and doesn't add a second one.
        let again: Value = serde_json::from_str(&merge_hooks(Some(&after), Tool::Codex, Path::new(SCRIPT)).unwrap()).unwrap();
        assert_eq!(again["hooks"]["PermissionRequest"], v["hooks"]["PermissionRequest"]);
        // Cursor has no permission event the office can answer, so it keeps reporting through hook.sh only.
        assert!(!merge_hooks(None, Tool::Cursor, Path::new(SCRIPT)).unwrap().contains("permission.sh"));
    }

    #[test]
    fn keeps_other_hooks_and_replaces_old_office_ones() {
        let before = r#"{ "version": 1, "hooks": {
            "stop": [{ "command": "say done" }, { "command": "\"/code/agent-office/adapters/hook.sh\" cursor" }],
            "afterFileEdit": [{ "command": "prettier" }] } }"#;
        assert!(has_office_hooks(before, "cursor"));
        let v: Value = serde_json::from_str(&merge_hooks(Some(before), Tool::Cursor, Path::new(SCRIPT)).unwrap()).unwrap();
        let stop = v["hooks"]["stop"].as_array().unwrap();
        assert_eq!(stop.len(), 2);
        assert_eq!(stop[0]["command"], "say done");
        assert_eq!(stop[1]["command"], format!("\"{SCRIPT}\" cursor"));
        assert_eq!(v["hooks"]["afterFileEdit"][0]["command"], "prettier");
        assert_eq!(v["version"], 1);
    }

    #[test]
    fn hooks_pointing_at_a_missing_script_need_repair() {
        let old = r#"{ "hooks": { "Stop": [{ "hooks": [{ "type": "command", "command": "\"/Users/me/Documents/virtual office/adapters/hook.sh\" codex" }] }] } }"#;
        assert_eq!(hooks_state(old, "codex", |_| false), Status::NeedsRepair);
        assert_eq!(hooks_state(old, "codex", |p| p == Path::new("/Users/me/Documents/virtual office/adapters/hook.sh")), Status::Connected);
        assert_eq!(hooks_state(old, "cursor", |_| true), Status::NotConnected);   // another tool's hooks
        assert_eq!(hooks_state(r#"{ "hooks": {} }"#, "codex", |_| true), Status::NotConnected);
        assert_eq!(script_of("/opt/hook.sh cursor"), Some(PathBuf::from("/opt/hook.sh")));
        // Connect replaces the dead hook with the app's own script, so the repair sticks.
        let fixed = merge_hooks(Some(old), Tool::Codex, Path::new(SCRIPT)).unwrap();
        assert_eq!(hooks_state(&fixed, "codex", |p| p == Path::new(SCRIPT)), Status::Connected);
    }

    #[test]
    fn antigravity_gets_a_named_hook_and_keeps_the_others() {
        let before = r#"{ "lint-checker": { "PostToolUse": [{ "matcher": "run_command", "hooks": [{ "command": "./lint.sh" }] }] } }"#;
        assert_eq!(antigravity_state(before, |_| true), Status::NotConnected);
        let after = merge_antigravity(Some(before), Path::new(SCRIPT)).unwrap();
        let v: Value = serde_json::from_str(&after).unwrap();
        assert_eq!(v["lint-checker"]["PostToolUse"][0]["hooks"][0]["command"], "./lint.sh");
        assert_eq!(v["agent-office"]["Stop"][0]["command"], format!("\"{SCRIPT}\" antigravity Stop"));
        assert_eq!(v["agent-office"]["PostToolUse"][0]["matcher"], "*");
        assert!(v["agent-office"].get("PreToolUse").is_none());   // it would have to decide allow/deny/ask
        assert_eq!(antigravity_state(&after, |p| p == Path::new(SCRIPT)), Status::Connected);
        assert_eq!(antigravity_state(&after, |_| false), Status::NeedsRepair);
        assert!(merge_antigravity(Some("{ nope"), Path::new(SCRIPT)).is_err());
    }

    #[test]
    fn an_old_or_missing_plugin_needs_repair() {
        let dir = std::env::temp_dir();
        let plugin = |version: &str, path: &str| format!(r#"{{ "plugins": {{ "{PLUGIN_ID}": [{{ "version": "{version}", "installPath": "{path}" }}] }} }}"#);
        assert_eq!(plugin_state(&plugin("0.5.0", &dir.to_string_lossy())), PluginState::Working);
        assert_eq!(plugin_state(&plugin("0.4.0", &dir.to_string_lossy())), PluginState::Broken);   // sends no hook key
        assert_eq!(plugin_state(&plugin("0.5.0", "/no/such/plugin/dir")), PluginState::Broken);
        assert_eq!(plugin_state(r#"{ "plugins": {} }"#), PluginState::Missing);
        assert_eq!(plugin_state("not json"), PluginState::Missing);
    }

    #[test]
    fn leaves_a_broken_file_alone() {
        assert!(merge_hooks(Some("{ not json"), Tool::Codex, Path::new(SCRIPT)).is_err());
        assert!(merge_hooks(Some("[]"), Tool::Codex, Path::new(SCRIPT)).is_err());
    }

    #[test]
    fn a_plugin_from_before_the_hook_key_is_reported() {
        let installed = |v: &str| format!(r#"{{"plugins":{{"agent-office@agent-office":[{{"version":"{v}"}}]}}}}"#);
        assert_eq!(outdated_plugin(&installed("0.4.2")).as_deref(), Some("0.4.2"));
        assert_eq!(outdated_plugin(&installed("0.5.0")), None);
        assert_eq!(outdated_plugin(&installed("0.10.0")), None);
        assert_eq!(outdated_plugin("{}"), None);
        assert!(version(FIRST_KEYED_PLUGIN) <= version(serde_json::from_str::<Value>(PLUGIN_JSON).unwrap()["version"].as_str().unwrap()), "the bundled plugin sends the key");
        assert!(SEND_SH.contains("hook-token") && PERMISSION_SH.contains("hook-token") && HOOK_SH.contains("hook-token") && PERMISSION_ADAPTER_SH.contains("hook-token"));
    }

    #[test]
    fn the_embedded_plugin_is_the_repo_plugin() {
        let v: Value = serde_json::from_str(PLUGIN_JSON).unwrap();
        assert_eq!(v["name"], "agent-office");
        assert!(HOOKS_JSON.contains("send.sh") && HOOKS_JSON.contains("permission.sh"));
        // The Codex permission script names its agent and has no Codex guard, unlike the plugin's copy.
        assert!(PERMISSION_ADAPTER_SH.contains("X-Agent-Office-Agent: $AGENT") && !PERMISSION_ADAPTER_SH.contains("CODEX_THREAD_ID"));
        assert!(PERMISSION_SH.contains("CODEX_THREAD_ID"));
        assert_eq!(Tool::from_id("codex"), Some(Tool::Codex));
        assert!(version("0.10.0") > version("0.4.0"));
    }
}
