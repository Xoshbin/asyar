//! In-memory per-query selection-learning cache for root search (apps & commands).
//!
//! Loaded once at startup from `search_selections` (SQLite), updated in memory
//! on every selection, and queried with two hash lookups on the keystroke path.

use std::collections::HashMap;

use crate::storage::search_selections::{normalize_prefix, SelectionRow};

#[derive(Debug, Clone, Copy)]
struct SelectionStat {
    count: u32,
    last_used: i64,
}

#[derive(Default)]
pub struct SearchLearningCache {
    /// normalized query prefix (8-char privacy floor) → object_id → selection stats.
    by_prefix: HashMap<String, HashMap<String, SelectionStat>>,
}

pub fn now_seconds() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Boost formula matching `file_index::learning`: saturates at 0.5 for
/// count >= 10, halved between 90 and 180 days since last use, zero after 180 days.
pub fn boost_for(count: u32, last_used: i64, now: i64) -> f32 {
    let age_days = ((now - last_used).max(0) as f32) / 86_400.0;
    let decay = if age_days < 90.0 {
        1.0
    } else if age_days < 180.0 {
        0.5
    } else {
        0.0
    };
    let saturated = (count as f32 / 10.0).min(1.0);
    saturated * 0.5 * decay
}

impl SearchLearningCache {
    #[cfg(test)]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn load(rows: Vec<SelectionRow>) -> Self {
        let mut by_prefix: HashMap<String, HashMap<String, SelectionStat>> = HashMap::new();
        for row in rows {
            let prefix = normalize_prefix(&row.query_prefix);
            if prefix.is_empty() {
                continue;
            }
            by_prefix.entry(prefix).or_default().insert(
                row.object_id,
                SelectionStat {
                    count: row.count.max(0) as u32,
                    last_used: row.last_used,
                },
            );
        }
        Self { by_prefix }
    }

    /// Learned boost (0..0.5) for `object_id` under `query`.
    pub fn boost(&self, query: &str, object_id: &str, now: i64) -> f32 {
        let prefix = normalize_prefix(query);
        if prefix.is_empty() {
            return 0.0;
        }
        let Some(stats) = self.by_prefix.get(&prefix) else {
            return 0.0;
        };
        stats
            .get(object_id)
            .map(|s| boost_for(s.count, s.last_used, now))
            .unwrap_or(0.0)
    }

    /// In-memory mirror of a persisted selection.
    pub fn record_selection(&mut self, query: &str, object_id: &str, now: i64) {
        let prefix = normalize_prefix(query);
        if prefix.is_empty() {
            return;
        }
        let stat = self
            .by_prefix
            .entry(prefix)
            .or_default()
            .entry(object_id.to_string())
            .or_insert(SelectionStat {
                count: 0,
                last_used: now,
            });
        stat.count = stat.count.saturating_add(1);
        stat.last_used = now;
    }

    /// Remove all learned selections for a single item. Returns `true` if any were removed.
    pub fn remove_object(&mut self, object_id: &str) -> bool {
        let mut removed = false;
        self.by_prefix.retain(|_, stats| {
            if stats.remove(object_id).is_some() {
                removed = true;
            }
            !stats.is_empty()
        });
        removed
    }

    pub fn clear(&mut self) {
        self.by_prefix.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn boost_caps_at_half_and_decays() {
        assert!((boost_for(100, 1_000_000, 1_000_000) - 0.5).abs() < 0.01);
        assert!((boost_for(100, 0, 120 * 86_400) - 0.25).abs() < 0.01);
        assert_eq!(boost_for(100, 0, 200 * 86_400), 0.0);
    }

    #[test]
    fn record_boost_and_remove_object() {
        let mut cache = SearchLearningCache::new();
        assert_eq!(cache.boost("co", "app_code", 1000), 0.0);

        cache.record_selection("Co", "app_code", 1000);
        cache.record_selection("co", "app_cursor", 1000);
        cache.record_selection("co", "app_code", 1001);

        assert!(cache.boost("co", "app_code", 1001) > cache.boost("co", "app_cursor", 1001));
        assert_eq!(cache.boost("cu", "app_code", 1001), 0.0);

        assert!(cache.remove_object("app_code"));
        assert!(!cache.remove_object("app_code"));
        assert_eq!(cache.boost("co", "app_code", 1001), 0.0);
        assert!(cache.boost("co", "app_cursor", 1001) > 0.0);
    }

    #[test]
    fn ignores_empty_queries() {
        let mut cache = SearchLearningCache::new();
        cache.record_selection("   ", "app_code", 1000);
        assert_eq!(cache.boost("", "app_code", 1000), 0.0);
        assert_eq!(cache.boost("   ", "app_code", 1000), 0.0);
    }
}
