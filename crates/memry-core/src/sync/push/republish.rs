//! Body snapshot republishing before record pushes after an account-key change
//! (`PushCoordinator::republish_bodies`, Electron's `push-coordinator.ts:274-316`).
//!
//! After `agent_records::rebind_verifier` binds a vault to a new account key, a
//! sync reset may have deleted every server copy encrypted under the old key.
//! Any non-delete `note` or `journal` record pushed while
//! `sync.body_republish_pending` is armed — or carrying a per-document
//! `sync.body_republish:<id>` mark from the manifest check — pushes its full
//! CRDT snapshot **before** `POST /sync/push`.
//!
//! If the snapshot fails transiently (5xx, unmerged remote state, rate-limit
//! cooldown) or is rejected/over quota, that record is deferred in the outbox
//! rather than sent without its body, so an interrupted retry or restart
//! converges cleanly without leaving an empty note on the server.

use std::collections::HashMap;
use std::sync::Arc;

use serde_json::Value as Json;

use crate::crdt::Refusal;
use crate::protocol::envelope::SyncOperation;
use crate::storage::nested_tx;
use crate::sync::hardening::body_republish;
use crate::sync::hardening::body_state::{self, PushEvent};
use crate::sync::hardening::manifest;
use crate::sync::outbox::{self, Collapsed};

use super::crdt::{DEFERRED_BACKOFF_MAX_MS, SnapshotFallbackOutcome, storage_failed};
use super::{PendingRecord, PushCoordinator, PushError, PushReport, now_ms, retry_at};

enum DocDecision {
    /// Body snapshot succeeded (or is parked / not applicable); send record.
    Proceed,
    /// Body snapshot did not reach the server; defer record until `until`.
    Defer { reason: String, until: i64 },
}

impl PushCoordinator {
    /// Pushes full CRDT snapshots before `POST /sync/push` for any non-delete
    /// `note` or `journal` record that owes a body republish. Returns only the
    /// items whose records are safe to send now.
    pub(super) async fn republish_bodies(
        &self,
        ready: Vec<(Collapsed, PendingRecord)>,
        report: &mut PushReport,
    ) -> Result<Vec<(Collapsed, PendingRecord)>, PushError> {
        if !ready
            .iter()
            .any(|(_, pending)| body_republish::is_body_item(&pending.row.item_type))
        {
            return Ok(ready);
        }
        let checks: Vec<(String, String, bool, bool)> = ready
            .iter()
            .map(|(_, pending)| {
                let is_body = body_republish::is_body_item(&pending.row.item_type);
                let is_delete = pending.operation == SyncOperation::Delete;
                let binary = is_body && is_binary_file_note(pending);
                (
                    pending.row.item_type.clone(),
                    pending.row.item_id.clone(),
                    is_body && !is_delete && !binary,
                    is_body && (is_delete || binary),
                )
            })
            .collect();
        let (needs_snapshot, stale_marks) = self
            .db
            .call(move |conn| {
                let republish_all = body_republish::is_pending(conn)?;
                let mut needs = Vec::with_capacity(checks.len());
                let mut stale = Vec::new();
                for (item_type, item_id, candidate, clear_if_marked) in checks {
                    if clear_if_marked {
                        if body_republish::is_doc_pending(conn, &item_id)? {
                            stale.push(item_id);
                        }
                        needs.push(false);
                        continue;
                    }
                    if !candidate {
                        needs.push(false);
                        continue;
                    }
                    let doc_pending = body_republish::is_doc_pending(conn, &item_id)?;
                    if !republish_all && !doc_pending {
                        needs.push(false);
                        continue;
                    }
                    if manifest::known_deleted(conn, &item_type, &item_id)? {
                        if doc_pending {
                            stale.push(item_id);
                        }
                        needs.push(false);
                        continue;
                    }
                    needs.push(true);
                }
                Ok((needs, stale))
            })
            .await?;

        if !stale_marks.is_empty() {
            self.db
                .call(move |conn| {
                    let tx = nested_tx::begin(conn).map_err(storage_failed)?;
                    for doc_id in &stale_marks {
                        body_republish::clear_doc(&tx, doc_id)?;
                    }
                    tx.commit().map_err(storage_failed)
                })
                .await?;
        }

        if !needs_snapshot.iter().any(|needed| *needed) {
            return Ok(ready);
        }
        let Some(fallback) = self.snapshot_fallback.as_ref().map(Arc::clone) else {
            return Ok(ready);
        };

        let mut decisions: HashMap<String, DocDecision> = HashMap::new();
        let mut kept: Vec<(Collapsed, PendingRecord)> = Vec::with_capacity(ready.len());
        for ((item, pending), needed) in ready.into_iter().zip(needs_snapshot) {
            if !needed {
                kept.push((item, pending));
                continue;
            }
            let doc_id = pending.row.item_id.clone();
            if !decisions.contains_key(&doc_id) {
                let decision = self
                    .push_republish_snapshot(
                        fallback.as_ref(),
                        &pending.row.item_type,
                        &doc_id,
                        item.row.attempt_count,
                    )
                    .await?;
                decisions.insert(doc_id.clone(), decision);
            }
            match &decisions[&doc_id] {
                DocDecision::Proceed => kept.push((item, pending)),
                DocDecision::Defer { reason, until } => {
                    let ids = item.ids();
                    let reason = reason.clone();
                    let until = *until;
                    report.rejected += 1;
                    self.db
                        .call(move |conn| outbox::defer(conn, &ids, &reason, Some(until)))
                        .await?;
                }
            }
        }
        Ok(kept)
    }

