pub mod commands;
pub mod extension_name;
pub mod file_search_inline;
pub mod file_search_path;
pub mod learning;
pub mod models;
pub mod ranker;

// Import necessary items
use crate::storage::DataStore;
use models::{Command, SearchResult, SearchableItem};
use rusqlite::params;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::sync::{Arc, RwLock};
use tauri::{AppHandle, Manager};

// Simplified state: A list of searchable items protected by a RwLock for concurrent reads
pub struct SearchState {
    pub items: RwLock<Vec<SearchableItem>>,
    favorites: RwLock<HashSet<String>>,
    /// Extension id → display name, refreshed on every command sync. Lets a
    /// query like "color picker" reach the commands of `org.asyar.color-picker`.
    /// Not persisted: the frontend re-sends it on every launch.
    extension_names: RwLock<HashMap<String, String>>,
    query_learning: RwLock<learning::SearchLearningCache>,
    pub data_store: Arc<DataStore>,
}

fn load_items_from_db(conn: &rusqlite::Connection) -> Result<Vec<SearchableItem>, SearchError> {
    let mut stmt = conn
        .prepare("SELECT data FROM search_items")
        .map_err(|e| SearchError::Other(format!("Failed to prepare query: {}", e)))?;

    let item_rows = stmt
        .query_map([], |row| {
            let data: String = row.get(0)?;
            Ok(data)
        })
        .map_err(|e| SearchError::Other(format!("Failed to query items: {}", e)))?;

    let items = item_rows
        .filter_map(|r| match r {
            Ok(data) => match serde_json::from_str::<SearchableItem>(&data) {
                Ok(item) => Some(item),
                Err(e) => {
                    log::warn!("Failed to deserialize item: {}", e);
                    None
                }
            },
            Err(e) => {
                log::warn!("Failed to read row: {}", e);
                None
            }
        })
        .collect();

    Ok(items)
}

fn load_favorites_from_db(conn: &rusqlite::Connection) -> Result<HashSet<String>, SearchError> {
    let mut stmt = conn
        .prepare("SELECT object_id FROM search_favorites")
        .map_err(|e| SearchError::Other(format!("Failed to prepare favorites query: {e}")))?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| SearchError::Other(format!("Failed to query favorites: {e}")))?;
    rows.collect::<Result<HashSet<_>, _>>()
        .map_err(|e| SearchError::Other(format!("Failed to read favorites: {e}")))
}

fn save_items_to_db(
    conn: &rusqlite::Connection,
    items: &[SearchableItem],
) -> Result<(), SearchError> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| SearchError::Other(format!("Failed to begin transaction: {}", e)))?;

    tx.execute("DELETE FROM search_items", [])
        .map_err(|e| SearchError::Other(format!("Failed to clear table: {}", e)))?;

    let mut stmt = tx
        .prepare("INSERT INTO search_items (id, category, data) VALUES (?1, ?2, ?3)")
        .map_err(|e| SearchError::Other(format!("Failed to prepare insert: {}", e)))?;

    for item in items {
        let id = item.id();
        let category = match item {
            SearchableItem::Application(_) => "application",
            SearchableItem::Command(_) => "command",
        };
        let data = serde_json::to_string(item).map_err(SearchError::Json)?;
        stmt.execute(params![id, category, data])
            .map_err(|e| SearchError::Other(format!("Failed to insert item {}: {}", id, e)))?;
    }

    drop(stmt);
    tx.commit()
        .map_err(|e| SearchError::Other(format!("Failed to commit transaction: {}", e)))?;

    log::info!("Successfully saved {} items to database.", items.len());
    Ok(())
}

fn migrate_json_to_db(
    app_data_dir: &std::path::Path,
    conn: &rusqlite::Connection,
) -> Result<(), SearchError> {
    let json_path = app_data_dir.join("search_data.json");
    if !json_path.exists() {
        return Ok(());
    }

    // Check if DB already has data (already migrated)
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM search_items", [], |row| row.get(0))
        .unwrap_or(0);
    if count > 0 {
        log::info!(
            "Database already contains {} items, skipping JSON migration.",
            count
        );
        return Ok(());
    }

    log::info!("Migrating search data from JSON to SQLite...");
    let file = fs::File::open(&json_path).map_err(SearchError::Io)?;
    let reader = std::io::BufReader::new(file);
    let items: Vec<SearchableItem> = serde_json::from_reader(reader).map_err(SearchError::Json)?;

    save_items_to_db(conn, &items)?;

    // Rename JSON file to indicate migration is done (don't delete — safer)
    let backup_path = app_data_dir.join("search_data.json.migrated");
    if let Err(e) = fs::rename(&json_path, &backup_path) {
        log::warn!("Failed to rename migrated JSON file: {}", e);
    } else {
        log::info!(
            "Migrated {} items from JSON to SQLite. Old file renamed to search_data.json.migrated",
            items.len()
        );
    }

    Ok(())
}

fn migrate_legacy_search_index_db(
    app_data_dir: &std::path::Path,
    conn: &rusqlite::Connection,
) -> Result<(), SearchError> {
    let legacy_path = app_data_dir.join("search_index.db");
    if !legacy_path.exists() {
        return Ok(());
    }

    let db_error = |e: rusqlite::Error| SearchError::Other(format!("Legacy search migration: {e}"));
    let legacy = rusqlite::Connection::open_with_flags(
        &legacy_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .map_err(db_error)?;
    let has_table = |name: &str| -> Result<bool, SearchError> {
        legacy
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
                [name],
                |r| r.get(0),
            )
            .map_err(db_error)
    };
    let mut items = Vec::new();
    if has_table("search_items")? {
        let mut stmt = legacy
            .prepare("SELECT data FROM search_items")
            .map_err(db_error)?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(db_error)?;
        for row in rows {
            items.push(
                serde_json::from_str::<SearchableItem>(&row.map_err(db_error)?)
                    .map_err(SearchError::Json)?,
            );
        }
    }
    let favorites = if has_table("search_favorites")? {
        load_favorites_from_db(&legacy)?
    } else {
        HashSet::new()
    };
    // Atomic, idempotent import preserves current entries and adds missing IDs.
    let tx = conn.unchecked_transaction().map_err(db_error)?;
    for item in &items {
        let category = match item {
            SearchableItem::Application(_) => "application",
            SearchableItem::Command(_) => "command",
        };
        tx.execute(
            "INSERT OR IGNORE INTO search_items (id, category, data) VALUES (?1, ?2, ?3)",
            params![
                item.id(),
                category,
                serde_json::to_string(item).map_err(SearchError::Json)?
            ],
        )
        .map_err(db_error)?;
        let present: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM search_items WHERE id=?1)",
                [item.id()],
                |r| r.get(0),
            )
            .map_err(db_error)?;
        if !present {
            return Err(SearchError::Other(
                "Legacy item import verification failed".into(),
            ));
        }
    }
    for favorite in &favorites {
        tx.execute(
            "INSERT OR IGNORE INTO search_favorites (object_id) VALUES (?1)",
            [favorite],
        )
        .map_err(db_error)?;
        let present: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM search_favorites WHERE object_id=?1)",
                [favorite],
                |r| r.get(0),
            )
            .map_err(db_error)?;
        if !present {
            return Err(SearchError::Other(
                "Legacy favorite import verification failed".into(),
            ));
        }
    }
    tx.commit().map_err(db_error)?;
    drop(legacy);

    // Snapshot the source, including any WAL data, into a new backup. Never
    // overwrite an older backup or remove the source after a failed snapshot.
    //
    // An earlier run can already have left a backup behind — killed between
    // this snapshot and the source removal below — and `VACUUM INTO` refuses to
    // write over an existing file. Take the next free name rather than failing:
    // returning `Err` here reached the Tauri setup hook, where a Rust panic
    // cannot unwind, so the app aborted on launch and every later launch hit
    // the same condition, leaving no way to recover.
    let migrated_path = next_free_backup_path(app_data_dir)?;
    let snapshot = rusqlite::Connection::open_with_flags(
        &legacy_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .map_err(db_error)?;
    snapshot
        .execute("VACUUM INTO ?1", [migrated_path.to_string_lossy().as_ref()])
        .map_err(db_error)?;
    drop(snapshot);
    fs::remove_file(&legacy_path).map_err(SearchError::Io)?;

    Ok(())
}

/// First unused `search_index.db.migrated[.N]` path, so retrying a migration
/// that was interrupted after its snapshot never overwrites that backup.
fn next_free_backup_path(
    app_data_dir: &std::path::Path,
) -> Result<std::path::PathBuf, SearchError> {
    let base = app_data_dir.join("search_index.db.migrated");
    if !base.exists() {
        return Ok(base);
    }
    for suffix in 2..=100u32 {
        let candidate = app_data_dir.join(format!("search_index.db.migrated.{suffix}"));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err(SearchError::Other(
        "Legacy search migration: exhausted backup file names".into(),
    ))
}

// Initialize the state by loading from SQLite (with JSON migration)
pub fn initialize_search_state<R: tauri::Runtime>(
    app_handle: &AppHandle<R>,
    data_store: std::sync::Arc<DataStore>,
) -> Result<SearchState, Box<dyn std::error::Error>> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .expect("Failed to get app data dir");

    // Ensure directory exists
    fs::create_dir_all(&app_data_dir)?;

    let conn = data_store.conn()?;

    // Legacy data migrations are best-effort. Both import into the live DB
    // idempotently and verify every row before retiring their source, so the
    // DB is correct whether or not they finish — and an unfinished migration
    // must never abort startup. This runs inside the Tauri setup hook, where a
    // Rust panic cannot unwind: propagating an error here aborted the process
    // on launch rather than surfacing a fault, so legacy housekeeping is logged
    // and skipped instead.
    if let Err(e) = migrate_legacy_search_index_db(&app_data_dir, &conn) {
        log::error!("Legacy search_index.db migration failed; continuing startup: {e}");
    }
    if let Err(e) = migrate_json_to_db(&app_data_dir, &conn) {
        log::error!("Legacy search_data.json migration failed; continuing startup: {e}");
    }

    // Load items into memory
    let items = load_items_from_db(&conn)?;
    let favorites = load_favorites_from_db(&conn)?;
    let now = learning::now_seconds();
    let _ = crate::storage::search_selections::gc_stale(&conn, now);
    let selection_rows = crate::storage::search_selections::load_all(&conn).unwrap_or_default();
    let query_learning = learning::SearchLearningCache::load(selection_rows);
    log::info!("Loaded {} items from database.", items.len());

    Ok(SearchState {
        items: RwLock::new(items),
        favorites: RwLock::new(favorites),
        extension_names: RwLock::new(HashMap::new()),
        query_learning: RwLock::new(query_learning),
        data_store,
    })
}

/// Single source of truth for resolving the launcher's managed `SearchState`.
///
/// `lib.rs::setup_app` registers `Arc<SearchState>` (so the same state can be
/// shared with the built-in tool suite without re-locking). Tauri's
/// `Manager::state::<T>()` is `TypeId`-keyed — `T = SearchState` and
/// `T = Arc<SearchState>` are different keys with no coercion. Routing every
/// lookup through this helper means a future re-wrap (e.g. `Mutex<...>`,
/// further indirection) is a one-file change rather than a 20-site sweep.
///
/// Panics if no managed state is registered — mirror of `app.state::<T>()`.
/// For non-panicking lookups (e.g. cleanup paths that may run before
/// registration), use [`try_managed_search_state`].
pub fn managed_search_state<'a, R: tauri::Runtime>(
    app: &'a impl Manager<R>,
) -> tauri::State<'a, std::sync::Arc<SearchState>> {
    app.state::<std::sync::Arc<SearchState>>()
}

/// Non-panicking variant of [`managed_search_state`]. Returns `None` when the
/// state isn't yet (or no longer) registered. Used by extension lifecycle
/// cleanup paths that may run after the search state has been dropped.
pub fn try_managed_search_state<'a, R: tauri::Runtime>(
    app: &'a impl Manager<R>,
) -> Option<tauri::State<'a, std::sync::Arc<SearchState>>> {
    app.try_state::<std::sync::Arc<SearchState>>()
}

// Updated Error type
#[derive(Debug, thiserror::Error)]
pub enum SearchError {
    #[error("Index lock poisoned")]
    LockError,
    #[error("JSON serialization/deserialization error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
    #[error("Item not found with ID: {0}")]
    #[allow(dead_code)]
    NotFound(String),
    #[error("Invalid item data: {0}")]
    Other(String),
    // Keep other generic errors if needed, remove Tantivy/Schema errors
}

impl crate::diagnostics::HasSeverity for SearchError {
    fn kind(&self) -> &'static str {
        match self {
            SearchError::LockError => "search_lock_poisoned",
            SearchError::Json(_) => "search_json_failure",
            SearchError::Io(_) => "search_io_failure",
            SearchError::NotFound(_) => "search_not_found",
            SearchError::Other(_) => "search_other",
        }
    }
    fn severity(&self) -> crate::diagnostics::Severity {
        match self {
            SearchError::LockError => crate::diagnostics::Severity::Fatal,
            SearchError::NotFound(_) => crate::diagnostics::Severity::Warning,
            _ => crate::diagnostics::Severity::Error,
        }
    }
    fn retryable(&self) -> bool {
        matches!(self, SearchError::Io(_))
    }
    fn context(&self) -> std::collections::HashMap<&'static str, String> {
        let mut ctx = std::collections::HashMap::new();
        if let SearchError::NotFound(s) = self {
            ctx.insert("target", s.clone());
        }
        if let SearchError::Other(s) = self {
            ctx.insert("detail", s.clone());
        }
        ctx
    }
}

impl serde::Serialize for SearchError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use crate::diagnostics::HasSeverity;
        use serde::ser::SerializeStruct;
        let mut state = s.serialize_struct("Diagnostic", 6)?;
        state.serialize_field("source", "rust")?;
        state.serialize_field("kind", self.kind())?;
        state.serialize_field("severity", &self.severity())?;
        state.serialize_field("retryable", &self.retryable())?;
        state.serialize_field("context", &self.context())?;
        state.serialize_field("developerDetail", &self.to_string())?;
        state.end()
    }
}

/// Computes a frecency score combining usage frequency with recency decay.
/// Formula: usage_count × e^(-λ × days_since_last_use), where λ = 0.1 (half-life ≈ 7 days).
///
/// - If `last_used_at` is None (legacy data), falls back to `usage_count as f32`
///   (decay = 1.0) to preserve backward compatibility.
/// - If `usage_count` is 0, always returns 0.0.
fn frecency_score(usage_count: u32, last_used_at: Option<u32>) -> f32 {
    if usage_count == 0 {
        return 0.0;
    }
    let decay = match last_used_at {
        None => 1.0_f32, // Legacy items: no decay applied, rank by raw count
        Some(ts) => {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs();
            let days_ago = now.saturating_sub(ts as u64) as f32 / 86_400.0;
            (-0.1_f32 * days_ago).exp()
        }
    };
    usage_count as f32 * decay
}

fn type_label_for(item: &SearchableItem) -> Option<String> {
    match item {
        SearchableItem::Command(cmd) => cmd.type_label.clone(),
        SearchableItem::Application(_) => None,
    }
}

fn has_arguments_for(item: &SearchableItem) -> bool {
    match item {
        SearchableItem::Command(cmd) => cmd.has_arguments,
        SearchableItem::Application(_) => false,
    }
}

fn description_for(item: &SearchableItem) -> Option<String> {
    match item {
        SearchableItem::Command(cmd) => cmd.subtitle.clone(),
        SearchableItem::Application(app) => {
            if crate::application::is_default_app_location(&app.path) {
                None
            } else {
                Some(crate::application::display_parent_dir(&app.path))
            }
        }
    }
}

/// How many commands found only through their extension's display name one
/// plain query may add on top of the title matches.
const EXTENSION_NAME_MATCH_LIMIT: usize = 20;

/// `true` when `token` (already lowercased) names the extension owning `cmd`:
/// by id, by the id's last dotted segment, by the command's type label, or by
/// the extension's display name.
fn command_in_scope(cmd: &Command, token: &str, names: &HashMap<String, String>) -> bool {
    let ext_lower = cmd.extension.to_lowercase();
    let last_part = cmd
        .extension
        .split('.')
        .next_back()
        .unwrap_or("")
        .to_lowercase();
    let type_label_match = cmd
        .type_label
        .as_ref()
        .map(|l| l.to_lowercase() == token || l.to_lowercase().starts_with(token))
        .unwrap_or(false);
    let display_name_match = names
        .get(&cmd.extension)
        .is_some_and(|name| extension_name::name_matches(name, token));
    ext_lower == token
        || ext_lower.starts_with(token)
        || last_part == token
        || last_part.starts_with(token)
        || type_label_match
        || display_name_match
}

/// A search row for an indexed command. Used for rows reached through the
/// extension's display name; `merged_search` assigns the real tier.
fn command_result(cmd: &Command, score: f32, favorites: &HashSet<String>) -> SearchResult {
    SearchResult {
        object_id: cmd.id.clone(),
        name: cmd.name.clone(),
        result_type: "command".to_string(),
        score,
        path: None,
        icon: cmd.resolved_icon(),
        extension_id: Some(cmd.extension.clone()),
        description: cmd.subtitle.clone(),
        type_label: cmd.type_label.clone(),
        has_arguments: cmd.has_arguments,
        favorite: favorites.contains(&cmd.id),
        style: None,
        alias: None,
        tier: ranker::Tier::FrecencyOnly as u8,
        is_running: false,
    }
}

/// Splits the text after `@` into (scope, subquery). The scope is the longest
/// leading run of words for which `names_an_extension` is true, so
/// `color picker pick` reads as scope `color picker`, subquery `pick`. With no
/// such run it falls back to "first word is the scope".
fn resolve_scope(raw_scope: &str, names_an_extension: impl Fn(&str) -> bool) -> (String, String) {
    let words: Vec<&str> = raw_scope.split_whitespace().collect();
    for take in (1..=words.len()).rev() {
        let scope = words[..take].join(" ").to_lowercase();
        if names_an_extension(&scope) {
            return (scope, words[take..].join(" "));
        }
    }
    match words.split_first() {
        Some((first, rest)) => (first.to_lowercase(), rest.join(" ")),
        None => (String::new(), String::new()),
    }
}

