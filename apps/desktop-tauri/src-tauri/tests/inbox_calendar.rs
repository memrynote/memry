//! The calendar effects of an inbox write (Electron's `syncInboxUpdate` / `syncInboxDelete`,
//! `inbox/runtime-effects.ts:22-23,29-30`), through the IPC a renderer calls over a real vault:
//! each write desktop syncs sends one `calendar:changed` for the capture's projection and leaves
//! its `inbox_snooze` source queued for the Google push; a device-local or refused write sends
//! none. The Google runner's push of that queue is covered in memry-desktop's
//! `calendar_google_sync.rs`.

use memry_tauri::events::CalendarChangedEvent;
use serde_json::{Value, json};
use tauri_specta::Event;

use crate::inbox::Fixture;
use crate::inbox::opened;
use crate::inbox_batch::{Heard, captures, db, listen, take};
use crate::inbox_snooze::{come_due, review};

const LATER: &str = "2999-01-01T00:00:00.000Z";

fn projection(id: &str) -> Value {
    json!({ "entityType": "projection", "id": format!("inbox:{id}") })
}

/// Empties the calendar push queue, so each later row is the write's own.
fn clear_push_queue(f: &Fixture) {
    db(f, |conn| {
        conn.execute("DELETE FROM calendar_push_queue", [])
            .map(drop)
    });
}

fn push_queued(f: &Fixture) -> Vec<(String, String)> {
    db(f, |conn| {
        let mut rows = conn.prepare(
            "SELECT source_type, source_id FROM calendar_push_queue
             WHERE source_type = 'inbox_snooze' ORDER BY source_id",
        )?;
        rows.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect()
    })
}

/// `write` sends one `calendar:changed` per id in `ids`, in order, and queues each one's push.
fn effects(f: &Fixture, heard: &Heard, ids: &[&str], write: impl FnOnce(&Fixture) -> Value) {
    clear_push_queue(f);
    take(heard);
    let answer = write(f);
    assert_ne!(answer["success"], false, "{answer}");
    let sent: Vec<Value> = ids.iter().map(|id| projection(id)).collect();
    assert_eq!(take(heard), sent, "{answer}");
    let mut queued: Vec<(String, String)> = ids
        .iter()
        .map(|id| ("inbox_snooze".to_owned(), (*id).to_owned()))
        .collect();
    queued.sort();
    assert_eq!(push_queued(f), queued, "{answer}");
}

#[test]
fn each_synced_inbox_write_sends_calendar_changed_once_and_queues_its_google_push() {
    let f = opened();
    let heard = listen(&f, CalendarChangedEvent::NAME);
    let ids = captures(&f, 3);
    // The inbox project a vault's open seeds (`tasks/defaults.rs`), for the conversion.
    db(&f, |conn| {
        memry_core::domain::projects::ensure_inbox(conn, 0).unwrap();
        Ok(())
    });
    let (a, b, c) = (ids[0].as_str(), ids[1].as_str(), ids[2].as_str());

    effects(&f, &heard, &[a], |f| {
        f.ok(
            "inbox_update",
            json!({ "input": { "id": a, "title": "New" } }),
        )
    });
    effects(&f, &heard, &[a], |f| {
        f.ok("inbox_mark_viewed", json!({ "itemId": a }))
    });
    effects(&f, &heard, &[a], |f| {
        f.ok(
            "inbox_snooze",
            json!({ "input": { "itemId": a, "snoozeUntil": LATER, "reason": "later" } }),
        )
    });
    effects(&f, &heard, &[a], |f| {
        f.ok("inbox_unsnooze", json!({ "itemId": a }))
    });
    effects(&f, &heard, &[a, b], |f| {
        f.ok(
            "inbox_bulk_snooze",
            json!({ "input": { "itemIds": [a, b], "snoozeUntil": LATER } }),
        )
    });
    effects(&f, &heard, &[c], |f| {
        f.ok("inbox_archive", json!({ "id": c }))
    });
    effects(&f, &heard, &[c], |f| {
        f.ok("inbox_unarchive", json!({ "id": c }))
    });
    effects(&f, &heard, &[c], |f| {
        f.ok("inbox_archive", json!({ "id": c }))
    });
    effects(&f, &heard, &[c], |f| {
        f.ok("inbox_undo_archive", json!({ "id": c }))
    });
    effects(&f, &heard, &[a, c], |f| {
        f.ok(
            "inbox_bulk_archive",
            json!({ "input": { "itemIds": [a, c] } }),
        )
    });
    effects(&f, &heard, &[b], |f| {
        f.ok("inbox_convert_to_task", json!({ "itemId": b }))
    });
    effects(&f, &heard, &[b], |f| {
        f.ok("inbox_undo_file", json!({ "id": b }))
    });
    effects(&f, &heard, &[b], |f| {
        f.ok("inbox_delete_permanent", json!({ "id": b }))
    });
}

#[test]
fn a_snooze_that_came_due_sends_calendar_changed_for_its_capture() {
    let f = opened();
    let heard = listen(&f, CalendarChangedEvent::NAME);
    let ids = captures(&f, 2);
    for id in &ids {
        f.ok(
            "inbox_snooze",
            json!({ "input": { "itemId": id, "snoozeUntil": LATER } }),
        );
    }
    come_due(&f, &ids[0]);
    take(&heard);

    assert_eq!(review(&f).resurface(), 1);
    assert_eq!(take(&heard), [projection(&ids[0])]);
}

#[test]
fn device_local_and_refused_inbox_writes_send_no_calendar_change() {
    let f = opened();
    let heard = listen(&f, CalendarChangedEvent::NAME);
    let ids = captures(&f, 1);
    let id = ids[0].as_str();
    take(&heard);

    f.ok("inbox_add_tag", json!({ "itemId": id, "tag": "research" }));
    f.ok(
        "inbox_remove_tag",
        json!({ "itemId": id, "tag": "research" }),
    );
    f.ok(
        "inbox_bulk_tag",
        json!({ "input": { "itemIds": [id], "tags": ["idea"] } }),
    );
    assert_eq!(
        f.ok("inbox_archive", json!({ "id": "missing" }))["success"],
        false
    );
    assert_eq!(
        f.ok("inbox_unsnooze", json!({ "itemId": id }))["success"],
        false,
        "not snoozed"
    );
    assert!(take(&heard).is_empty());
}
