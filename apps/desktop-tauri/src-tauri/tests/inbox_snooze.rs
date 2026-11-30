//! The inbox snooze commands through the IPC a renderer calls, over a real vault (Electron's
//! `inbox:snooze`, `inbox:unsnooze`, `inbox:getSnoozed` in `ipc/inbox-handlers.ts` and
//! `inbox/snooze.ts`): a snooze hides the capture from the list, lists it as snoozed, queues it
//! and sends `inbox:snoozed`; an unsnooze brings it back without an event; and the resurface pass
//! sends `inbox:snooze-due` once for a snooze that came due, also after a restart.

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use memry_core::domain::inbox::write;
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::session::{OpenSource, Session};
use memry_desktop::shell::inbox_review::{InboxReview, ReviewNotice, ReviewOutlet, SnoozeDueItem};
use memry_tauri::events::{InboxSnoozeDueEvent, InboxSnoozedEvent, InboxUpdatedEvent};
use serde_json::{Value, json};
use tauri::test::MockRuntime;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;

use crate::inbox::{Fixture, opened};
use crate::inbox_batch::{captures, db, get, listen, queued, take};

const LATER: &str = "2999-01-01T00:00:00.000Z";
const SOONER: &str = "2998-06-01T12:30:00.000Z";
const HOUR: i64 = 60 * 60 * 1000;

/// The app's outlet for the resurface pass: the shell's `snooze_due`, nothing else.
struct Outlet(AppHandle<MockRuntime>);

impl ReviewOutlet for Outlet {
    fn locale(&self) -> String {
        "en".to_owned()
    }
    fn supported(&self) -> bool {
        false
    }
    fn show(&self, _: ReviewNotice) {}
    fn due(&self, _: i64) {}
    fn snooze_due(&self, items: Vec<SnoozeDueItem>) {
        memry_tauri::shell::inbox_review::snooze_due(&self.0, items);
    }
}

/// The scheduler's pass as the app builds it at launch.
pub(crate) fn review(f: &Fixture) -> InboxReview {
    let app = f.mocked.webview.app_handle().clone();
    let session = app.state::<Session>().inner().clone();
    let store = app.state::<Arc<DeviceIdentityStore>>().inner().clone();
    InboxReview::new(session, store, Arc::new(Outlet(app)))
}

fn now_ms() -> i64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    i64::try_from(since.as_millis()).unwrap()
}

/// A snooze that came due a minute ago, as one set the day before (or by a peer) is.
pub(crate) fn come_due(f: &Fixture, id: &str) {
    let id = id.to_owned();
    let until = now_ms() - 60_000;
    db(f, move |conn| {
        write::snooze(conn, &id, until, None, "this-device", until - HOUR).unwrap();
        Ok(())
    });
}

fn snooze(f: &Fixture, id: &str, until: &str) -> Value {
    f.ok(
        "inbox_snooze",
        json!({ "input": { "itemId": id, "snoozeUntil": until, "reason": "later" } }),
    )
}

