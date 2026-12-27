use super::*;

#[test]
fn fts5_is_compiled_in() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| {
        conn.execute_batch("CREATE VIRTUAL TABLE probe USING fts5(body)")
            .map_err(failed)
    })
    .expect("fts5 virtual table");
}

#[test]
fn an_in_memory_read_refuses_a_write_and_the_writer_works_again_after() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| conn.execute_batch("CREATE TABLE t (x)").map_err(failed))
        .expect("create");

    let refused =
        db.read_blocking(|conn| conn.execute("INSERT INTO t VALUES (1)", []).map_err(failed));
    assert!(
        refused.is_err_and(|err| err.to_string().contains("readonly")),
        "a write inside a read closure must fail like it does on a pooled reader"
    );

    db.call_blocking(|conn| conn.execute("INSERT INTO t VALUES (1)", []).map_err(failed))
        .expect("the writer accepts writes again");
}

#[test]
fn foreign_keys_and_busy_timeout_are_set() {
    let db = Db::open_in_memory().expect("open");
    let (foreign_keys, busy_timeout): (i64, i64) = db
        .call_blocking(|conn| {
            let fk = conn
                .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
                .map_err(failed)?;
            let bt = conn
                .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
                .map_err(failed)?;
            Ok((fk, bt))
        })
        .expect("pragmas");

    assert_eq!(foreign_keys, 1);
    assert_eq!(busy_timeout, BUSY_TIMEOUT_MS as i64);
}

#[test]
fn a_file_backed_database_is_in_wal_mode() {
    let dir = crate::storage::test_support::temp_dir("connection-wal");
    let db = Db::open(&dir.path().join("data.db")).expect("open");
    let mode: String = db
        .call_blocking(|conn| {
            conn.query_row("PRAGMA journal_mode", [], |row| row.get(0))
                .map_err(failed)
        })
        .expect("journal_mode");

    assert_eq!(mode, "wal");
}

#[tokio::test]
async fn call_runs_statements_on_the_blocking_pool() {
    let db = Db::open_in_memory().expect("open");

    db.call(|conn| {
        conn.execute_batch("CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (7)")
            .map_err(failed)
    })
    .await
    .expect("write");

    // Two awaits in a row prove the guard was released between them: a lock
    // held across the first await would deadlock the second.
    let n: i64 = db
        .call(|conn| {
            conn.query_row("SELECT n FROM t", [], |row| row.get(0))
                .map_err(failed)
        })
        .await
        .expect("read");

    assert_eq!(n, 7);
}

fn failed(err: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: err.to_string(),
    }
}

fn file_db(label: &str) -> (crate::storage::test_support::TempDir, Db) {
    let dir = crate::storage::test_support::temp_dir(label);
    let db = Db::open(&dir.path().join("data.db")).expect("open");
    db.call_blocking(|conn| {
        conn.execute_batch("CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (1)")
            .map_err(failed)
    })
    .expect("seed");
    (dir, db)
}

#[test]
fn a_reader_sees_the_write_committed_before_it() {
    let (_dir, db) = file_db("read-your-writes");
    db.call_blocking(|conn| conn.execute("INSERT INTO t VALUES (2)", []).map_err(failed))
        .expect("write");

    let sum: i64 = db
        .read_blocking(|conn| {
            conn.query_row("SELECT SUM(n) FROM t", [], |row| row.get(0))
                .map_err(failed)
        })
        .expect("read");

    assert_eq!(sum, 3);
}

#[test]
fn a_reader_refuses_a_write_instead_of_corrupting() {
    let (_dir, db) = file_db("read-refuses-write");

    let refused = db.read_blocking(|conn| {
        conn.execute("INSERT INTO t VALUES (9)", [])
            .map(|_| ())
            .map_err(failed)
    });

    assert!(matches!(
        refused,
        Err(StorageError::Failed { ref what }) if what.contains("readonly")
    ));
    let count: i64 = db
        .call_blocking(|conn| {
            conn.query_row("SELECT COUNT(*) FROM t", [], |row| row.get(0))
                .map_err(failed)
        })
        .expect("count");
    assert_eq!(count, 1);
}

#[test]
fn a_reader_never_sees_an_uncommitted_write_and_does_not_wait_for_it() {
    let (_dir, db) = file_db("read-isolation");
    let writer = db.clone();
    let (started_tx, started_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let held = std::thread::spawn(move || {
        writer
            .call_blocking(|conn| {
                conn.execute_batch("BEGIN IMMEDIATE; INSERT INTO t VALUES (100)")
                    .map_err(failed)?;
                started_tx.send(()).expect("signal");
                release_rx.recv().expect("release");
                conn.execute_batch("ROLLBACK").map_err(failed)
            })
            .expect("writer")
    });
    started_rx.recv().expect("the writer holds its transaction");

    // The writer's mutex is held right now. A read through the writer would
    // block until `release`; the pool answers at once.
    let sum: i64 = db
        .read_blocking(|conn| {
            conn.query_row("SELECT SUM(n) FROM t", [], |row| row.get(0))
                .map_err(failed)
        })
        .expect("read");
    assert_eq!(sum, 1);

    release_tx.send(()).expect("release the writer");
    held.join().expect("writer thread");
}

#[test]
fn an_in_memory_database_reads_through_its_writer() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| {
        conn.execute_batch("CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (5)")
            .map_err(failed)
    })
    .expect("seed");

    let n: i64 = db
        .read_blocking(|conn| {
            conn.query_row("SELECT n FROM t", [], |row| row.get(0))
                .map_err(failed)
        })
        .expect("read");

    assert_eq!(n, 5);
}