impl SearchState {
    /// Construct a fresh, isolated SearchState backed by an in-memory SQLite
    /// database. Intended for unit tests that need a real SearchState without
    /// a full Tauri app setup.
    #[cfg(test)]
    pub fn new_for_test() -> Self {
        let store = std::sync::Arc::new(crate::storage::create_test_store());
        Self {
            items: RwLock::new(vec![]),
            favorites: RwLock::new(HashSet::new()),
            extension_names: RwLock::new(HashMap::new()),
            query_learning: RwLock::new(learning::SearchLearningCache::new()),
            data_store: store,
        }
    }

    /// Replace the extension id → display name map (see `extension_names`).
    pub fn set_extension_names(&self, names: HashMap<String, String>) {
        if let Ok(mut guard) = self.extension_names.write() {
            *guard = names;
        }
    }

    pub fn save_items_to_db(&self) -> Result<(), SearchError> {
        let items_guard = self.items.read().map_err(|_| SearchError::LockError)?;
        let conn = self
            .data_store
            .conn()
            .map_err(|e| SearchError::Other(e.to_string()))?;
        save_items_to_db(&conn, &items_guard)
    }

    pub fn batch_index(&self, items: Vec<SearchableItem>) -> Result<(), SearchError> {
        let mut guard = self.items.write().map_err(|_| SearchError::LockError)?;
        for item in items {
            let id = item.id().to_string();
            guard.retain(|e| e.id() != id);
            guard.push(item);
        }
        drop(guard);
        self.save_items_to_db()
    }

    pub fn index_one(&self, item: SearchableItem) -> Result<(), SearchError> {
        let id = match &item {
            SearchableItem::Application(app) => {
                if app.id.is_empty() || !app.id.starts_with("app_") {
                    return Err(SearchError::Other("Application ID is invalid".to_string()));
                }
                app.id.clone()
            }
            SearchableItem::Command(cmd) => {
                if cmd.id.is_empty() || !cmd.id.starts_with("cmd_") {
                    return Err(SearchError::Other("Command ID is invalid".to_string()));
                }
                cmd.id.clone()
            }
        };
        let mut guard = self.items.write().map_err(|_| SearchError::LockError)?;
        guard.retain(|e| e.id() != id);
        guard.push(item);
        drop(guard);
        self.save_items_to_db()
    }

