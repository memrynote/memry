//! The bodies pass's parallelism: bounded streaming probe chunks (`conc = 4`
//! when elevated, `1` when steady), batched snapshot downloads, and 100-doc
//! batched SQLite commits, with one shared 429 cooldown across all workers.
//!
//! Each chunk of up to [`PROBE_CHUNK`] (100) documents is probed, its due
//! snapshots fetched in batches of 50 (`POST /sync/crdt/snapshots/batch`, with
//! 404 fallback), decrypted in parallel, and committed with its cursors and
//! `body_debt` updates in ONE `nested_tx::begin` transaction before the worker
//! moves to the next chunk. Peak probe memory stays bounded to at most
//! `BODY_CONCURRENCY_ELEVATED` chunks (~32 MiB) even on desktop's full-vault
//! first sync (`FirstSyncLimits::ALL`).

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use tokio::task::JoinSet;

use crate::seams::diagnostics::CoreDiagnostic;
use crate::storage::{Db, nested_tx};
use crate::sync::body_debt;
use crate::sync::body_pull::{
    BodyPull, BodyPullError, BodyPullReport, ChunkOptions, MAX_RATE_LIMIT_PAUSES, PROBE_CHUNK,
    Probed, SharedRateLimit,
};
use crate::sync::diagnostics::RunDiagnostics;
use crate::sync::first_sync_store::{
    owe_live_documents, read_meta, recent_document_ids, write_meta,
};
use crate::sync::note_body_feed;

use super::{
    FirstSync, FirstSyncError, FirstSyncPhase, FirstSyncProgress, FirstSyncReport,
    META_FIRST_SYNC_BODY_PACKS, ProgressSink, now_ms, read_body_counts, sqlite_failed,
};

/// Documents/chunks the bodies pass runs in flight at once while a bootstrap
/// session elevates the run (`crdt_pull` 3000/min, `crdt_batch_pull` 150/min).
pub const BODY_CONCURRENCY_ELEVATED: usize = 4;

/// Steady state: one stream stays well under the unelevated ceilings.
pub const BODY_CONCURRENCY_STEADY: usize = 1;

impl FirstSync {
    /// Bodies from packs, once (`pack_bootstrap/bodies.rs`). Answers whether
    /// the phase settled or owed every live document, which makes the debts
    /// the bodies pass's work list.
    pub(super) async fn body_packs_pass(
        &self,
        report: &mut FirstSyncReport,
    ) -> Result<bool, FirstSyncError> {
        if let Some(text) = self
            .db
            .call(|conn| read_meta(conn, META_FIRST_SYNC_BODY_PACKS))
            .await?
        {
            if let Some(packs) = &self.packs {
                report
                    .body_packs
                    .fallback_reasons
                    .extend(packs.remove_spill().await);
            }
            let settled = text == "1";
            if settled {
                self.db
                    .call(|conn| {
                        let txn = nested_tx::begin(conn).map_err(sqlite_failed)?;
                        note_body_feed::owe_held_bodies(&txn)?;
                        txn.commit().map_err(sqlite_failed)
                    })
                    .await?;
            }
            return Ok(settled);
        }
        let Some(packs) = &self.packs else {
            return Ok(false);
        };
        let (live, _) = read_body_counts(&self.db).await?;
        self.progress.progress(FirstSyncProgress {
            phase: FirstSyncPhase::Bodies,
            completed: 0,
            total: Some(live),
        });
        self.progress.packs(None);
        report.body_packs = packs.run_bodies(now_ms() / 1_000).await?;
        self.progress.packs(Some(&report.body_packs));
        if !report.body_packs.ran {
            self.db
                .call(|conn| write_meta(conn, META_FIRST_SYNC_BODY_PACKS, "0"))
                .await?;
        }
        Ok(report.body_packs.ran)
    }

    /// Pass three: bodies for the recent window (or whole vault on desktop).
    pub(super) async fn bodies_pass(
        &self,
        window_start: i64,
        body_packs_used: bool,
        report: &mut FirstSyncReport,
    ) -> Result<(), FirstSyncError> {
        let limit = self.limits.recent_body_limit;
        let window = self
            .db
            .read(move |conn| recent_document_ids(conn, window_start, limit))
            .await?;
        let window = if body_packs_used {
            self.db
                .read(move |conn| {
                    let mut owed = Vec::new();
                    for doc_id in window {
                        if body_debt::is_owed(conn, &doc_id)? {
                            owed.push(doc_id);
                        }
                    }
                    Ok(owed)
                })
                .await?
        } else {
            self.db.call(|conn| owe_live_documents(conn)).await?;
            window
        };

        let elevated = match &self.bootstrap {
            Some(bootstrap) => bootstrap.renew_if_due(now_ms() / 1_000).await,
            None => false,
        };
        let (live, owed) = super::progress::read_body_counts_pooled(&self.db).await?;
        let done = live.saturating_sub(owed);
        let pulled = pull_parallel(
            &self.bodies,
            &self.db,
            window,
            elevated,
            (done, live),
            &self.progress,
            &self.diagnostics,
        )
        .await?;
        report.bodies.absorb(pulled);
        Ok(())
    }
}

