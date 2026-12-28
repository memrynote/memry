//! SQLite claim, Yjs encode/seal, and settlement helpers for bulk CRDT
//! snapshot batching (`crdt_batch.rs`).

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use rusqlite::params;
use serde_json::{Value as Json, json};
use yrs::updates::decoder::Decode as _;
use yrs::{Doc, Options, ReadTxn as _, StateVector, Transact as _, Update};

use crate::api::errors::StorageError;
use crate::crdt::Refusal;
use crate::crdt::epoch::{self, Epoch};
use crate::crdt::registry::OFFSET_KIND;
use crate::crdt::snapshots::{CRDT_SNAPSHOT_NOT_COVERED, PushedSnapshot, store_pushed_snapshot};
use crate::crdt::update_log::Namespace;
use crate::protocol::account::MAX_UPDATE_BYTES;
use crate::protocol::envelope::EnvelopeError;
use crate::storage::nested_tx;
use crate::sync::body_debt;
use crate::sync::crypto_batch::off_runtime;
use crate::sync::hardening::body_state::{self, PushEvent};
use crate::sync::outbox::{self, OutboxRow};

use super::crdt::{DEFERRED_BACKOFF_MAX_MS, storage_failed};
use super::{PushCoordinator, PushError, PushReport, now_ms, retry_at};

pub(super) struct ClaimedDoc {
    pub(super) doc_id: String,
    pub(super) outbox_ids: Vec<i64>,
    pub(super) attempts: i64,
    pub(super) epoch: Epoch,
    pub(super) local_blobs: Vec<Vec<u8>>,
    pub(super) outbox_updates: Vec<Vec<u8>>,
}

pub(super) struct PreparedDoc {
    pub(super) doc_id: String,
    pub(super) outbox_ids: Vec<i64>,
    pub(super) attempts: i64,
    pub(super) epoch: Epoch,
    pub(super) state: Vec<u8>,
    pub(super) payload: Json,
    pub(super) encoded_chars: usize,
}

enum EncodeOutcome {
    Ready(Box<PreparedDoc>),
    TooLarge {
        doc_id: String,
        outbox_ids: Vec<i64>,
    },
    Fallback {
        doc_id: String,
    },
    SealFailed {
        doc_id: String,
        outbox_ids: Vec<i64>,
        attempts: i64,
        reason: String,
    },
}

struct SettledBatch {
    accepted_rows: usize,
    rejected_rows: usize,
    settled_docs: Vec<String>,
    deferred: Vec<String>,
    fallback: Vec<String>,
    retry_hints: Vec<(String, i64)>,
}

