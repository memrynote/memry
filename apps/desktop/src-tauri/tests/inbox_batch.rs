//! The inbox bulk commands through the IPC a renderer calls, over a real vault (Electron's
//! `inbox-batch-handlers.ts`): each item is written on its own, as desktop's loop does, so one
//! refused item leaves the others written and is reported by id; every written item has its own
//! outbox row and desktop's event, sent after the commit.

use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use memry_tauri::events::{InboxArchivedEvent, InboxSnoozedEvent, InboxUpdatedEvent};
use serde_json::{Value, json};
use tauri::{Listener, Manager};
use tauri_specta::Event;

use crate::inbox::{Fixture, counted_sync, opened, wait_until};

const LATER: &str = "2999-01-01T00:00:00.000Z";

pub(crate) type Heard = Arc<Mutex<Vec<Value>>>;

pub(crate) fn listen(f: &Fixture, name: &str) -> Heard {
    let heard: Heard = Arc::default();
    let sink = Arc::clone(&heard);
    f.mocked
        .webview
        .app_handle()
        .listen_any(name, move |event| {
            sink.lock()
                .unwrap()
                .push(serde_json::from_str(event.payload()).unwrap());
        });
    heard
}

pub(crate) fn take(heard: &Heard) -> Vec<Value> {
    std::mem::take(&mut *heard.lock().unwrap())
}

/// Captures with an empty outbox, so each later row is the bulk write's own.
pub(crate) fn captures(f: &Fixture, n: usize) -> Vec<String> {
    let ids = (0..n)
        .map(|i| {
            let answer = f.capture(json!({ "content": format!("bulk capture {i}") }));
            answer["item"]["id"].as_str().unwrap().to_owned()
        })
        .collect();
    f.heard();
    db(f, |conn| conn.execute("DELETE FROM outbox", []).map(drop));
    ids
}

pub(crate) fn db<T: Send + 'static>(
    f: &Fixture,
    read: impl FnOnce(&rusqlite::Connection) -> rusqlite::Result<T> + Send + 'static,
) -> T {
    f.mocked
        .session()
        .current()
        .unwrap()
        .vault
        .db_handle()
        .call_blocking(move |conn| Ok(read(conn).unwrap()))
        .unwrap()
}

pub(crate) fn queued(f: &Fixture, id: &str) -> usize {
    let id = id.to_owned();
    db(f, move |conn| {
        Ok(memry_core::sync::outbox::queued_for(conn, &id).unwrap())
    })
}

pub(crate) fn get(f: &Fixture, id: &str) -> Value {
    f.ok("inbox_get", json!({ "id": id }))
}

#[test]
fn bulk_archive_writes_each_item_reports_the_missing_one_and_announces() {
    let f = opened();
    let archived = listen(&f, InboxArchivedEvent::NAME);
    let ids = captures(&f, 2);

    let answer = f.ok(
        "inbox_bulk_archive",
        json!({ "input": { "itemIds": [ids[0], "missing", ids[1]] } }),
    );
    assert_eq!(
        answer,
        json!({
            "success": false,
            "processedCount": 2,
            "errors": [{ "itemId": "missing", "error": "Item not found" }],
        })
    );
    for id in &ids {
        assert!(get(&f, id)["archivedAt"].is_string(), "{id} not archived");
        assert_eq!(queued(&f, id), 1, "{id} has no outbox row");
    }
    assert_eq!(queued(&f, "missing"), 0);
    let heard = take(&archived);
    assert_eq!(heard, [json!({ "id": ids[0] }), json!({ "id": ids[1] })]);

    let all = f.ok(
        "inbox_bulk_archive",
        json!({ "input": { "itemIds": [ids[0]] } }),
    );
    assert_eq!(
        all,
        json!({ "success": true, "processedCount": 1, "errors": [] })
    );
}

#[test]
fn bulk_archive_and_tag_reject_what_desktops_schema_rejects() {
    let f = opened();
    let ids = captures(&f, 1);
    let many: Vec<String> = (0..101).map(|i| format!("id{i}")).collect();
    for input in [json!({ "itemIds": [] }), json!({ "itemIds": many })] {
        assert!(
            f.invoke("inbox_bulk_archive", json!({ "input": input }))
                .is_err(),
            "{input}"
        );
    }
    let long = "t".repeat(51);
    let tags: Vec<String> = (0..21).map(|i| format!("t{i}")).collect();
    for input in [
        json!({ "itemIds": [ids[0]], "tags": [] }),
        json!({ "itemIds": [ids[0]], "tags": [long] }),
        json!({ "itemIds": [ids[0]], "tags": tags }),
        json!({ "itemIds": [], "tags": ["x"] }),
    ] {
        assert!(
            f.invoke("inbox_bulk_tag", json!({ "input": input }))
                .is_err(),
            "{input}"
        );
    }
    assert!(get(&f, &ids[0])["archivedAt"].is_null());
    assert_eq!(get(&f, &ids[0])["tags"], json!([]));
}

