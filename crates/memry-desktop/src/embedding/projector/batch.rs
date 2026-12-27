//! Batched embedding execution (`embed_misses`, `embed_all`, `flush_batch`) for
//! [`NoteEmbeddingProjector`], keeping worker IPC and SQLite commits batched while preserving
//! mid-pass cancellation and single-note fault isolation.

use std::collections::{HashMap, HashSet};

use memry_core::domain::embedding_input::{
    EmbeddingTask, build_embedding_chunks, build_embedding_input,
};
use memry_core::domain::note_embeddings::{EmbeddableNote, NoteEmbeddingBatchItem};

use super::cache::ChunkCache;
use super::{NoteEmbeddingProjector, Pass, Work};

/// Texts sent per worker IPC round trip during batched backfill / rebuild. Sized to stay below
/// `Timing::query_budget` (2 s) on CPU ONNX so interactive queries are not starved.
pub(super) const BACKFILL_TEXT_BATCH: usize = 16;

struct PreparedNote<'a> {
    note: &'a EmbeddableNote,
    read_hash: Option<String>,
    revision: Option<u64>,
    window_keys: Vec<String>,
    similar_key: String,
}

impl NoteEmbeddingProjector {
    /// Embeds `misses` (`(cache_key, text)` pairs) in slices of [`BACKFILL_TEXT_BATCH`] and
    /// records results into `resolved` and [`Self::cache`]. Returns `false` if inference failed
    /// or stopped early.
    pub(super) fn embed_misses(
        &self,
        work: &Work<'_>,
        misses: &[(String, String)],
        resolved: &mut HashMap<String, Option<Vec<f32>>>,
        expected: Option<(String, Option<u64>)>,
    ) -> bool {
        for slice in misses.chunks(BACKFILL_TEXT_BATCH) {
            let texts: Vec<String> = slice.iter().map(|(_, text)| text.clone()).collect();
            let guard = self.continue_guard(work, expected.clone());
            let Some(vectors) = self.service.embed_batch_in_lane(&texts, work.cancel, guard) else {
                return false;
            };
            for ((key, _), vector) in slice.iter().zip(vectors) {
                if let Some(vec) = &vector {
                    self.cache.insert(key.clone(), vec.clone());
                }
                resolved.insert(key.clone(), vector);
            }
        }
        true
    }

    /// `embedNotes` (:251-283): embeds `notes` in batches of up to [`BACKFILL_TEXT_BATCH`]
    /// texts per IPC call and one SQLite transaction per batch, stopping promptly when the vault
    /// closes, AI turns off, or a rebuild asks for the turn.
    pub(super) fn embed_all(
        &self,
        work: &Work<'_>,
        notes: &[(EmbeddableNote, Option<u64>)],
    ) -> usize {
        self.cache.sync_vault(&work.open.vault);
        let mut computed = 0;
        let mut prepared: Vec<PreparedNote<'_>> = Vec::new();
        let mut resolved: HashMap<String, Option<Vec<f32>>> = HashMap::new();
        let mut misses: Vec<(String, String)> = Vec::new();
        let mut seen_misses: HashSet<String> = HashSet::new();

        let total = notes.len();
        for (i, (note, revision)) in notes.iter().enumerate() {
            if !self.may_embed(work) {
                break;
            }
            let processed = i + 1;
            if self.revision(&note.note_id) == *revision {
                match self.content(work, note) {
                    Ok((content, read_hash)) => {
                        let windows = build_embedding_chunks(Some(&note.title), Some(&content));
                        if windows.is_empty() || (!note.markdown && content.is_empty()) {
                            match work.open.search.delete_note_embedding(&note.note_id) {
                                Ok(()) => computed += 1,
                                Err(error) => {
                                    tracing::warn!(note_id = note.note_id, %error, "failed to clear empty note embedding");
                                }
                            }
                        } else {
                            let similar_input = build_embedding_input(
                                Some(&note.title),
                                Some(&content),
                                EmbeddingTask::Similarity,
                            );
                            let allow_cache =
                                self.cache.may_reuse(&note.note_id, read_hash.as_deref());
                            let mut queue_input = |input: &str| -> String {
                                let key = ChunkCache::key(input);
                                if !resolved.contains_key(&key) {
                                    if allow_cache && let Some(cached) = self.cache.get(&key) {
                                        resolved.insert(key.clone(), Some(cached));
                                    } else if seen_misses.insert(key.clone()) {
                                        misses.push((key.clone(), input.to_owned()));
                                    }
                                }
                                key
                            };
                            let window_keys = windows.iter().map(|w| queue_input(w)).collect();
                            let similar_key = queue_input(&similar_input);
                            prepared.push(PreparedNote {
                                note,
                                read_hash,
                                revision: *revision,
                                window_keys,
                                similar_key,
                            });
                        }
                    }
                    Err(error) => {
                        tracing::warn!(note_id = note.note_id, %error, "failed to rebuild note embedding");
                    }
                }
            }

            let at_end = processed == total;
            let batch_full =
                misses.len() >= BACKFILL_TEXT_BATCH || prepared.len() >= BACKFILL_TEXT_BATCH;
            if (batch_full || at_end) && !prepared.is_empty() {
                computed += self.flush_batch(work, &prepared, &misses, &mut resolved);
                prepared.clear();
                misses.clear();
                seen_misses.clear();
                resolved.clear();
                if !self.live(work) {
                    break;
                }
                self.report(processed, total, Pass::Embedding);
            } else if at_end && self.live(work) {
                self.report(processed, total, Pass::Embedding);
            }
        }
        computed
    }

