//! `note_files` on a real SQLite file (desktop Step 12): the path identity of
//! vault files survives a close and reopen, collisions are refused without a
//! partial write, and a folder move is all or nothing.

use memry_core::api::errors::StorageError;
use memry_core::api::note_files::NoteFiles;
use memry_core::api::vault::Vault;
use memry_core::domain::note_files::{NoteFileStat, UnfiledFile};

struct Fixture {
    dir: tempfile::TempDir,
    vault: Vault,
}

fn open_at(dir: &std::path::Path) -> Vault {
    Vault::open("vault-1".to_owned(), dir.display().to_string()).expect("open")
}

fn fixture() -> Fixture {
    let dir = tempfile::Builder::new()
        .prefix("memry-note-files-")
        .tempdir()
        .expect("the scratch directory");
    let vault = open_at(dir.path());
    Fixture { dir, vault }
}

fn stat(id: &str, path: &str) -> NoteFileStat {
    NoteFileStat {
        note_id: id.to_owned(),
        path: path.to_owned(),
        file_type: "markdown".to_owned(),
        mime_type: None,
        file_size: Some(10),
        content_hash: Some("00000001".to_owned()),
        file_hash: Some("00000001".to_owned()),
        indexed_at: 1,
    }
}

fn paths(files: &NoteFiles) -> Vec<(String, String)> {
    let mut all: Vec<_> = files
        .list_missing_candidates()
        .expect("list")
        .into_iter()
        .map(|f| (f.note_id, f.path))
        .collect();
    all.sort();
    all
}

#[test]
fn rows_survive_a_reopen_and_keep_local_only_across_a_stat_write() {
    let Fixture { dir, vault } = fixture();
    let files = vault.note_files();
    files.upsert_stat(stat("n1", "notes/a.md")).expect("insert");
    files.set_local_only("n1", true).expect("local only");
    let mut again = stat("n1", "notes/a.md");
    again.file_size = Some(99);
    again.content_hash = None;
    files.upsert_stat(again).expect("update");
    drop(files);
    drop(vault);

    let files = open_at(dir.path()).note_files();
    let row = files.by_path("notes/a.md").expect("read").expect("row");
    assert_eq!(row.note_id, "n1");
    assert_eq!(row.file_size, Some(99));
    assert!(row.local_only, "a stat write must not reset local_only");
    assert_eq!(row.content_hash, None, "a stat write replaces the hash");
    assert_eq!(files.local_only_count().expect("count"), 1);
    assert_eq!(files.by_id("n1").expect("read"), Some(row));
}

#[test]
fn a_path_held_by_another_note_is_refused_and_leaves_both_rows() {
    let Fixture { vault, .. } = fixture();
    let files = vault.note_files();
    files.upsert_stat(stat("n1", "a.md")).expect("insert");
    files.upsert_stat(stat("n2", "b.md")).expect("insert");

    let err = files.upsert_stat(stat("n2", "a.md")).expect_err("taken");
    assert!(matches!(err, StorageError::Invalid { .. }), "{err:?}");
    let err = files.rename_path("n2", "a.md").expect_err("taken");
    assert!(matches!(err, StorageError::Invalid { .. }), "{err:?}");
    assert_eq!(
        paths(&files),
        [("n1".into(), "a.md".into()), ("n2".into(), "b.md".into())]
    );

    // The same note arriving at a new path is not a collision with itself.
    files.upsert_stat(stat("n2", "c.md")).expect("moves");
    files.rename_path("n2", "c.md").expect("same path is fine");
    assert!(files.by_path("b.md").expect("read").is_none());
}

