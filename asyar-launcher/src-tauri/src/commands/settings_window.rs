use tauri::AppHandle;

use crate::error::AppError;

/// Opens (or creates lazily) the Settings window, optionally deep-linking to a tab/extension.
#[tauri::command]
pub fn open_settings_window(
    app_handle: AppHandle,
    tab: Option<String>,
    extension_id: Option<String>,
) -> Result<(), AppError> {
    crate::tray::open_settings_window(&app_handle, tab.as_deref(), extension_id.as_deref(), false)
}
