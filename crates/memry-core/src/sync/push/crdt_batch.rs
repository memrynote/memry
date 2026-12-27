//! Bulk CRDT upload batching through `POST /sync/crdt/snapshot/batch`
//! (chapter 07 §7.3, #1857).
//!
//! Batches fresh (never-synced-to-server) `note` documents up to 50 notes per
//! request and drives up to [`MAX_ACTIVE`] concurrent batch requests per wave,
//! respecting [`CrdtAdmission`] spacing & 429 cooldowns and a 503/413 batch
//! halving ladder (`50 -> 25 -> 12 -> 6 -> 3 -> 1`).
//!
//! Safety invariant: only fresh `note` documents with no server cursor, no
//! server CRDT rows, no body debt, epoch 0, and a clean pull in this pass are
//! batched here. Already-synced notes, journals, single-note edits, and any
//! `CRDT_SNAPSHOT_NOT_COVERED` refusal fall back cleanly to `/sync/crdt/updates`.

use std::collections::HashSet;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use serde_json::{Value as Json, json};
use tokio::task::JoinSet;

use crate::api::errors::{ApiError, StorageError};
use crate::crdt::snapshot_batch::MAX_SNAPSHOT_BATCH_ENTRIES;
use crate::protocol::http::RetryPolicy;
use crate::sync::admission::{MAX_ACTIVE, Permit};

use super::answer::is_5xx;
use super::crdt_batch_store::PreparedDoc;
use super::{MAX_PUSH_ITERATIONS, PushCoordinator, PushError, PushReport};

const BATCH_PATH: &str = "/sync/crdt/snapshot/batch";
const QUOTA_EXCEEDED: &str = "STORAGE_QUOTA_EXCEEDED";
/// Aggregate base64 payload ceiling per batch request (~4 MiB) so large notes
/// split before hitting Cloudflare's edge body limit.
const MAX_SNAPSHOT_BATCH_CHARS: usize = 4 * 1024 * 1024;
/// Upper bound on 503/413 halving probes per wave to prevent spinning forever.
const MAX_HALVINGS_PER_WAVE: u32 = 12;

struct InFlightOutcome {
    docs: Vec<PreparedDoc>,
    splittable: bool,
    response: Result<Json, ApiError>,
}

