//! Global and per-item keyboard shortcut commands.
//!
//! Handles registering, unregistering, pausing, and persisting shortcuts.

use crate::error::AppError;
use crate::launcher::LauncherAction;
use crate::AppState;
use crate::SPOTLIGHT_LABEL;
use log::info;
use serde::{Deserialize, Serialize};
use std::sync::atomic::Ordering;
use tauri::AppHandle;
use tauri::Manager;
use tauri_plugin_global_shortcut::{
    Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutEvent, ShortcutState,
};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ShortcutConfig {
    pub modifier: String,
    pub key: String,
}

impl Default for ShortcutConfig {
    fn default() -> Self {
        Self {
            modifier: "Alt".to_string(),
            key: "Space".to_string(),
        }
    }
}

/// Information about the active display/compositor backend for global shortcuts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutBackendInfo {
    /// True when running on Linux under a Wayland session (`WAYLAND_DISPLAY` or
    /// `XDG_SESSION_TYPE=wayland`), where X11 `XGrabKey` cannot capture global
    /// hotkeys from native Wayland windows and `asyar-summon` should be bound
    /// in the compositor.
    pub is_wayland: bool,
    /// Detected Wayland compositor family (`"hyprland"`, `"sway"`, `"kde"`,
    /// `"gnome"`, or `"other"`) when `is_wayland` is true, or `None` otherwise.
    pub compositor: Option<String>,
    /// True when an Omarchy environment is detected on Linux (`OMARCHY_PATH` set
    /// or `~/.local/share/omarchy` or `/usr/share/omarchy` exists).
    pub is_omarchy: bool,
    /// True when Omarchy v4+ Lua configuration (`~/.config/hypr/bindings.lua`
    /// or `~/.config/hypr/hyprland.lua`) is present on disk.
    pub omarchy_lua_config: bool,
}

pub(crate) fn detect_shortcut_backend_info_with<F>(
    is_linux: bool,
    get_var: F,
    omarchy_dir_exists: bool,
    omarchy_lua_config_exists: bool,
) -> ShortcutBackendInfo
where
    F: Fn(&str) -> Option<String>,
{
    if !is_linux {
        return ShortcutBackendInfo {
            is_wayland: false,
            compositor: None,
            is_omarchy: false,
            omarchy_lua_config: false,
        };
    }

    let is_wayland = get_var("WAYLAND_DISPLAY").is_some_and(|v| !v.trim().is_empty())
        || get_var("XDG_SESSION_TYPE").is_some_and(|v| v.trim().eq_ignore_ascii_case("wayland"));

    if !is_wayland {
        return ShortcutBackendInfo {
            is_wayland: false,
            compositor: None,
            is_omarchy: false,
            omarchy_lua_config: false,
        };
    }

    let desktop = get_var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .to_ascii_lowercase();
    let session = get_var("DESKTOP_SESSION")
        .unwrap_or_default()
        .to_ascii_lowercase();

    let compositor = if get_var("HYPRLAND_INSTANCE_SIGNATURE").is_some_and(|v| !v.trim().is_empty())
        || desktop.contains("hyprland")
        || session.contains("hyprland")
    {
        Some("hyprland".to_string())
    } else if get_var("SWAYSOCK").is_some_and(|v| !v.trim().is_empty())
        || desktop.contains("sway")
        || session.contains("sway")
    {
        Some("sway".to_string())
    } else if desktop.contains("kde") || desktop.contains("plasma") || session.contains("plasma") {
        Some("kde".to_string())
    } else if desktop.contains("gnome") || session.contains("gnome") {
        Some("gnome".to_string())
    } else {
        Some("other".to_string())
    };

    let is_omarchy =
        get_var("OMARCHY_PATH").is_some_and(|v| !v.trim().is_empty()) || omarchy_dir_exists;
    let omarchy_lua_config = is_omarchy && omarchy_lua_config_exists;

    ShortcutBackendInfo {
        is_wayland: true,
        compositor,
        is_omarchy,
        omarchy_lua_config,
    }
}

/// Returns information about the active display/compositor backend for global shortcuts.
#[tauri::command]
pub fn get_shortcut_backend_info() -> ShortcutBackendInfo {
    let home_dir = std::env::var_os("HOME").map(std::path::PathBuf::from);
    let omarchy_dir_exists = std::path::Path::new("/usr/share/omarchy").exists()
        || home_dir
            .as_ref()
            .is_some_and(|home| home.join(".local/share/omarchy").exists());
    let config_dir = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|v| !v.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| home_dir.map(|home| home.join(".config")));
    let omarchy_lua_config_exists = config_dir.is_some_and(|cfg| {
        cfg.join("hypr/bindings.lua").exists() || cfg.join("hypr/hyprland.lua").exists()
    });
    detect_shortcut_backend_info_with(
        cfg!(target_os = "linux"),
        |key| std::env::var(key).ok(),
        omarchy_dir_exists,
        omarchy_lua_config_exists,
    )
}

/// Replaces the global launcher shortcut with a new modifier+key combination.
#[tauri::command]
pub async fn update_global_shortcut(
    app_handle: AppHandle,
    modifier: String,
    key: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    // Get the global shortcut manager
    let shortcut_manager = app_handle.global_shortcut();

    let new_shortcut_str = canonicalize_shortcut(&combine_modifier_and_key(&modifier, &key))?;
    let new_shortcut = parse_shortcut(&new_shortcut_str)?;

    let mut launcher_shortcut = state.launcher_shortcut.lock().map_err(|_| AppError::Lock)?;

    // Try to unregister whatever the user previously configured, ignoring errors since it might not be registered
    if let Ok(old_shortcut) =
        canonicalize_shortcut(&launcher_shortcut).and_then(|s| parse_shortcut(&s))
    {
        let _ = shortcut_manager.unregister(old_shortcut);
    }

    // Register the new shortcut
    match shortcut_manager.register(new_shortcut) {
        Ok(_) => {
            *launcher_shortcut = new_shortcut_str;
            Ok(())
        }
        Err(e) => Err(AppError::Shortcut(format!(
            "Failed to register shortcut: {}",
            e
        ))),
    }
}

