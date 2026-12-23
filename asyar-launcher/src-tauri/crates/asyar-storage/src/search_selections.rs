//! Per-query root-search selection learning rows for applications and commands.
//!
//! `query_prefix` is trimmed, lowercased, and capped at 8 chars (privacy floor:
//! full queries are never persisted). Rows older than 180 days are
//! garbage-collected — the boost formula in `search_engine::learning` yields
//! zero for them anyway.

use rusqlite::{params, Connection, Result};

pub fn init_table(conn: &Connection) -> Result<()> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS search_selections (
            query_prefix TEXT NOT NULL,
            object_id    TEXT NOT NULL,
            count        INTEGER NOT NULL DEFAULT 1,
            last_used    INTEGER NOT NULL,
            PRIMARY KEY (query_prefix, object_id)
        )",
        [],
    )?;
    Ok(())
}

/// Trim, lowercase, and cap stored query prefix at 8 chars (privacy floor).
pub fn normalize_prefix(query: &str) -> String {
    query
        .trim()
        .chars()
        .take(8)
        .collect::<String>()
        .to_lowercase()
}

pub fn record_selection(conn: &Connection, query: &str, object_id: &str, now: i64) -> Result<()> {
    let prefix = normalize_prefix(query);
    if prefix.is_empty() {
        return Ok(());
    }
    conn.execute(
        "INSERT INTO search_selections (query_prefix, object_id, count, last_used)
         VALUES (?1, ?2, 1, ?3)
         ON CONFLICT (query_prefix, object_id) DO UPDATE
           SET count = count + 1, last_used = ?3",
        params![prefix, object_id, now],
    )?;
    Ok(())
}

pub struct SelectionRow {
    pub query_prefix: String,
    pub object_id: String,
    pub count: i64,
    pub last_used: i64,
}

/// Everything in the table — loaded once at startup into the in-memory
/// `SearchLearningCache` (never queried on the keystroke path).
pub fn load_all(conn: &Connection) -> Result<Vec<SelectionRow>> {
    let mut stmt =
        conn.prepare("SELECT query_prefix, object_id, count, last_used FROM search_selections")?;
    let rows = stmt
        .query_map([], |r| {
            Ok(SelectionRow {
                query_prefix: r.get(0)?,
                object_id: r.get(1)?,
                count: r.get(2)?,
                last_used: r.get(3)?,
            })
        })?
        .collect::<Result<Vec<_>>>()?;
    Ok(rows)
}

/// Delete all learned query selections for a single item (e.g. Reset Ranking or delete).
pub fn delete_for_object(conn: &Connection, object_id: &str) -> Result<usize> {
    conn.execute(
        "DELETE FROM search_selections WHERE object_id = ?1",
        params![object_id],
    )
}

/// Garbage-collect stale rows: `last_used` older than 180 days is deleted.
pub fn gc_stale(conn: &Connection, now: i64) -> Result<usize> {
    let cutoff = now - (180 * 86_400);
    conn.execute(
        "DELETE FROM search_selections WHERE last_used < ?1",
        params![cutoff],
    )
}

pub fn clear_all(conn: &Connection) -> Result<usize> {
    conn.execute("DELETE FROM search_selections", [])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        init_table(&c).unwrap();
        c
    }

    #[test]
    fn normalize_prefix_trims_lowercases_and_caps_at_8_chars() {
        assert_eq!(normalize_prefix("  ABCDEFGHIJ  "), "abcdefgh");
        assert_eq!(normalize_prefix(" Co "), "co");
        assert_eq!(normalize_prefix("   "), "");
    }

    #[test]
    fn record_and_load_all() {
        let c = open();
        record_selection(&c, "code", "app_vscode", 1000).unwrap();
        let rows = load_all(&c).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].query_prefix, "code");
        assert_eq!(rows[0].object_id, "app_vscode");
        assert_eq!(rows[0].count, 1);
    }

    #[test]
    fn record_skips_blank_queries() {
        let c = open();
        record_selection(&c, "   ", "app_vscode", 1000).unwrap();
        assert!(load_all(&c).unwrap().is_empty());
    }

    #[test]
    fn record_twice_increments_count() {
        let c = open();
        record_selection(&c, "co", "app_vscode", 1000).unwrap();
        record_selection(&c, "CO", "app_vscode", 1001).unwrap();
        let rows = load_all(&c).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].count, 2);
        assert_eq!(rows[0].last_used, 1001);
    }

    #[test]
    fn delete_for_object_removes_only_matching_item() {
        let c = open();
        record_selection(&c, "co", "app_vscode", 1000).unwrap();
        record_selection(&c, "vs", "app_vscode", 1000).unwrap();
        record_selection(&c, "co", "app_cursor", 1000).unwrap();
        let deleted = delete_for_object(&c, "app_vscode").unwrap();
        assert_eq!(deleted, 2);
        let rows = load_all(&c).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].object_id, "app_cursor");
    }

    #[test]
    fn gc_removes_stale_rows() {
        let c = open();
        record_selection(&c, "a", "app_old", 0).unwrap();
        record_selection(&c, "a", "app_new", 1_000_000_000).unwrap();
        let removed = gc_stale(&c, 1_000_000_000).unwrap();
        assert_eq!(removed, 1);
        let rows = load_all(&c).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].object_id, "app_new");
    }

    #[test]
    fn clear_all_empties_table() {
        let c = open();
        record_selection(&c, "a", "app_1", 0).unwrap();
        record_selection(&c, "b", "app_2", 0).unwrap();
        assert_eq!(clear_all(&c).unwrap(), 2);
        assert!(load_all(&c).unwrap().is_empty());
    }

    #[test]
    fn init_table_is_idempotent() {
        let c = Connection::open_in_memory().unwrap();
        init_table(&c).unwrap();
        init_table(&c).unwrap();
    }
}
