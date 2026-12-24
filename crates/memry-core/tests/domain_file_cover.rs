//! The cover an in-app edit wrote into a note's file, taken by its record's `cover` field
//! (`notes:update` with `frontmatter`, #3530 13q-2), against real SQLite.
//!
//! | Test                                                        | Rule                               |
//! | ----------------------------------------------------------- | ---------------------------------- |
//! | a cover reaches the record once                             | the record carries the file's cover |
//! | a removed cover is null, with the legacy key, only if held  | no erasing a cover never held       |
//! | a deleted note takes nothing                                | a delete stays a delete             |

#![cfg(feature = "markdown")]

use crate::note_identity_support;

use memry_core::domain::journal;
use memry_core::domain::notes::{self, NewNote, file_cover};
use memry_core::domain::properties;
use memry_core::storage::Db;
use memry_core::storage::repositories::sync_items;
use note_identity_support::{DEVICE, NOW, clear_outbox, open, outbox, payload, run};
use serde_json::{Map, Value, json};

const NOTE: &str = "n-plan";

fn note(db: &Db) {
    let note = NewNote {
        id: NOTE,
        title: "Plan",
        folder_path: None,
        content: "",
        tags: &[],
        properties: None,
        emoji: None,
    };
    run(db, |conn| notes::create(conn, &note, DEVICE, NOW).map(drop));
}

fn take(db: &Db, cover: Value) -> bool {
    let cover: Option<Map<String, Value>> = cover.as_object().cloned();
    run(db, |conn| {
        notes::take_file_cover(conn, NOTE, cover.clone(), DEVICE, NOW + 5)
    })
}

#[test]
fn a_cover_reaches_the_record_once() {
    let db = open("file-cover-set");
    note(&db);
    clear_outbox(&db);
    let cover = json!({ "ref": "a.png", "focus": 30, "focusX": 50, "zoom": 1, "height": 200 });
    assert!(take(&db, cover.clone()));
    assert_eq!(payload(&db, NOTE)["cover"], cover);
    assert_eq!(outbox(&db).len(), 1);

    clear_outbox(&db);
    assert!(take(&db, cover));
    assert!(
        outbox(&db).is_empty(),
        "a cover the record holds writes nothing"
    );
}

#[test]
fn a_removed_cover_is_null_with_the_legacy_key_only_while_one_is_held() {
    let db = open("file-cover-remove");
    note(&db);
    clear_outbox(&db);
    assert!(take(&db, Value::Null));
    assert!(
        outbox(&db).is_empty(),
        "a record with no cover writes no null over a peer's"
    );
    assert_eq!(payload(&db, NOTE).get("cover"), None);

    assert!(take(&db, json!({ "ref": "wash:sage" })));
    clear_outbox(&db);
    assert!(take(&db, Value::Null));
    let stored = payload(&db, NOTE);
    assert_eq!(
        (&stored["cover"], &stored["coverImage"]),
        (&Value::Null, &Value::Null)
    );
    assert_eq!(outbox(&db).len(), 1);
}

#[test]
fn a_deleted_note_takes_nothing() {
    let db = open("file-cover-deleted");
    note(&db);
    run(&db, |conn| {
        notes::delete(conn, NOTE, DEVICE, NOW + 1).map(drop)
    });
    clear_outbox(&db);
    assert!(!take(&db, json!({ "ref": "wash:sage" })));
    assert!(outbox(&db).is_empty());
}

fn take_outside(db: &Db, id: &str, indexed_had_cover: Option<bool>, cover: Value) -> bool {
    let cover: Option<Map<String, Value>> = cover.as_object().cloned();
    run(db, |conn| {
        file_cover::taken(conn, id, indexed_had_cover, cover.clone(), DEVICE, NOW + 10)
    })
}

fn outbox_items(db: &Db) -> Vec<(String, String, String)> {
    run(db, |conn| {
        let mut stmt = conn
            .prepare("SELECT item_type, item_id, op FROM outbox ORDER BY id")
            .unwrap();
        let rows = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        Ok(rows)
    })
}

