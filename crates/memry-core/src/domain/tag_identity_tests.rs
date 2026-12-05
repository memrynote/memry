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

/// §13.7.7.1: a schema whose `t` is missing reads as version 0, which beats no schema (-1).
/// Picking the older definition without a schema would delete the tag's fields and template.
#[test]
fn a_schema_without_t_survives_an_older_definition_without_one() {
    let dir = temp_dir("tag-identity-schema-no-t");
    let db = open_data(&dir.path().join("data.db")).expect("open");
    seed(
        &db,
        "Ünal",
        json!({"name": "Ünal", "color": "plum",
               "createdAt": "2026-01-01T00:00:00.000Z", "clock": {"desk": 1}}),
    );
    let schema = json!({"fields": [{"name": "Role"}], "template": {"id": "tpl", "autofill": true}});
    seed(
        &db,
        "ünal",
        json!({"name": "ünal", "color": "sage", "schema": schema,
               "createdAt": "2026-01-02T00:00:00.000Z", "clock": {"desk": 1}}),
    );
    db.call_blocking(|c| {
        assert_eq!(merge_duplicate_definitions(c, "phone", NOW + 1)?.deleted, 1);
        let survivor = tag_admin::live_definition(c, "ünal")?.expect("the schema survives");
        assert_eq!(survivor["schema"], schema);
        assert!(tag_admin::live_definition(c, "Ünal")?.is_none());
        Ok(())
    })
    .expect("merge");
}

/// Electron's `pickSurvivor` (`apps/desktop/src/main/tags/merge-definitions.ts:16-38`), the
/// oracle: a null schema is -1, a `t` that is not an integer `>= 0` is 0, then the older
/// `createdAt`, then the smaller name by UTF-16 code unit.
fn electron_survivor(rows: &[(String, serde_json::Value)]) -> String {
    let version = |payload: &serde_json::Value| match payload.get("schema") {
        None | Some(serde_json::Value::Null) => -1.0,
        Some(schema) => match schema.get("t").and_then(serde_json::Value::as_f64) {
            Some(t) if t.fract() == 0.0 && t >= 0.0 => t,
            _ => 0.0,
        },
    };
    let created = |payload: &serde_json::Value| payload["createdAt"].as_str().unwrap().to_owned();
    rows.iter()
        .min_by(|(a_id, a), (b_id, b)| {
            version(b)
                .total_cmp(&version(a))
                .then_with(|| created(a).cmp(&created(b)))
                .then_with(|| a_id.encode_utf16().cmp(b_id.encode_utf16()))
        })
        .expect("a group")
        .0
        .clone()
}

/// Every device deletes all but one definition of a tag, so Rust and Electron must keep the
/// same one, or a mixed vault tombstones both. Each pair is (older, newer) under one tag.
#[test]
fn rust_and_electron_keep_the_same_survivor() {
    let cases: &[(Option<serde_json::Value>, Option<serde_json::Value>)] = &[
        (None, Some(json!({"fields": []}))),
        (Some(json!({"t": 2.5})), Some(json!({"t": 1}))),
        (Some(json!({"t": 1})), Some(json!({"t": -1}))),
        (None, Some(json!({"t": -1}))),
        (Some(json!({"t": "7"})), Some(json!({"t": 0}))),
        (Some(json!({"t": 0})), Some(json!({"t": "7"}))),
        (Some(serde_json::Value::Null), Some(json!({"t": 0}))),
        (Some(json!({"t": 2})), Some(json!({"t": 3.0}))),
        (Some(json!({"t": 5})), Some(json!({"t": 2}))),
        (None, None),
    ];
    let dir = temp_dir("tag-identity-oracle");
    let db = open_data(&dir.path().join("data.db")).expect("open");
    let mut groups = Vec::new();
    for (index, (older, newer)) in cases.iter().enumerate() {
        let mut rows = Vec::new();
        for (id, schema, day) in [
            (format!("ü{index}"), older, "01"),
            (format!("Ü{index}"), newer, "02"),
        ] {
            let mut payload = json!({"name": id, "color": "teal", "clock": {"desk": 1},
                                     "createdAt": format!("2026-01-{day}T00:00:00.000Z")});
            if let Some(schema) = schema {
                payload["schema"] = schema.clone();
            }
            seed(&db, &id, payload.clone());
            rows.push((id, payload));
        }
        groups.push(rows);
    }
    db.call_blocking(|c| {
        assert_eq!(
            merge_duplicate_definitions(c, "phone", NOW + 1)?.deleted,
            cases.len()
        );
        for (rows, case) in groups.iter().zip(cases) {
            let live: Vec<&String> = rows
                .iter()
                .map(|(id, _)| id)
                .filter(|id| tag_admin::live_definition(c, id).unwrap().is_some())
                .collect();
            assert_eq!(live, [&electron_survivor(rows)], "{case:?}");
        }
        Ok(())
    })
    .expect("merge");
}

/// A missing `colorAuthored` is not authored, as Electron's column stores it: a survivor without
/// the flag takes a loser's picked colour, and a loser without it gives none.
#[test]
fn a_missing_color_authored_is_not_authored() {
    let dir = temp_dir("tag-identity-authored");
    let db = open_data(&dir.path().join("data.db")).expect("open");
    for (id, payload) in [
        (
            "ä",
            json!({"name": "ä", "color": "plum", "schema": {"t": 1}}),
        ),
        (
            "Ä",
            json!({"name": "Ä", "color": "sage", "colorAuthored": true}),
        ),
        (
            "ö",
            json!({"name": "ö", "color": "plum", "colorAuthored": false, "schema": {"t": 1}}),
        ),
        ("Ö", json!({"name": "Ö", "color": "rose"})),
    ] {
        let mut payload = payload;
        payload["clock"] = json!({"desk": 1});
        payload["createdAt"] = json!("2026-01-01T00:00:00.000Z");
        seed(&db, id, payload);
    }
    db.call_blocking(|c| {
        assert_eq!(merge_duplicate_definitions(c, "phone", NOW + 1)?.deleted, 2);
        let a = tag_admin::live_definition(c, "ä")?.expect("ä survives");
        assert_eq!(
            (a["color"].clone(), a["colorAuthored"].clone()),
            (json!("sage"), json!(true))
        );
        let b = tag_admin::live_definition(c, "ö")?.expect("ö survives");
        assert_eq!(b["color"], json!("plum"));
        Ok(())
    })
    .expect("merge");
}
