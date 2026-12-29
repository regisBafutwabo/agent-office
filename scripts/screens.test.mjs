import assert from 'node:assert/strict';
import { between } from './office-source.mjs';
import vm from 'node:vm';
import test from 'node:test';

// The war room's lists: who touched which file, worked out from what each session reported and what git says has changed.
const context = vm.createContext({ localStorage: { getItem: () => null }, mix: () => '#ccc', EDIT_TOOLS: new Set(['Edit', 'Write', 'NotebookEdit']),
  selected: null, activityText: a => a.activity || '' });
vm.runInContext(between('const CHG_POLL_MS', 'const DEMO_EDITS'), context);
vm.runInContext(`const readings = new Map(), changesOf = h => readings.get(h) || null, changesSoon = () => {};`, context);
vm.runInContext(between('const boardRank', 'const teamRowH'), context);
const get = name => vm.runInContext(name, context), plain = v => JSON.parse(JSON.stringify(v));

const file = (path, sig = 'v1', add = 2, del = 1) => ({ path, sig, add, del, status: 'modified' });
const checkout = (files, root = '/repo', prefix = 'web/') => ({ ok: true, root, prefix, files });
const main = (name, extra) => ({ name, kind: 'main', color: '#fff', state: 'working', sessionId: name, subs: new Map(), ...extra });
const sub = (parent, agentId, extra) => { const a = { name: agentId, kind: 'sub', agentId, parent, color: '#abc', state: 'working', ...extra }; parent.subs.set(agentId, a); return a; };
const edit = (who, path, at) => get('noteWork')(who, { tool: 'Edit', summary: path, files: [path], at });
const reads = (h, c) => { get('readings').set(h, c); return c; };
const files = (h, id, c, hs) => plain(get('agentFiles')(h, id, c, get('creditsIn')(c, hs)).map(f => [f.path, f.others.map(o => o.name)]));

test('an agent lists only the files it touched, newest first, and says who else edited them', () => {
  const ada = main('Ada'), kai = main('Kai'), c = checkout([file('web/a.js'), file('web/b.js'), file('web/c.js')]);
  reads(ada, c); reads(kai, c);
  edit(ada, 'a.js', 1000); edit(ada, '/repo/web/b.js', 2000); edit(kai, 'b.js', 3000);
  assert.deepEqual(files(ada, '', c, [ada, kai]), [['web/b.js', ['Kai']], ['web/a.js', []]]);
  assert.deepEqual(files(kai, '', c, [ada, kai]), [['web/b.js', ['Ada']]]);
  assert.deepEqual(plain(get('uncredited')(c, get('creditsIn')(c, [ada, kai])).map(f => f.path)), ['web/c.js']);
});

test('the same path in another checkout is another file', () => {
  const ada = main('Ada'), kai = main('Kai'), c = reads(ada, checkout([file('web/a.js')])); reads(kai, checkout([file('web/a.js')], '/other'));
  edit(ada, 'a.js', 1000); edit(kai, 'a.js', 2000);
  assert.deepEqual(files(ada, '', c, [ada, kai]), [['web/a.js', []]]);
});

test('a subagent has its own files, and once it has left they show under its main agent', () => {
  const ada = main('Ada'), scout = sub(ada, 's1'), c = reads(ada, checkout([file('web/a.js'), file('web/b.js')]));
  edit(ada, 'a.js', 1000); edit(scout, 'a.js', 2000); edit(scout, 'b.js', 3000);
  assert.deepEqual(files(ada, 's1', c, [ada]), [['web/b.js', []], ['web/a.js', ['Ada']]]);
  assert.deepEqual(files(ada, '', c, [ada]), [['web/a.js', ['s1']]]);
  ada.subs.delete('s1');
  assert.deepEqual(files(ada, '', c, [ada]), [['web/b.js', []], ['web/a.js', []]]);
  sub(ada, 's1');                                              // called back: its files are its own again
  assert.deepEqual(files(ada, '', c, [ada]), [['web/a.js', ['s1']]]);
});

test('a reopened office gets back who touched what, also for subagents that have left', () => {
  const ada = main('Ada'), c = reads(ada, checkout([file('web/a.js'), file('web/b.js')]));
  get('restoreTouched')(ada, [{ file: 'a.js', agentId: null, agent: null, at: 1000 }, { file: 'b.js', agentId: 's9', agent: 'Explore', at: 2000 }]);
  const list = get('agentFiles')(ada, '', c, get('creditsIn')(c, [ada]));
  assert.deepEqual(plain(list.map(f => [f.path, f.by])), [['web/b.js', 'Explore'], ['web/a.js', null]]);
});

test('an agent another tool handed a task to keeps its files in its own session, and so do its subagents', () => {
  const ada = main('Ada'), codex = sub(ada, 'session:x', { delegatedSession: 'x' }), helper = sub(ada, 'session:x/h1');
  edit(codex, 'a.js', 1000); edit(helper, 'b.js', 2000);
  assert.equal(ada.touched, undefined);
  assert.deepEqual(plain([...codex.touched.values()].map(t => [t.id, t.file])), [['', 'a.js'], ['h1', 'b.js']]);
});

test('a file with no changes left stays on the agent\'s list, but there is nothing to open', () => {
  const ada = main('Ada'), c = reads(ada, checkout([]));
  edit(ada, 'a.js', 1000);
  assert.deepEqual(plain(get('agentFiles')(ada, '', c, new Map()).map(f => [f.path, f.open])), [['web/a.js', null]]);
});

test('agents that need you come first, then those at work, each followed by its subagents', () => {
  const idle = main('Idle', { state: 'done' }), busy = main('Busy'), asks = main('Asks', { state: 'waiting' }), boss = main('Boss', { state: 'idle' }), scout = sub(boss, 's1');
  edit(busy, 'a.js', 1000); edit(busy, 'b.js', 5000);
  const rows = get('teamRows')([idle, busy, asks, boss], [idle, busy, asks, boss, scout]);
  assert.deepEqual(plain(rows.map(r => [r.name, r.sub, r.count, r.at])), [['Asks', false, 0, 0], ['Busy', false, 2, 5000], ['Boss', false, 0, 0], ['s1', true, 0, 0], ['Idle', false, 0, 0]]);
});
