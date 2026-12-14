//! One-time migration of legacy Tier 1 built-in IDs to Tier 2 extension IDs.
//!
//! Remaps user state (shortcuts, search items/frecency, favorites, aliases, and
//! disabled states) when upgrading from versions where `clipboard-history`,
//! `notes`, `window-management`, and `snippets` were Tier 1 built-ins.

use crate::error::AppError;
use crate::storage::DataStore;
use log::info;
use rusqlite::Connection;
use tauri::AppHandle;
use tauri_plugin_store::StoreExt;

pub const LEGACY_TIER2_MIGRATED_FLAG: &str = "legacyTier2Migrated";
pub const LEGACY_PORTALS_MIGRATED_FLAG: &str = "legacyPortalsTier2Migrated";
pub const LEGACY_RAYCAST_IMPORT_MIGRATED_FLAG: &str = "legacyRaycastImportTier2Migrated";
pub const LEGACY_SCRIPTS_MIGRATED_FLAG: &str = "legacyScriptsTier2Migrated";
pub const LEGACY_URL_OPENER_MIGRATED_FLAG: &str = "legacyUrlOpenerTier2Migrated";
pub const LEGACY_USAGE_STATS_MIGRATED_FLAG: &str = "legacyUsageStatsTier2Migrated";
pub const LEGACY_CREATE_EXTENSION_MIGRATED_FLAG: &str = "legacyCreateExtensionTier2Migrated";

const LEGACY_PORTALS_STATIC_COMMANDS: &[&str] =
    &["open-portals", "manage", "create-portal", "import-portals"];

/// Explicit mapping from legacy Tier 1 built-in IDs to Tier 2 extension IDs.
pub const LEGACY_EXTENSION_ID_MAP: &[(&str, &str)] = &[
    ("clipboard-history", "org.asyar.clipboard-history"),
    ("notes", "org.asyar.notes"),
    ("window-management", "org.asyar.window-layouts"),
    ("snippets", "org.asyar.snippets"),
    ("portals", "org.asyar.portals"),
    ("raycast-import", "org.asyar.raycast-import"),
    ("scripts", "org.asyar.scripts"),
    ("url-opener", "org.asyar.url-opener"),
    ("usage-stats", "org.asyar.usage-stats"),
    ("create-extension", "org.asyar.create-extension"),
];

#[derive(Debug, Default, PartialEq, Eq)]
pub struct MigrationStats {
    pub shortcuts_remapped: usize,
    pub search_items_remapped: usize,
    pub favorites_remapped: usize,
    pub aliases_remapped: usize,
}

/// Map a legacy Tier 1 extension ID to its Tier 2 replacement, if any.
pub fn remap_legacy_extension_id(id: &str) -> Option<&'static str> {
    LEGACY_EXTENSION_ID_MAP
        .iter()
        .find(|(old, _)| *old == id)
        .map(|(_, new)| *new)
}

/// Map a legacy `cmd_<old>_<cmd>` object ID to `cmd_<new>_<cmd>`.
/// Preserves `cmd_portals_dyn_*`, legacy per-portal `cmd_portals_<id>`, and
/// `cmd_scripts_dyn_*` shortcuts, which remain host-managed, while remapping
/// static commands.
pub fn remap_legacy_object_id(object_id: &str) -> Option<String> {
    if object_id.starts_with("cmd_portals_dyn_") || object_id.starts_with("cmd_scripts_dyn_") {
        return None;
    }
    let rest = object_id.strip_prefix("cmd_")?;
    for (old_id, new_id) in LEGACY_EXTENSION_ID_MAP {
        if let Some(cmd_suffix) = rest.strip_prefix(&format!("{old_id}_")) {
            if *old_id == "portals" && !LEGACY_PORTALS_STATIC_COMMANDS.contains(&cmd_suffix) {
                return None;
            }
            return Some(format!("cmd_{new_id}_{cmd_suffix}"));
        }
    }
    None
}

