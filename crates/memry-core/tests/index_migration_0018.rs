//! Migration 0018 (`index.db`) upgrade, idempotency, pre-/post-`ANALYZE`
//! `EXPLAIN QUERY PLAN`, and functional parity tests for
//! `idx_block_link_refs_anchor` and `idx_note_fold_chunks_created_at`.

#![cfg(feature = "markdown")]

use memry_core::domain::fold_chunks::{self, ChunkKey};
use memry_core::domain::notes::{self, NewNote};
use memry_core::domain::search::portal_reads::{self, HostKind, PortalHost};
use memry_core::storage::index_db;
use memry_core::storage::migrations::{self, DATA_MIGRATIONS, INDEX_MIGRATIONS};
use rusqlite::{Connection, params};

const NOW: i64 = 1_760_000_000_000;

fn eqp_lines(conn: &Connection, sql: &str, params_slice: &[&dyn rusqlite::ToSql]) -> Vec<String> {
    let mut stmt = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .expect("explain");
    stmt.query_map(params_slice, |r| r.get::<_, String>(3))
        .expect("rows")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect")
}

fn chunk_key(hash: &str, lang: &str, model: &str) -> ChunkKey {
    ChunkKey {
        chunk_hash: hash.to_owned(),
        language: lang.to_owned(),
        model_id: model.to_owned(),
    }
}

fn add_note(data: &Connection, id: &str, title: &str, has_file: bool) {
    let new = NewNote {
        id,
        title,
        folder_path: None,
        content: "",
        tags: &[],
        properties: None,
        emoji: None,
    };
    notes::create(data, &new, "device-a", NOW).expect("create note");
    if has_file {
        data.execute(
            "INSERT INTO note_files (note_id, path, indexed_at) VALUES (?1, ?2, 0)",
            params![id, format!("{title}.md")],
        )
        .expect("file row");
    }
}

fn host(id: &str, title: &str, count: u32, kind: HostKind) -> PortalHost {
    PortalHost {
        note_id: id.to_owned(),
        title: title.to_owned(),
        path: format!("{title}.md"),
        count,
        kind,
    }
}

#[test]
fn upgrade_0017_to_0018_preserves_rows_and_watermarks_and_is_idempotent() {
    let dir = tempfile::Builder::new()
        .prefix("memry-idx0018-upgrade-")
        .tempdir()
        .expect("tempdir");
    let path = dir.path().join("index.db");

    {
        let mut conn = Connection::open(&path).expect("open");
        assert_eq!(
            migrations::run_atomic(&mut conn, &INDEX_MIGRATIONS[..17]).expect("0017"),
            17
        );
        conn.execute_batch(
            "INSERT INTO index_meta (key, value) VALUES ('watermark.fts_notes', '1760000009999');
             INSERT INTO block_link_refs (source_note_id, target_key, anchor, target)
               VALUES ('n-a', 'source', 'anc1', 'Source'),
                      ('n-b', 'memry://note/n-src', 'anc1', 'memry://note/n-src');
             INSERT INTO note_fold_chunks (chunk_hash, language, model_id, payload, created_at)
               VALUES ('h1', 'en', 'm1', '{\"lines\":[\"a\"]}', 1000),
                      ('h2', 'en', 'm1', '{\"lines\":[\"b\"]}', 2000);",
        )
        .expect("seed 0017 rows");
    }

    let opened = index_db::open_or_rebuild(&path).expect("open_or_rebuild");
    assert!(
        opened.rebuild_reason.is_none(),
        "must migrate in place: {:?}",
        opened.rebuild_reason
    );
    opened
        .db
        .call_blocking(|conn| {
            assert_eq!(
                migrations::user_version(conn)?,
                migrations::latest_version(INDEX_MIGRATIONS)
            );
            for idx in [
                "idx_block_link_refs_anchor",
                "idx_note_fold_chunks_created_at",
            ] {
                let exists: i64 = conn
                    .query_row(
                        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
                        [idx],
                        |r| r.get(0),
                    )
                    .expect("index check");
                assert_eq!(exists, 1, "missing index {idx}");
            }
            // Crash-window idempotent re-run of 0018 SQL.
            conn.execute_batch(INDEX_MIGRATIONS[17].sql)
                .expect("idempotent re-run");
            let watermark: String = conn
                .query_row(
                    "SELECT value FROM index_meta WHERE key = 'watermark.fts_notes'",
                    [],
                    |r| r.get(0),
                )
                .expect("watermark kept");
            assert_eq!(watermark, "1760000009999");
            let link_rows: i64 = conn
                .query_row("SELECT COUNT(*) FROM block_link_refs", [], |r| r.get(0))
                .expect("links kept");
            let fold_rows: i64 = conn
                .query_row("SELECT COUNT(*) FROM note_fold_chunks", [], |r| r.get(0))
                .expect("chunks kept");
            assert_eq!((link_rows, fold_rows), (2, 2));
            Ok(())
        })
        .expect("verify 0018");
}

