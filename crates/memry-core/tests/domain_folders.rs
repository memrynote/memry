//! Folder domain writes against real SQLite (T126, FR-051).
//!
//! | Test                                        | Rule                             |
//! | ------------------------------------------- | -------------------------------- |
//! | a create writes an explicit null icon        | chapter 13 §13.7.10              |
//! | a rename re-keys the subtree and the notes   | §13.6, §A.4, FR-051              |
//! | the re-key carries the unknown keys          | FR-033, §13.2                    |
//! | a folder with no config still moves its notes | §13.7.10                       |
//! | a move into itself and onto a used path fail | one transaction, nothing written |
//! | a delete refuses a subtree that holds notes  | no chapter defines a cascade     |
//! | a tree delete takes the subtree, notes stay  | desktop `rm -rf`, caller deletes notes |
//! | a tree delete drops the subtree's order rows | no inherited slot                |
//! | a tree delete of a folder with no config     | a folder made in a file manager  |
//! | a folder is deleted with no record and a tombstone | `isDeletedFolder`, the prune |
//! | a found folder is recorded unless named or deleted | a delete in any case, one transaction |
//! | a found folder a clockless pulled delete names gets no record | the delete, not a window |
//! | a gone folder's records are kept for a note in it | the note is still in that folder |

use memry_core::domain::{folders, note_positions, notes};
use memry_core::storage::repositories::{projectors, sync_items};
use memry_core::storage::{Db, open_data};
use memry_core::sync::store;
use rusqlite::{Connection, params};
use serde_json::{Value, json};

const NOW: i64 = 1_760_000_000_000;
const DEVICE: &str = "device-a";

fn open(label: &str) -> Db {
    let dir = tempfile::Builder::new()
        .prefix(&format!("memry-domain-{label}-"))
        .tempdir()
        .expect("the scratch directory")
        .keep();
    std::fs::create_dir_all(&dir).expect("the scratch directory");
    open_data(&dir.join("data.db")).expect("open data.db")
}

fn note_in(
    conn: &Connection,
    id: &str,
    folder: &str,
) -> Result<(), memry_core::api::errors::StorageError> {
    notes::create(
        conn,
        &notes::NewNote {
            id,
            title: id,
            folder_path: Some(folder),
            content: "",
            tags: &[],
            properties: None,
            emoji: None,
        },
        DEVICE,
        NOW,
    )?;
    Ok(())
}

fn payload_of(conn: &Connection, item_type: &str, item_id: &str) -> Value {
    let raw = sync_items::push_payload(conn, item_type, item_id)
        .expect("read the row")
        .expect("a payload");
    serde_json::from_str(&raw).expect("valid JSON")
}

fn live_folders(conn: &Connection) -> Vec<String> {
    let mut statement = conn
        .prepare("SELECT path FROM folders WHERE deleted_at IS NULL ORDER BY path")
        .expect("prepare");
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .expect("query");
    rows.map(|row| row.expect("a row")).collect()
}

fn queued_keys(conn: &Connection) -> Vec<(String, String, String)> {
    let mut statement = conn
        .prepare("SELECT item_type, item_id, op FROM outbox ORDER BY item_type, item_id, op")
        .expect("prepare");
    let rows = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .expect("query");
    rows.map(|row| row.expect("a row")).collect()
}

fn folder_of(conn: &Connection, note_id: &str) -> Option<String> {
    conn.query_row(
        "SELECT folder_path FROM notes WHERE id = ?1",
        params![note_id],
        |row| row.get(0),
    )
    .expect("the projection row")
}