pub(crate) fn parse_shortcut(
    shortcut_str: &str,
) -> Result<tauri_plugin_global_shortcut::Shortcut, AppError> {
    let parts: Vec<&str> = shortcut_str.split('+').collect();
    if parts.is_empty() {
        return Err(AppError::Shortcut("Invalid shortcut string".to_string()));
    }

    let key_str = parts.last().unwrap();
    let code = get_code_from_string(key_str)?;

    let mut modifier = Modifiers::empty();
    for part in parts.iter().take(parts.len() - 1) {
        match *part {
            "Super" => modifier |= Modifiers::SUPER,
            "Shift" => modifier |= Modifiers::SHIFT,
            "Control" => modifier |= Modifiers::CONTROL,
            "Alt" => modifier |= Modifiers::ALT,
            _ => return Err(AppError::Shortcut(format!("Invalid modifier: {}", part))),
        }
    }

    if modifier.is_empty() {
        Ok(tauri_plugin_global_shortcut::Shortcut::new(None, code))
    } else {
        Ok(tauri_plugin_global_shortcut::Shortcut::new(
            Some(modifier),
            code,
        ))
    }
}

/// Registers a global shortcut that activates a specific search result item.
#[tauri::command]
pub fn register_item_shortcut(
    app_handle: AppHandle,
    modifier: String,
    key: String,
    object_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    let shortcut_str = canonicalize_shortcut(&combine_modifier_and_key(&modifier, &key))?;

    // Check conflict with launcher shortcut
    let launcher_shortcut = state.launcher_shortcut.lock().map_err(|_| AppError::Lock)?;
    if *launcher_shortcut == shortcut_str {
        return Err(AppError::Shortcut(
            "Shortcut conflicts with launcher toggle".to_string(),
        ));
    }
    drop(launcher_shortcut);

    let new_shortcut = parse_shortcut(&shortcut_str)?;

    // Insert into state, removing any existing for this shortcut
    let mut user_shortcuts = state.user_shortcuts.lock().map_err(|_| AppError::Lock)?;
    if user_shortcuts.contains_key(&shortcut_str) {
        return Err(AppError::Shortcut(
            "Shortcut already in use by another item".to_string(),
        ));
    }

    let shortcut_manager = app_handle.global_shortcut();
    match shortcut_manager.register(new_shortcut) {
        Ok(_) => {
            user_shortcuts.insert(shortcut_str, object_id);
            Ok(())
        }
        Err(e) => Err(AppError::Shortcut(format!(
            "Failed to register shortcut: {}",
            e
        ))),
    }
}

/// Unregisters a previously registered item shortcut.
#[tauri::command]
pub fn unregister_item_shortcut(
    app_handle: AppHandle,
    modifier: String,
    key: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    let shortcut_str = canonicalize_shortcut(&combine_modifier_and_key(&modifier, &key))?;

    if let Ok(shortcut) = parse_shortcut(&shortcut_str) {
        let shortcut_manager = app_handle.global_shortcut();
        let _ = shortcut_manager.unregister(shortcut);
    }

    let mut user_shortcuts = state.user_shortcuts.lock().map_err(|_| AppError::Lock)?;
    user_shortcuts.remove(&shortcut_str);

    Ok(())
}

/// Temporarily pauses all user-defined item shortcuts (e.g. while recording a new one).
#[tauri::command]
pub fn pause_user_shortcuts(
    app_handle: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    let user_shortcuts = state.user_shortcuts.lock().map_err(|_| AppError::Lock)?;
    let shortcut_manager = app_handle.global_shortcut();
    for shortcut_str in user_shortcuts.keys() {
        if let Ok(shortcut) = parse_shortcut(shortcut_str) {
            // Ignore errors — shortcut may already be unregistered
            let _ = shortcut_manager.unregister(shortcut);
        }
    }
    Ok(())
}

/// Resumes all user-defined item shortcuts after a pause.
#[tauri::command]
pub fn resume_user_shortcuts(
    app_handle: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    let user_shortcuts = state.user_shortcuts.lock().map_err(|_| AppError::Lock)?;
    let shortcut_manager = app_handle.global_shortcut();
    for shortcut_str in user_shortcuts.keys() {
        if let Ok(shortcut) = parse_shortcut(shortcut_str) {
            // Ignore errors — shortcut may already be registered
            let _ = shortcut_manager.register(shortcut);
        }
    }
    Ok(())
}

/// Temporarily pauses ALL shortcuts (launcher + user items) for recording.
#[tauri::command]
pub fn pause_all_shortcuts(
    app_handle: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    let shortcut_manager = app_handle.global_shortcut();

    // Pause launcher shortcut
    let launcher_shortcut = state.launcher_shortcut.lock().map_err(|_| AppError::Lock)?;
    if let Ok(shortcut) = canonicalize_shortcut(&launcher_shortcut).and_then(|s| parse_shortcut(&s))
    {
        let _ = shortcut_manager.unregister(shortcut);
    }
    drop(launcher_shortcut);

    // Pause user item shortcuts
    let user_shortcuts = state.user_shortcuts.lock().map_err(|_| AppError::Lock)?;
    for shortcut_str in user_shortcuts.keys() {
        if let Ok(shortcut) = parse_shortcut(shortcut_str) {
            let _ = shortcut_manager.unregister(shortcut);
        }
    }
    Ok(())
}

