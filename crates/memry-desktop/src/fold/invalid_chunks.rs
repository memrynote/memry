//! Persisted registry of unchanged fold chunk keys whose model replies failed validation.
//!
//! Unlike transient backend/process/quota errors (which may succeed after a restart), a chunk
//! whose model reply failed schema validation for a fixed `(chunk_hash, language, model_id)` will
//! keep failing until the chunk text changes, the model changes, or the user explicitly retries.
//! Persisting these keys in device-local vault settings prevents restart loops even when valid
//! sibling chunks keep `FoldGuard`'s consecutive-failure counter below its trip threshold.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::session::OpenVault;
use crate::settings::SettingsService;

const SCOPE: &str = "NoteFold";

/// Device-local vault setting holding serialized [`InvalidChunkRecord`] entries across restarts.
pub const SUMMARIZE_INVALID_CHUNKS_KEY: &str = "ai.summarizeInvalidChunks";
/// Upper bound on persisted invalid-chunk keys per vault.
pub const MAX_INVALID_CHUNKS: usize = 256;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvalidChunkRecord {
    pub key: String,
    pub recorded_at: i64,
}

/// Bounded set of chunk job keys (`chunk_hash|language|model_id`) suppressed from automatic
/// retries until their content changes, the model changes, or the user explicitly retries.
#[derive(Debug, Clone, Default)]
pub struct InvalidChunks {
    entries: HashMap<String, i64>,
}

impl InvalidChunks {
    pub fn contains(&self, key: &str) -> bool {
        self.entries.contains_key(key)
    }

    pub fn restore(&mut self, mut entries: HashMap<String, i64>) {
        trim_to_cap(&mut entries, MAX_INVALID_CHUNKS);
        self.entries = entries;
    }

    /// Records `key` at `now_ms`, evicting the oldest entry if above [`MAX_INVALID_CHUNKS`].
    /// Returns `true` when the persisted set changed.
    pub fn record(&mut self, key: String, now_ms: i64) -> bool {
        let prev = self.entries.insert(key, now_ms);
        trim_to_cap(&mut self.entries, MAX_INVALID_CHUNKS);
        prev != Some(now_ms)
    }

    pub fn remove(&mut self, key: &str) -> bool {
        self.entries.remove(key).is_some()
    }

    pub fn remove_keys<'a>(&mut self, keys: impl IntoIterator<Item = &'a str>) -> bool {
        let mut changed = false;
        for key in keys {
            changed |= self.entries.remove(key).is_some();
        }
        changed
    }

    pub fn clear(&mut self) -> bool {
        if self.entries.is_empty() {
            return false;
        }
        self.entries.clear();
        true
    }

    pub fn snapshot(&self) -> Vec<InvalidChunkRecord> {
        let mut records: Vec<InvalidChunkRecord> = self
            .entries
            .iter()
            .map(|(key, &recorded_at)| InvalidChunkRecord {
                key: key.clone(),
                recorded_at,
            })
            .collect();
        records.sort_by(|a, b| a.recorded_at.cmp(&b.recorded_at).then(a.key.cmp(&b.key)));
        records
    }
}

fn trim_to_cap(entries: &mut HashMap<String, i64>, cap: usize) {
    while entries.len() > cap {
        let Some(oldest) = entries
            .iter()
            .min_by(|(ka, ta), (kb, tb)| ta.cmp(tb).then(ka.cmp(kb)))
            .map(|(k, _)| k.clone())
        else {
            break;
        };
        entries.remove(&oldest);
    }
}

/// Loads persisted invalid-chunk keys for `vault`, dropping entries older than `cutoff_ms` and
/// ignoring missing or unreadable JSON.
pub fn load_invalid_chunks(
    settings: &SettingsService,
    vault: &OpenVault,
    cutoff_ms: i64,
) -> HashMap<String, i64> {
    let raw = match settings.get_local_text(Some(vault), SUMMARIZE_INVALID_CHUNKS_KEY) {
        Ok(Some(text)) if !text.trim().is_empty() => text,
        Ok(_) => return HashMap::new(),
        Err(error) => {
            tracing::warn!(scope = SCOPE, "reading fold invalid chunks failed: {error}");
            return HashMap::new();
        }
    };
    let records = match serde_json::from_str::<Vec<InvalidChunkRecord>>(&raw) {
        Ok(records) => records,
        Err(error) => {
            tracing::warn!(
                scope = SCOPE,
                "ignoring unreadable fold invalid chunks: {error}"
            );
            return HashMap::new();
        }
    };
    let mut entries = HashMap::new();
    for record in records {
        if !record.key.is_empty() && record.recorded_at >= cutoff_ms {
            entries.insert(record.key, record.recorded_at);
        }
    }
    trim_to_cap(&mut entries, MAX_INVALID_CHUNKS);
    entries
}

/// Persists `records` (empty clears the setting) to device-local vault settings.
pub fn persist_invalid_chunks(
    settings: &SettingsService,
    vault: &OpenVault,
    records: &[InvalidChunkRecord],
) {
    let text = if records.is_empty() {
        String::new()
    } else {
        match serde_json::to_string(records) {
            Ok(json) => json,
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    "serializing fold invalid chunks failed: {error}"
                );
                return;
            }
        }
    };
    if let Err(error) = settings.set_local_text(Some(vault), SUMMARIZE_INVALID_CHUNKS_KEY, &text) {
        tracing::warn!(scope = SCOPE, "writing fold invalid chunks failed: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evicts_oldest_entries_above_cap() {
        let mut set = InvalidChunks::default();
        for i in 0..(MAX_INVALID_CHUNKS + 5) {
            set.record(format!("k{i:04}"), i as i64);
        }
        assert_eq!(set.snapshot().len(), MAX_INVALID_CHUNKS);
        for i in 0..5 {
            assert!(!set.contains(&format!("k{i:04}")));
        }
        assert!(set.contains(&format!("k{:04}", MAX_INVALID_CHUNKS + 4)));
    }
}
