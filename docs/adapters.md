# Other coding agents

Agent Office understands Claude Code's hook events. Other agents send their own hook payloads through one script, `adapters/hook.sh`, and the bridge translates them into the Claude shape (`bridge/adapters.js` (and its Rust twin `desktop/src-tauri/src/adapters.rs`)). Each session is tagged with the tool it came from, and the office labels it (Codex, Cursor, Gemini CLI, and so on).

```
agent's hook ──> adapters/hook.sh <agent> [event] ──> POST /hook (X-Agent-Office-Agent: <agent>)
                                                         └─> bridge/adapters.js normalize() ──> store ──> office
Codex's PermissionRequest ──> adapters/permission.sh codex ──> POST /permission ──> waits for Allow or Deny in the office
```

> **Codex and Cursor:** the desktop app sets these up for you. Click **Connect Codex** or **Connect Cursor** in the menu bar (**Connect agents**) or in the office's **Customize** tab. The snippets below are for the other tools, or for doing it by hand.

Research was checked against each vendor's docs on 2026-09-27. Fields the docs didn't show exactly are marked **unverified** in `bridge/adapters.js`. Test those against a real session before relying on them.

> Both servers support adapters: the Node bridge (`bridge/adapters.js`) and the desktop app (`desktop/src-tauri/src/adapters.rs`), with matching tests.

## How rich is each agent?

| Tier | Agents | What you get |
|---|---|---|
| **1: close to Claude Code** | Codex CLI, Copilot CLI, Qwen Code, Factory Droid, Gemini CLI, Cursor, OpenCode | Sessions, prompts, tool calls. Most also report permission prompts. Codex, Copilot, Qwen and Cursor report subagents. |
| **2: partial** | Goose, VS Code agent hooks (preview), Kiro, Windsurf, Cline, Auggie, Amp | Tool calls and turns. Some lack session start/end, permission prompts or subagents. |
| **3: needs a workaround** | Aider, Codex `notify` only, Cursor CLI, Copilot cloud agent | Only "turn finished", or the agent runs remotely and can't reach your machine. |

Roo Code shut down in May 2026 and isn't supported.

## Setup per agent

Replace `/path/to/agent-office` with where you cloned this repo. Every snippet only adds a hook that reports activity. None of them change what the agent does.

`hook.sh` sends the office's hook key with each event, reading it from `hook-token` in the data folder (`~/Library/Application Support/Agent Office`, or `~/.config/agent-office` on Linux, or `$AGENT_OFFICE_DATA`). The office creates that file the first time it runs, so start it once before connecting an agent. curl reads the key from the file, so it never appears in the process list. The OpenCode and Amp plugins read the same file.

### LearnHarness

The Agent Office plugin for LearnHarness 0.7.0 or later reports when a turn starts and finishes. It sends the session ID and activity state to your local office. It does not send prompts, replies or subscription credentials.

1. In LearnHarness, open **Settings → Community plugins** and copy the plugins directory path.
2. In that directory, create `agent-office/dist`. Copy `manifest.json` and `backend.cjs` from `adapters/learnharness/` into it.
3. In **Community plugins**, refresh the list and enable **Agent Office**. New turns appear in the office while it is running.

### Codex CLI: `~/.codex/hooks.json`
Same event names as Claude Code. `apply_patch` is shown as an Edit of the patched file, and `Interrupt` as Stop. Codex asks you to trust new hooks once. Type `/hooks` in Codex to trust them.

