use std::io::Read as _;
use std::path::Path;

use super::*;
use crate::storage::connection::{Db, Profile};
use crate::storage::index_db::open_or_rebuild;
use crate::storage::migrations::{INDEX_MIGRATIONS, latest_version, user_version};
use crate::storage::test_support::temp_dir;

const FIXTURE_DB: &[u8] = include_bytes!("../../tests/fixtures/index-vec-v7.db.gz");
const FIXTURE_ANSWERS: &str = include_str!("../../tests/fixtures/index-vec-v7.json");

fn count(conn: &Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |row| row.get(0)).expect(sql)
}

fn width(conn: &Connection, table: VecTable) -> Option<usize> {
    let sql: String = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE name = ?1",
            [table.name()],
            |row| row.get(0),
        )
        .unwrap_or_else(|err| panic!("{}: {err}", table.name()));
    declared_width(&sql)
}

fn exec(db: &Db, sql: &str) {
    db.call_blocking(|conn| conn.execute_batch(sql).map_err(failed))
        .expect(sql);
}

fn unit(seed: f32) -> Vec<f32> {
    let raw: Vec<f32> = (0..EMBEDDING_DIMENSION)
        .map(|i| (seed + i as f32).sin())
        .collect();
    let norm = raw.iter().map(|v| v * v).sum::<f32>().sqrt();
    raw.into_iter().map(|v| v / norm).collect()
}

fn put(db: &Db, table: VecTable, id: &str, vector: &[f32]) {
    let blob = to_blob(vector);
    db.call_blocking(|conn| {
        conn.execute(
            &format!(
                "INSERT INTO {} ({}, embedding) VALUES (?1, ?2)",
                table.name(),
                table.id_column()
            ),
            params![id, blob],
        )
        .map_err(failed)
    })
    .expect("insert a vector");
}

#[test]
fn a_new_index_has_every_vector_table_at_256_and_the_state_tables() {
    let dir = temp_dir("vec-new");
    let opened = open_or_rebuild(&dir.path().join("index.db")).expect("open");

    opened
        .db
        .call_blocking(|conn| {
            assert_eq!(user_version(conn)?, latest_version(INDEX_MIGRATIONS));
            for table in VecTable::ALL {
                assert_eq!(width(conn, table), Some(EMBEDDING_DIMENSION), "{table:?}");
            }
            for table in [
                "note_embedding_state",
                "image_embedding_state",
                "voice_embedding_state",
                "fts_inbox",
            ] {
                count(conn, &format!("SELECT COUNT(*) FROM {table}"));
            }
            Ok(())
        })
        .expect("read back");
}

#[test]
fn reopening_keeps_vectors_and_drops_nothing() {
    let dir = temp_dir("vec-reopen");
    let path = dir.path().join("index.db");
    let first = open_or_rebuild(&path).expect("first open");
    put(&first.db, VecTable::NoteSimilar, "a", &unit(1.0));
    drop(first);

    let second = open_or_rebuild(&path).expect("second open");
    let (stored, dropped) = second
        .db
        .call_blocking(|conn| {
            Ok((
                vector(conn, VecTable::NoteSimilar, "a")?,
                ensure_vec_tables(conn).map_err(failed)?,
            ))
        })
        .expect("read back");
    assert_eq!(stored, Some(unit(1.0)));
    assert!(dropped.is_empty(), "{dropped:?}");
}

