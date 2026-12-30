//! Scoped Server-Sent Events (SSE) / streaming HTTP transport for extensions.
//!
//! Reuses [`crate::network::service::send_scoped`] so every stream inherits
//! DNS pinning, redirect re-authorization, SSRF blocking, `network:lan`, and
//! `network:loopback` enforcement automatically.

use crate::error::AppError;
use crate::network::client_pool::ScopedHttpClientPool;
use crate::network::lan_policy::LanPolicy;
use crate::network::loopback_policy::LoopbackPolicy;
use crate::network::service::{send_scoped, FetchRequest};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Runtime};
use tokio::task::JoinHandle;

/// Maximum concurrent SSE streams allowed per extension.
const MAX_STREAMS_PER_EXTENSION: usize = 16;

/// Event name emitted to the frontend push bridge (`networkSsePushBridge.svelte.ts`).
pub const SSE_EVENT_NAME: &str = "asyar:event:network:sse";

#[derive(Debug, Clone, Serialize)]
pub struct SseEventPayload {
    pub stream_id: String,
    pub extension_id: String,
    pub origin_role: String,
    pub event_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
}

struct ActiveStream {
    extension_id: String,
    task: JoinHandle<()>,
}

#[derive(Default)]
pub struct SseStreamRegistry {
    streams: Arc<Mutex<HashMap<String, ActiveStream>>>,
}

impl SseStreamRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn close(&self, stream_id: &str, caller_extension_id: &str) -> Result<bool, AppError> {
        let mut map = self.streams.lock().map_err(|_| AppError::Lock)?;
        match map.get(stream_id) {
            Some(entry) if entry.extension_id == caller_extension_id => {
                if let Some(removed) = map.remove(stream_id) {
                    removed.task.abort();
                }
                Ok(true)
            }
            Some(_) => Err(AppError::Permission(
                "Cannot close another extension's stream".into(),
            )),
            None => Ok(false),
        }
    }

    pub fn close_for_extension(&self, extension_id: &str) {
        if let Ok(mut map) = self.streams.lock() {
            let ids: Vec<String> = map
                .iter()
                .filter(|(_, entry)| entry.extension_id == extension_id)
                .map(|(id, _)| id.clone())
                .collect();
            for id in ids {
                if let Some(removed) = map.remove(&id) {
                    removed.task.abort();
                }
            }
        }
    }

    fn insert(&self, stream_id: String, extension_id: String, task: JoinHandle<()>) {
        if let Ok(mut map) = self.streams.lock() {
            map.insert(stream_id, ActiveStream { extension_id, task });
        }
    }

    fn count_for_extension(&self, extension_id: &str) -> Result<usize, AppError> {
        let map = self.streams.lock().map_err(|_| AppError::Lock)?;
        Ok(map
            .values()
            .filter(|entry| entry.extension_id == extension_id)
            .count())
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SseOpenResponse {
    pub stream_id: String,
    pub status: u16,
    pub status_text: String,
    pub headers: serde_json::Map<String, serde_json::Value>,
    pub ok: bool,
}

/// Opens a scoped HTTP stream and returns the response status/headers right away.
/// Body chunks are pushed asynchronously via [`SSE_EVENT_NAME`] until EOF, error,
/// or [`SseStreamRegistry::close`].
#[allow(clippy::too_many_arguments)]
pub async fn open_stream<R: Runtime>(
    app: AppHandle<R>,
    registry: &SseStreamRegistry,
    stream_id: String,
    req: FetchRequest,
    lan_policy: Option<&LanPolicy>,
    loopback_policy: Option<&LoopbackPolicy>,
    caller_extension_id: &str,
    origin_role: String,
    client_pool: &ScopedHttpClientPool,
) -> Result<SseOpenResponse, AppError> {
    if stream_id.trim().is_empty() {
        return Err(AppError::Validation("streamId must not be empty".into()));
    }
    if registry.count_for_extension(caller_extension_id)? >= MAX_STREAMS_PER_EXTENSION {
        return Err(AppError::Validation(format!(
            "Too many open streams (max {MAX_STREAMS_PER_EXTENSION})"
        )));
    }
    let role = if origin_role == "worker" {
        "worker".to_string()
    } else {
        "view".to_string()
    };

    let response = send_scoped(
        req,
        false,
        lan_policy,
        loopback_policy,
        Some(caller_extension_id),
        client_pool,
    )
    .await?;

    let status = response.status().as_u16();
    let status_text = response
        .status()
        .canonical_reason()
        .unwrap_or("")
        .to_string();
    let ok = response.status().is_success();
    let mut headers = serde_json::Map::new();
    for (key, value) in response.headers() {
        if let Ok(value) = value.to_str() {
            headers.insert(
                key.as_str().to_string(),
                serde_json::Value::String(value.into()),
            );
        }
    }

    let streams = registry.streams.clone();
    let id_for_task = stream_id.clone();
    let ext_id = caller_extension_id.to_string();
    let task = tokio::spawn(async move {
        pump_stream(app, response, id_for_task.clone(), ext_id, role).await;
        if let Ok(mut map) = streams.lock() {
            map.remove(&id_for_task);
        }
    });

    registry.insert(stream_id.clone(), caller_extension_id.to_string(), task);

    Ok(SseOpenResponse {
        stream_id,
        status,
        status_text,
        headers,
        ok,
    })
}

async fn pump_stream<R: Runtime>(
    app: AppHandle<R>,
    mut response: reqwest::Response,
    stream_id: String,
    extension_id: String,
    origin_role: String,
) {
    let mut pending: Vec<u8> = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                pending.extend_from_slice(&chunk);
                let text = drain_valid_utf8(&mut pending);
                if !text.is_empty() {
                    let _ = app.emit(
                        SSE_EVENT_NAME,
                        SseEventPayload {
                            stream_id: stream_id.clone(),
                            extension_id: extension_id.clone(),
                            origin_role: origin_role.clone(),
                            event_type: "chunk".into(),
                            data: Some(text),
                        },
                    );
                }
            }
            Ok(None) => {
                if !pending.is_empty() {
                    let tail = String::from_utf8_lossy(&pending).into_owned();
                    let _ = app.emit(
                        SSE_EVENT_NAME,
                        SseEventPayload {
                            stream_id: stream_id.clone(),
                            extension_id: extension_id.clone(),
                            origin_role: origin_role.clone(),
                            event_type: "chunk".into(),
                            data: Some(tail),
                        },
                    );
                }
                let _ = app.emit(
                    SSE_EVENT_NAME,
                    SseEventPayload {
                        stream_id,
                        extension_id,
                        origin_role,
                        event_type: "close".into(),
                        data: None,
                    },
                );
                return;
            }
            Err(err) => {
                let _ = app.emit(
                    SSE_EVENT_NAME,
                    SseEventPayload {
                        stream_id: stream_id.clone(),
                        extension_id: extension_id.clone(),
                        origin_role: origin_role.clone(),
                        event_type: "error".into(),
                        data: Some(err.to_string()),
                    },
                );
                let _ = app.emit(
                    SSE_EVENT_NAME,
                    SseEventPayload {
                        stream_id,
                        extension_id,
                        origin_role,
                        event_type: "close".into(),
                        data: None,
                    },
                );
                return;
            }
        }
    }
}

