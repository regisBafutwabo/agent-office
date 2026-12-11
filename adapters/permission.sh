#!/bin/sh
# Ask Agent Office whether to allow a tool call, for an agent other than Claude Code (whose plugin has its own copy).
#
#   In the agent's PermissionRequest hook:  /path/to/agent-office/adapters/permission.sh <agent>
#     <agent>  codex. The office answers only agents it knows the reply format of; any other agent is
#              only reported, and asks you as usual.
#
# The office only holds the request while someone is looking at it; otherwise (or if the office isn't running) this
# prints nothing and the agent shows its normal approval prompt. Always exits 0: only the printed JSON can allow or deny.
AGENT="${1:-unknown}"
# The office only takes events carrying its hook key: a curl header line in a file only you can read (see
# bridge/auth.js). curl reads it from the file, so the key never shows up in the process list.
case "$(uname -s 2>/dev/null)" in
  Darwin) OFFICE_DATA="$HOME/Library/Application Support/Agent Office" ;;
  MINGW*|MSYS*|CYGWIN*) OFFICE_DATA="${APPDATA:-$HOME/AppData/Roaming}/Agent Office" ;;
  *) OFFICE_DATA="$HOME/.config/agent-office" ;;
esac
OFFICE_KEY="${AGENT_OFFICE_DATA:-$OFFICE_DATA}/hook-token"
[ -r "$OFFICE_KEY" ] || exit 0   # the office has never run here

# App, terminal, tty and T3 Code thread let the office bring this agent's window or terminal tab to the front.
RESPONSE=$(curl -sf -m 65 -X POST \
  -H 'Content-Type: application/json' \
  -H @"$OFFICE_KEY" \
  -H "X-Agent-Office-Agent: $AGENT" \
  -H "X-Agent-Office-App: ${__CFBundleIdentifier:-}" \
  -H "X-Agent-Office-Term: ${TERM_PROGRAM:-}" \
  -H "X-Agent-Office-Tty: $(ps -o tty= -p $$ 2>/dev/null | tr -d ' ')" \
  -H "X-Agent-Office-T3-Thread: ${T3CODE_THREAD_ID:-}" \
  --data-binary @- \
  "http://127.0.0.1:${AGENT_OFFICE_PORT:-4747}/permission" 2>/dev/null)
[ -n "$RESPONSE" ] && printf '%s' "$RESPONSE"
exit 0
