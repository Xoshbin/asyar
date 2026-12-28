//! Tauri command wrappers for the window management feature.
//!
//! Each command requires the `window:manage` permission and dispatches to the
//! appropriate platform implementation.

use crate::error::AppError;
use crate::permissions::ExtensionPermissionRegistry;
use crate::window_management::types::{
    validate_bounds_update, AppWindowInfo, WindowBounds, WindowBoundsUpdate,
};
use crate::AppState;

/// Returns the bounds of the frontmost (or specified) OS application window.
/// Requires 'window:manage' permission.
#[tauri::command]
#[allow(unused_variables)]
pub async fn window_management_get_bounds(
    state: tauri::State<'_, AppState>,
    permissions: tauri::State<'_, ExtensionPermissionRegistry>,
    extension_id: Option<String>,
    window_id: Option<String>,
) -> Result<WindowBounds, AppError> {
    permissions.check(&extension_id, "window:manage")?;
    let target_id = window_id.filter(|s| !s.is_empty());

    #[cfg(target_os = "macos")]
    return match target_id {
        Some(id) => crate::window_management::macos::get_window_bounds_by_id(&id),
        None => crate::window_management::macos::get_window_bounds(),
    };

    #[cfg(target_os = "windows")]
    {
        if let Some(id) = target_id {
            return crate::window_management::windows::get_window_bounds_by_id(&id);
        }
        let hwnd = *state.previous_hwnd.lock().map_err(|_| AppError::Lock)?;
        return crate::window_management::windows::get_window_bounds(hwnd);
    }

    #[cfg(target_os = "linux")]
    {
        if let Some(id) = target_id {
            return crate::window_management::linux::get_window_bounds_by_id(&id);
        }
        let wid = *state
            .linux_prev_window_id
            .lock()
            .map_err(|_| AppError::Lock)?;
        return crate::window_management::linux::get_window_bounds(wid);
    }

    #[allow(unreachable_code)]
    Err(AppError::Platform(
        "Window management is not supported on this platform.".to_string(),
    ))
}

/// Updates the bounds of the frontmost (or specified) OS application window.
/// Requires 'window:manage' permission.
#[tauri::command]
#[allow(unused_variables, clippy::too_many_arguments)]
pub async fn window_management_set_bounds(
    state: tauri::State<'_, AppState>,
    permissions: tauri::State<'_, ExtensionPermissionRegistry>,
    extension_id: Option<String>,
    x: Option<f64>,
    y: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
    window_id: Option<String>,
) -> Result<(), AppError> {
    permissions.check(&extension_id, "window:manage")?;
    let update = WindowBoundsUpdate {
        x,
        y,
        width,
        height,
    };
    validate_bounds_update(&update)?;
    let target_id = window_id.filter(|s| !s.is_empty());

    #[cfg(target_os = "macos")]
    return match target_id {
        Some(id) => crate::window_management::macos::set_window_bounds_by_id(&id, &update),
        None => crate::window_management::macos::set_window_bounds(&update),
    };

    #[cfg(target_os = "windows")]
    {
        if let Some(id) = target_id {
            return crate::window_management::windows::set_window_bounds_by_id(&id, &update);
        }
        let hwnd = *state.previous_hwnd.lock().map_err(|_| AppError::Lock)?;
        return crate::window_management::windows::set_window_bounds(hwnd, &update);
    }

    #[cfg(target_os = "linux")]
    {
        if let Some(id) = target_id {
            return crate::window_management::linux::set_window_bounds_by_id(&id, &update);
        }
        let wid = *state
            .linux_prev_window_id
            .lock()
            .map_err(|_| AppError::Lock)?;
        return crate::window_management::linux::set_window_bounds(wid, &update);
    }

    #[allow(unreachable_code)]
    Err(AppError::Platform(
        "Window management is not supported on this platform.".to_string(),
    ))
}

/// Toggles the fullscreen state of the frontmost OS application window.
/// Requires 'window:manage' permission.
#[tauri::command]
#[allow(unused_variables)]
pub async fn window_management_set_fullscreen(
    state: tauri::State<'_, AppState>,
    permissions: tauri::State<'_, ExtensionPermissionRegistry>,
    extension_id: Option<String>,
    enable: bool,
) -> Result<(), AppError> {
    permissions.check(&extension_id, "window:manage")?;

    #[cfg(target_os = "macos")]
    return crate::window_management::macos::set_window_fullscreen(enable);

    #[cfg(target_os = "windows")]
    {
        let hwnd = *state.previous_hwnd.lock().map_err(|_| AppError::Lock)?;
        return crate::window_management::windows::set_window_fullscreen(hwnd, enable);
    }

    #[cfg(target_os = "linux")]
    {
        let wid = *state
            .linux_prev_window_id
            .lock()
            .map_err(|_| AppError::Lock)?;
        return crate::window_management::linux::set_window_fullscreen(wid, enable);
    }

    #[allow(unreachable_code)]
    Err(AppError::Platform(
        "Window management is not supported on this platform.".to_string(),
    ))
}

