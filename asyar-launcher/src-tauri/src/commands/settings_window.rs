use tauri::AppHandle;

use crate::error::AppError;

/// Opens (or creates lazily) the Settings window, optionally deep-linking to a tab/extension.
///
/// Must be `async` so Tauri runs it off the main UI thread: on Windows, calling
/// `WebviewWindowBuilder::build()` synchronously on the main thread deadlocks WebView2.
#[tauri::command]
pub async fn open_settings_window(
    app_handle: AppHandle,
    tab: Option<String>,
    extension_id: Option<String>,
) -> Result<(), AppError> {
    crate::tray::open_settings_window(&app_handle, tab.as_deref(), extension_id.as_deref(), false)
}