fn listed(f: &Fixture, include_snoozed: bool) -> Vec<String> {
    f.list(json!({ "includeSnoozed": include_snoozed }))["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].as_str().unwrap().to_owned())
        .collect()
}

fn snoozed_ids(f: &Fixture) -> Vec<String> {
    f.ok("inbox_get_snoozed", json!({}))
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn a_snooze_hides_the_capture_lists_it_soonest_first_queues_it_and_announces() {
    let f = opened();
    let snoozed = listen(&f, InboxSnoozedEvent::NAME);
    let ids = captures(&f, 3);

    let answer = snooze(&f, &ids[0], LATER);
    assert_eq!(answer["success"], true, "{answer}");
    assert_eq!(answer["item"]["id"], ids[0].as_str());
    assert_eq!(answer["item"]["snoozedUntil"], LATER);
    assert!(answer.get("error").is_none());
    snooze(&f, &ids[1], SOONER);

    assert_eq!(listed(&f, false), [ids[2].clone()]);
    assert_eq!(listed(&f, true).len(), 3);
    assert_eq!(snoozed_ids(&f), [ids[1].clone(), ids[0].clone()]);
    let rows = f.ok("inbox_get_snoozed", json!({}));
    assert_eq!(
        rows[1],
        json!({
            "id": ids[0],
            "type": "note",
            "title": get(&f, &ids[0])["title"],
            "content": "bulk capture 0",
            "createdAt": get(&f, &ids[0])["createdAt"],
            "snoozedUntil": LATER,
            "snoozeReason": "later",
            "thumbnailUrl": null,
            "sourceUrl": null,
            "tags": [],
        })
    );
    assert_eq!(queued(&f, &ids[0]), 1);
    assert_eq!(queued(&f, &ids[2]), 0);
    assert_eq!(
        take(&snoozed),
        [
            json!({ "id": ids[0], "snoozeUntil": LATER }),
            json!({ "id": ids[1], "snoozeUntil": SOONER }),
        ]
    );
}

#[test]
fn snooze_and_unsnooze_refuse_as_desktop_does_and_write_nothing() {
    let f = opened();
    let snoozed = listen(&f, InboxSnoozedEvent::NAME);
    let ids = captures(&f, 1);
    let refused = |answer: Value, error: &str| {
        assert_eq!(
            answer,
            json!({ "success": false, "item": null, "error": error })
        );
    };

    for input in [
        json!({}),
        json!({ "itemId": ids[0] }),
        json!({ "itemId": "", "snoozeUntil": LATER }),
        json!({ "itemId": ids[0], "snoozeUntil": "" }),
    ] {
        refused(
            f.ok("inbox_snooze", json!({ "input": input })),
            "itemId and snoozeUntil are required",
        );
    }
    refused(
        snooze(&f, &ids[0], "next tuesday"),
        "Invalid snooze date format",
    );
    refused(
        snooze(&f, &ids[0], "2000-01-01T00:00:00.000Z"),
        "Snooze time must be in the future",
    );
    refused(snooze(&f, "missing", LATER), "Item not found");
    refused(
        f.ok("inbox_unsnooze", json!({ "itemId": ids[0] })),
        "Item is not snoozed",
    );
    refused(
        f.ok("inbox_unsnooze", json!({ "itemId": "missing" })),
        "Item not found",
    );
    refused(
        f.ok("inbox_unsnooze", json!({ "itemId": "" })),
        "itemId is required",
    );

    assert!(get(&f, &ids[0])["snoozedUntil"].is_null());
    assert_eq!(queued(&f, &ids[0]), 0);
    assert!(take(&snoozed).is_empty());
}

#[test]
fn an_unsnooze_brings_the_capture_back_and_queues_it_without_an_event() {
    let f = opened();
    let ids = captures(&f, 1);
    snooze(&f, &ids[0], LATER);
    db(&f, |conn| conn.execute("DELETE FROM outbox", []).map(drop));
    let snoozed = listen(&f, InboxSnoozedEvent::NAME);
    let updated = listen(&f, InboxUpdatedEvent::NAME);

    let answer = f.ok("inbox_unsnooze", json!({ "itemId": ids[0] }));
    assert_eq!(answer["success"], true, "{answer}");
    assert!(answer["item"]["snoozedUntil"].is_null());
    assert!(answer["item"]["snoozeReason"].is_null());

    let item = get(&f, &ids[0]);
    assert!(item["snoozedUntil"].is_null() && item["snoozeReason"].is_null());
    assert_eq!(listed(&f, false), [ids[0].clone()]);
    assert!(snoozed_ids(&f).is_empty());
    assert_eq!(queued(&f, &ids[0]), 1);
    assert!(take(&snoozed).is_empty());
    assert!(take(&updated).is_empty());
}

#[test]
fn a_snooze_that_came_due_resurfaces_with_one_snooze_due_event() {
    let f = opened();
    let due = listen(&f, InboxSnoozeDueEvent::NAME);
    let ids = captures(&f, 2);
    snooze(&f, &ids[0], LATER);
    snooze(&f, &ids[1], LATER);
    come_due(&f, &ids[0]);
    // Desktop lists a past-due snooze until the pass clears it.
    assert_eq!(snoozed_ids(&f), [ids[0].clone(), ids[1].clone()]);
    db(&f, |conn| conn.execute("DELETE FROM outbox", []).map(drop));

    let review = review(&f);
    assert_eq!(review.resurface(), 1);
    let heard = take(&due);
    assert_eq!(heard.len(), 1, "{heard:?}");
    assert_eq!(heard[0]["count"], 1);
    assert_eq!(heard[0]["items"][0]["id"], ids[0].as_str());
    assert_eq!(heard[0]["items"][0]["isStale"], false);

    assert_eq!(review.resurface(), 0, "nothing is due twice");
    assert!(take(&due).is_empty());
    assert_eq!(listed(&f, false), [ids[0].clone()]);
    assert_eq!(snoozed_ids(&f), [ids[1].clone()]);
    assert!(get(&f, &ids[0])["snoozedUntil"].is_null());
    assert_eq!(queued(&f, &ids[0]), 1, "the cleared snooze syncs");
}

#[test]
fn a_snooze_that_came_due_while_the_app_was_closed_resurfaces_once_at_the_next_launch() {
    let f = opened();
    let due = listen(&f, InboxSnoozeDueEvent::NAME);
    let ids = captures(&f, 1);
    snooze(&f, &ids[0], LATER);
    come_due(&f, &ids[0]);

    let session = f.mocked.session().inner().clone();
    session.close();
    session.open(&f.mocked.vault, OpenSource::Select).unwrap();

    let review = review(&f);
    assert_eq!(review.resurface(), 1, "the launch's first pass");
    assert_eq!(review.resurface(), 0);
    let heard = take(&due);
    assert_eq!(heard.len(), 1, "{heard:?}");
    assert_eq!(heard[0]["items"][0]["id"], ids[0].as_str());
    assert_eq!(listed(&f, false), [ids[0].clone()]);
    assert!(snoozed_ids(&f).is_empty());
}