impl PushCoordinator {
    /// Drains fresh CRDT `note` documents through `POST /sync/crdt/snapshot/batch`,
    /// up to [`MAX_ACTIVE`] concurrent batches at a time.
    pub(super) async fn drain_fresh_crdt_batches(
        &self,
        deferred_docs: &mut Vec<String>,
        iterations: &mut u32,
        report: &mut PushReport,
    ) -> Result<(), PushError> {
        let Some(fallback) = &self.snapshot_fallback else {
            return Ok(());
        };
        if self.crdt_batch_unsupported.load(Ordering::Relaxed) || self.cooling_down() {
            return Ok(());
        }
        // Clean pull required before any snapshot push (§7.13.2).
        if !fallback
            .batch_gate("")
            .is_some_and(|gate| gate.pull_completed_clean)
        {
            return Ok(());
        }

        let mut in_flight: JoinSet<InFlightOutcome> = JoinSet::new();
        let mut in_flight_docs: HashSet<String> = HashSet::new();
        let mut fallback_docs: HashSet<String> = HashSet::new();
        let mut batches_started = 0usize;
        let mut wave_halvings = 0u32;
        let mut stop_spawning = false;
        let mut fatal_error: Option<PushError> = None;

        loop {
            while !stop_spawning
                && in_flight.len() < MAX_ACTIVE
                && *iterations + (in_flight.len() as u32) < MAX_PUSH_ITERATIONS
                && !self.cooling_down()
                && !self.crdt_batch_unsupported.load(Ordering::Relaxed)
            {
                let target_size = self
                    .crdt_ceiling
                    .size()
                    .clamp(1, MAX_SNAPSHOT_BATCH_ENTRIES);
                let mut skip: Vec<String> = deferred_docs
                    .iter()
                    .chain(in_flight_docs.iter())
                    .chain(fallback_docs.iter())
                    .cloned()
                    .collect();
                let claimed = self.claim_fresh_for_batch(target_size, &mut skip).await?;
                // Keep single-note interactive edits on POST /sync/crdt/updates.
                if claimed.is_empty() {
                    if in_flight.is_empty() {
                        stop_spawning = true;
                    }
                    break;
                }
                if batches_started == 0 && claimed.len() < 2 {
                    stop_spawning = true;
                    break;
                }

                // Filter out any document the pass's pull marked purged.
                let mut eligible = Vec::with_capacity(claimed.len());
                for doc in claimed {
                    if fallback
                        .batch_gate(&doc.doc_id)
                        .is_some_and(|g| g.pull_completed_clean && !g.purged)
                    {
                        eligible.push(doc);
                    } else {
                        fallback_docs.insert(doc.doc_id);
                    }
                }
                if eligible.is_empty() {
                    if in_flight.is_empty() {
                        stop_spawning = true;
                    }
                    break;
                }
                if batches_started == 0 && eligible.len() < 2 {
                    stop_spawning = true;
                    break;
                }

                let prepared = self
                    .encode_and_seal_batch(eligible, deferred_docs, &mut fallback_docs, report)
                    .await?;
                if prepared.is_empty() {
                    continue;
                }
                if batches_started == 0 && prepared.len() < 2 {
                    stop_spawning = true;
                    break;
                }

                // Trim to aggregate payload size ceiling (always at least 1 doc).
                let mut batch = Vec::with_capacity(prepared.len());
                let mut total_chars = 0usize;
                for doc in prepared {
                    if !batch.is_empty()
                        && total_chars + doc.encoded_chars > MAX_SNAPSHOT_BATCH_CHARS
                    {
                        break;
                    }
                    total_chars += doc.encoded_chars;
                    batch.push(doc);
                }

                // Admit through shared CRDT admission BEFORE sending.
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

                for doc in &batch {
                    in_flight_docs.insert(doc.doc_id.clone());
                }
                if let Some(tracker) = &self.self_pushed {
                    tracker.invalidate_base();
                }

                let splittable = batch.len() > 1;
                let entries: Vec<&Json> = batch.iter().map(|d| &d.payload).collect();
                let request = self
                    .request("POST", BATCH_PATH)
                    .retry(RetryPolicy {
                        retry_on_5xx: !splittable,
                        ..RetryPolicy::polled()
                    })
                    .json(&json!({ "snapshots": entries }));
                let http = Arc::clone(&self.http);
                let admission = self.crdt_admission().cloned();
                batches_started += 1;

                in_flight.spawn(async move {
                    let _permit = permit;
                    let response = http.send_json(request).await;
                    if let (Some(admission), Err(error)) = (&admission, &response) {
                        admission.note(error);
                    }
                    InFlightOutcome {
                        docs: batch,
                        splittable,
                        response,
                    }
                });
            }

            let Some(joined) = in_flight.join_next().await else {
                break;
            };
            let outcome = joined.map_err(|error| StorageError::Failed {
                what: format!("crdt snapshot batch task failed: {error}"),
            })?;
            for doc in &outcome.docs {
                in_flight_docs.remove(&doc.doc_id);
            }

            match outcome.response {
                Ok(body) => {
                    self.crdt_ceiling.answered(outcome.docs.len());
                    *iterations += 1;
                    self.settle_snapshot_batch(
                        outcome.docs,
                        &body,
                        deferred_docs,
                        &mut fallback_docs,
                        report,
                    )
                    .await?;
                }
                Err(ApiError::Status { status: 404, .. }) => {
                    self.crdt_batch_unsupported.store(true, Ordering::Relaxed);
                    stop_spawning = true;
                }
                Err(ApiError::Status {
                    status: 413,
                    code: Some(ref code),
                    ..
                }) if code == QUOTA_EXCEEDED => {
                    let reason = format!("{QUOTA_EXCEEDED}: storage quota exceeded");
                    self.defer_batch_docs(&outcome.docs, &reason, false, deferred_docs, report)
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
                    // Halve batch ceiling; leave outbox rows untouched to retry smaller.
                    self.crdt_ceiling.halve(outcome.docs.len());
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
                                    && !matches!(status, 401 | 402 | 403 | 426)
                        ) =>
                {
                    // Non-quota 4xx on a 1-doc batch is a document-level refusal
                    // (matching `PassSnapshots::classify`): defer with backoff so
                    // future passes do not wedge behind this document.
                    self.defer_batch_docs(
                        &outcome.docs,
                        &error.to_string(),
                        false,
                        deferred_docs,
                        report,
                    )
                    .await?;
                }
                Err(error) => {
                    if let Some(admission) = self.crdt_admission() {
                        admission.note(&error);
                    }
                    self.mark_batch_failed(&outcome.docs).await;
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
