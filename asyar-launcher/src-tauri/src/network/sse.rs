//! Scoped Server-Sent Events (SSE) / streaming HTTP transport for extensions.
//!
//! Reuses `crate::network::service::send_scoped` so every stream inherits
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

/// Maximum concurrent SSE streams (active + pending opens) allowed per extension.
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

enum StreamEntry {
    Pending {
        extension_id: String,
    },
    Active {
        extension_id: String,
        task: JoinHandle<()>,
    },
}

impl StreamEntry {
    fn extension_id(&self) -> &str {
        match self {
            StreamEntry::Pending { extension_id } | StreamEntry::Active { extension_id, .. } => {
                extension_id
            }
        }
    }
}

#[derive(Default)]
struct RegistryState {
    streams: HashMap<String, StreamEntry>,
    generations: HashMap<String, u64>,
}

#[derive(Default)]
pub struct SseStreamRegistry {
    state: Arc<Mutex<RegistryState>>,
}

struct PendingGuard {
    state: Arc<Mutex<RegistryState>>,
    stream_id: String,
    disarmed: bool,
}

impl Drop for PendingGuard {
    fn drop(&mut self) {
        if self.disarmed {
            return;
        }
        if let Ok(mut state) = self.state.lock() {
            if matches!(
                state.streams.get(&self.stream_id),
                Some(StreamEntry::Pending { .. })
            ) {
                state.streams.remove(&self.stream_id);
            }
        }
    }
}

