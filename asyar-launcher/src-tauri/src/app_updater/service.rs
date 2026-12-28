use log::{error, info};
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::UpdaterExt;

const CHANNEL_HEADER: &str = "X-Update-Channel";

/// Check for an available update, download it if found, and persist the sentinel.
/// Emits events to the frontend during the flow:
///   - `asyar:app-update:checking`   — before the network check
///   - `asyar:app-update:idle`       — when no update is available
///   - `asyar:app-update:downloading`— when an update is found and download begins
///   - `asyar:app-update:ready`      — when download+install is complete
///
/// Returns `Ok(Some(version))` when an update was downloaded, `Ok(None)` when
/// no update was found, or `Err(message)` on failure.
pub async fn check_and_maybe_download(
    app: &AppHandle,
    channel: &str,
) -> Result<Option<String>, String> {
    // Never self-update in dev builds: tauri-plugin-updater treats `target/debug/asyar`
    // as a `.app` bundle, clobbering `target/debug/` and breaking macOS TCC/Accessibility.
    if cfg!(debug_assertions) {
        info!("app_updater: skipping update check in dev build");
        crate::event_bridge::bridge_emit(app, "asyar:app-update:idle", ());
        return Ok(None);
    }

    // Serialize concurrent manual + scheduled update attempts so a failing
    // attempt can never delete another attempt's sentinel or clear its pending state.
    let check_lock = app
        .try_state::<crate::app_updater::AppUpdaterState>()
        .map(|s| std::sync::Arc::clone(&s.check_lock));
    let _check_guard = match check_lock.as_ref() {
        Some(lock) => Some(lock.lock().await),
        None => None,
    };

    // 1. Emit checking
    crate::event_bridge::bridge_emit(app, "asyar:app-update:checking", ());

    // 2. Build updater with channel, install scope (Windows), and stateless daily-check headers
    let today = crate::app_updater::daily_check::today_local_date();
    let check_flags = crate::app_updater::daily_check::flags_for_today(app, &today);
    let os_version = tauri_plugin_os::version().to_string();

    let channel_owned = channel.to_string();
    let mut builder = app
        .updater_builder()
        .header(CHANNEL_HEADER, channel)
        .map_err(|e| e.to_string())?
        .header(
            crate::app_updater::daily_check::OS_VERSION_HEADER,
            &os_version,
        )
        .map_err(|e| e.to_string())?;

    if let Some(scope) = crate::app_updater::install_scope::current_install_scope() {
        builder = builder
            .header(
                crate::app_updater::install_scope::INSTALL_TYPE_HEADER,
                scope.as_header_value(),
            )
            .map_err(|e| e.to_string())?;
    }

    if check_flags.first_check_today {
        builder = builder
            .header(
                crate::app_updater::daily_check::FIRST_CHECK_TODAY_HEADER,
                "1",
            )
            .map_err(|e| e.to_string())?;
    }
    if check_flags.first_install_check {
        builder = builder
            .header(
                crate::app_updater::daily_check::FIRST_INSTALL_CHECK_HEADER,
                "1",
            )
            .map_err(|e| e.to_string())?;
    }

    let updater = builder
        .version_comparator(move |current, release| {
            // Standard semver: update if remote is newer
            if release.version > current {
                return true;
            }
            // If the user selected the stable channel, is currently running a pre-release (beta),
            // and the release is a stable version (no pre-release):
            // allow moving to stable even if the beta version number was higher (downgrade to stable).
            if channel_owned == "stable"
                && !current.pre.is_empty()
                && release.version.pre.is_empty()
            {
                return true;
            }
            false
        })
        .build()
        .map_err(|e| e.to_string())?;

    // 3. Check for an update
    let update = updater.check().await.map_err(|e| e.to_string())?;

    if check_flags.first_check_today {
        if let Err(e) = crate::app_updater::daily_check::mark_checked_today(app, &today) {
            error!("app_updater: failed to persist daily check date: {}", e);
        }
    }

    match update {
        None => {
            info!("app_updater: no update available");
            crate::event_bridge::bridge_emit(app, "asyar:app-update:idle", ());
            Ok(None)
        }
        Some(mut u) => {
            // `version` is the announced/new version; `current_version` is the running one.
            let version = u.version.clone();
            info!("app_updater: update found: {}", version);

            // Write to managed state so "Restart now" can read the pending version.
            if let Some(updater_state) = app.try_state::<crate::app_updater::AppUpdaterState>() {
                if let Ok(mut pending) = updater_state.pending.lock() {
                    *pending = Some(crate::app_updater::PendingUpdate {
                        version: version.clone(),
                    });
                }
            }

            // Emit downloading
            crate::event_bridge::bridge_emit(
                app,
                "asyar:app-update:downloading",
                serde_json::json!({ "version": version }),
            );

            // Write sentinel BEFORE downloading so that even if the download fails,
            // the next startup will re-check.
            crate::app_updater::sentinel::write_sentinel(app, &version).ok();

            // Strip one-shot daily-check flags before downloading the package (often from a CDN/GitHub host).
            u.headers
                .remove(crate::app_updater::daily_check::FIRST_CHECK_TODAY_HEADER);
            u.headers
                .remove(crate::app_updater::daily_check::FIRST_INSTALL_CHECK_HEADER);

            // Download and install (passive — relies on sentinel for apply-on-next-launch flow).
            let install_result = u.download_and_install(|_chunk, _total| {}, || {}).await;

            if let Err(e) = install_result {
                let message = e.to_string();
                error!("app_updater: download_and_install failed: {}", message);
                // Clear pending state and sentinel so we never claim the update is ready
                // or loop endlessly on a failed install (e.g., UAC denied on an MSI).
                crate::app_updater::sentinel::delete_sentinel(app);
                if let Some(updater_state) = app.try_state::<crate::app_updater::AppUpdaterState>()
                {
                    if let Ok(mut pending) = updater_state.pending.lock() {
                        *pending = None;
                    }
                }
                crate::event_bridge::bridge_emit(
                    app,
                    "asyar:app-update:error",
                    serde_json::json!({ "message": message }),
                );
                return Err(message);
            }

            // Emit ready
            crate::event_bridge::bridge_emit(
                app,
                "asyar:app-update:ready",
                serde_json::json!({ "version": version }),
            );

            Ok(Some(version))
        }
    }
}

