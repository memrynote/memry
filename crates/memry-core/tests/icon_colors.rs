//! Icon badge background color (`iconColor`) migration, domain reads/writes,
//! clear-on-icon-remove, and protocol §13.4 absent-vs-null remote sync merge
//! across notes, folders, canvases, and canvas folders.

use std::collections::HashMap;

use memry_core::api::errors::StorageError;
use memry_core::domain::canvas::{self, CanvasEdit, NewCanvas};
use memry_core::domain::{canvas_folder, folders, notes, projects};
use memry_core::storage::Db;
use memry_core::storage::migrations::{DATA_MIGRATIONS, run, user_version};
use memry_core::storage::repositories::sync_items::{self, ApplyOutcome, InboundRecord};
use memry_core::sync::apply::apply_inbound_on;
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value, json};

const NOW: i64 = 1_760_000_000_000;
const DEVICE_A: &str = "device-a";
const DEVICE_B: &str = "device-b";
const VAULT: &str = "vault-1";

fn open_db() -> Db {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| run(conn, DATA_MIGRATIONS))
        .expect("migrate");
    db
}

fn color_row(conn: &Connection, item_type: &str, item_id: &str) -> Option<String> {
    conn.query_row(
        "SELECT icon_color FROM item_icon_colors WHERE item_type = ?1 AND item_id = ?2",
        [item_type, item_id],
        |row| row.get(0),
    )
    .optional()
    .expect("query item_icon_colors")
}

fn payload_of(conn: &Connection, item_type: &str, item_id: &str) -> Value {
    let raw = sync_items::push_payload(conn, item_type, item_id)
        .expect("read payload")
        .expect("payload exists");
    serde_json::from_str(&raw).expect("valid JSON")
}

fn inbound(item_type: &str, item_id: &str, payload: Value, cursor: i64) -> InboundRecord {
    InboundRecord {
        item_type: item_type.to_owned(),
        item_id: item_id.to_owned(),
        payload_json: payload.to_string(),
        server_cursor: Some(cursor),
        signer_device_id: Some(DEVICE_B.to_owned()),
        updated_at: NOW + cursor * 1000,
        deleted_at: None,
    }
}

#[test]
fn migration_0056_backfills_icon_colors_from_sync_items_for_all_four_types() {
    let db = Db::open_in_memory().expect("open");
    let at_55 = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..55]))
        .expect("migrate to 55");
    assert_eq!(at_55, 55);

    db.call_blocking(|conn| {
        let failed = |err: rusqlite::Error| StorageError::Failed {
            what: err.to_string(),
        };
        let rows = [
            (
                "note",
                "n1",
                r#"{"title":"A","emoji":"🚀","iconColor":"orange"}"#,
                None,
            ),
            (
                "note",
                "n-no-emoji",
                r#"{"title":"NoEmoji","iconColor":"orange"}"#,
                None,
            ),
            (
                "note",
                "n-empty-emoji",
                r#"{"title":"EmptyEmoji","emoji":"","iconColor":"orange"}"#,
                None,
            ),
            ("note", "n-null", r#"{"title":"B","iconColor":null}"#, None),
            ("note", "n-empty", r#"{"title":"C","iconColor":""}"#, None),
            ("note", "n-num", r#"{"title":"D","iconColor":42}"#, None),
            (
                "note",
                "n-del",
                r#"{"title":"E","emoji":"🔥","iconColor":"red"}"#,
                Some(NOW),
            ),
            (
                "folder_config",
                "Work",
                r#"{"icon":"icon:FolderIcon","iconColor":"teal"}"#,
                None,
            ),
            (
                "folder_config",
                "PlainFolder",
                r#"{"icon":null,"iconColor":"teal"}"#,
                None,
            ),
            (
                "canvas",
                "c1",
                r#"{"id":"c1","icon":"🎨","iconColor":"purple"}"#,
                None,
            ),
            (
                "canvas",
                "c-no-icon",
                r#"{"id":"c-no-icon","icon":"","iconColor":"purple"}"#,
                None,
            ),
            (
                "canvas_folder",
                "cvf_work",
                r#"{"id":"cvf_work","path":"Work","icon":"icon:FolderIcon","iconColor":"blue"}"#,
                None,
            ),
            (
                "canvas_folder",
                "cvf_plain",
                r#"{"id":"cvf_plain","path":"Plain","iconColor":"blue"}"#,
                None,
            ),
            (
                "task",
                "t1",
                r#"{"title":"Ignore","iconColor":"red"}"#,
                None,
            ),
        ];
        for (kind, id, payload, deleted_at) in rows {
            conn.execute(
                "INSERT INTO sync_items
                   (item_type, item_id, payload, payload_state, updated_at, deleted_at)
                 VALUES (?1, ?2, ?3, 'full', ?4, ?5)",
                rusqlite::params![kind, id, payload, NOW, deleted_at],
            )
            .map_err(failed)?;
        }
        Ok(())
    })
    .expect("seed 0055");

    let at_56 = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..56]))
        .expect("step to 56");
    assert_eq!(at_56, 56);

    db.call_blocking(|conn| {
        assert_eq!(user_version(conn)?, 56);
        let mut stmt = conn
            .prepare("SELECT item_type, item_id, icon_color FROM item_icon_colors ORDER BY item_type, item_id")
            .unwrap();
        let found: Vec<(String, String, String)> = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(
            found,
            vec![
                ("canvas".into(), "c1".into(), "purple".into()),
                ("canvas_folder".into(), "cvf_work".into(), "blue".into()),
                ("folder_config".into(), "Work".into(), "teal".into()),
                ("note".into(), "n1".into(), "orange".into()),
            ]
        );
        Ok(())
    })
    .expect("verify backfill");
}

