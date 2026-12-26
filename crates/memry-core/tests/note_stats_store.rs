//! `note_stats` on real `data.db` and `index.db` files (desktop Step 13e): which notes a scan
//! lists, what a reopen keeps, and what a deleted, newer or older `index.db` leaves. A note's
//! `note_properties` rows (13k-4b) go with its row.

#![cfg(feature = "markdown")]

use std::path::Path;
use std::sync::Arc;

use memry_core::api::search::Search;
use memry_core::api::vault::Vault;
use memry_core::domain::journal;
use memry_core::domain::note_files::NoteFileStat;
use memry_core::domain::note_stats::{MeasuredFile, measure};
use memry_core::domain::notes::identity;
use memry_core::domain::property_values::IndexedProperty;
use memry_core::storage::migrations::{INDEX_MIGRATIONS, latest_version};

const TEXT: &str = "---\ntags: [a]\n---\nsome words here\n- [ ] a task {task:t1}\n";

fn scratch() -> tempfile::TempDir {
    tempfile::Builder::new()
        .prefix("memry-note-stats-")
        .tempdir()
        .expect("the scratch directory")
}

fn open_vault(dir: &Path) -> Vault {
    Vault::open("vault-1".to_owned(), dir.display().to_string()).expect("open")
}

fn open(dir: &Path) -> (Vault, Arc<Search>) {
    let vault = open_vault(dir);
    let search = vault.search(None).expect("index.db");
    (vault, search)
}

/// A `note_files` row, with `file_hash` as the bytes the tier last read.
fn row(vault: &Vault, id: &str, path: &str, file_type: &str, size: i64, file_hash: Option<&str>) {
    let files = vault.note_files();
    files
        .upsert_stat(NoteFileStat {
            note_id: id.to_owned(),
            path: path.to_owned(),
            file_type: file_type.to_owned(),
            mime_type: None,
            file_size: Some(size),
            content_hash: None,
            file_hash: file_hash.map(str::to_owned),
            indexed_at: 1,
        })
        .expect("row");
    files.set_file_hash(id, file_hash).expect("file hash");
}

fn measured(id: &str, hash: &str) -> MeasuredFile {
    MeasuredFile {
        note_id: id.to_owned(),
        file_hash: hash.to_owned(),
        text: TEXT.to_owned(),
        properties: vec![IndexedProperty {
            name: "stage".to_owned(),
            type_name: "text".to_owned(),
            text: Some(id.to_owned()),
            value: id.into(),
        }],
    }
}

fn listed(search: &Search, all: bool) -> Vec<String> {
    search
        .unindexed_notes(all)
        .expect("list")
        .into_iter()
        .map(|note| note.note_id)
        .collect()
}

fn seed_three(vault: &Vault) {
    row(vault, "big", "big.md", "markdown", 300, Some("h-big"));
    row(vault, "small", "small.md", "markdown", 10, Some("h-small"));
    row(vault, "picture", "picture.png", "image", 5, Some("h-png"));
    row(vault, "mid", "mid.md", "markdown", 50, Some("h-mid"));
}

fn index_all(search: &Search) {
    let files = ["big", "small", "mid"]
        .map(|id| measured(id, &format!("h-{id}")))
        .to_vec();
    let refs = search.index_note_files(files).expect("write");
    assert!(refs.is_empty(), "no relation value moved: {refs:?}");
}

fn index_db(dir: &Path) -> rusqlite::Connection {
    rusqlite::Connection::open(dir.join("index.db")).expect("index.db")
}

#[test]
fn a_fresh_or_deleted_index_lists_every_markdown_note_smallest_first() {
    let dir = scratch();
    let (vault, search) = open(dir.path());
    seed_three(&vault);
    assert_eq!(listed(&search, false), ["small", "mid", "big"]);
    index_all(&search);
    assert!(listed(&search, false).is_empty());
    drop((search, vault));

    for name in ["index.db", "index.db-wal", "index.db-shm"] {
        let _ = std::fs::remove_file(dir.path().join(name));
    }
    let (_vault, search) = open(dir.path());
    assert_eq!(listed(&search, false), ["small", "mid", "big"]);
}

