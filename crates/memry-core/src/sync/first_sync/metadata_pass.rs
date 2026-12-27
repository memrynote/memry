//! Pass two of first sync: `POST /sync/pull` over `metadata-only` rows, newest
//! first, pipelined up to [`METADATA_CONCURRENCY_ELEVATED`] chunks in flight
//! when elevated while preserving newest-first commit order.

use std::collections::VecDeque;
use std::sync::Arc;

use tokio::task::JoinHandle;

use crate::api::errors::StorageError;
use crate::sync::first_sync_store::pending_metadata_ids;
use crate::sync::pull::{PullError, PullLoop};

use super::{FirstSync, FirstSyncError, FirstSyncReport, METADATA_CHUNK, now_ms};

/// Concurrent `POST /sync/pull` chunks when elevated (`sync_pull` 360/min).
pub const METADATA_CONCURRENCY_ELEVATED: usize = 4;

impl FirstSync {
    /// Pass two: `POST /sync/pull` over the metadata-only rows, newest first.
    ///
    /// Newest first is the whole of "recently modified content is available
    /// first" (FR-028): the rows are ordered by the `modifiedAt` the refs pass
    /// wrote, so the notes a user is most likely to reach for are typed and
    /// dated before the rest of the vault is touched.
    pub(super) async fn metadata_pass(
        &self,
        report: &mut FirstSyncReport,
    ) -> Result<(), FirstSyncError> {
        let outstanding = self.db.call(|conn| pending_metadata_ids(conn)).await?;
        if outstanding.is_empty() {
            return Ok(());
        }
        let elevated = match &self.bootstrap {
            Some(bootstrap) => bootstrap.renew_if_due(now_ms() / 1_000).await,
            None => false,
        };
        let conc = if elevated {
            METADATA_CONCURRENCY_ELEVATED
        } else {
            1
        };
        let chunks: Vec<Vec<String>> = outstanding
            .chunks(METADATA_CHUNK)
            .map(<[String]>::to_vec)
            .collect();

        if conc <= 1 || chunks.len() <= 1 {
            for chunk in &chunks {
                let page = self.pull.fetch_ids(chunk).await?;
                report.metadata_applied += page.applied;
                self.records_progress(true).await?;
            }
            return Ok(());
        }

        let mut next = chunks.into_iter();
        let mut in_flight: AbortOnDrop<Result<_, PullError>> = AbortOnDrop::with_capacity(conc);
        let spawn_one = |pull: &Arc<PullLoop>, ids: Vec<String>| {
            let pull = Arc::clone(pull);
            tokio::spawn(async move { pull.fetch_id_chunk(&ids).await })
        };

        for _ in 0..conc {
            if let Some(chunk) = next.next() {
                in_flight.push_back(spawn_one(&self.pull, chunk));
            }
        }

        while let Some(handle) = in_flight.front_mut() {
            let outcome = handle.await;
            in_flight.pop_front();
            let fetched = match outcome {
                Ok(Ok(fetched)) => fetched,
                Ok(Err(error)) => return Err(error.into()),
                Err(join) if join.is_panic() => std::panic::resume_unwind(join.into_panic()),
                Err(join) => {
                    return Err(FirstSyncError::Storage {
                        source: StorageError::Failed {
                            what: format!("metadata chunk task cancelled: {join}"),
                        },
                    });
                }
            };
            // Keep the network pipeline full while SQLite commits this chunk.
            if let Some(chunk) = next.next() {
                in_flight.push_back(spawn_one(&self.pull, chunk));
            }
            let page = self.pull.commit_id_chunk(fetched).await?;
            report.metadata_applied += page.applied;
            self.records_progress(true).await?;
        }
        Ok(())
    }
}

/// Aborts every remaining spawned fetch task if `metadata_pass` returns early or
/// is dropped/cancelled (vault switch, background suspend, aborted run).
struct AbortOnDrop<T>(VecDeque<JoinHandle<T>>);

impl<T> AbortOnDrop<T> {
    fn with_capacity(cap: usize) -> Self {
        Self(VecDeque::with_capacity(cap))
    }

    fn push_back(&mut self, handle: JoinHandle<T>) {
        self.0.push_back(handle);
    }

    fn front_mut(&mut self) -> Option<&mut JoinHandle<T>> {
        self.0.front_mut()
    }

    fn pop_front(&mut self) -> Option<JoinHandle<T>> {
        self.0.pop_front()
    }
}

impl<T> Drop for AbortOnDrop<T> {
    fn drop(&mut self) {
        while let Some(handle) = self.0.pop_front() {
            handle.abort();
        }
    }
}
