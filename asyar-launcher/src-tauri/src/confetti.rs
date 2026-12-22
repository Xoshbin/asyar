//! Full-screen confetti: a lazily created transparent, click-through,
//! always-on-top window (label `"confetti"`) stretched over the monitor under
//! the cursor for one burst, then destroyed so it doesn't hold a WebKit
//! process while idle.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::error::AppError;

pub const CONFETTI_WINDOW_LABEL: &str = "confetti";

/// How long the window stays up; the route's animation fits inside it.
const BURST_DURATION: Duration = Duration::from_millis(4500);

/// Incremented by each burst. A timer destroys the window only while its burst is current.
static BURST_GENERATION: AtomicU64 = AtomicU64::new(0);

fn get_or_create_window(app: &AppHandle) -> Result<(WebviewWindow, bool), AppError> {
    if let Some(window) = app.get_webview_window(CONFETTI_WINDOW_LABEL) {
        return Ok((window, false));
    }

    let window = WebviewWindowBuilder::new(
        app,
        CONFETTI_WINDOW_LABEL,
        WebviewUrl::App("/confetti".into()),
    )
    .title("Asyar Confetti")
    .inner_size(1.0, 1.0)
    .decorations(false)
    .always_on_top(true)
    .transparent(true)
    .shadow(false)
    .skip_taskbar(true)
    .resizable(false)
    .visible(false)
    .focused(false)
    .focusable(false)
    .accept_first_mouse(false)
    .build()
    .map_err(|e| AppError::Platform(format!("create confetti window: {e}")))?;

    #[cfg(target_os = "macos")]
    if let Err(e) = crate::platform::macos::setup_hud_window(&window) {
        log::warn!("[confetti] panel setup failed: {e}");
    }

    Ok((window, true))
}

pub fn show(app: &AppHandle) -> Result<(), AppError> {
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
        .ok_or_else(|| AppError::NotFound("monitor for confetti".to_string()))?;

    let (window, created) = get_or_create_window(app)?;

    window
        .set_size(*monitor.size())
        .map_err(|e| AppError::Platform(format!("confetti set_size: {e}")))?;
    window
        .set_position(*monitor.position())
        .map_err(|e| AppError::Platform(format!("confetti set_position: {e}")))?;
    let generation = BURST_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let _ = window.show();
    // Must follow show(): ignoring cursor events on an unrealized window aborts on Linux/Windows.
    let _ = window.set_ignore_cursor_events(true);

    // Newly created windows burst immediately inside `onMount` to avoid racing
    // the event listener registration.
    if !created {
        app.emit_to(CONFETTI_WINDOW_LABEL, "confetti:burst", ())
            .map_err(|e| AppError::Platform(format!("emit confetti:burst failed: {e}")))?;
    }

    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(BURST_DURATION);
        let inner = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            if BURST_GENERATION.load(Ordering::SeqCst) != generation {
                return;
            }
            if let Some(w) = inner.get_webview_window(CONFETTI_WINDOW_LABEL) {
                let _ = w.destroy();
            }
        });
    });
    Ok(())
}