/// Returns all available monitors with their logical bounds.
/// Requires 'window:manage' permission.
#[tauri::command]
#[allow(unused_variables)]
pub fn window_management_get_monitors(
    app: tauri::AppHandle,
    permissions: tauri::State<'_, ExtensionPermissionRegistry>,
    extension_id: Option<String>,
) -> Result<Vec<WindowBounds>, AppError> {
    permissions.check(&extension_id, "window:manage")?;

    let monitors = app
        .available_monitors()
        .map_err(|e| AppError::Platform(format!("available_monitors: {e}")))?;

    let mut result = Vec::new();
    for m in monitors {
        let scale = m.scale_factor();
        let size = m.size().to_logical::<f64>(scale);
        let pos = m.position().to_logical::<f64>(scale);
        result.push(WindowBounds {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
        });
    }

    Ok(result)
}

/// Converts a Tauri monitor or work-area rectangle into the coordinate space
/// expected by the platform window-management backend: logical points on macOS
/// (Accessibility API) and physical pixels on Windows (`GetWindowRect` /
/// `MoveWindow`) and Linux X11 (`xdotool`).
fn rect_to_window_bounds(
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    scale: f64,
    use_logical: bool,
) -> WindowBounds {
    if use_logical {
        let factor = if scale.is_finite() && scale > 0.0 {
            scale
        } else {
            1.0
        };
        WindowBounds {
            x: f64::from(x) / factor,
            y: f64::from(y) / factor,
            width: f64::from(width) / factor,
            height: f64::from(height) / factor,
        }
    } else {
        WindowBounds {
            x: f64::from(x),
            y: f64::from(y),
            width: f64::from(width),
            height: f64::from(height),
        }
    }
}

