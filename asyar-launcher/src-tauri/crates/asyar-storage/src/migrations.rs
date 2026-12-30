//! Ordered, versioned schema ledger for `asyar_data.db`.
//!
//! `PRAGMA user_version` records how far a database has been migrated.
//! [`run`] applies every ledger entry above that mark, in order, each in its
//! own transaction, and is the *only* way the schema is created — both
//! `DataStore::initialize` and `create_test_store` go through it, so the two
//! can no longer drift apart.
//!
//! ## Adding a migration
//!
//! Append one `Migration` to [`MIGRATIONS`] with the next version number and a
//! plain forward-only `up`. Never edit or reorder a published entry: databases
//! in the field are already stamped with it and will not replay it.

use crate::error::AppError;
use rusqlite::Connection;

pub struct Migration {
    pub version: u32,
    pub name: &'static str,
    pub up: fn(&Connection) -> Result<(), AppError>,
}

/// Append-only. Versions start at 1 and must stay gapless and strictly
/// ascending — `ledger_versions_are_unique_ascending_and_gapless_from_one`
/// enforces that so two contributors cannot both claim the same number.
pub const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "baseline",
        up: baseline,
    },
    Migration {
        version: 2,
        name: "walkthrough",
        up: |conn| super::walkthrough::init_table(conn),
    },
    Migration {
        version: 3,
        name: "query_history",
        up: super::query_history::init_table,
    },
    Migration {
        version: 4,
        name: "snippets_is_private",
        up: migration_4_snippets_is_private,
    },
    Migration {
        version: 5,
        name: "search_engine_tables",
        up: migration_5_search_engine_tables,
    },
    Migration {
        version: 6,
        name: "threads_is_pinned",
        up: migration_6_threads_is_pinned,
    },
    Migration {
        version: 7,
        name: "lan_allowed_hosts",
        up: |conn| super::lan_allowed_hosts::init_table(conn),
    },
    Migration {
        version: 8,
        name: "ai_credentials",
        up: migration_8_ai_credentials,
    },
    Migration {
        version: 9,
        name: "threads_provider_override",
        up: migration_9_threads_provider_override,
    },
    Migration {
        version: 10,
        name: "e2ee_local_v2",
        up: migration_10_e2ee_local_v2,
    },
    Migration {
        version: 11,
        name: "runs_history_quiet_success",
        up: migration_11_runs_history_quiet_success,
    },
    Migration {
        version: 12,
        name: "clipboard_custom_title",
        up: migration_12_clipboard_custom_title,
    },
    Migration {
        version: 13,
        name: "search_selections",
        up: migration_13_search_selections,
    },
    Migration {
        version: 14,
        name: "loopback_allowed_hosts",
        up: |conn| super::loopback_allowed_hosts::init_table(conn),
    },
];

/// Bring `conn` up to the newest ledger version. Idempotent.
pub fn run(conn: &Connection) -> Result<(), AppError> {
    run_ledger(conn, MIGRATIONS)
}

fn run_ledger(conn: &Connection, ledger: &[Migration]) -> Result<(), AppError> {
    let current = user_version(conn)?;

    for migration in ledger.iter().filter(|m| m.version > current) {
        // `unchecked_transaction` is what lets this take `&Connection`: the
        // store hands out shared handles, not the `&mut` a normal transaction
        // needs. Dropping without commit rolls back, so a failing `up` leaves
        // both the schema and `user_version` untouched.
        let tx = conn
            .unchecked_transaction()
            .map_err(|e| AppError::Database(format!("migration transaction failed: {e}")))?;

        (migration.up)(&tx).map_err(|e| {
            AppError::Database(format!(
                "migration {} ({}) failed: {e}",
                migration.version, migration.name
            ))
        })?;

        tx.execute_batch(&format!("PRAGMA user_version = {};", migration.version))
            .map_err(|e| {
                AppError::Database(format!(
                    "failed to stamp user_version {}: {e}",
                    migration.version
                ))
            })?;

        tx.commit().map_err(|e| {
            AppError::Database(format!(
                "migration {} commit failed: {e}",
                migration.version
            ))
        })?;
    }

    Ok(())
}

fn user_version(conn: &Connection) -> Result<u32, AppError> {
    conn.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))
        .map(|v| v as u32)
        .map_err(|e| AppError::Database(format!("failed to read user_version: {e}")))
}

