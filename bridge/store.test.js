import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store, summarizeTool, entrypointLabel, projectName, mainCheckout, multicaTask } from './store.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chatLink, t3Environment } from './focus.js';

const base = { session_id: 's1', cwd: '/Users/me/code/shop', permission_mode: 'default' };

test('a Codex thread replaces its imported Claude ghost in either arrival order', () => {
  for (const claudeFirst of [true, false]) {
    const st = new Store(), p = { ...base, hook_event_name: 'UserPromptSubmit', prompt: 'Fix the UI' };
    if (claudeFirst) st.ingest(p);
    const e = st.ingest({ ...p, session_id: 'codex:s1' }, 'codex-tui', null, 'codex');
    assert.equal(e.replacesSessionId, claudeFirst ? 's1' : undefined);
    assert.equal(st.ingest({ ...p, hook_event_name: 'Stop' }), null);
    assert.deepEqual(st.snapshot().sessions.map(s => [s.id, s.agent, s.status]), [['codex:s1', 'codex', 'thinking']]);
    assert.ok(st.snapshot().recent.every(e => e.sessionId !== 's1'));
    st.ingest({ ...p, session_id: 'codex:s1', hook_event_name: 'SessionEnd' }, null, null, 'codex');
    assert.equal(st.ingest(p), null);
    assert.equal(st.snapshot().sessions.length, 0);
  }
});

test('Codex discovery removes the imported ghost but keeps independent Claude sessions in the same project', () => {
  const st = new Store(), p = { ...base, hook_event_name: 'SessionStart' };
  st.ingest(p); st.ingest({ ...p, session_id: 'real-claude' }, 'cli');
  const f = { id: 'codex:s1', agent: 'codex', cwd: base.cwd, entrypoint: 'codex-tui', at: Date.now(), status: 'working', activity: 'Working', title: null, messages: [] };
  assert.equal(st.adopt(f).replacesSessionId, 's1');
  assert.equal(st.adopt({ ...f, id: 's1', agent: 'claude-code' }), null);
  assert.deepEqual(st.snapshot().sessions.map(s => s.id).sort(), ['codex:s1', 'real-claude']);
});

test('labels where the session runs', () => {
  assert.equal(entrypointLabel('claude-desktop'), 'desktop');
  assert.equal(entrypointLabel('cli'), 'terminal');
  assert.equal(entrypointLabel(undefined), 'unknown');
  assert.equal(entrypointLabel('t3-code'), 't3-code');   // Claude run by T3 Code
  assert.equal(entrypointLabel('T3 Code'), 't3-code');   // Codex's originator when T3 Code runs it
});

test('a log that ended the turn after the last hook finishes a stuck agent', () => {
  const st = new Store(() => null), id = 'codex:t1';
  st.ingest({ session_id: id, cwd: '/repo', hook_event_name: 'UserPromptSubmit', prompt: 'go' }, undefined, undefined, 'codex');
  const s = st.sessions.get(id), log = (at, ended = true) => ({ agent: 'codex', id, cwd: '/repo', entrypoint: 'T3 Code', at, status: 'done', activity: 'Finished', title: null, messages: [], ended });
  // An earlier turn's end, written before this prompt, mustn't cut it short; it only fills in where the session runs.
  const e = st.adopt(log(s.lastEventAt - 1000));
  assert.deepEqual([e.session.entrypoint, e.session.status], ['t3-code', 'thinking']);
  assert.equal(st.adopt(log(s.lastEventAt + 1000, false)), null);   // still mid-turn in the log
  // The run failed: no Stop hook, but the log says the turn is over.
  assert.deepEqual([st.adopt(log(s.lastEventAt + 1000)).session.status, s.fromLog], ['done', false]);
  assert.equal(st.adopt(log(s.lastEventAt + 2000)), null);          // already done
  assert.equal(st.ingest({ session_id: id, cwd: '/repo', hook_event_name: 'UserPromptSubmit', prompt: 'again' }, undefined, undefined, 'codex').session.status, 'thinking');
});

test('summarizes tool calls relative to the project', () => {
  assert.equal(summarizeTool('Read', { file_path: '/Users/me/code/shop/src/a.ts' }, '/Users/me/code/shop'), 'src/a.ts');
  assert.equal(summarizeTool('Bash', { command: 'npm   test' }), 'npm test');
  assert.equal(summarizeTool('mcp__github__create_issue', {}), 'github · create_issue');
});

