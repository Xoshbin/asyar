//! Extension lifecycle: install/uninstall orchestration, discovery, enable/disable.

use crate::error::AppError;
use crate::extensions::{
    discovery, get_app_data_dir, get_dev_extension_paths, get_extensions_dir, ExtensionRecord,
    ExtensionRegistryState,
};
use crate::storage::DataStore;
use log::{info, warn};
use std::fs;
use std::path::Path;
use tauri::{AppHandle, Manager};

pub(crate) async fn uninstall(
    app_handle: &AppHandle,
    extension_id: &str,
    registry: &ExtensionRegistryState,
    runtime_manager: &crate::runtimes::RuntimeManager,
) -> Result<(), AppError> {
    // Validate
    crate::extensions::installer::validate_extension_id(extension_id)?;

    // Check not built-in; snapshot declared runtimes so this extension's
    // consumer registration can be released below, after the registry entry
    // itself is gone.
    let declared_runtimes: Vec<String> = {
        let reg = registry.extensions.lock().map_err(|_| AppError::Lock)?;
        match reg.get(extension_id) {
            Some(record) if record.is_built_in => {
                return Err(AppError::Validation(
                    "Cannot uninstall built-in features".to_string(),
                ));
            }
            Some(record) => record.manifest.runtimes.clone().unwrap_or_default(),
            None => Vec::new(),
        }
    };

    // Remove directory under the update lock so concurrent operations do not race
    let _update_guard = registry.update_locks.lock(extension_id).await?;
    let install_dir = get_app_data_dir(app_handle)?
        .join("extensions")
        .join(extension_id);
    if install_dir.exists() {
        info!(
            "Uninstalling extension '{}' at {:?}",
            extension_id, install_dir
        );
        fs::remove_dir_all(&install_dir)?;
    } else {
        warn!(
            "Extension directory not found for '{}', cleaning up settings only",
            extension_id
        );
    }

    // Clean up settings atomically
    {
        use tauri_plugin_store::StoreExt;
        let store = app_handle
            .store("settings.dat")
            .map_err(|e| AppError::Other(format!("Failed to open settings store: {}", e)))?;

        if let Some(mut settings) = store.get("settings") {
            let mut modified = false;
            if let Some(extensions) = settings.get_mut("extensions") {
                if let Some(enabled) = extensions.get_mut("enabled") {
                    if let Some(obj) = enabled.as_object_mut() {
                        if obj.remove(extension_id).is_some() {
                            modified = true;
                        }
                    }
                }
                if let Some(consent) = extensions.get_mut("consent") {
                    if let Some(obj) = consent.as_object_mut() {
                        if obj.remove(extension_id).is_some() {
                            modified = true;
                        }
                    }
                }
            }
            if modified {
                store.set("settings", settings);
                store
                    .save()
                    .map_err(|e| AppError::Other(format!("Failed to save settings: {}", e)))?;
            }
        }
    }

    // Remove from in-memory registry
    {
        let mut reg = registry.extensions.lock().map_err(|_| AppError::Lock)?;
        reg.remove(extension_id);
    }

    // Release this extension's runtime consumer registrations so Settings'
    // "remove runtime" can correctly warn only when another consumer still
    // needs it (Phase 5), rather than treating an uninstalled extension as
    // a phantom holdout.
    for runtime in &declared_runtimes {
        runtime_manager.remove_consumer(runtime, &format!("ext:{extension_id}"));
    }

    // Clean up extension key-value storage from SQLite
    if let Some(data_store) = app_handle.try_state::<DataStore>() {
        match data_store.conn() {
            Ok(conn) => {
                match crate::storage::extension_kv::clear(&conn, extension_id) {
                    Ok(count) => {
                        if count > 0 {
                            info!(
                                "Cleared {} storage entries for extension '{}'",
                                count, extension_id
                            );
                        }
                    }
                    Err(e) => warn!("Failed to clear storage for '{}': {}", extension_id, e),
                }

                match crate::storage::extension_preferences::clear(&conn, extension_id) {
                    Ok(count) => {
                        if count > 0 {
                            info!(
                                "Cleared {} preference entries for extension '{}'",
                                count, extension_id
                            );
                        }
                    }
                    Err(e) => warn!("Failed to clear preferences for '{}': {}", extension_id, e),
                }

                match crate::storage::extension_cache::clear(&conn, extension_id) {
                    Ok(count) => {
                        if count > 0 {
                            info!(
                                "Cleared {} cache entries for extension '{}'",
                                count, extension_id
                            );
                        }
                    }
                    Err(e) => warn!("Failed to clear cache for '{}': {}", extension_id, e),
                }

                match crate::storage::command_arg_defaults::clear_for_extension(&conn, extension_id)
                {
                    Ok(count) => {
                        if count > 0 {
                            info!(
                                "Cleared {} command argument defaults for extension '{}'",
                                count, extension_id
                            );
                        }
                    }
                    Err(e) => warn!(
                        "Failed to clear command argument defaults for '{}': {}",
                        extension_id, e
                    ),
                }

                match crate::storage::searchbar_accessory::clear_for_extension(&conn, extension_id)
                {
                    Ok(count) => {
                        if count > 0 {
                            info!(
                                "Cleared {} searchbar accessory rows for extension '{}'",
                                count, extension_id
                            );
                        }
                    }
                    Err(e) => warn!(
                        "Failed to clear searchbar accessory state for '{}': {}",
                        extension_id, e
                    ),
                }

                // A reinstall must ask the user again before reaching LAN devices.
                match crate::storage::lan_allowed_hosts::clear_for_extension(&conn, extension_id) {
                    Ok(count) => {
                        if count > 0 {
                            info!(
                                "Cleared {} approved LAN hosts for extension '{}'",
                                count, extension_id
                            );
                        }
                    }
                    Err(e) => warn!(
                        "Failed to clear approved LAN hosts for '{}': {}",
                        extension_id, e
                    ),
                }

                // A reinstall must ask the user again before reaching loopback services.
                match crate::storage::loopback_allowed_hosts::clear_for_extension(
                    &conn,
                    extension_id,
                ) {
                    Ok(count) => {
                        if count > 0 {
                            info!(
                                "Cleared {} approved loopback hosts for extension '{}'",
                                count, extension_id
                            );
                        }
                    }
                    Err(e) => warn!(
                        "Failed to clear approved loopback hosts for '{}': {}",
                        extension_id, e
                    ),
                }

                match crate::extensions::onboarding_state::clear(&conn, extension_id) {
                    Ok(_) => {
                        info!("Cleared onboarding state for extension '{}'", extension_id);
                    }
                    Err(e) => warn!(
                        "Failed to clear onboarding state for '{}': {}",
                        extension_id, e
                    ),
                }
            }
            Err(e) => warn!("Failed to acquire DB lock for storage cleanup: {}", e),
        }
    }

    // Clean up OAuth tokens from SQLite
    if let Some(data_store) = app_handle.try_state::<DataStore>() {
        match data_store.conn() {
            Ok(conn) => {
                match crate::oauth::token_store::delete_all_for_extension(&conn, extension_id) {
                    Ok(count) => {
                        if count > 0 {
                            info!(
                                "Cleared {} OAuth tokens for extension '{}'",
                                count, extension_id
                            );
                        }
                    }
                    Err(e) => warn!("Failed to clear OAuth tokens for '{}': {}", extension_id, e),
                }
            }
            Err(e) => warn!("Failed to acquire DB lock for OAuth cleanup: {}", e),
        }
    }

    // Clean up shell trusted binaries from SQLite
    if let Some(data_store) = app_handle.try_state::<DataStore>() {
        match data_store.conn() {
            Ok(conn) => match crate::storage::shell::cleanup_extension(&conn, extension_id) {
                Ok(_) => info!(
                    "Cleared shell trusted binaries for extension '{}'",
                    extension_id
                ),
                Err(e) => warn!("Failed to clear shell trust for '{}': {}", extension_id, e),
            },
            Err(e) => warn!("Failed to acquire DB lock for shell cleanup: {}", e),
        }
    }

    // Release any active power inhibitors held by this extension.
    if let Some(power_registry) = app_handle.try_state::<crate::power::PowerRegistry>() {
        match power_registry.release_all_for_extension(extension_id) {
            Ok(n) if n > 0 => {
                info!(
                    "Released {} power inhibitors for extension '{}'",
                    n, extension_id
                )
            }
            Ok(_) => {}
            Err(e) => warn!(
                "Failed to release power inhibitors for '{}': {}",
                extension_id, e
            ),
        }
    }

    // Drop any agent tools this extension registered with the ToolRegistry.
    // Survives across launcher restarts otherwise — no other path clears
    // them on uninstall.
    run_tool_registry_cleanup_on_uninstall(app_handle, extension_id);

    // Drop runtime-registered dynamic commands and remove their search-index
    // entries. The full extension persistence sweep above (`command_arg_defaults
    // ::clear_for_extension`) already removed the dynamic argument last-value
    // rows, so no separate persistence cleanup is needed here.
    if let Some(dyn_registry) =
        app_handle.try_state::<crate::extensions::dynamic_commands::DynamicCommandRegistry>()
    {
        match dyn_registry.clear_for_extension(extension_id) {
            Ok(removed) if !removed.is_empty() => {
                info!(
                    "Dropped {} dynamic command registration(s) for extension '{}'",
                    removed.len(),
                    extension_id
                );
                if let Some(search_state) =
                    crate::search_engine::try_managed_search_state(app_handle)
                {
                    if let Err(e) = search_state.replace_dynamic_commands(extension_id, &[]) {
                        warn!(
                            "Failed to remove dynamic command search items for '{}': {}",
                            extension_id, e
                        );
                    }
                }
            }
            Ok(_) => {}
            Err(e) => warn!(
                "Failed to clear dynamic command registry for '{}': {}",
                extension_id, e
            ),
        }
    }

    // Drop any scheduled one-shot timers owned by this extension. The
    // iframe is about to disappear — firing into it would be silent.
    if let Some(timer_registry) = app_handle.try_state::<crate::timers::TimerRegistry>() {
        match timer_registry.clear_all_for_extension(extension_id) {
            Ok(n) if n > 0 => {
                info!("Cleared {} timer(s) for extension '{}'", n, extension_id)
            }
            Ok(_) => {}
            Err(e) => warn!("Failed to clear timers for '{}': {}", extension_id, e),
        }
    }

    // Drop any clipboard capture subscription held by this extension.
    if let Some(manager) =
        app_handle.try_state::<crate::clipboard_capture::ClipboardCaptureManager>()
    {
        match manager.force_remove(extension_id) {
            Ok(res) if res.transition != crate::clipboard_capture::CaptureTransition::NoChange => {
                crate::event_bridge::bridge_emit(
                    app_handle,
                    crate::commands::clipboard_capture::CAPTURE_STATE_CHANGED_EVENT,
                    &res,
                );
            }
            Ok(_) => {}
            Err(e) => warn!(
                "Failed to clear clipboard capture consumer for '{}': {}",
                extension_id, e
            ),
        }
    }

    // Kill any shell processes this extension left running. Mirrors the
    // power-inhibitor sweep above so uninstall doesn't orphan child
    // processes whose parent extension is gone.
    if let Some(shell_registry) = app_handle.try_state::<crate::shell::ShellProcessRegistry>() {
        match shell_registry.kill_all_for_extension(extension_id) {
            Ok(n) if n > 0 => {
                info!(
                    "Killed {} shell process(es) for extension '{}'",
                    n, extension_id
                )
            }
            Ok(_) => {}
            Err(e) => warn!(
                "Failed to kill shell processes for '{}': {}",
                extension_id, e
            ),
        }
    }

    // Remove all system-event subscriptions held by this extension.
    if let Some(hub) =
        app_handle.try_state::<std::sync::Arc<crate::system_events::SystemEventsHub>>()
    {
        match hub.remove_all_for_extension(extension_id) {
            Ok(n) if n > 0 => {
                info!(
                    "Removed {} system-event subscriptions for extension '{}'",
                    n, extension_id
                )
            }
            Ok(_) => {}
            Err(e) => warn!(
                "Failed to remove system-event subscriptions for '{}': {}",
                extension_id, e
            ),
        }
    }

    // Remove all app-event subscriptions held by this extension.
    if let Some(hub) = app_handle.try_state::<std::sync::Arc<crate::app_events::AppEventsHub>>() {
        match hub.remove_all_for_extension(extension_id) {
            Ok(n) if n > 0 => {
                info!(
                    "Removed {} app-event subscriptions for extension '{}'",
                    n, extension_id
                )
            }
            Ok(_) => {}
            Err(e) => warn!(
                "Failed to remove app-event subscriptions for '{}': {}",
                extension_id, e
            ),
        }
    }

    // Remove all application-index subscriptions held by this extension.
    if let Some(hub) = app_handle.try_state::<std::sync::Arc<crate::index_events::IndexEventsHub>>()
    {
        match hub.remove_all_for_extension(extension_id) {
            Ok(n) if n > 0 => info!(
                "Removed {} application-index subscriptions for extension '{}'",
                n, extension_id
            ),
            Ok(_) => {}
            Err(e) => warn!(
                "Failed to remove application-index subscriptions for '{}': {}",
                extension_id, e
            ),
        }
    }

    // Close every filesystem watcher owned by this extension. Mirrors
    // the application-index sweep above — debouncer threads die when
    // their owning `WatcherEntry` drops out of the registry's HashMap.
    if let Some(registry) =
        app_handle.try_state::<std::sync::Arc<crate::fs_watcher::FsWatcherRegistry>>()
    {
        match registry.remove_all_for_extension(extension_id) {
            Ok(n) if n > 0 => info!(
                "Closed {} filesystem watchers for extension '{}'",
                n, extension_id
            ),
            Ok(_) => {}
            Err(e) => warn!(
                "Failed to close filesystem watchers for '{}': {}",
                extension_id, e
            ),
        }
    }

    run_http_client_cleanup(app_handle, extension_id, "uninstalled");

    // Close all active SSE streams owned by this extension.
    if let Some(sse_registry) = app_handle.try_state::<crate::network::sse::SseStreamRegistry>() {
        sse_registry.close_for_extension(extension_id);
    }

    // Close all active WebSockets owned by this extension.
    if let Some(ws_manager) = app_handle.try_state::<crate::network::websocket::WebSocketManager>()
    {
        let n = ws_manager.close_all_for_extension(extension_id).await;
        if n > 0 {
            info!("Closed {} WebSocket(s) for extension '{}'", n, extension_id);
        }
    }

    // Drop pending notification actions owned by this extension so the OS
    // can't fire a "Extend 30m" button into an extension that no longer
    // exists. Mirrors PowerRegistry / AppEventsHub above — uninstall-only,
    // since disable leaves the extension's manifest intact and the
    // NotificationActionBridge already filters clicks on disabled ones.
    if let Some(notif_registry) =
        app_handle.try_state::<std::sync::Arc<crate::notifications::NotificationActionRegistry>>()
    {
        let n = notif_registry.remove_all_for_extension(extension_id);
        if n > 0 {
            info!("Dropped {n} pending notification actions for extension '{extension_id}'");
        }
    }

    // Destroy every tray icon owned by this extension. Each registered
    // top-level `IStatusBarItem` lives as an independent menu-bar tray, so
    // uninstall sweeps them so the icons vanish the moment the extension
    // is gone.
    if let Some(tray_mgr) = app_handle.try_state::<crate::extension_tray::ExtensionTrayManager>() {
        match tray_mgr.remove_all_for_extension(extension_id) {
            Ok(removed) if !removed.is_empty() => {
                info!(
                    "Removed {} tray icon(s) for extension '{}'",
                    removed.len(),
                    extension_id
                );
            }
            Ok(_) => {}
            Err(e) => warn!("Failed to remove tray icons for '{}': {}", extension_id, e),
        }
    }

    // Notify frontend
    crate::event_bridge::bridge_emit(app_handle, "extensions_updated", ());

    // Tear down both worker and view context machines so a subsequent
    // reinstall doesn't collide with stale mailbox/strike entries.
    if let Some(mgr) = app_handle
        .try_state::<std::sync::Arc<crate::extensions::extension_runtime::ExtensionRuntimeManager>>(
        )
    {
        crate::commands::extension_runtime::notify_extension_removed(
            &mgr,
            app_handle,
            extension_id.to_string(),
        );
    }

    // Drop launcher-brokered extension state AFTER both context machines
    // are torn down. `tear_down_both` above is synchronous,
    // so by the time we reach here no new dispatch can route to the old
    // mailbox; a late `state:set` from a dying iframe is rejected upstream
    // by the IpcRouter (the registry no longer knows the extension), so
    // this clear cannot race a repopulating write.
    if let Some(state_svc) = app_handle
        .try_state::<std::sync::Arc<crate::extensions::extension_state::ExtensionStateService>>()
    {
        match state_svc.clear(extension_id) {
            Ok(n) if n > 0 => {
                info!("Cleared {n} extension_state row(s) for extension '{extension_id}'")
            }
            Ok(_) => {}
            Err(e) => warn!("Failed to clear extension_state for '{extension_id}': {e}"),
        }
    }

    info!(
        "Extension '{}' uninstalled successfully (directory + settings + registry + storage)",
        extension_id
    );
    Ok(())
}