#[test]
fn outside_cover_edits_and_reverts_update_the_record_without_wiping_pulled_covers() {
    let db = open("file-cover-outside");
    note(&db);
    // Simulate a pulled cover on the record while the file on disk has no cover yet.
    run(&db, |conn| {
        notes::set_cover(conn, NOTE, Some("wash:sage"), 0.5, DEVICE, NOW + 1).map(drop)
    });
    run(&db, |conn| file_cover::written(conn, NOTE, None));
    clear_outbox(&db);

    // Body-only or tag-only edit on disk: file still has no cover -> pulled cover stays.
    assert!(take_outside(&db, NOTE, Some(false), Value::Null));
    assert_eq!(payload(&db, NOTE)["cover"], json!({ "ref": "wash:sage" }));
    assert!(outbox(&db).is_empty());

    // Outside edit sets a cover -> record takes it and queues 1 upsert.
    let a = json!({ "ref": "https://example.com/a.jpg", "focus": 30, "focusX": 50, "zoom": 1, "height": 200 });
    assert!(take_outside(&db, NOTE, Some(false), a.clone()));
    assert_eq!(payload(&db, NOTE)["cover"], a);
    assert_eq!(
        outbox_items(&db),
        vec![("note".into(), NOTE.into(), "upsert".into())]
    );

    // Outside edit changes coverFocus -> record takes it and queues 1 upsert.
    clear_outbox(&db);
    let b = json!({ "ref": "https://example.com/a.jpg", "focus": 70, "focusX": 50, "zoom": 1, "height": 200 });
    assert!(take_outside(&db, NOTE, Some(true), b.clone()));
    assert_eq!(payload(&db, NOTE)["cover"], b);
    assert_eq!(
        outbox_items(&db),
        vec![("note".into(), NOTE.into(), "upsert".into())]
    );

    // Fast revert removes cover (even if index still reported false) -> clears cover & pushes.
    clear_outbox(&db);
    assert!(take_outside(&db, NOTE, Some(false), Value::Null));
    assert_eq!(payload(&db, NOTE)["cover"], Value::Null);
    assert_eq!(payload(&db, NOTE)["coverImage"], Value::Null);
    assert_eq!(
        outbox_items(&db),
        vec![("note".into(), NOTE.into(), "upsert".into())]
    );
}

#[test]
fn journal_day_never_pushes_a_note_record_even_with_a_same_id_attachment_note() {
    let db = open("file-cover-journal-guard");
    let date = "2026-05-11";
    let day_id = format!("j{date}");
    run(&db, |conn| {
        journal::open_day(conn, date, DEVICE, NOW).map(drop)
    });
    // Peer attachment-ref `note` row sharing the journal day's id (#5731).
    let shadow_note = NewNote {
        id: &day_id,
        title: date,
        folder_path: None,
        content: "",
        tags: &[],
        properties: None,
        emoji: None,
    };
    run(&db, |conn| {
        notes::create(conn, &shadow_note, DEVICE, NOW + 1).map(drop)
    });
    clear_outbox(&db);

    // Cover edit on the day file must never write or push a `note` record.
    assert!(!take_outside(
        &db,
        &day_id,
        None,
        json!({ "ref": "wash:sage" })
    ));
    assert!(outbox_items(&db).is_empty());

    // Property edit on the day file must update `journal`, never `note`.
    let mut after = Map::new();
    after.insert("mood".into(), json!(4));
    run(&db, |conn| {
        properties::taken(conn, &day_id, Some(Map::new()), after, DEVICE, NOW + 2)
    });
    assert_eq!(
        outbox_items(&db),
        vec![("journal".into(), day_id.clone(), "upsert".into())]
    );
    let journal_payload: Value = run(&db, |conn| {
        let raw = sync_items::push_payload(conn, "journal", &day_id)?.expect("journal payload");
        Ok(serde_json::from_str(&raw).unwrap())
    });
    assert_eq!(journal_payload["properties"]["mood"], json!(4));
}