test('tracks a session through a prompt, a tool call and a stop', () => {
  const st = new Store();
  st.ingest({ ...base, hook_event_name: 'SessionStart', source: 'startup' }, 'cli');
  st.ingest({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'fix the cart' });
  const pre = st.ingest({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: '/Users/me/code/shop/cart.ts' } });
  assert.equal(pre.summary, 'cart.ts');
  let s = st.snapshot().sessions[0];
  assert.equal(s.project, 'shop'); assert.equal(s.entrypoint, 'terminal'); assert.equal(s.status, 'working');
  st.ingest({ ...base, hook_event_name: 'Stop' });
  assert.equal(st.snapshot().sessions[0].status, 'done');
});

test('routes subagent tool calls to the subagent and removes it when it stops', () => {
  const st = new Store();
  st.ingest({ ...base, hook_event_name: 'SubagentStart', agent_id: 'x1', agent_type: 'Explore' });
  st.ingest({ ...base, hook_event_name: 'PreToolUse', agent_id: 'x1', agent_type: 'Explore', tool_name: 'Grep', tool_input: { pattern: 'cart' } });
  let s = st.snapshot().sessions[0];
  assert.equal(s.subagents[0].status, 'working'); assert.equal(s.status, 'idle');
  st.ingest({ ...base, hook_event_name: 'SubagentStop', agent_id: 'x1', agent_type: 'Explore' });
  assert.equal(st.snapshot().sessions[0].subagents.length, 0);
});

test('a tool event that lands after its SubagentStop does not bring the subagent back', () => {
  const st = new Store(), sub = { ...base, agent_id: 'x1', agent_type: 'default' };
  st.ingest({ ...sub, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } });
  st.ingest({ ...sub, hook_event_name: 'SubagentStop' });
  assert.equal(st.ingest({ ...sub, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } }), null);
  assert.equal(st.snapshot().sessions[0].subagents.length, 0);
  st.ingest({ ...sub, hook_event_name: 'SubagentStart' });                     // resumed for real
  assert.equal(st.snapshot().sessions[0].subagents.length, 1);
});

test('names subagents after the task they were given', () => {
  const st = new Store();
  const launch = (t, d) => st.ingest({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: t, description: d } });
  launch('Explore', 'Find cart code'); launch('Plan', 'Plan checkout');
  assert.equal(st.ingest({ ...base, hook_event_name: 'SubagentStart', agent_id: 'p1', agent_type: 'Plan' }).agentTask, 'Plan checkout');
  st.ingest({ ...base, hook_event_name: 'SubagentStart', agent_id: 'x1', agent_type: 'Explore' });
  st.ingest({ ...base, hook_event_name: 'SubagentStart', agent_id: 'x2', agent_type: 'Explore' });
  const subs = st.snapshot().sessions[0].subagents;
  assert.equal(subs[1].task, 'Find cart code'); assert.equal(subs[2].task, null);
});

