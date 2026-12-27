//! One writer plus a read pool per database, reached from async code only
//! through `spawn_blocking` (research R4, data-model §A.0).
//!
//! SQLite's own threading modes are not the tool here. `rusqlite`'s `Connection`
//! is `Send` but not `Sync`, and the core's async tasks are scheduled across a
//! multi-threaded runtime, so each connection needs an owner. The writer's owner
//! is a `std::sync::Mutex`, deliberately and not a `tokio::sync::Mutex`: a
//! blocking mutex cannot be held across an `.await`, because the only place it is
//! ever locked is inside the closure handed to `spawn_blocking`, and that closure
//! has no `.await` points. The compiler enforces what a comment would only ask
//! for.
//!
//! **Routing.** A method that only runs `SELECT` uses [`Db::read`] or
//! [`Db::read_blocking`]. Anything that writes, or reads and then writes in one
//! logical step, uses [`Db::call`] or [`Db::call_blocking`]. A command that writes
//! and then returns data re-reads through the writer inside the same closure.
//! Readers are `query_only`, so a misclassified write fails with `attempt to
//! write a readonly database` instead of corrupting anything.
//!
//! A statement run on the async runtime's worker threads would stall every other
//! task on that thread for the duration of the write.
//!
//! **Body writes are told.** A write closure records which document bodies it
//! wrote while a [`BodyObserver`] is registered ([`Db::observe`]), and the
//! observer hears of them once the closure returned and the writer is free
//! ([`crate::crdt::body_writes`]). Outbox writes are told the same way
//! ([`crate::storage::outbox_writes`]).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError, Weak};

use rusqlite::{Connection, OpenFlags};

use crate::api::errors::StorageError;
use crate::crdt::body_writes::{self, BodyObserver};
use crate::storage::change_log::{ChangeCursor, ChangeDelta, ChangeLog, PublishGuard};
use crate::storage::clean_close;
use crate::storage::outbox_writes::{self, OutboxObserver, OutboxSlot};
use crate::storage::pool::ReaderPool;
use crate::storage::pragmas;
pub use crate::storage::pragmas::{BUSY_TIMEOUT_MS, PoolBudget, Profile};
use crate::storage::task_writes::{self, TaskObserver};

const STATEMENT_CACHE_CAPACITY: usize = 64;

/// A single SQLite database the core owns.
///
/// Cheap to clone: every clone shares the one writer and the one pool.
#[derive(Clone)]
pub struct Db {
    /// `None` for an in-memory database, which a second connection cannot share.
    ///
    /// Declared before `writer` on purpose: fields drop in order, and the
    /// connection that closes last checkpoints the WAL and deletes it. A
    /// read-only connection cannot, so the writer has to be the last one out or
    /// `data.db-wal` outlives the handle holding every recent write.
    readers: Option<Arc<ReaderPool>>,
    writer: Arc<Shared>,
    /// On-disk path and optional clean-close sentinel recorder for file-backed
    /// databases (`None` for in-memory databases). Declared after `readers` and
    /// `writer` so the last `Db` clone records a clean-close sentinel only after
    /// every SQLite handle has closed and WAL has checkpointed cleanly.
    clean_close: Option<Arc<CleanCloseGuard>>,
    /// Calls blocked on `writer` right now ([`Db::writers_waiting`]).
    waiting: Arc<AtomicUsize>,
    observer: Arc<OnceLock<Weak<dyn BodyObserver>>>,
    tasks: Arc<OnceLock<Weak<dyn TaskObserver>>>,
    outbox: Arc<OutboxSlot>,
    /// Registered resident-cache key for file-backed databases, matching
    /// `writer`'s connection id so readers share its decoded CRDT documents.
    resident_id: Option<usize>,
    changes: Option<ChangeLog>,
}

/// Records `<db>.clean-close` when the final `Db` handle drops cleanly without
/// panicking or observing corruption.
struct CleanCloseGuard {
    path: PathBuf,
    armed: AtomicBool,
}