/// Streams `window` in bounded [`PROBE_CHUNK`] chunks, up to
/// [`BODY_CONCURRENCY_ELEVATED`] in flight when elevated (`1` steady).
async fn pull_parallel(
    bodies: &Arc<BodyPull>,
    db: &Db,
    window: Vec<String>,
    elevated: bool,
    (done, live): (u64, u64),
    progress: &Arc<dyn ProgressSink>,
    diagnostics: &Arc<RunDiagnostics>,
) -> Result<BodyPullReport, BodyPullError> {
    let mut report = BodyPullReport::default();
    let rate_limit = Arc::new(SharedRateLimit::new(
        MAX_RATE_LIMIT_PAUSES,
        Arc::clone(bodies.http()),
    ));
    let total_docs = window.len();
    let total = live.max(done + total_docs as u64);

    if window.is_empty() {
        diagnostics.emit(CoreDiagnostic::BodyPassStarted {
            elevated,
            concurrency: 0,
            documents: 0,
            up_to_date: Some(0),
        });
        return Ok(report);
    }

    let max_conc = if elevated {
        BODY_CONCURRENCY_ELEVATED
    } else {
        BODY_CONCURRENCY_STEADY
    };

    // Single-chunk vault (<= 100 docs): probe first so `BodyPassStarted` carries
    // exact `up_to_date: Some(current)` and progress resumes at `done + current`.
    if total_docs <= PROBE_CHUNK {
        let (probed, _) = bodies
            .probe_shared(&window, &mut report.requests, &rate_limit)
            .await?;
        let current_count = window
            .iter()
            .filter(|id| probed.get(*id).is_some_and(|p| p.current))
            .count();
        let pending_count = total_docs - current_count;
        let workers = max_conc.min(pending_count);
        diagnostics.emit(CoreDiagnostic::BodyPassStarted {
            elevated,
            concurrency: u32::try_from(workers).unwrap_or(u32::MAX),
            documents: u32::try_from(total_docs).unwrap_or(u32::MAX),
            up_to_date: Some(u32::try_from(current_count).unwrap_or(u32::MAX)),
        });
        let tracker = Arc::new(ProgressTracker::new(
            done + current_count as u64,
            total,
            Arc::clone(progress),
        ));
        if current_count > 0 {
            tracker.emit_current();
        }
        let part = run_one_chunk(
            bodies,
            db,
            &window,
            Some(probed),
            elevated,
            &rate_limit,
            &tracker,
            current_count,
        )
        .await?;
        report.absorb(part);
        return Ok(report);
    }

    // Multi-chunk streaming: at most `workers` chunks (<= 4 × 100 docs) are
    // probed and held in memory at any instant.
    let chunks: VecDeque<Vec<String>> =
        window.chunks(PROBE_CHUNK).map(<[String]>::to_vec).collect();
    let workers = max_conc.min(chunks.len());
    diagnostics.emit(CoreDiagnostic::BodyPassStarted {
        elevated,
        concurrency: u32::try_from(workers).unwrap_or(u32::MAX),
        documents: u32::try_from(total_docs).unwrap_or(u32::MAX),
        up_to_date: None,
    });

    let queue = Arc::new(Mutex::new(chunks));
    let tracker = Arc::new(ProgressTracker::new(done, total, Arc::clone(progress)));
    if done > 0 {
        tracker.emit_current();
    }

    let mut running = JoinSet::new();
    for _ in 0..workers {
        let bodies = Arc::clone(bodies);
        let db = db.clone();
        let queue = Arc::clone(&queue);
        let rate_limit = Arc::clone(&rate_limit);
        let tracker = Arc::clone(&tracker);
        running.spawn(async move {
            let mut part = BodyPullReport::default();
            loop {
                let next = queue
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .pop_front();
                let Some(chunk) = next else { break };
                let chunk_part =
                    run_one_chunk(&bodies, &db, &chunk, None, false, &rate_limit, &tracker, 0)
                        .await?;
                part.absorb(chunk_part);
            }
            Ok::<_, BodyPullError>(part)
        });
    }

    while let Some(joined) = running.join_next().await {
        match joined {
            Ok(Ok(part)) => report.absorb(part),
            Ok(Err(error)) => return Err(error),
            Err(join) if join.is_panic() => std::panic::resume_unwind(join.into_panic()),
            Err(_) => {}
        }
    }
    Ok(report)
}