test('permission prompts mark the session as waiting and SessionEnd forgets it', () => {
  const st = new Store();
  st.ingest({ ...base, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
  assert.equal(st.snapshot().sessions[0].status, 'waiting');
  st.ingest({ ...base, hook_event_name: 'SessionEnd', reason: 'exit' });
  assert.equal(st.snapshot().sessions.length, 0);
});

test("a subagent's permission prompt leaves the main session working", () => {
  const st = new Store();
  st.ingest({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: 'Explore', description: 'Look around' } });
  st.ingest({ ...base, hook_event_name: 'SubagentStart', agent_id: 'x1', agent_type: 'Explore' });
  st.ingest({ ...base, hook_event_name: 'PermissionRequest', agent_id: 'x1', tool_name: 'Bash', tool_input: { command: 'make test' } });
  st.ingest({ ...base, hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
  let s = st.snapshot().sessions[0];
  assert.equal(s.status, 'working'); assert.equal(s.subagents[0].status, 'waiting');
  st.ingest({ ...base, hook_event_name: 'PostToolUse', agent_id: 'x1', tool_name: 'Bash', tool_input: { command: 'make test' } });
  s = st.snapshot().sessions[0];
  assert.equal(s.subagents[0].status, 'thinking');
});

test('skips helper agents that only report SubagentStop', () => {
  const st = new Store();
  const e = st.ingest({ ...base, hook_event_name: 'SubagentStop', agent_id: 'helper', last_assistant_message: 'make it public' });
  assert.equal(e, null);
  assert.equal(st.snapshot().recent.length, 0);
});

test('skips background helpers that run in no project folder', () => {
  const st = new Store(() => null);
  assert.equal(st.ingest({ hook_event_name: 'SessionStart', session_id: 'codex:h1', cwd: '/' }, null, null, 'codex'), null);
  assert.equal(st.adopt({ agent: 'codex', id: 'codex:h2', cwd: '/', at: Date.now(), status: 'done', activity: 'Finished', title: null, messages: [] }), null);
  assert.equal(st.sessions.size, 0);
});

test('files the session under the project folder, not the current folder', () => {
  const st = new Store();
  st.ingest({ ...base, cwd: '/Users/me/code/shop/src/cart', hook_event_name: 'SessionStart' }, 'cli', '/Users/me/code/shop');
  assert.equal(st.snapshot().sessions[0].project, 'shop');
});

test('remembers where the session runs, ignoring bad tty values', () => {
  const st = new Store();
  st.ingest({ ...base, hook_event_name: 'SessionStart' }, 'cli', undefined, 'claude-code', { app: 'com.apple.Terminal', term: 'Apple_Terminal', tty: 'ttys004' });
  st.ingest({ ...base, hook_event_name: 'Stop' }, 'cli', undefined, 'claude-code', { tty: '"; rm -rf ~' });
  const s = st.snapshot().sessions[0];
  assert.deepEqual([s.app, s.term, s.tty], ['com.apple.Terminal', 'Apple_Terminal', 'ttys004']);
});

test('opens the exact chat in the Claude and Codex apps, and only there', () => {
  const st = new Store();
  st.ingest({ ...base, hook_event_name: 'SessionStart' }, 'claude-desktop', undefined, 'claude-code', { app: 'com.anthropic.claudefordesktop', chat: 'local_ab-12' });
  const s = st.snapshot().sessions[0];
  assert.equal(chatLink(s).url, 'claude://code/continue?session=local_ab-12&source=agent_office');
  st.ingest({ ...base, session_id: 's2', hook_event_name: 'Stop' }, 'cli', undefined, 'claude-code', { chat: 'local_x&open=evil' });
  assert.equal(st.sessions.get('s2').chat, undefined);
  const id = 'codex:01a0e0d8-2f30-7311-b7ee-864db5ef85bd';
  assert.equal(chatLink({ agent: 'codex', id }).url, 'codex://threads/01a0e0d8-2f30-7311-b7ee-864db5ef85bd');
  assert.equal(chatLink({ agent: 'codex', id, term: 'Apple_Terminal' }), null);   // Codex CLI in a terminal: open the tab instead
  assert.equal(chatLink({ agent: 'codex', id: 'codex:../../x' }), null);
  assert.equal(chatLink({ agent: 'codex', id, entrypoint: 't3-code' }), null);   // run by T3 Code: open T3 Code, not the Codex app
});

test('opens a T3 Code session at its own thread, and only with valid ids', () => {
  const st = new Store(), thread = 'fceae35e-a7d0-4d26-b667-aa2413567acf', env = '3232e3cc-4af0-4943-bba3-a85dcaf45bf7';
  st.ingest({ ...base, hook_event_name: 'SessionStart' }, 't3-code', undefined, 'claude-code', { app: 'com.t3tools.t3code', t3Thread: thread });
  st.ingest({ ...base, hook_event_name: 'Stop' }, 't3-code', undefined, 'claude-code', { t3Thread: '../x?y' });
  const s = st.snapshot().sessions[0];
  assert.equal(s.t3Thread, thread);
  assert.deepEqual(chatLink(s, env), { bundle: 'com.t3tools.t3code', url: `t3code://threads/${env}/${thread}` });
  assert.equal(chatLink(s, null), null);                                   // no environment id: just bring T3 Code forward
  assert.equal(chatLink(s, 'not-a-uuid/../x'), null);
  assert.equal(chatLink({ ...s, t3Thread: undefined }, env), null);
  assert.equal(chatLink({ ...s, t3Thread: 'abc' }, env), null);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'office-t3-'));
  assert.equal(t3Environment(home), null);
  fs.mkdirSync(path.join(home, '.t3/userdata'), { recursive: true }); fs.writeFileSync(path.join(home, '.t3/userdata/environment-id'), `${env}\n`);
  assert.equal(t3Environment(home), env);
  fs.rmSync(home, { recursive: true, force: true });
});

test('ignores payloads without a session or event name', () => {
  assert.equal(new Store().ingest({ hook_event_name: 'Stop' }), null);
});

test('names a session after its chat title, or its first prompt until there is one', () => {
  let title = null;
  const st = new Store(() => ({ title, messages: [] }));
  const t = { ...base, transcript_path: '/Users/me/.claude/projects/shop/s1.jsonl' };
  st.ingest({ ...t, hook_event_name: 'SessionStart' });
  assert.equal(st.snapshot().sessions[0].title, null);
  const e = st.ingest({ ...t, hook_event_name: 'UserPromptSubmit', prompt: 'fix the   cart total' });
  assert.equal(e.session.title, 'fix the cart total');
  title = 'Fix cart total rounding';
  assert.equal(st.ingest({ ...t, hook_event_name: 'Stop' }).session.title, 'Fix cart total rounding');
});

test('reads the latest custom title, falling back to the AI title', async () => {
  const { parseTranscript } = await import('./transcript.js');
  const titleFromText = text => parseTranscript(text).title;
  const ai = '{"type":"ai-title","aiTitle":"Locate storage"}', custom = n => `{"type":"custom-title","customTitle":"${n}"}`;
  assert.equal(titleFromText(`half a line"}\n${ai}\n`), 'Locate storage');
  assert.equal(titleFromText(`${custom('Old')}\n${ai}\n${custom('Checkout  bug')}\n`), 'Checkout bug');
  assert.equal(titleFromText('{"type":"user"}\n'), null);
});

test('spots merges, but not syncing with main or auto-merge', async () => {
  const { isMerge } = await import('./store.js');
  const bash = command => isMerge('Bash', { command });
  assert.ok(bash('gh pr merge 42 --squash --delete-branch'));
  assert.ok(bash('cd repo && GH_PROMPT_DISABLED=1 gh pr merge --merge'));
  assert.ok(bash('git merge --no-ff feature/cart'));
  assert.ok(bash('git -C ../shop merge --continue'));
  assert.ok(isMerge('mcp__github__merge_pull_request', {}));
  assert.ok(!bash('gh pr merge 42 --auto --squash'));
  assert.ok(!bash('git merge origin/main'));
  assert.ok(!bash('git merge main'));
  assert.ok(!bash('git merge --abort'));
  assert.ok(!bash('git merge-base HEAD main'));
  assert.ok(!bash('echo "gh pr merge"'));
  assert.ok(!isMerge('Read', { file_path: 'merge.ts' }));
});

test('marks the session merged until the next prompt', () => {
  const st = new Store(() => null);
  const e = st.ingest({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'gh pr merge 7 --squash' } });
  assert.equal(e.merged, true); assert.equal(e.session.merged, true);
  assert.equal(st.ingest({ ...base, hook_event_name: 'Stop' }).session.activity, 'Finished · merged');
  assert.equal(st.ingest({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'next' }).session.merged, false);
  assert.equal(st.ingest({ ...base, hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: 'gh pr merge 7' } }).merged, undefined);
});

