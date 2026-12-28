//! Chunked body pull: probes up to 100 documents, batch-fetches any due
//! snapshots (`POST /sync/crdt/snapshots/batch`, 50/req), opens snapshots &
//! updates in parallel on `spawn_blocking`, and commits all verified bodies +
//! cursors + `body_debt` updates inside ONE `nested_tx::begin` transaction.

use std::collections::HashMap;
use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;

use crate::seams::diagnostics::{DiagnosticItemType, UnopenedCause};
use crate::sync::crdt_wire::{SnapshotMeta, UpdateEntry};
use crate::sync::crypto_batch;

use super::log_writes::{DocCommit, StagedBaseline};
use super::probe::ProbeAnswer;
use super::snapshot_batch::{FetchedSnapshot, SNAPSHOT_BATCH_LIMIT};
use super::{BodyPull, BodyPullError, BodyPullReport, PackedUpdate, Probed, SharedRateLimit};

/// Options controlling a chunk pull across `first_sync::body_pass` and `body_step`.
pub(in crate::sync) struct ChunkOptions {
    /// Settle/owe `body_debt` inside the same SQLite transaction as the body writes.
    pub(in crate::sync) settle_debts: bool,
    /// When a single chunk has > 50 snapshots and no sibling chunk workers are
    /// running, fetch the 50-note snapshot batches concurrently.
    pub(in crate::sync) parallel_snapshot_batches: bool,
    /// Optional per-pass request cap (`body_step::BODY_REQUEST_BUDGET`).
    pub(in crate::sync) request_budget: Option<usize>,
}

/// Outcome of pulling one probe chunk's trusted documents, plus any documents
/// whose probe failed/untrusted and need the per-document fallback path.
pub(in crate::sync) struct ChunkPullOutcome {
    pub(in crate::sync) report: BodyPullReport,
    /// Documents that had no trusted probe answer (refused probe / old server)
    /// and were not pulled by the batched path.
    pub(in crate::sync) fallback: Vec<(String, Option<Probed>)>,
    /// Documents that committed their first page/baseline here but still need
    /// additional `GET /sync/crdt/updates` pages (`hasMore` or revision change).
    pub(in crate::sync) extra_pages: Vec<String>,
    /// Documents skipped because `request_budget` ran out before fetching them.
    pub(in crate::sync) budget_exhausted: bool,
}

struct TrustedDoc {
    doc_id: String,
    meta: Option<SnapshotMeta>,
    answer: ProbeAnswer,
    needs_baseline: bool,
}

struct StagedDoc {
    doc_id: String,
    epoch: crate::crdt::epoch::Epoch,
    initial_cursor: Option<i64>,
    effective_cursor: i64,
    baseline: Option<StagedBaseline>,
    updates_to_open: Vec<UpdateEntry>,
    has_more: bool,
    needs_extra_pages: bool,
    report: BodyPullReport,
}