#[test]
fn missing_rows_report_not_found_and_remove_is_idempotent() {
    let Fixture { vault, .. } = fixture();
    let files = vault.note_files();
    for result in [
        files.set_hash("ghost", Some("x")),
        files.rename_path("ghost", "x.md"),
        files.set_local_only("ghost", true).map(drop),
    ] {
        assert!(matches!(result, Err(StorageError::NotFound { .. })));
    }
    files.upsert_stat(stat("n1", "a.md")).expect("insert");
    files.set_hash("n1", Some("abcdef01")).expect("hash");
    assert_eq!(
        files.by_id("n1").unwrap().unwrap().content_hash.as_deref(),
        Some("abcdef01")
    );
    assert!(files.remove("n1").expect("remove"));
    assert!(!files.remove("n1").expect("again"));
}

#[test]
fn paths_outside_the_format_are_refused() {
    let Fixture { vault, .. } = fixture();
    let files = vault.note_files();
    for bad in [
        "",
        "/a.md",
        "a/",
        "a//b.md",
        "./a.md",
        "a/../b.md",
        "a\\b.md",
        "a\0b.md",
    ] {
        let err = files.upsert_stat(stat("n1", bad)).expect_err(bad);
        assert!(
            matches!(err, StorageError::Invalid { .. }),
            "{bad:?}: {err:?}"
        );
    }
    assert!(paths(&files).is_empty());
}

#[test]
fn nfc_and_nfd_spellings_and_case_variants_are_distinct_keys() {
    let Fixture { vault, .. } = fixture();
    let files = vault.note_files();
    files.upsert_stat(stat("n1", "caf\u{e9}.md")).expect("nfc");
    files
        .upsert_stat(stat("n2", "cafe\u{301}.md"))
        .expect("nfd");
    files.upsert_stat(stat("n3", "A.md")).expect("upper");
    files.upsert_stat(stat("n4", "a.md")).expect("lower");
    assert_eq!(paths(&files).len(), 4);
}

#[test]
fn rename_prefix_moves_a_folder_and_ignores_lookalikes() {
    let Fixture { vault, .. } = fixture();
    let files = vault.note_files();
    for (id, path) in [
        ("n1", "notes/a.md"),
        ("n2", "notes/deep/b.md"),
        ("n3", "notes-old/c.md"),
        ("n4", "notesx.md"),
        ("n5", "notes.md"),
    ] {
        files.upsert_stat(stat(id, path)).expect("insert");
    }
    assert_eq!(files.rename_prefix("notes/", "docs").expect("move"), 2);
    assert_eq!(
        paths(&files),
        [
            ("n1".into(), "docs/a.md".into()),
            ("n2".into(), "docs/deep/b.md".into()),
            ("n3".into(), "notes-old/c.md".into()),
            ("n4".into(), "notesx.md".into()),
            ("n5".into(), "notes.md".into()),
        ]
    );
}

#[test]
fn rename_prefix_with_overlapping_targets_does_not_collide_with_itself() {
    let Fixture { vault, .. } = fixture();
    let files = vault.note_files();
    // `a/b` -> `a`: a/b/b/x.md takes the path a/b/x.md that a/b/x.md leaves.
    files.upsert_stat(stat("n1", "a/b/x.md")).unwrap();
    files.upsert_stat(stat("n2", "a/b/b/x.md")).unwrap();
    assert_eq!(files.rename_prefix("a/b", "a").expect("move"), 2);
    assert_eq!(
        paths(&files),
        [
            ("n1".into(), "a/x.md".into()),
            ("n2".into(), "a/b/x.md".into())
        ]
    );
}

#[test]
fn a_colliding_rename_prefix_changes_no_row() {
    let Fixture { vault, .. } = fixture();
    let files = vault.note_files();
    files.upsert_stat(stat("n1", "src/a.md")).unwrap();
    files.upsert_stat(stat("n2", "src/z.md")).unwrap();
    files.upsert_stat(stat("n3", "dst/z.md")).unwrap();
    let before = paths(&files);
    let err = files
        .rename_prefix("src", "dst")
        .expect_err("z.md is taken");
    assert!(matches!(err, StorageError::Invalid { .. }), "{err:?}");
    assert_eq!(paths(&files), before);
}