#[test]
fn a_note_table_of_another_width_drops_the_three_note_tables_only() {
    let dir = temp_dir("vec-note-width");
    let path = dir.path().join("index.db");
    let first = open_or_rebuild(&path).expect("first open");
    put(&first.db, VecTable::NoteSimilar, "a", &unit(1.0));
    put(&first.db, VecTable::Images, "a/x.png", &unit(2.0));
    exec(
        &first.db,
        "INSERT INTO note_embedding_state VALUES ('a', 6, 0);
         INSERT INTO image_embedding_state VALUES ('a', 'x.png', '1-2|0', 2);
         DROP TABLE vec_notes;
         CREATE VIRTUAL TABLE vec_notes USING vec0(
           note_id TEXT PRIMARY KEY, embedding float[384] distance_metric=cosine);",
    );
    drop(first);

    let second = open_or_rebuild(&path).expect("second open");
    second
        .db
        .call_blocking(|conn| {
            assert_eq!(width(conn, VecTable::Notes), Some(EMBEDDING_DIMENSION));
            assert_eq!(count(conn, "SELECT COUNT(*) FROM vec_note_similar"), 0);
            assert_eq!(vector(conn, VecTable::Images, "a/x.png")?, Some(unit(2.0)));
            // The reconcile re-embeds a note with no vector; its state row stays,
            // as in Electron.
            assert_eq!(count(conn, "SELECT COUNT(*) FROM note_embedding_state"), 1);
            assert_eq!(count(conn, "SELECT COUNT(*) FROM image_embedding_state"), 1);
            Ok(())
        })
        .expect("read back");
}

#[test]
fn an_image_or_voice_table_of_another_width_is_dropped_with_its_state() {
    let dir = temp_dir("vec-image-width");
    let path = dir.path().join("index.db");
    let first = open_or_rebuild(&path).expect("first open");
    put(&first.db, VecTable::Notes, "a", &unit(1.0));
    exec(
        &first.db,
        "INSERT INTO note_embedding_state VALUES ('a', 6, 0);
         INSERT INTO image_embedding_state VALUES ('a', 'x.png', '1-2|0', 2);
         INSERT INTO voice_embedding_state VALUES ('v', 'transcript', 1, 1);
         DROP TABLE vec_images;
         CREATE VIRTUAL TABLE vec_images USING vec0(
           image_key TEXT PRIMARY KEY, embedding float[768] distance_metric=cosine);
         DROP TABLE vec_voice;
         CREATE VIRTUAL TABLE vec_voice USING vec0(
           chunk_id TEXT PRIMARY KEY, embedding float[384] distance_metric=cosine);",
    );
    drop(first);

    let second = open_or_rebuild(&path).expect("second open");
    second
        .db
        .call_blocking(|conn| {
            assert_eq!(width(conn, VecTable::Images), Some(EMBEDDING_DIMENSION));
            assert_eq!(width(conn, VecTable::Voice), Some(EMBEDDING_DIMENSION));
            assert_eq!(count(conn, "SELECT COUNT(*) FROM image_embedding_state"), 0);
            assert_eq!(count(conn, "SELECT COUNT(*) FROM voice_embedding_state"), 0);
            assert_eq!(vector(conn, VecTable::Notes, "a")?, Some(unit(1.0)));
            assert_eq!(count(conn, "SELECT COUNT(*) FROM note_embedding_state"), 1);
            Ok(())
        })
        .expect("read back");
}

/// A vec0 table whose shadow table is gone cannot be dropped or read: a defect of
/// this file, the same on every launch. The index is derived, so it is set aside
/// and rebuilt rather than left to fail the vault open forever.
#[test]
fn a_vec_table_that_cannot_be_dropped_sends_the_index_to_the_rebuild_path() {
    let dir = temp_dir("vec-defect");
    let path = dir.path().join("index.db");
    let first = open_or_rebuild(&path).expect("first open");
    put(&first.db, VecTable::Notes, "a", &unit(1.0));
    exec(
        &first.db,
        "DROP TABLE vec_images;
         CREATE VIRTUAL TABLE vec_images USING vec0(
           image_key TEXT PRIMARY KEY, embedding float[768] distance_metric=cosine);
         DROP TABLE vec_images_info;",
    );
    drop(first);

    let second = open_or_rebuild(&path).expect("a vec defect must not fail the open");

    assert!(
        second
            .rebuild_reason
            .as_deref()
            .is_some_and(|reason| reason.contains("vector table")),
        "{:?}",
        second.rebuild_reason
    );
    second
        .db
        .call_blocking(|conn| {
            for table in VecTable::ALL {
                assert_eq!(width(conn, table), Some(EMBEDDING_DIMENSION), "{table:?}");
            }
            assert_eq!(vector(conn, VecTable::Notes, "a")?, None, "rebuilt empty");
            Ok(())
        })
        .expect("read back");
    drop(second);
    let third = open_or_rebuild(&path).expect("and the next launch opens");
    assert!(third.rebuild_reason.is_none());
}

