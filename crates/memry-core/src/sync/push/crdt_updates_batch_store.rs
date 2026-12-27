//! SQLite claim, off-runtime merge/seal, and single-transaction settlement
//! helpers for bulk CRDT update batching (`crdt_updates_batch.rs`).

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::Value as Json;

use crate::protocol::crdt_envelope::MAX_UPDATE_PAYLOAD_CHARS;
use crate::protocol::envelope::EnvelopeError;
use crate::storage::nested_tx;
use crate::sync::crypto_batch::off_runtime;
use crate::sync::hardening::body_state::{self, PushEvent};
use crate::sync::outbox::{self, OutboxRow};

use super::crdt::{DEFERRED_BACKOFF_MAX_MS, storage_failed};
use super::{PushCoordinator, PushError, PushReport, flush, now_ms, retry_at};

pub(super) struct ClaimedUpdateDoc {
    pub(super) doc_id: String,
    pub(super) attempts: i64,
    pub(super) unsealed: Vec<(i64, Vec<u8>)>,
}

pub(super) struct PreparedUpdateDoc {
    pub(super) doc_id: String,
    pub(super) attempts: i64,
    pub(super) runs_ids: Vec<Vec<i64>>,
    pub(super) encoded_updates: Vec<String>,
    pub(super) total_chars: usize,
}

impl PreparedUpdateDoc {
    fn all_ids(&self) -> Vec<i64> {
        self.runs_ids
            .iter()
            .flat_map(|ids| ids.iter().copied())
            .collect()
    }
}

enum SealDocOutcome {
    Ready(PreparedUpdateDoc),
    Oversized {
        doc_id: String,
    },
    SealFailed {
        doc_id: String,
        all_ids: Vec<i64>,
        attempts: i64,
        reason: String,
    },
}

struct SettledUpdateBatch {
    accepted_rows: usize,
    rejected_rows: usize,
    settled_docs: Vec<String>,
    stored_docs: Vec<String>,
    deferred: Vec<String>,
    retry_hints: Vec<(String, i64)>,
}

impl PushCoordinator {
    pub(super) async fn claim_crdt_updates_for_batch(
        &self,
        max_docs: usize,
        skip: &mut Vec<String>,
        fallback_docs: &mut HashSet<String>,
    ) -> Result<Vec<ClaimedUpdateDoc>, PushError> {
        let pacing = self.crdt_flush.clone();
        let caps = self.crdt_caps();
        let mut skip_owned = std::mem::take(skip);
        let (claimed, null_payload_docs) = self
            .db
            .call(move |conn| {
                let tx = nested_tx::begin(conn).map_err(storage_failed)?;
                if let Some(pacing) = pacing {
                    let skip_set: HashSet<&str> = skip_owned.iter().map(String::as_str).collect();
                    let held: Vec<String> = outbox::crdt_docs_without_delete(&tx)?
                        .into_iter()
                        .filter(|doc| !skip_set.contains(doc.as_str()) && !pacing.admit(doc))
                        .collect();
                    skip_owned.extend(held);
                }
                let docs =
                    outbox::claim_crdt_update_docs(&tx, now_ms(), max_docs, caps, &skip_owned)?;
                let mut out = Vec::with_capacity(docs.len());
                let mut null_docs = Vec::new();
                for (_, doc_id, rows) in docs {
                    if outbox::drop_body_updates_if_purged_in(&tx, &doc_id)? {
                        continue;
                    }
                    if rows.iter().any(|row| row.payload.is_none()) {
                        null_docs.push(doc_id);
                        continue;
                    }
                    let attempts = rows.iter().map(|row| row.attempt_count).max().unwrap_or(0);
                    let unsealed: Vec<(i64, Vec<u8>)> = rows
                        .into_iter()
                        .filter_map(|OutboxRow { id, payload, .. }| payload.map(|b| (id, b)))
                        .collect();
                    if !unsealed.is_empty() {
                        out.push(ClaimedUpdateDoc {
                            doc_id,
                            attempts,
                            unsealed,
                        });
                    }
                }
                tx.commit().map_err(storage_failed)?;
                Ok((out, null_docs))
            })
            .await?;
        fallback_docs.extend(null_payload_docs);
        Ok(claimed)
    }