#[test]
fn rename_prefix_refuses_a_move_into_itself_and_a_bad_prefix() {
    let Fixture { vault, .. } = fixture();
    let files = vault.note_files();
    files.upsert_stat(stat("n1", "a/x.md")).unwrap();
    for (old, new) in [("a", "a/b"), ("", "b"), ("a", ""), ("a", "/b")] {
        let err = files.rename_prefix(old, new).expect_err(old);
        assert!(
            matches!(err, StorageError::Invalid { .. }),
            "{old:?}: {err:?}"
        );
    }
    assert_eq!(files.rename_prefix("a", "a/").expect("same folder"), 0);
    assert_eq!(paths(&files), [("n1".into(), "a/x.md".into())]);
}

#[test]
fn missing_candidates_skip_attachments_that_never_arrived() {
    let Fixture { vault, .. } = fixture();
    let files = vault.note_files();
    files.upsert_stat(stat("note", "a.md")).unwrap();
    let mut empty_note = stat("empty-note", "b.md");
    empty_note.file_size = None;
    files.upsert_stat(empty_note).unwrap();
    let mut pending = stat("pending", "attachments/p.pdf");
    pending.file_type = "pdf".to_owned();
    pending.file_size = None;
    files.upsert_stat(pending).unwrap();
    let mut zero = stat("zero", "attachments/z.png");
    zero.file_type = "image".to_owned();
    zero.file_size = Some(0);
    files.upsert_stat(zero).unwrap();
    let mut arrived = stat("arrived", "attachments/q.pdf");
    arrived.file_type = "pdf".to_owned();
    files.upsert_stat(arrived).unwrap();

    let ids: Vec<_> = paths(&files).into_iter().map(|(id, _)| id).collect();
    assert_eq!(ids, ["arrived", "empty-note", "note"]);
}

#[test]
fn the_migration_runs_again_over_a_file_that_already_has_the_table() {
    // A crash between the migration's commit and the `user_version` pragma leaves the
    // table in place at the old version; the next open runs 0021 again. Nothing past 0021
    // has run in that window, so 0022's `note_positions`, 0023's `note_file_hashes`, 0024's
    // `note_place_owed`, 0025's `wiki_name_keys` and 0026's `vault_locks` are not there either:
    // a file at 20 that has one reads as one an earlier desktop build numbered
    // (`legacy_numbering`).
    let Fixture { dir, vault } = fixture();
    vault
        .note_files()
        .upsert_stat(stat("n1", "a.md"))
        .expect("insert");
    vault
        .db_handle()
        .call_blocking(|conn| {
            conn.execute_batch(
                "DROP TABLE note_positions; DROP TABLE note_file_hashes; DROP TABLE note_place_owed;
                 DROP TABLE wiki_name_keys; DROP TABLE vault_locks; PRAGMA user_version = 20",
            )
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })
        })
        .expect("rewind the counter");
    drop(vault);

    let files = open_at(dir.path()).note_files();
    assert_eq!(paths(&files), [("n1".into(), "a.md".into())]);
    files
        .upsert_stat(stat("n2", "b.md"))
        .expect("still writable");
    assert_eq!(files.list_paths().expect("paths").len(), 2);
}

/// Runs `sql` against the vault's database.
fn exec(vault: &Vault, sql: &'static str) {
    vault
        .db_handle()
        .call_blocking(move |conn| {
            conn.execute_batch(sql).map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })
        })
        .expect(sql);
}

