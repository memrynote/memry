//! Bulk CRDT update batching through `POST /sync/crdt/updates/push-batch`.
//!
//! Batches incremental CRDT updates for already-synced `note` documents and
//! `journal` days (up to 50 documents / 250 updates / 4 MiB base64 per
//! request) across up to [`MAX_ACTIVE`] concurrent batch requests per wave.
//!
//! Safety & compatibility invariants:
//! - Single-document edits (`< 2` eligible documents at wave start) stay on
//!   single-note `POST /sync/crdt/updates` with zero extra overhead.
//! - Latches a `404` / `405` fallback to single-note `POST /sync/crdt/updates`
//!   when talking to an older server.
//! - Preserves §A.2 send order (runs before record deletes and checks
//!   `outbox::crdt_docs_without_delete` with `#5730` dual-carrier journal
//!   safety inside the claim transaction).
//! - Preserves `CrdtFlushPacing` (`NoteBodyFlush`), `CrdtAdmission` pacing and
//!   `429` cooldowns, oversized-update fallback to `push_as_snapshot` (or
//!   `owes_pull` during `drain_bodies`), NULL-payload retirement fallback, and
//!   single-transaction settlement per batch.

use std::collections::{HashSet, VecDeque};
use std::sync::Arc;
use std::sync::atomic::Ordering;

use serde_json::{Value as Json, json};
use tokio::task::JoinSet;

use crate::api::errors::{ApiError, StorageError};
use crate::protocol::http::RetryPolicy;
use crate::sync::admission::{MAX_ACTIVE, Permit};

use super::answer::is_5xx;
use super::crdt_updates_batch_store::PreparedUpdateDoc;
use super::{MAX_PUSH_ITERATIONS, PushCoordinator, PushError, PushReport, now_ms};

const UPDATE_BATCH_PATH: &str = "/sync/crdt/updates/push-batch";
const QUOTA_EXCEEDED: &str = "STORAGE_QUOTA_EXCEEDED";
/// Maximum distinct documents per `POST /sync/crdt/updates/push-batch` request.
pub(super) const MAX_CRDT_UPDATE_BATCH_DOCS: usize = 50;
/// Maximum total updates across all documents in one push-batch request.
const MAX_CRDT_UPDATE_BATCH_TOTAL_UPDATES: usize = 250;
/// Aggregate base64 payload ceiling per batch request (~4 MiB, under 8 MiB edge limit).
const MAX_CRDT_UPDATE_BATCH_CHARS: usize = 4 * 1024 * 1024;
/// Upper bound on 5xx/413 halving probes per wave.
const MAX_HALVINGS_PER_WAVE: u32 = 12;

struct InFlightUpdateBatch {
    docs: Vec<PreparedUpdateDoc>,
    sent_at: i64,
    splittable: bool,
    response: Result<Json, ApiError>,
}