/// A lock is the environment's fault: it must stay an error so the index is not
/// thrown away for it.
#[test]
fn a_locked_index_is_busy_not_a_vec_defect() {
    let dir = temp_dir("vec-busy");
    let path = dir.path().join("index.db");
    let first = open_or_rebuild(&path).expect("first open");
    exec(&first.db, "DROP TABLE vec_voice");
    drop(first);
    let mut conn = Connection::open(&path).expect("conn");
    conn.busy_timeout(std::time::Duration::ZERO)
        .expect("no wait");
    let holder = Connection::open(&path).expect("holder");
    holder.execute_batch("BEGIN IMMEDIATE").expect("lock");

    let err = ensure_vec_tables(&mut conn).expect_err("the create needs the write lock");

    assert!(
        matches!(&err, rusqlite::Error::SqliteFailure(f, _) if f.code == rusqlite::ErrorCode::DatabaseBusy),
        "{err:?}"
    );
    assert!(!crate::storage::index_db::is_migration_defect(&err));
}

#[test]
fn only_the_tables_that_existed_are_reported_dropped() {
    let dir = temp_dir("vec-dropped");
    let path = dir.path().join("index.db");
    let first = open_or_rebuild(&path).expect("first open");
    exec(
        &first.db,
        "DROP TABLE vec_notes;
         DROP TABLE vec_note_chunks;
         DROP TABLE vec_note_similar;
         CREATE VIRTUAL TABLE vec_notes USING vec0(
           note_id TEXT PRIMARY KEY, embedding float[384] distance_metric=cosine);",
    );

    let dropped = first
        .db
        .call_blocking(|conn| ensure_vec_tables(conn).map_err(failed))
        .expect("ensure");

    assert_eq!(dropped, ["vec_notes"]);
}

#[test]
fn nearest_answers_closest_first_and_caps_k() {
    let dir = temp_dir("vec-nearest");
    let opened = open_or_rebuild(&dir.path().join("index.db")).expect("open");
    for (id, seed) in [("far", 40.0), ("same", 1.0), ("near", 1.05)] {
        put(&opened.db, VecTable::NoteSimilar, id, &unit(seed));
    }

    let (top, all, none) = opened
        .db
        .call_blocking(|conn| {
            Ok((
                nearest(conn, VecTable::NoteSimilar, &unit(1.0), 2)?,
                nearest(conn, VecTable::NoteSimilar, &unit(1.0), usize::MAX)?,
                nearest(conn, VecTable::NoteSimilar, &unit(1.0), 0)?,
            ))
        })
        .expect("query");

    let ids: Vec<&str> = top.iter().map(|(id, _)| id.as_str()).collect();
    assert_eq!(ids, ["same", "near"]);
    assert!(top[0].1.abs() < 1e-6, "{top:?}");
    assert_eq!(all.len(), 3);
    assert!(none.is_empty());
}

#[test]
fn a_blob_that_is_not_whole_floats_is_no_vector() {
    assert_eq!(from_blob(&[0, 0, 128]), None);
    assert_eq!(from_blob(&to_blob(&[1.5, -2.0])), Some(vec![1.5, -2.0]));
}