#[test]
fn note_icon_color_write_duplicate_clear_and_sync_merge() {
    let db = open_db();
    db.call_blocking(|conn| {
        let new = notes::NewNote {
            id: "n1",
            title: "Roadmap",
            folder_path: Some("Work"),
            content: "",
            tags: &[],
            properties: None,
            emoji: Some("🚀"),
        };
        notes::create_dated_with_icon_color(conn, &new, Some("orange"), DEVICE_A, NOW, (NOW, NOW))?;
        assert_eq!(color_row(conn, "note", "n1").as_deref(), Some("orange"));
        assert_eq!(payload_of(conn, "note", "n1")["iconColor"], json!("orange"));

        // Duplicate copies iconColor.
        notes::duplicate(conn, "n1", "n2", "Roadmap copy", DEVICE_A, NOW + 1).expect("duplicate");
        assert_eq!(color_row(conn, "note", "n2").as_deref(), Some("orange"));
        assert_eq!(payload_of(conn, "note", "n2")["iconColor"], json!("orange"));

        // §13.4: remote update WITHOUT iconColor preserves local iconColor.
        let remote_absent = inbound(
            "note",
            "n1",
            json!({
                "title": "Roadmap v2",
                "folderPath": "Work",
                "emoji": "🚀",
                "tags": [],
                "clock": { DEVICE_A: 1, DEVICE_B: 1 },
                "createdAt": "2025-10-10T00:00:00.000Z",
                "modifiedAt": "2025-10-10T00:01:00.000Z",
            }),
            1,
        );
        assert_eq!(
            apply_inbound_on(conn, &remote_absent, NOW + 2, Some(DEVICE_A))?,
            ApplyOutcome::Applied
        );
        assert_eq!(color_row(conn, "note", "n1").as_deref(), Some("orange"));
        assert_eq!(payload_of(conn, "note", "n1")["iconColor"], json!("orange"));

        // §13.4: remote update with EXPLICIT iconColor: null clears it.
        let remote_null = inbound(
            "note",
            "n1",
            json!({
                "title": "Roadmap v3",
                "folderPath": "Work",
                "emoji": "🚀",
                "iconColor": null,
                "tags": [],
                "clock": { DEVICE_A: 1, DEVICE_B: 2 },
                "createdAt": "2025-10-10T00:00:00.000Z",
                "modifiedAt": "2025-10-10T00:02:00.000Z",
            }),
            2,
        );
        assert_eq!(
            apply_inbound_on(conn, &remote_null, NOW + 3, Some(DEVICE_A))?,
            ApplyOutcome::Applied
        );
        assert_eq!(color_row(conn, "note", "n1"), None);
        assert_eq!(payload_of(conn, "note", "n1")["iconColor"], Value::Null);

        // Set color, then clear emoji without explicit iconColor -> clears iconColor too.
        notes::set_icon_and_color(conn, "n1", None, Some(Some("teal")), DEVICE_A, NOW + 4)?;
        assert_eq!(color_row(conn, "note", "n1").as_deref(), Some("teal"));
        notes::set_icon_color(conn, "n1", Some("default"), DEVICE_A, NOW + 5)?;
        assert_eq!(color_row(conn, "note", "n1"), None);
        assert_eq!(payload_of(conn, "note", "n1")["iconColor"], Value::Null);
        notes::set_icon_color(conn, "n1", Some("teal"), DEVICE_A, NOW + 6)?;
        notes::set_icon(conn, "n1", None, DEVICE_A, NOW + 7)?;
        assert_eq!(color_row(conn, "note", "n1"), None);
        assert_eq!(payload_of(conn, "note", "n1")["emoji"], Value::Null);
        assert_eq!(payload_of(conn, "note", "n1")["iconColor"], Value::Null);
        Ok(())
    })
    .expect("note icon color tests");
}