impl Drop for CleanCloseGuard {
    fn drop(&mut self) {
        if self.armed.load(Ordering::SeqCst) && !std::thread::panicking() {
            let _ = clean_close::record(&self.path);
        }
    }
}

/// The writer connection and per-database read caches freed on close.
struct Shared {
    conn: Mutex<Connection>,
    wiki_suggest: Mutex<Option<crate::domain::wiki_suggest_index::VaultSuggestIndex>>,
}

/// The last user of the connection is gone, so the database is closing, as a
/// vault close or a sign-out closes it: the note bodies kept decoded for it go
/// with it, before the connection itself closes.
impl Drop for Shared {
    fn drop(&mut self) {
        let conn = self.conn.get_mut().unwrap_or_else(PoisonError::into_inner);
        crate::crdt::resident::release_connection(conn);
        crate::domain::attachment_body_names::release_connection(conn);
    }
}

impl Db {
    /// Opens (creating if absent) the `data.db`-profile database at `path`: the
    /// writer, then the reader pool.
    ///
    /// File protection and backup exclusion are the shell's job, through the
    /// `FileProtection` seam: they are attributes of the file, not of the
    /// connection, and they have to be set by the process that owns the sandbox.
    pub fn open(path: &Path) -> Result<Self, StorageError> {
        Self::open_with(path, Profile::Data)
    }

    /// As [`Db::open`], for a database with another [`Profile`] (`index.db`, `vectors.db`).
    pub fn open_with(path: &Path, profile: Profile) -> Result<Self, StorageError> {
        Self::open_flags_with_budget(path, profile, OpenFlags::default(), PoolBudget::PLATFORM)
    }

    /// As [`Db::open_with`], under an explicit [`PoolBudget`] (for cross-profile
    /// tests and benchmarks).
    pub fn open_with_budget(
        path: &Path,
        profile: Profile,
        budget: PoolBudget,
    ) -> Result<Self, StorageError> {
        Self::open_flags_with_budget(path, profile, OpenFlags::default(), budget)
    }

    pub(super) fn open_flags(
        path: &Path,
        profile: Profile,
        flags: OpenFlags,
    ) -> Result<Self, StorageError> {
        Self::open_flags_with_budget(path, profile, flags, PoolBudget::PLATFORM)
    }

    fn open_flags_with_budget(
        path: &Path,
        profile: Profile,
        flags: OpenFlags,
        budget: PoolBudget,
    ) -> Result<Self, StorageError> {
        let conn =
            Connection::open_with_flags(path, flags).map_err(|err| StorageError::Failed {
                what: format!("could not open {}: {err}", path.display()),
            })?;
        pragmas::configure_writer_with(&conn, profile, budget)?;
        // The record apply reuses its hot statements through `prepare_cached`
        // (#5231); rusqlite's default of 16 would evict them between items.
        conn.set_prepared_statement_cache_capacity(STATEMENT_CACHE_CAPACITY);
        let changes = match profile {
            Profile::Data => Some(ChangeLog::install(&conn)?),
            Profile::Index | Profile::Vectors => None,
        };
        let readers = if budget.reader_count(profile) > 0 {
            Some(Arc::new(ReaderPool::open(path, profile, budget)?))
        } else {
            None
        };
        let writer = Arc::new(Shared {
            conn: Mutex::new(conn),
            wiki_suggest: Mutex::new(None),
        });
        let resident_id = {
            // Registered at its final address, inside the `Arc`.
            let conn = writer.conn.lock().unwrap_or_else(PoisonError::into_inner);
            Some(crate::crdt::resident::open_connection(&conn))
        };
        Ok(Self {
            writer,
            readers,
            clean_close: Some(Arc::new(CleanCloseGuard {
                path: path.to_path_buf(),
                armed: AtomicBool::new(false),
            })),
            waiting: Arc::default(),
            observer: Arc::default(),
            tasks: Arc::default(),
            outbox: Arc::default(),
            resident_id,
            changes,
        })
    }

