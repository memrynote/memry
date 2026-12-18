use memry_core::domain::canvas::{self, NewCanvas};
use memry_core::domain::{bookmarks, folders, note_meta, notes, reads, related_items};
use memry_core::storage::Db;
use memry_core::storage::migrations::{DATA_MIGRATIONS, run};
use memry_core::storage::repositories::sync_items::InboundRecord;
use memry_core::sync::apply::apply_inbound;

const DEVICE: &str = "dev-a";
const NOW: i64 = 1_760_000_000_000;

fn open_db() -> Db {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| run(conn, DATA_MIGRATIONS))
        .expect("migrate");
    db
}

fn inbound(item_type: &str, item_id: &str, payload: &str) -> InboundRecord {
    InboundRecord {
        item_type: item_type.to_owned(),
        item_id: item_id.to_owned(),
        payload_json: payload.to_owned(),
        deleted_at: None,
        server_cursor: None,
        signer_device_id: None,
        updated_at: NOW,
    }
}

#[test]
fn note_icon_and_color_round_trip_and_clear_semantics() {
    let db = open_db();
    db.call_blocking(|conn| {
        notes::create(
            conn,
            &notes::NewNote {
                id: "n1",
                title: "Launch plan",
                folder_path: None,
                content: "",
                tags: &[],
                properties: None,
                emoji: None,
            },
            DEVICE,
            NOW,
        )?;

        notes::set_icon_and_color(
            conn,
            "n1",
            Some("icon:Book01Icon"),
            Some("coral"),
            DEVICE,
            NOW + 1,
        )?;
        let list = reads::notes(conn)?;
        assert_eq!(list[0].emoji.as_deref(), Some("icon:Book01Icon"));
        assert_eq!(list[0].icon_color.as_deref(), Some("coral"));
        let meta = note_meta::metadata(conn, "n1")?.expect("meta");
        assert_eq!(meta.icon.as_deref(), Some("icon:Book01Icon"));
        assert_eq!(meta.icon_color.as_deref(), Some("coral"));

        // Related items and bookmarks carry icon_color.
        let related = related_items::search(conn, "", 10)?;
        assert_eq!(related[0].icon_color.as_deref(), Some("coral"));
        bookmarks::toggle(conn, "note", "n1", DEVICE, NOW + 2)?;
        let bms = bookmarks::list(conn)?;
        assert_eq!(bms[0].icon_color.as_deref(), Some("coral"));

        // Setting color to "default" clears to explicit null.
        notes::set_icon_color(conn, "n1", Some("default"), DEVICE, NOW + 3)?;
        assert_eq!(reads::notes(conn)?[0].icon_color, None);

        // Clearing icon clears icon_color too.
        notes::set_icon_color(conn, "n1", Some("teal"), DEVICE, NOW + 4)?;
        assert_eq!(reads::notes(conn)?[0].icon_color.as_deref(), Some("teal"));
        notes::set_icon(conn, "n1", None, DEVICE, NOW + 5)?;
        let after_clear = &reads::notes(conn)?[0];
        assert_eq!(after_clear.emoji, None);
        assert_eq!(after_clear.icon_color, None);
        Ok(())
    })
    .expect("note round trip");
}

