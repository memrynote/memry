//! Incoming tag definitions (#4442, #3530): the next push and the tag list must agree.

use memry_core::domain::tag_admin::{self, DEFINITION_TYPE};
use memry_core::storage::repositories::sync_items::{self, ApplyOutcome, InboundRecord};
use memry_core::sync::apply::apply_inbound;
use serde_json::{Value, json};

use crate::support::scratch_data_db;

#[test]
fn concurrent_tag_edits_distinguish_palette_from_picked_and_missing_from_cleared() {
    let picked = json!({
        "name": "Trip", "color": "green", "colorAuthored": true, "icon": "icon:Star",
        "categoryId": "travel", "sortOrder": 7, "views": [{"name": "Places", "type": "list"}],
        "clock": {"desk": 3}
    });
    let minted = json!({
        "name": "Trip", "color": "red", "colorAuthored": false, "clock": {"phone": 1}
    });
    let moved = json!({
        "name": "Trip", "color": "red", "colorAuthored": false,
        "categoryId": "archive", "clock": {"phone": 1}
    });
    let mut archived = picked.clone();
    archived["categoryId"] = json!("archive");
    let cleared = json!({
        "name": "Trip", "color": "blue", "colorAuthored": true, "icon": null,
        "categoryId": null, "sortOrder": 0, "views": null, "clock": {"phone": 1}
    });
    let mut emptied = cleared.clone();
    emptied["views"] = json!([]);

    for (first, second, expected) in [
        (&minted, &picked, &picked),
        (&picked, &cleared, &cleared),
        (&picked, &emptied, &emptied),
        (&picked, &minted, &picked),
        (&picked, &moved, &archived),
    ] {
        let db = scratch_data_db("tag-concurrent");
        db.call_blocking(|conn| {
            for payload in [first, second] {
                let record = InboundRecord {
                    item_type: DEFINITION_TYPE.into(),
                    item_id: "Trip".into(),
                    payload_json: payload.to_string(),
                    server_cursor: None,
                    signer_device_id: None,
                    updated_at: 1,
                    deleted_at: None,
                };
                assert_eq!(apply_inbound(conn, &record, 1)?, ApplyOutcome::Applied);
            }

            let raw = sync_items::push_payload(conn, DEFINITION_TYPE, "Trip")?.unwrap();
            let stored: Value = serde_json::from_str(&raw).unwrap();
            let mut expected = (*expected).clone();
            expected["clock"] = json!({"desk": 3, "phone": 1});
            let (row, authored, views): (String, bool, Option<String>) = conn
                .query_row(
                    "SELECT json_object('name', name, 'color', color, 'icon', icon,
                            'categoryId', category_id, 'sortOrder', sort_order,
                            'clock', json(clock)), color_authored, views
                     FROM tag_definitions WHERE name = 'Trip' AND deleted_at IS NULL",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .unwrap();
            let mut projected: Value = serde_json::from_str(&row).unwrap();
            projected["colorAuthored"] = json!(authored);
            projected["views"] = match views {
                Some(raw) => Value::Array(serde_json::from_str(&raw).unwrap()),
                None => Value::Null,
            };
            for (key, value) in expected.as_object().unwrap() {
                assert_eq!(stored.get(key), Some(value), "payload {key} after {second}");
                assert_eq!(
                    projected.get(key),
                    Some(value),
                    "projection {key} after {second}"
                );
            }
            Ok(())
        })
        .unwrap();
    }
}

