//! A fixed pool of read-only connections beside a database's one writer.
//!
//! The writer's mutex is held for a whole write transaction. Without a pool a
//! list the UI asks for during a sync pass waits behind every statement of that
//! pass. WAL lets readers see the last committed snapshot while a writer is
//! mid-transaction, so the pool is the second half of what WAL already allows.
//!
//! Checkout moves the `Connection` out of the pool, so nothing is locked while a
//! reader runs and a panic inside the reader cannot poison the pool: the guard
//! puts the connection back on drop, also while unwinding.

use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use rusqlite::{Connection, OpenFlags};

use crate::api::errors::StorageError;
use crate::storage::pragmas::{self, BUSY_TIMEOUT_MS, PoolBudget, Profile};

/// Maximum readers per on-disk database on this platform (4 desktop, 2 mobile).
/// The first reader opens with the database; additional readers up to this cap
/// open lazily on concurrent demand so idle or single-screen vaults pay for one.
#[cfg(test)]
pub const READER_COUNT: usize = PoolBudget::PLATFORM.max_readers;

/// Heap-pinned reader connections: each moves between the pool and a
/// stack-local [`Reader`], and `attachment_body_names` keys its cache by the
/// connection's address.
#[allow(clippy::vec_box)]
type IdleReaders = Vec<Box<Connection>>;

struct PoolState {
    idle: IdleReaders,
    created: usize,
}

pub(crate) struct ReaderPool {
    path: PathBuf,
    profile: Profile,
    budget: PoolBudget,
    max_readers: usize,
    state: Mutex<PoolState>,
    returned: Condvar,
}

/// A checked-out reader. Derefs to the connection; returns it to the pool on drop.
pub(crate) struct Reader<'pool> {
    pool: &'pool ReaderPool,
    conn: Option<Box<Connection>>,
}

/// Releases a reserved reader-creation slot if `open_one` unwinds.
struct ReservedSlot<'pool> {
    pool: &'pool ReaderPool,
    armed: bool,
}

impl Drop for ReservedSlot<'_> {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let mut state = self
            .pool
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        state.created = state.created.saturating_sub(1);
        self.pool.returned.notify_one();
    }
}

impl ReaderPool {
    /// Opens the first read-only connection on `path`; additional connections
    /// up to `budget.reader_count(profile)` open lazily on concurrent demand.
    /// The writer must have opened the file first: a reader cannot create it,
    /// and it inherits the WAL mode the writer persisted.
    pub(crate) fn open(
        path: &Path,
        profile: Profile,
        budget: PoolBudget,
    ) -> Result<Self, StorageError> {
        let max_readers = budget.reader_count(profile).max(1);
        let first = Self::open_one(path, profile, budget)?;
        let mut idle = Vec::with_capacity(max_readers);
        idle.push(first);
        Ok(Self {
            path: path.to_path_buf(),
            profile,
            budget,
            max_readers,
            state: Mutex::new(PoolState { idle, created: 1 }),
            returned: Condvar::new(),
        })
    }

    fn open_one(
        path: &Path,
        profile: Profile,
        budget: PoolBudget,
    ) -> Result<Box<Connection>, StorageError> {
        let flags = OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_URI;
        let conn =
            Connection::open_with_flags(path, flags).map_err(|err| StorageError::Failed {
                what: format!("could not open a reader on {}: {err}", path.display()),
            })?;
        pragmas::configure_reader_with(&conn, profile, budget)?;
        Ok(Box::new(conn))
    }