test('keeps the chat: prompts and text replies, not tools, thinking, subagents or system notes', async () => {
  const { parseTranscript } = await import('./transcript.js');
  const L = o => JSON.stringify(o);
  const text = [
    'cut in half"}',
    L({ type: 'user', message: { content: 'fix the cart' } }),
    L({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'tool_use', name: 'Read' }] } }),
    L({ type: 'user', message: { content: [{ type: 'tool_result', content: 'file' }] } }),
    L({ type: 'user', isMeta: true, message: { content: 'meta' } }),
    L({ type: 'user', message: { content: '<command-name>/clear</command-name>' } }),
    L({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: 'subagent talk' }] } }),
    L({ type: 'assistant', message: { content: [{ type: 'text', text: 'Fixed it.\n\n\n\n- rounding' }] } }),
  ].join('\n');
  assert.deepEqual(parseTranscript(text).messages, [{ role: 'user', text: 'fix the cart' }, { role: 'assistant', text: 'Fixed it.\n\n- rounding' }]);
});

test('reads how full the context window is from the last main-chain reply', async () => {
  const { parseTranscript } = await import('./transcript.js');
  const L = o => JSON.stringify(o), usage = (n, extra = {}) => ({ type: 'assistant', ...extra, message: { content: [], usage: { input_tokens: 2, cache_read_input_tokens: n, output_tokens: 8 } } });
  assert.equal(parseTranscript(L({ type: 'user', message: { content: 'hi' } })).context, null);
  assert.deepEqual(parseTranscript([L(usage(40_000)), L(usage(90_000)), L(usage(5, { isSidechain: true }))].join('\n')).context, { used: 90_010, max: 200_000 });
  assert.deepEqual(parseTranscript(L(usage(300_000))).context, { used: 300_010, max: 1_000_000 });   // past 200k: the chat has the 1M window
  const st = new Store(() => ({ title: null, messages: [], context: { used: 50, max: 200_000 } }));
  const e = st.ingest({ ...base, transcript_path: '/Users/me/.claude/projects/shop/s1.jsonl', hook_event_name: 'Stop' });
  assert.deepEqual(e.session.context, { used: 50, max: 200_000 });
});

