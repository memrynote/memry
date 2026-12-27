//! Envelope opens, signature checks and seals over a page run on
//! `spawn_blocking`, never on a runtime worker (#3534): a 500-record page or a
//! body backlog is CPU work long enough to stall the socket and the timers
//! that share the runtime.

use std::sync::Arc;

use crate::api::errors::StorageError;

/// Minimum batch size before fanning crypto work across multiple blocking
/// workers; smaller pages run on one task with zero fan-out overhead.
pub(crate) const PARALLEL_MIN: usize = 32;

/// Minimum items per blocking worker so concurrent 100-item `/sync/pull`
/// chunks do not oversubscribe the blocking pool with tiny slices while
/// 500-item pages still saturate up to [`MAX_WORKERS`] cores.
pub(crate) const MIN_SLICE_PER_WORKER: usize = 32;

/// Cap concurrent crypto workers per batch so we saturate multi-core decode
/// without oversubscribing the blocking pool alongside other sync tasks.
pub(crate) const MAX_WORKERS: usize = 8;

/// Number of blocking workers for `work_len` items (`1` when `<= PARALLEL_MIN`).
pub(crate) fn worker_count(work_len: usize) -> usize {
    if work_len <= PARALLEL_MIN {
        1
    } else {
        let max = std::thread::available_parallelism()
            .map_or(1, usize::from)
            .min(MAX_WORKERS);
        (work_len / MIN_SLICE_PER_WORKER).clamp(1, max)
    }
}

/// Runs `work` on the blocking pool. A panic inside it is reported as a
/// storage failure naming `what`, so the pass fails visibly.
pub(crate) async fn off_runtime<T: Send + 'static>(
    what: &'static str,
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, StorageError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| StorageError::Failed {
            what: format!("{what} failed: {error}"),
        })
}

/// Maps `items` on the blocking pool, partitioning across up to
/// [`MAX_WORKERS`] tasks when `work_len > PARALLEL_MIN`, preserving exact
/// input ordering.
pub(crate) async fn map_parallel<T, R, F>(
    what: &'static str,
    items: Vec<T>,
    work_len: usize,
    work: F,
) -> Result<Vec<R>, StorageError>
where
    T: Send + 'static,
    R: Send + 'static,
    F: Fn(Vec<T>) -> Vec<R> + Send + Sync + 'static,
{
    if items.is_empty() {
        return Ok(Vec::new());
    }
    let workers = worker_count(work_len);
    if workers <= 1 {
        return off_runtime(what, move || work(items)).await;
    }
    let slice = items.len().div_ceil(workers).max(1);
    let work = Arc::new(work);
    let mut iter = items.into_iter().peekable();
    let mut handles = Vec::with_capacity(workers);
    while iter.peek().is_some() {
        let part: Vec<T> = iter.by_ref().take(slice).collect();
        let work = Arc::clone(&work);
        handles.push(tokio::task::spawn_blocking(move || work(part)));
    }
    let mut out = Vec::new();
    for handle in handles {
        let part = handle.await.map_err(|error| StorageError::Failed {
            what: format!("{what} failed: {error}"),
        })?;
        out.extend(part);
    }
    Ok(out)
}