#[test]
fn eqp_uses_new_indexes_pre_and_post_analyze() {
    let mut index = Connection::open_in_memory().expect("open");
    migrations::run_atomic(&mut index, INDEX_MIGRATIONS).expect("migrate");

    // Seed realistic rows across many targets, anchors, and timestamps so ANALYZE stats
    // reflect non-trivial cardinality and skewed anchors.
    let tx = index.unchecked_transaction().expect("tx");
    {
        let mut ins_link = tx
            .prepare(
                "INSERT INTO block_link_refs (source_note_id, target_key, anchor, target)
                 VALUES (?1, ?2, ?3, ?4)",
            )
            .expect("prepare link");
        for i in 0..2_000_u32 {
            let src = format!("src-{:04}", i % 400);
            let tkey = format!("target-{:03}", (i / 400) * 25 + (i % 25));
            let anchor = if i % 20 == 0 {
                "hot-anchor".to_owned()
            } else {
                format!("anc-{:04}", i % 500)
            };
            let target = format!("Target {:03}", (i / 400) * 25 + (i % 25));
            ins_link
                .execute(params![src, tkey, anchor, target])
                .expect("insert link");
        }
        let mut ins_chunk = tx
            .prepare(
                "INSERT INTO note_fold_chunks (chunk_hash, language, model_id, payload, created_at)
                 VALUES (?1, 'en', 'local', ?2, ?3)",
            )
            .expect("prepare chunk");
        let payload = format!("{{\"lines\":[\"{}\"]}}", "x".repeat(512));
        for i in 0..2_000_i64 {
            ins_chunk
                .execute(params![format!("hash-{i:05}"), payload, NOW + i * 1_000])
                .expect("insert chunk");
        }
    }
    tx.commit().expect("commit");

    let check = |conn: &Connection, phase: &str| {
        let link_plan = eqp_lines(
            conn,
            "SELECT source_note_id, target FROM block_link_refs
              WHERE anchor = ?1 AND source_note_id <> ?2",
            params!["anc-0042", "src-0001"],
        );
        let link_joined = link_plan.join(" | ");
        assert!(
            link_joined.contains("COVERING INDEX idx_block_link_refs_anchor"),
            "{phase} linking_notes expected covering index, got: {link_joined}"
        );
        assert!(
            !link_joined.contains("SCAN "),
            "{phase} linking_notes must not SCAN: {link_joined}"
        );
        assert!(
            !link_joined.contains("TEMP B-TREE"),
            "{phase} linking_notes must not use TEMP B-TREE: {link_joined}"
        );

        let hot_plan = eqp_lines(
            conn,
            "SELECT source_note_id, target FROM block_link_refs
              WHERE anchor = ?1 AND source_note_id <> ?2",
            params!["hot-anchor", "src-0001"],
        );
        let hot_joined = hot_plan.join(" | ");
        assert!(
            hot_joined.contains("COVERING INDEX idx_block_link_refs_anchor"),
            "{phase} hot anchor expected covering index, got: {hot_joined}"
        );

        let prune_plan = eqp_lines(
            conn,
            "DELETE FROM note_fold_chunks WHERE created_at < ?1",
            params![NOW + 50_000],
        );
        let prune_joined = prune_plan.join(" | ");
        assert!(
            prune_joined.contains("INDEX idx_note_fold_chunks_created_at"),
            "{phase} prune_older_than expected created_at index, got: {prune_joined}"
        );
        assert!(
            !prune_joined.contains("SCAN "),
            "{phase} prune_older_than must not SCAN: {prune_joined}"
        );
        assert!(
            !prune_joined.contains("TEMP B-TREE"),
            "{phase} prune_older_than must not use TEMP B-TREE: {prune_joined}"
        );
    };

    check(&index, "pre-ANALYZE");
    index.execute_batch("ANALYZE").expect("ANALYZE");
    check(&index, "post-ANALYZE");
}