test('sends the chat only when it changes, and shows a new prompt right away', () => {
  let messages = [{ role: 'assistant', text: 'Hi' }];
  const st = new Store(() => ({ title: null, messages }));
  const t = { ...base, transcript_path: '/Users/me/.claude/projects/shop/s1.jsonl' };
  assert.deepEqual(st.ingest({ ...t, hook_event_name: 'SessionStart' }).session.messages, [{ role: 'assistant', text: 'Hi' }]);
  assert.equal(st.ingest({ ...t, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {} }).session.messages, undefined);
  assert.deepEqual(st.ingest({ ...t, hook_event_name: 'UserPromptSubmit', prompt: 'next' }).session.messages.at(-1), { role: 'user', text: 'next' });
  messages = [...messages, { role: 'user', text: 'next' }, { role: 'assistant', text: 'Done' }];
  assert.equal(st.ingest({ ...t, hook_event_name: 'Stop' }).session.messages.at(-1).text, 'Done');
});

const found = (id, status, at = Date.now()) => ({ agent: 'claude-code', id, cwd: '/Users/me/code/shop', entrypoint: 'claude-desktop', at, status, activity: 'Working', title: 'Fix cart', messages: [] });

test('adopts chats found in logs until a hook takes over', () => {
  const st = new Store(() => null);
  const e = st.adopt(found('s1', 'working'));
  assert.deepEqual([e.type, e.message, e.session.title, e.session.project, e.session.entrypoint], ['SessionFound', 'Already running', 'Fix cart', 'shop', 'desktop']);
  assert.equal(st.adopt(found('s1', 'working')), null);                   // nothing changed
  assert.equal(st.adopt(found('s1', 'done')).message, null);              // a refresh, not a new arrival
  st.ingest({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'next' });
  assert.equal(st.adopt(found('s1', 'done')), null);                      // hooks win from now on
  const s = st.sessions.get('s1');
  assert.deepEqual([st.sessions.size, s.status, s.title], [1, 'thinking', 'Fix cart']);
});

test('ended chats stay gone and unheard ones leave when their log goes quiet', () => {
  const st = new Store(() => null);
  st.adopt(found('s1', 'done'));
  st.ingest({ ...base, hook_event_name: 'SessionEnd' });
  assert.equal(st.adopt(found('s1', 'done')), null);
  st.adopt(found('s2', 'done', Date.now() - 31 * 60 * 1000));
  st.prune();
  assert.equal(st.sessions.size, 0);
});

test('a session gone quiet leaves only through prune, which names it, never quietly in a snapshot', () => {
  const st = new Store(() => null);
  st.ingest({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'Fix the queue' });
  st.ingest({ ...base, session_id: 's2', hook_event_name: 'UserPromptSubmit', prompt: 'Still going' });
  st.sessions.get('s1').lastEventAt = Date.now() - 7 * 60 * 60 * 1000;
  assert.deepEqual(st.snapshot().sessions.map(s => s.id), ['s1', 's2']);   // a page that connects now must not be the only one told
  assert.deepEqual(st.prune(), ['s1']);
  assert.deepEqual(st.snapshot().sessions.map(s => s.id), ['s2']);
});

test('chats archived in the desktop app leave, but come back with their next hook', () => {
  const st = new Store();
  st.ingest({ ...base, hook_event_name: 'SessionStart' }); st.ingest({ ...base, session_id: 's2', hook_event_name: 'SessionStart' });
  assert.deepEqual(st.dropArchived(new Set(['s1', 'nobody'])), ['s1']);
  assert.deepEqual(st.snapshot().sessions.map(s => s.id), ['s2']);
  st.ingest({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'back again' });
  assert.ok(st.snapshot().sessions.some(s => s.id === 's1'));
});

test('a subagent already at work when the office opens walks in, and leaves when its log or a hook says it finished', () => {
  const st = new Store(() => null), sub = { id: 'a1', type: 'general-purpose', task: 'Wire the frontend', at: 1 };
  st.adopt({ ...found('s1', 'working'), subs: [sub] });
  assert.deepEqual(st.adoptSubs({ id: 's1', subs: [sub] }).map(e => [e.type, e.agentId, e.agentTask]), [['SubagentStart', 'a1', 'Wire the frontend']]);
  assert.deepEqual(st.adoptSubs({ id: 's1', subs: [sub] }), []);         // already here
  assert.deepEqual(st.adoptSubs({ id: 's1', subs: [] }).map(e => e.type), ['SubagentStop']);
  st.adoptSubs({ id: 's1', subs: [sub] });
  st.ingest({ session_id: 's1', cwd: '/Users/me/code/shop', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, agent_id: 'a1', agent_type: 'general-purpose' });
  assert.deepEqual(st.adoptSubs({ id: 's1', subs: [] }), []);            // a hook reported on it, so only a hook ends it
  assert.equal(st.snapshot().sessions[0].subagents.length, 1);
  st.ingest({ session_id: 's1', cwd: '/Users/me/code/shop', hook_event_name: 'SubagentStop', agent_id: 'a1' });
  assert.deepEqual(st.adoptSubs({ id: 's1', subs: [sub] }), []);         // its log still reads mid-turn for a moment: it stays gone
});