/// Version 1 — the shape every database had before the ledger existed.
///
/// Existing installs sit at `user_version = 0` with a fully populated schema,
/// so this step has to be a no-op against them rather than a rebuild: each
/// `init_table` is `CREATE TABLE IF NOT EXISTS` plus its own column guards,
/// which recognises an old database and stamps it as version 1 without
/// touching a single row. Fresh installs reach the same schema by the same
/// path. Migrations from 2 onward are plain forward-only SQL.
fn baseline(conn: &Connection) -> Result<(), AppError> {
    use super::*;

    let sqlite = |e: rusqlite::Error| AppError::Database(e.to_string());

    clipboard::init_table(conn)?;
    snippets::init_table(conn)?;
    notes::init_table(conn)?;
    sticky_notes::init_table(conn)?;
    shortcuts::init_table(conn)?;
    extension_kv::init_table(conn)?;
    extension_preferences::init_table(conn)?;
    extension_cache::init_table(conn)?;
    extension_state::init_table(conn)?;
    shell::init_table(conn)?;
    timers::init_table(conn)?;
    command_arg_defaults::init_table(conn)?;
    searchbar_accessory::init_table(conn)?;
    cloud_sync_state::init_table(conn)?;
    cloud_sync_e2ee_local::init_table(conn)?;
    runs_history::init_table(conn)?;
    script_directories::init_table(conn)?;
    file_search_selections::init_table(conn).map_err(sqlite)?;
    file_search_pinned::init_table(conn).map_err(sqlite)?;
    agents::init_table(conn)?;
    mcp_servers::init_table(conn)?;
    mcp_audit::init_table(conn)?;
    mcp_permissions::init_table(conn)?;
    mcp_settings::init_table(conn)?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS item_aliases (
            object_id   TEXT PRIMARY KEY,
            alias       TEXT NOT NULL UNIQUE,
            item_name   TEXT NOT NULL,
            item_type   TEXT NOT NULL,
            created_at  INTEGER NOT NULL
        );",
    )
    .map_err(sqlite)?;

    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS oauth_tokens (
            composite_key TEXT PRIMARY KEY,
            extension_id  TEXT NOT NULL,
            provider_id   TEXT NOT NULL,
            access_token_enc  TEXT NOT NULL,
            refresh_token_enc TEXT,
            token_type    TEXT NOT NULL DEFAULT 'Bearer',
            scopes        TEXT NOT NULL,
            expires_at    INTEGER,
            created_at    INTEGER NOT NULL,
            updated_at    INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_oauth_tokens_ext_id
            ON oauth_tokens(extension_id);",
    )
    .map_err(sqlite)?;

    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS extension_onboarding (
            extension_id TEXT PRIMARY KEY,
            completed_at INTEGER NOT NULL
        );",
    )
    .map_err(sqlite)?;

    Ok(())
}

fn migration_4_snippets_is_private(conn: &Connection) -> Result<(), AppError> {
    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('snippets') WHERE name='is_private'",
            [],
            |row| row.get::<_, i32>(0),
        )
        .map(|c| c > 0)
        .unwrap_or(false);

    if !exists {
        conn.execute(
            "ALTER TABLE snippets ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0",
            [],
        )
        .map_err(|e| AppError::Database(format!("Failed to add is_private column: {e}")))?;
    }

    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_snippets_is_private ON snippets (is_private);",
    )
    .map_err(|e| {
        AppError::Database(format!(
            "Failed to create idx_snippets_is_private index: {e}"
        ))
    })?;

    Ok(())
}

/// `threads.is_pinned` was added as a guard inside `agents::init_table`, which
/// only runs in the baseline migration, so databases already stamped past v1
/// never received the column. Guarded because fresh and v0 databases get it
/// from baseline's `CREATE TABLE`.
fn migration_6_threads_is_pinned(conn: &Connection) -> Result<(), AppError> {
    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('threads') WHERE name='is_pinned'",
            [],
            |row| row.get::<_, i32>(0),
        )
        .map(|c| c > 0)
        .unwrap_or(false);

    if !exists {
        conn.execute(
            "ALTER TABLE threads ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0",
            [],
        )
        .map_err(|e| AppError::Database(format!("Failed to add is_pinned column: {e}")))?;
    }

    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_threads_pinned_updated
            ON threads(is_pinned, updated_at DESC);",
    )
    .map_err(|e| {
        AppError::Database(format!(
            "Failed to create idx_threads_pinned_updated index: {e}"
        ))
    })?;

    Ok(())
}

