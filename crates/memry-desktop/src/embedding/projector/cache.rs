//! Bounded FIFO chunk-embedding cache so small edits to multi-chunk notes reuse vectors of
//! unchanged chunks without re-running ONNX inference. Automatically clears on vault switch or
//! reopen, and bypasses reuse when a note's file hash did not change (e.g. an external DB dirty
//! mark or hash repair).

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, PoisonError, Weak};

use memry_core::api::vault::Vault;
use memry_core::domain::content_hash::content_hash;

/// Bounded to 512 vectors (~540 KiB at 256 f32s each).
const CAPACITY: usize = 512;

#[derive(Default)]
struct Inner {
    vault: Option<Weak<Vault>>,
    entries: HashMap<String, Vec<f32>>,
    order: VecDeque<String>,
    /// Last `read_hash` embedded per note in this vault session.
    last_hash: HashMap<String, Option<String>>,
}

#[derive(Default)]
pub(super) struct ChunkCache(Mutex<Inner>);

impl ChunkCache {
    pub(super) fn key(text: &str) -> String {
        content_hash(text)
    }

    /// Clears the cache when the active vault changes (close + reopen or vault switch).
    pub(super) fn sync_vault(&self, vault: &Arc<Vault>) {
        let mut inner = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let same = inner
            .vault
            .as_ref()
            .is_some_and(|prev| Weak::ptr_eq(prev, &Arc::downgrade(vault)));
        if !same {
            inner.vault = Some(Arc::downgrade(vault));
            inner.entries.clear();
            inner.order.clear();
            inner.last_hash.clear();
        }
    }

    /// True when `note_id` has changed on disk since its last embed in this session (so unchanged
    /// chunks may safely be reused). Returns `false` when the file hash is identical to the last
    /// embed (the DB itself was marked dirty or repaired, so recompute fresh).
    pub(super) fn may_reuse(&self, note_id: &str, read_hash: Option<&str>) -> bool {
        let inner = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        match inner.last_hash.get(note_id) {
            Some(prev) => prev.as_deref() != read_hash,
            None => true,
        }
    }

    pub(super) fn record_note(&self, note_id: &str, read_hash: Option<&str>) {
        let mut inner = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        inner
            .last_hash
            .insert(note_id.to_owned(), read_hash.map(str::to_owned));
        if inner.last_hash.len() > CAPACITY * 2 {
            inner.last_hash.clear();
        }
    }

    pub(super) fn get(&self, key: &str) -> Option<Vec<f32>> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .entries
            .get(key)
            .cloned()
    }

    pub(super) fn insert(&self, key: String, vector: Vec<f32>) {
        let mut inner = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if inner.entries.insert(key.clone(), vector).is_none() {
            inner.order.push_back(key);
            while inner.entries.len() > CAPACITY {
                if let Some(oldest) = inner.order.pop_front() {
                    inner.entries.remove(&oldest);
                }
            }
        }
    }

    pub(super) fn clear(&self) {
        let mut inner = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        inner.entries.clear();
        inner.order.clear();
        inner.last_hash.clear();
    }
}