#[test]
fn the_stored_hash_against_the_file_hash_decides_what_is_listed() {
    let dir = scratch();
    let (vault, search) = open(dir.path());
    row(&vault, "same", "same.md", "markdown", 10, Some("h1"));
    row(
        &vault,
        "moved-on",
        "moved-on.md",
        "markdown",
        20,
        Some("h2"),
    );
    row(&vault, "unread", "unread.md", "markdown", 30, None);
    let files = vec![
        measured("same", "h1"),
        measured("moved-on", "h1"),
        measured("unread", "h1"),
    ];
    search.index_note_files(files).expect("write");

    // A file the tier never hashed has nothing to compare, so only a missing row lists it.
    assert_eq!(listed(&search, false), ["moved-on"]);
    assert_eq!(listed(&search, true), ["same", "moved-on", "unread"]);
}

/// The bytes the tier took are the text the document holds, else the file's last read: the
/// rule the index's read keeps, so a reading of a file the tier retries is not listed again.
#[test]
fn the_text_the_document_holds_is_compared_before_the_file_read() {
    let dir = scratch();
    let (vault, search) = open(dir.path());
    for id in ["kept", "file", "none"] {
        row(&vault, id, &format!("{id}.md"), "markdown", 10, None);
        let files = vault.note_files();
        files.set_hash(id, Some("h-text")).expect("content hash");
        files.set_file_hash(id, Some("h-file")).expect("file hash");
    }
    let files = vec![measured("kept", "h-text"), measured("file", "h-file")];
    search.index_note_files(files).expect("write");

    assert_eq!(listed(&search, false), ["file", "none"]);
}

/// A row's journal day is its record's, never one read from its path: a day's row takes the
/// day, a note at a day's path none. A day owed a move of its file has none, so its row is
/// listed again though the hashes agree, and measured again it keeps no day.
#[test]
fn the_day_the_record_says_decides_too() {
    let dir = scratch();
    let (vault, search) = open(dir.path());
    vault
        .db_handle()
        .call_blocking(|conn| {
            journal::open_day(conn, "2026-01-05", "device-a", 1)?;
            journal::open_day(conn, "2026-01-08", "device-a", 1).map(drop)
        })
        .expect("days");
    row(
        &vault,
        "j2026-01-05",
        "journal/2026-01-05.md",
        "markdown",
        10,
        Some("h1"),
    );
    row(
        &vault,
        "note",
        "journal/2026-01-06.md",
        "markdown",
        20,
        Some("h1"),
    );
    row(
        &vault,
        "j2026-01-08",
        "journal/2026-01-08.md",
        "markdown",
        30,
        Some("h1"),
    );
    let ids = ["j2026-01-05", "note", "j2026-01-08"];
    search
        .index_note_files(ids.iter().map(|id| measured(id, "h1")).collect())
        .expect("write");
    let day = |id: &str| search.note_stats(id).expect("read").expect("a row").date;
    assert_eq!(day("j2026-01-05").as_deref(), Some("2026-01-05"));
    assert_eq!(day("note"), None);
    assert_eq!(day("j2026-01-08").as_deref(), Some("2026-01-08"));
    assert!(listed(&search, false).is_empty());

    vault
        .db_handle()
        .call_blocking(|conn| identity::owe_place(conn, "j2026-01-08", "journal/2026-01-08.md", 2))
        .expect("owed");
    assert_eq!(listed(&search, false), ["j2026-01-08"]);
    search
        .index_note_files(vec![measured("j2026-01-08", "h1")])
        .expect("write");
    assert_eq!(day("j2026-01-08"), None);
    assert!(listed(&search, false).is_empty());
}

#[test]
fn rows_survive_a_reopen() {
    let dir = scratch();
    let (vault, search) = open(dir.path());
    seed_three(&vault);
    index_all(&search);
    drop((search, vault));

    let (_vault, search) = open(dir.path());
    let stored = search.note_stats("mid").expect("read").expect("a row");
    assert_eq!(stored.stats, measure(TEXT));
    assert_eq!(stored.file_hash.as_deref(), Some("h-mid"));
    assert!(listed(&search, false).is_empty());
}