/// Applies a preset layout to the frontmost OS application window relative to the monitor it is on.
/// Requires 'window:manage' permission.
#[tauri::command]
#[allow(unused_variables)]
pub fn window_management_apply_preset(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    permissions: tauri::State<'_, ExtensionPermissionRegistry>,
    extension_id: Option<String>,
    preset_id: String,
) -> Result<(), AppError> {
    permissions.check(&extension_id, "window:manage")?;

    let current_bounds = {
        #[cfg(target_os = "macos")]
        {
            crate::window_management::macos::get_window_bounds()?
        }
        #[cfg(target_os = "windows")]
        {
            let hwnd = *state.previous_hwnd.lock().map_err(|_| AppError::Lock)?;
            crate::window_management::windows::get_window_bounds(hwnd)?
        }
        #[cfg(target_os = "linux")]
        {
            let wid = *state
                .linux_prev_window_id
                .lock()
                .map_err(|_| AppError::Lock)?;
            crate::window_management::linux::get_window_bounds(wid)?
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
        {
            return Err(AppError::Platform(
                "Window management is not supported on this platform.".to_string(),
            ));
        }
    };

    let monitors = app
        .available_monitors()
        .map_err(|e| AppError::Platform(format!("available_monitors: {e}")))?;

    let use_logical = cfg!(target_os = "macos");

    let monitor_bounds: Vec<WindowBounds> = monitors
        .iter()
        .map(|m| {
            let pos = m.position();
            let size = m.size();
            rect_to_window_bounds(
                pos.x,
                pos.y,
                size.width,
                size.height,
                m.scale_factor(),
                use_logical,
            )
        })
        .collect();

    let work_area_bounds: Vec<WindowBounds> = monitors
        .iter()
        .map(|m| {
            let work = m.work_area();
            rect_to_window_bounds(
                work.position.x,
                work.position.y,
                work.size.width,
                work.size.height,
                m.scale_factor(),
                use_logical,
            )
        })
        .collect();

    let action = crate::window_management::layout::calculate_preset_action_with_work_areas(
        &preset_id,
        &current_bounds,
        &monitor_bounds,
        &work_area_bounds,
    )?;

    match action {
        crate::window_management::layout::PresetAction::Fullscreen(enable) => {
            #[cfg(target_os = "macos")]
            {
                crate::window_management::macos::set_window_fullscreen(enable)?;
            }
            #[cfg(target_os = "windows")]
            {
                let hwnd = *state.previous_hwnd.lock().map_err(|_| AppError::Lock)?;
                crate::window_management::windows::set_window_fullscreen(hwnd, enable)?;
            }
            #[cfg(target_os = "linux")]
            {
                let wid = *state
                    .linux_prev_window_id
                    .lock()
                    .map_err(|_| AppError::Lock)?;
                crate::window_management::linux::set_window_fullscreen(wid, enable)?;
            }
            #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
            {
                return Err(AppError::Platform(
                    "Window management is not supported on this platform.".to_string(),
                ));
            }
        }
        crate::window_management::layout::PresetAction::Bounds(update) => {
            #[cfg(target_os = "macos")]
            {
                crate::window_management::macos::set_window_bounds(&update)?;
            }
            #[cfg(target_os = "windows")]
            {
                let hwnd = *state.previous_hwnd.lock().map_err(|_| AppError::Lock)?;
                crate::window_management::windows::set_window_bounds(hwnd, &update)?;
            }
            #[cfg(target_os = "linux")]
            {
                let wid = *state
                    .linux_prev_window_id
                    .lock()
                    .map_err(|_| AppError::Lock)?;
                crate::window_management::linux::set_window_bounds(wid, &update)?;
            }
            #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
            {
                return Err(AppError::Platform(
                    "Window management is not supported on this platform.".to_string(),
                ));
            }
        }
        crate::window_management::layout::PresetAction::Noop => {}
    }

    Ok(())
}

/// Returns all open OS application windows across displays.
/// Requires 'window:manage' permission.
#[tauri::command]
#[allow(unused_variables)]
pub async fn window_management_list_windows(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    permissions: tauri::State<'_, ExtensionPermissionRegistry>,
    extension_id: Option<String>,
) -> Result<Vec<AppWindowInfo>, AppError> {
    permissions.check(&extension_id, "window:manage")?;

    #[cfg(target_os = "macos")]
    return crate::window_management::macos::list_windows(&app);

    #[cfg(target_os = "windows")]
    return crate::window_management::windows::list_windows(&app);

    #[cfg(target_os = "linux")]
    return crate::window_management::linux::list_windows(&app);

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    Ok(vec![])
}

/// Brings the target application window to the foreground and hides the launcher.
/// Requires 'window:manage' permission.
#[tauri::command]
#[allow(unused_variables)]
pub async fn window_management_focus_window(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    permissions: tauri::State<'_, ExtensionPermissionRegistry>,
    extension_id: Option<String>,
    id: String,
) -> Result<(), AppError> {
    permissions.check(&extension_id, "window:manage")?;

    #[cfg(target_os = "macos")]
    {
        crate::window_management::macos::focus_window(&id)?;
        let _ = crate::commands::app::hide(app, state);
        Ok(())
    }

    #[cfg(target_os = "windows")]
    {
        crate::window_management::windows::focus_window(&id)?;
        let _ = crate::commands::app::hide(app, state);
        Ok(())
    }

    #[cfg(target_os = "linux")]
    {
        crate::window_management::linux::focus_window(&id)?;
        let _ = crate::commands::app::hide(app, state);
        Ok(())
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    Err(AppError::Platform(
        "Window management is not supported on this platform.".to_string(),
    ))
}

/// Closes the target application window.
/// Requires 'window:manage' permission.
#[tauri::command]
#[allow(unused_variables)]
pub async fn window_management_close_window(
    permissions: tauri::State<'_, ExtensionPermissionRegistry>,
    extension_id: Option<String>,
    id: String,
) -> Result<(), AppError> {
    permissions.check(&extension_id, "window:manage")?;

    #[cfg(target_os = "macos")]
    {
        crate::window_management::macos::close_window(&id)
    }

    #[cfg(target_os = "windows")]
    {
        crate::window_management::windows::close_window(&id)
    }

    #[cfg(target_os = "linux")]
    {
        crate::window_management::linux::close_window(&id)
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    Err(AppError::Platform(
        "Window management is not supported on this platform.".to_string(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::permissions::ExtensionPermissionRegistry;

    fn make_registry_with(id: &str, perms: &[&str]) -> ExtensionPermissionRegistry {
        let reg = ExtensionPermissionRegistry::new();
        let mut inner = reg.inner.lock().unwrap();
        inner.insert(
            id.to_string(),
            perms.iter().map(|s| s.to_string()).collect(),
        );
        drop(inner);
        reg
    }

    #[test]
    fn permission_check_blocks_missing_permission() {
        let reg = make_registry_with("ext-1", &["clipboard:read"]);
        let result = reg.check(&Some("ext-1".to_string()), "window:manage");
        assert!(result.is_err());
        assert!(matches!(result.unwrap_err(), AppError::Permission(_)));
    }

    #[test]
    fn permission_check_allows_with_correct_permission() {
        let reg = make_registry_with("ext-1", &["window:manage"]);
        assert!(reg
            .check(&Some("ext-1".to_string()), "window:manage")
            .is_ok());
    }

    #[test]
    fn validate_bounds_update_rejects_all_none_in_command() {
        let update = WindowBoundsUpdate {
            x: None,
            y: None,
            width: None,
            height: None,
        };
        assert!(validate_bounds_update(&update).is_err());
    }

    #[test]
    fn rect_to_window_bounds_preserves_physical_pixels_when_not_logical() {
        let b = rect_to_window_bounds(1920, 40, 3840, 2080, 2.0, false);
        assert_eq!(
            b,
            WindowBounds {
                x: 1920.0,
                y: 40.0,
                width: 3840.0,
                height: 2080.0,
            }
        );
    }

    #[test]
    fn rect_to_window_bounds_scales_to_logical_points_on_macos() {
        let b = rect_to_window_bounds(0, 50, 3024, 1890, 2.0, true);
        assert_eq!(
            b,
            WindowBounds {
                x: 0.0,
                y: 25.0,
                width: 1512.0,
                height: 945.0,
            }
        );
    }
}
