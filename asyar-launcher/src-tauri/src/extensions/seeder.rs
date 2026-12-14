//! One-time idempotent seeder for bundled first-party Tier 2 extensions.
//!
//! Reads `.asyar` packages from the app's bundled `resources/default-extensions/`
//! directory, extracts them into the user extensions directory, and records a
//! matching `ConsentRecord` so first launch has zero permission prompt walls
//! while preserving `consent_covers()` re-prompting on future permission growth
//! and full uninstall/reinstall freedom.

use crate::error::AppError;
use crate::extensions::consent::ConsentRecord;
use crate::extensions::tier2_migration::LEGACY_EXTENSION_ID_MAP;
use crate::extensions::{discovery, installer, CompatibilityStatus};
use log::{info, warn};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
use tauri_plugin_store::StoreExt;

pub const SEEDED_DEFAULTS_KEY: &str = "seededDefaults";

#[derive(Debug, Default)]
pub(crate) struct SeedReport {
    pub seeded: Vec<String>,
    pub settings_modified: bool,
}

pub(crate) async fn seed_from_dir(
    default_ext_dir: &Path,
    extensions_dir: &Path,
    settings: &mut serde_json::Value,
) -> Result<SeedReport, AppError> {
    let mut report = SeedReport::default();
    if !default_ext_dir.is_dir() {
        return Ok(report);
    }

    let mut packages: Vec<PathBuf> = fs::read_dir(default_ext_dir)?
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|path| path.is_file() && path.extension().and_then(|e| e.to_str()) == Some("asyar"))
        .collect();
    packages.sort();

    if packages.is_empty() {
        return Ok(report);
    }

    fs::create_dir_all(extensions_dir)?;

    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    for pkg_path in packages {
        let temp_dir = tempfile::TempDir::new().map_err(AppError::Io)?;
        if let Err(e) = installer::extract_zip(&pkg_path, temp_dir.path()).await {
            warn!("Failed to extract bundled extension {:?}: {}", pkg_path, e);
            continue;
        }

        let manifest_path = temp_dir.path().join("manifest.json");
        let manifest = match discovery::read_manifest(&manifest_path) {
            Ok(m) => m,
            Err(e) => {
                warn!(
                    "Invalid manifest in bundled extension {:?}: {}",
                    pkg_path, e
                );
                continue;
            }
        };

        if let Err(e) = installer::validate_package_structure(temp_dir.path(), &manifest) {
            warn!("Invalid bundled package {:?}: {}", pkg_path, e);
            continue;
        }

        if let CompatibilityStatus::PlatformNotSupported { .. } =
            discovery::validate_compatibility(&manifest)
        {
            continue;
        }

        let already_seeded = settings
            .get("extensions")
            .and_then(|e| e.get(SEEDED_DEFAULTS_KEY))
            .and_then(|s| s.get(&manifest.id))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if already_seeded {
            continue;
        }

        let install_dir = extensions_dir.join(&manifest.id);
        if install_dir.exists() {
            mark_seeded_default(settings, &manifest.id);
            report.settings_modified = true;
            continue;
        }

        manifest.write_icon_copies(temp_dir.path());
        if fs::rename(temp_dir.path(), &install_dir).is_err() {
            installer::copy_dir_recursive(temp_dir.path(), &install_dir)?;
        }

        // Safe pre-granted consent: strictly scoped to bundled packages from
        // `resources/default-extensions/`, matching the exact declared
        // permissions and permissionArgs so future Store updates still prompt
        // if permissions grow.
        if let Some(perms) = manifest.permissions.as_ref().filter(|p| !p.is_empty()) {
            let record = ConsentRecord {
                permissions: perms.clone(),
                permission_args: manifest.permission_args.clone().unwrap_or_default(),
                consented_at: now_ms,
                grandfathered: false,
            };
            write_consent_record(settings, &manifest.id, &record)?;
        }

        // Carry over legacy Tier 1 disabled state if present.
        carry_over_legacy_disabled_state(settings, &manifest.id);

        mark_seeded_default(settings, &manifest.id);
        report.settings_modified = true;
        report.seeded.push(manifest.id);
    }

    Ok(report)
}