    pub fn search(&self, query: &str) -> Result<Vec<SearchResult>, SearchError> {
        let trimmed = query.trim();
        let guard = self.items.read().map_err(|_| SearchError::LockError)?;
        let favorites = self.favorites.read().map_err(|_| SearchError::LockError)?;
        let limit = 20;
        let mut results: Vec<SearchResult> = Vec::new();

        if let Some(stripped) = trimmed.strip_prefix('@') {
            let raw_scope = stripped.trim_start();
            if raw_scope.is_empty() {
                let mut sorted: Vec<&SearchableItem> = guard
                    .iter()
                    .filter(|item| matches!(item, SearchableItem::Command(_)))
                    .collect();
                sorted.sort_unstable_by(|a, b| {
                    let score_a = frecency_score(a.usage_count(), a.last_used_at());
                    let score_b = frecency_score(b.usage_count(), b.last_used_at());
                    score_b
                        .partial_cmp(&score_a)
                        .unwrap_or(std::cmp::Ordering::Equal)
                        .then_with(|| a.get_name().cmp(b.get_name()))
                });

                for item in sorted.into_iter().take(limit) {
                    results.push(SearchResult {
                        object_id: item.id().to_string(),
                        name: item.get_name().to_string(),
                        result_type: item.get_type_str().to_string(),
                        score: frecency_score(item.usage_count(), item.last_used_at()),
                        path: None,
                        icon: item.resolved_icon(),
                        extension_id: match item {
                            SearchableItem::Application(_) => None,
                            SearchableItem::Command(cmd) => Some(cmd.extension.clone()),
                        },
                        description: description_for(item),
                        type_label: type_label_for(item),
                        has_arguments: has_arguments_for(item),
                        favorite: favorites.contains(item.id()),
                        style: None,
                        alias: None,
                        tier: ranker::Tier::ExactTitle as u8,
                        is_running: false,
                    });
                }
                return Ok(results);
            }

            let names = self
                .extension_names
                .read()
                .map_err(|_| SearchError::LockError)?;

            let ext_matches = |cmd: &Command, token: &str| command_in_scope(cmd, token, &names);

            // The scope may be several words ("@color picker pick"): take the
            // longest leading run of words that names an extension, and treat
            // the rest as the subquery.
            let (first_word, subquery) = resolve_scope(raw_scope, |token| {
                guard.iter().any(|item| match item {
                    SearchableItem::Command(cmd) => ext_matches(cmd, token),
                    SearchableItem::Application(_) => false,
                })
            });
            let subquery = subquery.as_str();
            let exact = extension_name::exact_scope_ids(&first_word, &names);
            let in_scope = |cmd: &Command| match &exact {
                Some(ids) => ids.contains(cmd.extension.as_str()),
                None => ext_matches(cmd, &first_word),
            };

            let has_extension_match = !first_word.is_empty()
                && guard.iter().any(|item| match item {
                    SearchableItem::Command(cmd) => in_scope(cmd),
                    SearchableItem::Application(_) => false,
                });

            let mut matcher = asyar_search::fuzzy_matcher();

            if has_extension_match && !subquery.is_empty() {
                let matching_items: Vec<&SearchableItem> = guard
                    .iter()
                    .filter(|item| match item {
                        SearchableItem::Command(cmd) => in_scope(cmd),
                        SearchableItem::Application(_) => false,
                    })
                    .collect();

                let mut scored: Vec<(i64, f32, &SearchableItem)> = matching_items
                    .iter()
                    .filter_map(|item| {
                        item.search_names()
                            .iter()
                            .filter_map(|name| matcher.fuzzy_match(name, subquery))
                            .max()
                            .map(|score| {
                                (
                                    score,
                                    frecency_score(item.usage_count(), item.last_used_at()),
                                    *item,
                                )
                            })
                    })
                    .collect();

                scored.sort_unstable_by(|a, b| {
                    b.0.cmp(&a.0)
                        .then_with(|| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal))
                });

                let mut seen = HashSet::new();
                for (score, _, item) in scored.into_iter().take(limit) {
                    if seen.insert(item.id().to_string()) {
                        results.push(SearchResult {
                            object_id: item.id().to_string(),
                            name: item.get_name().to_string(),
                            result_type: item.get_type_str().to_string(),
                            score: score as f32,
                            path: None,
                            icon: item.resolved_icon(),
                            extension_id: match item {
                                SearchableItem::Application(_) => None,
                                SearchableItem::Command(cmd) => Some(cmd.extension.clone()),
                            },
                            description: description_for(item),
                            type_label: type_label_for(item),
                            has_arguments: has_arguments_for(item),
                            favorite: favorites.contains(item.id()),
                            style: None,
                            alias: None,
                            tier: ranker::Tier::ExactTitle as u8,
                            is_running: false,
                        });
                    }
                }
            } else if has_extension_match && subquery.is_empty() {
                let mut matching_items: Vec<&SearchableItem> = guard
                    .iter()
                    .filter(|item| match item {
                        // A command named like a loose scope joins it; under an
                        // exact name, only that extension's commands do.
                        SearchableItem::Command(cmd) => {
                            in_scope(cmd)
                                || (exact.is_none()
                                    && item.search_names().iter().any(|name| {
                                        matcher.fuzzy_match(name, &first_word).is_some()
                                    }))
                        }
                        SearchableItem::Application(_) => false,
                    })
                    .collect();

                matching_items.sort_unstable_by(|a, b| {
                    let score_a = frecency_score(a.usage_count(), a.last_used_at());
                    let score_b = frecency_score(b.usage_count(), b.last_used_at());
                    score_b
                        .partial_cmp(&score_a)
                        .unwrap_or(std::cmp::Ordering::Equal)
                        .then_with(|| a.get_name().cmp(b.get_name()))
                });

                let mut seen = HashSet::new();
                for item in matching_items.into_iter().take(limit) {
                    if seen.insert(item.id().to_string()) {
                        results.push(SearchResult {
                            object_id: item.id().to_string(),
                            name: item.get_name().to_string(),
                            result_type: item.get_type_str().to_string(),
                            score: frecency_score(item.usage_count(), item.last_used_at()),
                            path: None,
                            icon: item.resolved_icon(),
                            extension_id: match item {
                                SearchableItem::Application(_) => None,
                                SearchableItem::Command(cmd) => Some(cmd.extension.clone()),
                            },
                            description: description_for(item),
                            type_label: type_label_for(item),
                            has_arguments: has_arguments_for(item),
                            favorite: favorites.contains(item.id()),
                            style: None,
                            alias: None,
                            tier: ranker::Tier::ExactTitle as u8,
                            is_running: false,
                        });
                    }
                }
            } else {
                // Direct command query: @caff, @sleep, @empty trash, etc.
                let mut scored: Vec<(i64, f32, &SearchableItem)> = guard
                    .iter()
                    .filter(|item| matches!(item, SearchableItem::Command(_)))
                    .filter_map(|item| {
                        let best_fuzzy = item
                            .search_names()
                            .iter()
                            .filter_map(|name| matcher.fuzzy_match(name, raw_scope))
                            .max();
                        let ext_match = match item {
                            SearchableItem::Command(cmd) => {
                                if ext_matches(cmd, raw_scope) {
                                    Some(50)
                                } else {
                                    None
                                }
                            }
                            _ => None,
                        };
                        let score = match (best_fuzzy, ext_match) {
                            (Some(f), Some(e)) => Some(std::cmp::max(f, e)),
                            (Some(f), None) => Some(f),
                            (None, Some(e)) => Some(e),
                            (None, None) => None,
                        };
                        score.map(|s| {
                            (
                                s,
                                frecency_score(item.usage_count(), item.last_used_at()),
                                item,
                            )
                        })
                    })
                    .collect();

                scored.sort_unstable_by(|a, b| {
                    b.0.cmp(&a.0)
                        .then_with(|| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal))
                });

                let mut seen = HashSet::new();
                for (score, _, item) in scored.into_iter().take(limit) {
                    if seen.insert(item.id().to_string()) {
                        results.push(SearchResult {
                            object_id: item.id().to_string(),
                            name: item.get_name().to_string(),
                            result_type: item.get_type_str().to_string(),
                            score: score as f32,
                            path: None,
                            icon: item.resolved_icon(),
                            extension_id: match item {
                                SearchableItem::Application(_) => None,
                                SearchableItem::Command(cmd) => Some(cmd.extension.clone()),
                            },
                            description: description_for(item),
                            type_label: type_label_for(item),
                            has_arguments: has_arguments_for(item),
                            favorite: favorites.contains(item.id()),
                            style: None,
                            alias: None,
                            tier: ranker::Tier::ExactTitle as u8,
                            is_running: false,
                        });
                    }
                }
            }
            return Ok(results);
        }

        if trimmed.is_empty() {
            let mut sorted: Vec<&SearchableItem> = guard.iter().collect();
            sorted.sort_unstable_by(|a, b| {
                let score_a = frecency_score(a.usage_count(), a.last_used_at());
                let score_b = frecency_score(b.usage_count(), b.last_used_at());
                favorites
                    .contains(b.id())
                    .cmp(&favorites.contains(a.id()))
                    .then_with(|| {
                        score_b
                            .partial_cmp(&score_a)
                            .unwrap_or(std::cmp::Ordering::Equal)
                    })
                    .then_with(|| a.get_name().cmp(b.get_name()))
            });
            for item in sorted.into_iter().take(limit) {
                results.push(SearchResult {
                    object_id: item.id().to_string(),
                    name: item.get_name().to_string(),
                    result_type: item.get_type_str().to_string(),
                    score: frecency_score(item.usage_count(), item.last_used_at()),
                    path: match item {
                        SearchableItem::Application(app) => Some(app.path.clone()),
                        SearchableItem::Command(_) => None,
                    },
                    icon: item.resolved_icon(),
                    extension_id: match item {
                        SearchableItem::Application(_) => None,
                        SearchableItem::Command(cmd) => Some(cmd.extension.clone()),
                    },
                    description: description_for(item),
                    type_label: type_label_for(item),
                    has_arguments: has_arguments_for(item),
                    favorite: favorites.contains(item.id()),
                    style: None,
                    alias: None,
                    // Untiered: this is the raw frecency/skim search, not the
                    // classify pass merged_search runs. Frecency-only is the
                    // honest placeholder for "not tier-ranked".
                    tier: ranker::Tier::FrecencyOnly as u8,
                    is_running: false,
                });
            }
        } else {
            let trimmed_lower = trimmed.to_lowercase();
            let mut matcher = asyar_search::fuzzy_matcher();
            let mut scored: Vec<(u8, i64, f32, &SearchableItem)> = guard
                .iter()
                .filter_map(|item| {
                    // Score every name the item answers to and keep the best
                    // hit, so a localized macOS app stays reachable under the
                    // name it carries on disk. See `SearchableItem::search_names`.
                    // Also prioritize exact (0) and prefix (1) matches before
                    // applying `limit` so score ties cannot evict exact apps.
                    item.search_names()
                        .iter()
                        .filter_map(|name| {
                            let score = matcher.fuzzy_match(name, trimmed)?;
                            let name_lower = name.to_lowercase();
                            let match_rank = if name_lower == trimmed_lower {
                                0
                            } else if name_lower.starts_with(&trimmed_lower) {
                                1
                            } else {
                                2
                            };
                            Some((match_rank, score))
                        })
                        .min_by(|a, b| a.0.cmp(&b.0).then_with(|| b.1.cmp(&a.1)))
                        .map(|(match_rank, score)| {
                            (
                                match_rank,
                                score,
                                frecency_score(item.usage_count(), item.last_used_at()),
                                item,
                            )
                        })
                })
                .collect();
            scored.sort_unstable_by(|a, b| {
                a.0.cmp(&b.0)
                    .then_with(|| b.1.cmp(&a.1))
                    .then_with(|| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal))
            });

            let mut seen = HashSet::new();
            for (_, score, _, item) in scored.into_iter().take(limit) {
                if seen.insert(item.id().to_string()) {
                    results.push(SearchResult {
                        object_id: item.id().to_string(),
                        name: item.get_name().to_string(),
                        result_type: item.get_type_str().to_string(),
                        score: score as f32,
                        path: match item {
                            SearchableItem::Application(app) => Some(app.path.clone()),
                            SearchableItem::Command(_) => None,
                        },
                        icon: item.resolved_icon(),
                        extension_id: match item {
                            SearchableItem::Application(_) => None,
                            SearchableItem::Command(cmd) => Some(cmd.extension.clone()),
                        },
                        description: description_for(item),
                        type_label: type_label_for(item),
                        has_arguments: has_arguments_for(item),
                        favorite: favorites.contains(item.id()),
                        style: None,
                        alias: None,
                        // Untiered: see comment on the empty-query branch above.
                        tier: ranker::Tier::FrecencyOnly as u8,
                        is_running: false,
                    });
                }
            }

            // Commands reachable only through their extension's display name
            // ("coffee" → every Coffee command). Appended after the title hits
            // and capped separately so a crowd of title matches cannot push
            // them out; merged_search then ranks them below title matches.
            let names = self
                .extension_names
                .read()
                .map_err(|_| SearchError::LockError)?;
            let mut by_name: Vec<&Command> = guard
                .iter()
                .filter_map(|item| match item {
                    SearchableItem::Command(cmd)
                        if names
                            .get(&cmd.extension)
                            .is_some_and(|name| extension_name::name_matches(name, trimmed)) =>
                    {
                        Some(cmd)
                    }
                    _ => None,
                })
                .collect();
            by_name.sort_unstable_by(|a, b| {
                let score_a = frecency_score(a.usage_count, a.last_used_at);
                let score_b = frecency_score(b.usage_count, b.last_used_at);
                score_b
                    .partial_cmp(&score_a)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| a.name.cmp(&b.name))
            });
            let present: HashSet<String> = results.iter().map(|r| r.object_id.clone()).collect();
            for cmd in by_name
                .into_iter()
                .filter(|cmd| !present.contains(&cmd.id))
                .take(EXTENSION_NAME_MATCH_LIMIT)
            {
                // Below any real fuzzy hit; merged_search re-tiers it.
                results.push(command_result(cmd, 0.0, &favorites));
            }

            // "Extension name + command words" (`color picker pick`): the
            // commands of the named extension whose titles match the words.
            if let Some(split) = extension_name::split_extension_query(trimmed, &names) {
                let present: HashSet<String> =
                    results.iter().map(|r| r.object_id.clone()).collect();
                let mut by_words: Vec<(i64, &Command)> = guard
                    .iter()
                    .filter_map(|item| match item {
                        SearchableItem::Command(cmd)
                            if split.extension_ids.contains(&cmd.extension)
                                && !present.contains(&cmd.id) =>
                        {
                            matcher
                                .fuzzy_match(&cmd.name, &split.command_query)
                                .map(|score| (score, cmd))
                        }
                        _ => None,
                    })
                    .collect();
                by_words.sort_unstable_by(|a, b| {
                    let frecency_a = frecency_score(a.1.usage_count, a.1.last_used_at);
                    let frecency_b = frecency_score(b.1.usage_count, b.1.last_used_at);
                    b.0.cmp(&a.0)
                        .then_with(|| {
                            frecency_b
                                .partial_cmp(&frecency_a)
                                .unwrap_or(std::cmp::Ordering::Equal)
                        })
                        .then_with(|| a.1.name.cmp(&b.1.name))
                });
                for (score, cmd) in by_words.into_iter().take(EXTENSION_NAME_MATCH_LIMIT) {
                    results.push(command_result(cmd, score as f32, &favorites));
                }
            }
        }
        Ok(results)
    }

    pub fn record_usage(&self, object_id: &str) -> Result<(), SearchError> {
        self.record_usage_with_query(object_id, None)
    }

    pub fn record_usage_with_query(
        &self,
        object_id: &str,
        query: Option<&str>,
    ) -> Result<(), SearchError> {
        let now_ts = learning::now_seconds();
        let now_u32 = now_ts as u32;

        let mut found = false;
        let mut guard = self.items.write().map_err(|_| SearchError::LockError)?;
        for item in guard.iter_mut() {
            if item.id() == object_id {
                match item {
                    SearchableItem::Application(app) => {
                        app.usage_count += 1;
                        app.last_used_at = Some(now_u32);
                    }
                    SearchableItem::Command(cmd) => {
                        cmd.usage_count += 1;
                        cmd.last_used_at = Some(now_u32);
                    }
                }
                found = true;
                break;
            }
        }
        drop(guard);

        if found {
            if let Some(q) = query.map(str::trim).filter(|q| !q.is_empty()) {
                let conn = self
                    .data_store
                    .conn()
                    .map_err(|e| SearchError::Other(e.to_string()))?;
                if let Err(e) =
                    crate::storage::search_selections::record_selection(&conn, q, object_id, now_ts)
                {
                    log::warn!("Failed to persist search selection for '{object_id}': {e}");
                } else if let Ok(mut cache) = self.query_learning.write() {
                    cache.record_selection(q, object_id, now_ts);
                }
            }
        }
        // NOTE: No self.save() here — usage counts are flushed when launcher hides
        Ok(())
    }

    /// Clear an item's global frecency history and all per-query learned selections.
    pub fn reset_ranking(&self, object_id: &str) -> Result<bool, SearchError> {
        let mut found = false;
        let mut guard = self.items.write().map_err(|_| SearchError::LockError)?;
        for item in guard.iter_mut() {
            if item.id() == object_id {
                match item {
                    SearchableItem::Application(app) => {
                        app.usage_count = 0;
                        app.last_used_at = None;
                    }
                    SearchableItem::Command(cmd) => {
                        cmd.usage_count = 0;
                        cmd.last_used_at = None;
                    }
                }
                found = true;
                break;
            }
        }
        drop(guard);

        if found {
            self.save_items_to_db()?;
        }

        let conn = self
            .data_store
            .conn()
            .map_err(|e| SearchError::Other(e.to_string()))?;
        let deleted_rows = crate::storage::search_selections::delete_for_object(&conn, object_id)
            .map_err(|e| {
            SearchError::Other(format!("Failed to reset search selections: {e}"))
        })?;
        drop(conn);

        let removed_from_cache = self
            .query_learning
            .write()
            .map_err(|_| SearchError::LockError)?
            .remove_object(object_id);

        Ok(found || deleted_rows > 0 || removed_from_cache)
    }

    pub fn set_favorite(&self, object_id: &str, favorite: bool) -> Result<bool, SearchError> {
        let found = self
            .items
            .read()
            .map_err(|_| SearchError::LockError)?
            .iter()
            .any(|item| item.id() == object_id);
        if !found {
            return Ok(false);
        }
        let conn = self
            .data_store
            .conn()
            .map_err(|e| SearchError::Other(e.to_string()))?;
        if favorite {
            conn.execute(
                "INSERT OR IGNORE INTO search_favorites (object_id) VALUES (?1)",
                [object_id],
            )
        } else {
            conn.execute(
                "DELETE FROM search_favorites WHERE object_id = ?1",
                [object_id],
            )
        }
        .map_err(|e| SearchError::Other(format!("Failed to update favorite: {e}")))?;
        drop(conn);
        let mut favorites = self.favorites.write().map_err(|_| SearchError::LockError)?;
        if favorite {
            favorites.insert(object_id.to_string());
        } else {
            favorites.remove(object_id);
        }
        Ok(found)
    }

    pub fn favorite_count(&self) -> Result<u32, SearchError> {
        let favorites = self.favorites.read().map_err(|_| SearchError::LockError)?;
        Ok(favorites.len().try_into().unwrap_or(u32::MAX))
    }

    /// Update the subtitle of a command in the search index.
    /// Persists the change to SQLite immediately.
    pub fn update_command_subtitle(
        &self,
        command_id: &str,
        subtitle: Option<String>,
    ) -> Result<(), SearchError> {
        if !command_id.starts_with("cmd_") {
            return Err(SearchError::Other(format!(
                "Invalid command ID for subtitle update: {}",
                command_id
            )));
        }
        let mut guard = self.items.write().map_err(|_| SearchError::LockError)?;
        let found = guard.iter_mut().any(|item| {
            if let SearchableItem::Command(cmd) = item {
                if cmd.id == command_id {
                    cmd.subtitle = subtitle.clone();
                    return true;
                }
            }
            false
        });
        drop(guard);
        if !found {
            return Err(SearchError::NotFound(command_id.to_string()));
        }
        self.save_items_to_db()
    }

    pub fn all_ids(&self) -> Result<HashSet<String>, SearchError> {
        let guard = self.items.read().map_err(|_| SearchError::LockError)?;
        Ok(guard.iter().map(|item| item.id().to_string()).collect())
    }

    /// Resolve a searchable item id (application id or `cmd_<extId>_<cmdId>`
    /// command id) to its human display title. Returns `None` when no indexed
    /// item carries that id, or when the index lock is poisoned. Used by the
    /// usage-stats command to label raw ids with friendly names.
    pub fn display_title(&self, id: &str) -> Option<String> {
        let guard = self.items.read().ok()?;
        guard
            .iter()
            .find(|item| item.id() == id)
            .map(|item| item.get_name().to_string())
    }

    /// Build the canonical search-index id for a dynamic command.
    /// Format `cmd_<extensionId>_dyn_<dynamicId>` — the `_dyn_` infix
    /// is what the TS-side resolver pattern-matches to fast-path
    /// dynamic-command lookups without scanning the manifest.
    pub fn dynamic_object_id(extension_id: &str, dynamic_id: &str) -> String {
        format!("cmd_{extension_id}_dyn_{dynamic_id}")
    }

    /// Replace the full set of dynamic commands for an extension.
    /// `regs` is the new authoritative list; the caller must validate
    /// each registration's argument schema before calling this method.
    ///
    /// Computes the diff against the current dynamic commands for the
    /// extension (identified by the `_dyn_` infix), removes stale items,
    /// and indexes new/kept items. Manifest commands for the same
    /// extension are untouched.
    pub fn replace_dynamic_commands(
        &self,
        extension_id: &str,
        regs: &[crate::extensions::dynamic_commands::RegisteredCommand],
    ) -> Result<(), SearchError> {
        let prefix = format!("cmd_{extension_id}_dyn_");
        let new_ids: HashSet<String> = regs
            .iter()
            .map(|r| Self::dynamic_object_id(extension_id, &r.id))
            .collect();

        // Snapshot existing dynamic ids for this extension under the lock,
        // then drop it before re-acquiring write lock via index_one.
        let prev_ids: Vec<String> = {
            let guard = self.items.read().map_err(|_| SearchError::LockError)?;
            guard
                .iter()
                .filter_map(|item| {
                    let id = item.id();
                    if id.starts_with(&prefix) {
                        Some(id.to_string())
                    } else {
                        None
                    }
                })
                .collect()
        };

        // Remove stale dynamic items.
        for id in prev_ids.iter().filter(|id| !new_ids.contains(*id)) {
            self.delete(id)?;
        }

        // Index added + kept. `index_one` overwrites by id, so kept entries
        // get a fresh copy with the latest name/icon/description from regs.
        for reg in regs {
            let object_id = Self::dynamic_object_id(extension_id, &reg.id);
            let cmd = models::Command {
                id: object_id,
                name: reg.name.clone(),
                extension: extension_id.to_string(),
                trigger: reg.name.to_lowercase(),
                command_type: "command".to_string(),
                usage_count: 0,
                icon: reg.icon.clone().map(Into::into),
                last_used_at: None,
                subtitle: reg.description.clone(),
                type_label: reg.type_label.clone(),
                has_arguments: !reg.arguments.is_empty(),
                is_dynamic: true,
            };
            self.index_one(SearchableItem::Command(cmd))?;
        }

        Ok(())
    }

    pub fn delete(&self, object_id: &str) -> Result<(), SearchError> {
        let mut guard = self.items.write().map_err(|_| SearchError::LockError)?;
        let before = guard.len();
        guard.retain(|item| item.id() != object_id);
        let deleted = guard.len() < before;
        drop(guard);
        if deleted {
            if let Ok(conn) = self.data_store.conn() {
                let _ = crate::storage::search_selections::delete_for_object(&conn, object_id);
            }
            if let Ok(mut cache) = self.query_learning.write() {
                cache.remove_object(object_id);
            }
            self.save_items_to_db()?;
        }
        Ok(())
    }

    pub fn reset(&self, icon_cache_dir: Option<std::path::PathBuf>) -> Result<(), SearchError> {
        let mut guard = self.items.write().map_err(|_| SearchError::LockError)?;
        guard.clear();
        drop(guard);
        self.favorites
            .write()
            .map_err(|_| SearchError::LockError)?
            .clear();
        self.query_learning
            .write()
            .map_err(|_| SearchError::LockError)?
            .clear();
        let conn = self
            .data_store
            .conn()
            .map_err(|e| SearchError::Other(e.to_string()))?;
        conn.execute("DELETE FROM search_favorites", [])
            .map_err(|e| SearchError::Other(format!("Failed to reset favorites: {e}")))?;
        let _ = crate::storage::search_selections::clear_all(&conn);
        drop(conn);
        self.save_items_to_db()?;
        if let Some(cache) = icon_cache_dir {
            if cache.exists() {
                let _ = std::fs::remove_dir_all(cache);
            }
        }
        Ok(())
    }

    /// Performs a unified search: runs fuzzy search on indexed items, merges with
    /// externally-provided extension results, classifies every result into a tier
    /// (exact title > prefix > title fuzzy > subtitle/keyword > frecency-only),
    /// sorts lexicographically by (tier, -frecency, -fuzzy_score, name_lower),
    /// deduplicates, filters out disabled applications, and backfills with
    /// top-usage items when fewer than `min_results` matched items exist.
    ///
    /// `disabled_object_ids` are application object ids the user has toggled
    /// off in Settings → Applications. They stay indexed (so re-enabling is
    /// instant) but are hidden here, before backfill/truncate, so a disabled
    /// app never silently occupies a results slot that an enabled item could
    /// have filled.
    ///
    /// The `score` field on returned `SearchResult` is for display/browser-fallback
    /// compatibility only. The Tauri path's order is determined by the tier ranker,
    /// not `score`.
    pub fn merged_search(
        &self,
        query: &str,
        external_results: Vec<models::ExternalSearchResult>,
        min_results: usize,
        disabled_object_ids: &[String],
    ) -> Result<Vec<models::SearchResult>, SearchError> {
        self.merged_search_filtered(
            query,
            external_results,
            min_results,
            disabled_object_ids,
            &[],
        )
    }

    pub fn merged_search_filtered(
        &self,
        query: &str,
        external_results: Vec<models::ExternalSearchResult>,
        min_results: usize,
        disabled_object_ids: &[String],
        disabled_extension_ids: &[String],
    ) -> Result<Vec<models::SearchResult>, SearchError> {
        let skim_max: f32 = 100_000.0;
        let limit: usize = 20;
        let is_disabled_app = |r: &models::SearchResult| -> bool {
            r.result_type == "application"
                && disabled_object_ids.iter().any(|id| id == &r.object_id)
        };
        let is_disabled_extension = |r: &models::SearchResult| -> bool {
            r.extension_id.as_ref().is_some_and(|extension_id| {
                disabled_extension_ids.iter().any(|id| id == extension_id)
            })
        };
        let is_disabled =
            |r: &models::SearchResult| -> bool { is_disabled_app(r) || is_disabled_extension(r) };

        // Empty-query short-circuit: pure frecency sort, no tier overhead.
        if query.trim().is_empty() {
            let raw = self.search(query)?;
            let mut combined: Vec<models::SearchResult> = raw
                .into_iter()
                .map(|mut r| {
                    r.score = r.score.min(1.0);
                    r
                })
                .collect();
            // `priority: Top` has to be honoured here too, not just in the
            // ranked path below. Appending pinned rows would bury them under
            // every frecent item and then truncate them away entirely — so a
            // built-in asking to lead the root list would silently not.
            let mut pinned: Vec<models::SearchResult> = Vec::new();
            for ext in external_results {
                let is_pinned = ext.priority == Some(models::ResultPriority::Top);
                let result = models::SearchResult {
                    object_id: ext.object_id,
                    name: ext.name,
                    result_type: ext.result_type,
                    score: ext.score,
                    path: None,
                    icon: crate::icons::resolve_opt(
                        ext.icon.as_deref(),
                        ext.extension_id.as_deref(),
                        true,
                    ),
                    extension_id: ext.extension_id,
                    description: ext.description,
                    type_label: None,
                    has_arguments: false,
                    favorite: false,
                    style: ext.style,
                    alias: None,
                    // Empty-query short-circuit doesn't classify by tier,
                    // except that a pinned row reports Tier 0 so the frontend
                    // reads it the same way as on the ranked path.
                    tier: if is_pinned {
                        ranker::Tier::Pinned as u8
                    } else {
                        ranker::Tier::FrecencyOnly as u8
                    },
                    is_running: false,
                };
                if is_pinned {
                    pinned.push(result);
                } else {
                    combined.push(result);
                }
            }
            let mut ordered = pinned;
            ordered.append(&mut combined);
            ordered.retain(|r| !is_disabled(r));
            let mut seen = std::collections::HashSet::new();
            ordered.retain(|r| seen.insert(r.object_id.clone()));
            ordered.truncate(limit);
            return Ok(ordered);
        }

        // Scoped-query short-circuit (@extension): pure extension command filter
        if let Some(stripped) = query.trim().strip_prefix('@') {
            let raw = self.search(query)?;
            let raw_scope = stripped.trim_start();
            let (scope_token, _) = {
                let guard = self.items.read().map_err(|_| SearchError::LockError)?;
                let names = self
                    .extension_names
                    .read()
                    .map_err(|_| SearchError::LockError)?;
                resolve_scope(raw_scope, |token| {
                    guard.iter().any(|item| match item {
                        SearchableItem::Command(cmd) => command_in_scope(cmd, token, &names),
                        SearchableItem::Application(_) => false,
                    })
                })
            };
            let extension_names = self
                .extension_names
                .read()
                .map_err(|_| SearchError::LockError)?;
            let exact = extension_name::exact_scope_ids(&scope_token, &extension_names);

            let mut combined: Vec<models::SearchResult> = raw;
            for ext in external_results {
                let matches_scope = if scope_token.is_empty() {
                    true
                } else if let Some(ids) = &exact {
                    ext.extension_id
                        .as_deref()
                        .is_some_and(|id| ids.contains(id))
                } else {
                    let ext_matches = ext
                        .extension_id
                        .as_deref()
                        .map(|id| {
                            id.to_lowercase().contains(&scope_token)
                                || id
                                    .split('.')
                                    .next_back()
                                    .unwrap_or("")
                                    .to_lowercase()
                                    .contains(&scope_token)
                        })
                        .unwrap_or(false);
                    let ext_matches = ext_matches
                        || ext
                            .extension_id
                            .as_ref()
                            .and_then(|id| extension_names.get(id))
                            .is_some_and(|name| extension_name::name_matches(name, &scope_token));
                    let name_matches = ext.name.to_lowercase().contains(&scope_token)
                        || ext
                            .description
                            .as_deref()
                            .map(|d| d.to_lowercase().contains(&scope_token))
                            .unwrap_or(false);
                    ext_matches || name_matches
                };

                if matches_scope {
                    combined.push(models::SearchResult {
                        object_id: ext.object_id,
                        name: ext.name,
                        result_type: ext.result_type,
                        score: ext.score,
                        path: None,
                        icon: crate::icons::resolve_opt(
                            ext.icon.as_deref(),
                            ext.extension_id.as_deref(),
                            true,
                        ),
                        extension_id: ext.extension_id,
                        description: ext.description,
                        type_label: None,
                        has_arguments: false,
                        favorite: false,
                        style: ext.style,
                        alias: None,
                        tier: ranker::Tier::ExactTitle as u8,
                        is_running: false,
                    });
                }
            }
            combined.retain(|r| !is_disabled(r));
            let mut seen = std::collections::HashSet::new();
            combined.retain(|r| seen.insert(r.object_id.clone()));
            combined.truncate(limit);
            return Ok(combined);
        }

        // Gather indexed results via skim pre-filter.
        let raw_results = self.search(query)?;

        // Extract classification inputs from the items store, then release the
        // read lock before any re-entrant call to self.search.
        struct ClassifyInput {
            result: models::SearchResult,
            subtitle: Option<String>,
            keywords: Vec<String>,
            frecency: f32,
        }

        // "Extension name + command words": commands of the named extension are
        // also ranked by the words alone, so `color picker pick` puts Pick Color
        // where `pick` would.
        let split = {
            let names = self
                .extension_names
                .read()
                .map_err(|_| SearchError::LockError)?;
            extension_name::split_extension_query(query.trim(), &names)
        };

        let classify_inputs: Vec<ClassifyInput> = {
            let guard = self.items.read().map_err(|_| SearchError::LockError)?;
            let extension_names = self
                .extension_names
                .read()
                .map_err(|_| SearchError::LockError)?;
            let item_by_id: std::collections::HashMap<&str, &SearchableItem> =
                guard.iter().map(|item| (item.id(), item)).collect();

            raw_results
                .into_iter()
                .map(|r| {
                    // Score is raw skim score at this point; look up actual frecency.
                    let frecency = item_by_id
                        .get(r.object_id.as_str())
                        .map(|item| frecency_score(item.usage_count(), item.last_used_at()))
                        .unwrap_or(0.0);

                    let (subtitle, keywords) = match item_by_id.get(r.object_id.as_str()) {
                        Some(SearchableItem::Command(cmd)) => {
                            // The extension's display name lets a command found
                            // only through it land in the keyword tier.
                            let mut keywords = vec![cmd.trigger.clone()];
                            keywords.extend(extension_names.get(&cmd.extension).cloned());
                            (cmd.subtitle.clone(), keywords)
                        }
                        Some(item @ SearchableItem::Application(app)) => {
                            // Bundle id plus any non-display name the item
                            // matched on — without the latter, an app found
                            // via its on-disk name would classify as
                            // "no name hit" and rank below genuine misses.
                            let mut keywords: Vec<String> = app.bundle_id.iter().cloned().collect();
                            keywords.extend(
                                item.search_names().into_iter().skip(1).map(str::to_string),
                            );
                            (None, keywords)
                        }
                        None => (None, vec![]),
                    };

                    ClassifyInput {
                        result: r,
                        subtitle,
                        keywords,
                        frecency,
                    }
                })
                .collect()
            // guard is dropped here
        };

        // Build (SearchResult, RankKey, query_boost) tuples for indexed results.
        // Lock is no longer held; classify is pure.
        let now_secs = learning::now_seconds();
        let learning_guard = self
            .query_learning
            .read()
            .map_err(|_| SearchError::LockError)?;
        let mut combined: Vec<(models::SearchResult, ranker::RankKey, f32)> =
            Vec::with_capacity(classify_inputs.len() + external_results.len());
        let mut classify_matcher = asyar_search::fuzzy_matcher();

        for mut ci in classify_inputs {
            let keywords_refs: Vec<&str> = ci.keywords.iter().map(String::as_str).collect();
            let key = ranker::classify_with_matcher(
                &mut classify_matcher,
                query,
                &ci.result.name,
                ci.subtitle.as_deref(),
                &keywords_refs,
                ci.frecency,
                false,
            );
            let key = match &split {
                Some(split)
                    if ci
                        .result
                        .extension_id
                        .as_deref()
                        .is_some_and(|id| split.extension_ids.contains(id)) =>
                {
                    let by_words = ranker::classify_with_matcher(
                        &mut classify_matcher,
                        &split.command_query,
                        &ci.result.name,
                        ci.subtitle.as_deref(),
                        &keywords_refs,
                        ci.frecency,
                        false,
                    );
                    // Never rank a command worse than its full-query match.
                    if by_words.tier < key.tier {
                        by_words
                    } else {
                        key
                    }
                }
                _ => key,
            };
            let query_boost = learning_guard.boost(query, &ci.result.object_id, now_secs);
            // Normalize score for display/browser-fallback compatibility.
            ci.result.score = (ci.result.score / skim_max).min(1.0);
            ci.result.tier = key.tier as u8;
            combined.push((ci.result, key, query_boost));
        }
        drop(learning_guard);

        // Build (SearchResult, RankKey, query_boost) tuples for external results.
        for ext in external_results {
            let pinned = ext.priority == Some(models::ResultPriority::Top);
            let key = ranker::classify_with_matcher(
                &mut classify_matcher,
                query,
                &ext.name,
                ext.description.as_deref(),
                &[],
                0.0,
                pinned,
            );
            let result = models::SearchResult {
                object_id: ext.object_id,
                name: ext.name,
                result_type: ext.result_type,
                score: ext.score,
                path: None,
                icon: crate::icons::resolve_opt(
                    ext.icon.as_deref(),
                    ext.extension_id.as_deref(),
                    true,
                ),
                extension_id: ext.extension_id,
                description: ext.description,
                type_label: None,
                has_arguments: false,
                favorite: false,
                style: ext.style,
                alias: None,
                tier: key.tier as u8,
                is_running: false,
            };
            combined.push((result, key, 0.0));
        }

        // Sort by (tier asc, query_boost desc, frecency desc, fuzzy_score desc, name_lower asc).
        combined.sort_by(|a, b| {
            a.1.tier
                .cmp(&b.1.tier)
                .then_with(|| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal))
                .then_with(|| {
                    b.1.frecency
                        .partial_cmp(&a.1.frecency)
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
                .then_with(|| b.1.fuzzy_score.cmp(&a.1.fuzzy_score))
                .then_with(|| a.1.name_lower.cmp(&b.1.name_lower))
        });

        // Deduplicate by object_id.
        let mut seen = std::collections::HashSet::new();
        combined.retain(|(r, _, _)| seen.insert(r.object_id.clone()));

        let mut results: Vec<models::SearchResult> =
            combined.into_iter().map(|(r, _, _)| r).collect();
        // Filter before the min_results check below so a disabled app never
        // occupies a backfill slot that an enabled item could have filled.
        results.retain(|r| !is_disabled(r));

        // Backfill with top frecency items when fewer than min_results matched.
        // Safe: the read lock was already released above.
        if results.len() < min_results {
            let suggestions = self.search("")?;
            let existing_ids: std::collections::HashSet<String> =
                results.iter().map(|r| r.object_id.clone()).collect();
            let existing_names: std::collections::HashSet<String> =
                results.iter().map(|r| r.name.clone()).collect();

            let append_count = min_results - results.len();
            let mut appended = 0;
            for mut suggestion in suggestions {
                if appended >= append_count {
                    break;
                }
                if !existing_ids.contains(&suggestion.object_id)
                    && !existing_names.contains(&suggestion.name)
                    && !is_disabled(&suggestion)
                {
                    suggestion.score = -1.0; // backfill marker
                    results.push(suggestion);
                    appended += 1;
                }
            }
        }

        results.truncate(limit);
        Ok(results)
    }

    /// The result row for an indexed item, looked up by id; `None` when the id
    /// is not indexed. Used to surface an alias target that ranking skipped.
    /// Carries the `FrecencyOnly` tier — the caller decides whether to promote it.
    pub fn result_for_object_id(
        &self,
        object_id: &str,
    ) -> Result<Option<SearchResult>, SearchError> {
        let guard = self.items.read().map_err(|_| SearchError::LockError)?;
        let favorites = self.favorites.read().map_err(|_| SearchError::LockError)?;
        Ok(guard
            .iter()
            .find(|item| item.id() == object_id)
            .map(|item| SearchResult {
                object_id: item.id().to_string(),
                name: item.get_name().to_string(),
                result_type: item.get_type_str().to_string(),
                score: frecency_score(item.usage_count(), item.last_used_at()),
                path: match item {
                    SearchableItem::Application(app) => Some(app.path.clone()),
                    SearchableItem::Command(_) => None,
                },
                icon: item.resolved_icon(),
                extension_id: match item {
                    SearchableItem::Application(_) => None,
                    SearchableItem::Command(cmd) => Some(cmd.extension.clone()),
                },
                description: description_for(item),
                type_label: type_label_for(item),
                has_arguments: has_arguments_for(item),
                favorite: favorites.contains(item.id()),
                style: None,
                alias: None,
                tier: ranker::Tier::FrecencyOnly as u8,
                is_running: false,
            }))
    }

    pub fn merged_search_with_aliases(
        &self,
        query: &str,
        external_results: Vec<models::ExternalSearchResult>,
        min_results: usize,
        aliases: &crate::aliases::AliasState,
        disabled_object_ids: &[String],
    ) -> Result<models::MergedSearchResponse, SearchError> {
        self.merged_search_with_aliases_filtered(
            query,
            external_results,
            min_results,
            aliases,
            disabled_object_ids,
            &[],
        )
    }

    /// Flags application rows whose app is in `running`, a snapshot from
    /// `AppPresenceQuery::running_keys`.
    pub fn mark_running(
        &self,
        results: &mut [SearchResult],
        running: &HashSet<String>,
    ) -> Result<(), SearchError> {
        let items = self.items.read().map_err(|_| SearchError::LockError)?;
        for result in results
            .iter_mut()
            .filter(|r| r.result_type == "application")
        {
            result.is_running = items.iter().any(|item| match item {
                SearchableItem::Application(app) => {
                    app.id == result.object_id
                        && app.presence_key().is_some_and(|key| running.contains(key))
                }
                SearchableItem::Command(_) => false,
            });
        }
        Ok(())
    }

    pub fn merged_search_with_aliases_filtered(
        &self,
        query: &str,
        external_results: Vec<models::ExternalSearchResult>,
        min_results: usize,
        aliases: &crate::aliases::AliasState,
        disabled_object_ids: &[String],
        disabled_extension_ids: &[String],
    ) -> Result<models::MergedSearchResponse, SearchError> {
        let mut results = self.merged_search_filtered(
            query,
            external_results,
            min_results,
            disabled_object_ids,
            disabled_extension_ids,
        )?;

        // Decorate every row with its alias (if any).
        for r in results.iter_mut() {
            if let Ok(Some(alias)) = aliases.lookup_alias_for(&r.object_id) {
                r.alias = Some(alias);
            }
        }

        // Determine alias_match.
        let trimmed = query.trim();
        let has_trailing_space =
            query.ends_with(' ') && trimmed.len() + 1 == query.len() && !trimmed.is_empty();
        let alias_match = if trimmed.is_empty() {
            None
        } else {
            match aliases.find_by_alias(trimmed) {
                Ok(Some(row)) => Some(models::AliasMatch {
                    object_id: row.object_id,
                    auto_execute: row.item_type == "command" && has_trailing_space,
                    item_type: row.item_type,
                }),
                _ => None,
            }
        };

        // An alias names its target whether or not the text resembles the
        // target's name, so ranking may not have surfaced it (and a backfill
        // only carries it by luck of frecency). Pull it in from the index,
        // unless it is disabled; an orphaned alias stays absent.
        if let Some(ref m) = alias_match {
            if !results.iter().any(|r| r.object_id == m.object_id) {
                if let Some(mut row) = self.result_for_object_id(&m.object_id)? {
                    let is_disabled = (row.result_type == "application"
                        && disabled_object_ids.iter().any(|id| id == &row.object_id))
                        || row
                            .extension_id
                            .as_ref()
                            .is_some_and(|ext| disabled_extension_ids.iter().any(|id| id == ext));
                    if !is_disabled {
                        row.alias = aliases.lookup_alias_for(&row.object_id).ok().flatten();
                        // Pinned even when it will auto-execute: the list must
                        // stay in tier order for tier-based consumers.
                        row.tier = ranker::Tier::Pinned as u8;
                        row.score = 1.0;
                        results.insert(0, row);
                    }
                }
            }
        }

        // Pin-to-top: trimmed query equals an alias but no auto-execute
        // fired (application alias, or command alias without trailing
        // space). Move the matched object to position 0 so the user sees
        // it first. No-op if the matched object isn't in `results` (e.g.
        // an orphaned alias, or the matched app was filtered as disabled).
        if let Some(ref m) = alias_match {
            if !m.auto_execute {
                if let Some(idx) = results.iter().position(|r| r.object_id == m.object_id) {
                    if idx > 0 {
                        let pinned = results.remove(idx);
                        results.insert(0, pinned);
                    }
                    // An exact alias is the strongest signal there is, whatever
                    // tier ranking gave the row (a backfilled suggestion is
                    // FrecencyOnly with the `-1.0` marker score). Reporting it
                    // as Pinned keeps tier-based consumers — file-row
                    // insertion, Run-row interleaving — from sorting past it.
                    results[0].tier = ranker::Tier::Pinned as u8;
                    if results[0].score < 0.0 {
                        results[0].score = 1.0;
                    }
                }
            }
        }

        let scope_hint = {
            let names = self
                .extension_names
                .read()
                .map_err(|_| SearchError::LockError)?;
            extension_name::scope_hint(query, &names, disabled_extension_ids, &results)
        };

        Ok(models::MergedSearchResponse {
            results,
            alias_match,
            scope_hint,
        })
    }
}