impl BodyPull {
    /// Executes the batched fast path for a single chunk (`<= 100` docs) using
    /// `probed` answers:
    /// 1. Batch-fetches due snapshots via `POST /sync/crdt/snapshots/batch`.
    /// 2. Opens all updates from reusable probe pages in parallel.
    /// 3. Commits every trusted/current document + cursor + `body_debt` inside
    ///    ONE `nested_tx::begin` SQLite transaction.
    /// 4. Notifies observers once for all documents whose state changed.
    pub(in crate::sync) async fn pull_probed_chunk(
        &self,
        chunk: &[String],
        mut probed: HashMap<String, Probed>,
        rate_limit: &SharedRateLimit,
        opts: ChunkOptions,
        requests_used: usize,
    ) -> Result<ChunkPullOutcome, BodyPullError> {
        let mut total = BodyPullReport::default();
        let mut current_commits: Vec<DocCommit> = Vec::new();
        let mut trusted_docs: Vec<TrustedDoc> = Vec::new();
        let mut fallback: Vec<(String, Option<Probed>)> = Vec::new();

        for doc_id in chunk {
            let entry = probed.remove(doc_id);
            match entry {
                Some(Probed {
                    current: true,
                    answer: Some(answer),
                    ..
                }) => {
                    let doc_report = BodyPullReport {
                        documents: 1,
                        ..BodyPullReport::default()
                    };
                    current_commits.push(DocCommit {
                        doc_id: doc_id.clone(),
                        epoch: answer.epoch,
                        cursor: answer.stored_cursor,
                        baseline: None,
                        updates: Vec::new(),
                        mark_empty_cursor: false,
                        needs_extra_pages: false,
                        outcome: doc_report,
                    });
                }
                Some(Probed {
                    meta,
                    current: false,
                    answer: Some(answer),
                }) => {
                    let needs_baseline = meta.as_ref().is_some_and(|m| {
                        answer.held_revision.as_deref() != Some(m.revision.as_str())
                    });
                    trusted_docs.push(TrustedDoc {
                        doc_id: doc_id.clone(),
                        meta,
                        answer,
                        needs_baseline,
                    });
                }
                other => {
                    fallback.push((doc_id.clone(), other));
                }
            }
        }

        // Step 1: Fetch all due snapshots in batches of 50.
        let baseline_ids: Vec<String> = trusted_docs
            .iter()
            .filter(|d| d.needs_baseline)
            .map(|d| d.doc_id.clone())
            .collect();

        let remaining_budget = opts
            .request_budget
            .map(|cap| cap.saturating_sub(requests_used));

        let mut fetched_snapshots = if baseline_ids.is_empty() {
            HashMap::new()
        } else if opts.parallel_snapshot_batches
            && baseline_ids.len() > SNAPSHOT_BATCH_LIMIT
            && remaining_budget.is_none()
        {
            self.fetch_snapshot_chunks_parallel(&baseline_ids, &mut total.requests, rate_limit)
                .await?
        } else {
            self.fetch_snapshots_batch(
                &baseline_ids,
                &mut total.requests,
                rate_limit,
                remaining_budget,
            )
            .await?
        };

        // Step 2: Assemble staged documents and gather all updates to decrypt in parallel.
        let mut staged: Vec<StagedDoc> = Vec::with_capacity(trusted_docs.len());
        let mut budget_exhausted = false;

        for doc in trusted_docs {
            let mut doc_report = BodyPullReport {
                documents: 1,
                ..BodyPullReport::default()
            };
            let initial_cursor = doc.answer.stored_cursor;
            let mut effective_cursor = initial_cursor.unwrap_or(0);
            let mut baseline = None;
            let mut held_probe_revision = !doc.needs_baseline;

            if doc.needs_baseline {
                let Some(fetched) = fetched_snapshots.remove(&doc.doc_id) else {
                    // Request budget stopped before fetching this snapshot.
                    budget_exhausted = true;
                    continue;
                };
                match fetched {
                    FetchedSnapshot::Opened {
                        snapshot,
                        sequence_num,
                        revision,
                    } => {
                        // D-REUSE-REVISION (#5311): reuse probe page only when
                        // the fetched baseline still names the revision probe saw.
                        held_probe_revision = doc
                            .meta
                            .as_ref()
                            .is_none_or(|m| revision.as_deref() == Some(m.revision.as_str()));
                        if sequence_num > effective_cursor {
                            effective_cursor = sequence_num;
                        }
                        baseline = Some(StagedBaseline {
                            snapshot,
                            sequence_num,
                            revision,
                        });
                    }
                    FetchedSnapshot::None => {
                        // REVIEW-5311 q6: baseline vanished between probe and fetch.
                        // Drop probe page and pull updates afresh.
                        held_probe_revision = false;
                    }
                    FetchedSnapshot::Corrupt(cause) => {
                        doc_report.stop(&doc.doc_id, DiagnosticItemType::BodySnapshot, cause);
                        staged.push(StagedDoc {
                            doc_id: doc.doc_id,
                            epoch: doc.answer.epoch,
                            initial_cursor,
                            effective_cursor,
                            baseline: None,
                            updates_to_open: Vec::new(),
                            has_more: false,
                            needs_extra_pages: false,
                            report: doc_report,
                        });
                        continue;
                    }
                }
            }

            let can_use_probe = held_probe_revision && doc.answer.since <= effective_cursor;
            let (updates_to_open, has_more, needs_extra_pages) = if can_use_probe {
                (doc.answer.page.updates, doc.answer.page.has_more, false)
            } else {
                (Vec::new(), false, true)
            };

            staged.push(StagedDoc {
                doc_id: doc.doc_id,
                epoch: doc.answer.epoch,
                initial_cursor,
                effective_cursor,
                baseline,
                updates_to_open,
                has_more,
                needs_extra_pages,
                report: doc_report,
            });
        }

        // Step 3: Parallel crypto open across ALL updates of the entire chunk.
        let mut flat_updates: Vec<(usize, String, UpdateEntry)> = Vec::new();
        for (idx, doc) in staged.iter_mut().enumerate() {
            let cursor = doc.effective_cursor;
            for entry in std::mem::take(&mut doc.updates_to_open) {
                if entry.sequence_num <= cursor {
                    doc.report.replays += 1;
                } else {
                    flat_updates.push((idx, doc.doc_id.clone(), entry));
                }
            }
        }

        let opened_flat = if flat_updates.is_empty() {
            Vec::new()
        } else {
            let count = flat_updates.len();
            let cipher = Arc::clone(&self.cipher);
            crypto_batch::map_parallel("opening a body chunk", flat_updates, count, move |part| {
                part.into_iter()
                    .map(|(idx, doc_id, entry)| {
                        let opened = match BASE64.decode(&entry.data) {
                            Err(_) => Err(UnopenedCause::InvalidBase64),
                            Ok(packed) => {
                                let signer = entry.signer_device_id.as_deref();
                                cipher
                                    .open(&PackedUpdate {
                                        doc_id: &doc_id,
                                        signer_device_id: signer,
                                        packed: &packed,
                                    })
                                    .map_err(|error| UnopenedCause::body(error, signer))
                            }
                        };
                        (idx, entry.sequence_num, opened)
                    })
                    .collect()
            })
            .await?
        };

        // Group opened updates per doc, enforcing §7.9 stop-at-gap strictly.
        let mut per_doc_updates: Vec<Vec<(i64, Vec<u8>)>> =
            (0..staged.len()).map(|_| Vec::new()).collect();
        let mut doc_stopped: Vec<bool> = vec![false; staged.len()];
        for (idx, seq, opened) in opened_flat {
            if doc_stopped[idx] {
                continue;
            }
            let doc = &mut staged[idx];
            let last = per_doc_updates[idx]
                .last()
                .map_or(doc.effective_cursor, |(s, _)| *s);
            if seq <= last {
                doc.report.replays += 1;
                continue;
            }
            match opened {
                Ok(bytes) => per_doc_updates[idx].push((seq, bytes)),
                Err(cause) => {
                    doc.report
                        .stop(&doc.doc_id, DiagnosticItemType::BodyUpdate, cause);
                    doc_stopped[idx] = true;
                }
            }
        }

        // Step 4: Build DocCommit list (current docs + staged trusted docs) and commit in ONE tx!
        let current_count = current_commits.len();
        let mut commits: Vec<DocCommit> = Vec::with_capacity(current_count + staged.len());
        commits.extend(current_commits);
        let mut extra_pages: Vec<String> = Vec::new();
        total.documents += current_count;

        for (mut doc, updates) in staged.into_iter().zip(per_doc_updates) {
            let needs_extra =
                doc.needs_extra_pages || (doc.has_more && doc.report.stopped.is_empty());
            if needs_extra {
                extra_pages.push(doc.doc_id.clone());
            }
            let mut final_cursor = doc.effective_cursor;
            if let Some(&(last, _)) = updates.last() {
                final_cursor = last;
                doc.report.updates += updates.len();
                doc.report.advanced_documents.push(doc.doc_id.clone());
            }
            if doc.baseline.is_some() {
                doc.report.baselines += 1;
            }
            // #4315: empty head at cursor 0 records cursor "0".
            let mark_empty_cursor = !needs_extra
                && final_cursor == 0
                && doc.initial_cursor.is_none()
                && doc.report.merged();

            total.documents += 1;
            total.replays += doc.report.replays;
            total.stopped.extend(doc.report.stopped.iter().cloned());
            for (key, count) in &doc.report.causes {
                let entry = total.causes.entry(*key).or_default();
                *entry = entry.saturating_add(*count);
            }
            commits.push(DocCommit {
                doc_id: doc.doc_id,
                epoch: doc.epoch,
                cursor: doc.initial_cursor,
                baseline: doc.baseline,
                updates,
                mark_empty_cursor,
                needs_extra_pages: needs_extra,
                outcome: doc.report,
            });
        }

        let committed = self.commit_chunk(commits, opts.settle_debts).await?;
        let mut notify: Vec<String> = Vec::new();
        for item in committed {
            if item.stale_epoch {
                total.incomplete.push(item.doc_id.clone());
            } else {
                total.baselines += item.baselines;
                total.updates += item.updates;
                if item.updates > 0 {
                    total.advanced_documents.push(item.doc_id.clone());
                }
            }
            if item.notify_observer {
                notify.push(item.doc_id);
            }
        }
        if !notify.is_empty() {
            self.tell_observers_of(notify).await;
        }

        Ok(ChunkPullOutcome {
            report: total,
            fallback,
            extra_pages,
            budget_exhausted,
        })
    }

    async fn fetch_snapshot_chunks_parallel(
        &self,
        baseline_ids: &[String],
        requests: &mut usize,
        rate_limit: &SharedRateLimit,
    ) -> Result<HashMap<String, FetchedSnapshot>, BodyPullError> {
        // A probe chunk is at most 100 docs = 2 snapshot batches of 50.
        let (first, second) = baseline_ids.split_at(SNAPSHOT_BATCH_LIMIT);
        let mut reqs_a = 0usize;
        let mut reqs_b = 0usize;
        let (res_a, res_b) = tokio::join!(
            self.fetch_snapshots_batch(first, &mut reqs_a, rate_limit, None),
            self.fetch_snapshots_batch(second, &mut reqs_b, rate_limit, None),
        );
        *requests += reqs_a + reqs_b;
        let mut out = res_a?;
        out.extend(res_b?);
        Ok(out)
    }
}
