//! A binary vault file becomes a file note, against real SQLite (`handleNonMarkdownFileAdd`,
//! `apps/desktop/src/main/vault/watcher.ts:1249-1312`).
//!
//! | Test                                                       | Rule                                 |
//! | ---------------------------------------------------------- | ------------------------------------ |
//! | a binary file creates a file note with no body, queued once | Electron's watcher, binary payload  |
//! | an unfiled file note of the same name defers                | an id is never minted twice          |
//! | this device's own unfiled file note is the file's            | a crash before the row is recovered  |
//! | an Electron vault the core did not import mints nothing     | Electron ids come from Step 36 only  |
//! | a file note's removed file deletes it and queues the delete | `handleFileDelete`, `syncNoteDelete` |
//! | a file note whose file never landed here keeps its note     | a delete reaches every device        |

#![cfg(feature = "markdown")]

#[allow(unused_imports)]
use crate::note_identity_support;

use memry_core::domain::note_files::{self, NoteFileStat};
use memry_core::domain::notes::binary_files::{BinaryFile, adopt_binary};
use memry_core::domain::notes::identity::{
    Adopted, Deferral, ELECTRON_IMPORT_META_KEY, Removed, VAULT_ORIGIN_META_KEY,
};
use memry_core::domain::notes::removal;
use memry_core::sync::attachments::store::download_failures;
use note_identity_support::{
    BORN, DEVICE, NOW, TOUCHED, clear_outbox, deleted, give_row, note_count, outbox, payload,
    pulled, run, set_meta,
};
use rusqlite::OptionalExtension as _;
use serde_json::json;