#[test]
fn bulk_snooze_snoozes_each_item_with_its_own_outbox_row_and_event() {
    let f = opened();
    let snoozed = listen(&f, InboxSnoozedEvent::NAME);
    let ids = captures(&f, 2);

    let answer = f.ok(
        "inbox_bulk_snooze",
        json!({ "input": { "itemIds": [ids[0], "missing", ids[1]], "snoozeUntil": LATER, "reason": "later" } }),
    );
    assert_eq!(
        answer,
        json!({
            "success": false,
            "processedCount": 2,
            "errors": [{ "itemId": "missing", "error": "Item not found" }],
        })
    );
    for id in &ids {
        let item = get(&f, id);
        assert_eq!(item["snoozedUntil"], LATER, "{item}");
        assert_eq!(item["snoozeReason"], "later", "{item}");
        assert_eq!(queued(&f, id), 1, "{id} has no outbox row");
    }
    assert_eq!(
        take(&snoozed),
        [
            json!({ "id": ids[0], "snoozeUntil": LATER }),
            json!({ "id": ids[1], "snoozeUntil": LATER }),
        ]
    );
}

#[test]
fn bulk_snooze_refuses_as_desktop_does_and_writes_nothing() {
    let f = opened();
    let snoozed = listen(&f, InboxSnoozedEvent::NAME);
    let ids = captures(&f, 1);
    let refused = |error: &str, item: &str| json!({ "success": false, "processedCount": 0, "errors": [{ "itemId": item, "error": error }] });

    assert_eq!(
        f.ok("inbox_bulk_snooze", json!({ "input": null })),
        refused("Invalid input", "")
    );
    for input in [
        json!({ "snoozeUntil": LATER }),
        json!({ "itemIds": [], "snoozeUntil": LATER }),
    ] {
        assert_eq!(
            f.ok("inbox_bulk_snooze", json!({ "input": input })),
            refused("itemIds array is required", "")
        );
    }
    for input in [
        json!({ "itemIds": [ids[0]] }),
        json!({ "itemIds": [ids[0]], "snoozeUntil": "" }),
    ] {
        assert_eq!(
            f.ok("inbox_bulk_snooze", json!({ "input": input })),
            refused("snoozeUntil is required", "")
        );
    }
    assert_eq!(
        f.ok(
            "inbox_bulk_snooze",
            json!({ "input": { "itemIds": [ids[0]], "snoozeUntil": "next week" } })
        ),
        refused("Invalid snooze date format", &ids[0])
    );
    assert_eq!(
        f.ok(
            "inbox_bulk_snooze",
            json!({ "input": { "itemIds": [ids[0]], "snoozeUntil": "2001-01-01T00:00:00.000Z" } })
        ),
        refused("Snooze time must be in the future", &ids[0])
    );
    assert!(get(&f, &ids[0])["snoozedUntil"].is_null());
    assert_eq!(queued(&f, &ids[0]), 0);
    assert!(take(&snoozed).is_empty());
}

/// The instant is stored in UTC to the millisecond; `inbox:snoozed` carries it as sent.
#[test]
fn bulk_snooze_stores_the_instant_in_utc_and_announces_it_as_sent() {
    let f = opened();
    let snoozed = listen(&f, InboxSnoozedEvent::NAME);
    let ids = captures(&f, 1);
    let sent = "2999-01-01T03:00:00.5+03:00";

    let answer = f.ok(
        "inbox_bulk_snooze",
        json!({ "input": { "itemIds": [ids[0]], "snoozeUntil": sent } }),
    );
    assert_eq!(
        answer,
        json!({ "success": true, "processedCount": 1, "errors": [] })
    );
    assert_eq!(
        take(&snoozed),
        [json!({ "id": ids[0], "snoozeUntil": sent })]
    );
    assert_eq!(get(&f, &ids[0])["snoozedUntil"], "2999-01-01T00:00:00.500Z");
}