/// A note is behind its body when its row says the document holds the file (a markdown row
/// with a hash) and an entry of its body log or snapshot, in either namespace, is stamped
/// after the row. An entry stamped at or before the row, a row without a hash and a file
/// that is not markdown are not.
#[test]
fn a_note_is_behind_its_body_when_a_body_entry_is_stamped_after_its_row() {
    let Fixture { vault, .. } = fixture();
    let files = vault.note_files();
    let row = |id: &str, path: &str, at: i64| {
        let mut row = stat(id, path);
        row.indexed_at = at;
        row
    };
    for (id, at) in [
        ("server", 100),
        ("local", 100),
        ("server-snap", 100),
        ("local-snap", 100),
        ("same-ms", 100),
        ("older", 100),
        ("nothing", 100),
    ] {
        files.upsert_stat(row(id, &format!("{id}.md"), at)).unwrap();
    }
    let mut unread = row("unread", "unread.md", 100);
    unread.content_hash = None;
    files.upsert_stat(unread).unwrap();
    let mut image = row("image", "image.png", 100);
    image.file_type = "image".to_owned();
    files.upsert_stat(image).unwrap();
    // Rows an older build stamped carry no mark: they are read by the clock alone.
    exec(&vault, "DELETE FROM note_file_marks");
    exec(
        &vault,
        "INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at) VALUES
           ('server', 1, x'00', 101),
           ('local.local', 1, x'00', 101),
           ('same-ms', 1, x'00', 100),
           ('older', 1, x'00', 99),
           ('local.older', 1, x'00', 50),
           ('unread', 1, x'00', 500),
           ('image', 1, x'00', 500);
         INSERT INTO yjs_snapshots (doc_id, snapshot, last_seq, compacted_at) VALUES
           ('server-snap', x'00', 1, 101),
           ('local.local-snap', x'00', 1, 101),
           ('older', x'00', 1, 100);",
    );

    assert_eq!(
        files.behind_bodies().unwrap(),
        ["local", "local-snap", "server", "server-snap"]
    );
}

/// The row's mark counts what its clock cannot: an edit stored after the row was written, in
/// the stamp's millisecond. The entries stored before the row are its own (the feed that wrote
/// it), whatever their clock; a mark of a stamp another writer moved is not used.
#[test]
fn an_entry_stored_after_the_row_in_its_millisecond_puts_the_note_behind() {
    let Fixture { vault, .. } = fixture();
    let files = vault.note_files();
    exec(
        &vault,
        "INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at) VALUES
           ('fed', 1, x'00', 100), ('local.fed', 1, x'00', 100);",
    );
    for id in ["fed", "typed", "typed-server", "restamped"] {
        let mut row = stat(id, &format!("{id}.md"));
        row.indexed_at = 100;
        files.upsert_stat(row).unwrap();
    }
    exec(
        &vault,
        "INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at) VALUES
           ('local.typed', 1, x'00', 100), ('typed-server', 1, x'00', 100),
           ('local.restamped', 1, x'00', 100);
         UPDATE note_files SET indexed_at = 100 WHERE note_id = 'fed';
         UPDATE note_files SET indexed_at = 101 WHERE note_id = 'restamped';",
    );

    assert_eq!(files.behind_bodies().unwrap(), ["typed", "typed-server"]);
    assert!(files.behind_body("typed").unwrap());
    assert!(!files.behind_body("fed").unwrap());
}