#[cfg(test)]
mod service_tests {
    use super::*;
    use models::{Application, Command};

    fn make_state() -> SearchState {
        SearchState::new_for_test()
    }

    fn app(id: &str, name: &str, usage: u32) -> SearchableItem {
        SearchableItem::Application(Application {
            id: id.to_string(),
            name: name.to_string(),
            path: format!("/Applications/{}.app", name),
            usage_count: usage,
            icon: None,
            last_used_at: None,
            bundle_id: None,
            exe_name: None,
        })
    }

    /// An app whose OS-resolved display name differs from its bundle file
    /// name, the way localized macOS apps behave.
    fn app_localized(id: &str, name: &str, file_name: &str, usage: u32) -> SearchableItem {
        SearchableItem::Application(Application {
            id: id.to_string(),
            name: name.to_string(),
            path: format!("/Applications/{}.app", file_name),
            usage_count: usage,
            icon: None,
            last_used_at: None,
            bundle_id: None,
            exe_name: None,
        })
    }

    fn cmd(id: &str, name: &str, usage: u32) -> SearchableItem {
        SearchableItem::Command(Command {
            id: id.to_string(),
            name: name.to_string(),
            extension: "test".to_string(),
            trigger: name.to_lowercase(),
            command_type: "command".to_string(),
            usage_count: usage,
            icon: None,
            last_used_at: None,
            subtitle: None,
            type_label: None,
            has_arguments: false,
            is_dynamic: false,
        })
    }

    // Helper: create item with a specific last_used timestamp (seconds ago)
    fn app_used_secs_ago(id: &str, name: &str, usage: u32, secs: u32) -> SearchableItem {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs()
            .saturating_sub(secs as u64) as u32;
        SearchableItem::Application(Application {
            id: id.to_string(),
            name: name.to_string(),
            path: format!("/Applications/{}.app", name),
            usage_count: usage,
            icon: None,
            last_used_at: Some(ts),
            bundle_id: None,
            exe_name: None,
        })
    }

    #[test]
    fn main_search_case_policy_matches_lowercase() {
        let state = make_state();
        state.index_one(app("app_safari", "Safari", 0)).unwrap();
        state
            .index_one(cmd("cmd_test_safe", "Safe Mode", 0))
            .unwrap();
        for query in ["saf", "SAF", "SaF"] {
            let mut ids: Vec<_> = state
                .search(query)
                .unwrap()
                .into_iter()
                .map(|r| r.object_id)
                .collect();
            ids.sort();
            assert_eq!(ids, vec!["app_safari", "cmd_test_safe"], "query {query}");
        }
    }

    #[test]
    fn main_search_matches_unicode_case_insensitively() {
        let state = make_state();
        state.index_one(app("app_tolk", "Толк", 0)).unwrap();
        state.index_one(app("app_safari", "Safari", 0)).unwrap();
        state.index_one(app("app_cafe", "Café", 0)).unwrap();

        for query in ["толк", "Толк", "ТОЛК", "тлк"] {
            let ids: Vec<_> = state
                .search(query)
                .unwrap()
                .into_iter()
                .map(|r| r.object_id)
                .collect();
            assert_eq!(ids, vec!["app_tolk"], "query {query}");
        }

        for query in ["cafe", "café", "CAFÉ"] {
            let ids: Vec<_> = state
                .search(query)
                .unwrap()
                .into_iter()
                .map(|r| r.object_id)
                .collect();
            assert_eq!(ids, vec!["app_cafe"], "query {query}");
        }
    }

    #[test]
    fn exact_title_is_not_evicted_by_higher_frecency_fuzzy_matches() {
        let state = make_state();
        state.index_one(app("app_safari", "Safari", 0)).unwrap();
        for i in 0..21 {
            state
                .index_one(cmd(&format!("cmd_test_{i}"), &format!("{i} Safari"), 1))
                .unwrap();
        }
        let ids: Vec<_> = state
            .search("safari")
            .unwrap()
            .into_iter()
            .map(|r| r.object_id)
            .collect();
        assert_eq!(ids.first().map(String::as_str), Some("app_safari"));
    }

    #[test]
    fn scoped_search_matches_unicode_case_insensitively() {
        let state = make_state();
        state.index_one(cmd("cmd_test_tolk", "Толк", 0)).unwrap();
        for query in ["@test толк", "@test Толк", "@test ТОЛК"] {
            let ids: Vec<_> = state
                .search(query)
                .unwrap()
                .into_iter()
                .map(|r| r.object_id)
                .collect();
            assert_eq!(ids, vec!["cmd_test_tolk"], "query {query}");
        }
    }

    #[test]
    fn scoped_search_case_policy_matches_lowercase() {
        let state = make_state();
        state
            .index_one(cmd("cmd_test_safe", "Safe Mode", 0))
            .unwrap();
        state.index_one(app("app_safari", "Safari", 0)).unwrap();
        for query in ["@test saf", "@test SAF", "@test SaF"] {
            let ids: Vec<_> = state
                .search(query)
                .unwrap()
                .into_iter()
                .map(|r| r.object_id)
                .collect();
            assert_eq!(ids, vec!["cmd_test_safe"], "query {query}");
        }
    }

    #[test]
    fn test_frecency_recent_beats_old_with_higher_count() {
        // Recent item with lower count should beat old item with higher count
        let state = make_state();
        // "OldApp" used 20 times, but 60 days ago → decay ≈ 0.002 → frecency ≈ 0.05
        state
            .index_one(app_used_secs_ago("app_old", "OldApp", 20, 60 * 86400))
            .unwrap();
        // "NewApp" used 3 times, today → decay = 1.0 → frecency = 3.0
        state
            .index_one(app_used_secs_ago("app_new", "NewApp", 3, 0))
            .unwrap();
        let results = state.search("").unwrap();
        assert_eq!(
            results[0].name, "NewApp",
            "Recently used app should rank above rarely-but-old app"
        );
    }

    #[test]
    fn test_frecency_zero_for_never_used() {
        let state = make_state();
        state.index_one(app("app_unused", "Unused", 0)).unwrap();
        let results = state.search("").unwrap();
        // If there's only one item, it appears but with score 0
        if !results.is_empty() {
            assert_eq!(results[0].score, 0.0);
        }
    }

    #[test]
    fn test_frecency_legacy_items_rank_by_usage_count() {
        // Items with no last_used_at (legacy data) rank by usage_count only (decay treated as 1.0)
        let state = make_state();
        state.index_one(app("app_a", "Alpha", 5)).unwrap(); // last_used_at = None
        state.index_one(app("app_b", "Beta", 10)).unwrap(); // last_used_at = None
        let results = state.search("").unwrap();
        assert_eq!(
            results[0].name, "Beta",
            "Legacy items (no timestamp) should still rank by usage_count"
        );
    }

    #[test]
    fn test_record_usage_sets_last_used_at() {
        let state = make_state();
        state.index_one(app("app_arc", "Arc", 0)).unwrap();
        let before = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        state.record_usage("app_arc").unwrap();
        let results = state.search("").unwrap();
        // Score should be ≈ 1.0 (used 1 time, right now, decay ≈ 1.0)
        assert!(
            results[0].score > 0.9 && results[0].score <= 1.0,
            "Score after single recent use should be ≈ 1.0, got {}",
            results[0].score
        );
        // Verify last_used_at was set by checking the score reflects recency
        // (We cannot directly inspect last_used_at from SearchResult, but score proves it)
        let _ = before;
    }

    #[test]
    fn test_frecency_as_tiebreaker_in_fuzzy_search() {
        // When fuzzy scores are equal, frecency breaks the tie
        let state = make_state();
        // Both match "Arc" equally (exact same name)
        // app_arc_old: used 10 times, 90 days ago → low frecency
        // app_arc_new: used 2 times, today → higher frecency
        state
            .index_one(app_used_secs_ago(
                "app_arc_old",
                "Arc Browser",
                10,
                90 * 86400,
            ))
            .unwrap();
        state
            .index_one(app_used_secs_ago("app_arc_new", "Arc", 2, 0))
            .unwrap();
        let results = state.search("Arc").unwrap();
        // Both should appear; the recently used one should rank higher (or equal)
        assert!(!results.is_empty());
        // "Arc" is an exact prefix match and recently used — should be first
        assert_eq!(
            results[0].name, "Arc",
            "Recently used item should rank first or equal among same-name matches"
        );
    }

