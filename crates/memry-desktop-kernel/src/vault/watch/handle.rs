//! The worker's queue, and what the rest of the app may put on it.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{SyncSender, TrySendError};
use std::sync::{Arc, Mutex, PoisonError};

use super::event::EventSink;
use crate::vault::walk::Walk;

/// One-shot handoff of the initial start-rescan walk to the consumer's open walk.
pub(crate) type SharedWalk = Arc<Mutex<Option<Walk>>>;

pub(super) enum Msg {
    Paths(Vec<PathBuf>),
    Rescan,
    Error(notify::Error),
    /// A consumer could not apply what was reported for this vault-relative path.
    Forget(String),
    /// The file at this vault-relative path is another note's now.
    Rehome(String),
    /// The file reported new at this vault-relative path is this note's now.
    Named(String, String),
    /// Wakes a blocked worker when `resync`, `limit`, `overflow`, or `stop` is flagged.
    Resync,
    Wake,
    Stop,
}

/// What a rescan does with a file no row names.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NewFiles {
    /// Reports it `Added`: the consumer gives it a note.
    Report,
    /// Looks at it only when it can be a moved note: its size is that of a note the pass
    /// found missing. Nothing adopts new files, so reading every one of them on every rescan
    /// would cost a vault-sized read for nothing. A live event still reports a new file.
    PairOnly,
}

/// What a consumer of the events asks of the watcher.
#[derive(Clone)]
pub struct WatchHandle {
    tx: SyncSender<Msg>,
    resync: Arc<AtomicBool>,
    open_walk: SharedWalk,
}

impl WatchHandle {
    pub(super) fn new(tx: SyncSender<Msg>, resync: Arc<AtomicBool>, open_walk: SharedWalk) -> Self {
        Self {
            tx,
            resync,
            open_walk,
        }
    }

    /// Takes the vault walk recorded by the initial start rescan, if any, so the consumer's
    /// open walk does not walk the directory tree a second time.
    pub(crate) fn take_open_walk(&self) -> Option<Walk> {
        self.open_walk
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
    }

    /// Reports `rel` again at the next debounce ([`Reconciler::forget`]): a report that named a
    /// note is owed, so the file is reported again and a removal or a move still reads the bytes
    /// last reported; any other is forgotten. Dropped once the watcher stopped.
    ///
    /// [`Reconciler::forget`]: super::reconcile::Reconciler::forget
    pub fn forget(&self, rel: String) {
        if let Err(TrySendError::Full(_)) = self.tx.try_send(Msg::Forget(rel)) {
            tracing::warn!(
                scope = "vault_watch",
                "a retry was dropped; the next open looks at the file again"
            );
        }
    }

    /// The file at `rel` is another note's now (a move that changed what it is): what was
    /// reported for it is dropped, so the next look, at the next debounce, reads its row. A
    /// full queue resyncs instead, which forgets everything reported. Dropped once the watcher
    /// stopped.
    pub fn rehome(&self, rel: String) {
        if let Err(TrySendError::Full(_)) = self.tx.try_send(Msg::Rehome(rel)) {
            tracing::warn!(
                scope = "vault_watch",
                "a moved file's new note was not told; resyncing"
            );
            self.resync();
        }
    }

    /// The file the watcher reported new at `rel` got the note `note_id`: what was reported for
    /// it names that note from now on, so the note's row going makes the file new again
    /// ([`Reconciler::named`]). A full queue drops it, logged: the file keeps the report that
    /// names no note, and the next open's walk gives it its row back. Dropped once the watcher
    /// stopped.
    ///
    /// [`Reconciler::named`]: super::reconcile::Reconciler::named
    pub fn named(&self, rel: String, note_id: String) {
        if let Err(TrySendError::Full(_)) = self.tx.try_send(Msg::Named(rel, note_id)) {
            tracing::warn!(
                scope = "vault_watch",
                "a new file's note was not told to the watcher; the next open looks at it again"
            );
        }
    }

    /// What the OS asks when it lost events (`need_rescan`): a rescan compares the disk with
    /// what was reported. Dropped once the watcher stopped or its queue is full.
    #[cfg(feature = "test-hooks")]
    pub(crate) fn rescan(&self) {
        let _ = self.tx.try_send(Msg::Rescan);
    }

    /// The consumer dropped events: everything reported is forgotten and a rescan with
    /// changes compares the disk with the rows, which hold what was applied.
    pub fn resync(&self) {
        self.resync.store(true, Ordering::Release);
        let _ = self.tx.try_send(Msg::Resync);
    }

    /// Wakes the worker thread to exit immediately after `stop` is flagged.
    pub(super) fn wake_stop(&self) {
        let _ = self.tx.try_send(Msg::Stop);
    }
}

/// Lets events through until the watcher is stopped. `stop` closes it before anything else, so
/// no event leaves a watcher once its stop has begun, even while its thread is still finishing
/// a step (a folder of a million files) and the next vault is already open: the sink is shared
/// and an event carries no vault identity. Only a call already inside the sink can still land.
#[derive(Clone)]
pub(super) struct Gate(Arc<AtomicBool>);

impl Gate {
    pub(super) fn open() -> Self {
        Self(Arc::new(AtomicBool::new(true)))
    }

    pub(super) fn wrap(&self, sink: EventSink) -> EventSink {
        let open = self.0.clone();
        Arc::new(move |event| {
            if open.load(Ordering::SeqCst) {
                sink(event);
            }
        })
    }

    pub(super) fn close(&self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::sync_channel;

    /// A rehome the full queue cannot take resyncs: the reported entry still names the deleted
    /// note, and nothing else would drop it before the next open.
    #[test]
    fn a_rehome_the_queue_cannot_take_resyncs() {
        let (tx, _rx) = sync_channel(1);
        let resync = Arc::new(AtomicBool::new(false));
        let handle = WatchHandle::new(tx, resync.clone(), SharedWalk::default());
        handle.rehome("a.md".to_owned());
        assert!(!resync.load(Ordering::Relaxed));
        handle.rehome("b.md".to_owned());
        assert!(resync.load(Ordering::Relaxed));
    }
}