    /// An anonymous in-memory database, for tests and nothing else.
    ///
    /// WAL is not available to a `:memory:` database, and a private in-memory
    /// database cannot be shared with a second connection, so there is no pool:
    /// [`Db::read`] falls back to the writer. Nothing else differs.
    pub fn open_in_memory() -> Result<Self, StorageError> {
        let conn = Connection::open_in_memory().map_err(|err| StorageError::Failed {
            what: format!("could not open an in-memory database: {err}"),
        })?;
        pragmas::configure_writer(&conn, Profile::Data)?;
        conn.set_prepared_statement_cache_capacity(STATEMENT_CACHE_CAPACITY);
        let changes = Some(ChangeLog::install(&conn)?);
        Ok(Self {
            writer: Arc::new(Shared {
                conn: Mutex::new(conn),
                wiki_suggest: Mutex::new(None),
            }),
            readers: None,
            clean_close: None,
            waiting: Arc::default(),
            observer: Arc::default(),
            tasks: Arc::default(),
            outbox: Arc::default(),
            resident_id: None,
            changes,
        })
    }

    /// The on-disk path this database was opened at, or `None` for an in-memory database.
    pub fn path(&self) -> Option<&Path> {
        self.clean_close
            .as_deref()
            .map(|guard| guard.path.as_path())
    }

    /// Arms recording `<db>.clean-close` once the last `Db` clone closes cleanly
    /// without panicking or observing `SQLITE_CORRUPT`. Used by `index_db::open_keeping`
    /// so headless CLI opens preserve the verified clean-close sentinel contract.
    pub(crate) fn arm_clean_close(&self) {
        if let Some(guard) = &self.clean_close {
            guard.armed.store(true, Ordering::SeqCst);
        }
    }

    pub(crate) fn disarm_on_corrupt<T>(&self, result: &Result<T, StorageError>) {
        if let Err(err) = result
            && err.is_corrupt()
            && let Some(guard) = &self.clean_close
        {
            guard.armed.store(false, Ordering::SeqCst);
            let _ = clean_close::invalidate(&guard.path);
        }
    }

    /// Resident CRDT cache key shared between this database's writer and reader
    /// pool (`None` for in-memory databases).
    pub(crate) fn resident_id(&self) -> Option<usize> {
        self.resident_id
    }

    /// Per-database cached `[[` suggestion index, cleared when the database closes.
    pub(crate) fn wiki_suggest_cache(
        &self,
    ) -> &Mutex<Option<crate::domain::wiki_suggest_index::VaultSuggestIndex>> {
        &self.writer.wiki_suggest
    }

    /// Asks SQLite to release clean cached pages on the writer and idle readers
    /// (`PRAGMA shrink_memory`) and closes excess idle pooled readers above one.
    pub fn shrink_memory(&self) {
        if let Ok(conn) = self.lock_writer() {
            let _ = conn.execute_batch("PRAGMA shrink_memory");
        }
        if let Some(pool) = &self.readers {
            pool.shrink_memory();
        }
    }

    /// Non-blocking [`Db::shrink_memory`]: skips the writer or reader pool if
    /// another thread holds its mutex, suitable for UI-thread memory warnings.
    pub fn try_shrink_memory(&self) {
        if let Ok(conn) = self.writer.conn.try_lock()
            && conn.is_autocommit()
        {
            let _ = conn.execute_batch("PRAGMA shrink_memory");
        }
        if let Some(pool) = &self.readers {
            pool.try_shrink_memory();
        }
    }

    /// Runs `f` against the writer on the blocking pool.
    ///
    /// The mutex is taken inside the spawned closure and released when it
    /// returns, so no lock is ever alive across an `.await` in the caller.
    pub async fn call<F, T>(&self, f: F) -> Result<T, StorageError>
    where
        F: FnOnce(&mut Connection) -> Result<T, StorageError> + Send + 'static,
        T: Send + 'static,
    {
        let db = self.clone();
        join(tokio::task::spawn_blocking(move || db.call_blocking(f))).await
    }

