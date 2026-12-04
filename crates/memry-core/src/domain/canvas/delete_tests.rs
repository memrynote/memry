//! A canvas delete, and a note delete taking its canvases with it (#6668).

use serde_json::json;

use super::tests::{LOCAL_DEVICE, NOW, VAULT_ID, inbound, open, outbox, scene_with, seed};
use super::{ITEM_TYPE, delete, get, list_owned_by};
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
        delete(conn, "c1", LOCAL_DEVICE, NOW)?.acknowledge();
        assert_eq!(get(conn, "c1")?, None);
        assert_eq!(deleted_at(conn, "c1"), Some(NOW));
        assert_eq!(
            outbox(conn),
            [(ITEM_TYPE.to_owned(), "c1".to_owned(), "delete".to_owned())]
        );
        assert!(matches!(
            delete(conn, "c1", LOCAL_DEVICE, NOW),
            Err(StorageError::NotFound { .. })
        ));
        Ok(())
    })
    .expect("delete");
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
