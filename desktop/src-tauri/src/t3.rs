// T3 Code sends no SessionEnd when you settle a thread, so the office reads when you did from T3 Code's own state
// database. Only the threads of agents in the office are looked up, by key, and the file is opened read-only: the
// office never writes it, and never creates it. Anything unexpected (no T3 Code, a changed schema, a busy database)
// reads as "nothing settled". Mirrors bridge/t3.js.
//   State  $T3CODE_HOME/userdata/statev2.sqlite, ~/.t3 when T3CODE_HOME isn't set (as T3 Code resolves it)
use rusqlite::{Connection, OpenFlags};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// When each thread was put away: settled, archived or deleted, whichever came last, in ms. Threads you unsettle lose
/// their settledAt, so they read as not put away. The same query runs in bridge/t3.js.
const GONE_SQL: &str = "SELECT thread_id AS id, max(\
    coalesce(CAST(ROUND((julianday(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledAt') END) - 2440587.5) * 86400000) AS INTEGER), 0), \
    coalesce(CAST(ROUND((julianday(archived_at) - 2440587.5) * 86400000) AS INTEGER), 0), \
    coalesce(CAST(ROUND((julianday(deleted_at) - 2440587.5) * 86400000) AS INTEGER), 0)) AS gone \
    FROM orchestration_v2_projection_threads WHERE thread_id IN (SELECT value FROM json_each(?1))";
/// Never wait long on T3 Code's writes: the rescan holds up the next one.
const BUSY: Duration = Duration::from_millis(100);

pub fn state_file(home: &Path, t3_home: Option<&str>) -> PathBuf {
    let base = t3_home.map(str::trim).filter(|h| !h.is_empty()).map(PathBuf::from).unwrap_or_else(|| home.join(".t3"));
    base.join("userdata").join("statev2.sqlite")
}

pub fn state_file_home() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").filter(|h| !h.is_empty())?;
    Some(state_file(Path::new(&home), std::env::var("T3CODE_HOME").ok().as_deref()))
}

/// Thread id → when it was put away, for the given threads that were. Empty if T3 Code's state can't be read.
pub fn threads_gone(ids: &[String], file: &Path) -> HashMap<String, u64> {
    if ids.is_empty() || !file.is_file() { return HashMap::new(); }
    query(ids, file).unwrap_or_default()
}

fn query(ids: &[String], file: &Path) -> rusqlite::Result<HashMap<String, u64>> {
    let db = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    db.busy_timeout(BUSY)?;
    let ids = serde_json::to_string(ids).unwrap_or_default();
    let mut stmt = db.prepare(GONE_SQL)?;
    let rows = stmt.query_map([ids], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows.into_iter().filter(|(_, at)| *at > 0).map(|(id, at)| (id, at as u64)).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCHEMA: &str = "CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
        default_provider TEXT NOT NULL, runtime_mode TEXT NOT NULL, interaction_mode TEXT NOT NULL, active_provider_thread_id TEXT, created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL, provider_instance_id TEXT, fork_run_ids_json TEXT)";

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("agent-office-t3-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// A T3 Code state database with the table's real shape (statev2.sqlite): (thread, archived, deleted, payload).
    fn t3_state(name: &str, rows: &[(&str, Option<&str>, Option<&str>, &str)]) -> PathBuf {
        let file = dir(name).join("statev2.sqlite");
        let db = Connection::open(&file).unwrap();
        db.execute_batch(SCHEMA).unwrap();
        for (id, archived, deleted, payload) in rows {
            db.execute("INSERT INTO orchestration_v2_projection_threads VALUES (?1, 'p', 't', 'codex', 'full', 'default', NULL, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', ?2, ?3, ?4, NULL, NULL)",
                (id, archived, deleted, payload)).unwrap();
        }
        file
    }

    fn settled(at: &str) -> String { format!(r#"{{"settledAt":"{at}","settledOverride":"settled"}}"#) }
    const OPEN: &str = r#"{"settledAt":null,"settledOverride":null}"#;
    fn ids(v: &[&str]) -> Vec<String> { v.iter().map(|s| s.to_string()).collect() }

    #[test]
    fn reads_when_t3_code_threads_were_settled_archived_or_deleted_and_only_the_threads_asked_for() {
        let file = t3_state("read", &[
            ("aaaaaaaa-0000-4000-8000-000000000001", None, None, &settled("2026-12-01T09:50:36.252Z")),
            ("aaaaaaaa-0000-4000-8000-000000000002", None, None, OPEN),   // never settled, or unsettled
            ("thread:delegated-task:x", Some("2026-12-01T10:00:00.000Z"), None, OPEN),
            ("aaaaaaaa-0000-4000-8000-000000000003", None, Some("2026-12-01T11:00:00.000Z"), &settled("2026-12-01T09:00:00.000Z")),
            ("aaaaaaaa-0000-4000-8000-000000000004", None, None, "{not json"),
            ("aaaaaaaa-0000-4000-8000-000000000005", None, None, &settled("2026-12-01T12:00:00.000Z")),   // not in the office
        ]);
        let gone = threads_gone(&ids(&["aaaaaaaa-0000-4000-8000-000000000001", "aaaaaaaa-0000-4000-8000-000000000002", "thread:delegated-task:x",
            "aaaaaaaa-0000-4000-8000-000000000003", "aaaaaaaa-0000-4000-8000-000000000004", "not-in-t3"]), &file);
        let want: HashMap<String, u64> = [("aaaaaaaa-0000-4000-8000-000000000001", 1796118636252), ("thread:delegated-task:x", 1796119200000),
            ("aaaaaaaa-0000-4000-8000-000000000003", 1796122800000)].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
        assert_eq!(gone, want);
    }

    #[test]
    fn reads_t3_codes_state_without_changing_it() {
        let file = t3_state("readonly", &[("t1", None, None, &settled("2026-12-01T09:50:36.252Z"))]);
        let before = std::fs::read(&file).unwrap();
        assert_eq!(threads_gone(&ids(&["t1"]), &file).len(), 1);
        assert_eq!(std::fs::read(&file).unwrap(), before);
        let names: Vec<_> = std::fs::read_dir(file.parent().unwrap()).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, ["statev2.sqlite"]);
    }

    #[test]
    fn anything_unexpected_in_t3_codes_state_reads_as_nothing_settled() {
        let d = dir("unexpected");
        assert!(threads_gone(&ids(&["t1"]), &d.join("missing.sqlite")).is_empty());
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 0);   // never creates the file
        let empty = d.join("empty.sqlite");
        Connection::open(&empty).unwrap().execute_batch("CREATE TABLE other (x)").unwrap();
        assert!(threads_gone(&ids(&["t1"]), &empty).is_empty());   // no such table
        let junk = d.join("junk.sqlite");
        std::fs::write(&junk, "not a database").unwrap();
        assert!(threads_gone(&ids(&["t1"]), &junk).is_empty());
        assert!(threads_gone(&[], &t3_state("none", &[("t1", None, None, &settled("2026-12-01T09:50:36.252Z"))])).is_empty());
    }

    #[test]
    fn finds_t3_codes_state_where_t3_code_does() {
        let home = Path::new("/Users/me");
        assert_eq!(state_file(home, None), Path::new("/Users/me/.t3/userdata/statev2.sqlite"));
        assert_eq!(state_file(home, Some(" /data/t3 ")), Path::new("/data/t3/userdata/statev2.sqlite"));
        assert_eq!(state_file(home, Some("  ")), Path::new("/Users/me/.t3/userdata/statev2.sqlite"));
    }
}
