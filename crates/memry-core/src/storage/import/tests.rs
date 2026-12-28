use super::*;
use crate::storage::migrations::DATA_MIGRATIONS;

#[test]
fn create_migrates_both_files_without_a_journal() {
    let dir = tempfile::tempdir().unwrap();
    let writer = ImportWriter::create(dir.path()).unwrap();
    for (db, expected) in [
        (Staged::Data, migrations::latest_version(DATA_MIGRATIONS)),
        (Staged::Index, migrations::latest_version(INDEX_MIGRATIONS)),
    ] {
        let conn = writer.conn(db);
        assert_eq!(migrations::user_version(conn).unwrap(), expected);
        let mode: String = conn
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .unwrap();
        assert_eq!(mode, "off");
    }
    assert!(writer.integrity_problems().unwrap().is_empty());
}

#[test]
fn create_refuses_a_leftover_file() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(INDEX_FILE), b"").unwrap();
    assert!(ImportWriter::create(dir.path()).is_err());
}

#[test]
fn the_marker_reads_back_after_finish() {
    let dir = tempfile::tempdir().unwrap();
    let writer = ImportWriter::create(dir.path()).unwrap();
    writer.finish(r#"{"version":1}"#).unwrap();
    assert_eq!(
        read_marker(&dir.path().join(DATA_FILE)).unwrap().as_deref(),
        Some(r#"{"version":1}"#)
    );
}

#[test]
fn a_native_data_db_has_no_marker_and_is_not_changed() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(DATA_FILE);
    let db = crate::storage::open_data(&path).unwrap();
    drop(db);
    let before = std::fs::read(&path).unwrap();
    assert_eq!(read_marker(&path).unwrap(), None);
    assert_eq!(std::fs::read(&path).unwrap(), before);
}

#[test]
fn an_unreadable_data_db_is_an_error_not_a_missing_marker() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(DATA_FILE);
    std::fs::write(&path, vec![7u8; 4096]).unwrap();
    assert!(read_marker(&path).is_err());
}

#[test]
fn row_count_refuses_a_name_that_is_not_a_table() {
    let dir = tempfile::tempdir().unwrap();
    let writer = ImportWriter::create(dir.path()).unwrap();
    assert_eq!(writer.row_count(Staged::Data, "meta").unwrap(), 0);
    assert!(matches!(
        writer.row_count(Staged::Data, "meta\" WHERE 1; --"),
        Err(StorageError::NotFound { .. })
    ));
}

fn folder(id: &str, payload: &str, synced_at: Option<i64>) -> ImportRecord {
    ImportRecord {
        item_type: "folder_config",
        item_id: id.to_owned(),
        payload: payload.to_owned(),
        synced_at,
    }
}

