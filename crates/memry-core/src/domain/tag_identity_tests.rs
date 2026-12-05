use serde_json::json;

use super::*;
use crate::storage::repositories::{InboundRecord, sync_items};
use crate::storage::{Db, open_data, test_support::temp_dir};

const NOW: i64 = 1_760_000_000_000;

fn seed(db: &Db, id: &str, payload: serde_json::Value) {
    db.call_blocking(|conn| {
        sync_items::apply_remote(
            conn,
            &InboundRecord {
                item_type: DEFINITION_TYPE.into(),
                item_id: id.into(),
                payload_json: payload.to_string(),
                server_cursor: Some(1),
                signer_device_id: Some("desk".into()),
                updated_at: NOW,
                deleted_at: None,
            },
            NOW,
        )?;
        Ok(())
    })
    .expect("seed");
}

/// Chapter 13 §13.7.7: the open keeps the survivor, fills it from the others and deletes them,
/// and a second open has nothing left to merge.
#[test]
fn definitions_that_are_one_tag_merge_into_the_survivor_on_open() {
    let dir = temp_dir("tag-identity-merge");
    let db = open_data(&dir.path().join("data.db")).expect("open");
    seed(
        &db,
        "Ünal",
        json!({"name": "Ünal", "color": "plum", "colorAuthored": false,
               "createdAt": "2026-01-01T00:00:00.000Z", "clock": {"desk": 1}}),
    );
    seed(
        &db,
        "ünal",
        json!({"name": "ünal", "color": "sage", "colorAuthored": true, "icon": "star",
               "categoryId": "c1", "views": [{"id": "v"}],
               "createdAt": "2026-01-02T00:00:00.000Z", "clock": {"desk": 1}}),
    );
    seed(
        &db,
        "work",
        json!({"name": "work", "color": "teal", "clock": {"desk": 1}}),
    );

    db.call_blocking(|c| {
        assert_eq!(merge_duplicate_definitions(c, "phone", NOW + 1)?.deleted, 1);
        let survivor = tag_admin::live_definition(c, "Ünal")?.expect("survivor");
        assert_eq!(survivor["icon"], json!("star"));
        assert_eq!(survivor["categoryId"], json!("c1"));
        assert_eq!(survivor["views"], json!([{"id": "v"}]));
        assert_eq!(survivor["color"], json!("sage"));
        assert_eq!(survivor["colorAuthored"], json!(true));
        assert!(tag_admin::live_definition(c, "ünal")?.is_none());
        assert!(tag_admin::live_definition(c, "work")?.is_some());
        let ids: Vec<String> = tag_admin::definitions(c)?
            .into_values()
            .map(|d| d.id)
            .collect();
        assert_eq!(ids, ["work", "Ünal"]);
        assert_eq!(outbox::pending(c, NOW + 1)?, 2, "the fill and the delete");

        assert_eq!(merge_duplicate_definitions(c, "phone", NOW + 2)?.deleted, 0);
        assert_eq!(outbox::pending(c, NOW + 2)?, 2);
        Ok(())
    })
    .expect("merge");
}

/// A survivor that holds every field takes nothing, and only the delete is queued.
#[test]
fn a_survivor_with_every_field_keeps_its_own() {
    let dir = temp_dir("tag-identity-keep");
    let db = open_data(&dir.path().join("data.db")).expect("open");
    seed(
        &db,
        "iş",
        json!({"name": "iş", "color": "teal", "icon": "box", "schema": {"t": 1},
               "createdAt": "2026-01-02T00:00:00.000Z", "clock": {"desk": 1}}),
    );
    seed(
        &db,
        "i\u{0307}ş",
        json!({"name": "i\u{0307}ş", "color": "rose", "icon": "star",
               "createdAt": "2026-01-01T00:00:00.000Z", "clock": {"desk": 1}}),
    );
    db.call_blocking(|c| {
        assert_eq!(merge_duplicate_definitions(c, "phone", NOW + 1)?.deleted, 1);
        let survivor = tag_admin::live_definition(c, "iş")?.expect("the higher schema survives");
        assert_eq!(
            (survivor["icon"].clone(), survivor["color"].clone()),
            (json!("box"), json!("teal"))
        );
        assert!(tag_admin::live_definition(c, "i\u{0307}ş")?.is_none());
        assert_eq!(outbox::pending(c, NOW + 1)?, 1);
        Ok(())
    })
    .expect("keep");
}
