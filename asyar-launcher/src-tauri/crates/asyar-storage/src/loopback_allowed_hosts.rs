use crate::error::AppError;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoopbackAllowedHost {
    pub id: String,
    pub extension_id: String,
    pub host: String,
    pub port: u16,
    pub label: String,
    pub created_at: i64,
}

pub fn init_table(conn: &Connection) -> Result<(), AppError> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS loopback_allowed_hosts (
            id           TEXT    NOT NULL PRIMARY KEY,
            extension_id TEXT    NOT NULL,
            host         TEXT    NOT NULL,
            port         INTEGER NOT NULL,
            label        TEXT    NOT NULL DEFAULT '',
            created_at   INTEGER NOT NULL,
            UNIQUE (extension_id, host, port)
        );
        CREATE INDEX IF NOT EXISTS idx_loopback_hosts_extension
            ON loopback_allowed_hosts(extension_id);",
    )
    .map_err(|e| AppError::Database(format!("Failed to init loopback_allowed_hosts: {e}")))?;
    Ok(())
}

pub fn list(conn: &Connection, extension_id: &str) -> Result<Vec<LoopbackAllowedHost>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT id, extension_id, host, port, label, created_at
         FROM loopback_allowed_hosts WHERE extension_id = ?1
         ORDER BY created_at ASC",
    )?;
    let rows = stmt
        .query_map(params![extension_id], |row| {
            Ok(LoopbackAllowedHost {
                id: row.get(0)?,
                extension_id: row.get(1)?,
                host: row.get(2)?,
                port: row.get::<_, u32>(3)? as u16,
                label: row.get(4)?,
                created_at: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn add(
    conn: &Connection,
    extension_id: &str,
    host: &str,
    port: u16,
    label: &str,
) -> Result<LoopbackAllowedHost, AppError> {
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_millis();
    conn.execute(
        "INSERT INTO loopback_allowed_hosts (id, extension_id, host, port, label, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(extension_id, host, port) DO NOTHING",
        params![id, extension_id, host, port as u32, label, now],
    )?;
    let row = conn.query_row(
        "SELECT id, extension_id, host, port, label, created_at
         FROM loopback_allowed_hosts WHERE extension_id = ?1 AND host = ?2 AND port = ?3",
        params![extension_id, host, port as u32],
        |row| {
            Ok(LoopbackAllowedHost {
                id: row.get(0)?,
                extension_id: row.get(1)?,
                host: row.get(2)?,
                port: row.get::<_, u32>(3)? as u16,
                label: row.get(4)?,
                created_at: row.get(5)?,
            })
        },
    )?;
    Ok(row)
}

pub fn remove(
    conn: &Connection,
    extension_id: &str,
    host: &str,
    port: u16,
) -> Result<bool, AppError> {
    let n = conn.execute(
        "DELETE FROM loopback_allowed_hosts WHERE extension_id = ?1 AND host = ?2 AND port = ?3",
        params![extension_id, host, port as u32],
    )?;
    Ok(n > 0)
}

pub fn clear_for_extension(conn: &Connection, extension_id: &str) -> Result<u64, AppError> {
    let n = conn.execute(
        "DELETE FROM loopback_allowed_hosts WHERE extension_id = ?1",
        params![extension_id],
    )?;
    Ok(n as u64)
}

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    fn setup() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        init_table(&conn).unwrap();
        conn
    }

    #[test]
    fn add_and_list_round_trip() {
        let conn = setup();
        let row = add(&conn, "org.test", "127.0.0.1", 8642, "Hermes").unwrap();
        assert_eq!(row.host, "127.0.0.1");
        assert_eq!(row.port, 8642);
        let rows = list(&conn, "org.test").unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].host, "127.0.0.1");
    }

    #[test]
    fn duplicate_add_is_idempotent() {
        let conn = setup();
        add(&conn, "org.test", "127.0.0.1", 8642, "Hermes").unwrap();
        let second = add(&conn, "org.test", "127.0.0.1", 8642, "Hermes").unwrap();
        assert_eq!(second.host, "127.0.0.1");
        assert_eq!(list(&conn, "org.test").unwrap().len(), 1);
    }

    #[test]
    fn remove_and_clear_are_scoped_to_extension() {
        let conn = setup();
        add(&conn, "org.a", "127.0.0.1", 8642, "A").unwrap();
        add(&conn, "org.b", "localhost", 11434, "B").unwrap();
        assert!(remove(&conn, "org.a", "127.0.0.1", 8642).unwrap());
        assert!(!remove(&conn, "org.a", "127.0.0.1", 8642).unwrap());
        assert_eq!(clear_for_extension(&conn, "org.b").unwrap(), 1);
        assert!(list(&conn, "org.b").unwrap().is_empty());
    }
}