pub(crate) fn list_installed(app_handle: &AppHandle) -> Result<Vec<String>, AppError> {
    let extensions_dir = get_app_data_dir(app_handle)?.join("extensions");

    if !extensions_dir.exists() {
        return Ok(Vec::new());
    }

    let entries = fs::read_dir(&extensions_dir)?;

    let mut extension_dirs = Vec::new();

    for entry in entries {
        let entry = entry?;

        if entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false) {
            if let Some(path_str) = entry.path().to_str() {
                extension_dirs.push(path_str.to_string());
            }
        }
    }

    Ok(extension_dirs)
}

pub(crate) fn discover_all(
    app_handle: &AppHandle,
    registry: &ExtensionRegistryState,
) -> Result<Vec<ExtensionRecord>, AppError> {
    let mut all_records: Vec<ExtensionRecord> = Vec::new();

    // 1. Load built-in platform features from static descriptors (zero cold-boot disk crawling)
    let builtin_records = discovery::get_builtin_records();
    all_records.extend(builtin_records);

    // 2. Scan installed extensions
    let extensions_dir = get_extensions_dir(app_handle)?;
    let installed_records = discovery::scan_extensions_dir(Path::new(&extensions_dir), false);
    all_records.extend(installed_records);

    // 3. Scan dev extensions
    let dev_paths = get_dev_extension_paths(app_handle)?;
    for (id, path) in &dev_paths {
        let manifest_path = Path::new(path).join("manifest.json");
        // Also check dist/ subfolder
        let alt_manifest_path = Path::new(path).join("dist").join("manifest.json");
        let actual_path = if manifest_path.exists() {
            manifest_path
        } else if alt_manifest_path.exists() {
            alt_manifest_path
        } else {
            warn!("Dev extension {} has no manifest.json at {:?}", id, path);
            continue;
        };

        match discovery::read_manifest(&actual_path) {
            Ok(manifest) => {
                let compatibility = discovery::validate_compatibility(&manifest);
                upsert_extension_record(
                    &mut all_records,
                    ExtensionRecord {
                        first_view_component: manifest.first_view_component().map(String::from),
                        manifest,
                        enabled: true,
                        is_built_in: false,
                        disableable: true,
                        path: path.clone(),
                        compatibility,
                    },
                );
            }
            Err(e) => warn!("Failed to load dev extension {}: {}", id, e),
        }
    }

    // 4. Apply enabled/disabled state from store
    apply_extension_states(app_handle, &mut all_records)?;

    // 4b. One-shot consent migration for extensions installed before the
    // consent surface shipped. Runs after enabled state is applied so only
    // actually-enabled extensions are grandfathered. Failure must not abort
    // discovery — affected extensions degrade to the needs-consent path.
    if let Err(e) = crate::extensions::consent::run_grandfather_migration(app_handle, &all_records)
    {
        warn!("Consent grandfather migration failed: {}", e);
    }

    // 5. Order for display: built-ins first, then each group alphabetically.
    sort_extension_records(&mut all_records);

    // 6. Update registry
    let mut reg = registry.extensions.lock().map_err(|_| AppError::Lock)?;
    reg.clear();
    for record in &all_records {
        reg.insert(record.manifest.id.clone(), record.clone());
    }

    info!(
        "Discovered {} extensions ({} built-in, {} installed/dev)",
        all_records.len(),
        all_records.iter().filter(|r| r.is_built_in).count(),
        all_records.iter().filter(|r| !r.is_built_in).count(),
    );

    Ok(all_records)
}