/// Resumes ALL shortcuts (launcher + user items) after recording.
#[tauri::command]
pub fn resume_all_shortcuts(
    app_handle: AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    let shortcut_manager = app_handle.global_shortcut();

    // Resume launcher shortcut
    let launcher_shortcut = state.launcher_shortcut.lock().map_err(|_| AppError::Lock)?;
    if let Ok(shortcut) = canonicalize_shortcut(&launcher_shortcut).and_then(|s| parse_shortcut(&s))
    {
        let _ = shortcut_manager.register(shortcut);
    }
    drop(launcher_shortcut);

    // Resume user item shortcuts
    let user_shortcuts = state.user_shortcuts.lock().map_err(|_| AppError::Lock)?;
    for shortcut_str in user_shortcuts.keys() {
        if let Ok(shortcut) = parse_shortcut(shortcut_str) {
            let _ = shortcut_manager.register(shortcut);
        }
    }
    Ok(())
}

/// Helper function to convert string to Code enum
pub(crate) fn get_code_from_string(key: &str) -> Result<Code, AppError> {
    match key {
        "A" => Ok(Code::KeyA),
        "B" => Ok(Code::KeyB),
        "C" => Ok(Code::KeyC),
        "D" => Ok(Code::KeyD),
        "E" => Ok(Code::KeyE),
        "F" => Ok(Code::KeyF),
        "G" => Ok(Code::KeyG),
        "H" => Ok(Code::KeyH),
        "I" => Ok(Code::KeyI),
        "J" => Ok(Code::KeyJ),
        "K" => Ok(Code::KeyK),
        "L" => Ok(Code::KeyL),
        "M" => Ok(Code::KeyM),
        "N" => Ok(Code::KeyN),
        "O" => Ok(Code::KeyO),
        "P" => Ok(Code::KeyP),
        "Q" => Ok(Code::KeyQ),
        "R" => Ok(Code::KeyR),
        "S" => Ok(Code::KeyS),
        "T" => Ok(Code::KeyT),
        "U" => Ok(Code::KeyU),
        "V" => Ok(Code::KeyV),
        "W" => Ok(Code::KeyW),
        "X" => Ok(Code::KeyX),
        "Y" => Ok(Code::KeyY),
        "Z" => Ok(Code::KeyZ),
        "0" => Ok(Code::Digit0),
        "1" => Ok(Code::Digit1),
        "2" => Ok(Code::Digit2),
        "3" => Ok(Code::Digit3),
        "4" => Ok(Code::Digit4),
        "5" => Ok(Code::Digit5),
        "6" => Ok(Code::Digit6),
        "7" => Ok(Code::Digit7),
        "8" => Ok(Code::Digit8),
        "9" => Ok(Code::Digit9),
        "F1" => Ok(Code::F1),
        "F2" => Ok(Code::F2),
        "F3" => Ok(Code::F3),
        "F4" => Ok(Code::F4),
        "F5" => Ok(Code::F5),
        "F6" => Ok(Code::F6),
        "F7" => Ok(Code::F7),
        "F8" => Ok(Code::F8),
        "F9" => Ok(Code::F9),
        "F10" => Ok(Code::F10),
        "F11" => Ok(Code::F11),
        "F12" => Ok(Code::F12),
        "F13" => Ok(Code::F13),
        "F14" => Ok(Code::F14),
        "F15" => Ok(Code::F15),
        "F16" => Ok(Code::F16),
        "F17" => Ok(Code::F17),
        "F18" => Ok(Code::F18),
        "F19" => Ok(Code::F19),
        "F20" => Ok(Code::F20),
        "F21" => Ok(Code::F21),
        "F22" => Ok(Code::F22),
        "F23" => Ok(Code::F23),
        "F24" => Ok(Code::F24),
        "Space" => Ok(Code::Space),
        // Punctuation
        "-" => Ok(Code::Minus),
        "=" => Ok(Code::Equal),
        "[" => Ok(Code::BracketLeft),
        "]" => Ok(Code::BracketRight),
        "\\" => Ok(Code::Backslash),
        ";" => Ok(Code::Semicolon),
        "'" => Ok(Code::Quote),
        "`" => Ok(Code::Backquote),
        "," => Ok(Code::Comma),
        "." => Ok(Code::Period),
        "/" => Ok(Code::Slash),
        // Navigation
        "ArrowUp" => Ok(Code::ArrowUp),
        "ArrowDown" => Ok(Code::ArrowDown),
        "ArrowLeft" => Ok(Code::ArrowLeft),
        "ArrowRight" => Ok(Code::ArrowRight),
        "Home" => Ok(Code::Home),
        "End" => Ok(Code::End),
        "PageUp" => Ok(Code::PageUp),
        "PageDown" => Ok(Code::PageDown),
        "Delete" => Ok(Code::Delete),
        "Insert" => Ok(Code::Insert),
        "Enter" => Ok(Code::Enter),
        "Backspace" => Ok(Code::Backspace),
        _ => Err(AppError::Shortcut(format!("Invalid key: {}", key))),
    }
}

