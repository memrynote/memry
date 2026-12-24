//! Whether a write queued an outbox row, told once the writer is free (#7126).
//!
//! Electron asks for a push on every row its sync queue enqueues (`runtime.ts:899`,
//! `queue.setOnItemEnqueued`). Outbox rows have many writers: notes, journal days, tasks,
//! folders, settings, imports, the agent's tools, the pass's own requeues. A rule that each
//! writer asks after its commit is one the next writer forgets, so the outbox notes each row
//! it queues and the database handle tells, as [`super::task_writes`] does for tasks:
//!
//! - [`crate::sync::outbox::enqueue`] calls [`noted`] on the thread that runs it;
//! - a [`crate::storage::Db`] write closure records the notes only while an
//!   [`OutboxObserver`] is registered on its handle (the desktop sync supervisor; iOS
//!   registers none and asks for its own passes), and tells the observer once, after the
//!   closure returned and the writer was released, so the commit is visible to a pass.
//!
//! The editor's own writes ([`crate::storage::Db::call_blocking_untold`]) are not told: its
//! body rows are Electron's note-body outbox, which the shell paces apart from the queue.
//! A note says nothing about the commit: the closure may have rolled it back, and the pass
//! it asks for then finds nothing to send.

use std::cell::Cell;
use std::sync::{Arc, Mutex, PoisonError};

/// Told that a write closure on a database handle queued at least one outbox row.
pub trait OutboxObserver: Send + Sync {
    /// Runs after the closure returned and released the writer, on its thread. Must not block.
    fn outbox_written(&self);
}

/// The one observer of a handle's outbox writes, shared by its clones.
#[derive(Default)]
pub(crate) struct OutboxSlot(Mutex<Option<Arc<dyn OutboxObserver>>>);

impl OutboxSlot {
    /// Replaces the observer: a supervisor rebuilt over the same vault takes over.
    pub(crate) fn set(&self, observer: Arc<dyn OutboxObserver>) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(observer);
    }

    pub(crate) fn current(&self) -> Option<Arc<dyn OutboxObserver>> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

thread_local! {
    static RECORDED: Cell<Option<bool>> = const { Cell::new(None) };
}

/// Notes that an outbox row was queued, when a closure on this thread records.
pub(crate) fn noted() {
    RECORDED.with(|recorded| {
        if recorded.get().is_some() {
            recorded.set(Some(true));
        }
    });
}

/// Runs `f`, recording whether it queued a row when `on`; returns whether it did.
pub(crate) fn recording<T>(on: bool, f: impl FnOnce() -> T) -> (T, bool) {
    struct Restore(Option<Option<bool>>);
    impl Drop for Restore {
        fn drop(&mut self) {
            if let Some(outer) = self.0.take() {
                RECORDED.set(outer);
            }
        }
    }
    let mut restore = Restore(Some(RECORDED.replace(on.then_some(false))));
    let value = f();
    let outer = restore.0.take().unwrap_or_default();
    let queued = RECORDED.replace(outer).unwrap_or_default();
    (value, queued)
}