/// Inserts or replaces an extension record by `manifest.id` so discovery never
/// emits duplicate IDs when an extension exists in both `extensions/` (e.g.
/// symlinked by `asyar link --dev`) and `dev_extensions.json`.
fn upsert_extension_record(records: &mut Vec<ExtensionRecord>, record: ExtensionRecord) {
    records.retain(|existing| existing.manifest.id != record.manifest.id);
    records.push(record);
}

/// Built-ins first, then each group ordered alphabetically by name
/// (case-insensitive, matching the `name_lower` tie-break convention used by
/// `search_engine::mod::merged_search`).
fn sort_extension_records(records: &mut [ExtensionRecord]) {
    records.sort_by(|a, b| {
        b.is_built_in.cmp(&a.is_built_in).then_with(|| {
            a.manifest
                .name
                .to_lowercase()
                .cmp(&b.manifest.name.to_lowercase())
        })
    });
}

/// Validates whether an extension can be disabled.
/// Built-in features require `record.disableable == true`.
/// Installed extensions can always be disabled.
pub(crate) fn validate_can_disable(record: &ExtensionRecord) -> Result<(), AppError> {
    if record.is_built_in && !record.disableable {
        return Err(AppError::Validation(format!(
            "Cannot disable required built-in extension: {}",
            record.manifest.id
        )));
    }
    Ok(())
}