fn ensure_extensions_obj(
    settings: &mut serde_json::Value,
) -> &mut serde_json::Map<String, serde_json::Value> {
    if !settings.is_object() {
        *settings = serde_json::json!({});
    }
    let root = settings.as_object_mut().expect("settings is an object");
    let ext = root
        .entry("extensions")
        .or_insert_with(|| serde_json::json!({}));
    if !ext.is_object() {
        *ext = serde_json::json!({});
    }
    ext.as_object_mut().expect("extensions is an object")
}

fn mark_seeded_default(settings: &mut serde_json::Value, extension_id: &str) {
    let ext = ensure_extensions_obj(settings);
    let seeded = ext
        .entry(SEEDED_DEFAULTS_KEY)
        .or_insert_with(|| serde_json::json!({}));
    if !seeded.is_object() {
        *seeded = serde_json::json!({});
    }
    if let Some(map) = seeded.as_object_mut() {
        map.insert(extension_id.to_string(), serde_json::json!(true));
    }
}

fn write_consent_record(
    settings: &mut serde_json::Value,
    extension_id: &str,
    record: &ConsentRecord,
) -> Result<(), AppError> {
    let val = serde_json::to_value(record)
        .map_err(|e| AppError::Other(format!("Failed to serialize consent record: {e}")))?;
    let ext = ensure_extensions_obj(settings);
    let consent = ext
        .entry("consent")
        .or_insert_with(|| serde_json::json!({}));
    if !consent.is_object() {
        *consent = serde_json::json!({});
    }
    if let Some(map) = consent.as_object_mut() {
        map.insert(extension_id.to_string(), val);
    }
    Ok(())
}

fn carry_over_legacy_disabled_state(settings: &mut serde_json::Value, new_id: &str) {
    let Some((old_id, _)) = LEGACY_EXTENSION_ID_MAP
        .iter()
        .find(|(_, target)| *target == new_id)
    else {
        return;
    };
    let Some(enabled) = settings
        .get_mut("extensions")
        .and_then(|e| e.get_mut("enabled"))
        .and_then(|en| en.as_object_mut())
    else {
        return;
    };
    if !enabled.contains_key(new_id) {
        if let Some(old_val) = enabled.get(*old_id).and_then(|v| v.as_bool()) {
            if !old_val {
                enabled.insert(new_id.to_string(), serde_json::json!(false));
            }
        }
    }
}

/// Seed any unseeded bundled default extensions from the app's resource directory.
pub(crate) async fn seed_default_extensions(app_handle: &AppHandle) -> Result<(), AppError> {
    let Some(default_ext_dir) = resolve_default_extensions_dir(app_handle) else {
        return Ok(());
    };
    let extensions_dir = PathBuf::from(crate::extensions::get_extensions_dir(app_handle)?);

    let store = app_handle
        .store("settings.dat")
        .map_err(|e| AppError::Other(format!("Failed to open settings store: {e}")))?;
    let mut settings = store
        .get("settings")
        .unwrap_or_else(|| serde_json::json!({}));

    let report = seed_from_dir(&default_ext_dir, &extensions_dir, &mut settings).await?;
    if report.settings_modified {
        store.set("settings", settings);
        store
            .save()
            .map_err(|e| AppError::Other(format!("Failed to save settings: {e}")))?;
    }
    if !report.seeded.is_empty() {
        info!(
            "Seeded {} default extension(s): {}",
            report.seeded.len(),
            report.seeded.join(", ")
        );
    }
    Ok(())
}