/// Convert a keyboard `Code` to its canonical string representation.
/// Inverse of `get_code_from_string`.
pub(crate) fn code_to_str(code: Code) -> &'static str {
    match code {
        Code::KeyA => "A",
        Code::KeyB => "B",
        Code::KeyC => "C",
        Code::KeyD => "D",
        Code::KeyE => "E",
        Code::KeyF => "F",
        Code::KeyG => "G",
        Code::KeyH => "H",
        Code::KeyI => "I",
        Code::KeyJ => "J",
        Code::KeyK => "K",
        Code::KeyL => "L",
        Code::KeyM => "M",
        Code::KeyN => "N",
        Code::KeyO => "O",
        Code::KeyP => "P",
        Code::KeyQ => "Q",
        Code::KeyR => "R",
        Code::KeyS => "S",
        Code::KeyT => "T",
        Code::KeyU => "U",
        Code::KeyV => "V",
        Code::KeyW => "W",
        Code::KeyX => "X",
        Code::KeyY => "Y",
        Code::KeyZ => "Z",
        Code::Digit0 => "0",
        Code::Digit1 => "1",
        Code::Digit2 => "2",
        Code::Digit3 => "3",
        Code::Digit4 => "4",
        Code::Digit5 => "5",
        Code::Digit6 => "6",
        Code::Digit7 => "7",
        Code::Digit8 => "8",
        Code::Digit9 => "9",
        Code::F1 => "F1",
        Code::F2 => "F2",
        Code::F3 => "F3",
        Code::F4 => "F4",
        Code::F5 => "F5",
        Code::F6 => "F6",
        Code::F7 => "F7",
        Code::F8 => "F8",
        Code::F9 => "F9",
        Code::F10 => "F10",
        Code::F11 => "F11",
        Code::F12 => "F12",
        Code::F13 => "F13",
        Code::F14 => "F14",
        Code::F15 => "F15",
        Code::F16 => "F16",
        Code::F17 => "F17",
        Code::F18 => "F18",
        Code::F19 => "F19",
        Code::F20 => "F20",
        Code::F21 => "F21",
        Code::F22 => "F22",
        Code::F23 => "F23",
        Code::F24 => "F24",
        Code::Space => "Space",
        // Punctuation
        Code::Minus => "-",
        Code::Equal => "=",
        Code::BracketLeft => "[",
        Code::BracketRight => "]",
        Code::Backslash => "\\",
        Code::Semicolon => ";",
        Code::Quote => "'",
        Code::Backquote => "`",
        Code::Comma => ",",
        Code::Period => ".",
        Code::Slash => "/",
        // Navigation
        Code::ArrowUp => "ArrowUp",
        Code::ArrowDown => "ArrowDown",
        Code::ArrowLeft => "ArrowLeft",
        Code::ArrowRight => "ArrowRight",
        Code::Home => "Home",
        Code::End => "End",
        Code::PageUp => "PageUp",
        Code::PageDown => "PageDown",
        Code::Delete => "Delete",
        Code::Insert => "Insert",
        Code::Enter => "Enter",
        Code::Backspace => "Backspace",
        _ => "",
    }
}

/// Handle a global shortcut event. Called from the global shortcut plugin in lib.rs.
/// - If the shortcut matches a user-registered item shortcut, emits `user-shortcut-fired`.
/// - Otherwise, toggles the launcher window visibility.
pub fn handle_shortcut(app: &tauri::AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
    if event.state() != ShortcutState::Pressed {
        return;
    }

    let key_str = code_to_str(shortcut.key);
    if key_str.is_empty() {
        return;
    }

    let state = app.state::<AppState>();

    // Build canonical string: "Modifier+Key" (e.g., "Super+K", "Control+Shift+A")
    // Order must match frontend: Control, Alt, Shift, Super (Apple HIG)
    let mut canonical_parts = Vec::new();
    let mods = shortcut.mods;
    if mods.contains(Modifiers::CONTROL) {
        canonical_parts.push("Control");
    }
    if mods.contains(Modifiers::ALT) {
        canonical_parts.push("Alt");
    }
    if mods.contains(Modifiers::SHIFT) {
        canonical_parts.push("Shift");
    }
    if mods.contains(Modifiers::SUPER) {
        canonical_parts.push("Super");
    }
    canonical_parts.push(key_str);
    let canonical = canonical_parts.join("+");

    // Check user item shortcuts
    if let Ok(user_shortcuts) = state.user_shortcuts.lock() {
        if let Some(object_id) = user_shortcuts.get(&canonical) {
            crate::event_bridge::bridge_emit(app, "user-shortcut-fired", object_id.clone());
            return;
        }
    }

    toggle_launcher(app);
}