impl SseStreamRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn close(&self, stream_id: &str, caller_extension_id: &str) -> Result<bool, AppError> {
        let mut state = self.state.lock().map_err(|_| AppError::Lock)?;
        match state.streams.get(stream_id) {
            Some(entry) if entry.extension_id() == caller_extension_id => {
                if let Some(StreamEntry::Active { task, .. }) = state.streams.remove(stream_id) {
                    task.abort();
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
        if let Ok(mut state) = self.state.lock() {
            let gen = state
                .generations
                .entry(extension_id.to_string())
                .or_default();
            *gen = gen.wrapping_add(1);
            let ids: Vec<String> = state
                .streams
                .iter()
                .filter(|(_, entry)| entry.extension_id() == extension_id)
                .map(|(id, _)| id.clone())
                .collect();
            for id in ids {
                if let Some(StreamEntry::Active { task, .. }) = state.streams.remove(&id) {
                    task.abort();
                }
            }
        }
    }

    fn reserve(
        &self,
        stream_id: &str,
        extension_id: &str,
    ) -> Result<(u64, PendingGuard), AppError> {
        let mut state = self.state.lock().map_err(|_| AppError::Lock)?;
        if state.streams.contains_key(stream_id) {
            return Err(AppError::Validation(format!(
                "Stream ID '{stream_id}' is already in use"
            )));
        }
        let count = state
            .streams
            .values()
            .filter(|entry| entry.extension_id() == extension_id)
            .count();
        if count >= MAX_STREAMS_PER_EXTENSION {
            return Err(AppError::Validation(format!(
                "Too many open streams (max {MAX_STREAMS_PER_EXTENSION})"
            )));
        }
        let generation = *state.generations.get(extension_id).unwrap_or(&0);
        state.streams.insert(
            stream_id.to_string(),
            StreamEntry::Pending {
                extension_id: extension_id.to_string(),
            },
        );
        Ok((
            generation,
            PendingGuard {
                state: self.state.clone(),
                stream_id: stream_id.to_string(),
                disarmed: false,
            },
        ))
    }

    fn activate<R: Runtime>(
        &self,
        app: AppHandle<R>,
        response: reqwest::Response,
        stream_id: String,
        extension_id: String,
        origin_role: String,
        expected_gen: u64,
        guard: &mut PendingGuard,
    ) -> Result<(), AppError> {
        // Hold the lock across spawn + insert so a fast stream's cleanup cannot
        // run before its entry exists, and teardown cannot race registration.
        let mut state = self.state.lock().map_err(|_| AppError::Lock)?;
        let current_gen = *state.generations.get(&extension_id).unwrap_or(&0);
        let still_pending = matches!(
            state.streams.get(&stream_id),
            Some(StreamEntry::Pending { extension_id: owner }) if owner == &extension_id
        );
        if current_gen != expected_gen || !still_pending {
            guard.disarmed = true;
            if still_pending {
                state.streams.remove(&stream_id);
            }
            return Err(AppError::Other("Stream was cancelled while opening".into()));
        }

        let state_arc = self.state.clone();
        let id_for_task = stream_id.clone();
        let ext_for_task = extension_id.clone();
        let task = tokio::spawn(async move {
            pump_stream(
                app,
                response,
                id_for_task.clone(),
                ext_for_task,
                origin_role,
            )
            .await;
            if let Ok(mut s) = state_arc.lock() {
                s.streams.remove(&id_for_task);
            }
        });

        state
            .streams
            .insert(stream_id, StreamEntry::Active { extension_id, task });
        guard.disarmed = true;
        Ok(())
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
    let role = if origin_role == "worker" {
        "worker".to_string()
    } else {
        "view".to_string()
    };

    let (expected_gen, mut pending_guard) = registry.reserve(&stream_id, caller_extension_id)?;

    let response = send_scoped(
        req,
        false,
        true,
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

    registry.activate(
        app,
        response,
        stream_id.clone(),
        caller_extension_id.to_string(),
        role,
        expected_gen,
        &mut pending_guard,
    )?;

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

/// Drains all complete UTF-8 sequences (replacing invalid byte sequences with
/// U+FFFD) from `buf`, leaving only an incomplete trailing multi-byte character.
fn drain_valid_utf8(buf: &mut Vec<u8>) -> String {
    let mut out = String::new();
    while !buf.is_empty() {
        match std::str::from_utf8(buf) {
            Ok(valid) => {
                out.push_str(valid);
                buf.clear();
                break;
            }
            Err(err) => {
                let valid_up_to = err.valid_up_to();
                if valid_up_to > 0 {
                    let prefix = String::from_utf8(buf.drain(..valid_up_to).collect())
                        .expect("prefix up to valid_up_to is valid UTF-8");
                    out.push_str(&prefix);
                }
                if let Some(bad_len) = err.error_len() {
                    buf.drain(..bad_len.min(buf.len()));
                    out.push(char::REPLACEMENT_CHARACTER);
                } else {
                    // Incomplete trailing multi-byte sequence: wait for next chunk.
                    break;
                }
            }
        }
    }
    out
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
    fn drain_valid_utf8_continues_after_invalid_bytes() {
        let mut buf = b"\xffdata: 1\n\n".to_vec();
        assert_eq!(drain_valid_utf8(&mut buf), "\u{FFFD}data: 1\n\n");
        assert!(buf.is_empty());

        let mut repeated = vec![0xff; 64];
        assert_eq!(drain_valid_utf8(&mut repeated), "\u{FFFD}".repeat(64));
        assert!(repeated.is_empty());
    }

    #[test]
    fn registry_rejects_duplicate_ids_and_enforces_owner_on_close() {
        let registry = SseStreamRegistry::new();
        let (_gen, guard) = registry.reserve("s1", "ext.a").unwrap();
        assert!(registry.reserve("s1", "ext.a").is_err());
        assert!(registry.reserve("s1", "ext.b").is_err());
        assert!(registry.close("s1", "ext.b").is_err());
        assert!(registry.close("s1", "ext.a").unwrap());
        drop(guard);
        assert!(!registry.close("s1", "ext.a").unwrap());
    }

    #[test]
    fn close_for_extension_invalidates_pending_open_and_clears_count() {
        let registry = SseStreamRegistry::new();
        let (gen, guard) = registry.reserve("s1", "ext.a").unwrap();
        registry.close_for_extension("ext.a");
        let state = registry.state.lock().unwrap();
        assert!(state.streams.is_empty());
        assert_ne!(*state.generations.get("ext.a").unwrap_or(&0), gen);
        drop(state);
        drop(guard);
    }

    #[test]
    fn pending_opens_count_toward_stream_limit() {
        let registry = SseStreamRegistry::new();
        let mut guards = Vec::new();
        for i in 0..MAX_STREAMS_PER_EXTENSION {
            guards.push(registry.reserve(&format!("s{i}"), "ext.a").unwrap().1);
        }
        assert!(registry.reserve("overflow", "ext.a").is_err());
        drop(guards.pop());
        assert!(registry.reserve("reused", "ext.a").is_ok());
    }
}