    #[test]
    fn display_title_resolves_app_and_command_returns_none_for_unknown() {
        let state = make_state();
        state.index_one(app("app_safari", "Safari", 0)).unwrap();
        state
            .index_one(cmd("cmd_org.asyar.clipboard_paste", "Paste", 0))
            .unwrap();

        assert_eq!(state.display_title("app_safari").as_deref(), Some("Safari"));
        assert_eq!(
            state
                .display_title("cmd_org.asyar.clipboard_paste")
                .as_deref(),
            Some("Paste")
        );
        assert_eq!(state.display_title("app_unknown"), None);
    }

    #[test]
    fn test_index_one_rejects_bad_app_prefix() {
        let state = make_state();
        assert!(state.index_one(app("bad_id", "Bad", 0)).is_err());
    }

    #[test]
    fn test_index_one_rejects_bad_cmd_prefix() {
        let state = make_state();
        assert!(state.index_one(cmd("bad_cmd", "Bad", 0)).is_err());
    }

    #[test]
    fn test_index_one_replaces_duplicate() {
        let state = make_state();
        state.index_one(app("app_safari", "Safari", 0)).unwrap();
        state
            .index_one(app("app_safari", "Safari Updated", 1))
            .unwrap();
        assert_eq!(state.all_ids().unwrap().len(), 1);
    }

    #[test]
    fn test_search_empty_returns_by_usage() {
        let state = make_state();
        state.index_one(app("app_a", "Alpha", 5)).unwrap();
        state.index_one(app("app_b", "Beta", 10)).unwrap();
        let results = state.search("").unwrap();
        assert_eq!(results[0].name, "Beta");
    }

    #[test]
    fn test_search_fuzzy_finds_match() {
        let state = make_state();
        state.index_one(app("app_safari", "Safari", 0)).unwrap();
        let results = state.search("saf").unwrap();
        assert!(!results.is_empty());
        assert_eq!(results[0].name, "Safari");
    }

    #[test]
    fn test_search_finds_app_by_alternate_name() {
        // macOS localizes bundle display names: Photos.app presents as
        // "Fotos" on a German system while staying Photos.app on disk.
        // Both spellings must find it — the display name because that is
        // what the user sees, the on-disk name because that is what people
        // used to English app names type.
        let state = make_state();
        state
            .index_one(app_localized("app_photos", "Fotos", "Photos", 0))
            .unwrap();

        assert!(
            !state.search("Fotos").unwrap().is_empty(),
            "localized display name must match"
        );
        assert!(
            !state.search("Photos").unwrap().is_empty(),
            "on-disk bundle name must match"
        );
    }

    #[test]
    fn test_search_by_alternate_name_still_reports_display_name() {
        // Matching the on-disk name must not leak it into the UI: the row
        // still has to read "Fotos", the name the rest of the system uses.
        let state = make_state();
        state
            .index_one(app_localized("app_photos", "Fotos", "Photos", 0))
            .unwrap();
        let results = state.search("Photos").unwrap();
        assert_eq!(results[0].name, "Fotos");
    }

    #[test]
    fn test_delete_removes_item() {
        let state = make_state();
        state.index_one(app("app_arc", "Arc", 0)).unwrap();
        state.delete("app_arc").unwrap();
        assert!(state.all_ids().unwrap().is_empty());
    }

    #[test]
    fn test_record_usage_increments() {
        let state = make_state();
        state.index_one(app("app_chrome", "Chrome", 0)).unwrap();
        state.record_usage("app_chrome").unwrap();
        // Verify by checking empty-query result puts it first (score = usage_count)
        let by_usage = state.search("").unwrap();
        assert_eq!(by_usage[0].name, "Chrome");
        assert_eq!(by_usage[0].score, 1.0);
    }

    #[test]
    fn favorite_items_lead_empty_query_regardless_of_frecency() {
        let state = make_state();
        state.index_one(app("app_busy", "Busy", 100)).unwrap();
        state.index_one(cmd("cmd_test_calm", "Calm", 0)).unwrap();

        assert!(state.set_favorite("cmd_test_calm", true).unwrap());

        let results = state.search("").unwrap();
        assert_eq!(results[0].object_id, "cmd_test_calm");
        assert!(results[0].favorite);
        assert!(!results[1].favorite);
    }

    #[test]
    fn favorite_does_not_override_a_nonempty_query_match() {
        let state = make_state();
        state.index_one(app("app_arc", "Arc", 0)).unwrap();
        state
            .index_one(cmd("cmd_test_calendar", "Calendar", 0))
            .unwrap();
        state.set_favorite("app_arc", true).unwrap();

        let results = state.search("calendar").unwrap();
        assert_eq!(results[0].object_id, "cmd_test_calendar");
    }

    #[test]
    fn favorite_survives_reindexing_the_same_item() {
        let state = make_state();
        state.index_one(cmd("cmd_test_alpha", "Alpha", 3)).unwrap();
        state.set_favorite("cmd_test_alpha", true).unwrap();

        state
            .index_one(cmd("cmd_test_alpha", "Renamed Alpha", 0))
            .unwrap();

        let result = state
            .search("")
            .unwrap()
            .into_iter()
            .find(|result| result.object_id == "cmd_test_alpha")
            .unwrap();
        assert_eq!(result.name, "Renamed Alpha");
        assert!(result.favorite);
    }

    #[test]
    fn favorite_count_tracks_both_applications_and_commands() {
        let state = make_state();
        state.index_one(app("app_arc", "Arc", 0)).unwrap();
        state.index_one(cmd("cmd_test_alpha", "Alpha", 0)).unwrap();
        assert_eq!(state.favorite_count().unwrap(), 0);

        state.set_favorite("app_arc", true).unwrap();
        state.set_favorite("cmd_test_alpha", true).unwrap();
        assert_eq!(state.favorite_count().unwrap(), 2);

        state.set_favorite("app_arc", false).unwrap();
        assert_eq!(state.favorite_count().unwrap(), 1);
    }

    #[test]
    fn test_batch_index_deduplicates() {
        let state = make_state();
        state
            .batch_index(vec![app("app_x", "X", 0), app("app_x", "X v2", 1)])
            .unwrap();
        assert_eq!(state.all_ids().unwrap().len(), 1);
    }

    #[test]
    fn test_record_usage_does_not_immediately_persist() {
        // After record_usage(), save() must be called separately to persist
        // This test verifies that in-memory state is updated correctly
        let state = make_state();
        state.index_one(app("app_chrome", "Chrome", 0)).unwrap();
        state.record_usage("app_chrome").unwrap();
        // In-memory usage should be 1
        let results = state.search("").unwrap();
        assert_eq!(results[0].score, 1.0);
        // But we cannot verify disk state without calling save() —
        // that's the point: record_usage is now memory-only
    }

    #[test]
    fn test_rwlock_allows_concurrent_reads() {
        // Two simultaneous search() calls should both succeed (both take read locks)
        use std::sync::Arc;
        let state = Arc::new(make_state());
        state.index_one(app("app_safari", "Safari", 0)).unwrap();
        let state2 = Arc::clone(&state);
        let handle = std::thread::spawn(move || state2.search("saf").unwrap());
        let r1 = state.search("saf").unwrap();
        let r2 = handle.join().unwrap();
        assert!(!r1.is_empty());
        assert!(!r2.is_empty());
    }

    #[test]
    fn test_merged_search_combines_and_sorts() {
        let state = make_state();
        state.index_one(app("app_safari", "Safari", 5)).unwrap();

        let external = vec![models::ExternalSearchResult {
            object_id: "ext_calc_result_0".to_string(),
            name: "Calculate".to_string(),
            description: None,
            result_type: "command".to_string(),
            score: 0.8,
            icon: None,
            extension_id: Some("calculator".to_string()),
            category: Some("extension".to_string()),
            style: None,
            priority: None,
        }];

        let results = state.merged_search("", external, 10, &[]).unwrap();
        assert!(
            results.len() >= 2,
            "Should have both indexed and external results"
        );
    }

    #[test]
    fn test_merged_search_normalizes_skim_scores() {
        let state = make_state();
        state.index_one(app("app_safari", "Safari", 0)).unwrap();

        let results = state.merged_search("saf", vec![], 10, &[]).unwrap();
        assert!(!results.is_empty());
        // Skim scores are normalized to [0, 1] — should not exceed 1.0
        assert!(
            results[0].score <= 1.0,
            "Score should be normalized to [0,1], got {}",
            results[0].score
        );
    }

    #[test]
    fn test_merged_search_deduplicates_by_id() {
        let state = make_state();
        state.index_one(app("app_safari", "Safari", 5)).unwrap();

        // External result with same object_id as indexed item
        let external = vec![models::ExternalSearchResult {
            object_id: "app_safari".to_string(),
            name: "Safari Duplicate".to_string(),
            description: None,
            result_type: "application".to_string(),
            score: 0.9,
            icon: None,
            extension_id: None,
            category: None,
            style: None,
            priority: None,
        }];

        let results = state.merged_search("", external, 10, &[]).unwrap();
        let safari_count = results
            .iter()
            .filter(|r| r.object_id == "app_safari")
            .count();
        assert_eq!(safari_count, 1, "Duplicates should be removed");
    }

    #[test]
    fn test_merged_search_backfills_when_few_results() {
        let state = make_state();
        // Index several items for backfill pool
        state.index_one(app("app_a", "Alpha", 10)).unwrap();
        state.index_one(app("app_b", "Beta", 8)).unwrap();
        state.index_one(app("app_c", "Charlie", 6)).unwrap();
        state.index_one(app("app_d", "Delta", 4)).unwrap();
        state.index_one(app("app_e", "Echo", 2)).unwrap();

        // Search for something that only matches one item
        let results = state.merged_search("alph", vec![], 5, &[]).unwrap();
        // Should have Alpha as primary match + backfill items up to min_results
        assert!(
            results.len() >= 2,
            "Should backfill when fewer than min_results, got {}",
            results.len()
        );
    }

    #[test]
    fn test_merged_search_empty_query_returns_by_frecency() {
        let state = make_state();
        state.index_one(app("app_a", "Alpha", 1)).unwrap();
        state.index_one(app("app_b", "Beta", 10)).unwrap();

        let results = state.merged_search("", vec![], 10, &[]).unwrap();
        assert_eq!(
            results[0].name, "Beta",
            "Empty query should rank by frecency"
        );
    }

    fn pinned_external(object_id: &str, name: &str) -> models::ExternalSearchResult {
        models::ExternalSearchResult {
            object_id: object_id.to_string(),
            name: name.to_string(),
            description: None,
            result_type: "result".to_string(),
            score: 1.0,
            icon: None,
            extension_id: Some("walkthrough".to_string()),
            category: Some("extension".to_string()),
            style: None,
            priority: Some(models::ResultPriority::Top),
        }
    }

    #[test]
    fn test_merged_search_empty_query_pins_top_priority_first() {
        // A built-in that asks to be pinned must lead the root list, not be
        // appended after every frecent item. Without this the empty-query
        // short-circuit ignores `priority` entirely.
        let state = make_state();
        state.index_one(app("app_a", "Alpha", 1)).unwrap();
        state.index_one(app("app_b", "Beta", 10)).unwrap();

        let results = state
            .merged_search(
                "",
                vec![pinned_external("ext_wt_row", "Beyond the basics")],
                10,
                &[],
            )
            .unwrap();

        assert_eq!(results[0].name, "Beyond the basics");
        assert_eq!(results[1].name, "Beta", "frecency order is otherwise kept");
    }

    #[test]
    fn test_merged_search_empty_query_survives_truncation_when_pinned() {
        // A busy index must not push the pinned row off the end of the list.
        let state = make_state();
        for i in 0..40 {
            state
                .index_one(app(&format!("app_{i}"), &format!("App {i}"), i as u32))
                .unwrap();
        }

        let results = state
            .merged_search(
                "",
                vec![pinned_external("ext_wt_row", "Beyond the basics")],
                10,
                &[],
            )
            .unwrap();

        assert_eq!(results[0].name, "Beyond the basics");
    }

    #[test]
    fn test_merged_search_empty_query_keeps_unpinned_externals_last() {
        let state = make_state();
        state.index_one(app("app_b", "Beta", 10)).unwrap();

        let mut unpinned = pinned_external("ext_plain", "Plain External");
        unpinned.priority = None;

        let results = state.merged_search("", vec![unpinned], 10, &[]).unwrap();

        assert_eq!(results[0].name, "Beta");
        assert_eq!(results.last().unwrap().name, "Plain External");
    }

    #[test]
    fn test_search_returns_command_subtitle_as_description() {
        let state = make_state();
        let c = Command {
            id: "cmd_test_weather".to_string(),
            name: "Weather".to_string(),
            extension: "test".to_string(),
            trigger: "weather".to_string(),
            command_type: "command".to_string(),
            usage_count: 1,
            icon: None,
            last_used_at: None,
            subtitle: Some("72 F".to_string()),
            type_label: None,
            has_arguments: false,
            is_dynamic: false,
        };
        state.index_one(SearchableItem::Command(c)).unwrap();

        // Empty query (frecency ranked)
        let results = state.search("").unwrap();
        assert_eq!(results[0].description.as_deref(), Some("72 F"));

        // Fuzzy query
        let results = state.search("weath").unwrap();
        assert_eq!(results[0].description.as_deref(), Some("72 F"));
    }

    #[test]
    fn test_search_returns_none_description_when_no_subtitle() {
        let state = make_state();
        state
            .index_one(cmd("cmd_test_calc", "Calculator", 1))
            .unwrap();
        let results = state.search("").unwrap();
        assert_eq!(results[0].description, None);
    }

    #[test]
    fn test_search_suppresses_description_for_default_app_locations() {
        use crate::application::get_default_app_scan_paths;
        let default_dir = get_default_app_scan_paths()
            .into_iter()
            .next()
            .expect("platform has at least one default scan path");
        let app_path = default_dir.join("Ice.app");

        let state = make_state();
        state
            .index_one(SearchableItem::Application(models::Application {
                id: "app_ice_default".to_string(),
                name: "Ice".to_string(),
                path: app_path.to_string_lossy().into_owned(),
                usage_count: 1,
                icon: None,
                last_used_at: None,
                bundle_id: None,
                exe_name: None,
            }))
            .unwrap();

        let empty = state.search("").unwrap();
        assert_eq!(empty[0].description, None);

        let fuzzy = state.search("ice").unwrap();
        assert_eq!(fuzzy[0].description, None);
    }

    #[test]
    fn test_search_returns_app_path_for_non_default_location() {
        // Pick a path guaranteed not to be a default scan location on any OS.
        let custom_parent = if cfg!(target_os = "windows") {
            "C:\\ProgramData\\AsyarTest"
        } else {
            "/opt/asyar-test"
        };
        let custom_path = format!("{}{}Ice.app", custom_parent, std::path::MAIN_SEPARATOR);

        let state = make_state();
        state
            .index_one(SearchableItem::Application(models::Application {
                id: "app_ice_custom".to_string(),
                name: "Ice".to_string(),
                path: custom_path,
                usage_count: 1,
                icon: None,
                last_used_at: None,
                bundle_id: None,
                exe_name: None,
            }))
            .unwrap();

        let empty = state.search("").unwrap();
        assert_eq!(empty[0].description.as_deref(), Some(custom_parent));

        let fuzzy = state.search("ice").unwrap();
        assert_eq!(fuzzy[0].description.as_deref(), Some(custom_parent));
    }

    #[test]
    fn test_merged_search_preserves_style_and_description() {
        let state = make_state();

        let external = vec![models::ExternalSearchResult {
            object_id: "ext_calculator_42_0".to_string(),
            name: "42".to_string(),
            description: Some("6 * 7".to_string()),
            result_type: "command".to_string(),
            score: 1.0,
            icon: Some("🧮".to_string()),
            extension_id: Some("calculator".to_string()),
            category: Some("extension".to_string()),
            style: Some("large".to_string()),
            priority: None,
        }];

        let results = state.merged_search("6 * 7", external, 10, &[]).unwrap();
        let calc = results
            .iter()
            .find(|r| r.object_id == "ext_calculator_42_0");
        assert!(calc.is_some(), "Calculator result should be present");
        let calc = calc.unwrap();
        assert_eq!(
            calc.style.as_deref(),
            Some("large"),
            "style must survive merged_search"
        );
        assert_eq!(
            calc.description.as_deref(),
            Some("6 * 7"),
            "description must survive merged_search"
        );
    }

    #[test]
    fn test_update_command_subtitle_sets_value() {
        let state = make_state();
        state
            .index_one(cmd("cmd_test_weather", "Weather", 0))
            .unwrap();

        state
            .update_command_subtitle("cmd_test_weather", Some("72 F".to_string()))
            .unwrap();

        let results = state.search("").unwrap();
        assert_eq!(results[0].description.as_deref(), Some("72 F"));
    }

    #[test]
    fn test_update_command_subtitle_clears_value() {
        let state = make_state();
        let item = SearchableItem::Command(Command {
            id: "cmd_test_weather".to_string(),
            name: "Weather".to_string(),
            extension: "test".to_string(),
            trigger: "weather".to_string(),
            command_type: "command".to_string(),
            usage_count: 0,
            icon: None,
            last_used_at: None,
            subtitle: Some("old subtitle".to_string()),
            type_label: None,
            has_arguments: false,
            is_dynamic: false,
        });
        state.index_one(item).unwrap();

        state
            .update_command_subtitle("cmd_test_weather", None)
            .unwrap();

        let results = state.search("").unwrap();
        assert_eq!(results[0].description, None);
    }

    #[test]
    fn test_update_command_subtitle_rejects_nonexistent_command() {
        let state = make_state();
        let result = state.update_command_subtitle("cmd_nonexistent", Some("test".to_string()));
        assert!(result.is_err());
    }

    #[test]
    fn test_update_command_subtitle_rejects_non_command_id() {
        let state = make_state();
        state.index_one(app("app_safari", "Safari", 0)).unwrap();
        let result = state.update_command_subtitle("app_safari", Some("test".to_string()));
        assert!(result.is_err());
    }