    /// Runs `f` against the writer on the calling thread.
    ///
    /// For callers that are already off the async runtime: startup, migrations,
    /// and tests. Calling this from an async task blocks that task's worker
    /// thread, which is the thing [`Db::call`] exists to prevent.
    pub fn call_blocking<F, T>(&self, f: F) -> Result<T, StorageError>
    where
        F: FnOnce(&mut Connection) -> Result<T, StorageError>,
    {
        let observer = self.observer.get().and_then(Weak::upgrade);
        let tasks = self.tasks.get().and_then(Weak::upgrade);
        let outbox = self.outbox.current();
        let (((result, writes), task_ids), queued) =
            outbox_writes::recording(outbox.is_some(), || {
                task_writes::recording(tasks.is_some(), || {
                    body_writes::recording(observer.is_some(), || {
                        let mut guard = self.lock_writer()?;
                        let _publish = PublishGuard(self.changes.as_ref());
                        let result = f(&mut guard);
                        if let Some(observer) = &observer {
                            let noted = body_writes::recorded();
                            if !noted.is_empty() {
                                observer.bodies_committing(&noted);
                            }
                        }
                        result
                    })
                })
            });
        if let Some(observer) = observer.filter(|_| !writes.is_empty()) {
            observer.bodies_written(&writes);
        }
        if let Some(tasks) = tasks.filter(|_| !task_ids.is_empty()) {
            tasks.tasks_written(&task_ids);
        }
        if let Some(outbox) = outbox.filter(|_| queued) {
            outbox.outbox_written();
        }
        self.disarm_on_corrupt(&result);
        result
    }

    /// [`Db::call_blocking`] that tells no observer: for the observer's own
    /// writes, which it runs while holding what it takes to hear one.
    #[cfg(feature = "markdown")]
    pub(crate) fn call_blocking_untold<F, T>(&self, f: F) -> Result<T, StorageError>
    where
        F: FnOnce(&mut Connection) -> Result<T, StorageError>,
    {
        let result = body_writes::recording(false, || {
            let mut guard = self.lock_writer()?;
            let _publish = PublishGuard(self.changes.as_ref());
            f(&mut guard)
        })
        .0;
        self.disarm_on_corrupt(&result);
        result
    }

    /// Non-blocking check of the in-process dirty-rowid log and `PRAGMA data_version`.
    /// Returns [`ChangeDelta::FullScan`] if the writer mutex is busy or uncommitted.
    pub(crate) fn try_check_changes(&self, since: Option<ChangeCursor>) -> ChangeDelta {
        let Some(log) = &self.changes else {
            return ChangeDelta::FullScan(None);
        };
        let Ok(guard) = self.writer.conn.try_lock() else {
            return ChangeDelta::FullScan(None);
        };
        if !guard.is_autocommit() {
            return ChangeDelta::FullScan(None);
        }
        log.check(&guard, since)
    }

    /// How many writes are blocked on the writer now. A long job that writes in batches waits
    /// for this to reach zero between two of them, so a write that queued behind one batch
    /// runs before the next: the mutex alone hands the lock back to the thread that let it go.
    pub fn writers_waiting(&self) -> usize {
        self.waiting.load(Ordering::SeqCst)
    }

