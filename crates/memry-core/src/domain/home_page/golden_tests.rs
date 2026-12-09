//! Golden: the `home_page` push payload Electron writes
//! (`home-page-handler.ts` `buildPushPayload`, dumped to `electron_home_page.json` by
//! `scripts/dump-home-page-fixture.ts`), with a widget type and widget keys no build knows, a
//! legacy `{size}` widget and cover keys a newer build added, goes through the real pull apply
//! step and comes back out of the push unchanged (Step 30, #3547).

use serde_json::{Value, json};

use super::widgets::display;
use super::{HomePagePatch, ITEM_TYPE, get, update};
use crate::domain::desktop_records::testing::{DEVICE, NOW, iso, open, payload, pull, queued};
use crate::storage::repositories::sync_items::{self, InboundRecord};
use crate::sync::apply::Pending;

/// The board's id and the payload text exactly as Electron pushed it.
fn electron() -> (String, String) {
    let fixture: Value =
        serde_json::from_str(include_str!("electron_home_page.json")).expect("fixture json");
    let text = |key: &str| fixture[key].as_str().expect(key).to_owned();
    (text("itemId"), text("payload"))
}

fn from_electron(id: &str, payload_json: &str) -> Pending {
    Pending::Record(InboundRecord {
        item_type: ITEM_TYPE.to_owned(),
        item_id: id.to_owned(),
        payload_json: payload_json.to_owned(),
        server_cursor: Some(1),
        signer_device_id: Some("electron-device".to_owned()),
        updated_at: NOW + 5,
        deleted_at: None,
    })
}

#[test]
fn an_electron_board_with_unknown_widgets_and_cover_keys_is_pushed_back_byte_for_byte() {
    let (id, electron_payload) = electron();
    let (db, _dir) = open("home-page-electron-golden");
    db.call_blocking(|conn| {
        assert_eq!(
            pull(conn, vec![from_electron(&id, &electron_payload)])?.applied,
            1
        );
        assert_eq!(
            sync_items::push_payload(conn, ITEM_TYPE, &id)?,
            Some(electron_payload.clone())
        );
        assert_eq!(
            queued(conn, ITEM_TYPE, &id),
            0,
            "an applied board is not re-pushed"
        );

        let sent: Value = serde_json::from_str(&electron_payload).expect("payload json");
        let board = get(conn, &id)?.expect("a live board");
        assert_eq!(
            board.widgets,
            sent["widgets"].as_str().expect("widgets text")
        );
        let cover: Value =
            serde_json::from_str(board.cover.as_deref().expect("a cover")).expect("cover json");
        assert_eq!(
            cover, sent["cover"],
            "the cover column keeps the unknown keys"
        );
        let kinds: Vec<String> = display(&board.widgets)
            .expect("array text")
            .into_iter()
            .map(|widget| widget.kind)
            .collect();
        assert_eq!(kinds, ["inbox", "kanban-lane", "calendar"]);
        Ok(())
    })
    .expect("electron golden");
}

#[test]
fn a_local_rename_of_an_electron_board_keeps_every_key_it_did_not_touch() {
    let (id, electron_payload) = electron();
    let (db, _dir) = open("home-page-electron-golden-edit");
    db.call_blocking(|conn| {
        assert_eq!(
            pull(conn, vec![from_electron(&id, &electron_payload)])?.applied,
            1
        );
        let rename = HomePagePatch {
            name: Some("Renamed"),
            ..HomePagePatch::default()
        };
        update(conn, &id, &rename, DEVICE, NOW)?;

        let mut expected: Value = serde_json::from_str(&electron_payload).expect("payload json");
        expected["name"] = json!("Renamed");
        expected["updatedAt"] = json!(iso(NOW));
        expected["clock"] = json!({"electron-device": 3, DEVICE: 1});
        assert_eq!(payload(conn, ITEM_TYPE, &id), expected);
        assert_eq!(queued(conn, ITEM_TYPE, &id), 1);
        Ok(())
    })
    .expect("electron golden edit");
}