    #[test]
    fn test_update_command_subtitle_persists_to_db() {
        let state = make_state();
        state.index_one(cmd("cmd_test_timer", "Timer", 0)).unwrap();
        state
            .update_command_subtitle("cmd_test_timer", Some("5:00 remaining".to_string()))
            .unwrap();

        // Reload from DB to verify persistence
        let conn = state.data_store.conn().unwrap();
        let items = load_items_from_db(&conn).unwrap();
        let timer = items.iter().find(|i| i.id() == "cmd_test_timer").unwrap();
        if let SearchableItem::Command(c) = timer {
            assert_eq!(c.subtitle.as_deref(), Some("5:00 remaining"));
        } else {
            panic!("Expected Command variant");
        }
    }

    #[test]
    fn test_migrate_legacy_search_index_db() {
        let temp_dir = tempfile::tempdir().unwrap();
        let app_data_dir = temp_dir.path();

        // 1. Create a legacy search_index.db with some items and favorites
        let legacy_db_path = app_data_dir.join("search_index.db");
        {
            let conn = rusqlite::Connection::open(&legacy_db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE search_items (id TEXT PRIMARY KEY, category TEXT NOT NULL, data TEXT NOT NULL);
                 CREATE TABLE search_favorites (object_id TEXT PRIMARY KEY);",
            )
            .unwrap();
            let sample_item = SearchableItem::Command(Command {
                id: "cmd_test_legacy".to_string(),
                name: "Legacy Test".to_string(),
                extension: "test".to_string(),
                trigger: "test".to_string(),
                command_type: "command".to_string(),
                usage_count: 5,
                icon: None,
                subtitle: Some("Legacy subtitle".to_string()),
                last_used_at: None,
                type_label: None,
                has_arguments: false,
                is_dynamic: false,
            });
            let data = serde_json::to_string(&sample_item).unwrap();
            conn.execute(
                "INSERT INTO search_items (id, category, data) VALUES (?1, ?2, ?3)",
                rusqlite::params!["cmd_test_legacy", "command", data],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO search_favorites (object_id) VALUES (?1)",
                ["cmd_test_legacy"],
            )
            .unwrap();
        }

        // 2. Create fresh DataStore and run migration
        let data_store = crate::storage::create_test_store();
        let conn = data_store.conn().unwrap();
        migrate_legacy_search_index_db(app_data_dir, &conn).unwrap();

        // 3. Verify items and favorites migrated into data_store
        let items = load_items_from_db(&conn).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id(), "cmd_test_legacy");

        let favs = load_favorites_from_db(&conn).unwrap();
        assert!(favs.contains("cmd_test_legacy"));