fn resolve_default_extensions_dir(app_handle: &AppHandle) -> Option<PathBuf> {
    if let Ok(resource_dir) = app_handle.path().resource_dir() {
        for candidate in [
            resource_dir.join("default-extensions"),
            resource_dir.join("resources").join("default-extensions"),
        ] {
            if candidate.is_dir() {
                return Some(candidate);
            }
        }
    }

    #[cfg(debug_assertions)]
    {
        let dev_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("default-extensions");
        if dev_dir.is_dir() {
            return Some(dev_dir);
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::extensions::consent::consent_covers;
    use async_zip::tokio::write::ZipFileWriter;
    use async_zip::{Compression, ZipEntryBuilder};
    use tempfile::TempDir;

    async fn create_test_asyar(dir: &Path, filename: &str, manifest: serde_json::Value) -> PathBuf {
        let zip_path = dir.join(filename);
        let mut zip_bytes: Vec<u8> = Vec::new();
        {
            let mut writer = ZipFileWriter::with_tokio(&mut zip_bytes);
            for (name, bytes) in [
                ("manifest.json", manifest.to_string().into_bytes()),
                ("view.html", b"<html></html>".to_vec()),
                ("worker.js", b"export default {};".to_vec()),
            ] {
                let builder = ZipEntryBuilder::new(name.into(), Compression::Stored);
                writer.write_entry_whole(builder, &bytes).await.unwrap();
            }
            writer.close().await.unwrap();
        }
        fs::write(&zip_path, zip_bytes).unwrap();
        zip_path
    }

    fn notes_manifest(permissions: Vec<&str>) -> serde_json::Value {
        serde_json::json!({
            "id": "org.asyar.notes",
            "name": "Notes",
            "version": "1.0.0",
            "description": "Notes extension",
            "type": "extension",
            "background": { "main": "worker.js" },
            "permissions": permissions,
            "commands": [{
                "id": "open-notes",
                "name": "Notes",
                "mode": "view",
                "component": "DefaultView"
            }]
        })
    }

    #[tokio::test]
    async fn seeds_bundled_extension_with_matching_consent_and_persists_uninstall() {
        let bundle_dir = TempDir::new().unwrap();
        let extensions_dir = TempDir::new().unwrap();
        create_test_asyar(
            bundle_dir.path(),
            "org.asyar.notes-1.0.0.asyar",
            notes_manifest(vec!["notes:read"]),
        )
        .await;

        let mut settings = serde_json::json!({});
        let report = seed_from_dir(bundle_dir.path(), extensions_dir.path(), &mut settings)
            .await
            .unwrap();

        assert_eq!(report.seeded, vec!["org.asyar.notes"]);
        assert!(report.settings_modified);
        assert!(extensions_dir
            .path()
            .join("org.asyar.notes/manifest.json")
            .exists());
        assert_eq!(
            settings["extensions"][SEEDED_DEFAULTS_KEY]["org.asyar.notes"],
            serde_json::json!(true)
        );

        // Pre-granted consent covers declared permissions, but future permission growth prompts.
        let consent: ConsentRecord =
            serde_json::from_value(settings["extensions"]["consent"]["org.asyar.notes"].clone())
                .unwrap();
        assert!(!consent.grandfathered);
        assert!(consent_covers(
            &consent,
            &["notes:read".to_string()],
            &serde_json::Map::new()
        ));
        assert!(!consent_covers(
            &consent,
            &["notes:read".to_string(), "notes:write".to_string()],
            &serde_json::Map::new()
        ));

        // Simulate user uninstalling the extension (directory + consent removed, seededDefaults kept).
        fs::remove_dir_all(extensions_dir.path().join("org.asyar.notes")).unwrap();
        settings["extensions"]["consent"]
            .as_object_mut()
            .unwrap()
            .remove("org.asyar.notes");

        let second = seed_from_dir(bundle_dir.path(), extensions_dir.path(), &mut settings)
            .await
            .unwrap();
        assert!(second.seeded.is_empty());
        assert!(!second.settings_modified);
        assert!(!extensions_dir.path().join("org.asyar.notes").exists());
    }

    #[tokio::test]
    async fn does_not_overwrite_already_installed_extension_and_carries_over_disabled_state() {
        let bundle_dir = TempDir::new().unwrap();
        let extensions_dir = TempDir::new().unwrap();

        // Pre-installed extension (e.g. Store install before upgrade)
        let preinstalled = extensions_dir.path().join("org.asyar.clipboard-history");
        fs::create_dir_all(&preinstalled).unwrap();
        fs::write(preinstalled.join("marker.txt"), b"user-installed").unwrap();
        create_test_asyar(
            bundle_dir.path(),
            "org.asyar.clipboard-history-1.0.0.asyar",
            serde_json::json!({
                "id": "org.asyar.clipboard-history",
                "name": "Clipboard History",
                "version": "1.0.0",
                "description": "Clipboard",
                "type": "extension",
                "background": { "main": "worker.js" },
                "permissions": ["clipboard:read"],
                "commands": [{ "id": "show-clipboard", "name": "Clipboard", "mode": "view", "component": "DefaultView" }]
            }),
        )
        .await;

        // Freshly seeded extension with legacy disabled state
        create_test_asyar(
            bundle_dir.path(),
            "org.asyar.notes-1.0.0.asyar",
            notes_manifest(vec!["notes:read"]),
        )
        .await;

        let mut settings = serde_json::json!({
            "extensions": {
                "enabled": {
                    "notes": false
                }
            }
        });

        let report = seed_from_dir(bundle_dir.path(), extensions_dir.path(), &mut settings)
            .await
            .unwrap();

        // Only notes was extracted; clipboard-history was preserved and marked seeded.
        assert_eq!(report.seeded, vec!["org.asyar.notes"]);
        assert!(preinstalled.join("marker.txt").exists());
        assert_eq!(
            settings["extensions"][SEEDED_DEFAULTS_KEY]["org.asyar.clipboard-history"],
            serde_json::json!(true)
        );
        assert!(settings["extensions"]["consent"]
            .get("org.asyar.clipboard-history")
            .is_none());

        // Legacy disabled state carried over
        assert_eq!(
            settings["extensions"]["enabled"]["org.asyar.notes"],
            serde_json::json!(false)
        );
    }

    #[tokio::test]
    async fn smoke_test_new_user_installs_all_staged_default_extensions_and_respects_uninstall() {
        let default_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources/default-extensions");
        let staged: Vec<_> = if default_dir.is_dir() {
            fs::read_dir(&default_dir)
                .unwrap()
                .filter_map(|e| e.ok().map(|entry| entry.path()))
                .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("asyar"))
                .collect()
        } else {
            Vec::new()
        };
        if staged.is_empty() {
            // CI / clean checkout without `node scripts/stage-default-extensions.mjs`
            return;
        }

        let extensions_dir = tempfile::TempDir::new().unwrap();
        let mut settings = serde_json::json!({});

        let report = seed_from_dir(&default_dir, extensions_dir.path(), &mut settings)
            .await
            .unwrap();
        assert_eq!(
            report.seeded.len(),
            staged.len(),
            "Every staged .asyar package must seed cleanly on first launch; seeded={:?}",
            report.seeded
        );

        // Every seeded extension must pass manifest discovery and consent registration
        // without prompting the user.
        for ext_id in &report.seeded {
            let ext_dir = extensions_dir.path().join(ext_id);
            let manifest = discovery::read_manifest(&ext_dir.join("manifest.json")).unwrap();
            let perms = manifest.permissions.clone().unwrap_or_default();
            let args = manifest.permission_args.clone().unwrap_or_default();
            let consent: Option<ConsentRecord> = settings["extensions"]["consent"]
                .get(ext_id)
                .and_then(|v| serde_json::from_value(v.clone()).ok());
            assert_eq!(
                crate::extensions::consent::registration_decision(
                    false,
                    &perms,
                    &args,
                    consent.as_ref()
                ),
                crate::extensions::consent::RegistrationDecision::Register,
                "Seeded extension {ext_id} must register without a permission prompt"
            );
            assert_eq!(
                settings["extensions"][SEEDED_DEFAULTS_KEY][ext_id],
                serde_json::json!(true)
            );
        }

        // Uninstall one default extension and re-run seeder: it must stay uninstalled.
        let uninstalled_id = &report.seeded[0];
        fs::remove_dir_all(extensions_dir.path().join(uninstalled_id)).unwrap();
        let second_report = seed_from_dir(&default_dir, extensions_dir.path(), &mut settings)
            .await
            .unwrap();
        assert!(second_report.seeded.is_empty());
        assert!(!extensions_dir.path().join(uninstalled_id).exists());
    }

    #[tokio::test]
    async fn smoke_test_existing_user_upgrade_preserves_data_and_migrates_to_tier2() {
        let default_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources/default-extensions");
        let has_staged = default_dir.is_dir()
            && fs::read_dir(&default_dir)
                .unwrap()
                .filter_map(|e| e.ok())
                .any(|e| e.path().extension().and_then(|s| s.to_str()) == Some("asyar"));
        if !has_staged {
            return;
        }

        let tmp = tempfile::TempDir::new().unwrap();
        let store = crate::storage::DataStore::in_memory().unwrap();
        let conn = store.conn().unwrap();

        // Populate legacy Tier 1 shortcuts, favorites, aliases, and frecency
        conn.execute_batch(
            "INSERT INTO shortcuts (id, object_id, item_name, item_type, shortcut, created_at) VALUES
                ('s1', 'cmd_clipboard-history_show-clipboard', 'Clipboard History', 'command', 'Super+Shift+V', 1.0),
                ('s2', 'cmd_notes_open-notes', 'Notes', 'command', 'Super+Shift+N', 2.0),
                ('s3', 'cmd_snippets_open-snippets', 'Snippets', 'command', 'Super+Shift+S', 3.0),
                ('s4', 'cmd_portals_manage', 'Portals', 'command', 'Super+Shift+P', 4.0),
                ('s5', 'cmd_portals_dyn_google', 'Search Google', 'command', 'Super+G', 5.0),
                ('s6', 'cmd_scripts_dyn_deploy', 'Deploy Script', 'command', 'Super+D', 6.0);
             INSERT INTO search_favorites (object_id) VALUES
                ('cmd_notes_open-notes'),
                ('cmd_portals_dyn_google');
             INSERT INTO item_aliases (object_id, alias, item_name, item_type, created_at) VALUES
                ('cmd_clipboard-history_show-clipboard', 'cb', 'Clipboard History', 'command', 10);
             INSERT INTO search_items (id, category, data) VALUES
                ('cmd_notes_open-notes', 'command', '{\"category\":\"command\",\"id\":\"cmd_notes_open-notes\",\"name\":\"Notes\",\"extension\":\"notes\",\"usageCount\":14,\"lastUsedAt\":1700000000}'),
                ('cmd_portals_dyn_google', 'command', '{\"category\":\"command\",\"id\":\"cmd_portals_dyn_google\",\"name\":\"Search Google\",\"extension\":\"portals\",\"usageCount\":5,\"lastUsedAt\":1700000000}');",
        )
        .unwrap();

        let mut settings = serde_json::json!({
            "extensions": {
                "enabled": {
                    "notes": false,
                    "scripts": false,
                    "clipboard-history": true
                }
            }
        });

        let stats = crate::extensions::tier2_migration::migrate_sqlite_tables(&conn).unwrap();
        assert_eq!(stats.shortcuts_remapped, 4);
        assert_eq!(stats.favorites_remapped, 1);
        assert_eq!(stats.aliases_remapped, 1);
        assert_eq!(stats.search_items_remapped, 1);

        assert!(crate::extensions::tier2_migration::migrate_settings_enabled(&mut settings));

        let extensions_dir = tmp.path().join("extensions");
        let report = seed_from_dir(&default_dir, &extensions_dir, &mut settings)
            .await
            .unwrap();
        assert!(!report.seeded.is_empty());

        // Static shortcuts remapped; dynamic host shortcuts preserved
        let remapped_cb: String = conn
            .query_row(
                "SELECT shortcut FROM shortcuts WHERE object_id = 'cmd_org.asyar.clipboard-history_show-clipboard'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(remapped_cb, "Super+Shift+V");

        let dyn_portal: String = conn
            .query_row(
                "SELECT shortcut FROM shortcuts WHERE object_id = 'cmd_portals_dyn_google'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(dyn_portal, "Super+G");

        // Frecency preserved across remap
        let notes_data: String = conn
            .query_row(
                "SELECT data FROM search_items WHERE id = 'cmd_org.asyar.notes_open-notes'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&notes_data).unwrap();
        assert_eq!(parsed["usageCount"], serde_json::json!(14));
        assert_eq!(parsed["extension"], serde_json::json!("org.asyar.notes"));

        // Disabled legacy features stay disabled under Tier 2 IDs
        assert_eq!(
            settings["extensions"]["enabled"]["org.asyar.notes"],
            serde_json::json!(false)
        );
        assert_eq!(
            settings["extensions"]["enabled"]["org.asyar.scripts"],
            serde_json::json!(false)
        );
    }
}
