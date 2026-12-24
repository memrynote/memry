//! A row of every kind a signed-in Electron vault still owes the server at its next start
//! (#3554): one unclocked row for each handler's `seedUnclocked`, which runs after the pull, and
//! the clocked rows its dirty sweeps push at runtime start (`recoverDirtyInbox`,
//! `recoverDirtyBookmarks`, `dirty-recovery.ts:224-248,377-387`).

use std::path::Path;

use memry_core::domain::canvas::file_format::{FileMeta, with_file_meta};
use rusqlite::Connection;
use rusqlite::types::Value;

use crate::electron_db;

const CREATED: &str = "2026-01-02T03:04:05.000Z";
const SYNCED: &str = "2026-01-03T03:04:05.000Z";
const MODIFIED: &str = "2026-01-04T03:04:05.000Z";
const CANVAS_MS: i64 = 1_767_000_000_000;

/// `(type, id)` of each unclocked owed row, in the order the core sorts them.
pub const SEEDED: [(&str, &str); 9] = [
    ("bookmark", "owed-bookmark"),
    ("calendar_binding", "owed-binding"),
    ("calendar_event", "owed-event"),
    ("calendar_external_event", "owed-external"),
    ("calendar_source", "owed-source"),
    ("canvas", "owed-canvas"),
    ("filter", "owed-filter"),
    ("inbox", "owed-capture"),
    ("reminder", "owed-reminder"),
];

/// `(type, id, op)` of each clocked owed row the sweeps queue.
pub const SWEPT: [(&str, &str, &str); 2] = [
    ("bookmark", "owed-bookmark-clocked", "create"),
    ("inbox", "owed-capture-edited", "upsert"),
];

fn text(value: &str) -> Value {
    Value::Text(value.to_owned())
}

/// Writes every owed row into Electron's `data.db` and the canvas document into `vault`. The
/// clocked rows carry `device`'s clock, the Electron sync device.
pub fn seed_owed(conn: &Connection, vault: &Path, device: &str) {
    conn.pragma_update(None, "foreign_keys", false).unwrap();
    let clocked = text(&format!(r#"{{"{device}":1}}"#));
    let seed = |table: &str, values: &[(&str, Value)]| electron_db::seed(conn, table, values);
    let inbox = |id: &str, clock: Value, synced_at: Value| {
        seed(
            "inbox_items",
            &[
                ("id", text(id)),
                ("type", text("link")),
                ("title", text(id)),
                ("created_at", text(CREATED)),
                ("modified_at", text(MODIFIED)),
                ("processing_status", text("complete")),
                ("clock", clock),
                ("synced_at", synced_at),
            ],
        );
    };
    inbox("owed-capture", Value::Null, Value::Null);
    inbox("owed-capture-edited", clocked.clone(), text(SYNCED));
    seed(
        "calendar_sources",
        &[
            ("id", text("owed-source")),
            ("provider", text("google")),
            ("kind", text("calendar")),
            ("remote_id", text("primary")),
            ("title", text("Work")),
            ("created_at", text(CREATED)),
            ("modified_at", text(MODIFIED)),
        ],
    );
    seed(
        "calendar_events",
        &[
            ("id", text("owed-event")),
            ("title", text("Standup")),
            ("start_at", text("2026-03-04T10:00:00.000Z")),
            ("created_at", text(CREATED)),
            ("modified_at", text(MODIFIED)),
        ],
    );
    seed(
        "calendar_bindings",
        &[
            ("id", text("owed-binding")),
            ("source_type", text("event")),
            ("source_id", text("owed-event")),
            ("provider", text("google")),
            ("remote_calendar_id", text("primary")),
            ("remote_event_id", text("g-1")),
            ("ownership_mode", text("memry_managed")),
            ("writeback_mode", text("broad")),
            ("created_at", text(CREATED)),
            ("modified_at", text(MODIFIED)),
        ],
    );
    seed(
        "calendar_external_events",
        &[
            ("id", text("owed-external")),
            ("source_id", text("owed-source")),
            ("remote_event_id", text("r-1")),
            ("title", text("Review")),
            ("start_at", text("2026-03-05T10:00:00.000Z")),
            ("created_at", text(CREATED)),
            ("modified_at", text(MODIFIED)),
        ],
    );
    let bookmark = |id: &str, clock: Value| {
        seed(
            "bookmarks",
            &[
                ("id", text(id)),
                ("item_type", text("note")),
                ("item_id", text(id)),
                ("position", Value::Integer(0)),
                ("created_at", text(CREATED)),
                ("clock", clock),
            ],
        );
    };
    bookmark("owed-bookmark", Value::Null);
    bookmark("owed-bookmark-clocked", clocked);
    seed(
        "reminders",
        &[
            ("id", text("owed-reminder")),
            ("target_type", text("note")),
            ("target_id", text("n-1")),
            ("remind_at", text("2026-05-01T09:00:00.000Z")),
            ("status", text("pending")),
            ("created_at", text(CREATED)),
            ("modified_at", text(MODIFIED)),
        ],
    );
    seed(
        "saved_filters",
        &[
            ("id", text("owed-filter")),
            ("name", text("Due soon")),
            ("config", text(r#"{"filters":{}}"#)),
            ("position", Value::Integer(0)),
            ("created_at", text(CREATED)),
        ],
    );
    let path = "canvases/owed-canvas.excalidraw";
    seed(
        "canvases",
        &[
            ("id", text("owed-canvas")),
            ("vault_id", text("vault-1")),
            ("title", text("Sketch")),
            ("file_path", text(path)),
            ("snapshot_ciphertext", text("")),
            ("vector_clock", text("{}")),
            ("created_at", Value::Integer(CANVAS_MS)),
            ("updated_at", Value::Integer(CANVAS_MS)),
        ],
    );
    let scene = r#"{"type":"excalidraw","version":2,"source":"memry","elements":[],"appState":{},"files":{}}"#;
    let meta = FileMeta {
        id: "owed-canvas".to_owned(),
        created_at: CANVAS_MS,
        updated_at: CANVAS_MS,
    };
    let file = vault.join(path);
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(file, with_file_meta(scene, &meta)).unwrap();
}
