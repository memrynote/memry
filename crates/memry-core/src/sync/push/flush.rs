//! A document's body flush on the push wave: desktop's note-body outbox
//! (`apps/desktop/src/main/sync/note-body-outbox.ts`), opt-in through
//! [`PushCoordinator::with_crdt_flush`].
//!
//! The wave stays the one pusher of CRDT rows. The caller's [`CrdtFlushPacing`]
//! owns **when** a document may flush (desktop:
//! `memry_desktop::sync::note_body_flush`); this owns **how much** one flush
//! carries and how its rows are merged:
//!
//! - at most [`MAX_ROWS_PER_FLUSH`] rows and [`MAX_FLUSH_PAYLOAD_BYTES`] of raw
//!   update bytes, always at least one row (`note-body-outbox.ts:25,27`);
//! - consecutive rows merged into runs of at most [`MAX_MERGED_UPDATE_BYTES`]
//!   (`:23`, `mergeInOrder`), each run one update on the wire with one server
//!   sequence, so a run's rows are acked together and a short answer acks only
//!   the runs it covers;
//! - a merge that fails sends the rows unmerged, at most
//!   [`MAX_CRDT_UPDATES_PER_BATCH`] of them: the route takes no more per
//!   request (`apps/sync-server/src/routes/sync.ts`), and the rest wait.
//!
//! **A document with a queued delete is never held**: its body rows must
//! reach the server before the delete record (§A.2), which the claim order
//! gives only while the document's rows are claimable. The pacer is asked in
//! the claim's own transaction, so a delete cannot commit between the two.
//!
//! A body flush with no pull ([`PushCoordinator::drain_bodies`]) pushes CRDT
//! rows alone and never a snapshot: a row too large for the update route stays
//! queued for a pass that pulls first ([`CrdtFlushPacing::owes_pull`]).

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use crate::sync::outbox::{self, Batch, CrdtCaps, MAX_CRDT_UPDATES_PER_BATCH};

use super::crdt::{BatchEnd, storage_failed};
use super::{PushCoordinator, PushError, PushReport, now_ms};
use crate::storage::nested_tx;

/// `MAX_ROWS_PER_FLUSH` (`note-body-outbox.ts:27`).
pub const MAX_ROWS_PER_FLUSH: usize = 500;
/// `MAX_FLUSH_PAYLOAD_BYTES` (`note-body-outbox.ts:25`).
pub const MAX_FLUSH_PAYLOAD_BYTES: usize = 512 * 1024;
/// `MAX_MERGED_UPDATE_BYTES` (`note-body-outbox.ts:23`).
pub const MAX_MERGED_UPDATE_BYTES: usize = 256 * 1024;

/// When a document's queued body may flush. The wave asks before it claims a
/// document's rows and tells it when a flush starts or was deferred.
pub trait CrdtFlushPacing: Send + Sync + std::fmt::Debug {
    /// Whether `doc_id` may flush now. A `false` keeps its rows queued this
    /// wave; the pacer then owes a push for when it may.
    fn admit(&self, doc_id: &str) -> bool;
    /// A flush of `doc_id` is about to send.
    fn started(&self, doc_id: &str);
    /// The server deferred `doc_id`'s flush; its rows come due in `delay`.
    fn retry_in(&self, doc_id: &str, delay: Duration);
    /// A flush with no pull left `doc_id`'s rows queued untouched: they need a
    /// snapshot, which only a pass that pulls first may push (§7.13.2).
    fn owes_pull(&self, doc_id: &str);
}

/// One update on the wire: the rows it carries, oldest first, and its bytes.
pub(super) struct Run {
    pub(super) ids: Vec<i64>,
    pub(super) update: Vec<u8>,
}

impl PushCoordinator {
    /// Flushes each document's CRDT rows the way desktop's note-body outbox
    /// does, paced by `pacing`. `None` pushes each row alone.
    pub fn with_crdt_flush(mut self, pacing: Option<Arc<dyn CrdtFlushPacing>>) -> Self {
        self.crdt_flush = pacing;
        self
    }

    /// A wave of CRDT batches alone, with no pull before it: desktop's body
    /// flush (`note-body-outbox.ts:255-266`). Record rows wait for a pass.
    pub async fn drain_bodies(&self) -> Result<PushReport, PushError> {
        self.wave(true).await
    }