/// The rows the open reconcile moves to the trash: markdown rows of a tombstoned note or
/// journal day. A live note, a live day whose id a tombstoned `note` record holds too (#5786),
/// a note this device has no record of (its record may not be pulled yet) and a file that is
/// not markdown are not among them. A row whose note is owed a move is marked so.
#[test]
fn the_rows_of_deleted_notes_are_the_markdown_rows_of_tombstoned_notes_and_days() {
    let Fixture { vault, .. } = fixture();
    let files = vault.note_files();
    for (id, path) in [
        ("deleted", "deleted.md"),
        ("j2024-01-02", "journal/2024-01-02.md"),
        ("live", "live.md"),
        ("live-day", "journal/2024-01-03.md"),
        ("j2024-01-04", "journal/2024-01-04.md"),
        ("unknown", "unknown.md"),
    ] {
        files.upsert_stat(stat(id, path)).unwrap();
    }
    let mut image = stat("deleted-image", "image.png");
    image.file_type = "image".to_owned();
    files.upsert_stat(image).unwrap();
    exec(
        &vault,
        "INSERT INTO notes (id, title, deleted_at) VALUES
           ('deleted', 'a', 5), ('live', 'b', NULL), ('deleted-image', 'c', 5),
           ('j2024-01-04', '2024-01-04', 5);
         INSERT INTO journal_entries (id, date, deleted_at) VALUES
           ('j2024-01-02', '2024-01-02', 5), ('live-day', '2024-01-03', NULL),
           ('j2024-01-04', '2024-01-04', NULL);",
    );

    let ids = || -> Vec<(String, bool)> {
        files
            .rows_of_deleted_notes()
            .unwrap()
            .into_iter()
            .map(|(row, owed)| (row.note_id, owed))
            .collect()
    };
    assert_eq!(
        ids(),
        [
            ("deleted".to_owned(), false),
            ("j2024-01-02".to_owned(), false)
        ]
    );

    // A crossing cut short: the day deleted, owed its move, its row still there (#4258).
    exec(
        &vault,
        "INSERT INTO note_place_owed (note_id, from_path, marked_at)
           VALUES ('j2024-01-02', 'journal/2024-01-01.md', 5);",
    );
    assert_eq!(
        ids(),
        [
            ("deleted".to_owned(), false),
            ("j2024-01-02".to_owned(), true)
        ]
    );
}

/// One stamp, one meaning (`NoteFile::indexed_at`): a refresh re-read the file and found the
/// bytes its row names, which says nothing of the body. It moves the stamp to now only when
/// no body entry is stamped after the row; otherwise the row keeps its stamp, and the note
/// stays behind its body.
#[test]
fn a_refresh_moves_the_stamp_only_while_the_body_has_not_moved_since() {
    let Fixture { vault, .. } = fixture();
    let files = vault.note_files();
    for id in ["quiet", "moved", "moved-local", "moved-snap"] {
        let mut row = stat(id, &format!("{id}.md"));
        row.indexed_at = 100;
        files.upsert_stat(row).unwrap();
    }
    exec(&vault, "DELETE FROM note_file_marks");
    exec(
        &vault,
        "INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at) VALUES
           ('quiet', 1, x'00', 90), ('moved', 1, x'00', 150), ('local.moved-local', 1, x'00', 150);
         INSERT INTO yjs_snapshots (doc_id, snapshot, last_seq, compacted_at) VALUES
           ('moved-snap', x'00', 1, 150);",
    );
    for id in ["quiet", "moved", "moved-local", "moved-snap"] {
        let mut row = stat(id, &format!("{id}.md"));
        row.file_size = Some(42);
        row.indexed_at = 1_000;
        files.refresh_stat(row).unwrap();
    }
    let stamp = |id: &str| files.by_id(id).unwrap().unwrap();
    assert_eq!(stamp("quiet").indexed_at, 1_000);
    for id in ["moved", "moved-local", "moved-snap"] {
        assert_eq!(stamp(id).indexed_at, 100, "{id}");
        assert_eq!(stamp(id).file_size, Some(42), "{id}");
    }
    assert_eq!(
        files.behind_bodies().unwrap(),
        ["moved", "moved-local", "moved-snap"]
    );
}

/// The embed lookup: rows of one kind, grouped by their lowercased file name, only for the names
/// asked for. Case and Unicode are folded the way JavaScript's `toLowerCase` folds them.
#[test]
fn by_filename_lower_groups_the_rows_of_one_kind_under_their_lowercased_names() {
    let Fixture { dir: _dir, vault } = fixture();
    let files = vault.note_files();
    for (id, path, kind) in [
        ("i1", "deep/er/Photo.PNG", "image"),
        ("i2", "img/photo.png", "image"),
        ("i3", "Ärger.PNG", "image"),
        ("p1", "photo.png.pdf", "pdf"),
        ("m1", "notes/photo.png", "markdown"),
        ("i4", "other.png", "image"),
    ] {
        let mut row = stat(id, path);
        row.file_type = kind.to_owned();
        files.upsert_stat(row).expect("insert");
    }
    let names = ["photo.png", "ärger.png", "missing.png"]
        .map(str::to_owned)
        .into();
    let found = files.by_filename_lower("image", &names).expect("lookup");
    assert_eq!(
        found.into_iter().collect::<Vec<_>>(),
        vec![
            (
                "photo.png".to_owned(),
                vec!["deep/er/Photo.PNG".to_owned(), "img/photo.png".to_owned()]
            ),
            ("ärger.png".to_owned(), vec!["Ärger.PNG".to_owned()]),
        ]
    );
    assert!(
        files
            .by_filename_lower("image", &Default::default())
            .expect("lookup")
            .is_empty()
    );
}