#[test]
fn vectors_by_ids_batches_across_chunk_boundary_with_point_plan_and_exact_parity() {
    use rusqlite::trace::{TraceEvent, TraceEventCodes};
    use std::cell::Cell;

    thread_local! {
        static VEC_STMTS: Cell<usize> = const { Cell::new(0) };
    }
    fn on_stmt(event: TraceEvent<'_>) {
        if matches!(event, TraceEvent::Stmt(_, sql) if !sql.starts_with("-- ")) {
            VEC_STMTS.with(|c| c.set(c.get() + 1));
        }
    }

    let dir = temp_dir("vec-batch");
    let opened = open_or_rebuild(&dir.path().join("index.db")).expect("open");
    let total = 620usize;
    opened
        .db
        .call_blocking(|conn| {
            let tx = nested_tx::begin(conn).map_err(failed)?;
            let mut stmt = tx
                .prepare("INSERT INTO vec_note_similar (note_id, embedding) VALUES (?1, ?2)")
                .map_err(failed)?;
            for i in 0..total {
                let id = format!("n-{i:04}");
                let blob = to_blob(&unit(i as f32 + 1.0));
                stmt.execute(params![id, blob]).map_err(failed)?;
            }
            drop(stmt);
            tx.commit().map_err(failed)
        })
        .expect("seed vectors");

    opened
        .db
        .call_blocking(|conn| {
            // Empty input runs zero statements.
            VEC_STMTS.with(|c| c.set(0));
            conn.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(on_stmt));
            let empty = vectors_by_ids(conn, VecTable::NoteSimilar, &[])?;
            conn.trace_v2(TraceEventCodes::empty(), None);
            assert!(empty.is_empty());
            assert_eq!(VEC_STMTS.with(Cell::get), 0);

            // Verify vec0 chooses POINT plan (not FULLSCAN) via json_each equality join.
            let plan: Vec<String> = conn
                .prepare(
                    "EXPLAIN QUERY PLAN
                     SELECT q.value, v.embedding
                       FROM json_each(?1) q
                       JOIN vec_note_similar v ON v.note_id = q.value",
                )
                .map_err(failed)?
                .query_map(params!["[\"n-0001\",\"n-0002\"]"], |row| row.get(3))
                .map_err(failed)?
                .collect::<Result<_, _>>()
                .map_err(failed)?;
            // `sqlite-vec` encodes VEC0_QUERY_PLAN_POINT as idxStr starting with '2'
            // (`:2!___`) and VEC0_QUERY_PLAN_FULLSCAN as `:3`.
            assert!(
                plan.iter()
                    .any(|line| line.contains("SCAN v VIRTUAL TABLE INDEX") && line.contains(":2")),
                "expected VEC0_QUERY_PLAN_POINT (idxStr :2...), got {plan:#?}"
            );

            // Query >500 ids including duplicates and missing ids.
            let mut query_owned: Vec<String> = (0..total).map(|i| format!("n-{i:04}")).collect();
            query_owned.push("n-0001".to_owned());
            query_owned.push("missing-a".to_owned());
            query_owned.push("missing-b".to_owned());
            let query_refs: Vec<&str> = query_owned.iter().map(String::as_str).collect();

            VEC_STMTS.with(|c| c.set(0));
            conn.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(on_stmt));
            let batched = vectors_by_ids(conn, VecTable::NoteSimilar, &query_refs)?;
            conn.trace_v2(TraceEventCodes::empty(), None);
            let stmts = VEC_STMTS.with(Cell::get);
            // 622 unique ids -> 2 chunks of <=500 (note: vec0 also runs internal shadow-table
            // statements per lookup, so trace_v2 only traces top-level prepared statements).
            assert_eq!(stmts, 2, "expected 2 batched statements, got {stmts}");
            assert_eq!(batched.len(), total);
            assert!(!batched.contains_key("missing-a"));
            for i in [0usize, 1, 499, 500, 619] {
                let id = format!("n-{i:04}");
                assert_eq!(
                    batched.get(&id),
                    vector(conn, VecTable::NoteSimilar, &id)?.as_ref()
                );
            }
            Ok(())
        })
        .expect("vectors_by_ids checks");
}