#[test]
fn portal_reads_linking_notes_exact_parity_across_edge_cases() {
    let mut data = Connection::open_in_memory().expect("data");
    migrations::run(&mut data, DATA_MIGRATIONS).expect("data migrations");

    add_note(&data, "n-src", "Source", true);
    add_note(&data, "n-other", "Other", true);
    add_note(&data, "n-wiki", "Alpha Wiki", true);
    add_note(&data, "n-id", "Beta Id", true);
    add_note(&data, "n-multi", "Gamma Multi", true);
    add_note(&data, "n-wrong-target", "Delta Wrong", true);
    add_note(&data, "n-no-file", "No File", false);
    add_note(&data, "n-deleted", "Deleted", true);
    notes::delete(&data, "n-deleted", "device-a", NOW + 10).expect("soft delete");

    let seed_index = |index: &mut Connection, migrations_slice: &[migrations::Migration]| {
        migrations::run_atomic(index, migrations_slice).expect("index migrations");
        index
            .execute_batch(
                "INSERT INTO portal_refs (host_note_id, ordinal, root, source_note_id, anchor, kind)
                   VALUES ('n-wiki', 2, 0, 'n-src', 'dup', 'blocks'),
                          ('n-src', 0, 0, 'n-src', 'dup', 'blocks');
                 INSERT INTO note_links (source_id, target_id, target_title, target_key)
                   VALUES ('n-wiki', 'n-src', 'Source', 'source'),
                          ('n-src', 'n-src', 'Source', 'source');
                 INSERT INTO block_link_refs (source_note_id, target_key, anchor, target)
                   VALUES
                     -- Self-link must be excluded.
                     ('n-src', 'source', 'dup', 'Source'),
                     -- Case-insensitive title link to n-src.
                     ('n-wiki', 'source', 'dup', 'source'),
                     -- Direct memry://note/ id link to n-src.
                     ('n-id', 'memry://note/n-src', 'dup', 'memry://note/n-src'),
                     -- Multi-target from same source note (both wiki title + id link + another note) -> deduped to 1.
                     ('n-multi', 'source', 'dup', 'Source'),
                     ('n-multi', 'memry://note/n-src', 'dup', 'memry://note/n-src'),
                     ('n-multi', 'other', 'dup', 'Other'),
                     -- Same anchor pointing to a different note -> excluded for n-src, included for n-other.
                     ('n-wrong-target', 'other', 'dup', 'Other'),
                     -- Source without note_files row or soft-deleted -> excluded.
                     ('n-no-file', 'source', 'dup', 'Source'),
                     ('n-deleted', 'source', 'dup', 'Source'),
                     -- Unrelated anchor.
                     ('n-wiki', 'source', 'other-anc', 'Source');",
            )
            .expect("seed index");
    };

    let mut idx_0017 = Connection::open_in_memory().expect("idx 0017");
    seed_index(&mut idx_0017, &INDEX_MIGRATIONS[..17]);
    let mut idx_0018 = Connection::open_in_memory().expect("idx 0018");
    seed_index(&mut idx_0018, INDEX_MIGRATIONS);

    // Empty table case first.
    let mut empty_0017 = Connection::open_in_memory().expect("empty 0017");
    migrations::run_atomic(&mut empty_0017, &INDEX_MIGRATIONS[..17]).expect("0017");
    let mut empty_0018 = Connection::open_in_memory().expect("empty 0018");
    migrations::run_atomic(&mut empty_0018, INDEX_MIGRATIONS).expect("0018");
    assert_eq!(
        portal_reads::usage(&data, &empty_0018, "n-src", Some("dup")).expect("empty"),
        portal_reads::usage(&data, &empty_0017, "n-src", Some("dup")).expect("empty ref")
    );
    assert!(
        portal_reads::usage(&data, &empty_0018, "n-src", Some("dup"))
            .expect("empty")
            .is_empty()
    );

    for (target, anchor) in [
        ("n-src", Some("dup")),
        ("n-other", Some("dup")),
        ("n-src", Some("other-anc")),
        ("n-src", Some("missing")),
        ("n-src", None),
    ] {
        let before = portal_reads::usage(&data, &idx_0017, target, anchor).expect("0017");
        let after = portal_reads::usage(&data, &idx_0018, target, anchor).expect("0018");
        assert_eq!(after, before, "parity mismatch for ({target}, {anchor:?})");
    }

    // Explicit expected hosts for ("n-src", Some("dup")): portal first, then deduped links sorted by title.
    assert_eq!(
        portal_reads::usage(&data, &idx_0018, "n-src", Some("dup")).expect("usage"),
        vec![
            host("n-wiki", "Alpha Wiki", 1, HostKind::Portal { ordinal: 2 }),
            host("n-wiki", "Alpha Wiki", 1, HostKind::Link),
            host("n-id", "Beta Id", 1, HostKind::Link),
            host("n-multi", "Gamma Multi", 1, HostKind::Link),
        ]
    );
    assert_eq!(
        portal_reads::usage(&data, &idx_0018, "n-other", Some("dup")).expect("other usage"),
        vec![
            host("n-wrong-target", "Delta Wrong", 1, HostKind::Link),
            host("n-multi", "Gamma Multi", 1, HostKind::Link),
        ]
    );
}