impl PushCoordinator {
    pub(super) async fn claim_fresh_for_batch(
        &self,
        max_docs: usize,
        skip: &mut Vec<String>,
    ) -> Result<Vec<ClaimedDoc>, PushError> {
        let pacing = self.crdt_flush.clone();
        let mut skip_owned = std::mem::take(skip);
        let claimed = self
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
                let docs = outbox::claim_fresh_crdt_docs(&tx, now_ms(), max_docs, &skip_owned)?;
                if docs.is_empty() {
                    tx.commit().map_err(storage_failed)?;
                    return Ok(Vec::new());
                }

                let local_ids: Vec<String> = docs
                    .iter()
                    .map(|(doc_id, _)| Namespace::Local.row_id(doc_id))
                    .collect();
                let local_json =
                    serde_json::to_string(&local_ids).map_err(|error| StorageError::Failed {
                        what: format!("encode local doc ids: {error}"),
                    })?;

                let mut blobs_by_local: HashMap<String, Vec<Vec<u8>>> =
                    HashMap::with_capacity(docs.len());
                {
                    let mut snap_stmt = tx
                        .prepare_cached(
                            "SELECT doc_id, snapshot FROM yjs_snapshots
                              WHERE doc_id IN (SELECT value FROM json_each(?1))",
                        )
                        .map_err(storage_failed)?;
                    let snaps = snap_stmt
                        .query_map(params![local_json], |row| {
                            Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))
                        })
                        .map_err(storage_failed)?;
                    for row in snaps {
                        let (local_id, blob) = row.map_err(storage_failed)?;
                        blobs_by_local.entry(local_id).or_default().push(blob);
                    }
                }
                {
                    let mut upd_stmt = tx
                        .prepare_cached(
                            "SELECT doc_id, update_blob FROM yjs_updates
                              WHERE doc_id IN (SELECT value FROM json_each(?1))
                              ORDER BY doc_id, seq ASC",
                        )
                        .map_err(storage_failed)?;
                    let upds = upd_stmt
                        .query_map(params![local_json], |row| {
                            Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))
                        })
                        .map_err(storage_failed)?;
                    for row in upds {
                        let (local_id, blob) = row.map_err(storage_failed)?;
                        blobs_by_local.entry(local_id).or_default().push(blob);
                    }
                }

                let mut out = Vec::with_capacity(docs.len());
                for (doc_id, rows) in docs {
                    let epoch =
                        epoch::capture(&tx, &doc_id).map_err(|error| StorageError::Failed {
                            what: error.to_string(),
                        })?;
                    let attempts = rows.iter().map(|r| r.attempt_count).max().unwrap_or(0);
                    let mut outbox_ids = Vec::with_capacity(rows.len());
                    let mut outbox_updates = Vec::with_capacity(rows.len());
                    for OutboxRow { id, payload, .. } in rows {
                        if let Some(bytes) = payload {
                            outbox_ids.push(id);
                            outbox_updates.push(bytes);
                        }
                    }
                    let local_key = Namespace::Local.row_id(&doc_id);
                    let local_blobs = blobs_by_local.remove(&local_key).unwrap_or_default();
                    out.push(ClaimedDoc {
                        doc_id,
                        outbox_ids,
                        attempts,
                        epoch,
                        local_blobs,
                        outbox_updates,
                    });
                }
                tx.commit().map_err(storage_failed)?;
                Ok(out)
            })
            .await?;
        Ok(claimed)
    }

    pub(super) async fn encode_and_seal_batch(
        &self,
        claimed: Vec<ClaimedDoc>,
        deferred_docs: &mut Vec<String>,
        fallback_docs: &mut HashSet<String>,
        report: &mut PushReport,
    ) -> Result<Vec<PreparedDoc>, PushError> {
        let sealer = Arc::clone(&self.sealer);
        let outcomes = off_runtime("encoding and sealing crdt snapshot batch", move || {
            claimed
                .into_iter()
                .map(|doc| encode_one(sealer.as_ref(), doc))
                .collect::<Vec<_>>()
        })
        .await?;

        let mut ready = Vec::with_capacity(outcomes.len());
        let mut to_park: Vec<(String, Vec<i64>)> = Vec::new();
        let mut to_defer: Vec<(String, Vec<i64>, i64, String)> = Vec::new();
        for outcome in outcomes {
            match outcome {
                EncodeOutcome::Ready(doc) => ready.push(*doc),
                EncodeOutcome::TooLarge { doc_id, outbox_ids } => {
                    to_park.push((doc_id, outbox_ids));
                }
                EncodeOutcome::Fallback { doc_id } => {
                    fallback_docs.insert(doc_id);
                }
                EncodeOutcome::SealFailed {
                    doc_id,
                    outbox_ids,
                    attempts,
                    reason,
                } => {
                    to_defer.push((doc_id, outbox_ids, attempts, reason));
                }
            }
        }

        if !to_park.is_empty() || !to_defer.is_empty() {
            let too_large_ids: Vec<String> = to_park.iter().map(|(id, _)| id.clone()).collect();
            let defer_docs_out: Vec<String> = to_park
                .iter()
                .map(|(id, _)| id.clone())
                .chain(to_defer.iter().map(|(id, _, _, _)| id.clone()))
                .collect();
            let rejected_rows: usize = to_park
                .iter()
                .map(|(_, ids)| ids.len())
                .chain(to_defer.iter().map(|(_, ids, _, _)| ids.len()))
                .sum();
            let retry_hints = self
                .db
                .call(move |conn| {
                    let now = now_ms();
                    let tx = nested_tx::begin(conn).map_err(storage_failed)?;
                    for (doc_id, ids) in &to_park {
                        outbox::defer(
                            &tx,
                            ids,
                            Refusal::TooLarge.reason(),
                            Some(outbox::PARKED_UNTIL_EDIT),
                        )?;
                        body_state::record(&tx, doc_id, PushEvent::Failed, now)?;
                    }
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
            for doc_id in too_large_ids {
                self.tell_too_large("note", &doc_id).await;
            }
        }

        Ok(ready)
    }

    pub(super) async fn settle_snapshot_batch(
        &self,
        docs: Vec<PreparedDoc>,
        body: &Json,
        deferred_docs: &mut Vec<String>,
        fallback_docs: &mut HashSet<String>,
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
                doc: Box<PreparedDoc>,
                sequence_num: Option<i64>,
                revision: Option<String>,
            },
            NotCovered {
                doc_id: String,
            },
            Rejected {
                doc_id: String,
                outbox_ids: Vec<i64>,
                attempts: i64,
                reason: String,
            },
        }

        let mut verdicts = Vec::with_capacity(docs.len());
        for doc in docs {
            match answers.get(doc.doc_id.as_str()) {
                Some(answer) if answer.get("accepted").and_then(Json::as_bool) == Some(true) => {
                    let sequence_num = answer.get("sequenceNum").and_then(Json::as_i64);
                    let revision = answer
                        .get("revision")
                        .and_then(Json::as_str)
                        .map(str::to_owned);
                    verdicts.push(Verdict::Accepted {
                        doc: Box::new(doc),
                        sequence_num,
                        revision,
                    });
                }
                Some(answer) => {
                    let reason = answer
                        .get("reason")
                        .and_then(Json::as_str)
                        .unwrap_or("rejected")
                        .to_owned();
                    if reason.starts_with(CRDT_SNAPSHOT_NOT_COVERED) {
                        verdicts.push(Verdict::NotCovered { doc_id: doc.doc_id });
                    } else {
                        verdicts.push(Verdict::Rejected {
                            doc_id: doc.doc_id,
                            outbox_ids: doc.outbox_ids,
                            attempts: doc.attempts,
                            reason,
                        });
                    }
                }
                None => {
                    verdicts.push(Verdict::Rejected {
                        doc_id: doc.doc_id,
                        outbox_ids: doc.outbox_ids,
                        attempts: doc.attempts,
                        reason: "batch snapshot response omitted note".to_owned(),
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
                let mut deferred = Vec::new();
                let mut fallback = Vec::new();
                let mut retry_hints = Vec::new();

                for verdict in verdicts {
                    match verdict {
                        Verdict::Accepted {
                            doc,
                            sequence_num,
                            revision,
                        } => {
                            let stored = store_pushed_snapshot(
                                &tx,
                                &doc.doc_id,
                                PushedSnapshot {
                                    epoch: doc.epoch,
                                    state: &doc.state,
                                    answered: sequence_num,
                                    covered_seq: None,
                                    revision: revision.as_deref(),
                                },
                            )?;
                            if stored.is_some() {
                                outbox::ack(&tx, &doc.outbox_ids)?;
                                body_state::record(&tx, &doc.doc_id, PushEvent::Snapshot, now)?;
                                accepted_rows += doc.outbox_ids.len();
                                settled_docs.push(doc.doc_id);
                            } else if !outbox::drop_body_updates_if_purged_in(&tx, &doc.doc_id)? {
                                let at = retry_at(now, doc.attempts)
                                    .min(now.saturating_add(DEFERRED_BACKOFF_MAX_MS));
                                outbox::defer(
                                    &tx,
                                    &doc.outbox_ids,
                                    Refusal::PurgedSinceLoad.reason(),
                                    Some(at),
                                )?;
                                body_state::record(&tx, &doc.doc_id, PushEvent::Failed, now)?;
                                rejected_rows += doc.outbox_ids.len();
                                deferred.push(doc.doc_id.clone());
                                retry_hints.push((doc.doc_id, at - now));
                            }
                        }
                        Verdict::NotCovered { doc_id } => {
                            body_debt::owe(&tx, &doc_id)?;
                            fallback.push(doc_id);
                        }
                        Verdict::Rejected {
                            doc_id,
                            outbox_ids,
                            attempts,
                            reason,
                        } => {
                            let at = retry_at(now, attempts);
                            crate::sync::fresh_body::clear(&tx, &doc_id)?;
                            outbox::defer(&tx, &outbox_ids, &reason, Some(at))?;
                            body_state::record(&tx, &doc_id, PushEvent::Failed, now)?;
                            rejected_rows += outbox_ids.len();
                            settled_docs.push(doc_id.clone());
                            deferred.push(doc_id.clone());
                            retry_hints.push((doc_id, at - now));
                        }
                    }
                }

                tx.commit().map_err(storage_failed)?;
                Ok(SettledBatch {
                    accepted_rows,
                    rejected_rows,
                    settled_docs,
                    deferred,
                    fallback,
                    retry_hints,
                })
            })
            .await?;

        report.accepted += settled.accepted_rows;
        report.crdt_updates += settled.accepted_rows;
        report.rejected += settled.rejected_rows;
        for doc_id in &settled.settled_docs {
            self.flush_started(doc_id);
        }
        deferred_docs.extend(settled.deferred);
        fallback_docs.extend(settled.fallback);
        for (doc_id, delay_ms) in settled.retry_hints {
            self.flush_retry_in(&doc_id, delay_ms);
        }
        Ok(())
    }

    pub(super) async fn defer_batch_docs(
        &self,
        docs: &[PreparedDoc],
        reason: &str,
        cap_transient: bool,
        deferred_docs: &mut Vec<String>,
        report: &mut PushReport,
    ) -> Result<(), PushError> {
        let items: Vec<(String, Vec<i64>, i64)> = docs
            .iter()
            .map(|d| (d.doc_id.clone(), d.outbox_ids.clone(), d.attempts))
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
                    let mut at = retry_at(now, *attempts);
                    if cap_transient {
                        at = at.min(now.saturating_add(DEFERRED_BACKOFF_MAX_MS));
                    }
                    outbox::defer(&tx, ids, &reason, Some(at))?;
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

    pub(super) async fn mark_batch_failed(&self, docs: &[PreparedDoc]) {
        let ids: Vec<String> = docs.iter().map(|d| d.doc_id.clone()).collect();
        let result = self
            .db
            .call(move |conn| {
                let now = now_ms();
                let tx = nested_tx::begin(conn).map_err(storage_failed)?;
                for doc_id in &ids {
                    body_state::record(&tx, doc_id, PushEvent::Failed, now)?;
                }
                tx.commit().map_err(storage_failed)
            })
            .await;
        if let Err(error) = result {
            eprintln!("memry-core: recording failed batch body push: {error:?}");
        }
    }
}

fn encode_one(sealer: &dyn super::PushSealer, doc: ClaimedDoc) -> EncodeOutcome {
    let ydoc = Doc::with_options(Options {
        offset_kind: OFFSET_KIND,
        ..Options::default()
    });
    {
        let mut txn = ydoc.transact_mut();
        for blob in doc.local_blobs.iter().chain(doc.outbox_updates.iter()) {
            let Ok(update) = Update::decode_v1(blob) else {
                return EncodeOutcome::Fallback { doc_id: doc.doc_id };
            };
            if txn.apply_update(update).is_err() {
                return EncodeOutcome::Fallback { doc_id: doc.doc_id };
            }
        }
    }
    let state = {
        let txn = ydoc.transact();
        if txn.state_vector().is_empty() {
            return EncodeOutcome::Fallback { doc_id: doc.doc_id };
        }
        txn.encode_state_as_update_v1(&StateVector::default())
    };
    let packed = match sealer.seal_crdt_update(&doc.doc_id, &state) {
        Ok(packed) => packed,
        Err(EnvelopeError::ItemTooLarge { .. }) => {
            return EncodeOutcome::TooLarge {
                doc_id: doc.doc_id,
                outbox_ids: doc.outbox_ids,
            };
        }
        Err(error) => {
            return EncodeOutcome::SealFailed {
                doc_id: doc.doc_id,
                outbox_ids: doc.outbox_ids,
                attempts: doc.attempts,
                reason: error.to_string(),
            };
        }
    };
    if packed.len() > MAX_UPDATE_BYTES {
        return EncodeOutcome::TooLarge {
            doc_id: doc.doc_id,
            outbox_ids: doc.outbox_ids,
        };
    }
    let encoded = BASE64.encode(&packed);
    let encoded_chars = encoded.len();
    let payload = json!({ "noteId": doc.doc_id, "snapshot": encoded });
    EncodeOutcome::Ready(Box::new(PreparedDoc {
        doc_id: doc.doc_id,
        outbox_ids: doc.outbox_ids,
        attempts: doc.attempts,
        epoch: doc.epoch,
        state,
        payload,
        encoded_chars,
    }))
}