#[test]
fn a_newer_index_is_set_aside_and_rebuilt() {
    let dir = scratch();
    let (vault, search) = open(dir.path());
    seed_three(&vault);
    index_all(&search);
    drop((search, vault));
    index_db(dir.path())
        .execute_batch(&format!(
            "PRAGMA user_version = {}",
            latest_version(INDEX_MIGRATIONS) + 1
        ))
        .expect("a newer build wrote this");

    let vault = open_vault(dir.path());
    let (search, reason) = vault.search_reporting(None).expect("index.db");
    assert!(reason.is_some_and(|reason| reason.contains("newer")));
    let set_aside = std::fs::read_dir(dir.path())
        .expect("list")
        .filter_map(Result::ok)
        .any(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with("index.db.newer-")
        });
    assert!(set_aside, "the newer file is kept beside");
    assert_eq!(search.note_stats("mid").expect("read"), None);
    assert_eq!(listed(&search, false), ["small", "mid", "big"]);
}

#[test]
fn a_version_3_index_migrates_in_place_to_note_stats() {
    let dir = scratch();
    let (vault, search) = open(dir.path());
    seed_three(&vault);
    drop((search, vault));
    // The file an earlier build left: everything but this migration's table.
    index_db(dir.path())
        .execute_batch("DROP TABLE note_stats; PRAGMA user_version = 3;")
        .expect("back to version 3");

    let vault = open_vault(dir.path());
    let (search, reason) = vault.search_reporting(None).expect("index.db");
    assert_eq!(reason, None, "migrated in place, not rebuilt");
    let version: u32 = index_db(dir.path())
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .expect("version");
    assert_eq!(version, latest_version(INDEX_MIGRATIONS));
    assert_eq!(listed(&search, false), ["small", "mid", "big"]);
    index_all(&search);
    assert!(listed(&search, false).is_empty());
}

#[test]
fn rows_of_notes_without_a_markdown_file_are_pruned() {
    let dir = scratch();
    let (vault, search) = open(dir.path());
    seed_three(&vault);
    index_all(&search);
    search
        .index_note_files(vec![measured("ghost", "h-ghost")])
        .expect("a row no file names");
    assert!(vault.note_files().remove("mid").expect("remove"));

    assert_eq!(search.prune_note_stats().expect("prune"), 2);
    assert_eq!(search.note_stats("mid").expect("read"), None);
    assert_eq!(search.note_stats("ghost").expect("read"), None);
    assert!(search.note_stats("small").expect("read").is_some());
    for (id, held) in [("mid", 0), ("ghost", 0), ("small", 1)] {
        let rows = search.note_properties(id).expect("properties");
        assert_eq!(rows.len(), held, "{id}");
    }
    assert_eq!(search.prune_note_stats().expect("prune again"), 0);
}

#[test]
fn frontmatter_hash_persists_migrates_from_v14_and_prunes_with_note_stats() {
    let dir = scratch();
    let (vault, search) = open(dir.path());
    seed_three(&vault);
    index_all(&search);
    let stored = search.note_stats("mid").expect("read").expect("row");
    assert_eq!(
        stored.stats.frontmatter_hash,
        memry_core::domain::note_stats::frontmatter_hash(TEXT)
    );
    drop((search, vault));

    // Simulate an index from v14 before `note_frontmatter_hashes` existed.
    index_db(dir.path())
        .execute_batch("DROP TABLE note_frontmatter_hashes; PRAGMA user_version = 14;")
        .expect("rewind to 14");

    let vault = open_vault(dir.path());
    let (search, reason) = vault.search_reporting(None).expect("open");
    assert_eq!(reason, None, "migrated in place");
    let legacy = search.note_stats("mid").expect("read").expect("row");
    assert_eq!(legacy.stats.frontmatter_hash, None);

    // Re-measuring populates the hash; forgetting removes both rows.
    search
        .index_note_files(vec![measured("mid", "h-mid")])
        .expect("re-measure");
    let updated = search.note_stats("mid").expect("read").expect("row");
    assert_eq!(
        updated.stats.frontmatter_hash,
        memry_core::domain::note_stats::frontmatter_hash(TEXT)
    );
    assert!(search.forget_note_stats("mid").expect("forget"));
    let remaining: i64 = index_db(dir.path())
        .query_row(
            "SELECT count(*) FROM note_frontmatter_hashes WHERE note_id = 'mid'",
            [],
            |r| r.get(0),
        )
        .expect("count");
    assert_eq!(remaining, 0);
}
