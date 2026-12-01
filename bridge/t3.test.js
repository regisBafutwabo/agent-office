import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { threadsGone, t3StateFile } from './t3.js';
import { Store } from './store.js';

let sqlite = null;
try { sqlite = createRequire(import.meta.url)('node:sqlite'); } catch {}
const noSqlite = !sqlite && 'node:sqlite needs Node 22.13 or later';

// A T3 Code state database with the table's real shape (statev2.sqlite).
function t3State(rows, { schema = true } = {}) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 't3-')), 'statev2.sqlite'), db = new sqlite.DatabaseSync(file);
  if (schema) db.exec(`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
    default_provider TEXT NOT NULL, runtime_mode TEXT NOT NULL, interaction_mode TEXT NOT NULL, active_provider_thread_id TEXT, created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL, provider_instance_id TEXT, fork_run_ids_json TEXT)`);
  const add = schema && db.prepare(`INSERT INTO orchestration_v2_projection_threads VALUES (?, 'p', 't', 'codex', 'full', 'default', NULL, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', ?, ?, ?, NULL, NULL)`);
  for (const r of schema ? rows : []) add.run(r.id, r.archived ?? null, r.deleted ?? null, r.payload ?? JSON.stringify({ settledAt: r.settled ?? null, settledOverride: r.settled ? 'settled' : null }));
  db.close();
  return file;
}

test('reads when T3 Code threads were settled, archived or deleted, and only the threads asked for', { skip: noSqlite }, () => {
  const file = t3State([
    { id: 'aaaaaaaa-0000-4000-8000-000000000001', settled: '2026-12-01T09:50:36.252Z' },
    { id: 'aaaaaaaa-0000-4000-8000-000000000002' },                                          // never settled, or unsettled
    { id: 'thread:delegated-task:x', archived: '2026-12-01T10:00:00.000Z' },
    { id: 'aaaaaaaa-0000-4000-8000-000000000003', settled: '2026-12-01T09:00:00.000Z', deleted: '2026-12-01T11:00:00.000Z' },
    { id: 'aaaaaaaa-0000-4000-8000-000000000004', payload: '{not json' },
    { id: 'aaaaaaaa-0000-4000-8000-000000000005', settled: '2026-12-01T12:00:00.000Z' },     // not in the office
  ]);
  const gone = threadsGone(['aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000002', 'thread:delegated-task:x',
    'aaaaaaaa-0000-4000-8000-000000000003', 'aaaaaaaa-0000-4000-8000-000000000004', 'not-in-t3'], file);
  assert.deepEqual([...gone].sort(), [
    ['aaaaaaaa-0000-4000-8000-000000000001', Date.parse('2026-12-01T09:50:36.252Z')],
    ['aaaaaaaa-0000-4000-8000-000000000003', Date.parse('2026-12-01T11:00:00.000Z')],
    ['thread:delegated-task:x', Date.parse('2026-12-01T10:00:00.000Z')],
  ]);
});

test('reads T3 Code\'s state without changing it', { skip: noSqlite }, () => {
  const file = t3State([{ id: 't1', settled: '2026-12-01T09:50:36.252Z' }]), before = fs.readFileSync(file);
  threadsGone(['t1'], file);
  assert.ok(fs.readFileSync(file).equals(before));
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['statev2.sqlite']);
});

test('anything unexpected in T3 Code\'s state reads as nothing settled', { skip: noSqlite }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't3-'));
  assert.equal(threadsGone(['t1'], path.join(dir, 'missing.sqlite')).size, 0);
  assert.deepEqual(fs.readdirSync(dir), []);                                                 // never creates the file
  assert.equal(threadsGone(['t1'], t3State([], { schema: false })).size, 0);                // no such table
  const junk = path.join(dir, 'junk.sqlite'); fs.writeFileSync(junk, 'not a database');
  assert.equal(threadsGone(['t1'], junk).size, 0);
  assert.equal(threadsGone([], t3State([{ id: 't1', settled: '2026-12-01T09:50:36.252Z' }])).size, 0);
});

test('finds T3 Code\'s state where T3 Code does', () => {
  assert.equal(t3StateFile('/Users/me', {}), path.join('/Users/me', '.t3', 'userdata', 'statev2.sqlite'));
  assert.equal(t3StateFile('/Users/me', { T3CODE_HOME: ' /data/t3 ' }), path.join('/data/t3', 'userdata', 'statev2.sqlite'));
  assert.equal(t3StateFile('/Users/me', { T3CODE_HOME: '  ' }), path.join('/Users/me', '.t3', 'userdata', 'statev2.sqlite'));
});

test('a settled T3 Code thread sends its agent home, and its log can\'t bring it back until it writes again', () => {
  const st = new Store(() => null), cwd = '/Users/me/code/shop';
  const hook = (sid, thread, type = 'Stop') => st.ingest({ session_id: sid, cwd, hook_event_name: type }, 't3-code', null, 'claude-code', { t3Thread: thread });
  hook('s1', 'aaaaaaaa-0000-4000-8000-000000000001'); hook('s2', 'thread:delegated-task:x'); hook('s3', 'aaaaaaaa-0000-4000-8000-000000000003'); hook('s4', null);
  const last = st.sessions.get('s1').lastEventAt;
  const gone = new Map([['aaaaaaaa-0000-4000-8000-000000000001', last + 1000], ['thread:delegated-task:x', last + 1000],
    ['aaaaaaaa-0000-4000-8000-000000000003', last - 1000]]);                                  // settled before its last news: it works on
  assert.deepEqual(st.dropSettled(gone), ['s1', 's2']);
  assert.deepEqual(st.snapshot().sessions.map(s => s.id), ['s3', 's4']);
  assert.deepEqual(st.dropSettled(gone), []);
  const log = at => ({ id: 's1', agent: 'claude-code', cwd, entrypoint: 't3-code', at, status: 'done', activity: 'Finished', title: null, messages: [] });
  assert.equal(st.adopt(log(last + 500)), null);                                              // the log it left behind
  assert.equal(st.adopt(log(last + 2000)).type, 'SessionFound');                              // it wrote again after you settled
  hook('s2', 'thread:delegated-task:x', 'UserPromptSubmit');                                  // unsettled and picked up again
  assert.ok(st.snapshot().sessions.some(s => s.id === 's2'));
});