#[test]
fn folder_icon_color_write_rename_clear_and_sync_merge() {
    let db = open_db();
    db.call_blocking(|conn| {
        folders::create_with_color(
            conn,
            "Work",
            Some("icon:FolderIcon"),
            Some("indigo"),
            DEVICE_A,
            NOW,
        )?;
        assert_eq!(
            color_row(conn, "folder_config", "Work").as_deref(),
            Some("indigo")
        );

        // Rename moves iconColor to new path and clears old path.
        folders::rename(conn, "Work", "Projects", DEVICE_A, NOW + 1)?;
        assert_eq!(color_row(conn, "folder_config", "Work"), None);
        assert_eq!(
            color_row(conn, "folder_config", "Projects").as_deref(),
            Some("indigo")
        );

        // §13.4: remote folder_config without iconColor preserves local iconColor.
        let remote_absent = inbound(
            "folder_config",
            "Projects",
            json!({
                "icon": "icon:StarIcon",
                "clock": { DEVICE_A: 2, DEVICE_B: 1 },
                "createdAt": "2025-10-10T00:00:00.000Z",
                "modifiedAt": "2025-10-10T00:01:00.000Z",
            }),
            1,
        );
        assert_eq!(
            apply_inbound_on(conn, &remote_absent, NOW + 2, Some(DEVICE_A))?,
            ApplyOutcome::Applied
        );
        assert_eq!(
            color_row(conn, "folder_config", "Projects").as_deref(),
            Some("indigo")
        );
        assert_eq!(
            payload_of(conn, "folder_config", "Projects")["iconColor"],
            json!("indigo")
        );

        // §13.4: explicit iconColor: null clears it.
        let remote_null = inbound(
            "folder_config",
            "Projects",
            json!({
                "icon": "icon:StarIcon",
                "iconColor": null,
                "clock": { DEVICE_A: 2, DEVICE_B: 2 },
                "createdAt": "2025-10-10T00:00:00.000Z",
                "modifiedAt": "2025-10-10T00:02:00.000Z",
            }),
            2,
        );
        assert_eq!(
            apply_inbound_on(conn, &remote_null, NOW + 3, Some(DEVICE_A))?,
            ApplyOutcome::Applied
        );
        assert_eq!(color_row(conn, "folder_config", "Projects"), None);

        // Set color, then clear icon -> clears iconColor too.
        folders::set_icon_and_color(
            conn,
            "Projects",
            None,
            Some(Some("coral")),
            DEVICE_A,
            NOW + 4,
        )?;
        assert_eq!(
            color_row(conn, "folder_config", "Projects").as_deref(),
            Some("coral")
        );
        folders::set_icon(conn, "Projects", None, DEVICE_A, NOW + 5)?;
        assert_eq!(color_row(conn, "folder_config", "Projects"), None);
        assert_eq!(
            payload_of(conn, "folder_config", "Projects")["iconColor"],
            Value::Null
        );

        // Found folder backfill carries iconColor.
        assert!(folders::create_unless_deleted_with_color(
            conn,
            "Archive",
            Some("📦"),
            Some("amber"),
            DEVICE_A,
            NOW + 6
        )?);
        let mut stmt = conn
            .prepare("SELECT item_id, icon_color FROM item_icon_colors WHERE item_type = 'folder_config'")
            .unwrap();
        let map: HashMap<String, String> = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(map.get("Archive").map(String::as_str), Some("amber"));
        Ok(())
    })
    .expect("folder icon color tests");
}