#[test]
fn fold_chunks_prune_exact_parity_across_edge_cases() {
    let run_scenario = |migrations_slice: &[migrations::Migration]| {
        let mut conn = Connection::open_in_memory().expect("open");
        migrations::run_atomic(&mut conn, migrations_slice).expect("migrate");

        // 1. Empty table.
        let p0 = fold_chunks::prune_older_than(&conn, 0).expect("empty prune");
        assert_eq!(p0, 0);

        let k_min = chunk_key("h-min", "en", "m1");
        let k_neg = chunk_key("h-neg", "en", "m1");
        let k_before = chunk_key("h-before", "en", "m1");
        let k_tie1 = chunk_key("h-tie1", "en", "m1");
        let k_tie2 = chunk_key("h-tie2", "tr", "m2");
        let k_exact = chunk_key("h-exact", "en", "m1");
        let k_after = chunk_key("h-after", "en", "m1");
        let k_max = chunk_key("h-max", "en", "m1");
        let k_deleted = chunk_key("h-del", "en", "m1");

        fold_chunks::write(&conn, &k_min, "min", i64::MIN).expect("write");
        fold_chunks::write(&conn, &k_neg, "neg", -1).expect("write");
        fold_chunks::write(&conn, &k_before, "before", 999).expect("write");
        fold_chunks::write(&conn, &k_tie1, "tie1", 500).expect("write");
        fold_chunks::write(&conn, &k_tie2, "tie2", 500).expect("write");
        fold_chunks::write(&conn, &k_exact, "exact", 1000).expect("write");
        fold_chunks::write(&conn, &k_after, "after", 1001).expect("write");
        fold_chunks::write(&conn, &k_max, "max", i64::MAX).expect("write");
        fold_chunks::write(&conn, &k_deleted, "del", 100).expect("write");

        // 2. Delete one row manually and refresh `k_tie2`'s timestamp via upsert past cutoff.
        fold_chunks::delete(&conn, &k_deleted).expect("delete");
        fold_chunks::write(&conn, &k_tie2, "tie2-updated", 1500).expect("upsert");

        // 3. Cutoff at i64::MIN removes nothing (strict `<`).
        let p_min = fold_chunks::prune_older_than(&conn, i64::MIN).expect("prune min");
        assert_eq!(p_min, 0);

        // 4. Cutoff at 1000 drops strictly < 1000: k_min, k_neg, k_tie1, k_before (4 rows).
        //    Keeps k_exact (== 1000), k_after (1001), k_tie2 (1500), k_max (MAX).
        let p_mid = fold_chunks::prune_older_than(&conn, 1000).expect("prune 1000");

        let remaining: Vec<(String, Option<String>)> = [
            &k_min, &k_neg, &k_before, &k_tie1, &k_tie2, &k_exact, &k_after, &k_max, &k_deleted,
        ]
        .into_iter()
        .map(|k| {
            (
                k.chunk_hash.clone(),
                fold_chunks::read(&conn, k).expect("read"),
            )
        })
        .collect();

        // 5. Move k_exact backwards in time via upsert, then prune at 1001.
        fold_chunks::write(&conn, &k_exact, "exact-old", 900).expect("upsert back");
        let p_back = fold_chunks::prune_older_than(&conn, 1001).expect("prune 1001");

        // 6. Prune at i64::MAX drops everything except i64::MAX itself.
        let p_max = fold_chunks::prune_older_than(&conn, i64::MAX).expect("prune max");
        let p_repeat = fold_chunks::prune_older_than(&conn, i64::MAX).expect("prune repeat");

        let last_remaining = fold_chunks::read(&conn, &k_max).expect("read max");
        (p_mid, remaining, p_back, p_max, p_repeat, last_remaining)
    };

    let before = run_scenario(&INDEX_MIGRATIONS[..17]);
    let after = run_scenario(INDEX_MIGRATIONS);
    assert_eq!(after, before);
    assert_eq!(after.0, 4);
    assert_eq!(after.2, 1);
    assert_eq!(after.3, 2);
    assert_eq!(after.4, 0);
    assert_eq!(after.5.as_deref(), Some("max"));
}

