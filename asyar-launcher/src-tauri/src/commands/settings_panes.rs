//! Tauri command that deep-opens an OS settings pane for the
//! `system-settings` built-in feature.
//!
//! Host-only surface, like `system_action_run`: not mapped in the
//! `asyar:api:*` permission table, so extension workers cannot reach it.
//! Opening from Rust keeps the webview opener ACL web-only (see
//! `opener_scope.rs`); the pane target is checked against a fixed
//! allowlist before anything is opened.

use crate::error::AppError;

/// macOS System Settings pane bundle ids (ExtensionKit extensions under
/// `/System/Library/ExtensionKit/Extensions`). Must stay in sync with
/// `MACOS_SETTINGS_PANES` in `src/built-in-features/system-settings/panes.ts`;
/// a test below enforces that.
pub const MACOS_SETTINGS_PANE_IDS: &[&str] = &[
    "com.apple.wifi-settings-extension",
    "com.apple.BluetoothSettings",
    "com.apple.Network-Settings.extension",
    "com.apple.Notifications-Settings.extension",
    "com.apple.Sound-Settings.extension",
    "com.apple.Focus-Settings.extension",
    "com.apple.Screen-Time-Settings.extension",
    "com.apple.systempreferences.GeneralSettings",
    "com.apple.SystemProfiler.AboutExtension",
    "com.apple.Software-Update-Settings.extension",
    "com.apple.settings.Storage",
    "com.apple.Appearance-Settings.extension",
    "com.apple.Accessibility-Settings.extension",
    "com.apple.ControlCenter-Settings.extension",
    "com.apple.Siri-Settings.extension",
    "com.apple.Spotlight-Settings.extension",
    "com.apple.settings.PrivacySecurity.extension",
    "com.apple.Desktop-Settings.extension",
    "com.apple.Displays-Settings.extension",
    "com.apple.Wallpaper-Settings.extension",
    "com.apple.Battery-Settings.extension",
    "com.apple.Lock-Screen-Settings.extension",
    "com.apple.Touch-ID-Settings.extension",
    "com.apple.Users-Groups-Settings.extension",
    "com.apple.Internet-Accounts-Settings.extension",
    "com.apple.Keyboard-Settings.extension",
    "com.apple.Trackpad-Settings.extension",
    "com.apple.Mouse-Settings.extension",
    "com.apple.Print-Scan-Settings.extension",
    "com.apple.Date-Time-Settings.extension",
    "com.apple.Localization-Settings.extension",
    "com.apple.Sharing-Settings.extension",
    "com.apple.AirDrop-Handoff-Settings.extension",
    "com.apple.LoginItems-Settings.extension",
    "com.apple.Time-Machine-Settings.extension",
    "com.apple.Startup-Disk-Settings.extension",
];

/// Windows Settings `ms-settings:` URIs. Must stay in sync with
/// `WINDOWS_SETTINGS_PANES` in the same `panes.ts`.
pub const WINDOWS_SETTINGS_PANE_URIS: &[&str] = &[
    "ms-settings:network-wifi",
    "ms-settings:bluetooth",
    "ms-settings:network-status",
    "ms-settings:notifications",
    "ms-settings:sound",
    "ms-settings:quiethours",
    "ms-settings:about",
    "ms-settings:windowsupdate",
    "ms-settings:storagesense",
    "ms-settings:personalization",
    "ms-settings:easeofaccess-display",
    "ms-settings:privacy",
    "ms-settings:taskbar",
    "ms-settings:display",
    "ms-settings:personalization-background",
    "ms-settings:powersleep",
    "ms-settings:lockscreen",
    "ms-settings:signinoptions",
    "ms-settings:otherusers",
    "ms-settings:emailandaccounts",
    "ms-settings:typing",
    "ms-settings:devices-touchpad",
    "ms-settings:mousetouchpad",
    "ms-settings:printers",
    "ms-settings:dateandtime",
    "ms-settings:regionlanguage",
    "ms-settings:appsfeatures",
    "ms-settings:defaultapps",
    "ms-settings:startupapps",
];

/// The allowlist of the platform this build runs on.
fn platform_allowlist() -> &'static [&'static str] {
    if cfg!(target_os = "macos") {
        MACOS_SETTINGS_PANE_IDS
    } else if cfg!(target_os = "windows") {
        WINDOWS_SETTINGS_PANE_URIS
    } else {
        &[]
    }
}

