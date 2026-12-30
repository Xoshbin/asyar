//! Onboarding window lifecycle helpers.
//!
//! Creates, shows, and closes the dedicated `onboarding` webview window.
//! `open_if_needed` is called from `setup_app` (Task 7 owns that call site).

use crate::error::AppError;
use tauri::{AppHandle, Manager};

pub const WINDOW_LABEL: &str = "onboarding";
const WINDOW_URL: &str = "/onboarding";
// Roomier than the launcher panel: the guided tour is a two-column stage —
// instruction/setup content on one side, a vibrant tilted feature image on the
// other — so it needs space to breathe.
const WINDOW_WIDTH: f64 = 1000.0;
const WINDOW_HEIGHT: f64 = 740.0;
// Watchdog for the macOS flash-free reveal. Generous compared to the HUD's
// 250ms: this window is created cold (webview process spawn + first commit),
// not merely repainted.
#[cfg(target_os = "macos")]
const REVEAL_FALLBACK_MS: u64 = 400;

/// Open the onboarding window (creates if it doesn't exist; focuses if it does).
pub fn open(app: &AppHandle) -> Result<(), AppError> {
    if let Some(existing) = app.get_webview_window(WINDOW_LABEL) {
        existing
            .show()
            .map_err(|e| AppError::Other(format!("show onboarding: {e}")))?;
        existing
            .set_focus()
            .map_err(|e| AppError::Other(format!("focus onboarding: {e}")))?;
        return Ok(());
    }

    let _window = tauri::WebviewWindowBuilder::new(
        app,
        WINDOW_LABEL,
        tauri::WebviewUrl::App(WINDOW_URL.into()),
    )
    .title(crate::locale::app_native_text(
        app,
        crate::locale::NativeText::OnboardingTitle,
    ))
    .inner_size(WINDOW_WIDTH, WINDOW_HEIGHT)
    .resizable(false)
    .center()
    // Not always-on-top: the tour guides users to the REAL launcher, which must
    // overlay this window when summoned. Onboarding stays a passive guide layer.
    .always_on_top(false)
    .decorations(false)
    // Tauri's `transparent: true` is required so WebView2 composites onto the
    // DWM backdrop (Mica/Acrylic) painted below — otherwise the webview is
    // an opaque rectangle and Acrylic never shows. The CSS layout matches:
    // `.onboarding-frame` is transparent on Windows so the backdrop reads
    // through, while DWM rounds the visible window corners natively.
    .transparent(true)
    // No drop shadow: the transparent window casts a large soft shadow onto
    // whatever sits behind it, which reads as a translucent "footer" band over
    // the content behind the floating window. The rounded card reads as a
    // window without it.
    .shadow(false)
    // macOS: build hidden and reveal on WebKit's first presented frame;
    // showing at build time composites an empty transparent rectangle for
    // the frames before the first WebKit commit (cold-open flash). Focus is
    // granted by the reveal helper instead. Windows/Linux keep the
    // visible-at-build behavior (their flash is masked by the DWM backdrop
    // applied right below).
    .visible(cfg!(not(target_os = "macos")))
    .focused(cfg!(not(target_os = "macos")))
    .build()
    .map_err(|e| AppError::Other(format!("create onboarding: {e}")))?;

    #[cfg(target_os = "macos")]
    {
        crate::platform::macos::track_app_window(&_window);
        crate::platform::macos::reveal_window_after_first_paint(&_window, REVEAL_FALLBACK_MS);
    }

    #[cfg(target_os = "windows")]
    {
        // Native Windows polish: strip WS_EX_LAYERED so DWM owns the backdrop,
        // round the corners, then paint Acrylic (Win10 + Win11) with a Mica
        // fallback (Win11 only, in case Acrylic is disabled by the user).
        if let Ok(hwnd) = _window.hwnd() {
            crate::platform::windows::apply_dwm_polish(hwnd);
        }
        use window_vibrancy::{apply_acrylic, apply_mica};
        if apply_acrylic(&_window, Some((0, 0, 0, 0))).is_err() {
            let _ = apply_mica(&_window, None);
        }
    }

    Ok(())
}

/// Open the onboarding window only if `settings.onboarding.completed != true`.
/// Called from `setup_app` (Task 7 owns the call site).
pub fn open_if_needed(app: &AppHandle) -> Result<(), AppError> {
    if crate::onboarding::persistence::read_onboarding_completed(app) {
        return Ok(());
    }
    open(app)
}

/// Close the onboarding window if open. No-op if not.
pub fn close(app: &AppHandle) -> Result<(), AppError> {
    if let Some(w) = app.get_webview_window(WINDOW_LABEL) {
        w.close()
            .map_err(|e| AppError::Other(format!("close onboarding: {e}")))?;
    }
    Ok(())
}

/// Close the onboarding window, then summon the launcher once it is gone.
pub fn close_then_show_launcher(app: &AppHandle) -> Result<(), AppError> {
    let handle = app.clone();
    let summon = move || {
        let coordinator = handle.state::<std::sync::Arc<crate::launcher::LauncherCoordinator>>();
        match coordinator.request(crate::launcher::LauncherAction::Show) {
            Ok(()) => log::info!("[onboarding] finished; launcher summon requested"),
            Err(e) => log::warn!("[onboarding] launcher summon failed: {e}"),
        }
    };
    let handle_for_confetti = app.clone();
    let Some(w) = app.get_webview_window(WINDOW_LABEL) else {
        summon();
        return Ok(());
    };
    w.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            // shortcut: fixed settle delay; AppKit deactivates the app asynchronously
            // after the policy flip and that resigns a panel shown too early. Upgrade
            // to an NSApplicationDidResignActive observer if 250ms proves flaky.
            let summon = summon.clone();
            let handle_for_confetti = handle_for_confetti.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(250));
                // First time the launcher opens: celebrate. Confetti goes up first so the
                // launcher, summoned after it, ends up key instead of resigning to it.
                #[cfg(target_os = "macos")]
                {
                    let inner = handle_for_confetti.clone();
                    let _ = handle_for_confetti.run_on_main_thread(move || {
                        if let Err(e) = crate::confetti::show(&inner) {
                            log::warn!("[onboarding] confetti failed: {e}");
                        }
                    });
                }
                #[cfg(not(target_os = "macos"))]
                if let Err(e) = crate::confetti::show(&handle_for_confetti) {
                    log::warn!("[onboarding] confetti failed: {e}");
                }
                summon();
            });
        }
    });
    w.close()
        .map_err(|e| AppError::Other(format!("close onboarding: {e}")))
}