/// The file hash names the bytes on disk now, apart from the text the document holds, or
/// nothing: every stat write, [`NoteFiles::set_hash`] and [`NoteFiles::set_file_hash`]
/// replace it, a row whose file went (`set_hash(None)`) has none, and it goes with the row.
#[test]
fn the_file_hash_follows_reads_and_goes_with_its_row() {
    let Fixture { dir, vault } = fixture();
    let files = vault.note_files();
    files.upsert_stat(stat("n1", "a.md")).expect("insert");
    let inserted = files.by_id("n1").expect("read").expect("row");
    assert_eq!(inserted.file_hash.as_deref(), Some("00000001"));
    files.set_hash("n1", Some("0000000a")).expect("a write");
    let written = files.by_id("n1").expect("read").expect("row");
    assert_eq!(written.file_hash.as_deref(), Some("0000000a"));
    files.set_hash("n1", None).expect("the file went");
    let row = files.by_id("n1").expect("read").expect("row");
    assert_eq!(
        (row.content_hash.as_deref(), row.file_hash.as_deref()),
        (None, None),
        "a hash of bytes that went"
    );

    files.set_file_hash("n1", Some("00000002")).expect("a read");
    let read = files.by_path("a.md").expect("read").expect("row");
    assert_eq!(read.file_hash.as_deref(), Some("00000002"));
    assert_eq!(
        (read.content_hash, read.indexed_at, read.file_size),
        (row.content_hash, row.indexed_at, row.file_size),
        "a read the document did not take moves nothing else"
    );

    let mut refreshed = stat("n1", "a.md");
    refreshed.file_hash = Some("00000003".to_owned());
    files.refresh_stat(refreshed).expect("refresh");
    let mut plain = stat("n2", "b.md");
    plain.file_hash = None;
    files.upsert_stat(plain).expect("a file never read");
    drop(files);
    drop(vault);

    let vault = open_at(dir.path());
    let files = vault.note_files();
    let hash_of = |id: &str| files.by_id(id).expect("read").expect("row").file_hash;
    assert_eq!(hash_of("n1").as_deref(), Some("00000003"));
    assert_eq!(hash_of("n2"), None);
    assert!(
        files
            .list_missing_candidates()
            .expect("list")
            .iter()
            .any(|row| row.file_hash.as_deref() == Some("00000003"))
    );

    assert!(files.remove("n1").expect("remove"));
    let left = vault
        .db_handle()
        .read_blocking(|conn| {
            conn.query_row("SELECT count(*) FROM note_file_hashes", [], |row| {
                row.get::<_, i64>(0)
            })
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })
        })
        .expect("count");
    assert_eq!(left, 0, "the hash outlived its row");
    assert!(matches!(
        files.set_file_hash("gone", Some("1")),
        Err(StorageError::NotFound { .. })
    ));
}