#[test]
fn canvas_and_canvas_folder_icon_color_write_clear_and_sync_merge() {
    let db = open_db();
    db.call_blocking(|conn| {
        // Canvas create + duplicate + clear-on-icon-remove + §13.4 merge.
        let saved = canvas::create(
            conn,
            &NewCanvas {
                id: Some("c1"),
                title: Some("System Map"),
                icon: Some("🎨"),
                icon_color: Some("emerald"),
                ..NewCanvas::default()
            },
            VAULT,
            DEVICE_A,
            NOW,
        )?;
        assert_eq!(saved.canvas.icon_color.as_deref(), Some("emerald"));
        assert_eq!(
            canvas::get(conn, "c1")?.unwrap().icon_color.as_deref(),
            Some("emerald")
        );

        let copy = canvas::duplicate(
            conn,
            "c1",
            &canvas::CanvasCopy {
                id: Some("c2"),
                title: Some("System Map 2"),
                scene: None,
            },
            VAULT,
            DEVICE_A,
            NOW + 1,
        )?
        .expect("copy");
        assert_eq!(copy.canvas.icon_color.as_deref(), Some("emerald"));

        // §13.4 remote canvas without iconColor preserves local emerald.
        let remote_canvas_absent = inbound(
            "canvas",
            "c1",
            json!({
                "id": "c1",
                "vaultId": VAULT,
                "title": "System Map Remote",
                "scene": "{}",
                "icon": "🎨",
                "clock": { DEVICE_A: 1, DEVICE_B: 1 },
                "createdAt": NOW,
                "updatedAt": NOW + 2000,
            }),
            1,
        );
        assert_eq!(
            apply_inbound_on(conn, &remote_canvas_absent, NOW + 2, Some(DEVICE_A))?,
            ApplyOutcome::Applied
        );
        assert_eq!(
            canvas::get(conn, "c1")?.unwrap().icon_color.as_deref(),
            Some("emerald")
        );

        // Explicit iconColor: null clears it.
        let remote_canvas_null = inbound(
            "canvas",
            "c1",
            json!({
                "id": "c1",
                "vaultId": VAULT,
                "title": "System Map Cleared",
                "scene": "{}",
                "icon": "🎨",
                "iconColor": null,
                "clock": { DEVICE_A: 1, DEVICE_B: 2 },
                "createdAt": NOW,
                "updatedAt": NOW + 3000,
            }),
            2,
        );
        assert_eq!(
            apply_inbound_on(conn, &remote_canvas_null, NOW + 3, Some(DEVICE_A))?,
            ApplyOutcome::Applied
        );
        assert_eq!(canvas::get(conn, "c1")?.unwrap().icon_color, None);

        // Set color then clear icon -> clears iconColor too.
        canvas::update(
            conn,
            "c1",
            &CanvasEdit {
                icon_color: Some(Some("sky")),
                ..CanvasEdit::default()
            },
            DEVICE_A,
            NOW + 4,
        )?;
        assert_eq!(
            canvas::get(conn, "c1")?.unwrap().icon_color.as_deref(),
            Some("sky")
        );
        canvas::update(
            conn,
            "c1",
            &CanvasEdit {
                icon: Some(None),
                ..CanvasEdit::default()
            },
            DEVICE_A,
            NOW + 5,
        )?;
        assert_eq!(canvas::get(conn, "c1")?.unwrap().icon, None);
        assert_eq!(canvas::get(conn, "c1")?.unwrap().icon_color, None);
        assert_eq!(payload_of(conn, "canvas", "c1")["iconColor"], Value::Null);

        // Canvas folder create + set_icon_color + relocate + §13.4 merge + clear-on-icon-remove.
        let folder = canvas::folders::create(conn, VAULT, "Diagrams", DEVICE_A, NOW + 10)?;
        let folder = canvas::folders::set_icon(
            conn,
            VAULT,
            &folder.path,
            Some("icon:ShapesIcon"),
            DEVICE_A,
            NOW + 11,
        )?
        .expect("live folder");
        let folder = canvas::folders::set_icon_color(
            conn,
            VAULT,
            &folder.path,
            Some("cobalt"),
            DEVICE_A,
            NOW + 12,
        )?
        .expect("colored folder");
        assert_eq!(folder.icon_color.as_deref(), Some("cobalt"));

        let relocated =
            canvas::folders::relocate(conn, VAULT, &folder, "Architecture", DEVICE_A, NOW + 13)
                .expect("relocate");
        assert_eq!(relocated.folder.icon_color.as_deref(), Some("cobalt"));
        assert_eq!(
            canvas_folder::get(conn, "Architecture")?
                .unwrap()
                .icon_color
                .as_deref(),
            Some("cobalt")
        );

        // §13.4 remote canvas_folder without iconColor preserves local cobalt.
        let folder_id = relocated.folder.id.clone();
        let remote_cf_absent = inbound(
            "canvas_folder",
            &folder_id,
            json!({
                "id": folder_id,
                "vaultId": VAULT,
                "path": "Architecture",
                "icon": "icon:GridIcon",
                "clock": { DEVICE_A: 2, DEVICE_B: 1 },
            }),
            3,
        );
        assert_eq!(
            apply_inbound_on(conn, &remote_cf_absent, NOW + 14, Some(DEVICE_A))?,
            ApplyOutcome::Applied
        );
        assert_eq!(
            canvas_folder::get(conn, "Architecture")?
                .unwrap()
                .icon_color
                .as_deref(),
            Some("cobalt")
        );

        // Explicit iconColor: null clears it.
        let remote_cf_null = inbound(
            "canvas_folder",
            &folder_id,
            json!({
                "id": folder_id,
                "vaultId": VAULT,
                "path": "Architecture",
                "icon": "icon:GridIcon",
                "iconColor": null,
                "clock": { DEVICE_A: 2, DEVICE_B: 2 },
            }),
            4,
        );
        assert_eq!(
            apply_inbound_on(conn, &remote_cf_null, NOW + 15, Some(DEVICE_A))?,
            ApplyOutcome::Applied
        );
        assert_eq!(
            canvas_folder::get(conn, "Architecture")?
                .unwrap()
                .icon_color,
            None
        );

        // Set color then clear icon -> clears iconColor too.
        canvas::folders::set_icon_color(
            conn,
            VAULT,
            "Architecture",
            Some("pink"),
            DEVICE_A,
            NOW + 16,
        )?;
        assert_eq!(
            canvas_folder::get(conn, "Architecture")?
                .unwrap()
                .icon_color
                .as_deref(),
            Some("pink")
        );
        canvas::folders::set_icon(conn, VAULT, "Architecture", None, DEVICE_A, NOW + 17)?;
        let cleared = canvas_folder::get(conn, "Architecture")?.unwrap();
        assert_eq!(cleared.icon, None);
        assert_eq!(cleared.icon_color, None);
        Ok(())
    })
    .expect("canvas and canvas_folder icon color tests");
}

