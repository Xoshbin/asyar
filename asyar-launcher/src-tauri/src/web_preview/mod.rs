//! Host-managed web preview store and HTML preparation for `asyar-preview://`.

pub mod commands;
pub mod html;
pub mod service;
pub mod store;

use std::time::Duration;

/// Maximum HTML payload accepted per preview entry (2 MiB).
pub const MAX_PREVIEW_BYTES: usize = 2 * 1024 * 1024;

/// Maximum lifetime of an in-memory preview entry before it expires.
pub const PREVIEW_TTL: Duration = Duration::from_secs(600);

/// Maximum number of concurrent preview entries retained in memory (LRU evicted).
pub const MAX_PREVIEW_ENTRIES: usize = 32;

/// Shared Tauri-managed state for `asyar-preview://` responses.
pub type WebPreviewState = store::WebPreviewStore;

/// Builds the platform-appropriate `asyar-preview://` URL for `token`.
pub fn preview_url_for_token(token: &str, is_windows: bool) -> String {
    if is_windows {
        format!("http://asyar-preview.localhost/{token}")
    } else {
        format!("asyar-preview://localhost/{token}")
    }
}