/// Per-thread provider/model override. Both columns are nullable: `NULL`
/// means the thread follows its agent, which is every existing thread.
fn migration_9_threads_provider_override(conn: &Connection) -> Result<(), AppError> {
    for column in ["provider_id", "model_id"] {
        let exists: bool = conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('threads') WHERE name = ?1",
                [column],
                |row| row.get::<_, i32>(0),
            )
            .map(|c| c > 0)
            .unwrap_or(false);
        if !exists {
            conn.execute(&format!("ALTER TABLE threads ADD COLUMN {column} TEXT"), [])
                .map_err(|e| AppError::Database(format!("Failed to add {column} column: {e}")))?;
        }
    }
    Ok(())
}

/// Adds `runs_history.quiet_success` (#941). The column was first patched into
/// `runs_history::init_table`, which only baseline calls, so every database
/// already stamped past v1 never received it. Guarded because fresh and v0
/// databases get it from baseline's `CREATE TABLE`.
fn migration_11_runs_history_quiet_success(conn: &Connection) -> Result<(), AppError> {
    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('runs_history') WHERE name='quiet_success'",
            [],
            |row| row.get::<_, i32>(0),
        )
        .map(|c| c > 0)
        .unwrap_or(false);

    if !exists {
        conn.execute(
            "ALTER TABLE runs_history ADD COLUMN quiet_success INTEGER NOT NULL DEFAULT 0",
            [],
        )
        .map_err(|e| AppError::Database(format!("Failed to add quiet_success column: {e}")))?;
    }
    Ok(())
}

/// Adds `clipboard_items.custom_title` (#1009). The column was first patched into
/// `clipboard::init_table`, which only baseline calls, so every database
/// already stamped past v1 never received it. Guarded because fresh and v0
/// databases get it from baseline's `CREATE TABLE`.
fn migration_12_clipboard_custom_title(conn: &Connection) -> Result<(), AppError> {
    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('clipboard_items') WHERE name='custom_title'",
            [],
            |row| row.get::<_, i32>(0),
        )
        .map(|c| c > 0)
        .unwrap_or(false);

    if !exists {
        conn.execute(
            "ALTER TABLE clipboard_items ADD COLUMN custom_title TEXT",
            [],
        )
        .map_err(|e| AppError::Database(format!("Failed to add custom_title column: {e}")))?;
    }
    Ok(())
}

/// Adds `search_selections` for per-query root-search learning (apps & commands).
fn migration_13_search_selections(conn: &Connection) -> Result<(), AppError> {
    crate::search_selections::init_table(conn)
        .map_err(|e| AppError::Database(format!("Failed to create search_selections table: {e}")))
}

/// Extends `cloud_sync_e2ee_local` mirror with:
/// - `mode` ("passphrase" default for existing rows, "device-key" for new)
/// - `kcv` (BLOB nullable for device-key HMAC-SHA256 check value)
/// - `finalize_pending` (INTEGER boolean flag for deferred plaintext purging)
/// - wrapped-seed and KDF fields become optional (NULL) for device-key rows.
fn migration_10_e2ee_local_v2(conn: &Connection) -> Result<(), AppError> {
    let has_mode: bool = conn
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('cloud_sync_e2ee_local') WHERE name = 'mode'",
            [],
            |row| row.get::<_, i32>(0),
        )
        .map(|c| c > 0)
        .unwrap_or(false);

    if !has_mode {
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS cloud_sync_e2ee_local_v2 (
                scope                 TEXT PRIMARY KEY CHECK (scope = 'global'),
                enrolled              INTEGER NOT NULL,
                key_version           INTEGER NOT NULL,
                wrapped_master_seed   TEXT,
                kdf_salt              BLOB,
                kdf_m_cost            INTEGER,
                kdf_t_cost            INTEGER,
                kdf_p_cost            INTEGER,
                updated_at_ms         INTEGER NOT NULL,
                mode                  TEXT NOT NULL DEFAULT 'passphrase',
                kcv                   BLOB,
                finalize_pending      INTEGER NOT NULL DEFAULT 0
            );

            INSERT INTO cloud_sync_e2ee_local_v2 (
                scope, enrolled, key_version, wrapped_master_seed,
                kdf_salt, kdf_m_cost, kdf_t_cost, kdf_p_cost, updated_at_ms,
                mode, kcv, finalize_pending
            )
            SELECT
                scope, enrolled, key_version, wrapped_master_seed,
                kdf_salt, kdf_m_cost, kdf_t_cost, kdf_p_cost, updated_at_ms,
                'passphrase', NULL, 0
            FROM cloud_sync_e2ee_local;

            DROP TABLE cloud_sync_e2ee_local;

            ALTER TABLE cloud_sync_e2ee_local_v2 RENAME TO cloud_sync_e2ee_local;
            "#,
        )
        .map_err(|e| AppError::Database(format!("migration 10 failed: {e}")))?;
    }
    Ok(())
}