test('a snapshot carries every event the store keeps, how many it keeps, and its clock', () => {
  const st = new Store();
  for (let i = 0; i < 250; i++) st.ingest({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: `/Users/me/code/shop/f${i}.js` } });
  const snap = st.snapshot();
  assert.equal(snap.recentMax, 200);
  assert.equal(snap.recent.length, 200);
  assert.ok(Math.abs(snap.now - Date.now()) < 1000);
});

test('names a T3 Code worktree session after its project, not the worktree id', () => {
  assert.equal(projectName('/Users/me/.t3/worktrees/shop/t3-18d88757-e3a86b90d2bbc862'), 'shop');
  assert.equal(projectName('/Users/me/Documents/shop'), 'shop');
  assert.equal(projectName(''), 'session');
  const st = new Store(() => null);
  st.ingest({ hook_event_name: 'SessionStart', session_id: 'w1', cwd: '/Users/me/.t3/worktrees/shop/t3-00954f20-4587100c12f4c13f' }, 't3-code');
  assert.equal(st.snapshot().sessions[0].project, 'shop');
});

test('agents in worktrees of one repo share its floor and name, and keep their own folder', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-'));
  const repo = path.join(tmp, 'shop'), wt = path.join(tmp, '.t3', 'worktrees', 'shop', 't3-abc');
  fs.mkdirSync(path.join(repo, '.git', 'worktrees', 't3-abc'), { recursive: true }); fs.mkdirSync(wt, { recursive: true });
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${repo}/.git/worktrees/t3-abc\n`);
  assert.equal(mainCheckout(wt), repo);
  assert.equal(mainCheckout(repo), repo);   // .git is a folder: already the main checkout
  assert.equal(mainCheckout(path.join(tmp, 'nowhere')), path.join(tmp, 'nowhere'));
  const around = `${tmp}/x/../.t3/worktrees/shop/t3-abc`;
  assert.equal(mainCheckout(around), around);   // a folder named with .. is not read
  const st = new Store(() => null);
  st.ingest({ hook_event_name: 'SessionStart', session_id: 'w2', cwd: wt }, 't3-code');
  const s = st.snapshot().sessions[0];
  assert.deepEqual([s.cwd, s.home, s.project], [wt, repo, 'shop']);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a worktree outside the home and temp folders is not read and keeps its own floor', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-'));
  const repo = path.join(tmp, 'elsewhere', 'shop'), wt = path.join(tmp, 'elsewhere', 'shop-wt');
  fs.mkdirSync(path.join(repo, '.git', 'worktrees', 'shop-wt'), { recursive: true }); fs.mkdirSync(wt, { recursive: true });
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${repo}/.git/worktrees/shop-wt\n`);
  const saved = { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR };
  Object.assign(process.env, { HOME: path.join(tmp, 'home'), TMPDIR: path.join(tmp, 'tmp') });
  try {
    assert.equal(mainCheckout(wt), wt);
    process.env.HOME = path.join(tmp, 'elsewhere');
    assert.equal(mainCheckout(`${wt}/`), repo);   // the same worktree, once it is inside the home folder
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a session T3 Code handed a task to names the thread that handed it over', () => {
  const st = new Store();
  st.ingest({ hook_event_name: 'SessionStart', session_id: 'd1', cwd: '/repo' }, 't3-code', null, 'codex', { t3Thread: 'thread:delegated-task:abc' });
  const e = st.ingest({ hook_event_name: 'UserPromptSubmit', session_id: 'd1', cwd: '/repo', prompt: '[T3 Code: the agent in T3 thread "18f504af-284e-4ee6-823f-f44f9cb7dd8c" sent this message, not the user.]\n\nCount the lines.' }, 't3-code', null, 'codex', {});
  assert.equal(e.session.delegatedBy, '18f504af-284e-4ee6-823f-f44f9cb7dd8c');
  assert.equal(e.session.t3Thread, 'thread:delegated-task:abc');   // its own thread, kept so the tasks it hands on find it
  assert.equal(e.session.title, 'Count the lines.');
});