#[test]
fn older_peer_clearing_icon_without_icon_color_clears_color_across_all_four_types() {
    let db = open_db();
    db.call_blocking(|conn| {
        // 1. Note: local has emoji + iconColor; older peer sends emoji: null without iconColor.
        let new = notes::NewNote {
            id: "n-clear",
            title: "Plan",
            folder_path: Some("Work"),
            content: "",
            tags: &[],
            properties: None,
            emoji: Some("🚀"),
        };
        notes::create_dated_with_icon_color(conn, &new, Some("orange"), DEVICE_A, NOW, (NOW, NOW))?;
        assert_eq!(
            color_row(conn, "note", "n-clear").as_deref(),
            Some("orange")
        );

        let remote_note_clear = inbound(
            "note",
            "n-clear",
            json!({
                "title": "Plan",
                "folderPath": "Work",
                "emoji": null,
                "tags": [],
                "clock": { DEVICE_A: 1, DEVICE_B: 1 },
                "createdAt": "2025-10-10T00:00:00.000Z",
                "modifiedAt": "2025-10-10T00:01:00.000Z",
            }),
            10,
        );
        assert_eq!(
            apply_inbound_on(conn, &remote_note_clear, NOW + 1, Some(DEVICE_A))?,
            ApplyOutcome::Applied
        );
        assert_eq!(color_row(conn, "note", "n-clear"), None);
        assert!(
            payload_of(conn, "note", "n-clear")
                .get("iconColor")
                .is_none()
        );

        // Concurrent merge on note: local edits iconColor while older peer clears emoji without iconColor.
        notes::set_icon_and_color(
            conn,
            "n-clear",
            Some(Some("🌟")),
            Some(Some("sky")),
            DEVICE_A,
            NOW + 2,
        )?;
        assert_eq!(color_row(conn, "note", "n-clear").as_deref(), Some("sky"));
        let concurrent_note_clear = inbound(
            "note",
            "n-clear",
            json!({
                "title": "Plan",
                "folderPath": "Work",
                "emoji": null,
                "tags": [],
                "clock": { DEVICE_A: 1, DEVICE_B: 2 },
                "createdAt": "2025-10-10T00:00:00.000Z",
                "modifiedAt": "2025-10-10T00:02:00.000Z",
            }),
            11,
        );
        assert_eq!(
            apply_inbound_on(conn, &concurrent_note_clear, NOW + 3, Some(DEVICE_A))?,
            ApplyOutcome::Applied
        );
        assert_eq!(color_row(conn, "note", "n-clear"), None);
        assert!(
            payload_of(conn, "note", "n-clear")
                .get("iconColor")
                .is_none()
        );

        // 2. Folder config: older peer clears icon: null without iconColor.
        folders::create_with_color(
            conn,
            "ClearFolder",
            Some("icon:FolderIcon"),
            Some("indigo"),
            DEVICE_A,
            NOW,
        )?;
        let remote_folder_clear = inbound(
            "folder_config",
            "ClearFolder",
            json!({
                "icon": null,
                "clock": { DEVICE_A: 1, DEVICE_B: 1 },
                "createdAt": "2025-10-10T00:00:00.000Z",
                "modifiedAt": "2025-10-10T00:01:00.000Z",
            }),
            12,
        );
        assert_eq!(
            apply_inbound_on(conn, &remote_folder_clear, NOW + 4, Some(DEVICE_A))?,
            ApplyOutcome::Applied
        );
        assert_eq!(color_row(conn, "folder_config", "ClearFolder"), None);
        assert!(
            payload_of(conn, "folder_config", "ClearFolder")
                .get("iconColor")
                .is_none()
        );

        // 3. Canvas: omitting both icon and iconColor keeps both; sending icon: null without iconColor clears both.
        canvas::create(
            conn,
            &NewCanvas {
                id: Some("c-clear"),
                title: Some("Board"),
                icon: Some("🎨"),
                icon_color: Some("emerald"),
                ..NewCanvas::default()
            },
            VAULT,
            DEVICE_A,
            NOW,
        )?;
        let remote_canvas_keep_both = inbound(
            "canvas",
            "c-clear",
            json!({
                "id": "c-clear",
                "vaultId": VAULT,
                "title": "Board v2",
                "scene": "{}",
                "clock": { DEVICE_A: 1, DEVICE_B: 1 },
            }),
            13,
        );
        assert_eq!(
            apply_inbound_on(conn, &remote_canvas_keep_both, NOW + 5, Some(DEVICE_A))?,
            ApplyOutcome::Applied
        );
        let kept_canvas = canvas::get(conn, "c-clear")?.unwrap();
        assert_eq!(kept_canvas.icon.as_deref(), Some("🎨"));
        assert_eq!(kept_canvas.icon_color.as_deref(), Some("emerald"));

        let remote_canvas_clear = inbound(
            "canvas",
            "c-clear",
            json!({
                "id": "c-clear",
                "vaultId": VAULT,
                "title": "Board v3",
                "scene": "{}",
                "icon": null,
                "clock": { DEVICE_A: 1, DEVICE_B: 2 },
            }),
            14,
        );
        assert_eq!(
            apply_inbound_on(conn, &remote_canvas_clear, NOW + 6, Some(DEVICE_A))?,
            ApplyOutcome::Applied
        );
        let cleared_canvas = canvas::get(conn, "c-clear")?.unwrap();
        assert_eq!(cleared_canvas.icon, None);
        assert_eq!(cleared_canvas.icon_color, None);
        assert!(
            payload_of(conn, "canvas", "c-clear")
                .get("iconColor")
                .is_none()
        );

        // 4. Canvas folder: omitting both icon and iconColor keeps both; sending icon: null without iconColor clears both.
        let cf = canvas::folders::create(conn, VAULT, "ClearCanvasFolder", DEVICE_A, NOW)?;
        canvas::folders::set_icon(
            conn,
            VAULT,
            &cf.path,
            Some("icon:ShapesIcon"),
            DEVICE_A,
            NOW + 1,
        )?;
        canvas::folders::set_icon_color(conn, VAULT, &cf.path, Some("cobalt"), DEVICE_A, NOW + 2)?;

        let remote_cf_keep_both = inbound(
            "canvas_folder",
            &cf.id,
            json!({
                "id": cf.id,
                "vaultId": VAULT,
                "path": "ClearCanvasFolder",
                "clock": { DEVICE_A: 3, DEVICE_B: 1 },
            }),
            15,
        );
        assert_eq!(
            apply_inbound_on(conn, &remote_cf_keep_both, NOW + 7, Some(DEVICE_A))?,
            ApplyOutcome::Applied
        );
        let kept_cf = canvas_folder::get(conn, "ClearCanvasFolder")?.unwrap();
        assert_eq!(kept_cf.icon.as_deref(), Some("icon:ShapesIcon"));
        assert_eq!(kept_cf.icon_color.as_deref(), Some("cobalt"));

        let remote_cf_clear = inbound(
            "canvas_folder",
            &cf.id,
            json!({
                "id": cf.id,
                "vaultId": VAULT,
                "path": "ClearCanvasFolder",
                "icon": null,
                "clock": { DEVICE_A: 3, DEVICE_B: 2 },
            }),
            16,
        );
        assert_eq!(
            apply_inbound_on(conn, &remote_cf_clear, NOW + 8, Some(DEVICE_A))?,
            ApplyOutcome::Applied
        );
        let cleared_cf = canvas_folder::get(conn, "ClearCanvasFolder")?.unwrap();
        assert_eq!(cleared_cf.icon, None);
        assert_eq!(cleared_cf.icon_color, None);
        assert!(
            payload_of(conn, "canvas_folder", &cf.id)
                .get("iconColor")
                .is_none()
        );
        Ok(())
    })
    .expect("older peer clear icon tests");
}