/// Applies the enabled map to extension records.
/// Required built-in features are always kept enabled: true.
/// Disableable built-in features and installed extensions respect the map (defaulting to enabled: true if absent).
pub(crate) fn apply_enabled_map(
    records: &mut [ExtensionRecord],
    enabled_map: &serde_json::Map<String, serde_json::Value>,
) {
    for record in records.iter_mut() {
        if record.is_built_in && !record.disableable {
            record.enabled = true;
        } else if let Some(enabled) = enabled_map.get(&record.manifest.id) {
            record.enabled = enabled.as_bool().unwrap_or(true);
        }
    }
}

pub(crate) fn apply_extension_states(
    app_handle: &AppHandle,
    records: &mut [ExtensionRecord],
) -> Result<(), AppError> {
    use tauri_plugin_store::StoreExt;
    let store = app_handle
        .store("settings.dat")
        .map_err(|e| AppError::Other(format!("Failed to open settings store: {}", e)))?;

    if let Some(settings_value) = store.get("settings") {
        if let Some(extensions) = settings_value.get("extensions") {
            if let Some(enabled_val) = extensions.get("enabled") {
                if let Some(enabled_map) = enabled_val.as_object() {
                    apply_enabled_map(records, enabled_map);
                }
            }
        }
    }

    Ok(())
}

#[cfg(test)]
#[allow(clippy::items_after_test_module)]
mod tests {
    use super::*;
    use crate::extensions::{CompatibilityStatus, ExtensionManifest};
    use crate::network::client_pool::{ClientScope, Route, ScopedHttpClientPool};
    use crate::notifications::{NotificationActionRegistry, PendingAction};
    use std::sync::Arc;

    fn make_record(id: &str, name: &str, is_built_in: bool) -> ExtensionRecord {
        ExtensionRecord {
            manifest: ExtensionManifest {
                resolved_icon: None,
                id: id.into(),
                name: name.into(),
                version: "1.0.0".into(),
                description: String::new(),
                author: None,
                extension_type: None,
                category: None,
                lifecycle: None,
                background: None,
                searchable: None,
                icon: None,
                commands: vec![],
                permissions: None,
                permission_args: None,
                min_app_version: None,
                asyar_sdk: None,
                platforms: None,
                preferences: None,
                actions: None,
                onboarding: None,
                tools: None,
                runtimes: None,
                walkthrough: None,
                web_search_engines: None,
                web_readers: None,
                ai_providers: None,
                file_search_providers: None,
            },
            enabled: true,
            is_built_in,
            disableable: !is_built_in,
            path: format!("/tmp/{id}"),
            compatibility: CompatibilityStatus::Unknown,
            first_view_component: None,
        }
    }

    fn seed_http_client(pool: &ScopedHttpClientPool, extension_id: &str) {
        pool.acquire(
            ClientScope::Extension(extension_id.into()),
            Route::Pinned,
            "http",
            "speaker.local",
            1400,
            &["192.168.1.20:1400".parse().unwrap()],
        )
        .unwrap();
    }

    #[test]
    fn upsert_extension_record_replaces_duplicate_id() {
        let mut installed = make_record("org.asyar.tokyo-night", "Tokyo Night", false);
        installed.path = "/installed/tokyo".to_string();
        let mut dev = make_record("org.asyar.tokyo-night", "Tokyo Night", false);
        dev.path = "/dev/tokyo".to_string();
        let other = make_record("org.asyar.catppuccin", "Catppuccin", false);

        let mut records = vec![installed, other];
        upsert_extension_record(&mut records, dev);

        assert_eq!(records.len(), 2);
        let tokyo: Vec<_> = records
            .iter()
            .filter(|r| r.manifest.id == "org.asyar.tokyo-night")
            .collect();
        assert_eq!(tokyo.len(), 1);
        assert_eq!(tokyo[0].path, "/dev/tokyo");
    }

    #[test]
    fn disable_hook_evicts_only_the_disabled_extensions_http_clients() {
        let app = tauri::test::mock_app();
        let pool = ScopedHttpClientPool::new();
        seed_http_client(&pool, "alpha");
        seed_http_client(&pool, "beta");
        app.manage(pool);

        run_http_client_cleanup(app.handle(), "alpha", "disabled");

        let pool: tauri::State<'_, ScopedHttpClientPool> = app.state();
        assert_eq!(
            pool.len_for_scope(&ClientScope::Extension("alpha".into())),
            0
        );
        assert_eq!(
            pool.len_for_scope(&ClientScope::Extension("beta".into())),
            1
        );
    }

    #[test]
    fn uninstall_hook_evicts_the_uninstalled_extensions_http_clients() {
        let app = tauri::test::mock_app();
        let pool = ScopedHttpClientPool::new();
        seed_http_client(&pool, "alpha");
        app.manage(pool);

        run_http_client_cleanup(app.handle(), "alpha", "uninstalled");

        let pool: tauri::State<'_, ScopedHttpClientPool> = app.state();
        assert_eq!(
            pool.len_for_scope(&ClientScope::Extension("alpha".into())),
            0
        );
    }

    #[test]
    fn sort_extension_records_puts_built_ins_first_then_orders_each_group_by_name() {
        let mut records = vec![
            make_record("c", "Charlie", false),
            make_record("b-builtin", "Bravo", true),
            make_record("a", "Alpha", false),
            make_record("a-builtin", "alpha", true),
        ];

        sort_extension_records(&mut records);

        let ids: Vec<&str> = records.iter().map(|r| r.manifest.id.as_str()).collect();
        // Built-ins first (case-insensitive name order: alpha, Bravo), then
        // installed/dev (case-insensitive name order: Alpha, Charlie).
        assert_eq!(ids, vec!["a-builtin", "b-builtin", "a", "c"]);
    }

    #[test]
    fn sort_extension_records_is_case_insensitive() {
        let mut records = vec![
            make_record("z", "zebra", false),
            make_record("a", "Apple", false),
        ];

        sort_extension_records(&mut records);

        let ids: Vec<&str> = records.iter().map(|r| r.manifest.id.as_str()).collect();
        assert_eq!(ids, vec!["a", "z"]);
    }

    fn pending(ext: &str, cmd: &str) -> PendingAction {
        PendingAction {
            extension_id: ext.to_string(),
            command_id: cmd.to_string(),
            args_json: None,
        }
    }

    /// Mirrors the block wired into `uninstall` — the unit under test is
    /// "given a live AppHandle with a managed registry, the lifecycle hook
    /// drops pending actions only for the uninstalled extension".
    ///
    /// Generic over `Runtime` so `tauri::test::mock_app()` (which returns a
    /// `MockRuntime`-bound handle) can drive it.
    fn run_notification_cleanup<R: tauri::Runtime>(
        app_handle: &tauri::AppHandle<R>,
        extension_id: &str,
    ) {
        if let Some(reg) = app_handle.try_state::<Arc<NotificationActionRegistry>>() {
            let n = reg.remove_all_for_extension(extension_id);
            if n > 0 {
                info!("Dropped {n} pending notification actions for extension '{extension_id}'");
            }
        }
    }