    /// Waits at most [`BUSY_TIMEOUT_MS`] for a free reader.
    pub(crate) fn checkout(&self) -> Result<Reader<'_>, StorageError> {
        self.checkout_within(Duration::from_millis(BUSY_TIMEOUT_MS))
    }

    fn checkout_within(&self, wait: Duration) -> Result<Reader<'_>, StorageError> {
        self.checkout_with_open(wait, || {
            Self::open_one(&self.path, self.profile, self.budget)
        })
    }

    fn checkout_with_open(
        &self,
        wait: Duration,
        mut open: impl FnMut() -> Result<Box<Connection>, StorageError>,
    ) -> Result<Reader<'_>, StorageError> {
        let deadline = Instant::now() + wait;
        let mut state = self.lock()?;
        let mut open_failed = false;
        loop {
            if let Some(conn) = state.idle.pop() {
                return Ok(Reader {
                    pool: self,
                    conn: Some(conn),
                });
            }
            if !open_failed && state.created < self.max_readers {
                state.created += 1;
                drop(state);
                let mut reserved = ReservedSlot {
                    pool: self,
                    armed: true,
                };
                match open() {
                    Ok(conn) => {
                        reserved.armed = false;
                        return Ok(Reader {
                            pool: self,
                            conn: Some(conn),
                        });
                    }
                    Err(err) => {
                        // A database file unlinked after open cannot spawn new
                        // readers, but at least one reader is already open and
                        // will return to `idle`.
                        eprintln!("memry-core: lazy reader open fell back to wait: {err}");
                        open_failed = true;
                        state = self.lock()?;
                        reserved.armed = false;
                        state.created = state.created.saturating_sub(1);
                        // Re-check `idle` immediately: a reader returned while
                        // `open` was running already fired `notify_one()`.
                        if let Some(conn) = state.idle.pop() {
                            return Ok(Reader {
                                pool: self,
                                conn: Some(conn),
                            });
                        }
                    }
                }
            }
            let Some(left) = deadline.checked_duration_since(Instant::now()) else {
                return Err(StorageError::Failed {
                    what: "read pool exhausted".to_owned(),
                });
            };
            state = self
                .returned
                .wait_timeout(state, left)
                .map_err(|_| poisoned())?
                .0;
        }
    }

    /// Shrinks idle readers' SQLite caches and closes excess idle readers above
    /// one so an idle or memory-pressured vault drops back to a single reader.
    pub(crate) fn shrink_memory(&self) {
        if let Ok(mut state) = self.state.lock() {
            Self::shrink_state(&mut state);
        }
    }

    /// Non-blocking [`Self::shrink_memory`], for memory-warning handlers.
    pub(crate) fn try_shrink_memory(&self) {
        if let Ok(mut state) = self.state.try_lock() {
            Self::shrink_state(&mut state);
        }
    }

    fn shrink_state(state: &mut PoolState) {
        // Keep one reader open so `created >= 1` holds even if the file is
        // later unlinked; close every extra idle reader.
        while state.idle.len() > 1 {
            if let Some(conn) = state.idle.pop() {
                crate::domain::attachment_body_names::release_connection(&conn);
                state.created = state.created.saturating_sub(1);
                drop(conn);
            }
        }
        for conn in &state.idle {
            let _ = conn.execute_batch("PRAGMA shrink_memory");
        }
    }

    #[cfg(test)]
    pub(crate) fn created_count(&self) -> usize {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .created
    }

    fn lock(&self) -> Result<MutexGuard<'_, PoolState>, StorageError> {
        self.state.lock().map_err(|_| poisoned())
    }
}

impl Drop for ReaderPool {
    fn drop(&mut self) {
        let state = self
            .state
            .get_mut()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for conn in state.idle.iter() {
            crate::domain::attachment_body_names::release_connection(conn);
        }
    }
}

fn poisoned() -> StorageError {
    StorageError::Failed {
        what: "the read pool mutex was poisoned".to_owned(),
    }
}

impl std::ops::Deref for Reader<'_> {
    type Target = Connection;

    fn deref(&self) -> &Connection {
        self.conn
            .as_ref()
            .expect("a reader holds its connection until it drops")
    }
}