#[test]
fn project_contents_returns_icon_color_for_colored_linked_notes() {
    let db = open_db();
    db.call_blocking(|conn| {
        let project_id = projects::create(
            conn,
            &projects::NewProject {
                id: Some("proj-colors"),
                name: "Color Hub",
                description: None,
                color: None,
                icon: None,
                statuses: None,
            },
            DEVICE_A,
            NOW,
        )?
        .acknowledge();

        let colored = notes::NewNote {
            id: "n-colored",
            title: "Alpha",
            folder_path: Some("Work"),
            content: "",
            tags: &[],
            properties: None,
            emoji: Some("🚀"),
        };
        notes::create_dated_with_icon_color(
            conn,
            &colored,
            Some("orange"),
            DEVICE_A,
            NOW,
            (NOW, NOW),
        )?;

        let plain = notes::NewNote {
            id: "n-plain",
            title: "Beta",
            folder_path: Some("Work"),
            content: "",
            tags: &[],
            properties: None,
            emoji: Some("📝"),
        };
        notes::create_dated_with_icon_color(conn, &plain, None, DEVICE_A, NOW, (NOW, NOW))?;

        projects::link(
            conn,
            &project_id,
            projects::LinkItemType::Note,
            "n-colored",
            DEVICE_A,
            NOW + 1,
        )?;
        projects::link(
            conn,
            &project_id,
            projects::LinkItemType::Note,
            "n-plain",
            DEVICE_A,
            NOW + 2,
        )?;

        let contents = projects::contents(conn, &project_id)?;
        let by_id: HashMap<&str, Option<&str>> = contents
            .notes
            .iter()
            .map(|note| (note.id.as_str(), note.icon_color.as_deref()))
            .collect();
        assert_eq!(by_id.get("n-colored"), Some(&Some("orange")));
        assert_eq!(by_id.get("n-plain"), Some(&None));
        Ok(())
    })
    .expect("project contents iconColor test");
}
