//! Thin Tauri command wrappers for `web_preview::service`.

use super::service::{self, WebPreviewResult};
use super::WebPreviewState;
use crate::commands::system::build_lan_policy;
use crate::error::AppError;
use crate::network::client_pool::ScopedHttpClientPool;
use crate::permissions::ExtensionPermissionRegistry;
use crate::storage::DataStore;
use std::sync::Arc;
use tauri::State;

#[tauri::command]
pub async fn web_preview_create_from_url(
    caller_extension_id: Option<String>,
    url: String,
    timeout_ms: Option<u64>,
    state: State<'_, Arc<WebPreviewState>>,
    registry: State<'_, ExtensionPermissionRegistry>,
    store: State<'_, DataStore>,
    client_pool: State<'_, ScopedHttpClientPool>,
) -> Result<WebPreviewResult, AppError> {
    registry.check(&caller_extension_id, "network")?;
    let lan_policy = build_lan_policy(&registry, &store, caller_extension_id.as_deref())?;
    Ok(service::create_from_url(
        &state,
        caller_extension_id,
        &url,
        timeout_ms,
        lan_policy.as_ref(),
        &client_pool,
    )
    .await)
}

#[tauri::command]
pub fn web_preview_create_from_html(
    caller_extension_id: Option<String>,
    html: String,
    base_url: Option<String>,
    allow_remote_resources: Option<bool>,
    state: State<'_, Arc<WebPreviewState>>,
    registry: State<'_, ExtensionPermissionRegistry>,
) -> Result<WebPreviewResult, AppError> {
    let allow_remote = allow_remote_resources.unwrap_or(false);
    if allow_remote {
        registry.check(&caller_extension_id, "network")?;
    }
    service::create_from_html(
        &state,
        caller_extension_id,
        &html,
        base_url.as_deref(),
        allow_remote,
    )
}

#[tauri::command]
pub fn web_preview_revoke(
    caller_extension_id: Option<String>,
    token: String,
    state: State<'_, Arc<WebPreviewState>>,
) -> Result<(), AppError> {
    service::revoke(&state, caller_extension_id.as_deref(), &token);
    Ok(())
}