impl PushCoordinator {
    /// Drains queued CRDT update batches (notes and journals) through
    /// `POST /sync/crdt/updates/push-batch`, up to [`MAX_ACTIVE`] in flight.
    pub(super) async fn drain_crdt_update_batches(
        &self,
        bodies: bool,
        deferred_docs: &mut Vec<String>,
        iterations: &mut u32,
        report: &mut PushReport,
    ) -> Result<(), PushError> {
        if self.crdt_update_batch_unsupported.load(Ordering::Relaxed) || self.cooling_down() {
            return Ok(());
        }

        let mut in_flight: JoinSet<InFlightUpdateBatch> = JoinSet::new();
        let mut in_flight_docs: HashSet<String> = HashSet::new();
        let mut fallback_docs: HashSet<String> = HashSet::new();
        let mut ready_overflow: VecDeque<PreparedUpdateDoc> = VecDeque::new();
        let mut batches_started = 0usize;
        let mut wave_halvings = 0u32;
        let mut stop_spawning = false;
        let mut fatal_error: Option<PushError> = None;

        loop {
            while !stop_spawning
                && in_flight.len() < MAX_ACTIVE
                && *iterations + (in_flight.len() as u32) < MAX_PUSH_ITERATIONS
                && !self.cooling_down()
                && !self.crdt_update_batch_unsupported.load(Ordering::Relaxed)
            {
                let target_size = self
                    .crdt_update_ceiling
                    .size()
                    .clamp(1, MAX_CRDT_UPDATE_BATCH_DOCS);
                // When the ceiling has been halved to 1, still probe for at least 2
                // eligible docs at wave start so a true solo interactive edit stays on
                // `/sync/crdt/updates` while a multi-doc backlog sends 1-doc recovery
                // probes through `push-batch` so `answered(1)` can raise the ceiling.
                let claim_goal = if batches_started == 0 {
                    target_size.max(2)
                } else {
                    target_size
                };

                if ready_overflow.len() < claim_goal {
                    let mut skip: Vec<String> = deferred_docs
                        .iter()
                        .chain(in_flight_docs.iter())
                        .chain(fallback_docs.iter())
                        .chain(ready_overflow.iter().map(|d| &d.doc_id))
                        .cloned()
                        .collect();
                    let need = claim_goal - ready_overflow.len();
                    let claimed = self
                        .claim_crdt_updates_for_batch(need, &mut skip, &mut fallback_docs)
                        .await?;
                    if !claimed.is_empty() {
                        // Keep single-document interactive edits on POST /sync/crdt/updates.
                        if batches_started == 0 && ready_overflow.len() + claimed.len() < 2 {
                            stop_spawning = true;
                            break;
                        }
                        let prepared = self
                            .seal_crdt_update_batch(
                                claimed,
                                bodies,
                                deferred_docs,
                                &mut fallback_docs,
                                report,
                            )
                            .await?;
                        ready_overflow.extend(prepared);
                    }
                }

                if ready_overflow.is_empty() {
                    if in_flight.is_empty() {
                        stop_spawning = true;
                    }
                    break;
                }
                if batches_started == 0 && ready_overflow.len() < 2 {
                    stop_spawning = true;
                    break;
                }

                // Pack one batch respecting doc cap, total update cap, and base64 byte cap.
                let mut batch: Vec<PreparedUpdateDoc> = Vec::with_capacity(target_size);
                let mut total_updates = 0usize;
                let mut total_chars = 0usize;
                while batch.len() < target_size {
                    let Some(front) = ready_overflow.front() else {
                        break;
                    };
                    if front.total_chars > MAX_CRDT_UPDATE_BATCH_CHARS
                        || front.encoded_updates.len() > MAX_CRDT_UPDATE_BATCH_TOTAL_UPDATES
                    {
                        let oversized = ready_overflow.pop_front().expect("checked front");
                        fallback_docs.insert(oversized.doc_id);
                        continue;
                    }
                    if !batch.is_empty()
                        && (total_updates + front.encoded_updates.len()
                            > MAX_CRDT_UPDATE_BATCH_TOTAL_UPDATES
                            || total_chars + front.total_chars > MAX_CRDT_UPDATE_BATCH_CHARS)
                    {
                        break;
                    }
                    let doc = ready_overflow.pop_front().expect("checked front");
                    total_updates += doc.encoded_updates.len();
                    total_chars += doc.total_chars;
                    batch.push(doc);
                }

                if batch.is_empty() {
                    continue;
                }
                if batches_started == 0 && target_size > 1 && batch.len() < 2 {
                    stop_spawning = true;
                    break;
                }

                let permit: Option<Permit> = match self.crdt_admission() {
                    Some(admission) => match admission.admit().await {
                        Ok(permit) => Some(permit),
                        Err(_) => {
                            stop_spawning = true;
                            break;
                        }
                    },
                    None => None,
                };

                let sent_at = now_ms();
                for doc in &batch {
                    in_flight_docs.insert(doc.doc_id.clone());
                }
                if let Some(tracker) = &self.self_pushed {
                    tracker.invalidate_base();
                }

                let splittable = batch.len() > 1;
                let payload_items: Vec<Json> = batch
                    .iter()
                    .map(|doc| json!({ "noteId": doc.doc_id, "updates": doc.encoded_updates }))
                    .collect();
                let request = self
                    .request("POST", UPDATE_BATCH_PATH)
                    .retry(RetryPolicy {
                        retry_on_5xx: !splittable,
                        ..RetryPolicy::polled()
                    })
                    .json(&json!({ "items": payload_items }));
                let http = Arc::clone(&self.http);
                let admission = self.crdt_admission().cloned();
                batches_started += 1;

                in_flight.spawn(async move {
                    let _permit = permit;
                    let response = http.send_json(request).await;
                    if let (Some(admission), Err(error)) = (&admission, &response) {
                        admission.note(error);
                    }
                    InFlightUpdateBatch {
                        docs: batch,
                        sent_at,
                        splittable,
                        response,
                    }
                });
            }

            let Some(joined) = in_flight.join_next().await else {
                break;
            };
            let outcome = joined.map_err(|error| StorageError::Failed {
                what: format!("crdt updates batch task failed: {error}"),
            })?;
            for doc in &outcome.docs {
                in_flight_docs.remove(&doc.doc_id);
            }

            match outcome.response {
                Ok(body) => {
                    self.crdt_update_ceiling.answered(outcome.docs.len());
                    *iterations += 1;
                    self.settle_crdt_update_batch(
                        outcome.docs,
                        outcome.sent_at,
                        &body,
                        deferred_docs,
                        report,
                    )
                    .await?;
                }
                Err(ApiError::Status {
                    status: 404 | 405, ..
                }) => {
                    self.crdt_update_batch_unsupported
                        .store(true, Ordering::Relaxed);
                    stop_spawning = true;
                }
                Err(ApiError::Status {
                    status: 413,
                    code: Some(ref code),
                    ..
                }) if code == QUOTA_EXCEEDED => {
                    let reason = format!("{QUOTA_EXCEEDED}: storage quota exceeded");
                    self.defer_update_batch_docs(
                        &outcome.docs,
                        outcome.sent_at,
                        &reason,
                        deferred_docs,
                        report,
                    )
                    .await?;
                    stop_spawning = true;
                }
                Err(error)
                    if outcome.splittable
                        && (is_5xx(&error)
                            || matches!(
                                error,
                                ApiError::Status {
                                    status: 400 | 413 | 422,
                                    ..
                                }
                            )) =>
                {
                    self.crdt_update_ceiling.halve(outcome.docs.len());
                    wave_halvings += 1;
                    if wave_halvings >= MAX_HALVINGS_PER_WAVE {
                        stop_spawning = true;
                    }
                }
                Err(error)
                    if !outcome.splittable
                        && matches!(
                            error,
                            ApiError::Status { status, .. }
                                if (400..500).contains(&status)
                                    && !matches!(status, 401 | 402 | 403 | 426 | 429)
                        ) =>
                {
                    self.defer_update_batch_docs(
                        &outcome.docs,
                        outcome.sent_at,
                        &error.to_string(),
                        deferred_docs,
                        report,
                    )
                    .await?;
                }
                Err(error) => {
                    if let Some(admission) = self.crdt_admission() {
                        admission.note(&error);
                    }
                    self.mark_update_batch_failed(&outcome.docs, outcome.sent_at)
                        .await;
                    stop_spawning = true;
                    if fatal_error.is_none() {
                        fatal_error = Some(error.into());
                    }
                }
            }
        }

        if let Some(error) = fatal_error {
            return Err(error);
        }
        Ok(())
    }
}