#[test]
fn a_create_writes_the_nullable_icon_key_and_derives_the_tree_columns() {
    let db = open("folders-create");
    db.call_blocking(|conn| {
        folders::create(conn, "Notes", None, DEVICE, NOW)?.acknowledge();
        folders::create(conn, "Notes/Protocol", Some("book"), DEVICE, NOW)?.acknowledge();

        let root = payload_of(conn, "folder_config", "Notes");
        assert!(
            root.get("icon").is_some(),
            "§13.7.10 makes `icon` nullable, not optional: the key is always there"
        );
        assert_eq!(root["icon"], Value::Null);
        assert_eq!(root["clock"], json!({"device-a": 1}));

        let (parent, name, icon): (Option<String>, String, Option<String>) = conn
            .query_row(
                "SELECT parent_path, name, icon FROM folders WHERE path = 'Notes/Protocol'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("the projection row");
        assert_eq!(parent.as_deref(), Some("Notes"));
        assert_eq!(name, "Protocol");
        assert_eq!(icon.as_deref(), Some("book"));
        Ok(())
    })
    .expect("create");
}

#[test]
fn a_rename_re_keys_every_descendant_config_and_rewrites_every_note_path() {
    let db = open("folders-rename");
    db.call_blocking(|conn| {
        folders::create(conn, "Notes", None, DEVICE, NOW)?;
        folders::create(conn, "Notes/Protocol", Some("book"), DEVICE, NOW)?;
        folders::create(conn, "Notes2", None, DEVICE, NOW)?;
        note_in(conn, "note1", "Notes")?;
        note_in(conn, "note2", "Notes/Protocol")?;
        note_in(conn, "note3", "Notes2")?;

        let moved = folders::rename(conn, "Notes", "Archive", DEVICE, NOW + 1)?;
        assert_eq!(moved.to, "Archive");
        assert_eq!(
            moved.folders,
            vec![
                ("Notes".to_owned(), "Archive".to_owned()),
                ("Notes/Protocol".to_owned(), "Archive/Protocol".to_owned()),
            ]
        );
        assert_eq!(moved.notes, vec!["note1".to_owned(), "note2".to_owned()]);

        // The sibling that merely shares a prefix did not move.
        assert_eq!(
            live_folders(conn),
            vec![
                "Archive".to_owned(),
                "Archive/Protocol".to_owned(),
                "Notes2".to_owned()
            ]
        );
        assert_eq!(folder_of(conn, "note1").as_deref(), Some("Archive"));
        assert_eq!(
            folder_of(conn, "note2").as_deref(),
            Some("Archive/Protocol")
        );
        assert_eq!(folder_of(conn, "note3").as_deref(), Some("Notes2"));

        // The old ids are tombstoned and their deletes are queued alongside
        // the new ids' upserts: a re-key is a create plus a delete, because
        // the id is the path.
        let old = sync_items::load(conn, "folder_config", "Notes")?.expect("the old row");
        assert_eq!(old.deleted_at, Some(NOW + 1));
        let queued = queued_keys(conn);
        assert!(queued.contains(&(
            "folder_config".to_owned(),
            "Archive".to_owned(),
            "upsert".to_owned()
        )));
        assert!(queued.contains(&(
            "folder_config".to_owned(),
            "Notes".to_owned(),
            "delete".to_owned()
        )));
        assert!(queued.contains(&("note".to_owned(), "note2".to_owned(), "upsert".to_owned())));
        Ok(())
    })
    .expect("rename");
}

#[test]
fn the_re_key_carries_a_key_this_build_does_not_model() {
    let db = open("folders-unknown-key");
    db.call_blocking(|conn| {
        let newer = r#"{"icon":"book","position":3,"clock":{"device-b":4}}"#;
        sync_items::apply_remote(
            conn,
            &sync_items::InboundRecord {
                item_type: "folder_config".to_owned(),
                item_id: "Notes".to_owned(),
                payload_json: newer.to_owned(),
                server_cursor: Some(11),
                signer_device_id: Some("device-b".to_owned()),
                updated_at: NOW,
                deleted_at: None,
            },
            NOW,
        )?;

        folders::rename(conn, "Notes", "Archive", DEVICE, NOW + 1)?;
        let moved = payload_of(conn, "folder_config", "Archive");
        assert_eq!(moved["icon"], json!("book"));
        assert_eq!(
            moved["position"],
            json!(3),
            "`position` has no reader here and must ride the re-key anyway"
        );
        assert_eq!(
            moved["clock"],
            json!({"device-a": 1, "device-b": 4}),
            "the peer's ticks are kept and this device's is added"
        );
        Ok(())
    })
    .expect("re-key");
}

#[test]
fn a_folder_that_only_exists_because_notes_are_in_it_still_moves() {
    let db = open("folders-implicit");
    db.call_blocking(|conn| {
        note_in(conn, "note1", "Inbox/Today")?;

        let moved = folders::move_to(conn, "Inbox", Some("Archive"), DEVICE, NOW + 1)?;
        assert!(
            moved.folders.is_empty(),
            "there was no folder_config to move"
        );
        assert_eq!(moved.notes, vec!["note1".to_owned()]);
        assert_eq!(
            folder_of(conn, "note1").as_deref(),
            Some("Archive/Inbox/Today")
        );
        Ok(())
    })
    .expect("implicit");
}

#[test]
fn a_move_that_cannot_be_made_sense_of_is_refused_and_writes_nothing() {
    let db = open("folders-refused");
    db.call_blocking(|conn| {
        folders::create(conn, "Notes", None, DEVICE, NOW)?;
        folders::create(conn, "Archive", None, DEVICE, NOW)?;
        note_in(conn, "note1", "Notes")?;
        conn.execute("DELETE FROM outbox", []).expect("drain");

        assert!(
            folders::move_to(conn, "Notes", Some("Notes"), DEVICE, NOW + 1).is_err(),
            "a folder cannot be moved inside itself"
        );
        assert!(
            folders::rename(conn, "Notes", "Archive", DEVICE, NOW + 1).is_err(),
            "the target path is already in use"
        );
        assert!(folders::rename(conn, "Notes", "a/b", DEVICE, NOW + 1).is_err());
        assert!(folders::create(conn, "/Notes", None, DEVICE, NOW + 1).is_err());

        assert_eq!(
            live_folders(conn),
            vec!["Archive".to_owned(), "Notes".to_owned()]
        );
        assert_eq!(folder_of(conn, "note1").as_deref(), Some("Notes"));
        let queued: i64 = conn
            .query_row("SELECT count(*) FROM outbox", [], |row| row.get(0))
            .expect("count");
        assert_eq!(queued, 0, "a refused move queues nothing");
        Ok(())
    })
    .expect("refuse");
}

#[test]
fn a_delete_refuses_while_the_subtree_still_holds_a_note_and_then_takes_the_subtree() {
    let db = open("folders-delete");
    db.call_blocking(|conn| {
        folders::create(conn, "Notes", None, DEVICE, NOW)?;
        folders::create(conn, "Notes/Protocol", None, DEVICE, NOW)?;
        note_in(conn, "note1", "Notes/Protocol")?;

        let refused = folders::delete(conn, "Notes", DEVICE, NOW + 1);
        assert!(refused.is_err(), "no chapter defines a cascading delete");
        assert_eq!(
            live_folders(conn),
            vec!["Notes".to_owned(), "Notes/Protocol".to_owned()]
        );

        notes::move_to_folder(conn, "note1", None, DEVICE, NOW + 2)?;
        let removed = folders::delete(conn, "Notes", DEVICE, NOW + 3)?;
        assert_eq!(
            removed.folders,
            vec!["Notes".to_owned(), "Notes/Protocol".to_owned()]
        );
        assert!(live_folders(conn).is_empty());

        let child = sync_items::load(conn, "folder_config", "Notes/Protocol")?.expect("the row");
        assert_eq!(child.deleted_at, Some(NOW + 3));
        assert!(folders::delete(conn, "Notes", DEVICE, NOW + 4).is_err());
        Ok(())
    })
    .expect("delete");
}

#[test]
fn a_rename_and_a_delete_carry_the_manual_order_in_their_own_transaction() {
    let db = open("folders-positions");
    db.call_blocking(|conn| {
        folders::create(conn, "Notes", None, DEVICE, NOW)?;
        folders::create(conn, "Other", None, DEVICE, NOW)?;
        note_positions::reorder(
            conn,
            "Notes",
            &["Notes/a.md".to_owned(), "Notes/b.md".to_owned()],
        )?;
        note_positions::reorder(conn, "Other", &["Other/c.md".to_owned()])?;

        folders::rename(conn, "Notes", "Archive", DEVICE, NOW + 1)?;
        let paths =
            |conn: &Connection| -> Result<Vec<String>, memry_core::api::errors::StorageError> {
                Ok(note_positions::all(conn)?
                    .into_iter()
                    .map(|row| row.path)
                    .collect())
            };
        assert_eq!(paths(conn)?, ["Archive/a.md", "Archive/b.md", "Other/c.md"]);

        // A rename that is refused leaves the order rows where they were.
        assert!(folders::rename(conn, "Archive", "Other", DEVICE, NOW + 2).is_err());
        assert_eq!(paths(conn)?, ["Archive/a.md", "Archive/b.md", "Other/c.md"]);

        folders::delete(conn, "Other", DEVICE, NOW + 3)?;
        assert_eq!(paths(conn)?, ["Archive/a.md", "Archive/b.md"]);
        Ok(())
    })
    .expect("positions follow the folder");
}

#[test]
fn a_tree_delete_takes_the_folder_records_and_order_rows_and_leaves_the_notes_to_the_caller() {
    let db = open("folders-delete-tree");
    db.call_blocking(|conn| {
        folders::create(conn, "Notes", None, DEVICE, NOW)?;
        folders::create(conn, "Notes/Protocol", None, DEVICE, NOW)?;
        folders::create(conn, "Notes2", None, DEVICE, NOW)?;
        note_in(conn, "note1", "Notes/Protocol")?;
        note_positions::reorder(conn, "Notes", &["Notes/a.md".to_owned()])?;
        note_positions::reorder(conn, "Notes2", &["Notes2/b.md".to_owned()])?;
        conn.execute("DELETE FROM outbox", []).map_err(|error| {
            memry_core::api::errors::StorageError::Failed {
                what: error.to_string(),
            }
        })?;

        let removed = folders::delete_tree(conn, "Notes", DEVICE, NOW + 1)?;

        assert_eq!(
            removed.folders,
            vec!["Notes".to_owned(), "Notes/Protocol".to_owned()]
        );
        assert_eq!(live_folders(conn), vec!["Notes2".to_owned()]);
        assert_eq!(
            queued_keys(conn),
            vec![
                (
                    "folder_config".to_owned(),
                    "Notes".to_owned(),
                    "delete".to_owned()
                ),
                (
                    "folder_config".to_owned(),
                    "Notes/Protocol".to_owned(),
                    "delete".to_owned()
                ),
            ]
        );
        assert_eq!(folder_of(conn, "note1").as_deref(), Some("Notes/Protocol"));
        let rows = note_positions::all(conn)?;
        assert_eq!(
            rows.iter().map(|row| row.path.as_str()).collect::<Vec<_>>(),
            ["Notes2/b.md"],
            "the sibling that shares the prefix keeps its order"
        );
        Ok(())
    })
    .expect("delete tree");
}

#[test]
fn a_tree_delete_of_a_folder_with_no_config_row_is_not_an_error() {
    let db = open("folders-delete-tree-bare");
    db.call_blocking(|conn| {
        note_positions::reorder(conn, "Made in Finder", &["Made in Finder/a.md".to_owned()])?;

        let removed = folders::delete_tree(conn, "Made in Finder", DEVICE, NOW)?;

        assert!(removed.folders.is_empty());
        assert!(note_positions::all(conn)?.is_empty());
        assert!(queued_keys(conn).is_empty());
        Ok(())
    })
    .expect("delete tree");
}

// #2409: a folder re-created at a deleted path is a create over its own
// tombstone, and its clock happens strictly after the delete's.
#[test]
fn a_folder_re_created_at_a_deleted_path_succeeds_and_is_after_its_tombstone() {
    use memry_core::sync::clock::{ClockOrder, VectorClock, compare};
    let db = open("folders-recreate");
    db.call_blocking(|conn| {
        folders::create(conn, "Notes", Some("book"), DEVICE, NOW)?.acknowledge();
        folders::delete(conn, "Notes", DEVICE, NOW + 1)?;
        let tombstone: VectorClock =
            serde_json::from_value(payload_of(conn, "folder_config", "Notes")["clock"].clone())
                .expect("a clock");

        folders::create(conn, "Notes", None, DEVICE, NOW + 2)?.acknowledge();

        let recreated = payload_of(conn, "folder_config", "Notes");
        let clock: VectorClock =
            serde_json::from_value(recreated["clock"].clone()).expect("a clock");
        assert_eq!(compare(&clock, &tombstone), ClockOrder::After);
        assert_eq!(recreated["icon"], Value::Null, "a create, not a revival");
        let row = sync_items::load(conn, "folder_config", "Notes")?.expect("the row");
        assert_eq!(row.deleted_at, None);
        assert_eq!(live_folders(conn), vec!["Notes".to_owned()]);
        Ok(())
    })
    .expect("re-create");
}

#[test]
fn setting_a_folder_icon_edits_in_place_creates_when_missing_and_clears_with_null() {
    let db = open("folders-icon");
    db.call_blocking(|conn| {
        // No folder_config yet: the icon creates one.
        note_in(conn, "note1", "Inbox")?;
        folders::set_icon(conn, "Inbox", Some("📚"), DEVICE, NOW)?.acknowledge();
        assert_eq!(
            payload_of(conn, "folder_config", "Inbox")["icon"],
            json!("📚")
        );

        // A config that exists is edited, keeping its clock lineage and unknown keys.
        folders::create(conn, "Notes", None, DEVICE, NOW)?.acknowledge();
        folders::set_icon(conn, "Notes", Some("🌱"), DEVICE, NOW + 1)?.acknowledge();
        let edited = payload_of(conn, "folder_config", "Notes");
        assert_eq!(edited["icon"], json!("🌱"));
        assert_eq!(edited["clock"], json!({"device-a": 2}));

        let projected: Option<String> = conn
            .query_row("SELECT icon FROM folders WHERE path = 'Notes'", [], |r| {
                r.get(0)
            })
            .expect("the projection row");
        assert_eq!(projected.as_deref(), Some("🌱"));

        // Clearing writes an explicit null, never an absent key.
        folders::set_icon(conn, "Notes", None, DEVICE, NOW + 2)?.acknowledge();
        let cleared = payload_of(conn, "folder_config", "Notes");
        assert!(cleared.get("icon").is_some());
        assert_eq!(cleared["icon"], Value::Null);
        Ok(())
    })
    .expect("icon");
}

/// The prune removes only a folder deleted somewhere (`isDeletedFolder`): no live record and a
/// tombstone. A folder that never had a record, or one made again over its tombstone, is not.
#[test]
fn a_folder_is_deleted_with_no_record_and_a_tombstone() {
    let db = open("folders-deleted");
    db.call_blocking(|conn| {
        folders::create(conn, "Gone", None, DEVICE, NOW)?.acknowledge();
        folders::create(conn, "Gone/Sub", None, DEVICE, NOW)?.acknowledge();
        folders::create(conn, "Back", None, DEVICE, NOW)?.acknowledge();
        assert!(!folders::deleted(conn, "Gone")?);

        folders::delete_tree(conn, "Gone", DEVICE, NOW + 1)?;
        folders::delete_tree(conn, "Back", DEVICE, NOW + 1)?;
        folders::create(conn, "Back", None, DEVICE, NOW + 2)?.acknowledge();

        assert!(folders::deleted(conn, "Gone")?);
        assert!(folders::deleted(conn, "Gone/Sub")?);
        assert!(!folders::deleted(conn, "Back")?);
        assert!(!folders::deleted(conn, "Never")?);
        Ok(())
    })
    .unwrap();
}

/// A folder found on disk is recorded unless a live record is at its path or a tombstone names
/// it in any case or Unicode form with no live record in any: the check and the write are one
/// transaction, so a delete committed meanwhile is never written over.
#[test]
fn a_found_folder_is_recorded_unless_a_record_or_a_delete_names_it() {
    let db = open("folders-found");
    db.call_blocking(|conn| {
        folders::create(conn, "Work", None, DEVICE, NOW)?.acknowledge();
        folders::delete_tree(conn, "Work", DEVICE, NOW + 1)?;
        folders::create(conn, "Live", None, DEVICE, NOW)?.acknowledge();
        let decomposed = "Cafe\u{301}";
        folders::create(conn, decomposed, None, DEVICE, NOW)?.acknowledge();
        folders::delete_tree(conn, decomposed, DEVICE, NOW + 1)?;

        let found = |path, icon| folders::create_unless_deleted(conn, path, icon, DEVICE, NOW + 2);
        assert!(!found("work", None)?);
        assert!(!found("café", None)?);
        assert!(!found("Live", None)?);
        assert!(found("live", None)?);
        assert!(found("New", Some("x"))?);
        assert_eq!(live_folders(conn), ["Live", "New", "live"]);
        assert_eq!(payload_of(conn, "folder_config", "New")["icon"], "x");
        Ok(())
    })
    .unwrap();
}

/// A pulled delete that carries no clock marks the record deleted and keeps no tombstone clock
/// (`apply_tombstone`). A folder found after it, in any case or Unicode form, gets no record: the
/// record would push the folder back over the delete to every device.
#[test]
fn a_found_folder_a_clockless_pulled_delete_names_gets_no_record() {
    let db = open("folders-found-clockless");
    db.call_blocking(|conn| {
        let pulled_delete = |path: &str| {
            store::mark_deleted(conn, folders::ITEM_TYPE, path, NOW + 1, Some(7), NOW + 1)?;
            projectors::delete(conn, folders::ITEM_TYPE, path, NOW + 1)
        };
        folders::create(conn, "Old", None, DEVICE, NOW)?.acknowledge();
        pulled_delete("Old")?;
        pulled_delete("Cafe\u{301}")?;

        let found = |path| folders::create_unless_deleted(conn, path, None, DEVICE, NOW + 2);
        assert!(!found("Old")?);
        assert!(!found("old")?);
        assert!(!found("café")?);
        assert!(found("Older")?);
        assert_eq!(live_folders(conn), ["Older"]);
        Ok(())
    })
    .unwrap();
}

/// A batch answers each folder as one call would, a folder created earlier in it counting as
/// live: `Work` deleted, then `work` and `WORK` found together on a case-sensitive disk, gives
/// none a record, while `New` and `new` both get one. A path no record can hold writes nothing.
#[test]
fn a_batch_of_found_folders_is_answered_as_one_call_per_folder() {
    let db = open("folders-found-batch");
    db.call_blocking(|conn| {
        folders::create(conn, "Work", None, DEVICE, NOW)?.acknowledge();
        folders::delete_tree(conn, "Work", DEVICE, NOW + 1)?;
        let found = |paths: &[&str]| {
            let found: Vec<(String, Option<String>)> = paths
                .iter()
                .map(|path| ((*path).to_owned(), None))
                .collect();
            folders::create_all_unless_deleted(conn, &found, DEVICE, NOW + 2)
        };
        assert_eq!(
            found(&["work", "New", "new", "WORK", "New"])?,
            [false, true, true, false, false]
        );
        assert_eq!(live_folders(conn), ["New", "new"]);
        assert!(found(&["Other", " bad"]).is_err());
        assert_eq!(live_folders(conn), ["New", "new"]);
        Ok(())
    })
    .unwrap();
}

/// A folder removed from disk keeps its records while a live note is in it, without an error,
/// and loses them, its subtree's included, once none is.
#[test]
fn a_gone_folders_records_are_kept_while_a_note_is_in_it() {
    let db = open("folders-gone");
    db.call_blocking(|conn| {
        folders::create(conn, "Gone", None, DEVICE, NOW)?.acknowledge();
        folders::create(conn, "Gone/Sub", None, DEVICE, NOW)?.acknowledge();
        note_in(conn, "n1", "Gone/Sub")?;
        assert_eq!(
            folders::delete_unless_held(conn, "Gone", DEVICE, NOW + 1)?,
            None
        );
        assert_eq!(live_folders(conn), ["Gone", "Gone/Sub"]);

        notes::delete(conn, "n1", DEVICE, NOW + 2)?.acknowledge();
        let removal = folders::delete_unless_held(conn, "Gone", DEVICE, NOW + 3)?;
        assert_eq!(
            removal.map(|removal| removal.folders),
            Some(vec!["Gone".to_owned(), "Gone/Sub".to_owned()])
        );
        assert_eq!(live_folders(conn), Vec::<String>::new());
        Ok(())
    })
    .unwrap();
}