    #[test]
    fn uninstall_hook_drops_only_the_uninstalled_extensions_entries() {
        let app = tauri::test::mock_app();
        let registry = Arc::new(NotificationActionRegistry::new());
        registry.insert_many(
            "notif-alpha",
            vec![("extend".to_string(), pending("alpha", "cmd"))],
        );
        registry.insert_many(
            "notif-beta",
            vec![("stop".to_string(), pending("beta", "cmd"))],
        );
        app.manage(Arc::clone(&registry));

        run_notification_cleanup(app.handle(), "alpha");

        assert!(registry.lookup("notif-alpha", "extend").is_none());
        assert!(registry.lookup("notif-beta", "stop").is_some());
    }

    #[test]
    fn uninstall_hook_is_noop_without_managed_registry() {
        let app = tauri::test::mock_app();
        // No registry managed — verifies the try_state guard protects the
        // uninstall path from crashing on fresh profiles or test harnesses
        // that skip the notifications module.
        run_notification_cleanup(app.handle(), "alpha");
    }

    #[test]
    fn uninstall_hook_is_noop_when_extension_has_no_pending_actions() {
        let app = tauri::test::mock_app();
        let registry = Arc::new(NotificationActionRegistry::new());
        registry.insert_many(
            "notif-beta",
            vec![("stop".to_string(), pending("beta", "cmd"))],
        );
        app.manage(Arc::clone(&registry));

        run_notification_cleanup(app.handle(), "alpha");

        // beta entries intact, nothing removed.
        assert!(registry.lookup("notif-beta", "stop").is_some());
    }

    /// Exercises only the drop half of the uninstall hook — never calls
    /// `kill_all_for_extension`. `libc::kill(pid as i32, SIGKILL)` with any
    /// pid whose i32 cast is negative (including u32::MAX → -1) fans the
    /// signal out to every process the tester owns on POSIX, so the test
    /// path stays off `libc::kill` entirely and asserts the registry state
    /// via `remove_all_for_extension` instead.
    fn run_shell_cleanup_drop_only<R: tauri::Runtime>(
        app_handle: &tauri::AppHandle<R>,
        extension_id: &str,
    ) -> usize {
        app_handle
            .try_state::<crate::shell::ShellProcessRegistry>()
            .map(|reg| {
                reg.remove_all_for_extension(extension_id)
                    .unwrap_or_default()
                    .len()
            })
            .unwrap_or(0)
    }

    #[test]
    fn uninstall_hook_drops_only_the_uninstalled_extensions_spawns() {
        let app = tauri::test::mock_app();
        let registry = crate::shell::ShellProcessRegistry::new();
        // Safe fake pids — never signalled because the test uses the drop-
        // only helper.
        registry
            .register_spawn("s1", "alpha", "/bin/echo", &[], 1001)
            .unwrap();
        registry
            .register_spawn("s2", "beta", "/bin/echo", &[], 1002)
            .unwrap();
        registry
            .register_spawn("s3", "alpha", "/bin/echo", &[], 1003)
            .unwrap();
        app.manage(registry);

        let removed = run_shell_cleanup_drop_only(app.handle(), "alpha");
        assert_eq!(removed, 2);

        let reg: tauri::State<'_, crate::shell::ShellProcessRegistry> = app.state();
        assert!(!reg.contains("s1").unwrap());
        assert!(!reg.contains("s3").unwrap());
        assert!(reg.contains("s2").unwrap(), "other extensions untouched");
    }

    #[test]
    fn uninstall_hook_shell_cleanup_is_noop_without_managed_registry() {
        let app = tauri::test::mock_app();
        let removed = run_shell_cleanup_drop_only(app.handle(), "alpha");
        assert_eq!(removed, 0);
    }

    #[test]
    fn disable_hook_drops_only_the_disabled_extensions_spawns() {
        let app = tauri::test::mock_app();
        let registry = crate::shell::ShellProcessRegistry::new();
        registry
            .register_spawn("alpha-live", "alpha", "/bin/echo", &[], 1101)
            .unwrap();
        registry
            .register_spawn("beta-live", "beta", "/bin/echo", &[], 1102)
            .unwrap();
        app.manage(registry);

        run_shell_cleanup_drop_only(app.handle(), "alpha");

        let reg: tauri::State<'_, crate::shell::ShellProcessRegistry> = app.state();
        assert!(!reg.contains("alpha-live").unwrap());
        assert!(reg.contains("beta-live").unwrap());
    }

    /// Mirror of the cleanup block wired into `uninstall` and the disable
    /// path of `set_enabled` — the unit under test is "given a live
    /// AppHandle with a managed TimerRegistry, dropping the extension
    /// clears only its pending + fired timers".
    fn run_timer_cleanup<R: tauri::Runtime>(
        app_handle: &tauri::AppHandle<R>,
        extension_id: &str,
    ) -> usize {
        app_handle
            .try_state::<crate::timers::TimerRegistry>()
            .map(|reg| reg.clear_all_for_extension(extension_id).unwrap_or(0))
            .unwrap_or(0)
    }

    fn seeded_timer_registry() -> crate::timers::TimerRegistry {
        let reg = crate::timers::TimerRegistry::for_test();
        // alpha has two pending + one fired; beta has one pending — verify
        // nothing of beta's survives-or-disappears accidentally.
        let a1 = reg.schedule("alpha", "bell", "{}", 2_000, 1_000).unwrap();
        let _a2 = reg.schedule("alpha", "bell", "{}", 3_000, 1_000).unwrap();
        reg.mark_fired("alpha", &a1, 2_500).unwrap();
        let _b1 = reg.schedule("beta", "bell", "{}", 4_000, 1_000).unwrap();
        reg
    }

    #[test]
    fn uninstall_hook_drops_only_the_uninstalled_extensions_timers() {
        let app = tauri::test::mock_app();
        let reg = seeded_timer_registry();
        app.manage(reg);

        let removed = run_timer_cleanup(app.handle(), "alpha");
        assert_eq!(removed, 2, "alpha had 1 fired + 1 pending (a1 was fired)");

        let reg: tauri::State<'_, crate::timers::TimerRegistry> = app.state();
        assert!(reg.list_pending("alpha").unwrap().is_empty());
        assert_eq!(reg.list_pending("beta").unwrap().len(), 1);
    }

    #[test]
    fn uninstall_hook_timer_cleanup_is_noop_without_managed_registry() {
        let app = tauri::test::mock_app();
        let removed = run_timer_cleanup(app.handle(), "alpha");
        assert_eq!(removed, 0);
    }

    #[test]
    fn disable_hook_drops_only_the_disabled_extensions_timers() {
        // A disabled extension's iframe won't exist, so silent misfires
        // would be worse than a user having to re-schedule on re-enable.
        let app = tauri::test::mock_app();
        let reg = seeded_timer_registry();
        app.manage(reg);

        let removed = run_timer_cleanup(app.handle(), "alpha");
        assert_eq!(removed, 2);

        let reg: tauri::State<'_, crate::timers::TimerRegistry> = app.state();
        assert!(reg.list_pending("alpha").unwrap().is_empty());
        assert_eq!(reg.list_pending("beta").unwrap().len(), 1);
    }

    /// Mirrors the searchbar-accessory cleanup block wired into `uninstall`
    /// — the unit under test is "given a connection seeded with rows for two
    /// extensions, the lifecycle hook drops rows only for the uninstalled
    /// extension". The block dispatches to
    /// `searchbar_accessory::clear_for_extension`, so the helper invokes
    /// the same function the production block does.
    fn run_searchbar_accessory_cleanup(conn: &rusqlite::Connection, extension_id: &str) -> u64 {
        crate::storage::searchbar_accessory::clear_for_extension(conn, extension_id).unwrap_or(0)
    }

