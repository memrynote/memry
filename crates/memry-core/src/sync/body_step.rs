//! The body step of a pass: the per-note pull of every document owed one
//! ([`super::body_debt`]), within a request budget, and never in the way of
//! the push (chapter 07 §7.17.4, #2297).
//!
//! Uses `POST /sync/crdt/snapshots/batch` (up to 50 snapshots/request, with 404
//! fallback) and 100-doc batched SQLite commits so a 50-note snapshot wake
//! settles in 1–2 requests and 1 transaction instead of 50 sequential GETs and
//! 100 commits.

use std::sync::Arc;

use crate::api::errors::{ApiError, StorageError};
use crate::storage::Db;

use super::body_pull::{
    BodyPull, BodyPullError, BodyPullReport, ChunkOptions, PROBE_CHUNK, Probed, RateLimitPauses,
    SharedRateLimit,
};
use super::{body_debt, body_heal};

/// Requests one pass's body step may send. The first document always runs,
/// so a single large one cannot starve.
pub const BODY_REQUEST_BUDGET: usize = 200;

/// What one pass's body step did.
#[derive(Debug, Default)]
pub struct BodyStep {
    pub pulled: BodyPullReport,
    /// The budget ran out with documents still due, so the next pass has body work at once.
    /// A `429` or a dead network is not this: those wait for their own retry.
    pub more_due: bool,
}

/// Pulls the documents due this pass and settles or re-owes each one.
pub async fn run(db: &Db, body_pull: &BodyPull) -> Result<BodyStep, StorageError> {
    let due = db
        .call(|conn| {
            body_heal::owe_unread_documents(conn)?;
            body_debt::due(conn)
        })
        .await?;
    let mut total = BodyPullReport::default();
    let mut more_due = false;
    // Zero 429 waits: the body step must never hold the pass gate behind a wait.
    let no_wait = SharedRateLimit::new(0, Arc::clone(body_pull.http()));

    'step: for chunk in due.chunks(PROBE_CHUNK) {
        if total.requests >= BODY_REQUEST_BUDGET {
            more_due = true;
            break;
        }
        let mut probed = match body_pull
            .probe(chunk, &mut total.requests, &mut RateLimitPauses::new(0))
            .await
        {
            Ok(probed) => probed,
            Err(BodyPullError::Storage { source }) => return Err(source),
            Err(BodyPullError::Api { .. }) => Default::default(),
        };

        // Fast path when probe returned trusted answers: batch-fetch due
        // snapshots and commit the entire chunk + debts in ONE transaction.
        let has_trusted = probed.values().any(|p| p.answer.is_some());
        if has_trusted {
            match body_pull
                .pull_probed_chunk(
                    chunk,
                    probed,
                    &no_wait,
                    ChunkOptions {
                        settle_debts: true,
                        parallel_snapshot_batches: false,
                        request_budget: Some(BODY_REQUEST_BUDGET),
                    },
                    total.requests,
                )
                .await
            {
                Ok(outcome) => {
                    total.absorb(outcome.report);
                    if outcome.budget_exhausted {
                        more_due = true;
                        break 'step;
                    }
                    for doc_id in outcome.extra_pages {
                        if total.requests >= BODY_REQUEST_BUDGET {
                            more_due = true;
                            break 'step;
                        }
                        if let Step::Ended { .. } =
                            pull_one(db, body_pull, &doc_id, None, &mut total).await?
                        {
                            break 'step;
                        }
                    }
                    for (doc_id, fb_probed) in outcome.fallback {
                        if total.requests >= BODY_REQUEST_BUDGET {
                            more_due = true;
                            break 'step;
                        }
                        if let Step::Ended { .. } =
                            pull_one(db, body_pull, &doc_id, fb_probed, &mut total).await?
                        {
                            break 'step;
                        }
                    }
                    continue 'step;
                }
                Err(BodyPullError::Storage { source }) => return Err(source),
                Err(BodyPullError::Api { source }) if ends_the_step(&source) => break 'step,
                Err(BodyPullError::Api { .. }) => {
                    // Non-fatal batch error (e.g., 400/500): fall back per-doc so
                    // one bad document never poisons its siblings.
                    probed = Default::default();
                }
            }
        }

        for doc_id in chunk {
            if total.requests >= BODY_REQUEST_BUDGET {
                more_due = true;
                break 'step;
            }
            if let Step::Ended { .. } =
                pull_one(db, body_pull, doc_id, probed.remove(doc_id), &mut total).await?
            {
                break 'step;
            }
        }
    }
    Ok(BodyStep {
        pulled: total,
        more_due,
    })
}

/// What one owed document's pull did to the step.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Step {
    /// The debt is settled: the pull reached the server's head.
    Settled,
    /// The document stays owed, backed off or as it was.
    Owed,
    /// A failure every later request would repeat: the step ends here.
    /// `rate_limit_s` is the wait a `429` asked for, at least a second, and
    /// `None` for any other ending.
    Ended { rate_limit_s: Option<u64> },
}

/// One owed document: settled, re-owed, or backed off.
pub(super) async fn pull_one(
    db: &Db,
    body_pull: &BodyPull,
    doc_id: &str,
    probed: Option<Probed>,
    total: &mut BodyPullReport,
) -> Result<Step, StorageError> {
    let doc = doc_id.to_owned();
    match body_pull.pull_with(doc_id, probed).await {
        Ok(pulled) => {
            let merged = pulled.merged();
            let outcome = pulled.clone();
            db.call(move |conn| body_debt::after_pull(conn, &doc, &outcome))
                .await?;
            total.requests += pulled.requests.max(1);
            total.absorb(BodyPullReport {
                requests: 0,
                ..pulled
            });
            Ok(if merged { Step::Settled } else { Step::Owed })
        }
        Err(BodyPullError::Storage { source }) => Err(source),
        Err(BodyPullError::Api { source }) if ends_the_step(&source) => Ok(Step::Ended {
            rate_limit_s: source.rate_limit_wait_s(),
        }),
        Err(BodyPullError::Api { .. }) => {
            db.call(move |conn| body_debt::owe_after_failure(conn, &doc))
                .await?;
            total.requests += 1;
            Ok(Step::Owed)
        }
    }
}

/// A failure every later request of this pass would repeat: a `429`, no
/// network, or a session the server no longer accepts. The documents keep
/// their debts without a backoff; they did not fail.
pub(super) fn ends_the_step(error: &ApiError) -> bool {
    matches!(
        error,
        ApiError::RateLimited { .. }
            | ApiError::Transport { .. }
            | ApiError::Unauthorized { .. }
            | ApiError::DeviceRevoked { .. }
    )
}