#[tokio::test]
async fn read_runs_on_the_blocking_pool_and_agrees_with_call() {
    let (_dir, db) = file_db("read-async");
    db.call(|conn| conn.execute("INSERT INTO t VALUES (4)", []).map_err(failed))
        .await
        .expect("write");

    let sum: i64 = db
        .read(|conn| {
            conn.query_row("SELECT SUM(n) FROM t", [], |row| row.get(0))
                .map_err(failed)
        })
        .await
        .expect("read");

    assert_eq!(sum, 5);
}

#[test]
fn writer_and_reader_pragmas_follow_the_platform_pool_budget() {
    let (_dir, db) = file_db("pragmas");
    let query = |conn: &Connection| -> Result<(i64, i64, i64, i64), StorageError> {
        let get = |sql: &str| {
            conn.query_row(sql, [], |row| row.get::<_, i64>(0))
                .map_err(failed)
        };
        Ok((
            get("PRAGMA cache_size")?,
            get("PRAGMA temp_store")?,
            get("PRAGMA mmap_size")?,
            get("PRAGMA busy_timeout")?,
        ))
    };
    let from_writer = db.call_blocking(|conn| query(conn)).expect("writer");
    let from_reader = db.read_blocking(|conn| query(conn)).expect("reader");

    // temp_store 2 is MEMORY; mmap_size stays 0 (no SIGBUS on truncated pages).
    assert_eq!(
        from_writer,
        (
            PoolBudget::PLATFORM.writer_cache_kib(Profile::Data),
            2,
            0,
            BUSY_TIMEOUT_MS as i64,
        )
    );
    assert_eq!(
        from_reader,
        (
            PoolBudget::PLATFORM.reader_cache_kib(Profile::Data),
            2,
            0,
            BUSY_TIMEOUT_MS as i64,
        )
    );
}

#[test]
fn desktop_and_mobile_budgets_configure_index_and_vectors_profiles() {
    let dir = crate::storage::test_support::temp_dir("budget-profiles");
    let cache = |conn: &Connection| -> Result<i64, StorageError> {
        conn.query_row("PRAGMA cache_size", [], |row| row.get(0))
            .map_err(failed)
    };

    for budget in [PoolBudget::DESKTOP, PoolBudget::MOBILE] {
        for profile in [Profile::Data, Profile::Index] {
            let path = dir
                .path()
                .join(format!("{profile:?}-{}.db", budget.max_readers));
            let db = Db::open_with_budget(&path, profile, budget).expect("open");
            assert_eq!(
                db.call_blocking(|c| cache(c)).expect("writer"),
                budget.writer_cache_kib(profile)
            );
            assert_eq!(
                db.read_blocking(|c| cache(c)).expect("reader"),
                budget.reader_cache_kib(profile)
            );
        }
    }

    let vec_db =
        Db::open_with(&dir.path().join("vectors.db"), Profile::Vectors).expect("open vectors");
    assert!(
        vec_db.readers.is_none(),
        "vectors.db opens no pooled readers"
    );
    assert_eq!(
        vec_db.call_blocking(|c| cache(c)).expect("writer"),
        PoolBudget::PLATFORM.writer_cache_kib(Profile::Vectors)
    );
    vec_db
        .call_blocking(|c| {
            c.execute_batch("CREATE TABLE v (x INTEGER)")
                .map_err(failed)
        })
        .expect("create");
    let refused =
        vec_db.read_blocking(|c| c.execute("INSERT INTO v VALUES (1)", []).map_err(failed));
    assert!(
        refused.is_err_and(|err| err.to_string().contains("readonly")),
        "vectors.db read_blocking still enforces query_only"
    );
}

#[test]
fn shrink_memory_trims_excess_idle_readers_and_keeps_reads_working() {
    let (_dir, db) = file_db("shrink-memory");
    let pool = db.readers.as_ref().expect("reader pool");
    assert_eq!(pool.created_count(), 1, "starts with one lazy reader");

    let barrier = std::sync::Arc::new(std::sync::Barrier::new(PoolBudget::PLATFORM.max_readers));
    std::thread::scope(|scope| {
        for _ in 0..PoolBudget::PLATFORM.max_readers {
            let db = db.clone();
            let barrier = std::sync::Arc::clone(&barrier);
            scope.spawn(move || {
                db.read_blocking(|conn| {
                    barrier.wait();
                    let n: i64 = conn
                        .query_row("SELECT SUM(n) FROM t", [], |r| r.get(0))
                        .map_err(failed)?;
                    assert_eq!(n, 1);
                    Ok(())
                })
                .expect("concurrent read");
            });
        }
    });
    assert_eq!(pool.created_count(), PoolBudget::PLATFORM.max_readers);

    db.shrink_memory();
    assert_eq!(
        pool.created_count(),
        1,
        "shrink_memory closes excess idle readers down to one"
    );

    let sum: i64 = db
        .read_blocking(|conn| {
            conn.query_row("SELECT SUM(n) FROM t", [], |row| row.get(0))
                .map_err(failed)
        })
        .expect("read after shrink");
    assert_eq!(sum, 1);
}