pub fn migrate_sqlite_tables(conn: &Connection) -> Result<MigrationStats, AppError> {
    let mut stats = MigrationStats::default();
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| AppError::Database(format!("Failed to start migration transaction: {e}")))?;

    // 1. shortcuts
    {
        let mut stmt = tx
            .prepare("SELECT id, object_id FROM shortcuts WHERE object_id LIKE 'cmd_%'")
            .map_err(|e| AppError::Database(e.to_string()))?;
        let rows: Vec<(String, String)> = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|e| AppError::Database(e.to_string()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Database(e.to_string()))?;

        for (row_id, old_obj_id) in rows {
            let Some(new_obj_id) = remap_legacy_object_id(&old_obj_id) else {
                continue;
            };
            let new_exists: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM shortcuts WHERE object_id = ?1)",
                    rusqlite::params![&new_obj_id],
                    |r| r.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))?;

            if new_exists {
                tx.execute(
                    "DELETE FROM shortcuts WHERE id = ?1",
                    rusqlite::params![row_id],
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            } else {
                tx.execute(
                    "UPDATE shortcuts SET object_id = ?1 WHERE id = ?2",
                    rusqlite::params![&new_obj_id, row_id],
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            }
            stats.shortcuts_remapped += 1;
        }
    }

    // 2. search_items (preserves usageCount & lastUsedAt frecency)
    {
        let mut stmt = tx
            .prepare("SELECT id, data FROM search_items WHERE id LIKE 'cmd_%'")
            .map_err(|e| AppError::Database(e.to_string()))?;
        let rows: Vec<(String, String)> = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|e| AppError::Database(e.to_string()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Database(e.to_string()))?;

        for (old_id, data_str) in rows {
            let Some(new_id) = remap_legacy_object_id(&old_id) else {
                continue;
            };

            let mut old_json: serde_json::Value = match serde_json::from_str(&data_str) {
                Ok(v) => v,
                Err(_) => continue,
            };

            if let Some(obj) = old_json.as_object_mut() {
                obj.insert("id".to_string(), serde_json::Value::String(new_id.clone()));
                if let Some(ext) = obj
                    .get("extension")
                    .and_then(|v| v.as_str())
                    .map(str::to_string)
                {
                    if let Some(new_ext) = remap_legacy_extension_id(&ext) {
                        obj.insert(
                            "extension".to_string(),
                            serde_json::Value::String(new_ext.to_string()),
                        );
                    }
                }
            }

            let existing_new_data: Option<String> = tx
                .query_row(
                    "SELECT data FROM search_items WHERE id = ?1",
                    rusqlite::params![&new_id],
                    |r| r.get(0),
                )
                .ok();

            if let Some(new_data_str) = existing_new_data {
                if let Ok(mut new_json) = serde_json::from_str::<serde_json::Value>(&new_data_str) {
                    let old_usage = old_json["usageCount"].as_u64().unwrap_or(0);
                    let new_usage = new_json["usageCount"].as_u64().unwrap_or(0);
                    let merged_usage = old_usage.max(new_usage);

                    let old_last = old_json["lastUsedAt"].as_u64();
                    let new_last = new_json["lastUsedAt"].as_u64();
                    let merged_last = match (old_last, new_last) {
                        (Some(a), Some(b)) => Some(a.max(b)),
                        (a, b) => a.or(b),
                    };

                    if let Some(obj) = new_json.as_object_mut() {
                        obj.insert("usageCount".to_string(), serde_json::json!(merged_usage));
                        if let Some(ts) = merged_last {
                            obj.insert("lastUsedAt".to_string(), serde_json::json!(ts));
                        }
                    }

                    tx.execute(
                        "UPDATE search_items SET data = ?1 WHERE id = ?2",
                        rusqlite::params![new_json.to_string(), &new_id],
                    )
                    .map_err(|e| AppError::Database(e.to_string()))?;
                }
                tx.execute(
                    "DELETE FROM search_items WHERE id = ?1",
                    rusqlite::params![old_id],
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            } else {
                tx.execute(
                    "UPDATE search_items SET id = ?1, data = ?2 WHERE id = ?3",
                    rusqlite::params![&new_id, old_json.to_string(), old_id],
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            }
            stats.search_items_remapped += 1;
        }
    }

    // 3. search_favorites
    {
        let mut stmt = tx
            .prepare("SELECT object_id FROM search_favorites WHERE object_id LIKE 'cmd_%'")
            .map_err(|e| AppError::Database(e.to_string()))?;
        let rows: Vec<String> = stmt
            .query_map([], |row| row.get(0))
            .map_err(|e| AppError::Database(e.to_string()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Database(e.to_string()))?;

        for old_obj_id in rows {
            let Some(new_obj_id) = remap_legacy_object_id(&old_obj_id) else {
                continue;
            };
            tx.execute(
                "INSERT OR IGNORE INTO search_favorites (object_id) VALUES (?1)",
                rusqlite::params![&new_obj_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            tx.execute(
                "DELETE FROM search_favorites WHERE object_id = ?1",
                rusqlite::params![old_obj_id],
            )
            .map_err(|e| AppError::Database(e.to_string()))?;
            stats.favorites_remapped += 1;
        }
    }

    // 4. item_aliases
    {
        let mut stmt = tx
            .prepare("SELECT object_id FROM item_aliases WHERE object_id LIKE 'cmd_%'")
            .map_err(|e| AppError::Database(e.to_string()))?;
        let rows: Vec<String> = stmt
            .query_map([], |row| row.get(0))
            .map_err(|e| AppError::Database(e.to_string()))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::Database(e.to_string()))?;

        for old_obj_id in rows {
            let Some(new_obj_id) = remap_legacy_object_id(&old_obj_id) else {
                continue;
            };
            let new_exists: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM item_aliases WHERE object_id = ?1)",
                    rusqlite::params![&new_obj_id],
                    |r| r.get(0),
                )
                .map_err(|e| AppError::Database(e.to_string()))?;

            if new_exists {
                tx.execute(
                    "DELETE FROM item_aliases WHERE object_id = ?1",
                    rusqlite::params![old_obj_id],
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            } else {
                tx.execute(
                    "UPDATE item_aliases SET object_id = ?1 WHERE object_id = ?2",
                    rusqlite::params![&new_obj_id, old_obj_id],
                )
                .map_err(|e| AppError::Database(e.to_string()))?;
            }
            stats.aliases_remapped += 1;
        }
    }

    tx.commit()
        .map_err(|e| AppError::Database(format!("Failed to commit migration transaction: {e}")))?;
    Ok(stats)
}

pub fn migrate_settings_enabled_for(
    settings: &mut serde_json::Value,
    entries: &[(&str, &str)],
) -> bool {
    let mut changed = false;
    let Some(enabled) = settings
        .get_mut("extensions")
        .and_then(|e| e.get_mut("enabled"))
        .and_then(|en| en.as_object_mut())
    else {
        return false;
    };

    for (old_id, new_id) in entries {
        if let Some(old_val) = enabled.remove(*old_id) {
            changed = true;
            if !enabled.contains_key(*new_id) {
                enabled.insert((*new_id).to_string(), old_val);
            }
        }
    }
    changed
}

pub fn migrate_settings_enabled(settings: &mut serde_json::Value) -> bool {
    migrate_settings_enabled_for(settings, LEGACY_EXTENSION_ID_MAP)
}

/// Run the one-time legacy Tier 1 -> Tier 2 migration before `SearchState` and
/// `AliasState` load from SQLite.
pub fn run_legacy_tier2_migration(
    app_handle: &AppHandle,
    data_store: &DataStore,
) -> Result<(), AppError> {
    let store = app_handle
        .store("settings.dat")
        .map_err(|e| AppError::Other(format!("Failed to open settings store: {e}")))?;

    let mut settings = store
        .get("settings")
        .unwrap_or_else(|| serde_json::json!({}));
    let already_ran_core = settings
        .get("extensions")
        .and_then(|e| e.get(LEGACY_TIER2_MIGRATED_FLAG))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let already_ran_portals = settings
        .get("extensions")
        .and_then(|e| e.get(LEGACY_PORTALS_MIGRATED_FLAG))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let already_ran_raycast = settings
        .get("extensions")
        .and_then(|e| e.get(LEGACY_RAYCAST_IMPORT_MIGRATED_FLAG))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let already_ran_scripts = settings
        .get("extensions")
        .and_then(|e| e.get(LEGACY_SCRIPTS_MIGRATED_FLAG))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let already_ran_url_opener = settings
        .get("extensions")
        .and_then(|e| e.get(LEGACY_URL_OPENER_MIGRATED_FLAG))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let already_ran_usage_stats = settings
        .get("extensions")
        .and_then(|e| e.get(LEGACY_USAGE_STATS_MIGRATED_FLAG))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let already_ran_create_extension = settings
        .get("extensions")
        .and_then(|e| e.get(LEGACY_CREATE_EXTENSION_MIGRATED_FLAG))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let all_prior_ran = already_ran_core
        && already_ran_portals
        && already_ran_raycast
        && already_ran_scripts
        && already_ran_url_opener
        && already_ran_usage_stats;
    if all_prior_ran && already_ran_create_extension {
        return Ok(());
    }

    let conn = data_store.conn()?;
    let stats = migrate_sqlite_tables(&conn)?;
    if all_prior_ran {
        migrate_settings_enabled_for(
            &mut settings,
            &[("create-extension", "org.asyar.create-extension")],
        );
    } else {
        migrate_settings_enabled(&mut settings);
    }

    if let Some(root) = settings.as_object_mut() {
        let extensions = root
            .entry("extensions")
            .or_insert_with(|| serde_json::json!({}));
        if let Some(ext_obj) = extensions.as_object_mut() {
            ext_obj.insert(
                LEGACY_TIER2_MIGRATED_FLAG.to_string(),
                serde_json::json!(true),
            );
            ext_obj.insert(
                LEGACY_PORTALS_MIGRATED_FLAG.to_string(),
                serde_json::json!(true),
            );
            ext_obj.insert(
                LEGACY_RAYCAST_IMPORT_MIGRATED_FLAG.to_string(),
                serde_json::json!(true),
            );
            ext_obj.insert(
                LEGACY_SCRIPTS_MIGRATED_FLAG.to_string(),
                serde_json::json!(true),
            );
            ext_obj.insert(
                LEGACY_URL_OPENER_MIGRATED_FLAG.to_string(),
                serde_json::json!(true),
            );
            ext_obj.insert(
                LEGACY_USAGE_STATS_MIGRATED_FLAG.to_string(),
                serde_json::json!(true),
            );
            ext_obj.insert(
                LEGACY_CREATE_EXTENSION_MIGRATED_FLAG.to_string(),
                serde_json::json!(true),
            );
        }
    }

    store.set("settings", settings);
    store
        .save()
        .map_err(|e| AppError::Other(format!("Failed to save settings: {e}")))?;

    if stats != MigrationStats::default() {
        info!(
            "Migrated legacy Tier 1 -> Tier 2 state: shortcuts={}, search_items={}, favorites={}, aliases={}",
            stats.shortcuts_remapped,
            stats.search_items_remapped,
            stats.favorites_remapped,
            stats.aliases_remapped
        );
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::create_test_store;

    #[test]
    fn remaps_all_four_legacy_extension_ids_and_ignores_others() {
        assert_eq!(
            remap_legacy_extension_id("clipboard-history"),
            Some("org.asyar.clipboard-history")
        );
        assert_eq!(remap_legacy_extension_id("notes"), Some("org.asyar.notes"));
        assert_eq!(
            remap_legacy_extension_id("window-management"),
            Some("org.asyar.window-layouts")
        );
        assert_eq!(
            remap_legacy_extension_id("snippets"),
            Some("org.asyar.snippets")
        );
        assert_eq!(
            remap_legacy_extension_id("portals"),
            Some("org.asyar.portals")
        );
        assert_eq!(
            remap_legacy_extension_id("raycast-import"),
            Some("org.asyar.raycast-import")
        );
        assert_eq!(
            remap_legacy_extension_id("scripts"),
            Some("org.asyar.scripts")
        );
        assert_eq!(
            remap_legacy_extension_id("url-opener"),
            Some("org.asyar.url-opener")
        );
        assert_eq!(
            remap_legacy_extension_id("usage-stats"),
            Some("org.asyar.usage-stats")
        );
        assert_eq!(
            remap_legacy_extension_id("create-extension"),
            Some("org.asyar.create-extension")
        );
        assert_eq!(remap_legacy_extension_id("calculator"), None);
        assert_eq!(remap_legacy_extension_id("org.asyar.notes"), None);
    }

    #[test]
    fn remaps_legacy_command_object_ids() {
        assert_eq!(
            remap_legacy_object_id("cmd_clipboard-history_show-clipboard"),
            Some("cmd_org.asyar.clipboard-history_show-clipboard".to_string())
        );
        assert_eq!(
            remap_legacy_object_id("cmd_notes_quick-note"),
            Some("cmd_org.asyar.notes_quick-note".to_string())
        );
        assert_eq!(
            remap_legacy_object_id("cmd_window-management_left-half"),
            Some("cmd_org.asyar.window-layouts_left-half".to_string())
        );
        assert_eq!(
            remap_legacy_object_id("cmd_snippets_open-snippets"),
            Some("cmd_org.asyar.snippets_open-snippets".to_string())
        );
        assert_eq!(
            remap_legacy_object_id("cmd_portals_manage"),
            Some("cmd_org.asyar.portals_manage".to_string())
        );
        assert_eq!(
            remap_legacy_object_id("cmd_portals_open-portals"),
            Some("cmd_org.asyar.portals_open-portals".to_string())
        );
        assert_eq!(
            remap_legacy_object_id("cmd_raycast-import_import-raycast"),
            Some("cmd_org.asyar.raycast-import_import-raycast".to_string())
        );
        assert_eq!(
            remap_legacy_object_id("cmd_scripts_script-library"),
            Some("cmd_org.asyar.scripts_script-library".to_string())
        );
        assert_eq!(remap_legacy_object_id("cmd_scripts_dyn_abc123"), None);
        assert_eq!(remap_legacy_object_id("cmd_portals_dyn_google"), None);
        assert_eq!(remap_legacy_object_id("cmd_portals_p1"), None);
        assert_eq!(remap_legacy_object_id("app_finder"), None);
        assert_eq!(
            remap_legacy_object_id("cmd_org.asyar.notes_quick-note"),
            None
        );
    }

    #[test]
    fn migrates_shortcuts_favorites_aliases_and_search_items_without_losing_data() {
        let store = create_test_store();
        let conn = store.conn().unwrap();

        // Shortcuts: one legacy, one already migrated conflict, one unrelated
        conn.execute(
            "INSERT INTO shortcuts (id, object_id, item_name, item_type, shortcut, created_at)
             VALUES ('s1', 'cmd_window-management_left-half', 'Left Half', 'command', 'Ctrl+Alt+Left', 1.0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO shortcuts (id, object_id, item_name, item_type, shortcut, created_at)
             VALUES ('s2', 'cmd_notes_quick-note', 'Quick Note', 'command', 'Ctrl+Alt+N', 2.0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO shortcuts (id, object_id, item_name, item_type, shortcut, created_at)
             VALUES ('s3', 'cmd_org.asyar.notes_quick-note', 'Quick Note', 'command', 'Ctrl+Alt+Q', 3.0)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO shortcuts (id, object_id, item_name, item_type, shortcut, created_at)
             VALUES ('s4', 'app_finder', 'Finder', 'application', 'Ctrl+Alt+F', 4.0)",
            [],
        )
        .unwrap();

        // Favorites
        conn.execute(
            "INSERT INTO search_favorites (object_id) VALUES ('cmd_clipboard-history_show-clipboard')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO search_favorites (object_id) VALUES ('app_finder')",
            [],
        )
        .unwrap();

        // Aliases
        conn.execute(
            "INSERT INTO item_aliases (object_id, alias, item_name, item_type, created_at)
             VALUES ('cmd_snippets_open-snippets', 'snip', 'Snippets', 'command', 10)",
            [],
        )
        .unwrap();

        // Search items (usage_count + last_used_at frecency)
        let old_cmd = serde_json::json!({
            "category": "command",
            "id": "cmd_clipboard-history_show-clipboard",
            "name": "Clipboard History",
            "extension": "clipboard-history",
            "trigger": "clip",
            "commandType": "view",
            "usageCount": 42,
            "lastUsedAt": 1700000000
        });
        conn.execute(
            "INSERT INTO search_items (id, category, data) VALUES (?1, 'command', ?2)",
            rusqlite::params!["cmd_clipboard-history_show-clipboard", old_cmd.to_string()],
        )
        .unwrap();

        let stats = migrate_sqlite_tables(&conn).unwrap();
        assert_eq!(stats.shortcuts_remapped, 2);
        assert_eq!(stats.favorites_remapped, 1);
        assert_eq!(stats.aliases_remapped, 1);
        assert_eq!(stats.search_items_remapped, 1);

        // Shortcuts verified: legacy remapped, conflict dropped in favor of new, unrelated kept
        let left_half_shortcut: String = conn
            .query_row(
                "SELECT shortcut FROM shortcuts WHERE object_id = 'cmd_org.asyar.window-layouts_left-half'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(left_half_shortcut, "Ctrl+Alt+Left");

        let quick_note_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM shortcuts WHERE object_id = 'cmd_notes_quick-note'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(quick_note_count, 0);

        let new_quick_note_shortcut: String = conn
            .query_row(
                "SELECT shortcut FROM shortcuts WHERE object_id = 'cmd_org.asyar.notes_quick-note'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(new_quick_note_shortcut, "Ctrl+Alt+Q");

        // Favorites verified
        let fav_exists: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM search_favorites WHERE object_id = 'cmd_org.asyar.clipboard-history_show-clipboard')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(fav_exists);

        // Aliases verified
        let alias_obj: String = conn
            .query_row(
                "SELECT object_id FROM item_aliases WHERE alias = 'snip'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(alias_obj, "cmd_org.asyar.snippets_open-snippets");

        // Search items verified (usageCount & extension updated)
        let migrated_data: String = conn
            .query_row(
                "SELECT data FROM search_items WHERE id = 'cmd_org.asyar.clipboard-history_show-clipboard'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&migrated_data).unwrap();
        assert_eq!(
            parsed["id"],
            "cmd_org.asyar.clipboard-history_show-clipboard"
        );
        assert_eq!(parsed["extension"], "org.asyar.clipboard-history");
        assert_eq!(parsed["usageCount"], 42);
        assert_eq!(parsed["lastUsedAt"], 1700000000);
    }

    #[test]
    fn migrates_disabled_states_in_settings_without_overwriting_explicit_tier2_state() {
        let mut settings = serde_json::json!({
            "extensions": {
                "enabled": {
                    "clipboard-history": false,
                    "notes": false,
                    "org.asyar.notes": true,
                    "calculator": true
                }
            }
        });

        let changed = migrate_settings_enabled(&mut settings);
        assert!(changed);

        let enabled = settings["extensions"]["enabled"].as_object().unwrap();
        assert_eq!(
            enabled
                .get("org.asyar.clipboard-history")
                .and_then(|v| v.as_bool()),
            Some(false)
        );
        // Existing explicit Tier 2 setting wins
        assert_eq!(
            enabled.get("org.asyar.notes").and_then(|v| v.as_bool()),
            Some(true)
        );
        assert!(!enabled.contains_key("clipboard-history"));
        assert!(!enabled.contains_key("notes"));
        assert_eq!(
            enabled.get("calculator").and_then(|v| v.as_bool()),
            Some(true)
        );
    }
}