#[test]
fn a_record_is_stored_verbatim_and_projected_with_its_clock_text() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = ImportWriter::create(dir.path()).unwrap();
    let payload = r#"{"icon":"star","clock":{"dev-b":3,"dev-a":1},"createdAt":"2026-01-02T03:04:05.000Z","modifiedAt":"2026-01-02T03:04:05.000Z"}"#;
    writer
        .put_records(
            &[
                folder("Projects/Äb", payload, Some(42)),
                folder("x", r#"{"icon":null}"#, None),
            ],
            7,
        )
        .unwrap();
    let (stored, clock): (String, Option<String>) = writer
        .data
        .query_row(
            "SELECT payload, clock FROM sync_items WHERE item_type = 'folder_config' AND item_id = 'Projects/Äb'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(stored, payload);
    assert_eq!(clock.as_deref(), Some(r#"{"dev-b":3,"dev-a":1}"#));
    let synced: Vec<(String, i64)> = writer
        .data
        .prepare("SELECT path, synced_at FROM folders ORDER BY path")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(
        synced,
        vec![("Projects/Äb".to_owned(), 42), ("x".to_owned(), 7)]
    );
    assert_eq!(
        writer.record_clocks("folder_config").unwrap(),
        vec![
            (
                "Projects/Äb".to_owned(),
                Some(r#"{"dev-b":3,"dev-a":1}"#.to_owned())
            ),
            ("x".to_owned(), None)
        ]
    );
}

#[test]
fn an_unreadable_record_fails_the_batch_and_names_it() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = ImportWriter::create(dir.path()).unwrap();
    let error = writer
        .put_records(
            &[
                folder("ok", r#"{"icon":null}"#, None),
                folder("bad", r#"{"icon":null,"clock":{"d":"one"}}"#, None),
            ],
            7,
        )
        .unwrap_err();
    assert!(error.to_string().contains("folder_config/bad"), "{error}");
    assert_eq!(writer.row_count(Staged::Data, "sync_items").unwrap(), 0);
    assert_eq!(writer.row_count(Staged::Data, "folders").unwrap(), 0);
}

#[test]
fn the_vault_id_is_stored_verbatim_and_must_be_a_uuid() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = ImportWriter::create(dir.path()).unwrap();
    assert!(writer.put_vault_id("vault-1").is_err());
    assert_eq!(writer.vault_id().unwrap(), None);
    let id = "0f8fad5b-d9cb-469f-a165-70867728950e";
    writer.put_vault_id(id).unwrap();
    assert_eq!(writer.vault_id().unwrap().as_deref(), Some(id));
}

/// `note_files` rows name no hash (the document is written later), keep the local-only flag and
/// take the import instant.
#[test]
fn note_files_are_stored_without_a_hash_and_keep_local_only() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = ImportWriter::create(dir.path()).unwrap();
    let file = |id: &str, path: &str, local_only: bool| ImportNoteFile {
        note_id: id.into(),
        path: path.into(),
        file_type: "markdown".into(),
        mime_type: None,
        file_size: Some(12),
        local_only,
    };
    writer
        .put_note_files(&[file("a", "A.md", false), file("b", "b/B.md", true)], 7)
        .unwrap();
    let conn = writer.conn(Staged::Data);
    type Row = (String, String, bool, Option<String>, Option<i64>, i64);
    let rows: Vec<Row> = conn
        .prepare(
            "SELECT note_id, path, local_only, content_hash, file_size, indexed_at \
             FROM note_files ORDER BY note_id",
        )
        .unwrap()
        .query_map([], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
            ))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(
        rows,
        vec![
            ("a".into(), "A.md".into(), false, None, Some(12), 7),
            ("b".into(), "b/B.md".into(), true, None, Some(12), 7),
        ]
    );
    assert_eq!(
        writer.row_count(Staged::Data, "note_file_hashes").unwrap(),
        0
    );
}

#[test]
fn put_file_hashes_batches_over_1k_rows_and_preserves_note_body_dirty_parity() {
    use crate::domain::note_files;

    let dir = tempfile::tempdir().unwrap();
    let mut writer = ImportWriter::create(dir.path()).unwrap();
    let now_ms = 1_760_000_000_000_i64;
    let total = 1_200usize;
    let ahead_count = 700usize;

    let note_files_in: Vec<ImportNoteFile> = (0..total)
        .map(|i| ImportNoteFile {
            note_id: format!("n{i:04}"),
            path: format!("folder/n{i:04}.md"),
            file_type: "markdown".into(),
            mime_type: Some("text/markdown".into()),
            file_size: Some(64),
            local_only: false,
        })
        .collect();
    writer.put_note_files(&note_files_in, now_ms).unwrap();

    // `put_note_files` already marks every markdown row at `now_ms`, so deleting marks for
    // `ahead` rows exercises migration 0063's `note_body_dirty_note_file_marks_delete` trigger.
    assert_eq!(
        writer.row_count(Staged::Data, "note_file_marks").unwrap() as usize,
        total
    );
    let docs: Vec<ImportDocument> = (0..total)
        .map(|i| ImportDocument {
            doc_id: format!("n{i:04}"),
            state: vec![1, 2, 3],
            watermark: None,
            created_at: now_ms,
        })
        .collect();
    writer.put_documents(&docs, now_ms).unwrap();

    let hashes: Vec<ImportFileHash> = (0..total)
        .map(|i| ImportFileHash {
            note_id: format!("n{i:04}"),
            content_hash: format!("ch-{i:04}"),
            file_hash: if i % 3 == 0 {
                None
            } else {
                Some(format!("fh-{i:04}"))
            },
            ahead: i < ahead_count,
        })
        .collect();
    writer.put_file_hashes(&hashes, now_ms).unwrap();

    let conn = writer.conn(Staged::Data);
    // Ahead rows have no mark and `indexed_at = now_ms - 1`; non-ahead rows keep their mark at `now_ms`.
    let mark_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM note_file_marks", [], |r| r.get(0))
        .unwrap();
    assert_eq!(mark_count as usize, total - ahead_count);

    let ahead_rows: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM note_files WHERE indexed_at = ?1 AND content_hash IS NOT NULL",
            [now_ms - 1],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(ahead_rows as usize, ahead_count);

    // Migration 0063 `note_body_dirty` must hold every ahead row (created_at now_ms > indexed_at now_ms - 1)
    // and zero non-ahead rows, matching `note_files::behind_bodies`.
    let mut dirty: Vec<String> = conn
        .prepare("SELECT note_id FROM note_body_dirty ORDER BY note_id")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let expected_ahead: Vec<String> = (0..ahead_count).map(|i| format!("n{i:04}")).collect();
    assert_eq!(dirty, expected_ahead);
    let behind = note_files::behind_bodies(conn).unwrap();
    dirty.sort();
    assert_eq!(behind, dirty);

    // Empty input is a clean no-op.
    writer.put_file_hashes(&[], now_ms).unwrap();
}

#[test]
fn put_file_hashes_is_atomic_on_missing_or_non_markdown_row() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = ImportWriter::create(dir.path()).unwrap();
    let now_ms = 1_760_000_000_000_i64;
    writer
        .put_note_files(
            &[
                ImportNoteFile {
                    note_id: "md1".into(),
                    path: "md1.md".into(),
                    file_type: "markdown".into(),
                    mime_type: None,
                    file_size: Some(10),
                    local_only: false,
                },
                ImportNoteFile {
                    note_id: "pdf1".into(),
                    path: "doc.pdf".into(),
                    file_type: "pdf".into(),
                    mime_type: Some("application/pdf".into()),
                    file_size: Some(100),
                    local_only: false,
                },
            ],
            now_ms,
        )
        .unwrap();
    // `put_note_files` already created `md1`'s mark at `now_ms`.
    // `ahead = true` row (`md1`) runs first, then `ahead = false` row (`pdf1` or `missing`) fails.
    for bad_id in ["pdf1", "missing"] {
        let err = writer
            .put_file_hashes(
                &[
                    ImportFileHash {
                        note_id: "md1".into(),
                        content_hash: "ch".into(),
                        file_hash: Some("fh".into()),
                        ahead: true,
                    },
                    ImportFileHash {
                        note_id: bad_id.into(),
                        content_hash: "ch2".into(),
                        file_hash: None,
                        ahead: false,
                    },
                ],
                now_ms,
            )
            .unwrap_err();
        assert!(matches!(err, StorageError::NotFound { .. }), "{err:?}");
        // Atomicity: `md1` must remain untouched with its original NULL content_hash and mark intact.
        let md1 = writer.note_file("md1").unwrap().unwrap();
        assert_eq!(md1.content_hash, None);
        assert_eq!(md1.file_hash, None);
        assert_eq!(md1.indexed_at, now_ms);
        let has_mark: bool = writer
            .conn(Staged::Data)
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM note_file_marks WHERE note_id = 'md1')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(has_mark, "rollback must keep md1's mark for {bad_id}");
    }
}