#[allow(clippy::too_many_arguments)]
async fn run_one_chunk(
    bodies: &Arc<BodyPull>,
    db: &Db,
    chunk: &[String],
    pre_probed: Option<HashMap<String, Probed>>,
    single_chunk_elevated: bool,
    rate_limit: &Arc<SharedRateLimit>,
    tracker: &Arc<ProgressTracker>,
    already_counted: usize,
) -> Result<BodyPullReport, BodyPullError> {
    let mut report = BodyPullReport::default();
    let probed = match pre_probed {
        Some(probed) => probed,
        None => {
            bodies
                .probe_shared(chunk, &mut report.requests, rate_limit)
                .await?
                .0
        }
    };

    let outcome = bodies
        .pull_probed_chunk(
            chunk,
            probed,
            rate_limit,
            ChunkOptions {
                settle_debts: true,
                parallel_snapshot_batches: single_chunk_elevated,
                request_budget: None,
            },
            0,
        )
        .await?;

    let committed_done = outcome
        .report
        .documents
        .saturating_sub(outcome.extra_pages.len())
        .saturating_sub(already_counted);
    report.absorb(outcome.report);
    if committed_done > 0 {
        tracker.advance(committed_done as u64);
    }

    // Finish any documents that need additional pages (`hasMore` or revision change).
    for doc_id in outcome.extra_pages {
        let part = pull_doc_with_retry(bodies, db, &doc_id, None, rate_limit).await?;
        report.absorb(BodyPullReport {
            documents: 0,
            ..part
        });
        tracker.advance(1);
    }

    // Fallback path when probe failed/untrusted (old server or refused probe).
    if !outcome.fallback.is_empty() {
        let fb_workers = if single_chunk_elevated {
            BODY_CONCURRENCY_ELEVATED.min(outcome.fallback.len())
        } else {
            1
        };
        if fb_workers <= 1 {
            for (doc_id, probed) in outcome.fallback {
                let part = pull_doc_with_retry(bodies, db, &doc_id, probed, rate_limit).await?;
                report.absorb(part);
                tracker.advance(1);
            }
        } else {
            let fb_queue = Arc::new(Mutex::new(VecDeque::from(outcome.fallback)));
            let mut set = JoinSet::new();
            for _ in 0..fb_workers {
                let bodies = Arc::clone(bodies);
                let db = db.clone();
                let fb_queue = Arc::clone(&fb_queue);
                let rate_limit = Arc::clone(rate_limit);
                let tracker = Arc::clone(tracker);
                set.spawn(async move {
                    let mut worker_report = BodyPullReport::default();
                    loop {
                        let next = fb_queue
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner())
                            .pop_front();
                        let Some((doc_id, probed)) = next else { break };
                        let part =
                            pull_doc_with_retry(&bodies, &db, &doc_id, probed, &rate_limit).await?;
                        worker_report.absorb(part);
                        tracker.advance(1);
                    }
                    Ok::<_, BodyPullError>(worker_report)
                });
            }
            while let Some(joined) = set.join_next().await {
                match joined {
                    Ok(Ok(part)) => report.absorb(part),
                    Ok(Err(error)) => return Err(error),
                    Err(join) if join.is_panic() => std::panic::resume_unwind(join.into_panic()),
                    Err(_) => {}
                }
            }
        }
    }

    Ok(report)
}

async fn pull_doc_with_retry(
    bodies: &Arc<BodyPull>,
    db: &Db,
    doc_id: &str,
    mut probed: Option<Probed>,
    rate_limit: &SharedRateLimit,
) -> Result<BodyPullReport, BodyPullError> {
    loop {
        rate_limit.wait_if_paused().await;
        match bodies.pull_with(doc_id, probed.take()).await {
            Ok(part) => {
                if part.requests > 0 {
                    rate_limit.answered();
                }
                let outcome = part.clone();
                let settled = doc_id.to_owned();
                db.call(move |conn| body_debt::after_pull(conn, &settled, &outcome))
                    .await?;
                if part.merged() && part.baselines + part.updates == 0 {
                    bodies.tell_observers_of(vec![doc_id.to_owned()]).await;
                }
                return Ok(part);
            }
            Err(BodyPullError::Api { source }) if rate_limit.record_429(&source) => continue,
            Err(error) => return Err(error),
        }
    }
}

/// Monotonic progress reporter shared across concurrent chunk workers.
struct ProgressTracker {
    completed: Mutex<u64>,
    total: u64,
    progress: Arc<dyn ProgressSink>,
}

impl ProgressTracker {
    fn new(completed: u64, total: u64, progress: Arc<dyn ProgressSink>) -> Self {
        Self {
            completed: Mutex::new(completed),
            total,
            progress,
        }
    }

    fn emit_current(&self) {
        let completed = *self
            .completed
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        self.progress.progress(FirstSyncProgress {
            phase: FirstSyncPhase::Bodies,
            completed: completed.min(self.total),
            total: Some(self.total),
        });
    }

    fn advance(&self, delta: u64) {
        let mut completed = self
            .completed
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *completed += delta;
        self.progress.progress(FirstSyncProgress {
            phase: FirstSyncPhase::Bodies,
            completed: (*completed).min(self.total),
            total: Some(self.total),
        });
    }
}