#[test]
fn inbound_sync_honors_protocol_13_4_for_notes_and_folders() {
    let db = open_db();
    db.call_blocking(|conn| {
        // Initial note with iconColor = "orchid".
        apply_inbound(
            conn,
            &inbound(
                "note",
                "n1",
                r#"{"title":"A","emoji":"🚀","iconColor":"orchid","clock":{"d1":1}}"#,
            ),
            NOW,
        )?;
        assert_eq!(reads::notes(conn)?[0].icon_color.as_deref(), Some("orchid"));

        // Absent iconColor from older sender preserves local "orchid".
        apply_inbound(
            conn,
            &inbound(
                "note",
                "n1",
                r#"{"title":"A2","emoji":"🚀","clock":{"d1":2}}"#,
            ),
            NOW + 1,
        )?;
        assert_eq!(reads::notes(conn)?[0].icon_color.as_deref(), Some("orchid"));
        assert_eq!(
            note_meta::metadata(conn, "n1")?
                .expect("meta")
                .icon_color
                .as_deref(),
            Some("orchid")
        );

        // Explicit null clears to default gray (None).
        apply_inbound(
            conn,
            &inbound(
                "note",
                "n1",
                r#"{"title":"A3","emoji":"🚀","iconColor":null,"clock":{"d1":3}}"#,
            ),
            NOW + 2,
        )?;
        assert_eq!(reads::notes(conn)?[0].icon_color, None);

        // Unknown future color string is preserved verbatim.
        apply_inbound(
            conn,
            &inbound(
                "note",
                "n1",
                r#"{"title":"A4","emoji":"🚀","iconColor":"future-mint","clock":{"d1":4}}"#,
            ),
            NOW + 3,
        )?;
        assert_eq!(
            reads::notes(conn)?[0].icon_color.as_deref(),
            Some("future-mint")
        );

        // Clearing emoji without explicit iconColor clears iconColor too.
        apply_inbound(
            conn,
            &inbound(
                "note",
                "n1",
                r#"{"title":"A5","emoji":null,"clock":{"d1":5}}"#,
            ),
            NOW + 4,
        )?;
        assert_eq!(reads::notes(conn)?[0].icon_color, None);

        // Folder config: absent preserves, null clears.
        folders::set_icon_and_color(
            conn,
            "Work",
            Some("icon:Folder01Icon"),
            Some("emerald"),
            DEVICE,
            NOW + 5,
        )?;
        assert_eq!(
            reads::folders(conn)?[0].icon_color.as_deref(),
            Some("emerald")
        );

        apply_inbound(
            conn,
            &inbound(
                "folder_config",
                "Work",
                r#"{"icon":"icon:Folder01Icon","clock":{"dev-a":1,"d2":1}}"#,
            ),
            NOW + 6,
        )?;
        assert_eq!(
            reads::folders(conn)?[0].icon_color.as_deref(),
            Some("emerald")
        );

        apply_inbound(
            conn,
            &inbound(
                "folder_config",
                "Work",
                r#"{"icon":null,"clock":{"dev-a":1,"d2":2}}"#,
            ),
            NOW + 7,
        )?;
        assert_eq!(reads::folders(conn)?[0].icon_color, None);
        Ok(())
    })
    .expect("protocol 13.4");
}

#[test]
fn canvas_icon_and_color_write_and_inbound_merge() {
    let db = open_db();
    db.call_blocking(|conn| {
        let created = canvas::create(
            conn,
            &NewCanvas {
                title: Some("Architecture"),
                owner_note_id: None,
                scene: None,
            },
            "vault-1",
            DEVICE,
            NOW,
        )?
        .acknowledge();
        assert_eq!(created.icon, None);
        assert_eq!(created.icon_color, None);

        let updated = canvas::set_icon_and_color(
            conn,
            &created.id,
            Some("icon:BrushIcon"),
            Some("sky"),
            DEVICE,
            NOW + 1,
        )?
        .acknowledge();
        assert_eq!(updated.icon.as_deref(), Some("icon:BrushIcon"));
        assert_eq!(updated.icon_color.as_deref(), Some("sky"));

        // Inbound update omitting iconColor preserves "sky".
        apply_inbound(
            conn,
            &inbound(
                "canvas",
                &created.id,
                &format!(
                    r#"{{"id":"{}","vaultId":"vault-1","title":"Arch v2","scene":{},"clock":{{"dev-a":2,"d2":1}}}}"#,
                    created.id,
                    serde_json::to_string(canvas::EMPTY_SCENE).unwrap()
                ),
            ),
            NOW + 2,
        )?;
        let fetched = canvas::get(conn, &created.id)?.expect("canvas");
        assert_eq!(fetched.icon.as_deref(), Some("icon:BrushIcon"));
        assert_eq!(fetched.icon_color.as_deref(), Some("sky"));
        Ok(())
    })
    .expect("canvas icon colors");
}