/// Called at cold start (before the main window shows). If a sentinel exists,
/// it means a previous run downloaded an update; re-check and apply it now.
pub async fn apply_on_start(app: &AppHandle) {
    // Never apply updates in dev builds; see `check_and_maybe_download`.
    if cfg!(debug_assertions) {
        return;
    }

    let sentinel = crate::app_updater::sentinel::read_sentinel(app);
    if sentinel.is_none() {
        return;
    }

    info!("app_updater: pending update sentinel found, applying on start...");

    // Delete sentinel first so a crash here doesn't loop forever.
    crate::app_updater::sentinel::delete_sentinel(app);

    // Read channel and autoCheck from settings, default to stable / true.
    let (auto_check, channel) = {
        use tauri_plugin_store::StoreExt;
        let updates = app
            .store("settings.dat")
            .ok()
            .and_then(|s| s.get("settings"))
            .and_then(|v| v.get("updates").cloned());
        let auto_check = updates
            .as_ref()
            .and_then(|u| u.get("autoCheck"))
            .and_then(|v| v.as_bool())
            .unwrap_or(crate::app_updater::scheduler::DEFAULT_AUTO_CHECK);
        let channel = updates
            .as_ref()
            .and_then(|u| u.get("channel"))
            .and_then(|c| c.as_str().map(|s| s.to_owned()))
            .unwrap_or_else(|| crate::app_updater::scheduler::DEFAULT_CHANNEL.to_string());
        (auto_check, channel)
    };

    if !auto_check {
        info!("app_updater: auto-check is disabled, skipping apply_on_start");
        if let Some(updater_state) = app.try_state::<crate::app_updater::AppUpdaterState>() {
            if let Ok(mut pending) = updater_state.pending.lock() {
                *pending = None;
            }
        }
        return;
    }

    if let Err(e) = check_and_maybe_download(app, &channel).await {
        error!("app_updater: apply_on_start failed: {}", e);
    }

    // Clear pending state after apply attempt
    if let Some(updater_state) = app.try_state::<crate::app_updater::AppUpdaterState>() {
        if let Ok(mut pending) = updater_state.pending.lock() {
            *pending = None;
        }
    }
}

#[cfg(test)]
mod tests {
    // NOTE: `check_and_maybe_download` and `apply_on_start` both require a live
    // `AppHandle` with the updater plugin registered.  Constructing a fully wired
    // mock AppHandle in unit tests is not practical with Tauri 2's architecture
    // (the plugin graph and async runtime need to be real).
    //
    // What IS tested here:
    //   • The `CHANNEL_HEADER` constant has the expected value so callers can rely on it.
    //   • Sentinel interactions used inside the service are covered by `sentinel.rs` tests.
    //
    // Integration / smoke testing:
    //   • Run the app in dev mode, open the updater settings, and click "Check for updates".
    //   • Observe the `asyar:app-update:*` events in the browser DevTools console.

    use super::*;

    #[test]
    fn test_channel_header_constant() {
        assert_eq!(CHANNEL_HEADER, "X-Update-Channel");
    }
}
