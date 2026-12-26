//! Electron's runtime-start replay for the record types beyond notes, tasks and definitions: the
//! pending deletes of every `LocalSyncType` (`flushPendingLocalDeletes`, each service's
//! `enqueueDelete`) and the dirty sweeps of vault locks, sticky drafts, canvas folders and home
//! pages (`dirty-recovery.ts:401-490`).

use memry_desktop::electron_import::ImportError;
use rusqlite::Connection;
use rusqlite::types::Value;

use super::inbox_calendar::{int, source};
use super::queue::{rows, text};
use super::replay::{core, item, outbox, owned, pending};
use super::{Vault, assert_refused, electron_db, import};

const ISO: &str = "2026-01-05T08:00:00.000Z";
const EDITED: &str = "2026-01-05T09:00:00.000Z";

/// Each record type whose service replays the snapshot (`withIncrementedClock`): one outbox
/// delete and one tombstone with the clock ticked once under the device, and the delete clock
/// of a re-creatable type. An Inbox snapshot whose `localOnly` is false and an external event
/// whose source is gone are pushed (`isDeviceLocalMirror` lets an unknown source through).
#[test]
fn a_pending_delete_of_each_record_type_replays_its_snapshot() {
    const TYPES: [&str; 11] = [
        "bookmark",
        "calendar_binding",
        "calendar_event",
        "calendar_external_event",
        "calendar_source",
        "canvas_folder",
        "filter",
        "home_page",
        "inbox",
        "reminder",
        "sticky_draft",
    ];
    let vault = Vault::new();
    let data = vault.data_conn();
    for (n, item_type) in TYPES.iter().enumerate() {
        let id = format!("{item_type}-1");
        let snapshot = match *item_type {
            "inbox" => format!(r#"{{"id":"{id}","localOnly":false,"clock":{{"dev-A":2}}}}"#),
            "calendar_source" => {
                format!(r#"{{"id":"{id}","provider":"google","clock":{{"dev-A":2}}}}"#)
            }
            "calendar_external_event" => {
                format!(r#"{{"id":"{id}","sourceId":"gone","clock":{{"dev-A":2}}}}"#)
            }
            _ => format!(r#"{{"id":"{id}","clock":{{"dev-A":2}}}}"#),
        };
        pending(&data, item_type, &id, &snapshot, 100 + n as i64);
    }
    drop(data);

    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert!(report.dropped.is_empty(), "{:?}", report.dropped);
    let core = core(&vault);
    let expected: Vec<(String, String, String)> = TYPES
        .iter()
        .map(|t| ((*t).to_owned(), format!("{t}-1"), "delete".to_owned()))
        .collect();
    assert_eq!(outbox(&core), expected);
    let ticked = r#"{"dev-A":2,"device-electron":1}"#;
    for (n, item_type) in TYPES.iter().enumerate() {
        let (payload, clock, deleted_at) = item(&core, item_type, &format!("{item_type}-1"));
        assert!(
            payload.ends_with(&format!(r#""clock":{ticked}}}"#)),
            "{payload}"
        );
        assert_eq!(clock.as_deref(), Some(ticked), "{item_type}");
        assert_eq!(deleted_at, Some((100 + n as i64) * 1000), "{item_type}");
    }
    let clocks: Vec<(String, String, String)> = rows(
        &core,
        "SELECT item_type, item_id, clock FROM sync_tombstone_clocks ORDER BY item_type",
    );
    let recreatable = [
        "bookmark",
        "calendar_binding",
        "calendar_external_event",
        "calendar_source",
        "canvas_folder",
    ];
    assert_eq!(
        clocks,
        recreatable
            .iter()
            .map(|t| ((*t).to_owned(), format!("{t}-1"), ticked.to_owned()))
            .collect::<Vec<_>>()
    );
}

/// `folder-store.ts:697-712`: Electron deletes a canvas folder by setting `deleted_at` on its row,
/// then records the pending delete. That row is no re-create (`LIVE_LOCAL_ROW.canvas_folder`,
/// `pending-deletes.ts:243-249`), so the delete is replayed, not dropped as stale.
#[test]
fn a_pending_delete_of_a_soft_deleted_canvas_folder_is_replayed() {
    let vault = Vault::new();
    let data = vault.data_conn();
    electron_db::seed(
        &data,
        "canvas_folders",
        &[
            ("id", text("f-1")),
            ("vault_id", text("vault-1")),
            ("path", text("Boards")),
            ("created_at", int(5)),
            ("updated_at", int(20)),
            ("deleted_at", int(20)),
            ("clock", text(r#"{"dev-A":3}"#)),
            ("synced_at", int(10)),
        ],
    );
    pending(
        &data,
        "canvas_folder",
        "f-1",
        r#"{"id":"f-1","clock":{"dev-A":3}}"#,
        100,
    );
    drop(data);

    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert!(report.dropped.is_empty(), "{:?}", report.dropped);
    let core = core(&vault);
    assert_eq!(outbox(&core), owned(&[("canvas_folder", "f-1", "delete")]));
    let ticked = r#"{"dev-A":3,"device-electron":1}"#;
    let (_, clock, deleted_at) = item(&core, "canvas_folder", "f-1");
    assert_eq!(
        (clock.as_deref(), deleted_at),
        (Some(ticked), Some(100_000))
    );
    let clocks: Vec<(String, String, String)> = rows(
        &core,
        "SELECT item_type, item_id, clock FROM sync_tombstone_clocks",
    );
    assert_eq!(clocks, owned(&[("canvas_folder", "f-1", ticked)]));
}

/// Imports `vault` and asserts its one pending delete stayed on the device: no outbox row, no
/// tombstone, counted as `localOnlyPendingDeletes`.
fn assert_stays_local(vault: &Vault, item_type: &str, id: &str) {
    let report = import(vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(report.dropped.get("localOnlyPendingDeletes"), Some(&1));
    let core = core(vault);
    assert_eq!(outbox(&core), owned(&[]));
    let tombstones: i64 = core
        .query_row(
            "SELECT count(*) FROM sync_items WHERE item_type = ?1 AND item_id = ?2 \
             AND deleted_at IS NOT NULL",
            [item_type, id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(tombstones, 0);
}

/// `inbox-sync.ts:91`: `handleDeletePermanent` deletes the row before it enqueues, so the
/// snapshot's `localOnly` (any truthy value) is all that keeps the delete on the device.
#[test]
fn an_inbox_delete_whose_snapshot_is_local_only_stays_on_the_device() {
    let vault = Vault::new();
    pending(
        &vault.data_conn(),
        "inbox",
        "i-1",
        r#"{"id":"i-1","localOnly":1,"clock":{"dev-A":2}}"#,
        100,
    );
    assert_stays_local(&vault, "inbox", "i-1");
}

/// `calendar-source-sync.ts:100`: an EventKit source's snapshot never leaves the device.
#[test]
fn a_calendar_source_delete_of_an_eventkit_snapshot_stays_on_the_device() {
    let vault = Vault::new();
    pending(
        &vault.data_conn(),
        "calendar_source",
        "s-1",
        r#"{"id":"s-1","provider":"apple-eventkit","clock":{"dev-A":2}}"#,
        100,
    );
    assert_stays_local(&vault, "calendar_source", "s-1");
}

/// The EventKit row is dropped from the core, so it is not live there; Electron's `shouldSkip`
/// still reads it.
#[test]
fn a_calendar_source_delete_of_an_eventkit_row_stays_on_the_device() {
    let vault = Vault::new();
    let data = vault.data_conn();
    source(&data, "s-1", "apple-eventkit", Value::Null, &[]);
    pending(&data, "calendar_source", "s-1", r#"{"id":"s-1"}"#, 100);
    drop(data);
    assert_stays_local(&vault, "calendar_source", "s-1");
}

/// `calendar-external-event-sync.ts:116-118`: an event mirrored from an ICS feed stays here.
#[test]
fn an_external_event_delete_of_a_mirrored_snapshot_stays_on_the_device() {
    let vault = Vault::new();
    let data = vault.data_conn();
    source(&data, "feed", "ics", text(r#"{"dev-A":1}"#), &[]);
    pending(
        &data,
        "calendar_external_event",
        "e-1",
        r#"{"id":"e-1","sourceId":"feed","clock":{"dev-A":2}}"#,
        100,
    );
    drop(data);
    assert_stays_local(&vault, "calendar_external_event", "e-1");
}

/// A mirrored event row is not staged in the core; Electron's `shouldSkip` reads its source.
#[test]
fn an_external_event_delete_of_a_mirrored_row_stays_on_the_device() {
    let vault = Vault::new();
    let data = vault.data_conn();
    source(&data, "feed", "ics", text(r#"{"dev-A":1}"#), &[]);
    electron_db::seed(
        &data,
        "calendar_external_events",
        &[
            ("id", text("e-1")),
            ("source_id", text("feed")),
            ("remote_event_id", text("r-1")),
            ("title", text("Standup")),
            ("start_at", text("2026-03-04T10:00:00.000Z")),
            ("created_at", text(ISO)),
            ("modified_at", text(EDITED)),
        ],
    );
    pending(
        &data,
        "calendar_external_event",
        "e-1",
        r#"{"id":"e-1"}"#,
        100,
    );
    drop(data);
    assert_stays_local(&vault, "calendar_external_event", "e-1");
}

/// `settings`, `vault_lock` and `task_activity` deletes are no-ops in Electron, the agent types
/// have no local adapter, and a canvas delete with no `canvases` row builds no payload: Electron pushes none
/// of them, and the import counts each.
#[test]
fn deletes_electron_never_pushes_are_counted_not_queued() {
    let vault = Vault::new();
    let data = vault.data_conn();
    for item_type in [
        "settings",
        "vault_lock",
        "task_activity",
        "agent_conversation",
        "agent_message",
    ] {
        pending(&data, item_type, "x-1", r#"{"clock":{"dev-A":1}}"#, 100);
    }
    drop(data);

    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(report.dropped.get("unpushedPendingDeletes"), Some(&5));
    assert_eq!(outbox(&core(&vault)), owned(&[]));
}

/// `canvas-sync.ts:71-72`: with no row there is nothing to rebuild the tombstone from, with a
/// device or without one.
#[test]
fn a_canvas_delete_without_its_row_is_counted_not_queued() {
    for device_id in [Some(super::ELECTRON_DEVICE), None] {
        let mut vault = Vault::new();
        vault.device_id = device_id;
        pending(&vault.data_conn(), "canvas", "c-1", r#"{"id":"c-1"}"#, 100);

        let report = import(&vault);
        assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
        assert_eq!(report.dropped.get("unpushedPendingDeletes"), Some(&1));
        assert_eq!(outbox(&core(&vault)), owned(&[]));
    }
}

/// Electron's `callLocalMutation` has no adapter for an unknown type; the import refuses the
/// row rather than drop a delete it cannot place.
#[test]
fn a_pending_delete_of_an_unknown_type_is_refused() {
    let vault = Vault::new();
    pending(&vault.data_conn(), "widget", "w-1", "{}", 300);
    assert_refused(&vault, |e| {
        matches!(
            e,
            ImportError::MalformedRow {
                table: "sync_pending_deletes",
                ..
            }
        )
    });
}

/// One clocked row of `table` per sweep case: never synced, edited since its sync, clean.
fn seed_dirty(conn: &Connection, table: &str, base: &[(&str, Value)], modified: &str) {
    for (id, synced_at, modified_at) in [
        ("new", Value::Null, text(EDITED)),
        ("edit", text(ISO), text(EDITED)),
        ("clean", text(EDITED), text(EDITED)),
    ] {
        let mut values = base.to_vec();
        values.extend([
            ("id", text(&format!("{table}-{id}"))),
            ("clock", text(r#"{"dev-A":2}"#)),
            ("synced_at", synced_at),
            (modified, modified_at),
        ]);
        electron_db::seed(conn, table, &values);
    }
}

/// `enqueueCreateOrRecoveredUpdate` for vault locks, sticky drafts and home pages: a never
/// synced row goes out as a create with its clock ticked under the device, one edited since its
/// sync as a recovered update at its stored clock, a clean one not at all.
#[test]
fn dirty_locks_drafts_and_home_pages_are_queued() {
    let vault = Vault::new();
    let data = vault.data_conn();
    seed_dirty(
        &data,
        "vault_locks",
        &[
            ("target_kind", text("note")),
            ("target", text("n-1")),
            ("locked", int(1)),
            ("created_at", text(ISO)),
        ],
        "updated_at",
    );
    seed_dirty(
        &data,
        "sticky_drafts",
        &[
            ("content", text("milk")),
            ("kind", text("task")),
            ("created_at", text(ISO)),
        ],
        "modified_at",
    );
    seed_dirty(
        &data,
        "home_pages",
        &[("name", text("Home")), ("created_at", text(ISO))],
        "updated_at",
    );
    drop(data);

    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(report.queued.get("dirtyRecordsQueued"), Some(&6));
    let core = core(&vault);
    assert_eq!(
        outbox(&core),
        owned(&[
            ("home_page", "home_pages-edit", "upsert"),
            ("home_page", "home_pages-new", "create"),
            ("sticky_draft", "sticky_drafts-edit", "upsert"),
            ("sticky_draft", "sticky_drafts-new", "create"),
            ("vault_lock", "vault_locks-edit", "upsert"),
            ("vault_lock", "vault_locks-new", "create"),
        ])
    );
    for (item_type, table) in [
        ("vault_lock", "vault_locks"),
        ("sticky_draft", "sticky_drafts"),
        ("home_page", "home_pages"),
    ] {
        assert_eq!(
            item(&core, item_type, &format!("{table}-new")).1.as_deref(),
            Some(r#"{"dev-A":2,"device-electron":1}"#)
        );
        assert_eq!(
            item(&core, item_type, &format!("{table}-edit"))
                .1
                .as_deref(),
            Some(r#"{"dev-A":2}"#)
        );
    }
}

/// `recoverDirtyCanvasFolders` (epoch-ms columns) skips a soft-deleted folder: re-pushed, it
/// would come back on every device.
#[test]
fn dirty_canvas_folders_are_queued_and_a_deleted_one_is_not() {
    let vault = Vault::new();
    let data = vault.data_conn();
    for (id, synced_at, deleted_at) in [
        ("new", Value::Null, Value::Null),
        ("edit", int(10), Value::Null),
        ("clean", int(30), Value::Null),
        ("gone", Value::Null, int(25)),
    ] {
        electron_db::seed(
            &data,
            "canvas_folders",
            &[
                ("id", text(id)),
                ("vault_id", text("vault-1")),
                ("path", text(id)),
                ("created_at", int(5)),
                ("updated_at", int(20)),
                ("deleted_at", deleted_at),
                ("clock", text(r#"{"dev-A":2}"#)),
                ("synced_at", synced_at),
            ],
        );
    }
    drop(data);

    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(report.queued.get("dirtyRecordsQueued"), Some(&2));
    assert_eq!(
        outbox(&core(&vault)),
        owned(&[
            ("canvas_folder", "edit", "upsert"),
            ("canvas_folder", "new", "create"),
        ])
    );
}
