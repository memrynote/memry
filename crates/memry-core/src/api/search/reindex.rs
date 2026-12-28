//! The search reindex in batches that let go of the `data.db` writer between them (#5417).

use std::cell::OnceCell;

use super::Search;
use crate::api::errors::StorageError;
use crate::domain::search::{self, LinkChanges, SyncedAnchor};
use crate::storage::nested_tx;

/// Per-vault reindex state shared across `Search` handles: an in-flight stepped pass
/// and the last committed [`SyncedAnchor`] for the in-process dirty-rowid fast path.
#[derive(Default)]
pub(crate) struct PassSlot {
    pub(super) pass: Option<search::ReindexPass>,
    pub(super) synced: Option<SyncedAnchor>,
}

impl Search {
    /// [`Search::reindex`] that `stop` can end between two rows (`false`): the batches it
    /// committed stand and the next pass goes on after them. The links each committed batch
    /// changed go into `links` as it commits, so a pass that stops, fails or is planned again
    /// still owes them to desktop's announcement. For desktop's note index, which must let go
    /// of both databases when the vault closes. Not on the FFI surface.
    pub(super) fn step_reindex(&self) -> Result<Option<search::Reindexed>, StorageError> {
        let mut slot = self
            .pass
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut pass = match slot.pass.take() {
            Some(pass) => pass,
            None => self.plan_reindex(slot.synced.as_ref())?,
        };
        let (step, _rest) =
            self.reindex_batch(&mut pass, &|| false, &mut LinkChanges::default())?;
        Ok(match step {
            search::ReindexStep::Done(done) => {
                slot.synced = pass.completed_anchor();
                Some(done)
            }
            search::ReindexStep::More => {
                slot.pass = Some(pass);
                None
            }
            search::ReindexStep::Stopped | search::ReindexStep::Stale => {
                slot.synced = None;
                None
            }
        })
    }

    pub fn reindex_until(
        &self,
        stop: &dyn Fn() -> bool,
        links: &mut LinkChanges,
    ) -> Result<bool, StorageError> {
        let mut slot = self
            .pass
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        Ok(self
            .reindex_in_batches(&mut slot.synced, stop, links)?
            .is_some())
    }

    /// Plans the pass on readers, then holds the writers of both databases for one batch at a
    /// time ([`search::ReindexPass`]), so a writer waiting on `data.db` waits one batch. A
    /// batch that ends with writers waiting rests as long as it held the writer, so they get
    /// at least half of it while a pass runs.
    ///
    /// The batch writes `index.db` into a transaction opened here and commits `data.db`; that
    /// transaction commits after the `data.db` writer is let go (#5468), so a save or the vault
    /// write-back never waits on the search-index commit. The lock order stays `data.db` then
    /// `index.db`: the index writer is taken under the data writer and only outlives it. A crash
    /// between the two commits leaves `data.db` ahead of an index whose resume point and
    /// watermarks are unmoved, so the next pass indexes that batch again from `data.db`.
    /// A failed index commit ends the pass, as a failed batch does.
    ///
    /// A pass that fails on corruption has FTS5 check the search tables and rebuilds the
    /// damaged ones in place, for damage that appeared after `index.db` opened
    /// ([`search::fts_repair`]); the pass then runs once more, as a full one. A repair that
    /// finds nothing to rebuild, or fails, is logged and the pass's own error returned.
    pub(super) fn reindex_in_batches(
        &self,
        synced: &mut Option<SyncedAnchor>,
        stop: &dyn Fn() -> bool,
        links: &mut LinkChanges,
    ) -> Result<Option<search::Reindexed>, StorageError> {
        let error = match self.reindex_pass(synced, stop, links) {
            Err(error) if search::fts_repair::suspects_damage(&error) => error,
            done => return done,
        };
        *synced = None;
        let result = match self
            .index
            .call_blocking(|index| search::fts_repair::repair(index))
        {
            Ok(rebuilt) if !rebuilt.is_empty() => {
                eprintln!(
                    "memry-core: rebuilt the damaged search tables {rebuilt:?} after the \
                     reindex failed: {error}"
                );
                self.reindex_pass(synced, stop, links)
            }
            Ok(_) => {
                eprintln!(
                    "memry-core: the reindex failed on corruption FTS5 finds in no search \
                     table: {error}"
                );
                Err(error)
            }
            Err(repair) => {
                eprintln!(
                    "memry-core: the search table repair failed ({repair}) after the reindex \
                     failed: {error}"
                );
                Err(error)
            }
        };
        self.index.disarm_on_corrupt(&result);
        result
    }