    #[test]
    fn uninstall_hook_clears_searchbar_accessory_state() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::storage::searchbar_accessory::init_table(&conn).unwrap();

        crate::storage::searchbar_accessory::set(&conn, "ext-target", "cmd-1", "images").unwrap();
        crate::storage::searchbar_accessory::set(&conn, "ext-target", "cmd-2", "text").unwrap();
        crate::storage::searchbar_accessory::set(&conn, "ext-other", "cmd-1", "files").unwrap();

        let removed = run_searchbar_accessory_cleanup(&conn, "ext-target");
        assert_eq!(removed, 2);

        assert_eq!(
            crate::storage::searchbar_accessory::get(&conn, "ext-target", "cmd-1").unwrap(),
            None
        );
        assert_eq!(
            crate::storage::searchbar_accessory::get(&conn, "ext-target", "cmd-2").unwrap(),
            None
        );
        assert_eq!(
            crate::storage::searchbar_accessory::get(&conn, "ext-other", "cmd-1").unwrap(),
            Some("files".to_string())
        );
    }

    #[test]
    fn uninstall_clears_onboarding_row() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        crate::extensions::onboarding_state::init_table(&conn).unwrap();
        crate::extensions::onboarding_state::mark_onboarded(&conn, "ext.a", 1).unwrap();
        assert!(crate::extensions::onboarding_state::is_onboarded(&conn, "ext.a").unwrap());

        // Slice of uninstall behavior under test — full uninstall path also tears
        // down the runtime, deletes files, etc.
        crate::extensions::onboarding_state::clear(&conn, "ext.a").unwrap();

        assert!(!crate::extensions::onboarding_state::is_onboarded(&conn, "ext.a").unwrap());
    }

    #[test]
    fn required_builtin_rejects_disable_validation() {
        let mut req_record = make_record("settings", "Settings", true);
        req_record.disableable = false;

        let err =
            validate_can_disable(&req_record).expect_err("required built-in must reject disable");
        match err {
            AppError::Validation(msg) => {
                assert!(msg.contains("Cannot disable required built-in"));
                assert!(msg.contains("settings"));
            }
            other => panic!("expected AppError::Validation, got {:?}", other),
        }
    }

    #[test]
    fn optional_builtin_allows_disable_validation() {
        let mut opt_record = make_record("clipboard-history", "Clipboard History", true);
        opt_record.disableable = true;

        assert!(
            validate_can_disable(&opt_record).is_ok(),
            "optional built-in must allow disable"
        );
    }

    #[test]
    fn file_search_builtin_allows_disable_validation() {
        let mut fs_record = make_record("file-search", "File Search", true);
        fs_record.disableable = true;

        assert!(
            validate_can_disable(&fs_record).is_ok(),
            "file-search optional built-in must allow disable"
        );
    }

    #[test]
    fn optional_builtins_allow_disable_validation() {
        for (id, name) in [
            ("notes", "Notes"),
            ("runs", "Runs"),
            ("snippets", "Snippets"),
            ("store", "Store"),
            ("walkthrough", "Walkthrough"),
            ("agents", "Agents"),
            ("calculator", "Calculator"),
            ("mcp", "MCP"),
            ("portals", "Portals"),
            ("scripts", "Scripts"),
            ("shortcuts", "Shortcuts"),
            ("system-settings", "System Settings"),
            ("window-management", "Window Management"),
            ("raycast-import", "Raycast Import"),
        ] {
            let mut record = make_record(id, name, true);
            record.disableable = true;

            assert!(
                validate_can_disable(&record).is_ok(),
                "{id} optional built-in must allow disable"
            );
        }
    }

    #[test]
    fn installed_extension_allows_disable_validation() {
        let inst_record = make_record("com.example.ext", "Example", false);
        assert!(
            validate_can_disable(&inst_record).is_ok(),
            "installed extension must allow disable"
        );
    }

    #[test]
    fn apply_enabled_map_respects_disableable_policy() {
        let mut req_record = make_record("system", "System", true);
        req_record.disableable = false;

        let opt_ids = [
            "clipboard-history",
            "file-search",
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
            "system-settings",
            "window-management",
            "raycast-import",
        ];

        let mut inst_record = make_record("com.example.ext", "Example", false);
        inst_record.disableable = true;

        let mut records = vec![req_record];
        let mut map = serde_json::Map::new();
        map.insert("system".to_string(), serde_json::json!(false));

        for id in opt_ids {
            let mut rec = make_record(id, id, true);
            rec.disableable = true;
            records.push(rec);
            map.insert(id.to_string(), serde_json::json!(false));
        }

        records.push(inst_record);
        map.insert("com.example.ext".to_string(), serde_json::json!(false));

        apply_enabled_map(&mut records, &map);

        let system = records.iter().find(|r| r.manifest.id == "system").unwrap();
        assert!(
            system.enabled,
            "required built-in MUST remain enabled: true even if map says false"
        );

        for id in opt_ids {
            let rec = records.iter().find(|r| r.manifest.id == id).unwrap();
            assert!(
                !rec.enabled,
                "{id} optional built-in MUST be disabled: false when map says false"
            );
        }

        let inst = records
            .iter()
            .find(|r| r.manifest.id == "com.example.ext")
            .unwrap();
        assert!(
            !inst.enabled,
            "installed extension MUST be disabled: false when map says false"
        );
    }
}