test('reads the workspace and the issue from a Multica task folder, and nothing from other folders', () => {
  const ws = '/Users/me/multica_workspaces_desktop-api.multica.ai/cheiron-loc-f6128da23f02';
  assert.deepEqual(multicaTask(`${ws}/che-200-67e3209151d1/workdir`), { home: ws, workspace: 'cheiron-loc', issue: 'CHE-200' });
  assert.deepEqual(multicaTask(`${ws}/task-08bf8150ee8e/workdir/`), { home: ws, workspace: 'cheiron-loc', issue: null });
  assert.deepEqual(multicaTask('C:\\Users\\me\\multica_workspaces\\shop-0123456789ab\\web-7-aaaaaaaaaaaa\\workdir'),
    { home: 'C:\\Users\\me\\multica_workspaces\\shop-0123456789ab', workspace: 'shop', issue: 'WEB-7' });
  for (const cwd of [`${ws}/che-200-67e3209151d1`, `${ws}/che-200-67e3209151d1/workdir/src`, `${ws}/che-200-67E3209151D1/workdir`,
                     '/Users/me/code/shop-0123456789ab/che-1-0123456789ab/workdir', '', undefined]) assert.equal(multicaTask(cwd), null, cwd);
});

test('Multica tasks share their workspace floor and are named after the agent and the issue, never the system prompt', () => {
  const st = new Store(() => null), ws = '/Users/me/multica_workspaces_x/shop-0123456789ab';
  const prompt = 'You are running as a local coding agent for a Multica workspace.';
  const run = (sid, folder, agent) => {
    const dir = `${ws}/${folder}/workdir`;
    st.ingest({ hook_event_name: 'SessionStart', session_id: sid, cwd: dir }, 'sdk-cli', dir, 'claude-code', { multicaAgent: agent });
    return st.ingest({ hook_event_name: 'UserPromptSubmit', session_id: sid, cwd: dir, prompt }, 'sdk-cli', dir).session;
  };
  const a = run('m1', 'che-200-67e3209151d1', 'Reviewer'), b = run('m2', 'task-08bf8150ee8e', 'Builder'), c = run('m3', 'che-7-aaaaaaaaaaaa', ''), d = run('m4', 'task-bbbbbbbbbbbb', undefined);
  assert.deepEqual([a, b, c, d].map(s => [s.home, s.project, s.title, s.entrypoint]), [
    [ws, 'shop', 'Reviewer · CHE-200', 'multica'], [ws, 'shop', 'Builder', 'multica'], [ws, 'shop', 'CHE-7', 'multica'], [ws, 'shop', 'Multica task', 'multica']]);
  assert.equal(a.cwd, `${ws}/che-200-67e3209151d1/workdir`, 'keeps its own folder');
  // Its prompt is Multica's own: the robot only says a task began.
  const started = st.recent.filter(e => e.sessionId === 'm1' && e.type === 'UserPromptSubmit').at(-1);
  assert.deepEqual([started.prompt, started.message, a.activity], [undefined, 'New task', 'New task']);
  // A Multica agent somewhere else still gets its name and label; its folder stays its floor.
  const e = st.ingest({ ...base, session_id: 'm5', hook_event_name: 'SessionStart' }, 'sdk-cli', null, 'claude-code', { multicaAgent: '  Reviewer\t2 ' }).session;
  assert.deepEqual([e.project, e.title, e.entrypoint], ['shop', 'Reviewer 2', 'multica']);
  // Everyone else is unchanged.
  const f = st.ingest({ ...base, session_id: 'm6', hook_event_name: 'UserPromptSubmit', prompt: 'Fix the cart' }, 'sdk-cli').session;
  assert.deepEqual([f.project, f.title, f.entrypoint, f.activity], ['shop', 'Fix the cart', 'sdk', 'Fix the cart']);
});