#[test]
fn a_newer_palette_update_moves_the_tag_but_a_stale_pick_cannot_repaint_it() {
    let db = scratch_data_db("tag-causal");
    db.call_blocking(|conn| {
        tag_admin::set_color(conn, "Trip", "green", "desk", 1)?;
        tag_admin::set_icon(conn, "Trip", Some("icon:Star"), "desk", 2)?;
        let update = InboundRecord {
            item_type: DEFINITION_TYPE.into(),
            item_id: "Trip".into(),
            payload_json: json!({
                "name": "Trip", "color": "red", "colorAuthored": false,
                "categoryId": "travel", "clock": {"desk": 2, "phone": 2}
            })
            .to_string(),
            server_cursor: Some(1),
            signer_device_id: Some("phone".into()),
            updated_at: 3,
            deleted_at: None,
        };
        assert_eq!(apply_inbound(conn, &update, 3)?, ApplyOutcome::Applied);
        let stale = InboundRecord {
            payload_json: json!({
                "name": "Trip", "color": "blue", "colorAuthored": true,
                "icon": null, "categoryId": null, "clock": {"phone": 1}
            })
            .to_string(),
            server_cursor: Some(2),
            updated_at: 4,
            ..update
        };
        assert_eq!(apply_inbound(conn, &stale, 4)?, ApplyOutcome::Skipped);
        let raw = sync_items::push_payload(conn, DEFINITION_TYPE, "Trip")?.unwrap();
        let stored: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(stored["clock"], json!({"desk": 2, "phone": 2}));
        assert_eq!(stored["color"], "green");
        assert_eq!(stored["colorAuthored"], true);
        assert_eq!(stored["icon"], "icon:Star");
        assert_eq!(stored["categoryId"], "travel");
        let tags = tag_admin::definitions(conn)?;
        let trip = &tags["trip"];
        assert_eq!(trip.color, "green");
        assert_eq!(trip.icon.as_deref(), Some("icon:Star"));
        assert_eq!(trip.category_id.as_deref(), Some("travel"));
        Ok(())
    })
    .unwrap();
}

#[test]
fn a_legacy_colour_replaces_a_pick_without_claiming_authorship() {
    let db = scratch_data_db("tag-legacy");
    db.call_blocking(|conn| {
        tag_admin::set_color(conn, "Trip", "green", "desk", 1)?;
        let legacy = InboundRecord {
            item_type: DEFINITION_TYPE.into(),
            item_id: "Trip".into(),
            payload_json: json!({
                "name": "Trip", "color": "violet", "clock": {"desk": 1, "phone": 1}
            })
            .to_string(),
            server_cursor: Some(1),
            signer_device_id: Some("phone".into()),
            updated_at: 2,
            deleted_at: None,
        };
        assert_eq!(apply_inbound(conn, &legacy, 2)?, ApplyOutcome::Applied);
        let raw = sync_items::push_payload(conn, DEFINITION_TYPE, "Trip")?.unwrap();
        let stored: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(stored["color"], "violet");
        assert!(matches!(
            stored.get("colorAuthored"),
            None | Some(Value::Bool(false))
        ));
        let tags = tag_admin::definitions(conn)?;
        assert_eq!(tags["trip"].color, "violet");
        assert!(!tags["trip"].authored);
        Ok(())
    })
    .unwrap();
}

#[test]
fn a_live_peer_spelling_after_a_delete_routes_the_next_edit_to_the_live_id() {
    let db = scratch_data_db("tag-spelling");
    db.call_blocking(|conn| {
        tag_admin::set_color(conn, "Trip", "green", "desk", 1)?;
        tag_admin::delete(conn, "Trip", "desk", 2)?;
        let live = InboundRecord {
            item_type: DEFINITION_TYPE.into(),
            item_id: "TRIP".into(),
            payload_json: json!({
                "name": "TRIP", "color": "blue", "colorAuthored": true, "clock": {"phone": 1}
            })
            .to_string(),
            server_cursor: Some(1),
            signer_device_id: Some("phone".into()),
            updated_at: 3,
            deleted_at: None,
        };
        assert_eq!(apply_inbound(conn, &live, 3)?, ApplyOutcome::Applied);
        let tags = tag_admin::definitions(conn)?;
        assert_eq!(tags["trip"].id, "TRIP");
        tag_admin::set_color(conn, "trip", "teal", "desk", 4)?;
        let old = sync_items::load(conn, DEFINITION_TYPE, "Trip")?.unwrap();
        assert!(old.deleted_at.is_some());
        let raw = sync_items::push_payload(conn, DEFINITION_TYPE, "TRIP")?.unwrap();
        let stored: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(stored["color"], "teal");
        assert_eq!(tag_admin::definitions(conn)?["trip"].color, "teal");
        Ok(())
    })
    .unwrap();
}
