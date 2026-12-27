//! Each list is the sequence its directory spells: versions 1, 2, 3 and on with no gap or
//! repeat, and the file named `NNNN_<name>.sql` is version NNNN, named `<name>`, with that
//! file's text. A shift of feat/tauri-v2's own migrations above main's (#4438, #5221) that
//! misses a file name, a registry entry or a version fails here.

use std::path::Path;

use super::*;

#[test]
fn versions_are_strictly_ascending_from_one() {
    for migrations in [DATA_MIGRATIONS, INDEX_MIGRATIONS, VECTOR_MIGRATIONS] {
        for (index, migration) in migrations.iter().enumerate() {
            let expected = u32::try_from(index + 1).expect("migration count fits u32");
            assert_eq!(migration.version, expected, "{}", migration.name);
        }
    }
}

#[test]
fn every_migration_file_is_its_numbered_entry() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/storage/migrations");
    for (dir, migrations) in [
        ("data", DATA_MIGRATIONS),
        ("index", INDEX_MIGRATIONS),
        ("vectors", VECTOR_MIGRATIONS),
    ] {
        let mut files: Vec<_> = std::fs::read_dir(root.join(dir))
            .expect("list the migrations")
            .map(|entry| {
                entry
                    .expect("an entry")
                    .file_name()
                    .into_string()
                    .expect("utf-8")
            })
            .filter(|name| name.ends_with(".sql"))
            .collect();
        files.sort();
        let listed: Vec<_> = migrations
            .iter()
            .map(|m| format!("{:04}_{}.sql", m.version, m.name))
            .collect();
        assert_eq!(files, listed, "{dir}");
        for (file, migration) in files.iter().zip(migrations) {
            let text = std::fs::read_to_string(root.join(dir).join(file)).expect("read");
            assert_eq!(text, migration.sql, "{dir}/{file}");
        }
    }
}

/// `fts_inbox` as main's index migration 0003 (#4419) creates it, desktop's `fts-inbox.ts`
/// columns: the order is what `INBOX_RANK`'s weights refer to.
fn fts_inbox(conn: &rusqlite::Connection) -> Vec<(String, Option<String>)> {
    let mut statement = conn
        .prepare("SELECT type, sql FROM sqlite_schema WHERE name = 'fts_inbox'")
        .expect("prepare");
    statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .expect("query")
        .collect::<Result<_, _>>()
        .expect("rows")
}

/// The shifted index list runs on a fresh file and on one main left at its version 3, and
/// either way ends with one `fts_inbox`, main's, with the rows main's build wrote.
#[test]
fn the_index_list_runs_fresh_and_over_mains_version_3_with_one_fts_inbox() {
    let mut fresh = rusqlite::Connection::open_in_memory().expect("open");
    run_atomic(&mut fresh, INDEX_MIGRATIONS).expect("fresh");
    let expected = fts_inbox(&fresh);
    assert_eq!(expected.len(), 1, "{expected:?}");
    assert!(
        expected[0].1.as_deref().is_some_and(|sql| sql.contains(
            "id UNINDEXED,\n  title,\n  content,\n  transcription,\n  source_title,\n  \
             tokenize = 'porter unicode61'"
        )),
        "{expected:?}"
    );

    let mut main = rusqlite::Connection::open_in_memory().expect("open");
    assert_eq!(
        run_atomic(&mut main, &INDEX_MIGRATIONS[..3]).expect("main"),
        3
    );
    assert_eq!(INDEX_MIGRATIONS[2].name, "fts_inbox");
    main.execute_batch(
        "INSERT INTO fts_inbox (id, title, content, transcription, source_title)
         VALUES ('c1', 'Osprey', '', '', '')",
    )
    .expect("a row main's build indexed");
    assert_eq!(
        run_atomic(&mut main, INDEX_MIGRATIONS).expect("step forward"),
        latest_version(INDEX_MIGRATIONS)
    );
    assert_eq!(fts_inbox(&main), expected);
    let kept: i64 = main
        .query_row(
            "SELECT count(*) FROM fts_inbox WHERE fts_inbox MATCH 'osprey'",
            [],
            |row| row.get(0),
        )
        .expect("count");
    assert_eq!(kept, 1);
}

#[test]
fn note_frontmatter_hash_applies_to_version_14_and_is_idempotent() {
    let mut index = rusqlite::Connection::open_in_memory().expect("open");
    assert_eq!(
        run_atomic(&mut index, &INDEX_MIGRATIONS[..14]).expect("at 14"),
        14
    );
    index
        .execute(
            "INSERT INTO note_stats (note_id, word_count, character_count, snippet,
                 task_ids, header_tags, indexed_at, header_read)
             VALUES ('n1', 1, 5, 'hello', '[]', '[]', 1, 1)",
            [],
        )
        .expect("existing row");
    assert_eq!(
        run_atomic(&mut index, INDEX_MIGRATIONS).expect("step to 15"),
        latest_version(INDEX_MIGRATIONS)
    );
    // Crash window / user_version rewind: re-running migration 15 SQL is a clean no-op.
    index
        .execute_batch(INDEX_MIGRATIONS[14].sql)
        .expect("idempotent re-run");
    let stats_kept: i64 = index
        .query_row(
            "SELECT count(*) FROM note_stats WHERE note_id = 'n1'",
            [],
            |r| r.get(0),
        )
        .expect("kept");
    assert_eq!(stats_kept, 1);
}

#[test]
fn fts_notes_inbox_id_applies_to_version_15_and_is_idempotent() {
    let mut index = rusqlite::Connection::open_in_memory().expect("open");
    assert_eq!(
        run_atomic(&mut index, &INDEX_MIGRATIONS[..15]).expect("at 15"),
        15
    );
    index
        .execute_batch(
            "INSERT INTO fts_notes (id, title, content, tags) VALUES ('n1', 'Plan', 'body', '');
             INSERT INTO fts_inbox (id, title, content, transcription, source_title)
               VALUES ('i1', 'Cap', 'body', '', '');",
        )
        .expect("existing rows");
    assert_eq!(
        run_atomic(&mut index, INDEX_MIGRATIONS).expect("step to 16"),
        latest_version(INDEX_MIGRATIONS)
    );
    index
        .execute_batch(INDEX_MIGRATIONS[15].sql)
        .expect("idempotent re-run");
    for name in ["idx_fts_notes_content_id", "idx_fts_inbox_content_id"] {
        let exists: i64 = index
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
                [name],
                |r| r.get(0),
            )
            .expect("index exists");
        assert_eq!(exists, 1, "{name}");
    }
    let notes_kept: i64 = index
        .query_row(
            "SELECT count(*) FROM fts_notes_content WHERE c0 = 'n1'",
            [],
            |r| r.get(0),
        )
        .expect("notes kept");
    let inbox_kept: i64 = index
        .query_row(
            "SELECT count(*) FROM fts_inbox_content WHERE c0 = 'i1'",
            [],
            |r| r.get(0),
        )
        .expect("inbox kept");
    assert_eq!((notes_kept, inbox_kept), (1, 1));
}