#[test]
#[ignore = "10WH release-build measurement"]
fn bench_0018_release() {
    use memry_core::storage::connection::{Db, Profile};
    use std::hint::black_box;
    use std::time::{Duration, Instant};

    const RUNS: usize = 9;
    const WARMUP: usize = 2;

    fn stats_us(mut samples: Vec<Duration>) -> (f64, f64, f64) {
        samples.sort();
        let to_us = |d: Duration| d.as_secs_f64() * 1_000_000.0;
        let med = to_us(samples[samples.len() / 2]);
        let min = to_us(samples[0]);
        let max = to_us(samples[samples.len() - 1]);
        (med, min, max)
    }

    fn seed_bench_db(
        dir: &std::path::Path,
        label: &str,
        migrations_slice: &[migrations::Migration],
        link_rows: usize,
        chunk_rows: usize,
    ) -> (Db, Db) {
        let data =
            Db::open_with(&dir.join(format!("{label}-data.db")), Profile::Data).expect("open data");
        data.call_blocking(|conn| {
            migrations::run(conn, DATA_MIGRATIONS)?;
            let tx = conn.unchecked_transaction().expect("data tx");
            {
                let mut ins_note = tx
                    .prepare(
                        "INSERT INTO notes (id, title, created_at, modified_at)
                         VALUES (?1, ?2, ?3, ?3)",
                    )
                    .expect("prep note");
                let mut ins_file = tx
                    .prepare(
                        "INSERT INTO note_files (note_id, path, indexed_at)
                         VALUES (?1, ?2, 0)",
                    )
                    .expect("prep file");
                ins_note
                    .execute(params!["n-src", "Source", NOW])
                    .expect("src note");
                ins_file
                    .execute(params!["n-src", "Source.md"])
                    .expect("src file");
                for i in 0..100_u32 {
                    let id = format!("n-host-{i:03}");
                    let title = format!("Host {i:03}");
                    ins_note
                        .execute(params![id, title, NOW])
                        .expect("host note");
                    ins_file
                        .execute(params![id, format!("Host {i:03}.md")])
                        .expect("host file");
                }
            }
            tx.commit().expect("commit data");
            Ok(())
        })
        .expect("seed data");

        let index = Db::open_with(&dir.join(format!("{label}-index.db")), Profile::Index)
            .expect("open index");
        index
            .call_blocking(|conn| {
                migrations::run_atomic(conn, migrations_slice)?;
                let tx = conn.unchecked_transaction().expect("index tx");
                {
                    let mut ins_link = tx
                        .prepare(
                            "INSERT INTO block_link_refs (source_note_id, target_key, anchor, target)
                             VALUES (?1, ?2, ?3, ?4)",
                        )
                        .expect("prep link");
                    // Known target rows for `anc-target`.
                    for (src, tkey, target) in [
                        ("n-src", "source", "Source"),
                        ("n-host-001", "source", "Source"),
                        ("n-host-002", "memry://note/n-src", "memry://note/n-src"),
                        ("n-host-003", "source", "Source"),
                        ("n-host-004", "other-note", "Other Note"),
                    ] {
                        ins_link
                            .execute(params![src, tkey, "anc-target", target])
                            .expect("seed target link");
                    }
                    let distinct_anchors = (link_rows / 6).max(50);
                    let distinct_targets = (link_rows / 100).max(50);
                    for i in 0..link_rows {
                        let src = format!("src-{:05}", i % 1_000);
                        let t_idx = (i / 1_000) * 40 + (i % distinct_targets);
                        let tkey = format!("tkey-{t_idx:05}");
                        let anchor = format!("anc-{:05}", i % distinct_anchors);
                        let target = format!("Target {t_idx:05}");
                        ins_link
                            .execute(params![src, tkey, anchor, target])
                            .expect("seed link");
                    }

                    let mut ins_chunk = tx
                        .prepare(
                            "INSERT INTO note_fold_chunks
                             (chunk_hash, language, model_id, payload, created_at)
                             VALUES (?1, 'en', 'local', ?2, ?3)",
                        )
                        .expect("prep chunk");
                    let payload = format!("{{\"lines\":[\"{}\"]}}", "a".repeat(960));
                    for i in 0..chunk_rows {
                        let ts = NOW + (i as i64) * 1_000;
                        ins_chunk
                            .execute(params![format!("chunk-{i:06}"), payload, ts])
                            .expect("seed chunk");
                    }
                }
                tx.commit().expect("commit index");
                Ok(())
            })
            .expect("seed index");
        (data, index)
    }

    fn report(name: &str, before: Vec<Duration>, after: Vec<Duration>) {
        let (b_med, b_min, b_max) = stats_us(before);
        let (a_med, a_min, a_max) = stats_us(after);
        let ratio = b_med / a_med;
        println!(
            "{name:<42} | before {b_med:8.1} us ({b_min:7.1}..{b_max:7.1}) | after {a_med:7.1} us ({a_min:6.1}..{a_max:6.1}) | {ratio:6.1}x | n={RUNS} err=0"
        );
    }

    for (dataset, link_rows, chunk_rows, tail_n) in [
        (
            "small (2k links / 1k chunks)",
            2_000_usize,
            1_000_usize,
            50_usize,
        ),
        (
            "large (30k links / 20k chunks)",
            30_000_usize,
            20_000_usize,
            200_usize,
        ),
    ] {
        let dir = tempfile::Builder::new()
            .prefix("memry-bench-0018-")
            .tempdir()
            .expect("tempdir");
        let (data_b, idx_b) = seed_bench_db(
            dir.path(),
            "before",
            &INDEX_MIGRATIONS[..17],
            link_rows,
            chunk_rows,
        );
        let (data_a, idx_a) =
            seed_bench_db(dir.path(), "after", INDEX_MIGRATIONS, link_rows, chunk_rows);

        for phase in ["pre-ANALYZE", "post-ANALYZE"] {
            for db in [&idx_b, &idx_a] {
                db.call_blocking(|c| {
                    if phase == "post-ANALYZE" {
                        c.execute_batch("ANALYZE").expect("ANALYZE");
                    }
                    c.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
                        .expect("checkpoint");
                    Ok(())
                })
                .expect("prepare phase");
            }
            println!("\n=== {dataset} [{phase}] ===");
            for (tag, db) in [("before(0017)", &idx_b), ("after(0018) ", &idx_a)] {
                db.read_blocking(|c| {
                    let p1 = eqp_lines(
                        c,
                        "SELECT source_note_id, target FROM block_link_refs \
                         WHERE anchor = ?1 AND source_note_id <> ?2",
                        params!["anc-target", "n-src"],
                    );
                    let p2 = eqp_lines(
                        c,
                        "DELETE FROM note_fold_chunks WHERE created_at < ?1",
                        params![NOW],
                    );
                    println!("  EQP {tag} linking_notes: {}", p1.join(" | "));
                    println!("  EQP {tag} fold_prune   : {}", p2.join(" | "));
                    Ok(())
                })
                .expect("eqp");
            }

            // 1. Isolated SQL `linking_notes` query (100 iters/run).
            let mut b_sql = Vec::with_capacity(RUNS);
            let mut a_sql = Vec::with_capacity(RUNS);
            let sql_iters = 100_u32;
            let run_sql = |db: &Db| -> (Duration, Vec<(String, String)>) {
                db.read_blocking(|c| {
                    let mut stmt = c
                        .prepare_cached(
                            "SELECT source_note_id, target FROM block_link_refs \
                             WHERE anchor = ?1 AND source_note_id <> ?2",
                        )
                        .expect("prep");
                    let mut last = Vec::new();
                    let t0 = Instant::now();
                    for _ in 0..sql_iters {
                        let mut rows: Vec<(String, String)> = stmt
                            .query_map(params!["anc-target", "n-src"], |r| {
                                Ok((r.get(0)?, r.get(1)?))
                            })
                            .expect("q")
                            .collect::<Result<_, _>>()
                            .expect("rows");
                        rows.sort();
                        last = black_box(rows);
                    }
                    Ok((t0.elapsed() / sql_iters, last))
                })
                .expect("run_sql")
            };
            for r in 0..(WARMUP + RUNS) {
                let (tb, rb) = run_sql(&idx_b);
                let (ta, ra) = run_sql(&idx_a);
                assert_eq!(ra, rb, "linking_notes SQL parity");
                assert_eq!(ra.len(), 4);
                if r >= WARMUP {
                    b_sql.push(tb);
                    a_sql.push(ta);
                }
            }
            report("linking_notes SQL (isolated)", b_sql, a_sql);

            // 2. End-to-end `portal_reads::usage` (hit + miss).
            for (label, anchor, expected_len) in [
                ("portal_reads::usage (e2e hit)", "anc-target", 3_usize),
                ("portal_reads::usage (e2e miss)", "anc-absent", 0_usize),
            ] {
                let iters = 100_u32;
                let mut b_times = Vec::with_capacity(RUNS);
                let mut a_times = Vec::with_capacity(RUNS);
                let run_usage = |data: &Db, idx: &Db| -> (Duration, Vec<PortalHost>) {
                    data.read_blocking(|d| {
                        idx.read_blocking(|i| {
                            let mut last = Vec::new();
                            let t0 = Instant::now();
                            for _ in 0..iters {
                                last = black_box(
                                    portal_reads::usage(d, i, "n-src", Some(anchor))
                                        .expect("usage"),
                                );
                            }
                            Ok((t0.elapsed() / iters, last))
                        })
                    })
                    .expect("run_usage")
                };
                for r in 0..(WARMUP + RUNS) {
                    let (tb, rb) = run_usage(&data_b, &idx_b);
                    let (ta, ra) = run_usage(&data_a, &idx_a);
                    assert_eq!(ra, rb, "{label} parity");
                    assert_eq!(ra.len(), expected_len);
                    if r >= WARMUP {
                        b_times.push(tb);
                        a_times.push(ta);
                    }
                }
                report(label, b_times, a_times);
            }

            // 3. `fold_chunks::prune_older_than` (steady-state: 0 expired).
            {
                let iters = 100_u32;
                let mut b_times = Vec::with_capacity(RUNS);
                let mut a_times = Vec::with_capacity(RUNS);
                let run_zero = |idx: &Db| -> (Duration, usize) {
                    idx.call_blocking(|c| {
                        let mut total = 0_usize;
                        let t0 = Instant::now();
                        for _ in 0..iters {
                            total +=
                                black_box(fold_chunks::prune_older_than(c, NOW).expect("prune 0"));
                        }
                        Ok((t0.elapsed() / iters, total))
                    })
                    .expect("run_zero")
                };
                for r in 0..(WARMUP + RUNS) {
                    let (tb, nb) = run_zero(&idx_b);
                    let (ta, na) = run_zero(&idx_a);
                    assert_eq!((nb, na), (0, 0));
                    if r >= WARMUP {
                        b_times.push(tb);
                        a_times.push(ta);
                    }
                }
                report("fold_chunks::prune (0 expired)", b_times, a_times);
            }

            // 4. `fold_chunks::prune_older_than` (tail expired: deletes `tail_n` rows,
            //    re-inserted outside timed region).
            {
                let iters = 10_u32;
                let cutoff = NOW + (tail_n as i64) * 1_000;
                let payload = format!("{{\"lines\":[\"{}\"]}}", "a".repeat(960));
                let mut b_times = Vec::with_capacity(RUNS);
                let mut a_times = Vec::with_capacity(RUNS);
                let run_tail = |idx: &Db| -> (Duration, usize) {
                    idx.call_blocking(|c| {
                        let mut elapsed = Duration::ZERO;
                        let mut deleted_total = 0_usize;
                        for _ in 0..iters {
                            let t0 = Instant::now();
                            let n = black_box(
                                fold_chunks::prune_older_than(c, cutoff).expect("prune tail"),
                            );
                            elapsed += t0.elapsed();
                            deleted_total += n;
                            let tx = c.unchecked_transaction().expect("reseed tx");
                            {
                                let mut ins = tx
                                    .prepare_cached(
                                        "INSERT INTO note_fold_chunks
                                         (chunk_hash, language, model_id, payload, created_at)
                                         VALUES (?1, 'en', 'local', ?2, ?3)",
                                    )
                                    .expect("prep reseed");
                                for i in 0..tail_n {
                                    ins.execute(params![
                                        format!("chunk-{i:06}"),
                                        payload,
                                        NOW + (i as i64) * 1_000
                                    ])
                                    .expect("reseed");
                                }
                            }
                            tx.commit().expect("commit reseed");
                        }
                        Ok((elapsed / iters, deleted_total))
                    })
                    .expect("run_tail")
                };
                for r in 0..(WARMUP + RUNS) {
                    let (tb, nb) = run_tail(&idx_b);
                    let (ta, na) = run_tail(&idx_a);
                    assert_eq!(nb, tail_n * iters as usize);
                    assert_eq!(na, nb);
                    if r >= WARMUP {
                        b_times.push(tb);
                        a_times.push(ta);
                    }
                }
                report(
                    &format!("fold_chunks::prune ({tail_n} expired)"),
                    b_times,
                    a_times,
                );
            }
        }
    }
}