fn photo(folder: Option<&'static str>) -> BinaryFile<'static> {
    BinaryFile {
        title: "photo",
        folder_path: folder,
        file_type: "image",
        mime_type: Some("image/png"),
        created_ms: BORN,
        modified_ms: TOUCHED,
        electron_db_beside: false,
    }
}

fn adopt(db: &memry_core::storage::Db, file: BinaryFile<'_>, id: &str) -> Adopted {
    run(db, |conn| adopt_binary(conn, &file, id, DEVICE, NOW))
}

fn created(id: &str) -> Adopted {
    Adopted::Created(id.to_owned())
}

#[test]
fn a_binary_file_creates_a_file_note_with_no_body_queued_once() {
    let db = note_identity_support::open("binary-create");
    assert_eq!(adopt(&db, photo(Some("sources")), "bin1"), created("bin1"));

    let stored = payload(&db, "bin1");
    assert_eq!(stored["title"], json!("photo"));
    assert_eq!(stored["fileType"], json!("image"));
    assert_eq!(stored["mimeType"], json!("image/png"));
    assert_eq!(stored["folderPath"], json!("sources"));
    assert_eq!(stored["clock"], json!({"device-a": 1}));
    assert_eq!(stored["createdAt"], json!("2023-11-14T22:13:20.000Z"));
    assert!(stored.get("content").is_none(), "a file note has no text");
    assert!(
        stored.get("attachmentId").is_none(),
        "named once its upload lands"
    );
    assert_eq!(outbox(&db), vec![("upsert".to_owned(), "bin1".to_owned())]);

    let (file_type, mime, body): (String, Option<String>, Option<i64>) = run(&db, |conn| {
        Ok(conn
            .query_row(
                "SELECT n.file_type, n.mime_type,
                        (SELECT 1 FROM note_bodies b WHERE b.note_id = n.id)
                   FROM notes n WHERE n.id = 'bin1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .expect("query")
            .expect("the note row"))
    });
    assert_eq!(file_type, "image");
    assert_eq!(mime.as_deref(), Some("image/png"));
    assert_eq!(
        body, None,
        "no body row: the file note's bytes are its file"
    );
}

#[test]
fn an_unfiled_file_note_of_the_same_name_defers() {
    let db = note_identity_support::open("binary-unfiled");
    let record = json!({
        "title": "photo",
        "fileType": "image",
        "mimeType": "image/png",
        "folderPath": "sources",
        "clock": {"device-b": 1},
        "createdAt": "2025-01-01T00:00:00.000Z",
        "modifiedAt": "2025-01-01T00:00:00.000Z",
    });
    pulled(&db, "pulled", &record);
    assert_eq!(
        adopt(&db, photo(Some("sources")), "minted"),
        Adopted::Deferred(Deferral::Undecided)
    );
    assert_eq!(note_count(&db), 1);
    assert!(outbox(&db).is_empty());

    // Another folder, or the note once its row names its own file, is not this file.
    assert_eq!(adopt(&db, photo(None), "root"), created("root"));
    give_row(&db, "pulled", "sources/photo.png");
    assert_eq!(
        adopt(&db, photo(Some("sources")), "minted"),
        created("minted")
    );
}

#[test]
fn this_devices_own_unfiled_file_note_is_the_files() {
    // A crash (or a failed row write) between the record and its row: the next attempt names
    // the record this device made rather than defer on it forever.
    let db = note_identity_support::open("binary-own-unfiled");
    assert_eq!(adopt(&db, photo(Some("sources")), "bin1"), created("bin1"));
    assert_eq!(
        adopt(&db, photo(Some("sources")), "bin2"),
        Adopted::Existing("bin1".to_owned())
    );
    assert_eq!(note_count(&db), 1);
    assert_eq!(outbox(&db), vec![("upsert".to_owned(), "bin1".to_owned())]);

    // A record a peer made for the same name still defers: its upload may be in flight.
    pulled(
        &db,
        "theirs",
        &json!({
            "title": "clip",
            "fileType": "image",
            "folderPath": "sources",
            "clock": {"device-b": 1, DEVICE: 1},
            "createdAt": "2025-01-01T00:00:00.000Z",
            "modifiedAt": "2025-01-01T00:00:00.000Z",
        }),
    );
    let clip = BinaryFile {
        title: "clip",
        ..photo(Some("sources"))
    };
    assert_eq!(
        adopt(&db, clip, "minted"),
        Adopted::Deferred(Deferral::Undecided)
    );
}

#[test]
fn an_electron_vault_the_core_did_not_import_mints_nothing() {
    let db = note_identity_support::open("binary-electron");
    let beside = BinaryFile {
        electron_db_beside: true,
        ..photo(None)
    };
    let withheld = Adopted::Deferred(Deferral::ElectronNotImported);
    assert_eq!(adopt(&db, beside, "minted"), withheld);
    set_meta(&db, VAULT_ORIGIN_META_KEY, "electron");
    assert_eq!(adopt(&db, beside, "minted"), withheld);
    assert_eq!(note_count(&db), 0);
    assert!(outbox(&db).is_empty());

    set_meta(&db, ELECTRON_IMPORT_META_KEY, "{\"version\":1}");
    assert_eq!(adopt(&db, beside, "minted"), created("minted"));
}

/// The row the tier records for a file note's file: no hashes, a file type and a size.
fn give_file_row(db: &memry_core::storage::Db, id: &str, path: &str, size: i64) {
    let stat = NoteFileStat {
        note_id: id.to_owned(),
        path: path.to_owned(),
        file_type: "image".to_owned(),
        mime_type: Some("image/png".to_owned()),
        file_size: Some(size),
        content_hash: None,
        file_hash: None,
        indexed_at: NOW,
    };
    run(db, |conn| note_files::upsert_stats(conn, &[stat]));
}

fn remove(db: &memry_core::storage::Db, id: &str, path: &str) -> Removed {
    run(db, |conn| removal::removed(conn, id, path, DEVICE, NOW))
}

#[test]
fn a_file_notes_removed_file_deletes_it_and_queues_the_delete() {
    let db = note_identity_support::open("binary-removed");
    assert_eq!(adopt(&db, photo(None), "bin1"), created("bin1"));
    give_file_row(&db, "bin1", "photo.png", 4);
    clear_outbox(&db);

    assert_eq!(remove(&db, "bin1", "photo.png"), Removed::Deleted);
    assert!(deleted(&db, "bin1"));
    assert_eq!(outbox(&db), vec![("delete".to_owned(), "bin1".to_owned())]);
}

#[test]
fn a_file_note_whose_file_never_landed_here_keeps_its_note() {
    // `file_note_row` names a pulled file note's path with size 0 and owes its download.
    let db = note_identity_support::open("binary-never-landed");
    pulled(
        &db,
        "theirs",
        &json!({
            "title": "photo",
            "fileType": "image",
            "mimeType": "image/png",
            "attachmentId": "att1",
            "clock": {"device-b": 1},
            "createdAt": "2025-01-01T00:00:00.000Z",
            "modifiedAt": "2025-01-01T00:00:00.000Z",
        }),
    );
    give_file_row(&db, "theirs", "photo.png", 0);
    run(&db, |conn| {
        download_failures::owe(conn, "theirs", "att1", NOW)
    });
    clear_outbox(&db);
    assert_eq!(remove(&db, "theirs", "photo.png"), Removed::Undecided);

    // A file at the path that is not the download, the download still owed: kept too.
    give_file_row(&db, "theirs", "photo.png", 4);
    assert_eq!(remove(&db, "theirs", "photo.png"), Removed::Undecided);
    assert!(!deleted(&db, "theirs"));
    assert!(outbox(&db).is_empty());

    // Once the download landed, the file is the whole note.
    run(&db, |conn| download_failures::clear(conn, "theirs", "att1"));
    assert_eq!(remove(&db, "theirs", "photo.png"), Removed::Deleted);
    assert_eq!(
        outbox(&db),
        vec![("delete".to_owned(), "theirs".to_owned())]
    );
}
