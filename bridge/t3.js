// T3 Code sends no SessionEnd when you settle a thread, so the office reads when you did from T3 Code's own state
// database. Only the threads of agents in the office are looked up, by key, and the file is opened read-only: the
// office never writes it, and never creates it. Anything unexpected (no T3 Code, no node:sqlite before Node 22.13, a
// changed schema, a busy database) reads as "nothing settled". Mirrors desktop/src-tauri/src/t3.rs.
//   State  $T3CODE_HOME/userdata/statev2.sqlite, ~/.t3 when T3CODE_HOME isn't set (as T3 Code resolves it)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

export const t3StateFile = (home = os.homedir(), env = process.env) =>
  path.join(env.T3CODE_HOME?.trim() || path.join(home, '.t3'), 'userdata', 'statev2.sqlite');

// When each thread was put away: settled, archived or deleted, whichever came last, in ms. Threads you unsettle lose
// their settledAt, so they read as not put away. The same query runs in desktop/src-tauri/src/t3.rs.
const MS = x => `CAST(ROUND((julianday(${x}) - 2440587.5) * 86400000) AS INTEGER)`;
export const GONE_SQL = `SELECT thread_id AS id, max(coalesce(${MS("CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledAt') END")}, 0),
  coalesce(${MS('archived_at')}, 0), coalesce(${MS('deleted_at')}, 0)) AS gone
  FROM orchestration_v2_projection_threads WHERE thread_id IN (SELECT value FROM json_each(?))`;
// The rescan runs on the office's only thread: never wait long on T3 Code's writes.
const BUSY_MS = 100;

let sqlite;   // undefined: not loaded yet; null: this Node has no node:sqlite
function loadSqlite() {
  if (sqlite !== undefined) return sqlite;
  // Node prints an ExperimentalWarning the first time node:sqlite loads. It says nothing a user can act on.
  const emit = process.emitWarning;
  process.emitWarning = (w, ...rest) => { if (!/SQLite/i.test(String(w?.message ?? w))) emit.call(process, w, ...rest); };
  try { sqlite = createRequire(import.meta.url)('node:sqlite'); } catch { sqlite = null; } finally { process.emitWarning = emit; }
  return sqlite;
}

// Map of thread id → when it was put away, for the given threads that were. Empty if T3 Code's state can't be read.
export function threadsGone(ids, file = t3StateFile()) {
  const gone = new Map();
  if (!ids.length || !fs.existsSync(file) || !loadSqlite()) return gone;
  let db;
  try {
    db = new sqlite.DatabaseSync(file, { readOnly: true });
    db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
    for (const { id, gone: at } of db.prepare(GONE_SQL).all(JSON.stringify(ids))) if (at > 0) gone.set(id, Number(at));
  } catch { gone.clear(); } finally { try { db?.close(); } catch {} }
  return gone;
}