fn unpack_fixture(path: &Path) {
    let mut bytes = Vec::new();
    flate2::read::GzDecoder::new(FIXTURE_DB)
        .read_to_end(&mut bytes)
        .expect("gunzip the fixture");
    std::fs::write(path, bytes).expect("write the fixture");
}

/// An index at migration 7 holding vec0 rows that Electron's sqlite-vec wrote
/// (`apps/desktop/scripts/vec-index-oracle/generate.cjs`) migrates in place, keeps
/// every vector, drops its 768-wide `vec_images`, and answers Electron's `k = 30`
/// query with Electron's ids and distances.
#[test]
fn an_index_with_electron_vectors_survives_the_migration_and_answers_like_electron() {
    let dir = temp_dir("vec-fixture");
    let path = dir.path().join("index.db");
    unpack_fixture(&path);
    let oracle: serde_json::Value = serde_json::from_str(FIXTURE_ANSWERS).expect("answers");
    let k = oracle["k"].as_u64().expect("k") as usize;
    let queries: Vec<Vec<f32>> = oracle["queries"]
        .as_array()
        .expect("queries")
        .iter()
        .map(|q| {
            q.as_array()
                .expect("a query")
                .iter()
                .map(|v| v.as_f64().expect("a number") as f32)
                .collect()
        })
        .collect();

    let opened = open_or_rebuild(&path).expect("open");
    assert!(
        opened.rebuild_reason.is_none(),
        "{:?}",
        opened.rebuild_reason
    );
    opened
        .db
        .call_blocking(|conn| {
            assert_eq!(user_version(conn)?, latest_version(INDEX_MIGRATIONS));
            assert_eq!(width(conn, VecTable::Images), Some(EMBEDDING_DIMENSION));
            assert_eq!(count(conn, "SELECT COUNT(*) FROM vec_images"), 0);
            assert_eq!(count(conn, "SELECT COUNT(*) FROM voice_embedding_state"), 6);
            assert_eq!(
                vector(conn, VecTable::NoteSimilar, "n03")?.as_ref(),
                Some(&queries[0])
            );
            for table in [
                VecTable::Notes,
                VecTable::NoteChunks,
                VecTable::NoteSimilar,
                VecTable::Voice,
            ] {
                let rows = oracle["rows"][table.name()].as_i64().expect("rows");
                let stored = count(conn, &format!("SELECT COUNT(*) FROM {}", table.name()));
                assert_eq!(stored, rows, "{table:?}");
                for (query, expected) in queries
                    .iter()
                    .zip(oracle["answers"][table.name()].as_array().expect("answers"))
                {
                    let expected: Vec<(String, f64)> = expected
                        .as_array()
                        .expect("an answer")
                        .iter()
                        .map(|hit| {
                            (
                                hit[0].as_str().expect("id").to_owned(),
                                hit[1].as_f64().expect("distance"),
                            )
                        })
                        .collect();
                    let actual = nearest(conn, table, query, k)?;
                    let ids = |hits: &[(String, f64)]| -> Vec<String> {
                        hits.iter().map(|(id, _)| id.clone()).collect()
                    };
                    assert_eq!(ids(&actual), ids(&expected), "{table:?}");
                    for ((_, got), (id, want)) in actual.iter().zip(&expected) {
                        assert!((got - want).abs() < 1e-6, "{table:?} {id}: {got} vs {want}");
                    }
                }
            }
            Ok(())
        })
        .expect("read back");
}

/// The fixture is what the test above takes it for: an index at migration 7 with
/// a `vec_images` from an older model.
#[test]
fn the_fixture_is_an_index_at_migration_7_with_a_768_wide_image_table() {
    let dir = temp_dir("vec-fixture-raw");
    let path = dir.path().join("index.db");
    unpack_fixture(&path);
    let db = Db::open_with(&path, Profile::Index).expect("open");
    db.call_blocking(|conn| {
        assert_eq!(user_version(conn)?, 7);
        assert_eq!(width(conn, VecTable::Images), Some(768));
        Ok(())
    })
    .expect("read back");
}