fn migration_5_search_engine_tables(conn: &Connection) -> Result<(), AppError> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS search_items (
            id TEXT PRIMARY KEY,
            category TEXT NOT NULL,
            data TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS search_favorites (
            object_id TEXT PRIMARY KEY
        );",
    )
    .map_err(|e| AppError::Database(format!("Failed to create search engine tables: {e}")))?;

    Ok(())
}

fn migration_8_ai_credentials(conn: &Connection) -> Result<(), AppError> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS ai_credentials (
            credential_id TEXT PRIMARY KEY,
            ciphertext    TEXT NOT NULL,
            updated_at    INTEGER NOT NULL
        );",
    )
    .map_err(|e| AppError::Database(format!("Failed to create ai_credentials table: {e}")))?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every table `asyar_data.db` is expected to hold after a full ledger run.
    /// Sorted; compared as a whole so an accidental add or drop fails loudly.
    const EXPECTED_TABLES: &[&str] = &[
        "agents",
        "ai_credentials",
        "clipboard_items",
        "cloud_sync_cursor",
        "cloud_sync_e2ee_local",
        "cloud_sync_items_journal",
        "command_arg_defaults",
        "extension_cache",
        "extension_onboarding",
        "extension_preferences",
        "extension_state",
        "extension_storage",
        "extension_timers",
        "file_search_pinned",
        "file_search_selections",
        "item_aliases",
        "lan_allowed_hosts",
        "loopback_allowed_hosts",
        "mcp_audit",
        "mcp_permissions",
        "mcp_servers",
        "mcp_settings",
        "messages",
        "notes",
        "oauth_tokens",
        "query_history",
        "runs_history",
        "script_directories",
        "search_favorites",
        "search_items",
        "search_selections",
        "searchbar_accessory_state",
        "shell_trusted_binaries",
        "shortcuts",
        "snippets",
        "sticky_notes",
        "threads",
        "walkthrough_meta",
        "walkthrough_state",
    ];

    fn user_version(conn: &Connection) -> u32 {
        conn.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap() as u32
    }

    fn names_of(conn: &Connection, kind: &str) -> Vec<String> {
        let mut stmt = conn
            .prepare(
                "SELECT name FROM sqlite_master
                 WHERE type = ?1 AND name NOT LIKE 'sqlite_%'
                 ORDER BY name",
            )
            .unwrap();
        stmt.query_map([kind], |r| r.get::<_, String>(0))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    }

    /// Full `sqlite_master` fingerprint (tables *and* indexes, with their SQL),
    /// normalized so two databases built by different paths compare equal.
    fn schema_fingerprint(conn: &Connection) -> Vec<(String, String, String)> {
        let mut stmt = conn
            .prepare(
                "SELECT type, name, COALESCE(sql, '') FROM sqlite_master
                 WHERE name NOT LIKE 'sqlite_%'
                 ORDER BY type, name",
            )
            .unwrap();
        let mut rows: Vec<(String, String, String)> = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .unwrap()
            .map(Result::unwrap)
            .map(|(t, n, sql)| (t, n, sql.split_whitespace().collect::<Vec<_>>().join(" ")))
            .collect();
        rows.sort();
        rows
    }

    fn column_names(conn: &Connection, table: &str) -> Vec<String> {
        let mut stmt = conn
            .prepare(&format!("PRAGMA table_info({table})"))
            .unwrap();
        stmt.query_map([], |r| r.get::<_, String>(1))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    }

    #[test]
    fn fresh_db_gets_full_schema_and_latest_version() {
        let conn = Connection::open_in_memory().unwrap();

        run(&conn).unwrap();

        assert_eq!(names_of(&conn, "table"), EXPECTED_TABLES);
        assert_eq!(
            user_version(&conn),
            MIGRATIONS.last().unwrap().version,
            "fresh DB must land on the newest ledger version"
        );
    }

    #[test]
    fn version_two_db_adds_query_history_without_losing_existing_rows() {
        let conn = Connection::open_in_memory().unwrap();
        run_ledger(&conn, &MIGRATIONS[..2]).unwrap();
        assert_eq!(user_version(&conn), 2);
        assert!(!names_of(&conn, "table").contains(&"query_history".to_string()));

        conn.execute("INSERT INTO snippets (id, expansion, name, created_at) VALUES ('kept', 'text', 'Kept', 1.0)", [])
            .unwrap();

        run(&conn).unwrap();

        assert!(names_of(&conn, "table").contains(&"query_history".to_string()));
        assert!(crate::query_history::list(&conn).unwrap().is_empty());
        let name: String = conn
            .query_row("SELECT name FROM snippets WHERE id = 'kept'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(name, "Kept");
        assert_eq!(user_version(&conn), MIGRATIONS.last().unwrap().version);
    }

    #[test]
    fn version_three_db_adds_snippets_is_private_without_losing_existing_rows() {
        let conn = Connection::open_in_memory().unwrap();
        run_ledger(&conn, &MIGRATIONS[..3]).unwrap();
        assert_eq!(user_version(&conn), 3);

        // Simulate an existing v3 database where snippets table does not have is_private
        conn.execute_batch(
            "DROP INDEX IF EXISTS idx_snippets_is_private;
             CREATE TABLE snippets_backup AS SELECT id, keyword, expansion, name, created_at, pinned, redacted_kinds FROM snippets;
             DROP TABLE snippets;
             CREATE TABLE snippets (
                 id TEXT PRIMARY KEY,
                 keyword TEXT,
                 expansion TEXT NOT NULL,
                 name TEXT NOT NULL,
                 created_at REAL NOT NULL,
                 pinned INTEGER NOT NULL DEFAULT 0,
                 redacted_kinds TEXT
             );
             INSERT INTO snippets SELECT id, keyword, expansion, name, created_at, pinned, redacted_kinds FROM snippets_backup;
             DROP TABLE snippets_backup;",
        )
        .unwrap();

        conn.execute(
            "INSERT INTO snippets (id, expansion, name, created_at) VALUES ('s1', 'expansion_text', 'Snippet 1', 1.0)",
            [],
        )
        .unwrap();

        assert!(!column_names(&conn, "snippets").contains(&"is_private".to_string()));

        run(&conn).unwrap();

        assert_eq!(user_version(&conn), MIGRATIONS.last().unwrap().version);
        assert!(column_names(&conn, "snippets").contains(&"is_private".to_string()));

        let is_private: i32 = conn
            .query_row("SELECT is_private FROM snippets WHERE id = 's1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(is_private, 0, "default is_private must be 0");
    }

    #[test]
    fn version_five_db_adds_threads_is_pinned_without_losing_existing_rows() {
        let conn = Connection::open_in_memory().unwrap();
        run_ledger(&conn, &MIGRATIONS[..5]).unwrap();
        assert_eq!(user_version(&conn), 5);

        // Simulate a stamped install whose threads table predates is_pinned.
        conn.execute_batch(
            "DROP INDEX IF EXISTS idx_threads_pinned_updated;
             ALTER TABLE threads DROP COLUMN is_pinned;
             INSERT INTO agents (id, name, system_prompt, provider_id, model_id, created_at, updated_at)
                 VALUES ('a1', 'Agent', 'prompt', 'p', 'm', 1, 1);
             INSERT INTO threads (id, agent_id, title, created_at, updated_at)
                 VALUES ('t1', 'a1', NULL, 1, 1);",
        )
        .unwrap();
        assert!(!column_names(&conn, "threads").contains(&"is_pinned".to_string()));

        run(&conn).unwrap();

        assert_eq!(user_version(&conn), MIGRATIONS.last().unwrap().version);
        assert!(column_names(&conn, "threads").contains(&"is_pinned".to_string()));
        assert!(names_of(&conn, "index").contains(&"idx_threads_pinned_updated".to_string()));

        let is_pinned: i32 = conn
            .query_row("SELECT is_pinned FROM threads WHERE id = 't1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(is_pinned, 0, "default is_pinned must be 0");
    }

    #[test]
    fn version_eight_db_adds_thread_provider_override_as_null_for_existing_threads() {
        let conn = Connection::open_in_memory().unwrap();
        run_ledger(&conn, &MIGRATIONS[..8]).unwrap();
        assert_eq!(user_version(&conn), 8);
        // Simulate a stamped install whose threads table predates the override.
        conn.execute_batch(
            "ALTER TABLE threads DROP COLUMN provider_id;
             ALTER TABLE threads DROP COLUMN model_id;
             INSERT INTO agents (id, name, system_prompt, provider_id, model_id, created_at, updated_at)
                 VALUES ('a1', 'Agent', 'prompt', 'p', 'm', 1, 1);
             INSERT INTO threads (id, agent_id, title, created_at, updated_at)
                 VALUES ('t1', 'a1', 'kept', 1, 1);",
        )
        .unwrap();
        assert!(!column_names(&conn, "threads").contains(&"provider_id".to_string()));

        run(&conn).unwrap();

        assert_eq!(user_version(&conn), MIGRATIONS.last().unwrap().version);
        let columns = column_names(&conn, "threads");
        assert!(columns.contains(&"provider_id".to_string()));
        assert!(columns.contains(&"model_id".to_string()));
        let (title, provider, model): (String, Option<String>, Option<String>) = conn
            .query_row(
                "SELECT title, provider_id, model_id FROM threads WHERE id = 't1'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(title, "kept");
        assert_eq!(
            provider, None,
            "existing threads must keep following their agent"
        );
        assert_eq!(model, None);
    }

    #[test]
    fn stamped_db_without_quiet_success_gets_the_column_and_keeps_its_runs() {
        let conn = Connection::open_in_memory().unwrap();
        run_ledger(&conn, &MIGRATIONS[..10]).unwrap();
        assert_eq!(user_version(&conn), 10);
        // Simulate an install stamped past baseline whose runs_history predates
        // `quiet_success` — baseline's `init_table` never replays for it.
        conn.execute_batch(
            "ALTER TABLE runs_history DROP COLUMN quiet_success;
             INSERT INTO runs_history
                 (id, kind, label, status, started_at, cancellable)
                 VALUES ('r1', 'script', 'kept', 'success', 1, 0);",
        )
        .unwrap();
        assert!(!column_names(&conn, "runs_history").contains(&"quiet_success".to_string()));

        run(&conn).unwrap();

        assert_eq!(user_version(&conn), MIGRATIONS.last().unwrap().version);
        let quiet: i64 = conn
            .query_row(
                "SELECT quiet_success FROM runs_history WHERE id = 'r1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(quiet, 0, "existing runs must stay loud");
    }

    #[test]
    fn stamped_db_without_clipboard_custom_title_gets_the_column() {
        let conn = Connection::open_in_memory().unwrap();
        run_ledger(&conn, &MIGRATIONS[..11]).unwrap();
        assert_eq!(user_version(&conn), 11);
        // Simulate an install stamped past baseline whose clipboard_items predates
        // `custom_title` — baseline's `init_table` never replays for it.
        conn.execute_batch(
            "ALTER TABLE clipboard_items DROP COLUMN custom_title;
             INSERT INTO clipboard_items
                 (id, item_type, content, preview, created_at, favorite)
                 VALUES ('c1', 'text', 'enc_content', 'enc_preview', 1000.0, 0);",
        )
        .unwrap();
        assert!(!column_names(&conn, "clipboard_items").contains(&"custom_title".to_string()));

        run(&conn).unwrap();

        assert_eq!(user_version(&conn), MIGRATIONS.last().unwrap().version);
        assert!(column_names(&conn, "clipboard_items").contains(&"custom_title".to_string()));
    }

    #[test]
    fn version_four_db_adds_search_engine_tables_without_losing_existing_rows() {
        let conn = Connection::open_in_memory().unwrap();
        run_ledger(&conn, &MIGRATIONS[..4]).unwrap();
        assert_eq!(user_version(&conn), 4);
        assert!(!names_of(&conn, "table").contains(&"search_items".to_string()));
        assert!(!names_of(&conn, "table").contains(&"search_favorites".to_string()));

        run(&conn).unwrap();

        assert_eq!(user_version(&conn), MIGRATIONS.last().unwrap().version);
        assert!(names_of(&conn, "table").contains(&"search_items".to_string()));
        assert!(names_of(&conn, "table").contains(&"search_favorites".to_string()));
    }

    #[test]
    fn version_seven_db_adds_ai_credentials_without_losing_existing_rows() {
        let conn = Connection::open_in_memory().unwrap();
        run_ledger(&conn, &MIGRATIONS[..7]).unwrap();
        assert_eq!(user_version(&conn), 7);
        assert!(!names_of(&conn, "table").contains(&"ai_credentials".to_string()));

        conn.execute(
            "INSERT INTO snippets (id, expansion, name, created_at) VALUES ('s1', 'exp', 'Name', 1.0)",
            [],
        )
        .unwrap();

        run(&conn).unwrap();

        assert_eq!(user_version(&conn), MIGRATIONS.last().unwrap().version);
        assert!(names_of(&conn, "table").contains(&"ai_credentials".to_string()));
        let count: i64 = conn
            .query_row("SELECT count(*) FROM snippets WHERE id = 's1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(count, 1, "existing snippet row must be preserved");
    }

    #[test]
    fn version_seven_db_reaches_nine_with_credentials_table_and_thread_override_columns() {
        let conn = Connection::open_in_memory().unwrap();
        run_ledger(&conn, &MIGRATIONS[..7]).unwrap();
        assert_eq!(user_version(&conn), 7);
        // Simulate a stamped install whose threads table predates the override.
        conn.execute_batch(
            "ALTER TABLE threads DROP COLUMN provider_id;
             ALTER TABLE threads DROP COLUMN model_id;",
        )
        .unwrap();

        run(&conn).unwrap();

        assert_eq!(user_version(&conn), MIGRATIONS.last().unwrap().version);
        assert!(names_of(&conn, "table").contains(&"ai_credentials".to_string()));
        let columns = column_names(&conn, "threads");
        assert!(columns.contains(&"provider_id".to_string()));
        assert!(columns.contains(&"model_id".to_string()));
    }

    #[test]
    fn legacy_db_keeps_its_rows_and_gets_stamped() {
        let conn = Connection::open_in_memory().unwrap();

        // A pre-ledger install: populated schema, user_version still 0, and
        // missing the columns the per-module sniffs used to patch in.
        conn.execute_batch(
            "CREATE TABLE snippets (
                id TEXT PRIMARY KEY,
                keyword TEXT,
                expansion TEXT NOT NULL,
                name TEXT NOT NULL,
                created_at REAL NOT NULL,
                pinned INTEGER NOT NULL DEFAULT 0
            );
            CREATE TABLE clipboard_items (
                id TEXT PRIMARY KEY,
                item_type TEXT NOT NULL,
                content TEXT,
                preview TEXT,
                created_at REAL NOT NULL,
                favorite INTEGER NOT NULL DEFAULT 0,
                metadata TEXT
            );
            INSERT INTO snippets (id, keyword, expansion, name, created_at, pinned)
                VALUES ('s1', ':sig', 'ciphertext', 'Signature', 1.0, 0);
            INSERT INTO clipboard_items (id, item_type, content, preview, created_at, favorite)
                VALUES ('c1', 'text', 'ciphertext', 'prev', 2.0, 1);",
        )
        .unwrap();
        assert_eq!(user_version(&conn), 0);

        run(&conn).unwrap();

        let expansion: String = conn
            .query_row("SELECT expansion FROM snippets WHERE id = 's1'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(
            expansion, "ciphertext",
            "existing user data must survive the baseline migration untouched"
        );
        let clip: String = conn
            .query_row(
                "SELECT content FROM clipboard_items WHERE id = 'c1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(clip, "ciphertext");

        assert!(column_names(&conn, "snippets").contains(&"redacted_kinds".to_string()));
        assert!(column_names(&conn, "clipboard_items").contains(&"content_hash".to_string()));
        assert_eq!(names_of(&conn, "table"), EXPECTED_TABLES);
        assert_eq!(user_version(&conn), MIGRATIONS.last().unwrap().version);
    }

    #[test]
    fn run_twice_changes_nothing() {
        let conn = Connection::open_in_memory().unwrap();
        run(&conn).unwrap();
        let before = schema_fingerprint(&conn);
        let version_before = user_version(&conn);

        run(&conn).unwrap();

        assert_eq!(schema_fingerprint(&conn), before);
        assert_eq!(user_version(&conn), version_before);
    }

    #[test]
    fn ledger_versions_are_unique_ascending_and_gapless_from_one() {
        assert!(!MIGRATIONS.is_empty(), "ledger must not be empty");
        for (i, m) in MIGRATIONS.iter().enumerate() {
            assert_eq!(
                m.version,
                i as u32 + 1,
                "migration {:?} has version {} but must be {} — versions start at 1, \
                 ascend strictly, and leave no gaps",
                m.name,
                m.version,
                i + 1
            );
            assert!(!m.name.is_empty(), "migration {} needs a name", m.version);
        }
    }

    #[test]
    fn failing_migration_rolls_back_schema_and_version() {
        fn creates_probe(conn: &Connection) -> Result<(), AppError> {
            conn.execute_batch("CREATE TABLE ledger_probe (id INTEGER);")
                .map_err(|e| AppError::Database(e.to_string()))
        }
        fn creates_then_fails(conn: &Connection) -> Result<(), AppError> {
            conn.execute_batch("CREATE TABLE ledger_doomed (id INTEGER);")
                .map_err(|e| AppError::Database(e.to_string()))?;
            Err(AppError::Database("deliberate failure".into()))
        }

        let ledger = [
            Migration {
                version: 1,
                name: "probe",
                up: creates_probe,
            },
            Migration {
                version: 2,
                name: "doomed",
                up: creates_then_fails,
            },
        ];

        let conn = Connection::open_in_memory().unwrap();
        let err = run_ledger(&conn, &ledger).unwrap_err();
        assert!(matches!(err, AppError::Database(_)));

        assert_eq!(
            user_version(&conn),
            1,
            "the failed migration must not bump user_version past the last good step"
        );
        assert_eq!(
            names_of(&conn, "table"),
            vec!["ledger_probe".to_string()],
            "the failed migration's DDL must roll back, leaving earlier steps intact"
        );
    }

    /// The guard for the drift that existed before the ledger: `initialize()`
    /// created 27 `init_table`s while `create_test_store()` created 23, so tests
    /// ran against a schema production never had. `initialize()` needs a live
    /// `AppHandle`, but after the refactor its entire schema contribution is
    /// `migrations::run` — so driving that directly is the production path.
    #[test]
    fn both_bootstrap_paths_produce_identical_schemas() {
        let production = Connection::open_in_memory().unwrap();
        run(&production).unwrap();

        let test_store = crate::create_test_store();
        let guard = test_store.conn().unwrap();

        assert_eq!(
            schema_fingerprint(&guard),
            schema_fingerprint(&production),
            "create_test_store() and the production bootstrap must build the same schema"
        );
        assert_eq!(user_version(&guard), user_version(&production));
    }

    #[test]
    fn migration_10_preserves_existing_passphrase_row_and_allows_null_kdf() {
        let conn = Connection::open_in_memory().unwrap();
        // Migrate through version 9
        run_ledger(&conn, &MIGRATIONS[..9]).unwrap();
        assert_eq!(user_version(&conn), 9);

        // Insert a v1 passphrase row with NOT NULL constraints:
        conn.execute(
            r#"
            INSERT INTO cloud_sync_e2ee_local
              (scope, enrolled, key_version, wrapped_master_seed,
               kdf_salt, kdf_m_cost, kdf_t_cost, kdf_p_cost, updated_at_ms)
            VALUES ('global', 1, 3, 'enc:v1:testpass', X'01020304', 65536, 3, 1, 1700000000000)
            "#,
            [],
        )
        .unwrap();

        // Run remaining migrations (which applies migration 10):
        run(&conn).unwrap();
        assert_eq!(user_version(&conn), MIGRATIONS.last().unwrap().version);

        // Verify the existing row survived untouched:
        let state = crate::cloud_sync_e2ee_local::get(&conn).unwrap().unwrap();
        assert!(state.enrolled);
        assert_eq!(state.key_version, 3);
        assert_eq!(
            state.wrapped_master_seed.as_deref(),
            Some("enc:v1:testpass")
        );
        assert_eq!(state.kdf_salt.as_deref(), Some(&[1, 2, 3, 4][..]));
        assert_eq!(state.kdf_m_cost, Some(65536));
        assert_eq!(state.kdf_t_cost, Some(3));
        assert_eq!(state.kdf_p_cost, Some(1));
        assert_eq!(state.updated_at_ms, 1700000000000);
        assert_eq!(state.mode, "passphrase");
        assert_eq!(state.kcv, None);
        assert!(!state.finalize_pending);

        // Test device-key row insertion with NULL wrapped-seed/KDF fields:
        let device_key_state = crate::cloud_sync_e2ee_local::E2eeLocalState {
            enrolled: true,
            key_version: 4,
            wrapped_master_seed: None,
            kdf_salt: None,
            kdf_m_cost: None,
            kdf_t_cost: None,
            kdf_p_cost: None,
            updated_at_ms: 1700000001000,
            mode: "device-key".into(),
            kcv: Some(vec![0xAA; 32]),
            finalize_pending: true,
        };
        crate::cloud_sync_e2ee_local::upsert(&conn, &device_key_state).unwrap();
        let fetched = crate::cloud_sync_e2ee_local::get(&conn).unwrap().unwrap();
        assert_eq!(fetched, device_key_state);
    }
}