`PermissionRequest` runs `adapters/permission.sh`, not `hook.sh`. That script sends the request to the office and prints the answer, so you can allow or deny it in the office (see [Approving from the office](features.md#approving-from-the-office)). Give it a `timeout` of 70 seconds, because the office can hold a request for 45 seconds. When you change this hook, trust it again with `/hooks`.
```json
{ "hooks": {
  "SessionStart":      [{ "hooks": [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh codex" }] }],
  "UserPromptSubmit":  [{ "hooks": [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh codex" }] }],
  "PreToolUse":        [{ "matcher": "*", "hooks": [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh codex" }] }],
  "PostToolUse":       [{ "matcher": "*", "hooks": [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh codex" }] }],
  "PermissionRequest": [{ "hooks": [{ "type": "command", "command": "/path/to/agent-office/adapters/permission.sh codex", "timeout": 70 }] }],
  "SubagentStart":     [{ "hooks": [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh codex" }] }],
  "SubagentStop":      [{ "hooks": [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh codex" }] }],
  "Stop":              [{ "hooks": [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh codex" }] }],
  "SessionEnd":        [{ "hooks": [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh codex" }] }]
} }
```

### Gemini CLI: `~/.gemini/settings.json`
`BeforeAgent` becomes a prompt and `AfterAgent` becomes Stop. Tool-permission notifications show as "needs you". `BeforeModel`/`AfterModel` are ignored because they fire too often. Gemini has no subagent events.
```json
{ "hooks": {
  "SessionStart": [{ "hooks": [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh gemini" }] }],
  "BeforeAgent":  [{ "hooks": [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh gemini" }] }],
  "BeforeTool":   [{ "matcher": "*", "hooks": [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh gemini" }] }],
  "AfterTool":    [{ "matcher": "*", "hooks": [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh gemini" }] }],
  "Notification": [{ "hooks": [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh gemini" }] }],
  "AfterAgent":   [{ "hooks": [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh gemini" }] }],
  "SessionEnd":   [{ "hooks": [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh gemini" }] }]
} }
```

### Antigravity: `~/.gemini/config/hooks.json`
The desktop app connects Antigravity in one click (**Connect agents → Antigravity**). It adds the hooks to `~/.gemini/config/hooks.json`, and to the copy that T3 Code runs Antigravity with (`~/.t3/userdata/providers/antigravity/<id>/config/hooks.json`).

Antigravity names each hook at the top level. The office uses only events it can answer with "no opinion":
- A `PreToolUse` hook must decide to allow, deny or ask, and that would change what the agent does. So the office does not use `PreToolUse`, and a tool shows after it ran.
- `PreInvocation` with `invocationNum` 0 is a new prompt.
- A subagent is a conversation of its own that names no parent. The office pairs it with the `invoke_subagent` call made just before it, in the same folder.
- The event name after `antigravity` tells `hook.sh` what to reply. `Stop` needs `{"decision":""}`.
```json
{ "agent-office": {
  "SessionStart":  [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh antigravity SessionStart", "timeout": 3 }],
  "PreInvocation": [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh antigravity PreInvocation", "timeout": 3 }],
  "PostToolUse":   [{ "matcher": "*", "hooks": [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh antigravity PostToolUse", "timeout": 3 }] }],
  "Stop":          [{ "type": "command", "command": "/path/to/agent-office/adapters/hook.sh antigravity Stop", "timeout": 3 }]
} }
```

### Cursor: `~/.cursor/hooks.json`
The session is the `conversation_id`, and the project is the first workspace root. Subagents are supported. Cursor has no permission-prompt event, so Cursor agents never raise their hand. Cursor also runs Claude Code hooks from `.claude/settings.json` by default, so a project that already has the Claude plugin could double-report. In that case, turn that Cursor setting off.
```json
{ "version": 1, "hooks": {
  "sessionStart":       [{ "command": "/path/to/agent-office/adapters/hook.sh cursor" }],
  "beforeSubmitPrompt": [{ "command": "/path/to/agent-office/adapters/hook.sh cursor" }],
  "preToolUse":         [{ "command": "/path/to/agent-office/adapters/hook.sh cursor" }],
  "postToolUse":        [{ "command": "/path/to/agent-office/adapters/hook.sh cursor" }],
  "subagentStart":      [{ "command": "/path/to/agent-office/adapters/hook.sh cursor" }],
  "subagentStop":       [{ "command": "/path/to/agent-office/adapters/hook.sh cursor" }],
  "stop":               [{ "command": "/path/to/agent-office/adapters/hook.sh cursor" }],
  "sessionEnd":         [{ "command": "/path/to/agent-office/adapters/hook.sh cursor" }]
} }
```

### GitHub Copilot CLI: `~/.copilot/hooks/agent-office.json`
Copilot's payload doesn't name the event, so each hook passes it as the second argument.
```json
{ "version": 1, "hooks": {
  "sessionStart":        [{ "type": "command", "bash": "/path/to/agent-office/adapters/hook.sh copilot sessionStart" }],
  "userPromptSubmitted": [{ "type": "command", "bash": "/path/to/agent-office/adapters/hook.sh copilot userPromptSubmitted" }],
  "preToolUse":          [{ "type": "command", "bash": "/path/to/agent-office/adapters/hook.sh copilot preToolUse" }],
  "postToolUse":         [{ "type": "command", "bash": "/path/to/agent-office/adapters/hook.sh copilot postToolUse" }],
  "permissionRequest":   [{ "type": "command", "bash": "/path/to/agent-office/adapters/hook.sh copilot permissionRequest" }],
  "agentStop":           [{ "type": "command", "bash": "/path/to/agent-office/adapters/hook.sh copilot agentStop" }],
  "sessionEnd":          [{ "type": "command", "bash": "/path/to/agent-office/adapters/hook.sh copilot sessionEnd" }]
} }
```
VS Code agent mode can also read Claude-format hooks (`chat.useClaudeHooks`, preview). The Copilot cloud agent runs remotely and can't reach `127.0.0.1`.

### Qwen Code and Factory Droid
Both use Claude Code's format and event names. Use the Codex snippet with `hook.sh qwen` in `~/.qwen/settings.json`, or `hook.sh factory` in `~/.factory/hooks.json` (Droid puts event names at the top level of the file). Use `hook.sh` for each event, also for `PermissionRequest`. The office shows their permission requests, but you answer them in Qwen Code or Droid. Qwen can also POST directly with an `http` hook type, with no script. Point it at `http://127.0.0.1:4747/hook?agent=qwen` and send the header line stored in the office's `hook-token` file (`X-Agent-Office-Token: …`); without it the office answers 401.

### Goose: `~/.agents/plugins/agent-office/hooks/hooks.json`
Claude-style events. The project comes from `working_dir` and prompts from `message`. Goose has no subagent events yet. Use the Codex snippet with `hook.sh goose` for each event.

### Kiro: `.kiro/hooks/agent-office.json` (one file per trigger)
Use a command action that runs `hook.sh kiro` on Prompt Submit, Pre/Post Tool Use, Agent Stop and Session Start. The exact trigger strings are unverified.

### Windsurf / Devin Desktop: `~/.codeium/windsurf/hooks.json`
Runs, reads, writes, MCP calls and prompts are supported. Windsurf has no session start/end or permission events, and the `tool_info` fields are unverified.
```json
{ "hooks": {
  "pre_user_prompt":       [{ "command": "/path/to/agent-office/adapters/hook.sh windsurf" }],
  "pre_run_command":       [{ "command": "/path/to/agent-office/adapters/hook.sh windsurf" }],
  "post_run_command":      [{ "command": "/path/to/agent-office/adapters/hook.sh windsurf" }],
  "pre_read_code":         [{ "command": "/path/to/agent-office/adapters/hook.sh windsurf" }],
  "pre_write_code":        [{ "command": "/path/to/agent-office/adapters/hook.sh windsurf" }],
  "post_cascade_response": [{ "command": "/path/to/agent-office/adapters/hook.sh windsurf" }]
} }
```

### Cline
Cline runs executable scripts named after the event, in `~/Documents/Cline/Rules/Hooks/`. Create one per event (`TaskStart`, `TaskResume`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `TaskCancel`), each containing:
```sh
#!/bin/sh
exec /path/to/agent-office/adapters/hook.sh cline
```

### OpenCode and Amp
These use in-process plugins instead of shell hooks. Copy `adapters/opencode/agent-office.ts` to `~/.config/opencode/plugins/`, or `adapters/amp/agent-office.ts` to `~/.config/amp/plugins/`. Both are sketches, and some event property names are unverified.

### Aider
Aider has no hooks. The closest option is `--notifications-command` (fires when Aider waits for input) plus tailing `.aider.chat.history.md`. It needs a small wrapper that isn't written yet.

## Adding another agent

1. Add a translator to `ADAPTERS` in `bridge/adapters.js` that returns a Claude-shaped payload, or `null` to ignore an event.
2. Add a test with a sample payload in `bridge/adapters.test.js`.
3. Add its display name to `AGENT_NAMES` in `web/js/live.js`, and a setup snippet here.
4. To answer its permission requests from the office, add it to `APPROVALS` in `bridge/adapters.js` and to `answer_for()` in `desktop/src-tauri/src/adapters.rs`. Give the answer in the format that its hook reads. Do this only for a hook that runs just before the agent asks you. An empty answer must let the agent ask as usual.

## Next steps

- Test each Tier 1 adapter against a real session and remove the "unverified" notes.
- Answer the permission requests of more agents from the office. For each agent, first find out when its hook runs and which answer it reads.