/// Toggle launcher visibility. The body of the launcher-summon hotkey, split
/// out so non-hotkey summon paths can reuse it — notably the single-instance
/// callback, which is how a Wayland compositor summons the launcher (the X11
/// key grab behind `tauri-plugin-global-shortcut` cannot see keystrokes there,
/// so the compositor owns the binding and re-execs the binary instead).
pub fn toggle_launcher(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();

    let Some(window) = app.get_webview_window(SPOTLIGHT_LABEL) else {
        log::warn!("[toggle_launcher] no window labelled {SPOTLIGHT_LABEL}");
        return;
    };

    // Launcher-toggle re-shows the parked webview with a native alpha flip.
    // Every hide enters the shared pop-to-root state machine; the follow-up
    // resign-key/blur callback is coalesced there. Native summons evaluate the
    // elapsed deadline before reveal, while item shortcuts use the JS
    // prepare_show/commit_show path and clear the deadline without evaluating.
    #[cfg(target_os = "macos")]
    {
        use tauri_nspanel::ManagerExt;
        let Ok(panel) = app.get_webview_panel(SPOTLIGHT_LABEL) else {
            return;
        };
        // Branch on the logical flag, NOT panel.is_visible(): a parked panel
        // is ordered in (isVisible == true) even though the user perceives it
        // as hidden, so the NSWindow check would make the toggle hide-only.
        if !launcher_visibility_after(
            LauncherAction::Toggle,
            state.asyar_visible.load(Ordering::Relaxed),
        ) {
            state.asyar_visible.store(false, Ordering::Relaxed);
            state.mark_interaction();
            crate::platform::macos::park_launcher_panel(&window, &panel);
            crate::launcher::pop_to_root::on_launcher_hidden(app);
        } else {
            reveal_launcher(app, &state, &window, &panel);
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        let currently_visible = window.is_visible().unwrap_or(false);
        if !launcher_visibility_after(LauncherAction::Toggle, currently_visible) {
            state.asyar_visible.store(false, Ordering::Relaxed);
            state.mark_interaction();
            let _ = window.hide();
            crate::launcher::pop_to_root::on_launcher_hidden(app);
            #[cfg(target_os = "windows")]
            if let Ok(hwnd) = state.previous_hwnd.lock() {
                crate::platform::windows::restore_foreground_window(*hwnd);
            }
        } else {
            #[cfg(target_os = "windows")]
            if should_capture_foreground(LauncherAction::Toggle, currently_visible) {
                if let Ok(mut hwnd) = state.previous_hwnd.lock() {
                    *hwnd = crate::platform::windows::capture_foreground_window();
                }
            }
            reveal_launcher(app, &state, &window);
        }
    }
}

/// Reveals and focuses the launcher without hiding it when it is already visible.
pub(crate) fn show_spotlight_launcher(app: &tauri::AppHandle) {
    let state = app.state::<AppState>();
    let Some(window) = app.get_webview_window(SPOTLIGHT_LABEL) else {
        log::warn!("[show_spotlight_launcher] no window labelled {SPOTLIGHT_LABEL}");
        return;
    };

    #[cfg(target_os = "macos")]
    {
        use tauri_nspanel::ManagerExt;
        let Ok(panel) = app.get_webview_panel(SPOTLIGHT_LABEL) else {
            log::warn!("[show_spotlight_launcher] no panel labelled {SPOTLIGHT_LABEL}");
            return;
        };
        reveal_launcher(app, &state, &window, &panel);
    }

    #[cfg(not(target_os = "macos"))]
    {
        #[cfg(target_os = "windows")]
        if should_capture_foreground(LauncherAction::Show, window.is_visible().unwrap_or(false)) {
            if let Ok(mut hwnd) = state.previous_hwnd.lock() {
                *hwnd = crate::platform::windows::capture_foreground_window();
            }
        }
        reveal_launcher(app, &state, &window);
    }
}

#[cfg(target_os = "macos")]
fn reveal_launcher(
    app: &tauri::AppHandle,
    state: &tauri::State<'_, AppState>,
    window: &tauri::WebviewWindow,
    panel: &tauri_nspanel::Panel,
) {
    crate::launcher::pop_to_root::on_native_summon(app);
    let _ = tauri::Emitter::emit_to(
        app,
        crate::onboarding::window::WINDOW_LABEL,
        "launcher:summoned",
        (),
    );
    state.asyar_visible.store(true, Ordering::Relaxed);
    state.mark_interaction();
    crate::platform::macos::reveal_launcher_panel(window, panel);
    crate::scripts::inline_scheduler::nudge_reveal();
}

#[cfg(not(target_os = "macos"))]
fn reveal_launcher(
    app: &tauri::AppHandle,
    state: &tauri::State<'_, AppState>,
    window: &tauri::WebviewWindow,
) {
    crate::launcher::pop_to_root::on_native_summon(app);
    let _ = tauri::Emitter::emit_to(
        app,
        crate::onboarding::window::WINDOW_LABEL,
        "launcher:summoned",
        (),
    );
    state.asyar_visible.store(true, Ordering::Relaxed);
    state.mark_interaction();
    #[cfg(target_os = "windows")]
    let _ = crate::platform::windows::setup_spotlight_window(window);
    #[cfg(target_os = "linux")]
    let _ = crate::platform::linux::setup_spotlight_window(window);

    let _ = window.show();
    #[cfg(target_os = "linux")]
    let _ = crate::platform::linux::present_and_focus_spotlight_window(window);
    #[cfg(not(target_os = "linux"))]
    let _ = window.set_focus();
    #[cfg(target_os = "linux")]
    crate::mark_launcher_shown(state);
    crate::scripts::inline_scheduler::nudge_reveal();
}

fn launcher_visibility_after(action: LauncherAction, currently_visible: bool) -> bool {
    match action {
        LauncherAction::Show => true,
        LauncherAction::Toggle => !currently_visible,
    }
}

#[cfg(any(target_os = "windows", test))]
fn should_capture_foreground(action: LauncherAction, currently_visible: bool) -> bool {
    matches!(action, LauncherAction::Toggle | LauncherAction::Show) && !currently_visible
}

/// Returns the currently persisted global shortcut configuration from disk.
#[tauri::command]
pub async fn get_persisted_shortcut() -> Result<ShortcutConfig, AppError> {
    // This will be called by the frontend to provide the persisted shortcut
    Ok(ShortcutConfig::default()) // Default for type compatibility
}

/// Returns a list of all valid shortcut keys supported by the launcher.
#[tauri::command]
pub fn get_valid_shortcut_keys() -> Vec<String> {
    vec![
        "A",
        "B",
        "C",
        "D",
        "E",
        "F",
        "G",
        "H",
        "I",
        "J",
        "K",
        "L",
        "M",
        "N",
        "O",
        "P",
        "Q",
        "R",
        "S",
        "T",
        "U",
        "V",
        "W",
        "X",
        "Y",
        "Z",
        "0",
        "1",
        "2",
        "3",
        "4",
        "5",
        "6",
        "7",
        "8",
        "9",
        "F1",
        "F2",
        "F3",
        "F4",
        "F5",
        "F6",
        "F7",
        "F8",
        "F9",
        "F10",
        "F11",
        "F12",
        "F13",
        "F14",
        "F15",
        "F16",
        "F17",
        "F18",
        "F19",
        "F20",
        "F21",
        "F22",
        "F23",
        "F24",
        "Space",
        "-",
        "=",
        "[",
        "]",
        "\\",
        ";",
        "'",
        "`",
        ",",
        ".",
        "/",
        "ArrowUp",
        "ArrowDown",
        "ArrowLeft",
        "ArrowRight",
        "Home",
        "End",
        "PageUp",
        "PageDown",
        "Delete",
        "Insert",
        "Enter",
        "Backspace",
    ]
    .into_iter()
    .map(String::from)
    .collect()
}

/// Registers the global shortcut from saved settings on app startup.
#[tauri::command]
pub async fn initialize_shortcut_from_settings(
    app_handle: AppHandle,
    modifier: String,
    key: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), AppError> {
    info!(
        "Initializing shortcut from settings: {} + {}",
        modifier, key
    );
    // Re-use the existing update function
    update_global_shortcut(app_handle, modifier, key, state).await
}

pub(crate) fn combine_modifier_and_key(modifier: &str, key: &str) -> String {
    let trimmed = modifier.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("none") {
        key.to_string()
    } else {
        format!("{}+{}", trimmed, key)
    }
}

pub(crate) fn canonicalize_shortcut(shortcut_str: &str) -> Result<String, AppError> {
    let parts: Vec<&str> = shortcut_str
        .split('+')
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if parts.is_empty() {
        return Err(AppError::Shortcut(format!(
            "Empty shortcut: {}",
            shortcut_str
        )));
    }
    let key = *parts.last().unwrap();
    let mut has_control = false;
    let mut has_alt = false;
    let mut has_shift = false;
    let mut has_super = false;
    for part in parts.iter().take(parts.len() - 1) {
        match *part {
            "Control" | "Ctrl" => has_control = true,
            "Alt" => has_alt = true,
            "Shift" => has_shift = true,
            "Super" => has_super = true,
            _ => return Err(AppError::Shortcut(format!("Invalid modifier: {}", part))),
        }
    }
    let mut out = Vec::new();
    if has_control {
        out.push("Control");
    }
    if has_alt {
        out.push("Alt");
    }
    if has_shift {
        out.push("Shift");
    }
    if has_super {
        out.push("Super");
    }
    out.push(key);
    Ok(out.join("+"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn show_hidden_becomes_visible() {
        assert!(launcher_visibility_after(LauncherAction::Show, false));
    }

    #[test]
    fn show_visible_remains_visible() {
        assert!(launcher_visibility_after(LauncherAction::Show, true));
    }

    #[test]
    fn toggle_hidden_becomes_visible() {
        assert!(launcher_visibility_after(LauncherAction::Toggle, false));
    }

    #[test]
    fn toggle_visible_becomes_hidden() {
        assert!(!launcher_visibility_after(LauncherAction::Toggle, true));
    }

    #[test]
    fn hidden_show_captures_previous_foreground_window() {
        assert!(should_capture_foreground(LauncherAction::Show, false));
    }

    #[test]
    fn visible_show_does_not_replace_previous_foreground_window() {
        assert!(!should_capture_foreground(LauncherAction::Show, true));
    }
    use tauri_plugin_global_shortcut::Code;

    // --- get_code_from_string ---

    #[test]
    fn test_code_letter_a() {
        assert!(matches!(get_code_from_string("A"), Ok(Code::KeyA)));
    }

    #[test]
    fn test_code_letter_z() {
        assert!(matches!(get_code_from_string("Z"), Ok(Code::KeyZ)));
    }

    #[test]
    fn test_code_digit_0() {
        assert!(matches!(get_code_from_string("0"), Ok(Code::Digit0)));
    }

    #[test]
    fn test_code_digit_9() {
        assert!(matches!(get_code_from_string("9"), Ok(Code::Digit9)));
    }

    #[test]
    fn test_code_space() {
        assert!(matches!(get_code_from_string("Space"), Ok(Code::Space)));
    }

    #[test]
    fn test_code_f1() {
        assert!(matches!(get_code_from_string("F1"), Ok(Code::F1)));
    }

    #[test]
    fn test_code_f12() {
        assert!(matches!(get_code_from_string("F12"), Ok(Code::F12)));
    }

    #[test]
    fn test_code_f23() {
        assert!(matches!(get_code_from_string("F23"), Ok(Code::F23)));
    }

    #[test]
    fn test_code_invalid_key_returns_err() {
        let result = get_code_from_string("InvalidKey");
        assert!(result.is_err());
        assert!(matches!(result.unwrap_err(), AppError::Shortcut(_)));
    }

    #[test]
    fn test_code_empty_string_returns_err() {
        let result = get_code_from_string("");
        assert!(result.is_err());
    }

    // --- parse_shortcut ---

    #[test]
    fn test_parse_alt_space() {
        assert!(parse_shortcut("Alt+Space").is_ok());
    }

    #[test]
    fn test_parse_shift_a() {
        assert!(parse_shortcut("Shift+A").is_ok());
    }

    #[test]
    fn test_parse_copilot_key() {
        // Windows Copilot hardware key emits Win + Shift + F23
        assert!(parse_shortcut("Super+Shift+F23").is_ok());
    }

    #[test]
    fn test_parse_control_space() {
        assert!(parse_shortcut("Control+Space").is_ok());
    }

    #[test]
    fn test_parse_alt_f4() {
        assert!(parse_shortcut("Alt+F4").is_ok());
    }

    #[test]
    fn test_parse_multiple_modifiers() {
        assert!(parse_shortcut("Shift+Control+A").is_ok());
    }

    #[test]
    fn test_parse_invalid_modifier_returns_err() {
        let result = parse_shortcut("Windows+K");
        assert!(result.is_err());
        assert!(matches!(result.unwrap_err(), AppError::Shortcut(_)));
    }

    #[test]
    fn test_parse_invalid_key_returns_err() {
        let result = parse_shortcut("Super+InvalidKey");
        assert!(result.is_err());
    }

    #[test]
    fn test_parse_key_only_no_modifier() {
        // A single key with no modifier — parse_shortcut should still produce a valid Shortcut
        // (modifier = None). It is up to the OS to reject or accept it; parse alone should succeed.
        assert!(parse_shortcut("A").is_ok());
    }

    #[test]
    fn test_code_to_str_letters() {
        assert_eq!(code_to_str(Code::KeyA), "A");
        assert_eq!(code_to_str(Code::KeyZ), "Z");
        assert_eq!(code_to_str(Code::KeyM), "M");
    }

    #[test]
    fn test_code_to_str_digits() {
        assert_eq!(code_to_str(Code::Digit0), "0");
        assert_eq!(code_to_str(Code::Digit9), "9");
    }

    #[test]
    fn test_code_to_str_function_keys() {
        assert_eq!(code_to_str(Code::F1), "F1");
        assert_eq!(code_to_str(Code::F12), "F12");
    }

    #[test]
    fn test_code_to_str_space() {
        assert_eq!(code_to_str(Code::Space), "Space");
    }

    #[test]
    fn test_code_to_str_unknown() {
        assert_eq!(code_to_str(Code::Escape), "");
    }

    #[test]
    fn test_code_roundtrip() {
        // Every string that get_code_from_string accepts should round-trip through code_to_str
        let keys = vec![
            "A",
            "B",
            "C",
            "D",
            "E",
            "F",
            "G",
            "H",
            "I",
            "J",
            "K",
            "L",
            "M",
            "N",
            "O",
            "P",
            "Q",
            "R",
            "S",
            "T",
            "U",
            "V",
            "W",
            "X",
            "Y",
            "Z",
            "0",
            "1",
            "2",
            "3",
            "4",
            "5",
            "6",
            "7",
            "8",
            "9",
            "F1",
            "F2",
            "F3",
            "F4",
            "F5",
            "F6",
            "F7",
            "F8",
            "F9",
            "F10",
            "F11",
            "F12",
            "F13",
            "F14",
            "F15",
            "F16",
            "F17",
            "F18",
            "F19",
            "F20",
            "F21",
            "F22",
            "F23",
            "F24",
            "Space",
            "-",
            "=",
            "[",
            "]",
            "\\",
            ";",
            "'",
            "`",
            ",",
            ".",
            "/",
            "ArrowUp",
            "ArrowDown",
            "ArrowLeft",
            "ArrowRight",
            "Home",
            "End",
            "PageUp",
            "PageDown",
            "Delete",
            "Insert",
            "Enter",
            "Backspace",
        ];
        for key in keys {
            let code = get_code_from_string(key).unwrap();
            assert_eq!(code_to_str(code), key, "Round-trip failed for key: {}", key);
        }
    }

    #[test]
    fn canonicalize_reorders_modifiers_to_hig() {
        assert_eq!(
            canonicalize_shortcut("Super+Shift+K").unwrap(),
            "Shift+Super+K"
        );
        assert_eq!(
            canonicalize_shortcut("Shift+Control+Alt+Super+A").unwrap(),
            "Control+Alt+Shift+Super+A"
        );
    }

    #[test]
    fn canonicalize_rewrites_ctrl_to_control() {
        assert_eq!(canonicalize_shortcut("Ctrl+K").unwrap(), "Control+K");
        assert_eq!(
            canonicalize_shortcut("Ctrl+Shift+A").unwrap(),
            "Control+Shift+A"
        );
    }

    #[test]
    fn canonicalize_preserves_already_canonical() {
        assert_eq!(
            canonicalize_shortcut("Control+Alt+Shift+Super+K").unwrap(),
            "Control+Alt+Shift+Super+K"
        );
        assert_eq!(canonicalize_shortcut("Shift+K").unwrap(), "Shift+K");
    }

    #[test]
    fn canonicalize_rejects_unknown_modifier() {
        assert!(canonicalize_shortcut("Option+K").is_err());
    }

    #[test]
    fn test_combine_modifier_and_key() {
        assert_eq!(combine_modifier_and_key("", "F16"), "F16");
        assert_eq!(combine_modifier_and_key("   ", "F16"), "F16");
        assert_eq!(combine_modifier_and_key("None", "F16"), "F16");
        assert_eq!(combine_modifier_and_key("none", "F16"), "F16");
        assert_eq!(combine_modifier_and_key("Super", "K"), "Super+K");
    }

    #[test]
    fn test_canonicalize_bare_function_key() {
        assert_eq!(canonicalize_shortcut("F16").unwrap(), "F16");
        assert_eq!(canonicalize_shortcut("+F16").unwrap(), "F16");
        assert_eq!(canonicalize_shortcut(" F16 ").unwrap(), "F16");
    }

    #[test]
    fn detect_shortcut_backend_non_linux_ignores_wayland_env() {
        let info = detect_shortcut_backend_info_with(
            false,
            |key| match key {
                "WAYLAND_DISPLAY" => Some("wayland-1".to_string()),
                "HYPRLAND_INSTANCE_SIGNATURE" => Some("abc".to_string()),
                "OMARCHY_PATH" => Some("/home/user/.local/share/omarchy".to_string()),
                _ => None,
            },
            true,
            true,
        );
        assert_eq!(
            info,
            ShortcutBackendInfo {
                is_wayland: false,
                compositor: None,
                is_omarchy: false,
                omarchy_lua_config: false,
            }
        );
    }

    #[test]
    fn detect_shortcut_backend_linux_x11() {
        let info = detect_shortcut_backend_info_with(
            true,
            |key| match key {
                "XDG_SESSION_TYPE" => Some("x11".to_string()),
                _ => None,
            },
            false,
            false,
        );
        assert_eq!(
            info,
            ShortcutBackendInfo {
                is_wayland: false,
                compositor: None,
                is_omarchy: false,
                omarchy_lua_config: false,
            }
        );
    }

    #[test]
    fn detect_shortcut_backend_linux_hyprland_via_signature() {
        let info = detect_shortcut_backend_info_with(
            true,
            |key| match key {
                "WAYLAND_DISPLAY" => Some("wayland-1".to_string()),
                "HYPRLAND_INSTANCE_SIGNATURE" => Some("deadbeef".to_string()),
                _ => None,
            },
            false,
            false,
        );
        assert_eq!(
            info,
            ShortcutBackendInfo {
                is_wayland: true,
                compositor: Some("hyprland".to_string()),
                is_omarchy: false,
                omarchy_lua_config: false,
            }
        );
    }

    #[test]
    fn detect_shortcut_backend_linux_omarchy_via_dir_or_env() {
        let by_dir = detect_shortcut_backend_info_with(
            true,
            |key| match key {
                "WAYLAND_DISPLAY" => Some("wayland-1".to_string()),
                "XDG_CURRENT_DESKTOP" => Some("Hyprland".to_string()),
                _ => None,
            },
            true,
            false,
        );
        assert_eq!(
            by_dir,
            ShortcutBackendInfo {
                is_wayland: true,
                compositor: Some("hyprland".to_string()),
                is_omarchy: true,
                omarchy_lua_config: false,
            }
        );

        let by_env = detect_shortcut_backend_info_with(
            true,
            |key| match key {
                "XDG_SESSION_TYPE" => Some("wayland".to_string()),
                "DESKTOP_SESSION" => Some("hyprland".to_string()),
                "OMARCHY_PATH" => Some("/home/user/.local/share/omarchy".to_string()),
                _ => None,
            },
            false,
            false,
        );
        assert_eq!(
            by_env,
            ShortcutBackendInfo {
                is_wayland: true,
                compositor: Some("hyprland".to_string()),
                is_omarchy: true,
                omarchy_lua_config: false,
            }
        );
    }

    #[test]
    fn detect_shortcut_backend_linux_omarchy_v4_lua_config() {
        let v4_with_dir = detect_shortcut_backend_info_with(
            true,
            |key| match key {
                "WAYLAND_DISPLAY" => Some("wayland-1".to_string()),
                "XDG_CURRENT_DESKTOP" => Some("Hyprland".to_string()),
                _ => None,
            },
            true,
            true,
        );
        assert_eq!(
            v4_with_dir,
            ShortcutBackendInfo {
                is_wayland: true,
                compositor: Some("hyprland".to_string()),
                is_omarchy: true,
                omarchy_lua_config: true,
            }
        );

        let v4_with_env = detect_shortcut_backend_info_with(
            true,
            |key| match key {
                "WAYLAND_DISPLAY" => Some("wayland-1".to_string()),
                "XDG_CURRENT_DESKTOP" => Some("Hyprland".to_string()),
                "OMARCHY_PATH" => Some("/usr/share/omarchy".to_string()),
                _ => None,
            },
            false,
            true,
        );
        assert_eq!(
            v4_with_env,
            ShortcutBackendInfo {
                is_wayland: true,
                compositor: Some("hyprland".to_string()),
                is_omarchy: true,
                omarchy_lua_config: true,
            }
        );

        let vanilla_hyprland_with_lua = detect_shortcut_backend_info_with(
            true,
            |key| match key {
                "WAYLAND_DISPLAY" => Some("wayland-1".to_string()),
                "XDG_CURRENT_DESKTOP" => Some("Hyprland".to_string()),
                _ => None,
            },
            false,
            true,
        );
        assert_eq!(
            vanilla_hyprland_with_lua,
            ShortcutBackendInfo {
                is_wayland: true,
                compositor: Some("hyprland".to_string()),
                is_omarchy: false,
                omarchy_lua_config: false,
            }
        );
    }

    #[test]
    fn detect_shortcut_backend_linux_sway_kde_gnome_and_other() {
        let sway = detect_shortcut_backend_info_with(
            true,
            |key| match key {
                "WAYLAND_DISPLAY" => Some("wayland-1".to_string()),
                "SWAYSOCK" => Some("/run/user/1000/sway-ipc.sock".to_string()),
                _ => None,
            },
            false,
            false,
        );
        assert_eq!(sway.compositor.as_deref(), Some("sway"));

        let kde = detect_shortcut_backend_info_with(
            true,
            |key| match key {
                "WAYLAND_DISPLAY" => Some("wayland-0".to_string()),
                "XDG_CURRENT_DESKTOP" => Some("KDE".to_string()),
                _ => None,
            },
            false,
            false,
        );
        assert_eq!(kde.compositor.as_deref(), Some("kde"));

        let gnome = detect_shortcut_backend_info_with(
            true,
            |key| match key {
                "WAYLAND_DISPLAY" => Some("wayland-0".to_string()),
                "XDG_CURRENT_DESKTOP" => Some("ubuntu:GNOME".to_string()),
                _ => None,
            },
            false,
            false,
        );
        assert_eq!(gnome.compositor.as_deref(), Some("gnome"));

        let other = detect_shortcut_backend_info_with(
            true,
            |key| match key {
                "WAYLAND_DISPLAY" => Some("wayland-0".to_string()),
                "XDG_CURRENT_DESKTOP" => Some("niri".to_string()),
                _ => None,
            },
            false,
            false,
        );
        assert_eq!(other.compositor.as_deref(), Some("other"));
    }
}
