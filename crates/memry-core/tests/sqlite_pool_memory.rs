//! Bounded SQLite page-cache memory across desktop and mobile pool budgets,
//! single-connection `vectors.db`, and `shrink_memory` / `release_sqlite_memory`.
//!
//! Own test binary because `sqlite3_status64(SQLITE_STATUS_MEMORY_USED)` is
//! process-wide and would observe parallel tests in the shared integration binary.

use std::sync::{Arc, Barrier};

use memry_core::api::errors::StorageError;
use memry_core::storage::connection::{Db, PoolBudget, Profile};
use memry_core::storage::vector_db::{self, NoteState, VECTOR_BYTES, VectorBytes, VectorStore};
use memry_core::storage::{open_data, open_index, release_sqlite_memory};

const NOW: i64 = 1_760_000_000_000;
const MIB: i64 = 1_048_576;

fn sqlite_memory_bytes() -> i64 {
    let (mut now, mut high) = (0i64, 0i64);
    // SAFETY: `sqlite3_status64` writes two i64 outputs and is thread-safe.
    unsafe {
        rusqlite::ffi::sqlite3_status64(
            rusqlite::ffi::SQLITE_STATUS_MEMORY_USED,
            &raw mut now,
            &raw mut high,
            0,
        );
    }
    now
}

fn failed(err: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: err.to_string(),
    }
}

/// Seeds `data.db`, `index.db`, and `vectors.db` with enough pages (>20 MiB each)
/// that the old `-8000`/`-16000` KiB x 5-connection pools exceed 90–140 MiB,
/// while right-sized pools stay tightly bounded.
fn seed_large_tables(dir: &std::path::Path) {
    let payload_blob = "x".repeat(4_000);
    let data = open_data(&dir.join("data.db")).expect("open data");
    data.call_blocking(|conn| {
        let tx = conn.unchecked_transaction().map_err(failed)?;
        let mut ins = tx
            .prepare(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
                 VALUES ('note', ?1, ?2, 'full', ?3)",
            )
            .map_err(failed)?;
        for i in 0..5_500 {
            ins.execute(rusqlite::params![format!("n-{i:05}"), payload_blob, NOW])
                .map_err(failed)?;
        }
        drop(ins);
        tx.commit().map_err(failed)
    })
    .expect("seed data");
    drop(data);

    let fts_body = "architecture compaction milestone encryption indexing protocol ".repeat(65);
    let idx = open_index(&dir.join("index.db")).expect("open index");
    idx.db
        .call_blocking(|conn| {
            let tx = conn.unchecked_transaction().map_err(failed)?;
            let mut ins = tx
                .prepare(
                    "INSERT INTO fts_notes (id, title, content, tags) VALUES (?1, ?2, ?3, 't')",
                )
                .map_err(failed)?;
            for i in 0..5_500 {
                ins.execute(rusqlite::params![
                    format!("n-{i:05}"),
                    format!("Note {i}"),
                    fts_body
                ])
                .map_err(failed)?;
            }
            drop(ins);
            tx.commit().map_err(failed)
        })
        .expect("seed index");
    drop(idx);

    let vec_bytes: VectorBytes = [0x3Cu8; VECTOR_BYTES];
    let vdb = vector_db::open(&dir.join("vectors.db"), true)
        .expect("open vectors")
        .expect("opted in");
    vdb.call_blocking(|conn| {
        let tx = conn.unchecked_transaction().map_err(failed)?;
        let store = VectorStore::new(&tx);
        for i in 0..5_500 {
            let state = NoteState {
                note_id: format!("n-{i:05}"),
                vector_key: "v1".into(),
                input_version: 1,
                source_key: [1u8; 32],
                window_count: 3,
            };
            store.replace_note(&state, &[vec_bytes, vec_bytes, vec_bytes], NOW)?;
        }
        tx.commit().map_err(failed)
    })
    .expect("seed vectors");
    drop(vdb);
}