        // 4. Verify legacy file was renamed to .migrated
        assert!(!legacy_db_path.exists());
        assert!(app_data_dir.join("search_index.db.migrated").exists());
    }

    #[test]
    fn legacy_migration_preserves_corrupt_source_and_existing_backup() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("search_index.db");
        let backup = dir.path().join("search_index.db.migrated");
        fs::write(&source, b"not sqlite").unwrap();
        fs::write(&backup, b"previous backup").unwrap();
        let store = crate::storage::create_test_store();
        assert!(migrate_legacy_search_index_db(dir.path(), &store.conn().unwrap()).is_err());
        assert_eq!(fs::read(source).unwrap(), b"not sqlite");
        assert_eq!(fs::read(backup).unwrap(), b"previous backup");
    }

    #[test]
    fn legacy_migration_rolls_back_failed_favorite_import_and_retries() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("search_index.db");
        let legacy = rusqlite::Connection::open(&source).unwrap();
        legacy.execute_batch("CREATE TABLE search_items (id TEXT PRIMARY KEY, category TEXT NOT NULL, data TEXT NOT NULL);
            CREATE TABLE search_favorites (object_id TEXT PRIMARY KEY);
            INSERT INTO search_favorites VALUES ('favorite');").unwrap();
        save_items_to_db(&legacy, &[cmd("legacy", "Legacy", 3)]).unwrap();
        drop(legacy);
        let store = crate::storage::create_test_store();
        let conn = store.conn().unwrap();
        conn.execute_batch("CREATE TRIGGER reject_import BEFORE INSERT ON search_favorites BEGIN SELECT RAISE(ABORT, 'injected failure'); END;").unwrap();
        assert!(migrate_legacy_search_index_db(dir.path(), &conn).is_err());
        assert!(source.exists());
        assert!(load_items_from_db(&conn).unwrap().is_empty());
        conn.execute_batch("DROP TRIGGER reject_import").unwrap();
        migrate_legacy_search_index_db(dir.path(), &conn).unwrap();
        migrate_legacy_search_index_db(dir.path(), &conn).unwrap();
        assert_eq!(load_items_from_db(&conn).unwrap().len(), 1);
        assert!(load_favorites_from_db(&conn).unwrap().contains("favorite"));
        assert!(!source.exists());
    }

    #[test]
    fn legacy_migration_preserves_existing_backup_after_successful_import() {
        // A run killed between `VACUUM INTO` and the source removal leaves both
        // the source and its backup on disk. Erroring there propagated out of
        // the Tauri setup hook and left the app permanently unlaunchable, so the
        // migration finishes instead: the older backup is never overwritten, a
        // fresh snapshot lands beside it, and the source is retired.
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("search_index.db");
        let backup = dir.path().join("search_index.db.migrated");
        let legacy = rusqlite::Connection::open(&source).unwrap();
        legacy
            .execute_batch(
                "CREATE TABLE search_favorites (object_id TEXT PRIMARY KEY);
            INSERT INTO search_favorites VALUES ('favorite');",
            )
            .unwrap();
        drop(legacy);
        // A real SQLite backup, as an earlier interrupted run would have left:
        // this is what makes `VACUUM INTO` report "output file already exists".
        let earlier = rusqlite::Connection::open(&backup).unwrap();
        earlier
            .execute_batch(
                "CREATE TABLE sentinel (id TEXT); INSERT INTO sentinel VALUES ('earlier');",
            )
            .unwrap();
        drop(earlier);

        let store = crate::storage::create_test_store();
        let conn = store.conn().unwrap();
        migrate_legacy_search_index_db(dir.path(), &conn).unwrap();

        assert!(!source.exists(), "source must be retired");
        // The older backup is never overwritten.
        let earlier = rusqlite::Connection::open(&backup).unwrap();
        let sentinel: String = earlier
            .query_row("SELECT id FROM sentinel", [], |r| r.get(0))
            .unwrap();
        assert_eq!(sentinel, "earlier");
        drop(earlier);
        // A fresh snapshot lands beside it, holding the source's data.
        let fresh = dir.path().join("search_index.db.migrated.2");
        let snapshot = rusqlite::Connection::open(&fresh).unwrap();
        let favorites: i64 = snapshot
            .query_row("SELECT COUNT(*) FROM search_favorites", [], |r| r.get(0))
            .unwrap();
        assert_eq!(favorites, 1);
        drop(snapshot);
        assert!(load_favorites_from_db(&conn).unwrap().contains("favorite"));
        // Idempotent: nothing left to do on the next launch.
        migrate_legacy_search_index_db(dir.path(), &conn).unwrap();
    }

    #[test]
    fn legacy_migration_rejects_invalid_rows_without_retiring_source() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("search_index.db");
        let legacy = rusqlite::Connection::open(&source).unwrap();
        legacy.execute_batch("CREATE TABLE search_items (id TEXT PRIMARY KEY, category TEXT NOT NULL, data TEXT NOT NULL);
            INSERT INTO search_items VALUES ('bad', 'command', 'invalid json');").unwrap();
        drop(legacy);
        let store = crate::storage::create_test_store();
        assert!(migrate_legacy_search_index_db(dir.path(), &store.conn().unwrap()).is_err());
        assert!(source.exists());
    }
    #[test]
    fn search_error_severities() {
        use crate::diagnostics::{HasSeverity, Severity};
        assert_eq!(SearchError::LockError.severity(), Severity::Fatal);
        assert_eq!(
            SearchError::NotFound("x".into()).severity(),
            Severity::Warning
        );
        assert_eq!(SearchError::Other("y".into()).severity(), Severity::Error);
    }

    #[test]
    fn search_error_kinds() {
        use crate::diagnostics::HasSeverity;
        assert_eq!(SearchError::LockError.kind(), "search_lock_poisoned");
        assert_eq!(SearchError::NotFound("x".into()).kind(), "search_not_found");
        assert_eq!(SearchError::Other("x".into()).kind(), "search_other");
    }

    #[test]
    fn search_error_serializes_diagnostic_shape() {
        let v = serde_json::to_value(SearchError::NotFound("item".into())).unwrap();
        assert_eq!(v["kind"], "search_not_found");
        assert_eq!(v["severity"], "warning");
        assert_eq!(v["context"]["target"], "item");
    }

    use crate::aliases::AliasState;

    fn fresh_search_state_with(items: Vec<SearchableItem>) -> SearchState {
        let state = SearchState::new_for_test();
        *state.items.write().unwrap() = items;
        state
    }

    #[test]
    fn merged_search_returns_alias_match_for_command_with_trailing_space() {
        let cmd = SearchableItem::Command(super::models::Command {
            id: "cmd_clip_history".into(),
            name: "Clipboard History".into(),
            extension: "clipboard".into(),
            trigger: "clipboard".into(),
            command_type: "command".into(),
            usage_count: 0,
            icon: None,
            last_used_at: None,
            subtitle: None,
            type_label: None,
            has_arguments: false,
            is_dynamic: false,
        });
        let search_state = fresh_search_state_with(vec![cmd]);
        let alias_state = AliasState::new_for_test();
        alias_state
            .set_alias("cmd_clip_history", "cl", "Clipboard History", "command", 1)
            .unwrap();

        let resp = search_state
            .merged_search_with_aliases("cl ", vec![], 10, &alias_state, &[])
            .unwrap();

        let alias_match = resp.alias_match.expect("expected alias match");
        assert_eq!(alias_match.object_id, "cmd_clip_history");
        assert_eq!(alias_match.item_type, "command");
        assert!(alias_match.auto_execute);
    }

    #[test]
    fn merged_search_alias_match_no_auto_execute_for_application() {
        let app = SearchableItem::Application(super::models::Application {
            id: "app_finder".into(),
            name: "Finder".into(),
            path: "/System/Library/CoreServices/Finder.app".into(),
            usage_count: 0,
            icon: None,
            last_used_at: None,
            bundle_id: None,
            exe_name: None,
        });
        let search_state = fresh_search_state_with(vec![app]);
        let alias_state = AliasState::new_for_test();
        alias_state
            .set_alias("app_finder", "f", "Finder", "application", 1)
            .unwrap();

        let resp = search_state
            .merged_search_with_aliases("f ", vec![], 10, &alias_state, &[])
            .unwrap();
        let alias_match = resp.alias_match.expect("expected alias match");
        assert_eq!(alias_match.item_type, "application");
        assert!(!alias_match.auto_execute);
    }

    #[test]
    fn mark_running_flags_only_apps_in_the_snapshot() {
        use crate::app_events::AppPresenceQuery;
        // bundle_id and exe_name share the key so the test holds on every OS.
        let app = |id: &str, key: &str| {
            SearchableItem::Application(super::models::Application {
                id: id.into(),
                name: id.into(),
                path: format!("/{id}.app"),
                usage_count: 0,
                icon: None,
                last_used_at: None,
                bundle_id: Some(key.into()),
                exe_name: Some(key.into()),
            })
        };
        let search_state =
            fresh_search_state_with(vec![app("app_finder", "finder"), app("app_notes", "notes")]);
        let mut results = search_state.search("").unwrap();
        let running =
            crate::app_events::fake::FakePresenceQuery::with_running(["finder"]).running_keys();

        search_state.mark_running(&mut results, &running).unwrap();

        let flag = |id: &str| {
            results
                .iter()
                .find(|r| r.object_id == id)
                .unwrap()
                .is_running
        };
        assert!(flag("app_finder"));
        assert!(!flag("app_notes"));
    }

    #[test]
    fn merged_search_no_alias_match_when_query_has_no_alias() {
        let search_state = fresh_search_state_with(vec![]);
        let alias_state = AliasState::new_for_test();
        let resp = search_state
            .merged_search_with_aliases("nothing", vec![], 10, &alias_state, &[])
            .unwrap();
        assert!(resp.alias_match.is_none());
    }

    #[test]
    fn merged_search_decorates_results_with_alias_field() {
        let app = SearchableItem::Application(super::models::Application {
            id: "app_finder".into(),
            name: "Finder".into(),
            path: "/X.app".into(),
            usage_count: 0,
            icon: None,
            last_used_at: None,
            bundle_id: None,
            exe_name: None,
        });
        let search_state = fresh_search_state_with(vec![app]);
        let alias_state = AliasState::new_for_test();
        alias_state
            .set_alias("app_finder", "f", "Finder", "application", 1)
            .unwrap();

        let resp = search_state
            .merged_search_with_aliases("Finder", vec![], 10, &alias_state, &[])
            .unwrap();
        let finder = resp
            .results
            .iter()
            .find(|r| r.object_id == "app_finder")
            .unwrap();
        assert_eq!(finder.alias.as_deref(), Some("f"));
    }

    fn ext_result(
        object_id: &str,
        name: &str,
        score: f32,
        priority: Option<models::ResultPriority>,
    ) -> models::ExternalSearchResult {
        models::ExternalSearchResult {
            object_id: object_id.to_string(),
            name: name.to_string(),
            description: None,
            result_type: "command".to_string(),
            score,
            icon: None,
            extension_id: Some("test-ext".to_string()),
            category: Some("extension".to_string()),
            style: None,
            priority,
        }
    }

    #[test]
    fn merged_search_frequently_used_app_beats_fresh_extension_score() {
        let state = make_state();
        let now_ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as u32;
        state
            .index_one(SearchableItem::Application(models::Application {
                id: "app_slack".to_string(),
                name: "Slack".to_string(),
                path: "/Applications/Slack.app".to_string(),
                usage_count: 20,
                icon: None,
                last_used_at: Some(now_ts),
                bundle_id: None,
                exe_name: None,
            }))
            .unwrap();

        let external = vec![ext_result("ext_slack_chan_0", "Slack channel", 1.0, None)];
        let results = state.merged_search("slack", external, 10, &[]).unwrap();
        assert!(!results.is_empty());
        assert_eq!(
            results[0].object_id, "app_slack",
            "High-frecency app (tier 1 exact) must beat extension with score 1.0 (tier 3/4)"
        );
    }

    #[test]
    fn merged_search_extension_exact_title_beats_fuzzy_app() {
        let state = make_state();
        // "SlackHQ" fuzzy-matches "Slack" and scores well on skim; the external
        // result is an exact title hit at a deliberately low ext score.
        // Current score-sort puts the high-skim app first; tier ranker reverses it.
        state.index_one(app("app_slackhq", "SlackHQ", 0)).unwrap();

        let external = vec![ext_result("ext_slack_0", "Slack", 0.0001, None)];
        let results = state.merged_search("Slack", external, 10, &[]).unwrap();
        assert!(!results.is_empty());
        assert_eq!(
            results[0].object_id, "ext_slack_0",
            "Extension exact title match (tier 1) must beat fuzzy app match (tier 3)"
        );
    }

    #[test]
    fn merged_search_within_tier1_higher_frecency_wins() {
        // Two apps both named "Mail" — both are exact tier-1 hits.
        // Within tier 1, frecency must break the tie (higher usage first).
        // Current code already does frecency tiebreak, so this passes pre-ranker.
        // Post-ranker it must also pass — this is a non-regression contract.
        // We verify it now so the worker cannot inadvertently break it.
        let state = make_state();
        state.index_one(app("app_mail_a", "Mail", 5)).unwrap();
        state.index_one(app("app_mail_b", "Mail", 0)).unwrap();

        // Inject a high-scored extension result with a different name to ensure
        // the two Mail apps still rank by frecency in current score-sort path too.
        // Note: this test PASSES before the ranker and MUST still pass after.
        // It is included as a non-regression check (required by plan step 3).
        let results = state.merged_search("Mail", vec![], 10, &[]).unwrap();
        assert!(!results.is_empty());
        assert_eq!(
            results[0].object_id, "app_mail_a",
            "Within tier 1, higher frecency (usage 5) must beat lower frecency (usage 0)"
        );
    }

    #[test]
    fn merged_search_pinned_result_pins_to_top() {
        let state = make_state();
        let now_ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as u32;
        state
            .index_one(SearchableItem::Application(models::Application {
                id: "app_calculator".to_string(),
                name: "Calculator".to_string(),
                path: "/Applications/Calculator.app".to_string(),
                usage_count: 10,
                icon: None,
                last_used_at: Some(now_ts),
                bundle_id: None,
                exe_name: None,
            }))
            .unwrap();

        // score: 0.0 so the current code ranks it BELOW the Calculator app;
        // only the tier ranker (tier 0) lifts it to position 0.
        let external = vec![ext_result(
            "ext_calc_42_0",
            "42",
            0.0,
            Some(models::ResultPriority::Top),
        )];
        let results = state
            .merged_search("Calculator", external, 10, &[])
            .unwrap();
        assert!(results.len() >= 2);
        assert_eq!(
            results[0].object_id, "ext_calc_42_0",
            "Pinned (tier 0) external result must sit above tier-1 Calculator app"
        );
        assert_eq!(
            results[1].object_id, "app_calculator",
            "Calculator app (tier 1 exact) must be second"
        );
    }

    #[test]
    fn merged_search_pinned_overrides_high_frecency_app() {
        let state = make_state();
        let now_ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as u32;
        state
            .index_one(SearchableItem::Application(models::Application {
                id: "app_safari_big".to_string(),
                name: "Safari".to_string(),
                path: "/Applications/Safari.app".to_string(),
                usage_count: 100,
                icon: None,
                last_used_at: Some(now_ts),
                bundle_id: None,
                exe_name: None,
            }))
            .unwrap();

        // score: 0.0 so current code never puts this first;
        // only tier 0 (pinned) lifts it above the high-frecency app.
        let external = vec![ext_result(
            "ext_pinned_0",
            "Pinned Result",
            0.0,
            Some(models::ResultPriority::Top),
        )];
        let results = state.merged_search("Safari", external, 10, &[]).unwrap();
        assert!(!results.is_empty());
        assert_eq!(
            results[0].object_id, "ext_pinned_0",
            "Pinned (tier 0) result must beat app with usage_count 100 at tier 1"
        );
    }

    // ------------------------------------------------------------------
    // SearchResult.tier — exposes the tier merged_search already computes
    // internally, so the frontend can stop re-deriving it with its own
    // substring-based approximation (rust-first audit #2).
    // ------------------------------------------------------------------

    #[test]
    fn merged_search_exact_title_match_has_tier_exact_title() {
        let state = make_state();
        state.index_one(app("app_safari", "Safari", 0)).unwrap();
        let results = state.merged_search("Safari", vec![], 10, &[]).unwrap();
        let hit = results
            .iter()
            .find(|r| r.object_id == "app_safari")
            .unwrap();
        assert_eq!(hit.tier, ranker::Tier::ExactTitle as u8);
    }

    #[test]
    fn merged_search_pinned_external_result_has_tier_pinned() {
        let state = make_state();
        let external = vec![ext_result(
            "ext_calc_42_0",
            "42",
            0.0,
            Some(models::ResultPriority::Top),
        )];
        let results = state.merged_search("anything", external, 10, &[]).unwrap();
        let hit = results
            .iter()
            .find(|r| r.object_id == "ext_calc_42_0")
            .unwrap();
        assert_eq!(hit.tier, ranker::Tier::Pinned as u8);
    }

    #[test]
    fn merged_search_subtitle_match_has_tier_subtitle_or_keyword() {
        // Indexed items can't reach this tier through merged_search: the
        // title-only skim prefilter in `search()` and classify()'s own
        // title-fuzzy check run the same algorithm on the same title, so they
        // always agree. Only external results (added unconditionally, no
        // prefilter) can fall through title-fuzzy and land on subtitle/keyword.
        let state = make_state();
        let external = vec![models::ExternalSearchResult {
            object_id: "ext_slack_0".to_string(),
            name: "Slack".to_string(), // no 't', 'e', 'a', or 'm' — title-fuzzy can't match "team"
            description: Some("Team chat".to_string()),
            result_type: "command".to_string(),
            score: 0.5,
            icon: None,
            extension_id: Some("test-ext".to_string()),
            category: Some("extension".to_string()),
            style: None,
            priority: None,
        }];
        let results = state.merged_search("team", external, 10, &[]).unwrap();
        let hit = results
            .iter()
            .find(|r| r.object_id == "ext_slack_0")
            .unwrap();
        assert_eq!(hit.tier, ranker::Tier::SubtitleOrKeyword as u8);
    }

    #[test]
    fn merged_search_backfill_items_have_tier_frecency_only() {
        let state = make_state();
        state
            .index_one(app("app_unrelated", "Unrelated App", 5))
            .unwrap();
        // Query matches nothing, so the only results are frecency backfill.
        let results = state
            .merged_search("zzz_no_match_zzz", vec![], 5, &[])
            .unwrap();
        assert!(!results.is_empty());
        assert!(results
            .iter()
            .all(|r| r.tier == ranker::Tier::FrecencyOnly as u8));
    }

    // ------------------------------------------------------------------
    // Disabled-application filtering (rust-first audit #4) — Settings →
    // Applications → enabled toggle. App stays indexed so toggling is
    // instant; merged_search hides it before backfill/truncate so a
    // disabled app never silently eats a results slot.
    // ------------------------------------------------------------------

    #[test]
    fn merged_search_filters_out_disabled_applications() {
        let state = make_state();
        state.index_one(app("app_finder", "Finder", 0)).unwrap();
        state
            .index_one(app("app_finder2", "Finder Two", 0))
            .unwrap();

        let disabled = vec!["app_finder".to_string()];
        let results = state
            .merged_search("Finder", vec![], 10, &disabled)
            .unwrap();

        assert!(results.iter().all(|r| r.object_id != "app_finder"));
        assert!(results.iter().any(|r| r.object_id == "app_finder2"));
    }

    #[test]
    fn merged_search_disabled_app_filter_does_not_steal_backfill_slot() {
        let state = make_state();
        state.index_one(app("app_disabled", "Zeta", 0)).unwrap();
        state.index_one(app("app_enabled", "Eta", 0)).unwrap();

        let disabled = vec!["app_disabled".to_string()];
        // Query matches nothing, so both apps would only appear via backfill.
        let results = state
            .merged_search("zzz_no_match_zzz", vec![], 2, &disabled)
            .unwrap();

        assert!(results.iter().any(|r| r.object_id == "app_enabled"));
        assert!(results.iter().all(|r| r.object_id != "app_disabled"));
    }

    #[test]
    fn merged_search_filters_results_from_disabled_extensions() {
        let state = make_state();
        let external = vec![models::ExternalSearchResult {
            object_id: "calculator:result".to_string(),
            name: "42".to_string(),
            description: None,
            result_type: "command".to_string(),
            score: 1.0,
            icon: None,
            extension_id: Some("calculator".to_string()),
            category: Some("extension".to_string()),
            style: None,
            priority: None,
        }];
        let disabled_extensions = vec!["calculator".to_string()];

        let results = state
            .merged_search_filtered("6 * 7", external, 10, &[], &disabled_extensions)
            .unwrap();

        assert!(results
            .iter()
            .all(|result| result.extension_id.as_deref() != Some("calculator")));
    }

    #[test]
    fn merged_search_filters_file_search_commands_when_disabled() {
        let state = make_state();
        let external = vec![models::ExternalSearchResult {
            object_id: "cmd_file-search_show-files".to_string(),
            name: "Search Files".to_string(),
            description: Some("Search files by name".to_string()),
            result_type: "command".to_string(),
            score: 1.0,
            icon: Some("icon:folder-search".to_string()),
            extension_id: Some("file-search".to_string()),
            category: Some("extension".to_string()),
            style: None,
            priority: None,
        }];
        let disabled_extensions = vec!["file-search".to_string()];

        let results = state
            .merged_search_filtered("files", external, 10, &[], &disabled_extensions)
            .unwrap();

        assert!(results
            .iter()
            .all(|result| result.extension_id.as_deref() != Some("file-search")));
    }

    #[test]
    fn merged_search_filters_optional_builtins_commands_when_disabled() {
        let state = make_state();
        let external = vec![
            models::ExternalSearchResult {
                object_id: "cmd_notes_open-notes".to_string(),
                name: "Notes".to_string(),
                description: Some("Browse notes".to_string()),
                result_type: "command".to_string(),
                score: 1.0,
                icon: Some("icon:type".to_string()),
                extension_id: Some("notes".to_string()),
                category: Some("extension".to_string()),
                style: None,
                priority: None,
            },
            models::ExternalSearchResult {
                object_id: "cmd_runs_open-runs".to_string(),
                name: "Runs".to_string(),
                description: Some("Open runs".to_string()),
                result_type: "command".to_string(),
                score: 1.0,
                icon: Some("icon:activity".to_string()),
                extension_id: Some("runs".to_string()),
                category: Some("extension".to_string()),
                style: None,
                priority: None,
            },
            models::ExternalSearchResult {
                object_id: "cmd_snippets_open-snippets".to_string(),
                name: "Snippets".to_string(),
                description: Some("Manage snippets".to_string()),
                result_type: "command".to_string(),
                score: 1.0,
                icon: Some("icon:snippets".to_string()),
                extension_id: Some("snippets".to_string()),
                category: Some("extension".to_string()),
                style: None,
                priority: None,
            },
            models::ExternalSearchResult {
                object_id: "cmd_store_browse".to_string(),
                name: "Browse Extension Store".to_string(),
                description: Some("Find extensions".to_string()),
                result_type: "command".to_string(),
                score: 1.0,
                icon: Some("icon:store".to_string()),
                extension_id: Some("store".to_string()),
                category: Some("extension".to_string()),
                style: None,
                priority: None,
            },
            models::ExternalSearchResult {
                object_id: "cmd_walkthrough_show-walkthrough".to_string(),
                name: "Walkthrough".to_string(),
                description: Some("Learn Asyar".to_string()),
                result_type: "command".to_string(),
                score: 1.0,
                icon: Some("icon:star".to_string()),
                extension_id: Some("walkthrough".to_string()),
                category: Some("extension".to_string()),
                style: None,
                priority: None,
            },
            models::ExternalSearchResult {
                object_id: "cmd_agents_open".to_string(),
                name: "Agents".to_string(),
                description: Some("AI agents".to_string()),
                result_type: "command".to_string(),
                score: 1.0,
                icon: Some("icon:bot".to_string()),
                extension_id: Some("agents".to_string()),
                category: Some("extension".to_string()),
                style: None,
                priority: None,
            },
            models::ExternalSearchResult {
                object_id: "cmd_calculator_calculate".to_string(),
                name: "Calculator".to_string(),
                description: Some("Evaluate math".to_string()),
                result_type: "command".to_string(),
                score: 1.0,
                icon: Some("icon:calculator".to_string()),
                extension_id: Some("calculator".to_string()),
                category: Some("extension".to_string()),
                style: None,
                priority: None,
            },
            models::ExternalSearchResult {
                object_id: "cmd_mcp_servers".to_string(),
                name: "MCP Servers".to_string(),
                description: Some("Manage MCP".to_string()),
                result_type: "command".to_string(),
                score: 1.0,
                icon: Some("icon:server".to_string()),
                extension_id: Some("mcp".to_string()),
                category: Some("extension".to_string()),
                style: None,
                priority: None,
            },
            models::ExternalSearchResult {
                object_id: "cmd_portals_manage".to_string(),
                name: "Portals".to_string(),
                description: Some("Web portals".to_string()),
                result_type: "command".to_string(),
                score: 1.0,
                icon: Some("icon:globe".to_string()),
                extension_id: Some("portals".to_string()),
                category: Some("extension".to_string()),
                style: None,
                priority: None,
            },
            models::ExternalSearchResult {
                object_id: "cmd_scripts_library".to_string(),
                name: "Scripts Library".to_string(),
                description: Some("Run scripts".to_string()),
                result_type: "command".to_string(),
                score: 1.0,
                icon: Some("icon:terminal".to_string()),
                extension_id: Some("scripts".to_string()),
                category: Some("extension".to_string()),
                style: None,
                priority: None,
            },
            models::ExternalSearchResult {
                object_id: "cmd_shortcuts_manage".to_string(),
                name: "Shortcuts".to_string(),
                description: Some("Manage shortcuts".to_string()),
                result_type: "command".to_string(),
                score: 1.0,
                icon: Some("icon:keyboard".to_string()),
                extension_id: Some("shortcuts".to_string()),
                category: Some("extension".to_string()),
                style: None,
                priority: None,
            },
            models::ExternalSearchResult {
                object_id: "cmd_window-management_presets".to_string(),
                name: "Window Presets".to_string(),
                description: Some("Manage windows".to_string()),
                result_type: "command".to_string(),
                score: 1.0,
                icon: Some("icon:layout".to_string()),
                extension_id: Some("window-management".to_string()),
                category: Some("extension".to_string()),
                style: None,
                priority: None,
            },
        ];
        let disabled_extensions = vec![
            "notes".to_string(),
            "runs".to_string(),
            "snippets".to_string(),
            "store".to_string(),
            "walkthrough".to_string(),
            "agents".to_string(),
            "calculator".to_string(),
            "mcp".to_string(),
            "portals".to_string(),
            "scripts".to_string(),
            "shortcuts".to_string(),
            "window-management".to_string(),
        ];

        let results = state
            .merged_search_filtered("test", external, 20, &[], &disabled_extensions)
            .unwrap();

        for id in [
            "notes",
            "runs",
            "snippets",
            "store",
            "walkthrough",
            "agents",
            "calculator",
            "mcp",
            "portals",
            "scripts",
            "shortcuts",
            "window-management",
        ] {
            assert!(results
                .iter()
                .all(|result| result.extension_id.as_deref() != Some(id)));
        }
    }

    // ------------------------------------------------------------------
    // Alias pin-to-top (rust-first audit #4) — previously done in TS via
    // splice/unshift on the orchestrator after merged_search returned.
    // ------------------------------------------------------------------

    #[test]
    fn merged_search_with_aliases_pins_alias_match_to_top_when_not_first() {
        let other = SearchableItem::Application(super::models::Application {
            id: "app_other".into(),
            name: "Other".into(),
            path: "/Applications/Other.app".into(),
            usage_count: 100,
            icon: None,
            last_used_at: None,
            bundle_id: None,
            exe_name: None,
        });
        let clip_cmd = SearchableItem::Command(super::models::Command {
            id: "cmd_clip_history".into(),
            name: "Clipboard History".into(),
            extension: "clipboard".into(),
            trigger: "clipboard".into(),
            command_type: "command".into(),
            usage_count: 0,
            icon: None,
            last_used_at: None,
            subtitle: None,
            type_label: None,
            has_arguments: false,
            is_dynamic: false,
        });
        let search_state = fresh_search_state_with(vec![other, clip_cmd]);
        let alias_state = AliasState::new_for_test();
        alias_state
            .set_alias("cmd_clip_history", "cl", "Clipboard History", "command", 1)
            .unwrap();

        let resp = search_state
            .merged_search_with_aliases("cl", vec![], 10, &alias_state, &[])
            .unwrap();

        assert_eq!(
            resp.results[0].object_id, "cmd_clip_history",
            "alias match without auto-execute must be pinned to position 0"
        );
    }

    fn alias_test_app(id: &str, name: &str, usage: u32) -> SearchableItem {
        SearchableItem::Application(super::models::Application {
            id: id.into(),
            name: name.into(),
            path: format!("/Applications/{name}.app"),
            usage_count: usage,
            icon: None,
            last_used_at: None,
            bundle_id: None,
            exe_name: None,
        })
    }

    #[test]
    fn alias_pin_promotes_backfilled_row_to_pinned_tier() {
        let search_state = fresh_search_state_with(vec![
            alias_test_app("app_keeping", "KeepingYouAwake", 5),
            alias_test_app("app_finder", "Finder", 3),
            alias_test_app("app_notes", "Notes", 2),
        ]);
        let alias_state = AliasState::new_for_test();
        alias_state
            .set_alias("app_keeping", "amphe", "KeepingYouAwake", "application", 1)
            .unwrap();

        let resp = search_state
            .merged_search_with_aliases("amphe", vec![], 10, &alias_state, &[])
            .unwrap();

        assert_eq!(resp.results[0].object_id, "app_keeping");
        assert_eq!(resp.results[0].tier, ranker::Tier::Pinned as u8);
        assert_eq!(resp.results[0].score, 1.0);
    }

    fn alias_test_cmd(id: &str, name: &str, extension: &str) -> SearchableItem {
        SearchableItem::Command(super::models::Command {
            id: id.into(),
            name: name.into(),
            extension: extension.into(),
            trigger: name.into(),
            command_type: "command".into(),
            usage_count: 0,
            icon: None,
            last_used_at: None,
            subtitle: None,
            type_label: None,
            has_arguments: false,
            is_dynamic: false,
        })
    }

    /// Twelve frecent filler apps (more than `min_results` below), so a
    /// zero-usage target is neither ranked for the query nor backfilled.
    fn crowded_index(target: SearchableItem) -> SearchState {
        let mut items: Vec<SearchableItem> = (0..12)
            .map(|i| alias_test_app(&format!("app_f{i}"), &format!("Filler{i:02}"), 10 + i))
            .collect();
        items.push(target);
        fresh_search_state_with(items)
    }

    fn count_of(resp: &models::MergedSearchResponse, id: &str) -> usize {
        resp.results.iter().filter(|r| r.object_id == id).count()
    }

    #[test]
    fn alias_target_not_ranked_and_not_frecent_is_injected_at_top() {
        let search_state = crowded_index(alias_test_app("app_zeta", "Zeta Tool", 0));
        let alias_state = AliasState::new_for_test();
        alias_state
            .set_alias("app_zeta", "amphe", "Zeta Tool", "application", 1)
            .unwrap();

        let resp = search_state
            .merged_search_with_aliases("amphe", vec![], 10, &alias_state, &[])
            .unwrap();

        assert_eq!(resp.results[0].object_id, "app_zeta");
        assert_eq!(resp.results[0].tier, ranker::Tier::Pinned as u8);
        assert_eq!(resp.results[0].alias.as_deref(), Some("amphe"));
        assert_eq!(
            resp.results[0].path.as_deref(),
            Some("/Applications/Zeta Tool.app"),
            "an application row needs its path or Enter cannot open it"
        );
        assert!(resp.alias_match.is_some());
    }

    #[test]
    fn alias_target_disabled_application_is_not_injected() {
        let search_state = crowded_index(alias_test_app("app_zeta", "Zeta Tool", 0));
        let alias_state = AliasState::new_for_test();
        alias_state
            .set_alias("app_zeta", "amphe", "Zeta Tool", "application", 1)
            .unwrap();

        let resp = search_state
            .merged_search_with_aliases(
                "amphe",
                vec![],
                10,
                &alias_state,
                &["app_zeta".to_string()],
            )
            .unwrap();

        assert_eq!(count_of(&resp, "app_zeta"), 0);
    }

    #[test]
    fn alias_target_of_disabled_extension_is_not_injected() {
        let search_state = crowded_index(alias_test_app("cmd_unused", "Unused", 0));
        search_state
            .index_one(alias_test_cmd("cmd_ext_zeta", "Zeta", "ext_x"))
            .unwrap();
        let alias_state = AliasState::new_for_test();
        alias_state
            .set_alias("cmd_ext_zeta", "amphe", "Zeta", "command", 1)
            .unwrap();

        let resp = search_state
            .merged_search_with_aliases_filtered(
                "amphe",
                vec![],
                10,
                &alias_state,
                &[],
                &["ext_x".to_string()],
            )
            .unwrap();

        assert_eq!(count_of(&resp, "cmd_ext_zeta"), 0);
    }

    #[test]
    fn alias_target_already_present_is_not_duplicated() {
        let search_state = fresh_search_state_with(vec![alias_test_app("app_finder", "Finder", 3)]);
        let alias_state = AliasState::new_for_test();
        alias_state
            .set_alias("app_finder", "fin", "Finder", "application", 1)
            .unwrap();

        let resp = search_state
            .merged_search_with_aliases("fin", vec![], 10, &alias_state, &[])
            .unwrap();

        assert_eq!(count_of(&resp, "app_finder"), 1);
        assert_eq!(resp.results[0].object_id, "app_finder");
    }

    #[test]
    fn command_alias_with_trailing_space_injects_target_and_keeps_auto_execute() {
        let search_state = crowded_index(alias_test_cmd("cmd_ext_zeta", "Zeta", "ext_x"));
        let alias_state = AliasState::new_for_test();
        alias_state
            .set_alias("cmd_ext_zeta", "zzq", "Zeta", "command", 1)
            .unwrap();

        let resp = search_state
            .merged_search_with_aliases("zzq ", vec![], 10, &alias_state, &[])
            .unwrap();

        assert_eq!(count_of(&resp, "cmd_ext_zeta"), 1);
        assert_eq!(resp.results[0].object_id, "cmd_ext_zeta");
        assert_eq!(resp.results[0].tier, ranker::Tier::Pinned as u8);
        assert!(resp.results[0].score >= 0.0);
        assert!(resp.alias_match.expect("alias match").auto_execute);
    }

    fn file_row(id: &str) -> SearchResult {
        SearchResult {
            object_id: id.into(),
            name: id.into(),
            result_type: "file".into(),
            score: 0.5,
            path: Some(format!("/home/me/{id}")),
            icon: None,
            extension_id: Some("file-search".into()),
            description: None,
            type_label: None,
            has_arguments: false,
            favorite: false,
            style: None,
            alias: None,
            tier: ranker::Tier::Files as u8,
            is_running: false,
        }
    }

    #[test]
    fn reported_case_alias_beats_inline_files() {
        // Issue #978: alias `amphe` -> KeepingYouAwake, whose name does not
        // contain the alias, so only backfill carries it. Files used to be
        // spliced above it.
        let search_state = fresh_search_state_with(vec![
            alias_test_app("app_keeping", "KeepingYouAwake", 5),
            alias_test_app("app_finder", "Finder", 3),
            alias_test_app("app_notes", "Notes", 2),
        ]);
        let alias_state = AliasState::new_for_test();
        alias_state
            .set_alias("app_keeping", "amphe", "KeepingYouAwake", "application", 1)
            .unwrap();
        let mut resp = search_state
            .merged_search_with_aliases("amphe", vec![], 10, &alias_state, &[])
            .unwrap();

        let files = (0..4).map(|i| file_row(&format!("file_{i}"))).collect();
        file_search_inline::splice_file_rows(&mut resp.results, files);
        resp.results.truncate(20);

        assert_eq!(resp.results[0].object_id, "app_keeping");
        assert!(resp.results[1..5].iter().all(|r| r.result_type == "file"));
        assert!(resp.results.len() <= 20);
    }

    #[test]
    fn short_alias_stays_first_and_adds_no_file_rows() {
        let search_state = fresh_search_state_with(vec![
            alias_test_cmd("cmd_search_files", "Search Files", "file-search"),
            alias_test_app("app_finder", "Finder", 3),
        ]);
        let alias_state = AliasState::new_for_test();
        alias_state
            .set_alias("cmd_search_files", "f", "Search Files", "command", 1)
            .unwrap();
        let mut resp = search_state
            .merged_search_with_aliases("f", vec![], 10, &alias_state, &[])
            .unwrap();

        let index = crate::file_index::service::FileIndexState::new(
            crate::file_index::types::FileIndexConfig::default(),
        );
        let inserted = file_search_inline::append_inline_file_results(
            &mut resp.results,
            "f",
            &index,
            100,
            None,
        );

        assert_eq!(inserted, 0);
        assert_eq!(resp.results[0].object_id, "cmd_search_files");
    }

    #[test]
    fn merged_search_with_aliases_pin_is_noop_when_match_object_missing() {
        let search_state = fresh_search_state_with(vec![]);
        let alias_state = AliasState::new_for_test();
        // Orphaned alias — its object_id isn't indexed. Pin step must not
        // panic when the find-by-id comes up empty.
        alias_state
            .set_alias("cmd_missing", "mi", "Missing", "command", 1)
            .unwrap();

        let resp = search_state
            .merged_search_with_aliases("mi", vec![], 10, &alias_state, &[])
            .unwrap();

        assert!(resp.results.is_empty());
    }

    // ------------------------------------------------------------------
    // Dynamic command integration
    // ------------------------------------------------------------------

    use crate::extensions::dynamic_commands::RegisteredCommand;

    fn rc(id: &str, name: &str) -> RegisteredCommand {
        RegisteredCommand {
            id: id.to_string(),
            name: name.to_string(),
            description: None,
            icon: None,
            type_label: None,
            arguments: vec![],
            require_any_of: None,
        }
    }

    #[test]
    fn dynamic_object_id_uses_dyn_infix() {
        let id = SearchState::dynamic_object_id("org.author.shortcuts", "uuid-1");
        assert_eq!(id, "cmd_org.author.shortcuts_dyn_uuid-1");
    }

    #[test]
    fn replace_dynamic_commands_indexes_all_with_dyn_infix() {
        let state = make_state();
        let regs = vec![rc("a", "Alpha"), rc("b", "Beta")];
        state.replace_dynamic_commands("ext1", &regs).unwrap();

        let ids = state.all_ids().unwrap();
        assert!(ids.contains("cmd_ext1_dyn_a"));
        assert!(ids.contains("cmd_ext1_dyn_b"));
    }

    #[test]
    fn replace_dynamic_commands_marks_items_as_dynamic() {
        let state = make_state();
        state
            .replace_dynamic_commands("ext1", &[rc("a", "Alpha")])
            .unwrap();

        let guard = state.items.read().unwrap();
        let item = guard
            .iter()
            .find(|i| i.id() == "cmd_ext1_dyn_a")
            .expect("dynamic item indexed");
        match item {
            SearchableItem::Command(c) => assert!(c.is_dynamic),
            _ => panic!("expected Command variant"),
        }
    }

    #[test]
    fn replace_dynamic_commands_removes_stale() {
        let state = make_state();
        state
            .replace_dynamic_commands("ext1", &[rc("a", "Alpha"), rc("b", "Beta")])
            .unwrap();

        // Replace with only 'a' present — 'b' should be removed.
        state
            .replace_dynamic_commands("ext1", &[rc("a", "Alpha")])
            .unwrap();

        let ids = state.all_ids().unwrap();
        assert!(ids.contains("cmd_ext1_dyn_a"));
        assert!(!ids.contains("cmd_ext1_dyn_b"));
    }

    #[test]
    fn replace_dynamic_commands_with_empty_list_removes_all() {
        let state = make_state();
        state
            .replace_dynamic_commands("ext1", &[rc("a", "Alpha")])
            .unwrap();
        state.replace_dynamic_commands("ext1", &[]).unwrap();

        let ids = state.all_ids().unwrap();
        assert!(!ids.iter().any(|id| id.starts_with("cmd_ext1_dyn_")));
    }

    #[test]
    fn replace_dynamic_commands_does_not_affect_manifest_commands_for_same_extension() {
        let state = make_state();

        // Manifest command for ext1
        state.index_one(cmd("cmd_ext1_open", "Open", 5)).unwrap();

        // Add then clear dynamic commands for the same extension
        state
            .replace_dynamic_commands("ext1", &[rc("d1", "Dynamic 1")])
            .unwrap();
        state.replace_dynamic_commands("ext1", &[]).unwrap();

        let ids = state.all_ids().unwrap();
        assert!(
            ids.contains("cmd_ext1_open"),
            "manifest command must remain"
        );
    }

    #[test]
    fn replace_dynamic_commands_does_not_affect_other_extensions() {
        let state = make_state();
        state
            .replace_dynamic_commands("ext-a", &[rc("a1", "A1")])
            .unwrap();
        state
            .replace_dynamic_commands("ext-b", &[rc("b1", "B1")])
            .unwrap();

        // Clear ext-a's dynamic commands.
        state.replace_dynamic_commands("ext-a", &[]).unwrap();

        let ids = state.all_ids().unwrap();
        assert!(!ids.contains("cmd_ext-a_dyn_a1"));
        assert!(ids.contains("cmd_ext-b_dyn_b1"));
    }

    #[test]
    fn replace_dynamic_commands_updates_kept_items() {
        let state = make_state();
        state
            .replace_dynamic_commands("ext1", &[rc("a", "Old name")])
            .unwrap();

        state
            .replace_dynamic_commands("ext1", &[rc("a", "New name")])
            .unwrap();

        let results = state.search("New").unwrap();
        let found = results.iter().find(|r| r.object_id == "cmd_ext1_dyn_a");
        assert!(
            found.is_some(),
            "renamed dynamic command should be findable by new name"
        );
        assert_eq!(found.unwrap().name, "New name");
    }

    #[test]
    fn replace_dynamic_commands_carries_type_label() {
        let state = make_state();
        let mut r = rc("a", "Alpha");
        r.type_label = Some("Apple Shortcut".to_string());
        state.replace_dynamic_commands("ext1", &[r]).unwrap();

        let results = state.search("Alpha").unwrap();
        let found = results
            .iter()
            .find(|r| r.object_id == "cmd_ext1_dyn_a")
            .unwrap();
        assert_eq!(found.type_label.as_deref(), Some("Apple Shortcut"));
    }

    #[test]
    fn replace_dynamic_commands_sets_has_arguments_from_the_schema() {
        let state = make_state();
        let mut with_args = rc("a", "Alpha");
        with_args.arguments = vec![crate::extensions::CommandArgument {
            name: "input".to_string(),
            argument_type: crate::extensions::CommandArgumentType::Text,
            placeholder: None,
            required: None,
            default: None,
            data: None,
            seed: None,
        }];
        let without_args = rc("b", "Alpha Beta");
        state
            .replace_dynamic_commands("ext1", &[with_args, without_args])
            .unwrap();

        let results = state.search("Alpha").unwrap();
        let a = results
            .iter()
            .find(|r| r.object_id == "cmd_ext1_dyn_a")
            .unwrap();
        let b = results
            .iter()
            .find(|r| r.object_id == "cmd_ext1_dyn_b")
            .unwrap();
        assert!(a.has_arguments);
        assert!(!b.has_arguments);
    }

    #[test]
    fn replace_dynamic_commands_carries_description_to_subtitle() {
        let state = make_state();
        let mut r = rc("a", "Alpha");
        r.description = Some("subtitle text".to_string());
        state.replace_dynamic_commands("ext1", &[r]).unwrap();

        let guard = state.items.read().unwrap();
        let item = guard.iter().find(|i| i.id() == "cmd_ext1_dyn_a").unwrap();
        match item {
            SearchableItem::Command(c) => assert_eq!(c.subtitle.as_deref(), Some("subtitle text")),
            _ => panic!("expected Command"),
        }
    }

    #[test]
    fn test_scoped_search_lists_all_commands_on_at() {
        let state = make_state();
        state.index_one(app("app_safari", "Safari", 5)).unwrap();
        state
            .index_one(SearchableItem::Command(Command {
                id: "cmd_coffee_caffeinate".to_string(),
                name: "Caffeinate".to_string(),
                extension: "org.asyar.coffee".to_string(),
                trigger: "caffeinate".to_string(),
                command_type: "command".to_string(),
                usage_count: 2,
                icon: None,
                last_used_at: None,
                subtitle: None,
                type_label: Some("Coffee".to_string()),
                has_arguments: false,
                is_dynamic: false,
            }))
            .unwrap();

        let results = state.search("@").unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].name, "Caffeinate");
        assert_eq!(results[0].result_type, "command");
    }

    #[test]
    fn test_scoped_search_filters_by_extension_name_or_id() {
        let state = make_state();
        state
            .index_one(SearchableItem::Command(Command {
                id: "cmd_coffee_caffeinate".to_string(),
                name: "Caffeinate".to_string(),
                extension: "org.asyar.coffee".to_string(),
                trigger: "caffeinate".to_string(),
                command_type: "command".to_string(),
                usage_count: 2,
                icon: None,
                last_used_at: None,
                subtitle: None,
                type_label: Some("Coffee".to_string()),
                has_arguments: false,
                is_dynamic: false,
            }))
            .unwrap();
        state
            .index_one(SearchableItem::Command(Command {
                id: "cmd_notes_new".to_string(),
                name: "New Note".to_string(),
                extension: "org.asyar.notes".to_string(),
                trigger: "new".to_string(),
                command_type: "command".to_string(),
                usage_count: 1,
                icon: None,
                last_used_at: None,
                subtitle: None,
                type_label: Some("Notes".to_string()),
                has_arguments: false,
                is_dynamic: false,
            }))
            .unwrap();

        let results = state.search("@coffee").unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].name, "Caffeinate");

        let sub_results = state.search("@coffee caff").unwrap();
        assert_eq!(sub_results.len(), 1);
        assert_eq!(sub_results[0].name, "Caffeinate");

        let mismatch = state.search("@coffee notes").unwrap();
        assert_eq!(mismatch.len(), 0);
    }

    #[test]
    fn test_scoped_search_direct_command_query() {
        let state = make_state();
        state
            .index_one(SearchableItem::Command(Command {
                id: "cmd_coffee_caffeinate".to_string(),
                name: "Caffeinate".to_string(),
                extension: "org.asyar.coffee".to_string(),
                trigger: "caffeinate".to_string(),
                command_type: "command".to_string(),
                usage_count: 2,
                icon: None,
                last_used_at: None,
                subtitle: None,
                type_label: Some("Coffee".to_string()),
                has_arguments: false,
                is_dynamic: false,
            }))
            .unwrap();
        state
            .index_one(SearchableItem::Command(Command {
                id: "cmd_system_sleep".to_string(),
                name: "Sleep".to_string(),
                extension: "system".to_string(),
                trigger: "sleep".to_string(),
                command_type: "command".to_string(),
                usage_count: 1,
                icon: None,
                last_used_at: None,
                subtitle: None,
                type_label: Some("System".to_string()),
                has_arguments: false,
                is_dynamic: false,
            }))
            .unwrap();
        state
            .index_one(SearchableItem::Command(Command {
                id: "cmd_system_empty_trash".to_string(),
                name: "Empty Trash".to_string(),
                extension: "system".to_string(),
                trigger: "empty-trash".to_string(),
                command_type: "command".to_string(),
                usage_count: 0,
                icon: None,
                last_used_at: None,
                subtitle: None,
                type_label: Some("System".to_string()),
                has_arguments: false,
                is_dynamic: false,
            }))
            .unwrap();
        state.index_one(app("app_safari", "Safari", 10)).unwrap();

        // Direct command search without knowing the extension
        let caff_results = state.search("@caff").unwrap();
        assert_eq!(caff_results.len(), 1);
        assert_eq!(caff_results[0].name, "Caffeinate");

        let sleep_results = state.search("@sleep").unwrap();
        assert_eq!(sleep_results.len(), 1);
        assert_eq!(sleep_results[0].name, "Sleep");

        // Multi-word command search
        let trash_results = state.search("@empty trash").unwrap();
        assert_eq!(trash_results.len(), 1);
        assert_eq!(trash_results[0].name, "Empty Trash");

        // Never returns applications
        let app_results = state.search("@safari").unwrap();
        assert_eq!(app_results.len(), 0);
    }

    #[test]
    fn merged_search_per_query_learning_promotes_selected_item_for_that_query_only() {
        let state = SearchState::new_for_test();
        let now = learning::now_seconds() as u32;
        state
            .batch_index(vec![
                SearchableItem::Application(models::Application {
                    id: "app_cursor".into(),
                    name: "Cursor".into(),
                    path: "/Applications/Cursor.app".into(),
                    usage_count: 50,
                    icon: None,
                    last_used_at: Some(now),
                    bundle_id: None,
                    exe_name: None,
                }),
                SearchableItem::Application(models::Application {
                    id: "app_code".into(),
                    name: "Code".into(),
                    path: "/Applications/Code.app".into(),
                    usage_count: 1,
                    icon: None,
                    last_used_at: Some(now),
                    bundle_id: None,
                    exe_name: None,
                }),
            ])
            .unwrap();

        // Both match "c" in the TitlePrefix tier; Cursor wins on global frecency.
        let before = state.merged_search("c", vec![], 0, &[]).unwrap();
        assert_eq!(before[0].object_id, "app_cursor");

        // Record picking Code for query "c".
        state
            .record_usage_with_query("app_code", Some("c"))
            .unwrap();

        // For query "c", Code now leads despite Cursor's higher global usage.
        let after = state.merged_search("c", vec![], 0, &[]).unwrap();
        assert_eq!(after[0].object_id, "app_code");

        // Unrelated query "cu" is unaffected.
        let other = state.merged_search("cu", vec![], 0, &[]).unwrap();
        assert_eq!(other[0].object_id, "app_cursor");
    }

    #[test]
    fn reset_ranking_clears_global_usage_and_per_query_learning() {
        let state = SearchState::new_for_test();
        let now = learning::now_seconds() as u32;
        state
            .batch_index(vec![
                SearchableItem::Application(models::Application {
                    id: "app_cursor".into(),
                    name: "Cursor".into(),
                    path: "/Applications/Cursor.app".into(),
                    usage_count: 50,
                    icon: None,
                    last_used_at: Some(now),
                    bundle_id: None,
                    exe_name: None,
                }),
                SearchableItem::Application(models::Application {
                    id: "app_code".into(),
                    name: "Code".into(),
                    path: "/Applications/Code.app".into(),
                    usage_count: 1,
                    icon: None,
                    last_used_at: Some(now),
                    bundle_id: None,
                    exe_name: None,
                }),
            ])
            .unwrap();

        state
            .record_usage_with_query("app_code", Some("c"))
            .unwrap();
        assert_eq!(
            state.merged_search("c", vec![], 0, &[]).unwrap()[0].object_id,
            "app_code"
        );

        assert!(state.reset_ranking("app_code").unwrap());

        // Learned selection is gone so Cursor leads again.
        assert_eq!(
            state.merged_search("c", vec![], 0, &[]).unwrap()[0].object_id,
            "app_cursor"
        );
        // Global usage was also reset.
        let items = state.items.read().unwrap();
        let code = items.iter().find(|i| i.id() == "app_code").unwrap();
        assert_eq!(code.usage_count(), 0);
        assert_eq!(code.last_used_at(), None);
        drop(items);

        // Persisted selection rows are deleted too.
        let conn = state.data_store.conn().unwrap();
        assert!(crate::storage::search_selections::load_all(&conn)
            .unwrap()
            .is_empty());
    }
}
