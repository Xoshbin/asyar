use tauri::AppHandle;

use crate::error::AppError;

/// Fires a full-screen confetti burst on the monitor under the cursor.
///
/// Must be `async` so Tauri runs it off the main UI thread: on Windows, calling
/// `WebviewWindowBuilder::build()` synchronously on the main thread deadlocks WebView2.
#[tauri::command]
pub async fn show_confetti(app_handle: AppHandle) -> Result<(), AppError> {
    crate::confetti::show(&app_handle)
}
