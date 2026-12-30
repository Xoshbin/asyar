use crate::error::AppError;
use crate::locale::NativeText;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde::Serialize;
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    App, AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder,
};

pub const TRAY_ID: &str = "asyar-tray";
pub const SETTINGS_WINDOW_LABEL: &str = "settings";

/// Watchdog for the macOS flash-free settings reveal.
#[cfg(target_os = "macos")]
const SETTINGS_REVEAL_FALLBACK_MS: u64 = 400;

const SETTINGS_WIDTH: f64 = 1000.0;
const SETTINGS_HEIGHT: f64 = 700.0;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NavigateSettingsTabPayload<'a> {
    tab: &'a str,
    extension_id: Option<&'a str>,
}

fn build_settings_url(
    tab: Option<&str>,
    extension_id: Option<&str>,
    check_updates: bool,
) -> String {
    let mut params = Vec::new();
    if let Some(t) = tab {
        params.push(format!("tab={}", utf8_percent_encode(t, NON_ALPHANUMERIC)));
    }
    if let Some(ext) = extension_id {
        params.push(format!(
            "extensionId={}",
            utf8_percent_encode(ext, NON_ALPHANUMERIC)
        ));
    }
    if check_updates {
        params.push("checkUpdates=1".to_string());
    }
    if params.is_empty() {
        "/settings".to_string()
    } else {
        format!("/settings?{}", params.join("&"))
    }
}

/// Show + focus an existing settings window. On macOS, a hidden window reveals
/// via `reveal_window_after_first_paint` to avoid flashing a stale frame.
fn show_existing_settings_window(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    if !window.is_visible().unwrap_or(false) {
        crate::platform::macos::reveal_window_after_first_paint(
            window,
            SETTINGS_REVEAL_FALLBACK_MS,
        );
        return;
    }
    let _ = window.show();
    let _ = window.set_focus();
}

/// Open the settings window lazily on demand (destroying it on close so its
/// WebKit process does not sit in memory while idle).
pub fn open_settings_window(
    app: &AppHandle,
    tab: Option<&str>,
    extension_id: Option<&str>,
    check_updates: bool,
) -> Result<(), AppError> {
    if let Some(existing) = app.get_webview_window(SETTINGS_WINDOW_LABEL) {
        if let Some(t) = tab {
            let _ = app.emit_to(
                SETTINGS_WINDOW_LABEL,
                "asyar:navigate-settings-tab",
                NavigateSettingsTabPayload {
                    tab: t,
                    extension_id,
                },
            );
        }
        show_existing_settings_window(&existing);
        if check_updates {
            crate::event_bridge::bridge_emit(app, "check-for-updates", ());
        }
        return Ok(());
    }

    let url = build_settings_url(tab, extension_id, check_updates);
    let title = crate::locale::app_native_text(app, NativeText::SettingsWindowTitle);

    let builder =
        WebviewWindowBuilder::new(app, SETTINGS_WINDOW_LABEL, WebviewUrl::App(url.into()))
            .title(title)
            .inner_size(SETTINGS_WIDTH, SETTINGS_HEIGHT)
            .resizable(true)
            .fullscreen(false)
            .visible(cfg!(not(target_os = "macos")))
            .focused(cfg!(not(target_os = "macos")));

    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);

    let window = builder
        .build()
        .map_err(|e| AppError::Platform(format!("create settings window: {e}")))?;

    #[cfg(not(target_os = "macos"))]
    let _ = window;

    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                crate::platform::macos::sync_activation_policy(&handle);
            }
        });
        crate::platform::macos::track_app_window(&window);
        crate::platform::macos::reveal_window_after_first_paint(
            &window,
            SETTINGS_REVEAL_FALLBACK_MS,
        );
    }

    Ok(())
}

/// Sets up Asyar's own menu-bar tray.
///
/// This tray is **never** touched by extensions — each top-level
/// `IStatusBarItem` an extension registers gets its own independent
/// `TrayIcon` via `crate::extension_tray`. Keeping the two flows separate
/// means core Asyar controls (Settings / Check for Updates / Quit) remain
/// visible and stable regardless of which extensions are installed.
pub fn setup_tray(app: &App) -> Result<(), Box<dyn std::error::Error>> {
    let text = |key| crate::locale::app_native_text(app, key);

    let quit_i = MenuItem::with_id(app, "quit", text(NativeText::TrayQuit), true, None::<&str>)?;
    let check_updates_i = MenuItem::with_id(
        app,
        "check-updates",
        text(NativeText::TrayCheckUpdates),
        true,
        None::<&str>,
    )?;
    let settings_i = MenuItem::with_id(
        app,
        "settings",
        text(NativeText::TraySettings),
        true,
        None::<&str>,
    )?;

    let menu = Menu::with_items(app, &[&settings_i, &check_updates_i, &quit_i])?;

    let show_tray = crate::read_show_tray_icon(app.app_handle());
    // macOS: menu bar template image so the menu bar tints it for
    // light/dark mode. Elsewhere: the full-colour app icon.
    #[cfg(target_os = "macos")]
    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .icon(tauri::include_image!("icons/MenuBarIconTemplate36x36.png"))
        .icon_as_template(true);
    #[cfg(not(target_os = "macos"))]
    let builder = TrayIconBuilder::with_id(TRAY_ID).icon(
        app.default_window_icon()
            .ok_or("Default window icon not configured")?
            .clone(),
    );
    let tray = builder
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "quit" => {
                app.exit(0);
            }
            "settings" => {
                // Spawn off the main UI thread: on Windows, building a WebView2 window
                // directly inside the tray menu callback deadlocks the message loop.
                let handle = app.clone();
                std::thread::spawn(move || {
                    if let Err(e) = open_settings_window(&handle, None, None, false) {
                        log::warn!("[tray] failed to open settings window: {e}");
                    }
                });
            }
            "check-updates" => {
                let handle = app.clone();
                std::thread::spawn(move || {
                    if let Err(e) = open_settings_window(&handle, Some("about"), None, true) {
                        log::warn!("[tray] failed to open settings window for updates: {e}");
                    }
                });
            }
            // No catch-all: extension items live on their own trays and are
            // handled by `crate::extension_tray::backend`. Unknown ids here
            // would indicate a bug and are silently ignored.
            _ => {}
        })
        .build(app)?;

    let _ = tray.set_visible(show_tray);

    Ok(())
}