/// Drains the longest valid UTF-8 prefix from `buf`, leaving any trailing
/// incomplete multi-byte character bytes for the next chunk.
fn drain_valid_utf8(buf: &mut Vec<u8>) -> String {
    match std::str::from_utf8(buf) {
        Ok(valid) => {
            let out = valid.to_owned();
            buf.clear();
            out
        }
        Err(err) => {
            let valid_up_to = err.valid_up_to();
            let out = String::from_utf8(buf.drain(..valid_up_to).collect())
                .expect("prefix up to valid_up_to is valid UTF-8");
            if err.error_len().is_some() {
                // Invalid byte sequence (not an incomplete tail): replace and move on.
                let bad_len = err.error_len().unwrap_or(1);
                buf.drain(..bad_len.min(buf.len()));
                let mut replaced = out;
                replaced.push(char::REPLACEMENT_CHARACTER);
                replaced
            } else {
                out
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drain_valid_utf8_preserves_split_multibyte_chars() {
        let emoji = "hi 🚀".as_bytes();
        let mut buf = emoji[..emoji.len() - 2].to_vec();
        assert_eq!(drain_valid_utf8(&mut buf), "hi ");
        assert_eq!(buf.len(), 2);
        buf.extend_from_slice(&emoji[emoji.len() - 2..]);
        assert_eq!(drain_valid_utf8(&mut buf), "🚀");
        assert!(buf.is_empty());
    }

    #[test]
    fn registry_enforces_owner_on_close() {
        let registry = SseStreamRegistry::new();
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let handle = tokio::spawn(async {
                tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            });
            registry.insert("s1".into(), "ext.a".into(), handle);
            assert!(registry.close("s1", "ext.b").is_err());
            assert!(registry.close("s1", "ext.a").unwrap());
            assert!(!registry.close("s1", "ext.a").unwrap());
        });
    }
}