    pub(super) async fn seal_crdt_update_batch(
        &self,
        claimed: Vec<ClaimedUpdateDoc>,
        bodies: bool,
        deferred_docs: &mut Vec<String>,
        fallback_docs: &mut HashSet<String>,
        report: &mut PushReport,
    ) -> Result<Vec<PreparedUpdateDoc>, PushError> {
        let sealer = Arc::clone(&self.sealer);
        let merge = self.merges();
        let outcomes = off_runtime("sealing crdt updates batch", move || {
            claimed
                .into_iter()
                .map(|doc| seal_one_doc(sealer.as_ref(), doc, merge))
                .collect::<Vec<_>>()
        })
        .await?;

        let mut ready = Vec::with_capacity(outcomes.len());
        let mut to_defer: Vec<(String, Vec<i64>, i64, String)> = Vec::new();
        for outcome in outcomes {
            match outcome {
                SealDocOutcome::Ready(doc) => ready.push(doc),
                SealDocOutcome::Oversized { doc_id } => {
                    if bodies {
                        self.owes_pull(&doc_id);
                        deferred_docs.push(doc_id);
                    } else {
                        fallback_docs.insert(doc_id);
                    }
                }
                SealDocOutcome::SealFailed {
                    doc_id,
                    all_ids,
                    attempts,
                    reason,
                } => {
                    to_defer.push((doc_id, all_ids, attempts, reason));
                }
            }
        }

        if !to_defer.is_empty() {
            let rejected_rows: usize = to_defer.iter().map(|(_, ids, _, _)| ids.len()).sum();
            let defer_docs_out: Vec<String> =
                to_defer.iter().map(|(id, _, _, _)| id.clone()).collect();
            let retry_hints = self
                .db
                .call(move |conn| {
                    let now = now_ms();
                    let tx = nested_tx::begin(conn).map_err(storage_failed)?;
                    let mut hints = Vec::with_capacity(to_defer.len());
                    for (doc_id, ids, attempts, reason) in &to_defer {
                        let at = retry_at(now, *attempts)
                            .min(now.saturating_add(DEFERRED_BACKOFF_MAX_MS));
                        outbox::defer(&tx, ids, reason, Some(at))?;
                        body_state::record(&tx, doc_id, PushEvent::Failed, now)?;
                        hints.push((doc_id.clone(), at - now));
                    }
                    tx.commit().map_err(storage_failed)?;
                    Ok(hints)
                })
                .await?;
            report.rejected += rejected_rows;
            deferred_docs.extend(defer_docs_out);
            for (doc_id, delay_ms) in retry_hints {
                self.flush_retry_in(&doc_id, delay_ms);
            }
        }

        Ok(ready)
    }

    pub(super) async fn settle_crdt_update_batch(
        &self,
        docs: Vec<PreparedUpdateDoc>,
        sent_at: i64,
        body: &Json,
        deferred_docs: &mut Vec<String>,
        report: &mut PushReport,
    ) -> Result<(), PushError> {
        let answers: HashMap<&str, &Json> = body
            .get("results")
            .and_then(Json::as_array)
            .map(|list| {
                list.iter()
                    .filter_map(|r| r.get("noteId").and_then(Json::as_str).map(|id| (id, r)))
                    .collect()
            })
            .unwrap_or_default();

        enum Verdict {
            Accepted {
                doc_id: String,
                acked_ids: Vec<i64>,
            },
            Rejected {
                doc_id: String,
                all_ids: Vec<i64>,
                attempts: i64,
                reason: String,
            },
        }

        let mut verdicts = Vec::with_capacity(docs.len());
        for mut doc in docs {
            match answers.get(doc.doc_id.as_str()) {
                Some(answer) if answer.get("accepted").and_then(Json::as_bool) == Some(true) => {
                    let assigned = answer
                        .get("sequences")
                        .and_then(Json::as_array)
                        .map(Vec::len)
                        .unwrap_or(0);
                    doc.runs_ids.truncate(assigned);
                    let acked_ids = doc.all_ids();
                    verdicts.push(Verdict::Accepted {
                        doc_id: doc.doc_id,
                        acked_ids,
                    });
                }
                Some(answer) => {
                    let reason = answer
                        .get("reason")
                        .and_then(Json::as_str)
                        .unwrap_or("rejected")
                        .to_owned();
                    verdicts.push(Verdict::Rejected {
                        all_ids: doc.all_ids(),
                        doc_id: doc.doc_id,
                        attempts: doc.attempts,
                        reason,
                    });
                }
                None => {
                    verdicts.push(Verdict::Rejected {
                        all_ids: doc.all_ids(),
                        doc_id: doc.doc_id,
                        attempts: doc.attempts,
                        reason: "batch crdt updates response omitted note".to_owned(),
                    });
                }
            }
        }

        let settled = self
            .db
            .call(move |conn| {
                let now = now_ms();
                let tx = nested_tx::begin(conn).map_err(storage_failed)?;
                let mut accepted_rows = 0usize;
                let mut rejected_rows = 0usize;
                let mut settled_docs = Vec::new();
                let mut stored_docs = Vec::new();
                let mut deferred = Vec::new();
                let mut retry_hints = Vec::new();

                for verdict in verdicts {
                    match verdict {
                        Verdict::Accepted { doc_id, acked_ids } => {
                            if acked_ids.is_empty() {
                                deferred.push(doc_id);
                                continue;
                            }
                            outbox::ack(&tx, &acked_ids)?;
                            body_state::record(&tx, &doc_id, PushEvent::Sent, sent_at)?;
                            body_state::record(&tx, &doc_id, PushEvent::Confirmed, now)?;
                            accepted_rows += acked_ids.len();
                            settled_docs.push(doc_id.clone());
                            stored_docs.push(doc_id);
                        }
                        Verdict::Rejected {
                            doc_id,
                            all_ids,
                            attempts,
                            reason,
                        } => {
                            let at = retry_at(now, attempts);
                            outbox::defer(&tx, &all_ids, &reason, Some(at))?;
                            body_state::record(&tx, &doc_id, PushEvent::Sent, sent_at)?;
                            body_state::record(&tx, &doc_id, PushEvent::Failed, now)?;
                            rejected_rows += all_ids.len();
                            settled_docs.push(doc_id.clone());
                            deferred.push(doc_id.clone());
                            retry_hints.push((doc_id, at - now));
                        }
                    }
                }

                tx.commit().map_err(storage_failed)?;
                Ok(SettledUpdateBatch {
                    accepted_rows,
                    rejected_rows,
                    settled_docs,
                    stored_docs,
                    deferred,
                    retry_hints,
                })
            })
            .await?;

        report.accepted += settled.accepted_rows;
        report.crdt_updates += settled.accepted_rows;
        report.rejected += settled.rejected_rows;
        let now = now_ms();
        for doc_id in &settled.settled_docs {
            self.flush_started(doc_id);
        }
        for doc_id in &settled.stored_docs {
            self.request_snapshot(doc_id, now);
        }
        deferred_docs.extend(settled.deferred);
        for (doc_id, delay_ms) in settled.retry_hints {
            self.flush_retry_in(&doc_id, delay_ms);
        }
        Ok(())
    }

