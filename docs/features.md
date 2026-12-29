# Features

Everything the office does, in detail. For setup, see the [README](../README.md#quick-start) and [INSTALL.md](../INSTALL.md).

- [Agents and subagents](#agents-and-subagents)
- [Characters](#characters)
- [Everything that needs you](#everything-that-needs-you)
- [Approving from the office](#approving-from-the-office)
- [While you were away](#while-you-were-away)
- [Heads-ups](#heads-ups)
- [Reactions and desk memories](#reactions-and-desk-memories)
- [Reviewing what changed](#reviewing-what-changed)
- [Pull requests and checks](#pull-requests-and-checks)
- [Jumping to an agent's chat](#jumping-to-an-agents-chat)
- [Day, night and cities](#day-night-and-cities)
- [Rooftop DJ](#rooftop-dj)
- [App logos](#app-logos)
- [Model packs](#model-packs)
- [Other coding agents](#other-coding-agents)

## Agents and subagents

Every session you run becomes an agent with a desk on its project's floor.

- **Arriving:** it rides up in the lift and takes a desk. A session that ends and resumes keeps its desk.
- **Working:** it walks to the library after three or more file reads in a row, to the lounge for web research, and to the war room in plan mode.
- **Needing you:** it raises a hand and its floor pulses amber.
- **Done:** it takes a break after 45 seconds, then drifts between the lounge, the coffee bar, the basketball machines, the arcade and the rooftop.
- **Café chats:** agents on a break sometimes meet at the café counter and chat. The one talking moves its hands, and the others nod.
- **Called back:** send a prompt to an agent on a break and it sprints back to its desk in a cloud of dust and slides into its chair. From the rooftop it sprints to the lift first.
- **Subagents:** they show up as smaller teammates. When one finishes, it stays at its desk while its main agent walks over to review the work, then lets it go. Subagents already at work when you open the office come back with their main agent.
- **Teams across tools:** when an agent in T3 Code hands a task to another agent, in the same tool or another one, that agent sits with it as its subagent. It wears its own tool's badge and reports back when its task is done. If the agent that asked isn't in the office, it gets a desk of its own.
- **Sounds:** select an agent to hear it at work. You hear its keys when it types, its steps when it walks or sprints (softer on a rug), its pages in the library, and its coffee cup when it puts the cup down. In the game corner you hear each basketball shot go in or miss, and the arcade buttons over a quiet game tune. When you select a different agent or close the card, the last agent stays in the background: you still hear it, quiet and muffled. Only one agent stays in the background. Sounds are quieter when the camera is far away. To stop them, turn off **Customize → Hear the selected agent at work**.
- **Mute:** the speaker button at the top silences all sounds, the agents and the chimes. Click it again, or press M, to hear them again. The office remembers your choice. The button stays at the top in wall mode. It does not change your Spotify or Apple Music: the office shows the song name only and plays no music.
- **Try the sounds:** to hear each sound on its own, open **Customize → Try the sounds** and use the buttons. Each button plays a few seconds of one sound. When you push a different button, the last sound stops. When sounds are muted, you hear nothing.
- **Leaving:** an agent leaves when its session ends. When you settle, archive or delete a thread in T3 Code, the agent of that thread leaves too, in 10 seconds or less. If you unsettle the thread and the agent works again, the agent comes back.

The placement rules live in `web/js/live.js` (search for "Placement rules").

## Characters

Agents are small robots with a screen for a face. The face shows what the agent is doing:

| Face | Meaning |
|---|---|
| Eyes looking up, "…" | Thinking |
| Focused | Working |
| Big "!" | Needs you |
| Happy ^ ^ | Done |
| Sleepy zZ | Idle |
| Frown | Something failed |

A light on the chest shows the same status color.

- **Crews:** pick **Pets** or **Robots** on your first visit. Pets are a bear, cat, rabbit, Maltese, raccoon and duck. Change crews anytime in **Customize → Agents**.
- **Looks:** customize each agent's animal or face, body shape, colors and accessories (headphones, beanie, cap, glasses, antenna, scarf, backpack, mug). Looks are remembered per project.
- **Subagents:** subagents show up as little yellow workers, in each crew. A worker has a capsule body in a light shade of its agent's color, a yellow hard hat, khaki work trousers, boots and a tool belt. A round screen in the body shows the status. The buckle on the belt shows the status color. The badge on the front of the hard hat and the pocket have the color of the agent that the worker helps. Workers are smaller than agents, and they waddle when they walk.
- **Defaults:** agents from other tools get an accessory (Cursor wears headphones, Codex a cap, and so on).
- **Character Lab:** try looks side by side in `prototype/character-lab.html`.

The first-visit tour shows floors, agent activity, tool connections and permission requests. Skip it, or replay it from **Customize → More → Office tour**. With no agents running, **Try demo** opens a sample team.

## Everything that needs you

Agents from every tool show up together: the Claude app, the terminal, T3 Code, Codex, Cursor and the rest.

- **Needs you:** a strip at the top lists every agent waiting on you, oldest first, with its tool and project. Answer a held permission request with **Allow** or **Deny**, or jump to the agent's app with **Open**.
- **By tool:** group the agent list by project (one floor each) or by the tool each agent runs in.
- **Wall mode:** the **Wall** button goes full screen with only the building, the "needs you" strip and a big status light per agent. Use it on a spare monitor or a TV. Press Esc to leave.

## Approving from the office

When Claude Code or Codex needs permission and the office is open on your screen, answer right there: **Allow** or **Deny**. To answer in the agent's own app, click **Answer in Claude Code**, **Answer in Codex** or the name of the app that runs the agent. Use the agent's card, the "needs you" strip or the pop-up alert.

- **Timing:** Claude Code and Codex run their permission hook *before* they show their own dialog. So the office holds a request only while at least one office page is visible, and for at most 45 seconds. After that, or if nobody is watching, the agent asks you as usual, with no delay.
- **Denied:** the agent gets "Denied from Agent Office", so it can try another way.
- **Safety:** only pages served by the office itself can connect. A web page can't approve commands on your machine.
- **Codex:** Codex must send its permission requests to `adapters/permission.sh`. The desktop app does this when you connect Codex. If you connected Codex before, click **Reconnect Codex**. Then type `/hooks` in Codex and trust the changed hook. To set it up by hand, see [adapters.md](adapters.md#codex-cli-codexhooksjson).

Agents from other tools show that they need permission, but you answer them in their own app.

## The agent card

Click an agent to open its card. The card shows the state of the agent, its latest work, and what it needs from you.

Click **Chat**, **Activity** or **Memory** to open that part. Click it again to close it. Only one part is open at a time. All parts are closed when you load the page.

## While you were away

Open the office after a break, come back to its tab, or get your connection back after two minutes or more, and a card lists what happened meanwhile:

- who finished, merged work, had commands fail, or had subagents report back
- agents that went quiet and sent no news after that
- sessions that ended
- agents that started editing the same file

Click a line to go to that agent, or **Dismiss** the card. The recap reaches back as far as the office's last 200 events; the card says so when your break was longer than that. What you've seen is remembered in this browser only.

## Heads-ups

The office points out four things before they bite:

- **Same file:** two agents edited the same file within 5 minutes. A red bar joins them, and both cards say who else is editing it, since one may overwrite the other's work. The warning survives a reload until it is 5 minutes old.
- **Going in circles:** the same tool call (say, `npm test`) failed 3 times without once working. The agent raises its hand with a red marker and a "?" on its face. A new prompt, a passing run or finishing clears it. Reloading the page forgets it.
- **Gone quiet:** an agent shows as working, but sends no news for 5 minutes. For a command, the limit is 10 minutes, or the command's own time limit plus 1 minute. The command may wait for an answer in the agent's own window, or the agent stopped. The agent sits still with its hands over the keys. A small card shows **No activity**. Its card tells you to open it and check. Its next news clears the heads-up. A main agent that waits for its subagents doesn't go quiet, because each subagent has its own clock. Agents from tools that report only whole turns never go quiet. To stop the alert, turn off **Tell me when a working agent goes quiet** in **Customize**. The heads-up stays.
- **Memory:** a cup on each Claude Code agent's name tag drains as its chat fills the context window. **Memory** on the card shows the token count. At 80%, the card shows it without a click, and you get a heads-up that Claude Code will compact it soon. Transcripts don't say how big the window is, so the office assumes 200k until a chat holds more, then 1M.

The first three don't count toward the menu-bar badge.

## Reactions and desk memories

Agents react to how a command went, not to finishing a reply:

| Reaction | When |
|---|---|
| A gear turns | A command has run for more than 6 seconds |
| A parcel lands on the desk | A command that took 20 seconds or more passed |
| A puff of soot | A command failed |
| A cheer and confetti | A command that failed now passes. After 3 or more failures, the cheer is bigger and the desk remembers it. |

A small card near the agent shows **Passed**, **Failed** or **Resolved**. The second line shows the command, run time or number of failed attempts. A clock shows how long a command has been running. It turns amber after 30 seconds. Passes also get a line in the Activity feed.

Each project's desk keeps what happened there:

- **Plant:** grows after 1, 3, 7, 14 and 30 days of work.
- **Gold cups:** one per merge, up to four. From the fifth merge on, the first cup becomes a big one.
- **Steel knot:** marks the times an agent got itself unstuck.

To see the dated moments, click **Memory** on the agent's card. They hold counts and dates only, never prompts, commands or file names, and are saved in this browser.

## Reviewing what changed

An agent's card shows how many files the agent touched, and the last one:

- **See what it touched:** goes to the war room and shows the files of this agent on the large screen.
- **Review:** opens the list of all changed files in the agent's folder beside one file's diff. The number on the button shows how many files you have not reviewed. The list starts from the base branch of the checkout (`origin/HEAD`, else `main`, `master` or `develop`). It includes committed, uncommitted and untracked files. The diff stays still while you read. If the file changes meanwhile, the window says so and lets you load the new version. A name shows which agents reported an edit to a file.
- **Refresh:** reads the checkout again. The office also re-reads every checkout when you zoom onto a war room screen or come back to the window, so a commit or stash you made by hand shows up.
- **Mark reviewed:** remembers the versions you saw, in this browser. A file comes back when it changes again.

Good to know:

- Agents working in one folder share one **Review** list, and the window says so.
- Claude Code reports the changed lines; other tools show the file name only.
- To keep code out of the office, turn off **Customize → Show code in the war room and in reviews**. The office then keeps and shows file names only.

### The war room screens

The war room has two screens. They are in the 3D view only. Click a screen to zoom in. Press Esc to go back.

- **The large screen** lists the agents on the floor. Agents that need you come first, then agents at work, then the others. Each row shows the picture of the agent with the badge of its tool, what the agent does, and how many files it touched. Subagents are below their main agent.
- **Click an agent** to see the files that it touched, with the newest first. The list shows when the agent edited each file, and who else edited it. Click a file to see its changes.
- **All changes in this folder** opens the full review, with the files of all agents.
- **The small screen** shows the latest edit on the floor. When you click an agent, it shows the latest edit of that agent.
- **Long lists:** scroll, or drag with one finger.

Good to know:

- When two agents edit one file, the diff shows the changes of both. Git cannot tell them apart.
- Some files are below **Also changed in this folder, not sure by whom**. No agent reported an edit to them. A shell command or a person can change a file without a report.
- When a subagent leaves, its files move to the list of its main agent.
- The office keeps the list when you reload the page. It forgets the list when the agent's session ends or when the office server stops.

## Pull requests and checks

An agent's card can show the pull request of the branch that the agent pushed. You see when the checks on that branch fail, and you do not have to open GitHub.

This feature is off by default. To turn it on, use **Customize → Show each agent's pull request and checks**. You can also click **Turn on** in the card of an agent that pushed its branch.

The card shows:

- The number and the title of the pull request. Click the arrow to open the pull request on GitHub.
- The checks: **Checks passing**, **Checks failing**, **Checks running** or **No checks yet**.
- The review: **Approved**, **Changes requested** or **Waiting for review**.
- **Draft**, **Merged** or **Closed**, if that applies.

When the checks change to failing, a message tells you, and a red dot shows next to the agent's name in the list. Click **Find** in the message to go to the agent. When GitHub merges the pull request, the agent cheers and its desk remembers the merge.

Good to know:

- The office uses the GitHub CLI (`gh`) on your computer. Install it, then run `gh auth login` one time. If `gh` is missing or not signed in, **Customize** tells you what to do.
- The office finds the branch in the agent's git checkout. The branch must track a branch on `origin`, and `origin` must be on github.com. The office shows no pull request for `main`, `master`, `develop` or `trunk`, or for a fork.
- The office asks GitHub only about the branches of agents in the office, at most 12, and only while an office window is on your screen.
- It asks again each minute while the checks run, and for 10 minutes after a push. After that, it asks every 5 minutes. When the pull request is merged or closed, it stops.
- About 5 seconds after an agent runs `git push`, `gh pr create` or `gh pr merge`, the office asks again.
- If GitHub does not answer, the card shows the last reading and the time of that reading.
- Only the office on this computer can turn this feature on or off. A phone or tablet that you connect shows the pull requests, but not the switch.

## Jumping to an agent's chat

Every live agent has an **↗** button in the agent list and an **Open chat** / **Open in …** button on its card. When an agent finishes, a toast offers the same button.

| Where the agent runs | What the button does |
|---|---|
| Claude desktop app | Opens that exact chat (plugin 0.4.0 or later) |
| Codex app | Opens that exact thread |
| T3 Code | Opens that session's conversation (plugin 0.4.2 or later) |
| Terminal, iTerm | Selects the tab running that session |
| Cursor, VS Code, Windsurf, Zed | Opens that project's window |
| Anything else on the list | Brings the app forward |

The desktop app asks once for permission to control Terminal or iTerm. It only opens apps from a fixed list of coding tools, and builds chat links from validated ids only (see `desktop/src-tauri/src/focus.rs`).

**Open chat** relies on how the Claude and Codex apps open their chats today. Neither app documents this, so it could change; the button then still brings the app forward.

## Day, night and cities

The office follows your clock by default (**Customize → Office → Theme → Auto**):

| Time | Light |
|---|---|
| Until 5:00 | Night |
| 5:00 to 8:00 | Dawn into daylight |
| 8:00 to 17:00 | Daylight, the sun crossing the sky |
| 17:00 to 20:00 | Golden hour into night, city lights on at dusk |

Pick any other theme to keep it fixed. Your choice is remembered. Preview another hour with `?time=18:45`.

Choose **Seoul**, **San Francisco** or **Generic city** on your first visit, or later under **Customize → Office → City**. City views combine bundled OpenStreetMap footprints with stylized landmarks, with windows that light up at night. See [the city data notes](../web/cities/README.md) to change the office centers and rebake the snapshots.

![Agent Office demo: agents working on a sunlit office floor overlooking Seoul](images/office-seoul.png)

*The demo scene at 3000 × 1800, with fictional projects and the artistic Seoul skyline. City footprints © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).*

## Rooftop DJ

[![Rooftop party in demo mode with a robot DJ, illuminated dance floor, bar, and fire pit](images/rooftop-party.png)](images/rooftop-party.png)

*The demo's night scene. City footprints © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright).*

The rooftop DJ can play what you're listening to.

1. Go up to the rooftop and click **Play my music**.
2. macOS asks once whether Agent Office may see Spotify and Music.
3. The DJ booth shows your current Spotify song, else your Apple Music song.

- With your music on, the DJ plays by day too. The full party (lights, fire, bar) still waits for dark.
- With nothing playing, the DJ spins its own mix of made-up tracks.
- The office only checks while a page has it turned on, never opens Spotify or Music, and nothing leaves your machine. Click the button again to stop.
- The permission belongs to Agent Office (or your terminal, with `npm start`). Change it in **System Settings → Privacy & Security → Automation**.
- The dance floor keeps its own beat, because Spotify no longer shares a song's tempo.

## App logos

Floors and agents show the logo of the tool they come from (Claude, Codex, Cursor…) in the Floors list, the agent list and on the floor signs. The logos are the real icons of the apps installed on your Mac, read from macOS by the local office, so no artwork ships with this repo. Tools without an installed app, and the claude.ai preview, show a lettered badge.

## Model packs

Swap the built-in furniture, or the agents themselves, for your own glTF models.

1. Open **Customize → More** and click **Open packs folder** (or **Copy path**). The folder is `~/Library/Application Support/Agent Office/packs` unless you set `AGENT_OFFICE_PACKS`.
2. Add a folder with a `pack.json` and its `.glb`/`.gltf` files.
3. Click **Look again**, then pick the pack under **Model pack**.

Each model is fitted into the space of the piece it replaces, so seats, desks and walkways stay where agents expect them. The format, including rigged characters, is described at the top of `web/js/packs.js`.

## Other coding agents

Codex CLI, Cursor, Antigravity, Gemini CLI, GitHub Copilot CLI, Qwen Code, Factory Droid, Goose, Kiro, Windsurf, Cline, OpenCode and Amp report to the office through `adapters/hook.sh`.

- The desktop app connects Codex and Cursor in one click (**Connect agents** in the menu bar or in Customize).
- Setup for the others is in [adapters.md](adapters.md).
- **Multica** needs no setup. When Multica runs a task with Claude Code on your computer, the Claude Code plugin reports it. All tasks of one Multica workspace share one floor, with the name of the workspace. Each agent shows the Multica agent name and the issue, for example "Reviewer · CHE-200". Its label is "Multica". The agent name needs plugin 0.5.1 or later. The desktop app updates its plugin automatically. If you installed the plugin from this repo, run `claude plugin marketplace update agent-office && claude plugin update agent-office@agent-office`. Then start a new task.
- **Ollama** needs no setup. Each loaded model shows up on an Ollama floor: busy while it answers, idle while it waits, gone when Ollama unloads it. Ollama doesn't say which tool or project sent a prompt, so these agents can't ask for permission or show the chat.