    /// The wave's next batch: past the documents it deferred (`deferred`) or a
    /// cooldown holds, the documents the pacer holds, and the record rows a
    /// pre-push hook deferred (`rows`).
    pub(super) async fn claim_batch(
        &self,
        deferred: &[String],
        rows: Vec<i64>,
    ) -> Result<Option<Batch>, PushError> {
        let (ceiling, caps) = (self.batch_ceiling(), self.crdt_caps());
        let mut skip = self.skipped_docs(deferred).await?;
        let pacing = self.crdt_flush.clone();
        let batch = self
            .db
            .call(move |conn| {
                let tx = nested_tx::begin(conn).map_err(storage_failed)?;
                if let Some(pacing) = pacing {
                    let skip_set: HashSet<&str> = skip.iter().map(String::as_str).collect();
                    let held: Vec<String> = outbox::crdt_docs_without_delete(&tx)?
                        .into_iter()
                        .filter(|doc| !skip_set.contains(doc.as_str()) && !pacing.admit(doc))
                        .collect();
                    skip.extend(held);
                }
                let batch = outbox::next_batch_capped(&tx, now_ms(), ceiling, caps, &skip, &rows)?;
                tx.commit().map_err(storage_failed)?;
                Ok(batch)
            })
            .await?;
        Ok(batch)
    }

    pub(super) fn crdt_caps(&self) -> CrdtCaps {
        match self.crdt_flush {
            Some(_) => CrdtCaps {
                rows: MAX_ROWS_PER_FLUSH,
                raw_bytes: Some(MAX_FLUSH_PAYLOAD_BYTES),
            },
            None => CrdtCaps::default(),
        }
    }

    pub(super) fn flush_started(&self, doc_id: &str) {
        if let Some(pacing) = &self.crdt_flush {
            pacing.started(doc_id);
        }
    }

    /// A flush with no pull leaves `doc_id` for a pass that pulls first.
    pub(super) fn owes_pull(&self, doc_id: &str) -> BatchEnd {
        if let Some(pacing) = &self.crdt_flush {
            pacing.owes_pull(doc_id);
        }
        BatchEnd::Deferred
    }

    pub(super) fn flush_retry_in(&self, doc_id: &str, delay_ms: i64) {
        if let Some(pacing) = &self.crdt_flush {
            pacing.retry_in(doc_id, Duration::from_millis(delay_ms.max(0) as u64));
        }
    }

    pub(super) fn merges(&self) -> bool {
        self.crdt_flush.is_some()
    }
}

/// The runs one flush sends: each row alone without merging, else consecutive
/// rows merged up to [`MAX_MERGED_UPDATE_BYTES`] (`mergeInOrder`).
pub(super) fn runs(doc_id: &str, rows: Vec<(i64, Vec<u8>)>, merge: bool) -> Vec<Run> {
    let alone = |rows: Vec<(i64, Vec<u8>)>| {
        rows.into_iter()
            .map(|(id, update)| Run {
                ids: vec![id],
                update,
            })
            .collect::<Vec<_>>()
    };
    if !merge {
        return alone(rows);
    }
    let mut groups: Vec<Vec<(i64, Vec<u8>)>> = Vec::new();
    let mut bytes = 0usize;
    for row in rows {
        match groups.last_mut() {
            Some(group) if bytes + row.1.len() <= MAX_MERGED_UPDATE_BYTES => {
                bytes += row.1.len();
                group.push(row);
            }
            _ => {
                bytes = row.1.len();
                groups.push(vec![row]);
            }
        }
    }
    let mut out = Vec::with_capacity(groups.len());
    for group in groups {
        if group.len() == 1 {
            out.extend(alone(group));
            continue;
        }
        let updates: Vec<&[u8]> = group.iter().map(|(_, update)| update.as_slice()).collect();
        match yrs::merge_updates_v1(&updates) {
            Ok(update) => out.push(Run {
                ids: group.iter().map(|(id, _)| *id).collect(),
                update,
            }),
            Err(error) => {
                eprintln!(
                    "memry-core: could not merge the queued body updates of {doc_id}; \
                     sending them unmerged: {error}"
                );
                out.extend(alone(group));
            }
        }
    }
    // The route takes at most this many updates per request; the rows of the
    // runs past it stay queued, in order, for the next flush.
    out.truncate(MAX_CRDT_UPDATES_PER_BATCH);
    out
}
