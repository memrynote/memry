//! A note body edit's `modifiedAt` (chapter 06 §6.4, #2616): the edit moves the record's time
//! with no clock tick and no outbox row, and a pulled record never moves a live note's time back.
//!
//! Real SQLite, payloads written through the domain and applied through the repository.

use memry_core::domain::notes::{self, NewNote};
use memry_core::storage::repositories::sync_items::{self, InboundRecord};
use memry_core::storage::{Db, open_data};
use rusqlite::{Connection, params};
use serde_json::{Value, json};

const CREATED: i64 = 1_760_000_000_000;
const EDITED: i64 = CREATED + 60_000;
const DEVICE: &str = "device-a";
const ID: &str = "stamped-note";

fn db() -> Db {
    let dir = tempfile::Builder::new()
        .prefix("memry-note-body-stamp-")
        .tempdir()
        .expect("the scratch directory")
        .keep();
    let db = open_data(&dir.join("data.db")).expect("open");
    db.call_blocking(|conn| {
        let note = NewNote {
            id: ID,
            title: "Stamped",
            folder_path: None,
            content: "",
            tags: &[],
            properties: None,
            emoji: None,
        };
        notes::create(conn, &note, DEVICE, CREATED)?.acknowledge();
        Ok(())
    })
    .expect("the note");
    db
}

fn payload(conn: &Connection) -> Value {
    let row = sync_items::load(conn, "note", ID)
        .unwrap()
        .expect("the row");
    serde_json::from_str(&row.payload.expect("a payload")).unwrap()
}

fn projected(conn: &Connection) -> (Option<i64>, Option<i64>) {
    conn.query_row(
        "SELECT created_at, modified_at FROM notes WHERE id = ?1",
        params![ID],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .unwrap()
}

fn outbox_rows(conn: &Connection) -> i64 {
    conn.query_row("SELECT COUNT(*) FROM outbox", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn a_body_edit_moves_modified_at_and_leaves_the_clock_and_the_outbox() {
    let db = db();
    db.call_blocking(|conn| {
        let before = payload(conn);
        let queued = outbox_rows(conn);

        assert!(notes::stamp_body_edit(conn, ID, EDITED)?);

        let after = payload(conn);
        assert_eq!(after["clock"], before["clock"]);
        assert_eq!(after["modifiedAt"], json!("2025-10-09T08:54:20.000Z"));
        assert_eq!(after["createdAt"], before["createdAt"]);
        assert_eq!(projected(conn), (Some(CREATED), Some(EDITED)));
        assert_eq!(outbox_rows(conn), queued);
        Ok(())
    })
    .unwrap();
}

#[test]
fn a_body_edit_never_moves_a_later_time_back() {
    let db = db();
    db.call_blocking(|conn| {
        assert!(notes::stamp_body_edit(conn, ID, EDITED)?);
        assert!(!notes::stamp_body_edit(conn, ID, EDITED - 1)?);
        assert_eq!(projected(conn).1, Some(EDITED));
        Ok(())
    })
    .unwrap();
}

#[test]
fn a_body_edit_of_a_missing_or_deleted_note_stamps_nothing() {
    let db = db();
    db.call_blocking(|conn| {
        assert!(!notes::stamp_body_edit(conn, "no-such-note", EDITED)?);
        notes::delete(conn, ID, DEVICE, CREATED + 1)?.acknowledge();
        assert!(!notes::stamp_body_edit(conn, ID, EDITED)?);
        Ok(())
    })
    .unwrap();
}

/// The record a peer pushed: this note's payload at a later clock, carrying `modified_at`.
fn pulled(conn: &Connection, modified_at: &str) -> InboundRecord {
    let mut payload = payload(conn);
    payload["clock"] = json!({ DEVICE: 1, "device-b": 1 });
    payload["title"] = json!("Retitled");
    payload["modifiedAt"] = json!(modified_at);
    InboundRecord {
        item_type: "note".into(),
        item_id: ID.into(),
        payload_json: payload.to_string(),
        server_cursor: Some(9),
        signer_device_id: Some("device-b".into()),
        updated_at: 1,
        deleted_at: None,
    }
}

#[test]
fn a_pulled_record_never_moves_a_live_note_s_time_back() {
    let db = db();
    db.call_blocking(|conn| {
        assert!(notes::stamp_body_edit(conn, ID, EDITED)?);
        // Older than the body edit: the title lands, the later time stays.
        let older = pulled(conn, "2025-10-09T08:53:30.000Z");
        sync_items::apply_remote(conn, &older, EDITED + 1)?;
        let title: String = conn
            .query_row(
                "SELECT title FROM notes WHERE id = ?1",
                params![ID],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(title, "Retitled");
        assert_eq!(projected(conn), (Some(CREATED), Some(EDITED)));
        // Later than it: the pulled time lands.
        let later = pulled(conn, "2025-10-09T09:00:00.000Z");
        sync_items::apply_remote(conn, &later, EDITED + 2)?;
        assert_eq!(projected(conn).1, Some(CREATED + 400_000));
        Ok(())
    })
    .unwrap();
}