pub(crate) async fn set_enabled(
    app_handle: &AppHandle,
    registry: &ExtensionRegistryState,
    extension_id: &str,
    enabled: bool,
) -> Result<(), AppError> {
    // Update registry and capture whether this extension declares a worker,
    // plus its manifest-command search ids for the disable-path index purge.
    let has_background_main: bool;
    let command_object_ids: Vec<String>;
    {
        let mut reg = registry.extensions.lock().map_err(|_| AppError::Lock)?;
        if let Some(record) = reg.get_mut(extension_id) {
            if !enabled {
                validate_can_disable(record)?;
            }
            record.enabled = enabled;
            has_background_main = record
                .manifest
                .background
                .as_ref()
                .map(|b| !b.main.trim().is_empty())
                .unwrap_or(false);
            command_object_ids = record
                .manifest
                .commands
                .iter()
                .map(|cmd| format!("cmd_{}_{}", extension_id, cmd.id))
                .collect();
        } else {
            return Err(AppError::NotFound(format!(
                "Extension not found: {}",
                extension_id
            )));
        }
    }

    // Persist to store
    use tauri_plugin_store::StoreExt;
    let store = app_handle
        .store("settings.dat")
        .map_err(|e| AppError::Other(format!("Failed to open settings store: {}", e)))?;

    let mut settings = store.get("settings").unwrap_or(serde_json::json!({}));

    if settings.get("extensions").is_none() {
        settings["extensions"] = serde_json::json!({"enabled": {}});
    }

    let extensions = settings.get_mut("extensions").unwrap();
    if extensions.get("enabled").is_none() {
        extensions["enabled"] = serde_json::json!({});
    }
    extensions["enabled"][extension_id] = serde_json::json!(enabled);

    store.set("settings", settings);
    store
        .save()
        .map_err(|e| AppError::Other(format!("Failed to save settings: {}", e)))?;

    // Disabling an extension tears down its menu-bar tray icons; they'll be
    // recreated the next time the extension registers them after re-enable.
    if !enabled {
        if let Some(tray_mgr) =
            app_handle.try_state::<crate::extension_tray::ExtensionTrayManager>()
        {
            match tray_mgr.remove_all_for_extension(extension_id) {
                Ok(removed) if !removed.is_empty() => {
                    info!(
                        "Removed {} tray icon(s) for disabled extension '{}'",
                        removed.len(),
                        extension_id
                    );
                }
                Ok(_) => {}
                Err(e) => warn!(
                    "Failed to remove tray icons for disabled '{}': {}",
                    extension_id, e
                ),
            }
        }

        // Kill any shell processes this extension left running. On re-enable
        // the extension boots fresh; leaving orphaned children around would
        // leak both PIDs and the outer iframe's stream handles.
        if let Some(shell_registry) = app_handle.try_state::<crate::shell::ShellProcessRegistry>() {
            match shell_registry.kill_all_for_extension(extension_id) {
                Ok(n) if n > 0 => {
                    info!(
                        "Killed {} shell process(es) for disabled extension '{}'",
                        n, extension_id
                    );
                }
                Ok(_) => {}
                Err(e) => warn!(
                    "Failed to kill shell processes for disabled '{}': {}",
                    extension_id, e
                ),
            }
        }

        // Drop any scheduled one-shot timers. A disabled extension's iframe
        // won't exist, so leaving timers in place would produce silent
        // misfires; user can reschedule on re-enable if they want.
        if let Some(timer_registry) = app_handle.try_state::<crate::timers::TimerRegistry>() {
            match timer_registry.clear_all_for_extension(extension_id) {
                Ok(n) if n > 0 => {
                    info!(
                        "Cleared {} timer(s) for disabled extension '{}'",
                        n, extension_id
                    );
                }
                Ok(_) => {}
                Err(e) => warn!(
                    "Failed to clear timers for disabled '{}': {}",
                    extension_id, e
                ),
            }
        }

        // Close filesystem watchers. Disabled extensions have no iframe, so
        // any push events would be dropped by createPushBridge anyway —
        // better to release the watcher thread + kernel FS-watch slots.
        if let Some(fs_registry) =
            app_handle.try_state::<std::sync::Arc<crate::fs_watcher::FsWatcherRegistry>>()
        {
            match fs_registry.remove_all_for_extension(extension_id) {
                Ok(n) if n > 0 => info!(
                    "Closed {} filesystem watcher(s) for disabled extension '{}'",
                    n, extension_id
                ),
                Ok(_) => {}
                Err(e) => warn!(
                    "Failed to close filesystem watchers for disabled '{}': {}",
                    extension_id, e
                ),
            }
        }

        run_http_client_cleanup(app_handle, extension_id, "disabled");

        // Close active SSE streams. Disabled extensions have no target.
        if let Some(sse_registry) = app_handle.try_state::<crate::network::sse::SseStreamRegistry>()
        {
            sse_registry.close_for_extension(extension_id);
        }

        // Close WebSocket connections. Disabled extensions have no iframe.
        if let Some(ws_manager) =
            app_handle.try_state::<crate::network::websocket::WebSocketManager>()
        {
            let n = ws_manager.close_all_for_extension(extension_id).await;
            if n > 0 {
                info!(
                    "Closed {} WebSocket(s) for disabled extension '{}'",
                    n, extension_id
                );
            }
        }

        // Drop any dynamic command registrations for this extension and
        // remove them from the search index. Persistence is preserved so
        // a re-enable can restore the user's last argument values.
        if let Some(dyn_registry) =
            app_handle.try_state::<crate::extensions::dynamic_commands::DynamicCommandRegistry>()
        {
            match dyn_registry.clear_for_extension(extension_id) {
                Ok(removed) if !removed.is_empty() => {
                    info!(
                        "Dropped {} dynamic command registration(s) for disabled extension '{}'",
                        removed.len(),
                        extension_id
                    );
                    if let Some(search_state) =
                        crate::search_engine::try_managed_search_state(app_handle)
                    {
                        if let Err(e) = search_state.replace_dynamic_commands(extension_id, &[]) {
                            warn!(
                                "Failed to remove dynamic command search items for disabled '{}': {}",
                                extension_id, e
                            );
                        }
                    }
                }
                Ok(_) => {}
                Err(e) => warn!(
                    "Failed to clear dynamic command registry for disabled '{}': {}",
                    extension_id, e
                ),
            }
        }

        // Drop the extension's manifest commands from the search index, the
        // same treatment dynamic commands get above — the frontend reload
        // also re-syncs the index, but only if that reload actually runs.
        // Re-enable restores the items via the normal command index sync.
        if let Some(search_state) = crate::search_engine::try_managed_search_state(app_handle) {
            for object_id in &command_object_ids {
                if let Err(e) = search_state.delete(object_id) {
                    warn!(
                        "Failed to remove search item '{}' for disabled '{}': {}",
                        object_id, extension_id, e
                    );
                }
            }
            if !command_object_ids.is_empty() {
                info!(
                    "Removed {} manifest command search item(s) for disabled extension '{}'",
                    command_object_ids.len(),
                    extension_id
                );
            }
        }

        // Drop any agent tools registered by this extension so they stop
        // appearing in agent tool listings the moment it's disabled.
        run_tool_registry_sync_on_enable_change(app_handle, registry, extension_id, false);

        // Tear down both worker and view context machines so the disabled
        // extension releases its mailbox/strike entries; re-enable starts fresh.
        if let Some(mgr) = app_handle.try_state::<std::sync::Arc<crate::extensions::extension_runtime::ExtensionRuntimeManager>>() {
            crate::commands::extension_runtime::notify_extension_removed(
                &mgr,
                app_handle,
                extension_id.to_string(),
            );
        }

        // Drop any clipboard capture subscription held by this extension.
        if let Some(manager) =
            app_handle.try_state::<crate::clipboard_capture::ClipboardCaptureManager>()
        {
            match manager.force_remove(extension_id) {
                Ok(res)
                    if res.transition != crate::clipboard_capture::CaptureTransition::NoChange =>
                {
                    crate::event_bridge::bridge_emit(
                        app_handle,
                        crate::commands::clipboard_capture::CAPTURE_STATE_CHANGED_EVENT,
                        &res,
                    );
                }
                Ok(_) => {}
                Err(e) => warn!(
                    "Failed to clear clipboard capture consumer for disabled '{}': {}",
                    extension_id, e
                ),
            }
        }

        // Clear any stale feedback diagnostics published by or for this extension.
        if let Some(feedback_state) =
            app_handle.try_state::<crate::feedback::channel::FeedbackChannelState>()
        {
            if matches!(feedback_state.dismiss_for_extension(extension_id), Ok(true)) {
                if let Ok(current) = feedback_state.current() {
                    crate::event_bridge::bridge_emit(app_handle, "feedback:changed", current);
                }
            }
        }
    } else if has_background_main {
        // Register any manifest-declared agent tools so they're available
        // to the agent runtime as soon as the extension's worker comes up.
        run_tool_registry_sync_on_enable_change(app_handle, registry, extension_id, true);

        // Always-on worker: enabling an extension with background.main must
        // materialise its worker iframe immediately. Drives the worker context
        // Dormant → Mounting and emits EVENT_MOUNT with role: worker; the
        // frontend's WorkerIframes component then spawns the iframe.
        if let Some(mgr) = app_handle.try_state::<std::sync::Arc<crate::extensions::extension_runtime::ExtensionRuntimeManager>>() {
            crate::commands::extension_runtime::auto_mount_worker(
                &mgr,
                app_handle,
                true,
                extension_id.to_string(),
            );
        }
    } else if enabled {
        // Even without a background worker, an extension may declare tools
        // for use by AI agents. Sync those into the registry on enable.
        run_tool_registry_sync_on_enable_change(app_handle, registry, extension_id, true);
    }

    // Broadcast so the main window — which owns the extension host, not the
    // settings window driving this command — reloads to match. Handled by
    // `extensionEventSubscriptions` frontend-side.
    crate::event_bridge::bridge_emit(
        app_handle,
        "asyar:extension-enabled-changed",
        serde_json::json!({ "extensionId": extension_id, "enabled": enabled }),
    );

    info!("Extension {} set to enabled={}", extension_id, enabled);
    Ok(())
}

