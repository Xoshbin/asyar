//! Bounded in-memory LRU + TTL store for `asyar-preview://` HTML documents.

use super::{MAX_PREVIEW_BYTES, MAX_PREVIEW_ENTRIES, PREVIEW_TTL};
use crate::error::AppError;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Clone, Debug)]
pub struct StoredPreview {
    pub html: Vec<u8>,
    pub allow_remote_resources: bool,
}

#[derive(Clone, Debug)]
struct StoreEntry {
    html: Vec<u8>,
    allow_remote_resources: bool,
    owner_extension_id: Option<String>,
    created_at: Instant,
    last_accessed: Instant,
}

pub struct WebPreviewStore {
    inner: Mutex<HashMap<String, StoreEntry>>,
    max_entries: usize,
    ttl: Duration,
}

impl Default for WebPreviewStore {
    fn default() -> Self {
        Self::new()
    }
}

impl WebPreviewStore {
    pub fn new() -> Self {
        Self::with_limits(MAX_PREVIEW_ENTRIES, PREVIEW_TTL)
    }

    pub fn with_limits(max_entries: usize, ttl: Duration) -> Self {
        Self {
            inner: Mutex::new(HashMap::new()),
            max_entries,
            ttl,
        }
    }

    /// Validates that `token` is a 32-character lowercase ASCII hex string.
    pub fn is_valid_token(token: &str) -> bool {
        token.len() == 32
            && token
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    }

    pub fn insert(
        &self,
        html: Vec<u8>,
        allow_remote_resources: bool,
        owner_extension_id: Option<String>,
    ) -> Result<String, AppError> {
        if html.len() > MAX_PREVIEW_BYTES {
            return Err(AppError::Validation(format!(
                "Preview HTML exceeds maximum size of {} bytes",
                MAX_PREVIEW_BYTES
            )));
        }

        let now = Instant::now();
        let token = uuid::Uuid::new_v4().simple().to_string();
        let mut map = self
            .inner
            .lock()
            .map_err(|_| AppError::Other("WebPreviewStore lock poisoned".into()))?;

        Self::prune_expired_locked(&mut map, now, self.ttl);

        while map.len() >= self.max_entries && self.max_entries > 0 {
            if let Some(lru_key) = map
                .iter()
                .min_by_key(|(_, entry)| entry.last_accessed)
                .map(|(k, _)| k.clone())
            {
                map.remove(&lru_key);
            } else {
                break;
            }
        }

        map.insert(
            token.clone(),
            StoreEntry {
                html,
                allow_remote_resources,
                owner_extension_id,
                created_at: now,
                last_accessed: now,
            },
        );

        Ok(token)
    }

    pub fn get(&self, token: &str) -> Option<StoredPreview> {
        if !Self::is_valid_token(token) {
            return None;
        }
        let now = Instant::now();
        let mut map = self.inner.lock().ok()?;
        let entry = map.get_mut(token)?;
        if now.duration_since(entry.created_at) >= self.ttl {
            map.remove(token);
            return None;
        }
        entry.last_accessed = now;
        Some(StoredPreview {
            html: entry.html.clone(),
            allow_remote_resources: entry.allow_remote_resources,
        })
    }

    /// Revokes `token` only if owned by `caller_extension_id` (or if `caller_extension_id` is `None`).
    pub fn revoke(&self, caller_extension_id: Option<&str>, token: &str) -> bool {
        if !Self::is_valid_token(token) {
            return false;
        }
        let Ok(mut map) = self.inner.lock() else {
            return false;
        };
        let can_revoke = match (caller_extension_id, map.get(token)) {
            (_, None) => return false,
            (None, Some(_)) => true,
            (Some(caller), Some(entry)) => entry.owner_extension_id.as_deref() == Some(caller),
        };
        if can_revoke {
            map.remove(token);
            true
        } else {
            false
        }
    }

    fn prune_expired_locked(map: &mut HashMap<String, StoreEntry>, now: Instant, ttl: Duration) {
        map.retain(|_, entry| now.duration_since(entry.created_at) < ttl);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn insert_and_get_roundtrip() {
        let store = WebPreviewStore::new();
        let token = store
            .insert(b"<h1>Hi</h1>".to_vec(), true, Some("ext.a".into()))
            .unwrap();
        assert!(WebPreviewStore::is_valid_token(&token));

        let fetched = store.get(&token).expect("entry should exist");
        assert_eq!(fetched.html, b"<h1>Hi</h1>");
        assert!(fetched.allow_remote_resources);
    }

    #[test]
    fn rejects_oversized_html() {
        let store = WebPreviewStore::new();
        let oversized = vec![b'a'; MAX_PREVIEW_BYTES + 1];
        let err = store.insert(oversized, false, None).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
    }

    #[test]
    fn evicts_lru_beyond_capacity() {
        let store = WebPreviewStore::with_limits(2, Duration::from_secs(60));
        let t1 = store.insert(b"1".to_vec(), false, None).unwrap();
        std::thread::sleep(Duration::from_millis(2));
        let t2 = store.insert(b"2".to_vec(), false, None).unwrap();
        std::thread::sleep(Duration::from_millis(2));

        // Touch t1 so t2 becomes the least-recently-used entry.
        assert!(store.get(&t1).is_some());
        std::thread::sleep(Duration::from_millis(2));

        let t3 = store.insert(b"3".to_vec(), false, None).unwrap();
        assert!(store.get(&t1).is_some(), "t1 should remain after touch");
        assert!(store.get(&t2).is_none(), "t2 should be LRU-evicted");
        assert!(store.get(&t3).is_some(), "t3 should be present");
    }

    #[test]
    fn expires_entries_past_ttl() {
        let store = WebPreviewStore::with_limits(4, Duration::from_millis(10));
        let token = store.insert(b"old".to_vec(), false, None).unwrap();
        std::thread::sleep(Duration::from_millis(20));
        assert!(store.get(&token).is_none());
    }

    #[test]
    fn revoke_enforces_owner() {
        let store = WebPreviewStore::new();
        let token = store
            .insert(b"secret".to_vec(), false, Some("ext.a".into()))
            .unwrap();

        assert!(!store.revoke(Some("ext.b"), &token));
        assert!(store.get(&token).is_some());

        assert!(store.revoke(Some("ext.a"), &token));
        assert!(store.get(&token).is_none());

        let token2 = store
            .insert(b"host".to_vec(), false, Some("ext.a".into()))
            .unwrap();
        assert!(store.revoke(None, &token2));
        assert!(store.get(&token2).is_none());
    }

    #[test]
    fn validates_token_format() {
        assert!(WebPreviewStore::is_valid_token(
            "0123456789abcdef0123456789abcdef"
        ));
        assert!(!WebPreviewStore::is_valid_token("../etc/passwd"));
        assert!(!WebPreviewStore::is_valid_token(
            "0123456789ABCDEF0123456789ABCDEF"
        ));
        assert!(!WebPreviewStore::is_valid_token("short"));
        assert!(!WebPreviewStore::is_valid_token(
            "0123456789abcdef/0123456789abcde"
        ));
    }
}