    /// The writer, held until the guard drops, for a caller that must let go of another
    /// database's writer while it still holds this one: the search reindex commits `index.db`
    /// after it lets go of `data.db` (#5468). It tells no body or task observer, so a database
    /// that has one is refused.
    pub(crate) fn hold_writer(&self) -> Result<MutexGuard<'_, Connection>, StorageError> {
        if self.observer.get().is_some() || self.tasks.get().is_some() {
            return Err(StorageError::Failed {
                what: "a database with an observer cannot hand out its writer".to_owned(),
            });
        }
        self.lock_writer()
    }

    pub(crate) fn lock_writer(&self) -> Result<MutexGuard<'_, Connection>, StorageError> {
        self.waiting.fetch_add(1, Ordering::SeqCst);
        let guard = lock(&self.writer);
        self.waiting.fetch_sub(1, Ordering::SeqCst);
        guard
    }

    /// Registers the one observer of this database's body writes, for every
    /// clone of the handle. False when one is already registered.
    pub fn observe(&self, observer: Weak<dyn BodyObserver>) -> bool {
        self.observer.set(observer).is_ok()
    }

    /// Registers the one observer of this database's task writes, for every clone of the
    /// handle. False when one is already registered.
    pub fn observe_tasks(&self, observer: Weak<dyn TaskObserver>) -> bool {
        self.tasks.set(observer).is_ok()
    }

    /// Registers the observer of this database's outbox writes, for every clone of the handle,
    /// in place of the last one.
    pub fn observe_outbox(&self, observer: Arc<dyn OutboxObserver>) {
        self.outbox.set(observer);
    }

    /// Runs the `SELECT`-only `f` on a pooled reader, on the blocking pool. It
    /// sees the last commit; it never waits behind a write transaction.
    pub async fn read<F, T>(&self, f: F) -> Result<T, StorageError>
    where
        F: FnOnce(&Connection) -> Result<T, StorageError> + Send + 'static,
        T: Send + 'static,
    {
        let db = self.clone();
        join(tokio::task::spawn_blocking(move || db.read_blocking(f))).await
    }

    /// As [`Db::read`], on the calling thread.
    pub fn read_blocking<F, T>(&self, f: F) -> Result<T, StorageError>
    where
        F: FnOnce(&Connection) -> Result<T, StorageError>,
    {
        let result = match &self.readers {
            Some(pool) => {
                let reader = pool.checkout()?;
                f(&reader)
            }
            None => {
                // Same contract as a pooled reader: a write inside a read
                // closure fails here too, so tests on in-memory databases
                // catch a misclassified site.
                let writer = lock(&self.writer)?;
                set_query_only(&writer, true)?;
                let _restore = QueryOnlyOff(&writer);
                f(&writer)
            }
        };
        self.disarm_on_corrupt(&result);
        result
    }
}

async fn join<T>(
    task: tokio::task::JoinHandle<Result<T, StorageError>>,
) -> Result<T, StorageError> {
    task.await.map_err(|err| StorageError::Failed {
        what: format!("database task did not finish: {err}"),
    })?
}

/// Turns `query_only` back off on every exit, an `Err` and a panic included.
struct QueryOnlyOff<'a>(&'a Connection);

impl Drop for QueryOnlyOff<'_> {
    fn drop(&mut self) {
        if let Err(err) = set_query_only(self.0, false) {
            eprintln!("memry-core: {err:?}");
        }
    }
}

fn set_query_only(conn: &Connection, on: bool) -> Result<(), StorageError> {
    conn.pragma_update(None, "query_only", on)
        .map_err(|err| StorageError::Failed {
            what: format!("could not set query_only on the in-memory database: {err}"),
        })
}

/// Every transaction borrows the guard of the call that opened it, so a call
/// that finds one open finds a dead one: its drop could not roll it back. A
/// `begin` inside it would open a savepoint whose RELEASE commits nothing, so
/// it is rolled back first, and the call fails when that fails too.
fn lock(shared: &Shared) -> Result<MutexGuard<'_, Connection>, StorageError> {
    let guard = shared.conn.lock().map_err(|_| StorageError::Failed {
        what: "the database mutex was poisoned by a panic in an earlier statement".to_owned(),
    })?;
    if !guard.is_autocommit() {
        eprintln!("memry-core: rolling back a transaction an earlier call left open");
        guard
            .execute_batch("ROLLBACK")
            .map_err(|err| StorageError::Failed {
                what: format!("could not roll back a transaction left open: {err}"),
            })?;
    }
    Ok(guard)
}

#[cfg(test)]
#[path = "connection_tests.rs"]
mod tests;