pub(crate) fn run_http_client_cleanup<R: tauri::Runtime>(
    app_handle: &tauri::AppHandle<R>,
    extension_id: &str,
    lifecycle_state: &str,
) {
    let removed = crate::network::client_pool::evict_managed_extension(app_handle, extension_id);
    if removed > 0 {
        info!(
            "Evicted {} HTTP client pool entry(s) for {} extension '{}'",
            removed, lifecycle_state, extension_id
        );
    }
}

/// Tool-registry sync hook for `set_enabled`. Looks up the `ToolRegistry`
/// via Tauri managed state; on enable, registers any manifest-declared
/// tools; on disable, drops them. No-op when the agents module isn't
/// managed (test harnesses, fresh profiles).
///
/// Generic over `Runtime` so both production (`Wry`) and `mock_app()` in
/// tests can drive it. Mirrors the shape of the other lifecycle cleanups
/// in this file (`run_notification_cleanup`, etc.).
pub(crate) fn run_tool_registry_sync_on_enable_change<R: tauri::Runtime>(
    app_handle: &tauri::AppHandle<R>,
    registry: &ExtensionRegistryState,
    extension_id: &str,
    enabled: bool,
) {
    let Some(tool_registry) = app_handle.try_state::<crate::agents::tools::ToolRegistryState>()
    else {
        return;
    };

    if enabled {
        let manifest_tools: Vec<crate::agents::tools::ManifestTool> = {
            let Ok(reg) = registry.extensions.lock() else {
                warn!(
                    "Failed to lock extension registry while syncing tools for '{}'",
                    extension_id
                );
                return;
            };
            reg.get(extension_id)
                .and_then(|r| r.manifest.tools.clone())
                .unwrap_or_default()
        };
        if manifest_tools.is_empty() {
            return;
        }
        if let Err(e) = tool_registry.register_tier2(extension_id, manifest_tools) {
            warn!(
                "Failed to register tools for enabled '{}': {}",
                extension_id, e
            );
        }
    } else {
        if let Err(e) = tool_registry.unregister_tier2(extension_id) {
            warn!(
                "Failed to unregister tools for disabled '{}': {}",
                extension_id, e
            );
        }
    }
}

/// Tool-registry cleanup hook for `uninstall`. Drops every tool registered
/// under `extension_id` from the agent ToolRegistry. No-op when the agents
/// module isn't managed.
pub(crate) fn run_tool_registry_cleanup_on_uninstall<R: tauri::Runtime>(
    app_handle: &tauri::AppHandle<R>,
    extension_id: &str,
) {
    let Some(tool_registry) = app_handle.try_state::<crate::agents::tools::ToolRegistryState>()
    else {
        return;
    };
    if let Err(e) = tool_registry.unregister_tier2(extension_id) {
        warn!(
            "Failed to unregister tools for uninstalled '{}': {}",
            extension_id, e
        );
    }
}

/// Startup seed for the agent ToolRegistry. On launcher relaunch,
/// previously-enabled Tier 2 extensions are restored from `settings.dat`
/// without `set_enabled` being called, so their manifest-declared tools
/// would be absent until the user re-toggled enable. This hook walks the
/// extension registry and seeds the ToolRegistry from every enabled,
/// non-built-in extension's manifest.
///
/// Mirrors the runtime-restoration shape of `restore_workers` (auto-mount
/// worker iframes for already-enabled extensions). Run once at startup
/// after `register_builtin_tools`.
pub(crate) fn run_tool_registry_seed_for_enabled_extensions<R: tauri::Runtime>(
    app_handle: &tauri::AppHandle<R>,
    registry: &ExtensionRegistryState,
) {
    let Some(tool_registry) = app_handle.try_state::<crate::agents::tools::ToolRegistryState>()
    else {
        return;
    };

    let snapshots: Vec<(String, Vec<crate::agents::tools::ManifestTool>)> = {
        let Ok(reg) = registry.extensions.lock() else {
            warn!("Failed to lock extension registry while seeding tool registry");
            return;
        };
        reg.iter()
            .filter(|(_, r)| r.enabled && !r.is_built_in)
            .filter_map(|(id, r)| {
                r.manifest
                    .tools
                    .clone()
                    .filter(|t| !t.is_empty())
                    .map(|t| (id.clone(), t))
            })
            .collect()
    };

    for (extension_id, tools) in snapshots {
        if let Err(e) = tool_registry.register_tier2(&extension_id, tools) {
            warn!(
                "Failed to seed tools for enabled extension '{}': {}",
                extension_id, e
            );
        }
    }
}

// Test-only helpers retained for direct exercise of the tool registry path.
// Production goes through `run_tool_registry_sync_on_enable_change` /
// `run_tool_registry_cleanup_on_uninstall` instead.

#[cfg(test)]
pub(crate) fn set_enabled_with_tools<R: tauri::Runtime>(
    _app_handle: &tauri::AppHandle<R>,
    registry: &ExtensionRegistryState,
    extension_id: &str,
    enabled: bool,
    tool_registry: &std::sync::Arc<crate::agents::tools::ToolRegistry>,
) -> Result<(), AppError> {
    let manifest_tools: Vec<crate::agents::tools::ManifestTool> = {
        let mut reg = registry.extensions.lock().map_err(|_| AppError::Lock)?;
        let record = reg
            .get_mut(extension_id)
            .ok_or_else(|| AppError::NotFound(format!("Extension not found: {}", extension_id)))?;
        record.enabled = enabled;
        record.manifest.tools.clone().unwrap_or_default()
    };
    if enabled {
        if !manifest_tools.is_empty() {
            tool_registry.register_tier2(extension_id, manifest_tools)?;
        }
    } else {
        tool_registry.unregister_tier2(extension_id)?;
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn uninstall_with_tools<R: tauri::Runtime>(
    _app_handle: &tauri::AppHandle<R>,
    extension_id: &str,
    registry: &ExtensionRegistryState,
    tool_registry: &std::sync::Arc<crate::agents::tools::ToolRegistry>,
) -> Result<(), AppError> {
    let _ = tool_registry.unregister_tier2(extension_id);
    {
        let mut reg = registry.extensions.lock().map_err(|_| AppError::Lock)?;
        reg.remove(extension_id);
    }
    Ok(())
}