fn warm_all_connections(db: &Db, reader_threads: usize, sql: &'static str) {
    let w: i64 = db
        .call_blocking(|c| c.query_row(sql, [], |r| r.get(0)).map_err(failed))
        .expect("warm writer");
    assert!(w > 0);
    if reader_threads == 0 {
        let r: i64 = db
            .read_blocking(|c| c.query_row(sql, [], |r| r.get(0)).map_err(failed))
            .expect("warm single-conn reader");
        assert_eq!(r, w);
        return;
    }
    let barrier = Arc::new(Barrier::new(reader_threads));
    std::thread::scope(|scope| {
        for _ in 0..reader_threads {
            let db = db.clone();
            let barrier = Arc::clone(&barrier);
            scope.spawn(move || {
                db.read_blocking(|c| {
                    barrier.wait();
                    let r: i64 = c.query_row(sql, [], |r| r.get(0)).map_err(failed)?;
                    assert_eq!(r, w);
                    Ok(())
                })
                .expect("warm pooled reader");
            });
        }
    });
}

#[test]
fn desktop_and_mobile_pools_stay_within_sqlite_memory_budgets_and_shrink_on_pressure() {
    let dir = tempfile::tempdir().expect("tempdir");
    seed_large_tables(dir.path());
    release_sqlite_memory();

    // 1. Desktop budget (`data.db` + `index.db`, 4 lazy readers each).
    // Before right-sizing: 5x8 MiB + 5x16 MiB ~= 110–130 MiB SQLite memory.
    {
        let data = Db::open_with_budget(
            &dir.path().join("data.db"),
            Profile::Data,
            PoolBudget::DESKTOP,
        )
        .expect("desktop data");
        let idx = Db::open_with_budget(
            &dir.path().join("index.db"),
            Profile::Index,
            PoolBudget::DESKTOP,
        )
        .expect("desktop index");

        warm_all_connections(
            &data,
            PoolBudget::DESKTOP.max_readers,
            "SELECT SUM(length(payload)) FROM sync_items",
        );
        warm_all_connections(
            &idx,
            PoolBudget::DESKTOP.max_readers,
            "SELECT SUM(length(content)) FROM fts_notes",
        );

        let warmed = sqlite_memory_bytes();
        // 18 MiB configured cache budget + ~25% PgHdr/statement overhead <= 28 MiB.
        assert!(
            warmed < 28 * MIB,
            "desktop SQLite memory exceeded 28 MiB budget: {:.2} MiB",
            warmed as f64 / MIB as f64
        );

        data.shrink_memory();
        idx.shrink_memory();
        release_sqlite_memory();
        let shrunk = sqlite_memory_bytes();
        assert!(
            shrunk < 4 * MIB && shrunk < warmed / 4,
            "desktop shrink_memory did not reclaim caches: warmed={:.2} MiB shrunk={:.2} MiB",
            warmed as f64 / MIB as f64,
            shrunk as f64 / MIB as f64
        );
    }

    // 2. Mobile budget (`data.db` + `index.db` + single-connection `vectors.db`).
    // Before right-sizing: 5x8 + 5x16 + 5x8 ~= 140–170 MiB SQLite memory.
    {
        let data = Db::open_with_budget(
            &dir.path().join("data.db"),
            Profile::Data,
            PoolBudget::MOBILE,
        )
        .expect("mobile data");
        let idx = Db::open_with_budget(
            &dir.path().join("index.db"),
            Profile::Index,
            PoolBudget::MOBILE,
        )
        .expect("mobile index");
        let vdb = vector_db::open(&dir.path().join("vectors.db"), true)
            .expect("mobile vectors")
            .expect("opted in");

        warm_all_connections(
            &data,
            PoolBudget::MOBILE.max_readers,
            "SELECT SUM(length(payload)) FROM sync_items",
        );
        warm_all_connections(
            &idx,
            PoolBudget::MOBILE.max_readers,
            "SELECT SUM(length(content)) FROM fts_notes",
        );
        warm_all_connections(&vdb, 0, "SELECT SUM(length(embedding)) FROM note_vectors");

        let warmed = sqlite_memory_bytes();
        // 10 MiB configured cache budget + ~25% PgHdr/statement overhead <= 18 MiB.
        assert!(
            warmed < 18 * MIB,
            "mobile SQLite memory exceeded 18 MiB budget: {:.2} MiB",
            warmed as f64 / MIB as f64
        );

        data.shrink_memory();
        idx.shrink_memory();
        vdb.shrink_memory();
        release_sqlite_memory();
        let shrunk = sqlite_memory_bytes();
        assert!(
            shrunk < 4 * MIB && shrunk < warmed / 3,
            "mobile shrink_memory did not reclaim caches: warmed={:.2} MiB shrunk={:.2} MiB",
            warmed as f64 / MIB as f64,
            shrunk as f64 / MIB as f64
        );
    }
}