fn is_allowed_pane(allowlist: &[&str], target: &str) -> bool {
    allowlist.contains(&target)
}

/// Opens the settings pane identified by `target`. Returns `false` when
/// the target is not allowlisted, the platform has no pane support yet, or the
/// OS opener fails — the caller restores the launcher in that case.
#[tauri::command]
pub async fn open_settings_pane(target: String) -> Result<bool, AppError> {
    if !is_allowed_pane(platform_allowlist(), &target) {
        log::warn!("[system-settings] rejected unknown settings pane: {target}");
        return Ok(false);
    }
    tauri::async_runtime::spawn_blocking(move || open_pane(&target))
        .await
        .map_err(|e| AppError::Other(format!("settings pane task failed: {e}")))
}

#[cfg(target_os = "macos")]
fn open_pane(bundle_id: &str) -> bool {
    std::process::Command::new("open")
        .arg(format!("x-apple.systempreferences:{bundle_id}"))
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

/// Uses `ShellExecuteW` rather than spawning `explorer.exe`, whose exit code
/// does not say whether the page opened. Values above 32 mean success.
#[cfg(target_os = "windows")]
fn open_pane(uri: &str) -> bool {
    use windows::core::{w, HSTRING, PCWSTR};
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let result = unsafe {
        ShellExecuteW(
            None,
            w!("open"),
            &HSTRING::from(uri),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    result.0 as isize > 32
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn open_pane(_target: &str) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALLOWLISTS: [&[&str]; 2] = [MACOS_SETTINGS_PANE_IDS, WINDOWS_SETTINGS_PANE_URIS];

    #[test]
    fn allowlist_accepts_known_panes() {
        for id in [
            "com.apple.Sound-Settings.extension",
            "com.apple.wifi-settings-extension",
        ] {
            assert!(is_allowed_pane(MACOS_SETTINGS_PANE_IDS, id));
        }
        for uri in ["ms-settings:sound", "ms-settings:network-wifi"] {
            assert!(is_allowed_pane(WINDOWS_SETTINGS_PANE_URIS, uri));
        }
    }

    #[test]
    fn allowlist_rejects_unknown_and_crafted_targets() {
        for target in [
            "",
            "com.apple.Unknown-Settings.extension",
            "com.apple.Sound-Settings.extension?Privacy",
            "com.apple.Sound-Settings.extension ",
            "com.apple.sound-settings.extension",
            "ms-settings:",
            "ms-settings:unknown",
            "ms-settings:sound?x=1",
            "ms-settings:sound ",
            "MS-SETTINGS:sound",
            "https://example.com",
            "-a Calculator",
            "calc.exe",
        ] {
            for allowlist in ALLOWLISTS {
                assert!(
                    !is_allowed_pane(allowlist, target),
                    "{target:?} must be rejected"
                );
            }
        }
    }

    #[test]
    fn platforms_do_not_accept_each_others_panes() {
        for id in MACOS_SETTINGS_PANE_IDS {
            assert!(!is_allowed_pane(WINDOWS_SETTINGS_PANE_URIS, id));
        }
        assert!(WINDOWS_SETTINGS_PANE_URIS
            .iter()
            .all(|uri| uri.starts_with("ms-settings:")));
    }

    #[test]
    fn allowlists_have_no_duplicates() {
        for allowlist in ALLOWLISTS {
            let mut targets = allowlist.to_vec();
            targets.sort_unstable();
            targets.dedup();
            assert_eq!(targets.len(), allowlist.len());
        }
    }

    /// The frontend pane tables and these allowlists must list the same
    /// targets, otherwise a pane shows in search but refuses to open.
    #[test]
    fn allowlists_match_frontend_pane_tables() {
        let panes_ts = include_str!("../../../src/built-in-features/system-settings/panes.ts");
        let mut frontend: Vec<&str> = panes_ts
            .split("target: '")
            .skip(1)
            .filter_map(|rest| rest.split('\'').next())
            .collect();
        frontend.sort_unstable();
        let mut allowlist = ALLOWLISTS.concat();
        allowlist.sort_unstable();
        assert_eq!(frontend, allowlist);
    }
}
