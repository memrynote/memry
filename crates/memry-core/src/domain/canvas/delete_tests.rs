//! A canvas delete, and a note delete taking its canvases with it (#6668).

use serde_json::json;

use super::tests::{LOCAL_DEVICE, NOW, VAULT_ID, inbound, open, outbox, scene_with, seed};
use super::{ITEM_TYPE, delete, get, list_owned_by};
use crate::api::auth::LocalDevice;
use crate::api::canvas::Canvases;
use crate::api::errors::StorageError;
use crate::domain::notes::{self, NewNote};
use crate::storage::repositories::sync_items::{self, ApplyOutcome};
use crate::sync::apply::apply_inbound_on;

fn deleted_at(conn: &rusqlite::Connection, id: &str) -> Option<i64> {
    sync_items::load(conn, ITEM_TYPE, id)
        .expect("load")
        .expect("a row")
        .deleted_at
}

#[test]
fn a_canvas_delete_tombstones_it_and_queues_the_delete() {
    let (db, _dir) = open("canvas-delete-local");
    db.call_blocking(|conn| {
        seed(conn, "c1", &scene_with("n"), json!({ "A": 1 }), json!({}));
        assert!(delete(conn, "c1", LOCAL_DEVICE, NOW)?);
        assert_eq!(get(conn, "c1")?, None);
        assert_eq!(deleted_at(conn, "c1"), Some(NOW));
        assert_eq!(
            outbox(conn),
            [(ITEM_TYPE.to_owned(), "c1".to_owned(), "delete".to_owned())]
        );
        assert!(!delete(conn, "c1", LOCAL_DEVICE, NOW)?);
        Ok(())
    })
    .expect("delete");
}

#[test]
fn api_canvas_delete_returns_not_found_when_already_deleted() {
    let (db, _dir) = open("canvas-api-delete");
    db.call_blocking(|conn| {
        seed(conn, "c1", &scene_with("n"), json!({ "A": 1 }), json!({}));
        Ok(())
    })
    .expect("seed");
    let canvases = Canvases::for_device(
        db.clone(),
        VAULT_ID.to_owned(),
        &LocalDevice::from_public_key(&[7u8; 32]).expect("device"),
    );
    canvases.delete("c1".to_owned()).expect("first delete");
    assert_eq!(canvases.canvas("c1".to_owned()).expect("get"), None);
    assert!(matches!(
        canvases.delete("c1".to_owned()),
        Err(StorageError::NotFound { .. })
    ));
}

#[test]
fn a_note_delete_tombstones_and_queues_its_canvas_and_the_conflict_copy() {
    let (db, _dir) = open("canvas-delete-with-note");
    db.call_blocking(|conn| {
        let note = NewNote {
            id: "note-1",
            title: "Plan",
            folder_path: None,
            content: "",
            tags: &[],
            properties: None,
            emoji: None,
        };
        notes::create(conn, &note, LOCAL_DEVICE, NOW)?.acknowledge();
        seed(
            conn,
            "c1",
            &scene_with("note-ink"),
            json!({ "A": 2 }),
            json!({ "ownerNoteId": "note-1" }),
        );
        seed(conn, "free", &scene_with("x"), json!({ "A": 1 }), json!({}));
        seed(
            conn,
            "other",
            &scene_with("y"),
            json!({ "A": 1 }),
            json!({ "ownerNoteId": "note-2" }),
        );
        // A concurrent desktop edit makes the conflict copy, owned by note-1.
        let desktop = inbound(
            "c1",
            json!({ "id": "c1", "vaultId": VAULT_ID, "scene": scene_with("note-desktop"),
                    "clock": { "B": 3 } }),
        );
        assert_eq!(
            apply_inbound_on(conn, &desktop, NOW, Some(LOCAL_DEVICE))?,
            ApplyOutcome::Applied
        );
        let owned: Vec<String> = list_owned_by(conn, "note-1")?
            .into_iter()
            .map(|canvas| canvas.id)
            .collect();
        assert_eq!(owned.len(), 2, "{owned:?}");
        conn.execute("DELETE FROM outbox", [])
            .expect("clear outbox");

        notes::delete(conn, "note-1", LOCAL_DEVICE, NOW + 1)?.acknowledge();

        assert_eq!(list_owned_by(conn, "note-1")?, []);
        for id in &owned {
            assert_eq!(deleted_at(conn, id), Some(NOW + 1), "{id}");
        }
        let mut queued = outbox(conn);
        queued.sort();
        let mut expected: Vec<(String, String, String)> = owned
            .iter()
            .map(|id| (ITEM_TYPE.to_owned(), id.clone(), "delete".to_owned()))
            .chain([("note".to_owned(), "note-1".to_owned(), "delete".to_owned())])
            .collect();
        expected.sort();
        assert_eq!(queued, expected);
        assert!(get(conn, "free")?.is_some());
        assert!(get(conn, "other")?.is_some());
        Ok(())
    })
    .expect("note delete");
}