    fn reindex_pass(
        &self,
        synced: &mut Option<SyncedAnchor>,
        stop: &dyn Fn() -> bool,
        links: &mut LinkChanges,
    ) -> Result<Option<search::Reindexed>, StorageError> {
        loop {
            let mut pass = self.plan_reindex(synced.as_ref())?;
            if pass.is_noop() {
                if let Some(anchor) = pass.completed_anchor() {
                    *synced = Some(anchor);
                }
                return Ok(Some(search::Reindexed::default()));
            }
            loop {
                let (step, rest) = self.reindex_batch(&mut pass, stop, links)?;
                match step {
                    search::ReindexStep::More => {}
                    search::ReindexStep::Done(mut done) => {
                        *synced = pass.completed_anchor();
                        links.extend(std::mem::take(&mut done.links));
                        return Ok(Some(done));
                    }
                    search::ReindexStep::Stopped => {
                        *synced = None;
                        links.extend(pass.take_links());
                        return Ok(None);
                    }
                    search::ReindexStep::Stale => {
                        *synced = None;
                        links.extend(pass.take_links());
                        break;
                    }
                }
                if let Some(rest) = rest {
                    rest_between_batches(rest, stop);
                }
            }
        }
    }

    /// Plans a pass on readers, consulting `data.db`'s in-process dirty-rowid log first.
    pub(super) fn plan_reindex(
        &self,
        anchor: Option<&SyncedAnchor>,
    ) -> Result<search::ReindexPass, StorageError> {
        let delta = self.data.try_check_changes(anchor.map(|a| a.data_cursor));
        self.data.read_blocking(|data| {
            self.index.read_blocking(|index| {
                search::ReindexPass::plan_with_delta(data, index, self.files.clone(), anchor, delta)
            })
        })
    }

    /// One batch of `pass` under both writers, as [`Search::reindex_in_batches`] describes,
    /// and how long the batch should rest when writers queued behind it. A failed batch hands
    /// the links it owes to `links` and ends the pass.
    pub(super) fn reindex_batch(
        &self,
        pass: &mut search::ReindexPass,
        stop: &dyn Fn() -> bool,
        links: &mut LinkChanges,
    ) -> Result<(search::ReindexStep, Option<std::time::Duration>), StorageError> {
        if pass.is_noop() {
            return Ok((
                search::ReindexStep::Done(search::Reindexed::default()),
                None,
            ));
        }
        // Settling the changed names is a short take; reading every name is not, so
        // it runs on a reader.
        let index_writer = OnceCell::new();
        let batch = self
            .data
            .call_blocking(|data| pass.settle_names(data))
            .and_then(|()| self.data.read_blocking(|data| pass.load_names(data)))
            .and_then(|()| {
                let (step, index_tx, rest) = self.data.call_blocking(|data| {
                    let held = std::time::Instant::now();
                    let _ = index_writer.set(self.index.hold_writer()?);
                    let index = index_writer.get().expect("set above");
                    let index_tx = nested_tx::begin(index).map_err(search::failed)?;
                    let step = pass.batch(data, &index_tx, super::now_ms(), stop)?;
                    // Counted under the writer: once it is let go, a waiter takes it.
                    let rest = (self.data.writers_waiting() > 0).then(|| held.elapsed());
                    Ok((step, index_tx, rest))
                })?;
                let optimize_err = match &step {
                    search::ReindexStep::Done(done)
                        if done.full && done.notes_indexed >= search::BATCH_NOTES =>
                    {
                        index_tx
                            .execute_batch(
                                "INSERT INTO fts_notes(fts_notes) VALUES('optimize');
                                 INSERT INTO fts_tasks(fts_tasks) VALUES('optimize');
                                 INSERT INTO fts_inbox(fts_inbox) VALUES('optimize');",
                            )
                            .err()
                    }
                    _ => None,
                };
                match optimize_err
                    .map_or_else(|| index_tx.commit(), Err)
                    .map_err(search::failed)
                {
                    Ok(()) => Ok((step, rest)),
                    Err(error) => {
                        if let search::ReindexStep::Done(done) = step {
                            links.extend(done.links);
                        }
                        Err(error)
                    }
                }
            });
        // Let go of index.db before the rest: a save takes data.db then index.db, and
        // would wait on this writer while holding data.db (REVIEW-5503).
        drop(index_writer);
        // `hold_writer()` bypasses `Db::call_blocking`, so disarm clean-close on any corruption
        // observed during `pass.batch(...)`, FTS optimize, or `index_tx.commit()`.
        self.index.disarm_on_corrupt(&batch);
        batch.inspect_err(|_| links.extend(pass.take_links()))
    }
}

/// Parks the reindex for `rest` (capped at a second), waking every few milliseconds for
/// `stop`, so the writes that queued behind a batch run before the next one.
fn rest_between_batches(rest: std::time::Duration, stop: &dyn Fn() -> bool) {
    const SLICE: std::time::Duration = std::time::Duration::from_millis(10);
    let until = std::time::Instant::now() + rest.min(std::time::Duration::from_secs(1));
    while !stop() {
        let left = until.saturating_duration_since(std::time::Instant::now());
        if left.is_zero() {
            return;
        }
        std::thread::park_timeout(left.min(SLICE));
    }
}