const MIN = 60 * 1000;
// Backdates an agent's last news by `ms` and runs the rescan's check: what it reports as gone quiet.
const quietAfter = (st, ms, who = st.sessions.get('s1')) => { who.lastEventAt = Date.now() - ms; return st.quiet().map(e => [e.type, e.agentId, e.tool, e.summary]); };
const working = (st, call) => {
  st.ingest({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'Fix the cart' });
  st.ingest({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Grep', tool_input: { pattern: 'total' } });
  if (call) st.ingest({ ...base, hook_event_name: 'PreToolUse', ...call });
};

test('an agent at work with no news goes quiet: after 5 minutes thinking or on a tool, 10 on a command, or its timeout and a minute', () => {
  for (const [call, minutes, tool, summary] of [
    [null, 5, null, null],
    [{ tool_name: 'Read', tool_input: { file_path: '/Users/me/code/shop/cart.js' } }, 5, 'Read', 'cart.js'],
    [{ tool_name: 'Bash', tool_input: { command: 'npm run dev' } }, 10, 'Bash', 'npm run dev'],
    [{ tool_name: 'Bash', tool_input: { command: 'npm run e2e', timeout: 20 * MIN } }, 21, 'Bash', 'npm run e2e'],
    [{ tool_name: 'Bash', tool_input: { command: 'npm run dev', timeout: 60 * MIN, run_in_background: true } }, 10, 'Bash', 'npm run dev'],   // returns at once
  ]) {
    const st = new Store(() => null); working(st, call);
    assert.deepEqual(quietAfter(st, minutes * MIN - 1000), [], `not yet at ${minutes} min`);
    assert.deepEqual(quietAfter(st, minutes * MIN + 1000), [['Quiet', null, tool, summary]], `quiet after ${minutes} min`);
    assert.equal(st.snapshot().sessions[0].quiet.tool, tool);
  }
});

test('an agent goes quiet once a spell, its next hook ends the spell, and the event stays for pages that open later', () => {
  const st = new Store(() => null); working(st, { tool_name: 'Bash', tool_input: { command: 'npm test' } });
  assert.equal(quietAfter(st, 11 * MIN).length, 1);
  assert.deepEqual(st.quiet(), []);                                         // still quiet: no second alert
  assert.ok(st.snapshot().recent.some(e => e.type === 'Quiet' && e.summary === 'npm test'));
  st.ingest({ ...base, agent_id: 'x1', agent_type: 'Explore', hook_event_name: 'SubagentStart' });
  assert.equal(st.snapshot().sessions[0].quiet.tool, 'Bash');               // a subagent's news isn't its own
  st.ingest({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } });
  assert.equal(st.snapshot().sessions[0].quiet, null);
  assert.deepEqual(quietAfter(st, 6 * MIN), [['Quiet', null, null, null]]);   // silent again: a new spell
});

test('a main agent waiting on its subagent is never quiet, but the silent subagent is', () => {
  const st = new Store(() => null); working(st, { tool_name: 'Agent', tool_input: { subagent_type: 'general-purpose', description: 'Wire the frontend' } });
  const sub = { ...base, agent_id: 'a1', agent_type: 'general-purpose' };
  st.ingest({ ...sub, hook_event_name: 'SubagentStart' });
  st.ingest({ ...sub, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: '/Users/me/code/shop/app.js' } });
  const s = st.sessions.get('s1');
  s.lastEventAt = Date.now() - 30 * MIN;
  assert.deepEqual(quietAfter(st, 30 * MIN, s.subagents.a1), [['Quiet', 'a1', 'Read', 'app.js']]);
  assert.equal(s.quiet, null);
  assert.equal(st.snapshot().sessions[0].subagents[0].quiet.tool, 'Read');
});

test('an agent waiting on you, finished, known only from its log, or from a tool that reports only turns never goes quiet', () => {
  const asks = new Store(() => null); working(asks, null);
  asks.ingest({ ...base, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'rm -rf dist' } });
  assert.deepEqual(quietAfter(asks, 60 * MIN), []);
  asks.resolveWaiting('s1', null, 'Allowed from Agent Office');               // answered now: its silence starts now
  assert.deepEqual(asks.quiet(), []);

  const done = new Store(() => null); working(done, null); done.ingest({ ...base, hook_event_name: 'Stop' });
  assert.deepEqual(quietAfter(done, 60 * MIN), []);

  const turns = new Store(() => null);
  turns.ingest({ ...base, hook_event_name: 'UserPromptSubmit', prompt: 'Explain the cart' }, null, null, 'learnharness');
  assert.deepEqual(quietAfter(turns, 60 * MIN), []);

  const logged = new Store(() => null); working(logged, null);
  logged.adoptSubs({ id: 's1', subs: [{ id: 'x1', type: 'Explore', task: 'Look around', at: 1 }] });
  logged.sessions.get('s1').lastEventAt = Date.now();
  assert.deepEqual(logged.quiet(), []);
  logged.adopt(found('s9', 'working', Date.now() - 20 * MIN));
  assert.deepEqual(logged.quiet(), []);
});

test('a log that ends the turn ends a quiet spell', () => {
  const st = new Store(() => null); working(st, null);
  assert.equal(quietAfter(st, 6 * MIN).length, 1);
  st.adopt({ ...found('s1', 'done'), ended: true });
  assert.deepEqual([st.sessions.get('s1').status, st.sessions.get('s1').quiet], ['done', null]);
});

test('after the computer sleeps, silence counts from when it woke', () => {
  const st = new Store(() => null); working(st, null);
  const t0 = Date.now(); st.quiet(t0);
  st.sessions.get('s1').lastEventAt = t0 - 6 * MIN;
  const woke = t0 + 2 * MIN, events = [];
  for (let t = woke; t <= woke + 5 * MIN; t += 10_000) events.push(...st.quiet(t));
  assert.deepEqual(events, []);
  const [e] = st.quiet(woke + 5 * MIN + 10_000);
  assert.deepEqual([e.type, e.since], ['Quiet', woke]);
});