#[cfg(feature = "markdown")]
#[test]
fn a_folder_delete_and_external_removal_tombstone_owned_canvases_and_keep_others() {
    use crate::domain::note_files::{self, NoteFileStat, StampMark};
    use crate::domain::notes::{folder_delete, removal};

    let (db, _dir) = open("canvas-delete-folder-and-removal");
    db.call_blocking(|conn| {
        for (id, folder, title) in [
            ("n-folder", Some("Work"), "Spec"),
            ("n-ext", None, "Scratch"),
        ] {
            let note = NewNote {
                id,
                title,
                folder_path: folder,
                content: "",
                tags: &[],
                properties: None,
                emoji: None,
            };
            notes::create(conn, &note, LOCAL_DEVICE, NOW)?.acknowledge();
        }
        note_files::upsert_stats_as(
            conn,
            &[NoteFileStat {
                note_id: "n-ext".to_owned(),
                path: "Scratch.md".to_owned(),
                file_type: "markdown".to_owned(),
                mime_type: Some("text/markdown".to_owned()),
                file_size: Some(0),
                content_hash: Some("h1".to_owned()),
                file_hash: Some("h1".to_owned()),
                indexed_at: NOW,
            }],
            StampMark::Now,
        )?;
        seed(
            conn,
            "cv-folder",
            &scene_with("a"),
            json!({ "A": 1 }),
            json!({ "ownerNoteId": "n-folder" }),
        );
        seed(
            conn,
            "cv-ext",
            &scene_with("b"),
            json!({ "A": 1 }),
            json!({ "ownerNoteId": "n-ext" }),
        );
        seed(
            conn,
            "cv-free",
            &scene_with("c"),
            json!({ "A": 1 }),
            json!({}),
        );
        seed(
            conn,
            "cv-other",
            &scene_with("d"),
            json!({ "A": 1 }),
            json!({ "ownerNoteId": "n-other" }),
        );
        conn.execute("DELETE FROM outbox", [])
            .expect("clear outbox");

        folder_delete::begin(conn, "Work", &["n-folder"]).expect("begin");
        folder_delete::deleted_by_app(conn, "Work", &["n-folder"], LOCAL_DEVICE, NOW + 1)?;
        assert_eq!(get(conn, "cv-folder")?, None);
        assert_eq!(deleted_at(conn, "cv-folder"), Some(NOW + 1));
        assert!(get(conn, "cv-ext")?.is_some());
        assert!(get(conn, "cv-free")?.is_some());
        assert!(get(conn, "cv-other")?.is_some());

        let outcome = removal::removed(conn, "n-ext", "Scratch.md", LOCAL_DEVICE, NOW + 2)?;
        assert_eq!(outcome, crate::domain::notes::identity::Removed::Deleted);
        assert_eq!(get(conn, "cv-ext")?, None);
        assert_eq!(deleted_at(conn, "cv-ext"), Some(NOW + 2));
        assert!(get(conn, "cv-free")?.is_some());
        assert!(get(conn, "cv-other")?.is_some());
        Ok(())
    })
    .expect("folder and external removal");
}