    pub(super) async fn defer_update_batch_docs(
        &self,
        docs: &[PreparedUpdateDoc],
        sent_at: i64,
        reason: &str,
        deferred_docs: &mut Vec<String>,
        report: &mut PushReport,
    ) -> Result<(), PushError> {
        let items: Vec<(String, Vec<i64>, i64)> = docs
            .iter()
            .map(|d| (d.doc_id.clone(), d.all_ids(), d.attempts))
            .collect();
        let reason = reason.to_owned();
        let rejected: usize = items.iter().map(|(_, ids, _)| ids.len()).sum();
        let hints = self
            .db
            .call(move |conn| {
                let now = now_ms();
                let tx = nested_tx::begin(conn).map_err(storage_failed)?;
                let mut hints = Vec::with_capacity(items.len());
                for (doc_id, ids, attempts) in &items {
                    let at = retry_at(now, *attempts);
                    outbox::defer(&tx, ids, &reason, Some(at))?;
                    body_state::record(&tx, doc_id, PushEvent::Sent, sent_at)?;
                    body_state::record(&tx, doc_id, PushEvent::Failed, now)?;
                    hints.push((doc_id.clone(), at - now));
                }
                tx.commit().map_err(storage_failed)?;
                Ok(hints)
            })
            .await?;
        report.rejected += rejected;
        for (doc_id, delay_ms) in hints {
            deferred_docs.push(doc_id.clone());
            self.flush_retry_in(&doc_id, delay_ms);
        }
        Ok(())
    }

    pub(super) async fn mark_update_batch_failed(&self, docs: &[PreparedUpdateDoc], sent_at: i64) {
        let ids: Vec<String> = docs.iter().map(|d| d.doc_id.clone()).collect();
        let result = self
            .db
            .call(move |conn| {
                let now = now_ms();
                let tx = nested_tx::begin(conn).map_err(storage_failed)?;
                for doc_id in &ids {
                    body_state::record(&tx, doc_id, PushEvent::Sent, sent_at)?;
                    body_state::record(&tx, doc_id, PushEvent::Failed, now)?;
                }
                tx.commit().map_err(storage_failed)
            })
            .await;
        if let Err(error) = result {
            eprintln!("memry-core: recording failed batch crdt updates push: {error:?}");
        }
    }
}

fn seal_one_doc(
    sealer: &dyn super::PushSealer,
    doc: ClaimedUpdateDoc,
    merge: bool,
) -> SealDocOutcome {
    let runs = flush::runs(&doc.doc_id, doc.unsealed, merge);
    let all_ids: Vec<i64> = runs.iter().flat_map(|r| r.ids.iter().copied()).collect();
    let mut runs_ids = Vec::with_capacity(runs.len());
    let mut encoded_updates = Vec::with_capacity(runs.len());
    let mut total_chars = 0usize;

    for run in runs {
        match sealer.seal_crdt_update(&doc.doc_id, &run.update) {
            Ok(packed) => {
                let encoded = BASE64.encode(packed);
                if encoded.len() > MAX_UPDATE_PAYLOAD_CHARS {
                    return SealDocOutcome::Oversized { doc_id: doc.doc_id };
                }
                total_chars += encoded.len();
                encoded_updates.push(encoded);
                runs_ids.push(run.ids);
            }
            Err(EnvelopeError::ItemTooLarge { .. }) => {
                return SealDocOutcome::Oversized { doc_id: doc.doc_id };
            }
            Err(error) => {
                return SealDocOutcome::SealFailed {
                    doc_id: doc.doc_id,
                    all_ids,
                    attempts: doc.attempts,
                    reason: error.to_string(),
                };
            }
        }
    }

    SealDocOutcome::Ready(PreparedUpdateDoc {
        doc_id: doc.doc_id,
        attempts: doc.attempts,
        runs_ids,
        encoded_updates,
        total_chars,
    })
}