/// With no vault open, desktop's snooze and archive loops catch `requireDatabase`'s throw per
/// item, after the input checks; bulk tag calls it outside its catch, so that call rejects.
#[test]
fn with_no_vault_bulk_snooze_and_archive_refuse_each_id_and_bulk_tag_rejects() {
    let f = opened();
    f.mocked.session().close();
    let no_vault = "No vault is open. Please open a vault first.";
    let each = json!({
        "success": false,
        "processedCount": 0,
        "errors": [
            { "itemId": "a", "error": no_vault },
            { "itemId": "b", "error": no_vault },
        ],
    });

    assert_eq!(
        f.ok(
            "inbox_bulk_snooze",
            json!({ "input": { "itemIds": ["a", "b"], "snoozeUntil": "next week" } })
        ),
        each
    );
    assert_eq!(
        f.ok(
            "inbox_bulk_archive",
            json!({ "input": { "itemIds": ["a", "b"] } })
        ),
        each
    );
    assert_eq!(
        f.ok(
            "inbox_bulk_snooze",
            json!({ "input": { "itemIds": ["a"] } })
        ),
        json!({
            "success": false,
            "processedCount": 0,
            "errors": [{ "itemId": "", "error": "snoozeUntil is required" }],
        })
    );
    assert!(
        f.invoke("inbox_bulk_archive", json!({ "input": { "itemIds": [] } }))
            .is_err()
    );
    assert!(
        f.invoke(
            "inbox_bulk_tag",
            json!({ "input": { "itemIds": ["a"], "tags": ["x"] } })
        )
        .is_err()
    );
}

fn tags_of(f: &Fixture, id: &str) -> Vec<String> {
    let mut tags: Vec<String> = serde_json::from_value(get(f, id)["tags"].clone()).unwrap();
    tags.sort();
    tags
}

#[test]
fn bulk_tag_adds_each_tag_once_and_announces_only_written_items() {
    let f = opened();
    let updated = listen(&f, InboxUpdatedEvent::NAME);
    let ids = captures(&f, 2);
    f.ok(
        "inbox_add_tag",
        json!({ "itemId": ids[0], "tag": "Research" }),
    );

    let answer = f.ok(
        "inbox_bulk_tag",
        json!({ "input": { "itemIds": [ids[0], "missing", ids[1]], "tags": ["research", " idea ", "  "] } }),
    );
    assert_eq!(
        answer,
        json!({
            "success": false,
            "processedCount": 2,
            "errors": [{ "itemId": "missing", "error": "Item not found" }],
        })
    );
    assert_eq!(tags_of(&f, &ids[0]), ["Research", "idea"]);
    assert_eq!(tags_of(&f, &ids[1]), ["idea", "research"]);
    // Tags are device-local: nothing to push.
    assert_eq!(queued(&f, &ids[0]), 0);
    // The refused id is not announced: Electron's `batch.ts` announces it with tags never written.
    let tags = json!(["research", " idea ", "  "]);
    assert_eq!(
        take(&updated),
        [ids[0].as_str(), ids[1].as_str()]
            .map(|id| json!({ "id": id, "changes": { "tags": tags } }))
    );
}

#[test]
fn bulk_writes_request_a_push() {
    let f = opened();
    let ids = captures(&f, 2);
    let passes = counted_sync(&f);
    wait_until("the start pass never ran", || {
        passes.load(Ordering::SeqCst) >= 1
    });
    // Tags are device-local: a bulk tag asks for no push. A requested push runs at once, as the
    // snooze and archive below show, so one would have run within the second.
    let before = passes.load(Ordering::SeqCst);
    assert_eq!(
        f.ok(
            "inbox_bulk_tag",
            json!({ "input": { "itemIds": [ids[0]], "tags": ["x"] } })
        )["success"],
        true
    );
    std::thread::sleep(Duration::from_secs(1));
    assert_eq!(
        passes.load(Ordering::SeqCst),
        before,
        "bulk tag requested a push"
    );
    for (cmd, input) in [
        (
            "inbox_bulk_snooze",
            json!({ "itemIds": [ids[0]], "snoozeUntil": LATER }),
        ),
        ("inbox_bulk_archive", json!({ "itemIds": [ids[1]] })),
    ] {
        let before = passes.load(Ordering::SeqCst);
        assert_eq!(f.ok(cmd, json!({ "input": input }))["success"], true);
        wait_until(&format!("{cmd} requested no push"), || {
            passes.load(Ordering::SeqCst) > before
        });
    }
}