impl Drop for Reader<'_> {
    fn drop(&mut self) {
        let Some(conn) = self.conn.take() else { return };
        // A closure that left a read transaction open would pin a WAL snapshot
        // and stall checkpoints for as long as the pool lives.
        if !conn.is_autocommit() {
            let _ = conn.execute_batch("ROLLBACK");
        }
        // A poisoned pool mutex means another thread panicked inside `checkout`
        // itself; the connection is dropped rather than returned, and the pool
        // shrinks by one. Nothing in `checkout` can panic today.
        if let Ok(mut state) = self.pool.state.lock() {
            state.idle.push(conn);
            self.pool.returned.notify_one();
        } else {
            crate::domain::attachment_body_names::release_connection(&conn);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_support::temp_dir;

    fn pool() -> (crate::storage::test_support::TempDir, ReaderPool) {
        let dir = temp_dir("pool");
        let path = dir.path().join("data.db");
        // The writer creates the file and persists WAL, as `Db::open` does.
        let writer = Connection::open(&path).expect("create");
        let _mode: String = writer
            .query_row("PRAGMA journal_mode=WAL", [], |row| row.get(0))
            .expect("wal");
        let pool = ReaderPool::open(&path, Profile::Data, PoolBudget::PLATFORM).expect("pool");
        // Keep the writer alive: the last connection closing checkpoints and
        // removes the -wal and -shm a reader opened against.
        std::mem::forget(writer);
        (dir, pool)
    }

    #[test]
    fn the_pool_holds_four_readers_and_a_fifth_waits_then_fails() {
        let (_dir, pool) = pool();
        let held: Vec<_> = (0..READER_COUNT)
            .map(|_| pool.checkout().expect("a free reader"))
            .collect();

        let started = Instant::now();
        let refused = pool.checkout_within(Duration::from_millis(60));

        assert!(matches!(
            refused,
            Err(StorageError::Failed { ref what }) if what == "read pool exhausted"
        ));
        assert!(started.elapsed() >= Duration::from_millis(50));
        drop(held);
        pool.checkout()
            .expect("a reader is back after the guards drop");
    }

    #[test]
    fn a_reader_comes_back_after_a_panic_inside_its_closure() {
        let (_dir, pool) = pool();
        for _ in 0..READER_COUNT * 2 {
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let _reader = pool.checkout().expect("reader");
                panic!("a reader closure panics");
            }));
            assert!(outcome.is_err());
        }
        // Eight panics through a pool of four: every reader came back each time.
        let held: Vec<_> = (0..READER_COUNT)
            .map(|_| pool.checkout().expect("reader"))
            .collect();
        assert_eq!(held.len(), READER_COUNT);
    }

    #[test]
    fn a_reader_that_left_a_transaction_open_is_rolled_back_on_return() {
        let (_dir, pool) = pool();
        {
            let reader = pool.checkout().expect("reader");
            reader.execute_batch("BEGIN").expect("begin");
            assert!(!reader.is_autocommit());
        }
        let held: Vec<_> = (0..READER_COUNT)
            .map(|_| pool.checkout().expect("reader"))
            .collect();
        assert!(held.iter().all(|reader| reader.is_autocommit()));
    }

    #[test]
    fn readers_open_lazily_on_concurrent_demand_and_shrink_back_to_one() {
        let (_dir, pool) = pool();
        assert_eq!(pool.created_count(), 1, "only one reader opens eagerly");

        // Sequential checkouts reuse the first reader without growing the pool.
        for _ in 0..READER_COUNT * 2 {
            let _reader = pool.checkout().expect("sequential reader");
        }
        assert_eq!(pool.created_count(), 1);

        // Concurrent checkouts grow lazily up to READER_COUNT.
        let held: Vec<_> = (0..READER_COUNT)
            .map(|_| pool.checkout().expect("concurrent reader"))
            .collect();
        assert_eq!(pool.created_count(), READER_COUNT);
        drop(held);

        pool.shrink_memory();
        assert_eq!(pool.created_count(), 1);
    }

    #[test]
    fn a_reader_returned_during_a_failed_lazy_open_is_claimed_without_waiting() {
        let (_dir, pool) = pool();
        let mut r1 = Some(pool.checkout().expect("first reader"));
        assert_eq!(pool.created_count(), 1);

        // Return `r1` while lazy `open` is running and failing (as happens when
        // another thread returns the first reader while `open_one` fails on an
        // unlinked DB). With `Duration::ZERO`, falling straight into
        // `wait_timeout` without re-checking `idle` would falsely exhaust.
        let claimed = pool.checkout_with_open(Duration::ZERO, || {
            drop(r1.take());
            Err(StorageError::Failed {
                what: "simulated unlinked file".to_owned(),
            })
        });
        assert!(
            claimed.is_ok(),
            "must claim the returned reader immediately without sleeping"
        );
        assert_eq!(pool.created_count(), 1);
    }

    #[test]
    fn an_unwinding_lazy_open_releases_its_reserved_slot() {
        let (_dir, pool) = pool();
        let _r1 = pool.checkout().expect("first reader");
        assert_eq!(pool.created_count(), 1);

        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _ = pool.checkout_with_open(Duration::ZERO, || {
                panic!("simulated unwind during open_one");
            });
        }));
        assert!(outcome.is_err());
        assert_eq!(
            pool.created_count(),
            1,
            "the reserved slot was released on unwind"
        );
    }
}
