//! Service orchestration for creating and revoking `asyar-preview://` previews.

use super::html::prepare_html;
use super::{preview_url_for_token, WebPreviewState, MAX_PREVIEW_BYTES};
use crate::error::AppError;
use crate::network::service::fetch_html_document;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct WebPreviewResult {
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub final_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_likely_spa: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl WebPreviewResult {
    fn error(message: impl Into<String>) -> Self {
        Self {
            status: "error".into(),
            preview_url: None,
            token: None,
            final_url: None,
            content_type: None,
            title: None,
            description: None,
            is_likely_spa: None,
            error: Some(message.into()),
        }
    }

    fn unsupported(final_url: Option<String>, content_type: Option<String>) -> Self {
        Self {
            status: "unsupported".into(),
            preview_url: None,
            token: None,
            final_url,
            content_type,
            title: None,
            description: None,
            is_likely_spa: None,
            error: None,
        }
    }
}

fn is_html_content_type(content_type: Option<&str>) -> bool {
    let Some(ct) = content_type else {
        return true;
    };
    let mime = ct.split(';').next().unwrap_or("").trim();
    mime.is_empty()
        || mime.eq_ignore_ascii_case("text/html")
        || mime.eq_ignore_ascii_case("application/xhtml+xml")
}

pub async fn create_from_url(
    state: &WebPreviewState,
    caller_extension_id: Option<String>,
    url: &str,
    timeout_ms: Option<u64>,
) -> WebPreviewResult {
    let fetched =
        match fetch_html_document(url, timeout_ms.unwrap_or(15_000), MAX_PREVIEW_BYTES).await {
            Ok(res) => res,
            Err(err) => return WebPreviewResult::error(err.to_string()),
        };

    if !(200..300).contains(&fetched.status) {
        return WebPreviewResult::error(format!("HTTP {}", fetched.status));
    }

    if !is_html_content_type(fetched.content_type.as_deref()) {
        return WebPreviewResult::unsupported(Some(fetched.final_url), fetched.content_type);
    }

    let raw_html = String::from_utf8_lossy(&fetched.body);
    let prepared = prepare_html(&raw_html, Some(&fetched.final_url));
    let html_bytes = prepared.html.into_bytes();

    let token = match state.insert(html_bytes, true, caller_extension_id) {
        Ok(t) => t,
        Err(err) => return WebPreviewResult::error(err.to_string()),
    };

    let preview_url = preview_url_for_token(&token, cfg!(target_os = "windows"));
    WebPreviewResult {
        status: "ok".into(),
        preview_url: Some(preview_url),
        token: Some(token),
        final_url: Some(fetched.final_url),
        content_type: fetched.content_type,
        title: prepared.title,
        description: prepared.description,
        is_likely_spa: Some(prepared.is_likely_spa),
        error: None,
    }
}

pub fn create_from_html(
    state: &WebPreviewState,
    caller_extension_id: Option<String>,
    html: &str,
    base_url: Option<&str>,
    allow_remote_resources: bool,
) -> Result<WebPreviewResult, AppError> {
    if html.len() > MAX_PREVIEW_BYTES {
        return Err(AppError::Validation(format!(
            "Preview HTML exceeds maximum size of {} bytes",
            MAX_PREVIEW_BYTES
        )));
    }

    if let Some(base) = base_url.filter(|b| !b.is_empty()) {
        let parsed = url::Url::parse(base)
            .map_err(|_| AppError::Validation(format!("Invalid baseUrl: {base}")))?;
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err(AppError::Validation(
                "baseUrl must use http or https".into(),
            ));
        }
    }

    let prepared = prepare_html(html, base_url);
    let token = state.insert(
        prepared.html.into_bytes(),
        allow_remote_resources,
        caller_extension_id,
    )?;

    let preview_url = preview_url_for_token(&token, cfg!(target_os = "windows"));
    Ok(WebPreviewResult {
        status: "ok".into(),
        preview_url: Some(preview_url),
        token: Some(token),
        final_url: base_url.map(str::to_string),
        content_type: Some("text/html".into()),
        title: prepared.title,
        description: prepared.description,
        is_likely_spa: Some(prepared.is_likely_spa),
        error: None,
    })
}

pub fn revoke(state: &WebPreviewState, caller_extension_id: Option<&str>, token: &str) {
    state.revoke(caller_extension_id, token);
}