    fn flush_batch(
        &self,
        work: &Work<'_>,
        prepared: &[PreparedNote<'_>],
        misses: &[(String, String)],
        resolved: &mut HashMap<String, Option<Vec<f32>>>,
    ) -> usize {
        if !misses.is_empty() && !self.embed_misses(work, misses, resolved, None) {
            if !self.may_embed(work) {
                return 0;
            }
            // Fall back per note so a single bad input in a batch does not drop healthy siblings.
            let mut recovered = 0;
            for item in prepared {
                if !self.may_embed(work) {
                    break;
                }
                if self.revision(&item.note.note_id) == item.revision
                    && let Ok(read) = self.content(work, item.note)
                    && matches!(self.update(work, item.note, &read, item.revision), Ok(true))
                {
                    recovered += 1;
                }
            }
            return recovered;
        }
        if !self.may_embed(work) {
            return 0;
        }
        let mut writes = Vec::with_capacity(prepared.len());
        for item in prepared {
            if self.revision(&item.note.note_id) != item.revision {
                continue;
            }
            let Some(windows) = item
                .window_keys
                .iter()
                .map(|k| resolved.get(k).and_then(Clone::clone))
                .collect::<Option<Vec<_>>>()
            else {
                tracing::warn!(
                    note_id = item.note.note_id,
                    "note embedding remains owed after inference failed"
                );
                continue;
            };
            let Some(similar) = resolved.get(&item.similar_key).and_then(Clone::clone) else {
                tracing::warn!(
                    note_id = item.note.note_id,
                    "note similarity embedding remains owed after inference failed"
                );
                continue;
            };
            writes.push(NoteEmbeddingBatchItem {
                note_id: item.note.note_id.clone(),
                content_hash: item.read_hash.clone(),
                title: item.note.title.clone(),
                windows,
                similar,
            });
        }
        if writes.is_empty() {
            return 0;
        }
        let recorded: Vec<(String, Option<String>)> = writes
            .iter()
            .map(|w| (w.note_id.clone(), w.content_hash.clone()))
            .collect();
        let count = writes.len();
        match work.open.search.store_note_embeddings_batch(writes) {
            Ok(()) => {
                for (note_id, read_hash) in recorded {
                    self.cache.record_note(&note_id, read_hash.as_deref());
                }
                count
            }
            Err(error) => {
                tracing::warn!(%error, "failed to store note embedding batch");
                0
            }
        }
    }
}
