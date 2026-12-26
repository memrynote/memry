//! Which tasks a write touched, told once the writer is free (#3517).
//!
//! Desktop keeps `fts_tasks` in step with every task write, as Electron's search projector
//! does on `task.upserted` and `task.deleted` (`search-projector.ts:104-118,587-591`). Tasks
//! have many writers: the task commands, the agent's tools, an import, a calendar provider, a
//! project delete, a pulled record. A rule that each writer calls the index after its commit is
//! one the next writer forgets, so the projection notes what it writes and the database handle
//! tells, as [`crate::crdt::body_writes`] does for bodies:
//!
//! - every write of a task's projection row (a projected payload or a tombstone,
//!   [`crate::storage::repositories::projectors`]) calls [`noted`] on the thread that runs it;
//! - a [`crate::storage::Db`] write closure records those notes only while a [`TaskObserver`]
//!   is registered on its handle (the vault's search, desktop only), and hands them to the
//!   observer after the closure returned and the writer was released.
//!
//! A note says nothing about the commit: the closure may have rolled it back. The observer
//! reads each task from the committed rows.

use std::cell::RefCell;
use std::collections::BTreeSet;

/// Told which tasks each write closure on a database handle wrote.
pub trait TaskObserver: Send + Sync {
    /// Runs after the closure returned and released the writer, on its thread, with each task
    /// once. A write named here may have rolled back.
    fn tasks_written(&self, task_ids: &[String]);
}

thread_local! {
    static RECORDED: RefCell<Option<BTreeSet<String>>> = const { RefCell::new(None) };
}

/// Notes that `task_id`'s projection row was written, when a closure on this thread records.
pub(crate) fn noted(task_id: &str) {
    RECORDED.with_borrow_mut(|recorded| {
        if let Some(ids) = recorded {
            ids.insert(task_id.to_owned());
        }
    });
}

/// Runs `f`, recording the tasks it writes when `on`; returns them.
pub(crate) fn recording<T>(on: bool, f: impl FnOnce() -> T) -> (T, Vec<String>) {
    struct Restore(Option<Option<BTreeSet<String>>>);
    impl Drop for Restore {
        fn drop(&mut self) {
            if let Some(outer) = self.0.take() {
                RECORDED.set(outer);
            }
        }
    }
    let mut restore = Restore(Some(RECORDED.replace(on.then(BTreeSet::new))));
    let value = f();
    let outer = restore.0.take().unwrap_or_default();
    let ids = RECORDED.replace(outer).unwrap_or_default();
    (value, ids.into_iter().collect())
}