    async fn push_republish_snapshot(
        &self,
        fallback: &dyn super::crdt::SnapshotFallback,
        item_type: &str,
        doc_id: &str,
        attempts: i64,
    ) -> Result<DocDecision, PushError> {
        let outcome = fallback.push_snapshot(doc_id).await?;
        let doc = doc_id.to_owned();
        match outcome {
            SnapshotFallbackOutcome::Pushed => {
                self.db
                    .call(move |conn| {
                        let now = now_ms();
                        let tx = nested_tx::begin(conn).map_err(storage_failed)?;
                        body_state::record(&tx, &doc, PushEvent::Snapshot, now)?;
                        body_republish::clear_doc(&tx, &doc)?;
                        tx.commit().map_err(storage_failed)
                    })
                    .await?;
                Ok(DocDecision::Proceed)
            }
            SnapshotFallbackOutcome::Parked(reason) => {
                if reason == Refusal::TooLarge.reason() {
                    self.tell_too_large(item_type, doc_id).await;
                }
                self.db
                    .call(move |conn| body_republish::clear_doc(conn, &doc))
                    .await?;
                Ok(DocDecision::Proceed)
            }
            SnapshotFallbackOutcome::Purged => {
                let purged = self
                    .db
                    .call(move |conn| {
                        let tx = nested_tx::begin(conn).map_err(storage_failed)?;
                        let gone = outbox::is_document_purged(&tx, &doc)?;
                        if gone {
                            body_republish::clear_doc(&tx, &doc)?;
                        }
                        tx.commit().map_err(storage_failed)?;
                        Ok(gone)
                    })
                    .await?;
                if purged {
                    Ok(DocDecision::Proceed)
                } else {
                    let now = now_ms();
                    let until =
                        retry_at(now, attempts).min(now.saturating_add(DEFERRED_BACKOFF_MAX_MS));
                    Ok(DocDecision::Defer {
                        reason: "stale pull purge after document revive".to_owned(),
                        until,
                    })
                }
            }
            SnapshotFallbackOutcome::Transient(reason) => {
                let now = now_ms();
                let until = retry_at(now, attempts).min(now + DEFERRED_BACKOFF_MAX_MS);
                Ok(DocDecision::Defer { reason, until })
            }
            SnapshotFallbackOutcome::QuotaExceeded(reason)
            | SnapshotFallbackOutcome::Rejected(reason) => {
                let until = retry_at(now_ms(), attempts);
                Ok(DocDecision::Defer { reason, until })
            }
        }
    }
}

/// Non-markdown file notes (PDF, image, audio, video) have no CRDT body.
fn is_binary_file_note(pending: &PendingRecord) -> bool {
    if pending.row.item_type != "note" {
        return false;
    }
    let Some(raw) = pending.row.payload.as_deref() else {
        return false;
    };
    let Ok(parsed) = serde_json::from_str::<Json>(raw) else {
        return false;
    };
    parsed
        .get("fileType")
        .and_then(Json::as_str)
        .is_some_and(|file_type| file_type != "markdown")
}