/// The file text runner's lists (#3542 lane G): filed PDFs and images, of some notes or all,
/// and the markdown notes among some ids, from rows that survive a reopen.
#[test]
fn the_text_file_lists_read_filed_files_and_markdown_notes_by_kind() {
    let f = fixture();
    let kinds = [
        ("m1", "a.md", "markdown"),
        ("p1", "b.pdf", "pdf"),
        ("i1", "c.png", "image"),
        ("v1", "d.mp4", "video"),
        ("m2", "e.md", "markdown"),
    ];
    let stats: Vec<_> = kinds
        .iter()
        .map(|(id, path, kind)| NoteFileStat {
            file_type: (*kind).to_owned(),
            ..stat(id, path)
        })
        .collect();
    f.vault.note_files().upsert_stats(&stats).expect("upsert");
    drop(f.vault);
    let files = open_at(f.dir.path()).note_files();
    let filed = |ids: Option<&[&str]>| -> Vec<(String, String, String)> {
        files
            .filed_text_files(ids.map(|ids| ids.iter().map(|id| (*id).to_owned()).collect()))
            .expect("filed")
            .into_iter()
            .map(|file| (file.note_id, file.path, file.file_type))
            .collect()
    };
    let row = |id: &str, path: &str, kind: &str| (id.to_owned(), path.to_owned(), kind.to_owned());
    assert_eq!(
        filed(None),
        [row("p1", "b.pdf", "pdf"), row("i1", "c.png", "image")]
    );
    assert_eq!(
        filed(Some(&["i1", "m1", "gone"])),
        [row("i1", "c.png", "image")]
    );
    assert_eq!(filed(Some(&[])), []);
    let markdown = files
        .markdown_notes(vec!["m2".into(), "p1".into(), "m1".into(), "gone".into()])
        .expect("markdown");
    assert_eq!(
        markdown,
        [
            ("m1".to_owned(), "a.md".to_owned()),
            ("m2".to_owned(), "e.md".to_owned())
        ]
    );
}

/// A note is gone for the file text runner only when nothing names it: no row, and no live
/// record. A filed PDF with a record and no row yet (#4209) stays.
#[test]
fn a_note_is_gone_with_no_row_and_no_live_record() {
    let Fixture { vault, .. } = fixture();
    vault
        .note_files()
        .upsert_stat(stat("rowed", "a.md"))
        .unwrap();
    exec(
        &vault,
        "INSERT INTO notes (id, title, deleted_at) VALUES
           ('filed-pdf', 'a', NULL), ('deleted', 'b', 5);
         INSERT INTO journal_entries (id, date, deleted_at) VALUES
           ('live-day', '2024-01-03', NULL), ('dead-day', '2024-01-04', 5);",
    );
    let ids = [
        "rowed",
        "filed-pdf",
        "deleted",
        "live-day",
        "dead-day",
        "never",
    ];
    let gone = vault
        .note_files()
        .gone_notes(ids.iter().map(|id| (*id).to_owned()).collect())
        .unwrap();
    assert_eq!(gone, ["dead-day", "deleted", "never"]);
}

/// The unfiled records are the live markdown notes and the live days no row names, a day owed
/// a move of its file left out: each gets its first file from the desktop write-back (#3534
/// L5b). A deleted note, a file note and a filed note are not unfiled.
#[test]
fn unfiled_lists_live_notes_and_days_no_row_names() {
    let Fixture { vault, .. } = fixture();
    let files = vault.note_files();
    exec(
        &vault,
        "INSERT INTO notes (id, title, folder_path, file_type, deleted_at, aliases) VALUES
           ('n-pulled', 'Remote plan', 'Work', 'markdown', NULL, '[\"PM\",\"Roadmap\"]'),
           ('n-filed', 'Filed', NULL, 'markdown', NULL, NULL),
           ('n-deleted', 'Gone', NULL, 'markdown', 5, NULL),
           ('n-image', 'Photo', NULL, 'image', NULL, NULL);
         INSERT INTO journal_entries (id, date, deleted_at) VALUES
           ('d-pulled', '2026-11-02', NULL),
           ('d-owed', '2026-11-03', NULL),
           ('d-deleted', '2026-11-04', 5);
         INSERT INTO journal_aliases (journal_id, aliases) VALUES ('d-pulled', '[\"Launch\"]');
         INSERT INTO note_place_owed (note_id, from_path, marked_at) VALUES
           ('d-owed', 'journal/2026-11-03.md', 1);",
    );
    files.upsert_stat(stat("n-filed", "Filed.md")).unwrap();

    assert_eq!(files.unfiled_bodies().unwrap(), ["d-pulled", "n-pulled"]);
    let note = files.unfiled("n-pulled").unwrap().expect("unfiled");
    assert_eq!(
        (note.title.as_str(), note.folder_path.as_deref(), note.date),
        ("Remote plan", Some("Work"), None)
    );
    assert_eq!(
        note.aliases.as_deref(),
        Some(&["PM".to_owned(), "Roadmap".to_owned()][..])
    );
    let day = files.unfiled("d-pulled").unwrap().expect("unfiled");
    assert_eq!(day.date.as_deref(), Some("2026-11-02"));
    assert_eq!(day.aliases.as_deref(), Some(&["Launch".to_owned()][..]));
    assert_eq!(day.cover, None);
    for id in ["n-filed", "n-deleted", "n-image", "d-owed", "d-deleted"] {
        assert_eq!(files.unfiled(id).unwrap(), None, "{id}");
    }
}

/// An unfiled file note is a live PDF, image, audio or video note no row names (#6139): the
/// desktop names its file before the download lands it. A markdown note, a filed or deleted file
/// note and an id a live day holds are not.
#[test]
fn unfiled_file_reads_a_live_file_note_no_row_names() {
    let Fixture { vault, .. } = fixture();
    let files = vault.note_files();
    exec(
        &vault,
        "INSERT INTO notes (id, title, folder_path, file_type, mime_type, attachment_id,
                            deleted_at) VALUES
           ('f-pulled', 'Scan', 'Scans', 'pdf', 'application/pdf', 'att-scan', NULL),
           ('f-filed', 'Filed', NULL, 'image', 'image/png', NULL, NULL),
           ('f-deleted', 'Gone', NULL, 'pdf', NULL, NULL, 5),
           ('f-day', 'Day', NULL, 'image', NULL, NULL, NULL),
           ('n-markdown', 'Plan', NULL, 'markdown', NULL, NULL, NULL);
         INSERT INTO journal_entries (id, date, deleted_at) VALUES ('f-day', '2026-11-05', NULL);",
    );
    files.upsert_stat(stat("f-filed", "Filed.png")).unwrap();

    let pulled = files.unfiled_file("f-pulled").unwrap().expect("unfiled");
    assert_eq!(
        pulled,
        UnfiledFile {
            title: "Scan".into(),
            folder_path: Some("Scans".into()),
            file_type: "pdf".into(),
            mime_type: Some("application/pdf".into()),
            attachment_id: Some("att-scan".into()),
        }
    );
    for id in ["f-filed", "f-deleted", "f-day", "n-markdown", "never"] {
        assert_eq!(files.unfiled_file(id).unwrap(), None, "{id}");
    }
}

/// A day's file waits while a moved journal folder's day is held, and not for a hold whose owed
/// move names another path (desktop `create_day_now`, #3534 L5b).
#[cfg(feature = "markdown")]
#[test]
fn days_wait_while_a_day_is_held() {
    let Fixture { vault, .. } = fixture();
    let files = vault.note_files();
    assert!(!files.days_wait().unwrap());
    exec(
        &vault,
        "INSERT INTO note_place_owed (note_id, from_path, marked_at) VALUES
           ('d-held', 'journal/2026-11-03.md', 1);
         INSERT INTO meta (key, value) VALUES
           ('notes.place_held.v1:d-held', 'journal/old.md');",
    );
    assert!(!files.days_wait().unwrap(), "a stale hold");
    exec(
        &vault,
        "UPDATE meta SET value = 'journal/2026-11-03.md' WHERE key = 'notes.place_held.v1:d-held'",
    );
    assert!(files.days_wait().unwrap());
}
