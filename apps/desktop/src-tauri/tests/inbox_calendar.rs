//! The calendar effects of an inbox write (Electron's `syncInboxCreate` / `syncInboxUpdate` /
//! `syncInboxDelete`, `inbox/runtime-effects.ts:14-15,22-23,29-30`), through the IPC a renderer
//! calls over a real vault and the job runner's notices: each capture and each write desktop
//! syncs sends one `calendar:changed` for the capture's projection and leaves its `inbox_snooze`
//! source queued for the Google push; a device-local or refused write sends none, and the Google
//! runner polling the vault pushes that queue at once. What the push sends is covered in
//! memry-desktop's `calendar_google_sync.rs`; which job writes carry the effects in its
//! `inbox_jobs.rs`.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use memry_core::api::calendar_provider_sync::CalendarGoogleCalendar;
use memry_desktop::calendar_providers::credentials::ProviderCredentials;
use memry_desktop::calendar_providers::google::auth::{GoogleAuth, GoogleClientConfig};
use memry_desktop::calendar_providers::google_accounts::GoogleAccounts;
use memry_desktop::calendar_providers::google_sync::{GoogleRunner, GoogleSync};
use memry_desktop::seams::secure_store::GenericSecrets;
use memry_desktop::services::inbox_jobs::{InboxJobNotice, ItemChanges};
use memry_tauri::events::CalendarChangedEvent;
use serde_json::{Value, json};
use tauri::Manager;
use tauri_specta::Event;

use crate::inbox::Fixture;
use crate::inbox::opened;
use crate::inbox_batch::{Heard, captures, db, listen, take};
use crate::inbox_capture_voice::{WAV, capture as capture_voice, with_jobs};
use crate::inbox_snooze::{come_due, review};
use crate::support::Mocked;
use crate::sync_account::{EMAIL, GOOGLE_SERVICE, Secrets};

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
    // The new task's projection too (`inbox/filing.ts:967` `publishTaskChanged`).
    clear_push_queue(&f);
    take(&heard);
    let converted = f.ok("inbox_convert_to_task", json!({ "itemId": b }));
    let task = converted["taskId"].as_str().unwrap();
    let task_projection = json!({ "entityType": "projection", "id": format!("task:{task}") });
    assert_eq!(
        take(&heard),
        [projection(b), task_projection],
        "{converted}"
    );
    assert_eq!(push_queued(&f), [("inbox_snooze".to_owned(), b.to_owned())]);
    effects(&f, &heard, &[b], |f| {
        f.ok("inbox_undo_file", json!({ "id": b }))
    });
    effects(&f, &heard, &[b], |f| {
        f.ok("inbox_delete_permanent", json!({ "id": b }))
    });
}

/// The capture's own `inbox_snooze` push row, if still queued.
fn queued_for(f: &Fixture, id: &str) -> bool {
    push_queued(f).iter().any(|(_, source)| source == id)
}

#[test]
fn each_capture_sends_calendar_changed_once_and_queues_its_google_push() {
    let f = opened();
    let heard = listen(&f, CalendarChangedEvent::NAME);
    clear_push_queue(&f);

    // `emitCapturedAndSync` -> `syncInboxCreate` (`inbox/domain.ts:224`), for every capture kind.
    let text = f.capture(json!({ "content": "Pick up the cable before Friday, please" }));
    let text = text["item"]["id"].as_str().unwrap().to_owned();
    assert_eq!(take(&heard), [projection(&text)]);
    let link = f.ok(
        "inbox_capture_link",
        json!({ "input": { "url": "https://example.com/blog/post" } }),
    );
    let link = link["item"]["id"].as_str().unwrap().to_owned();
    assert_eq!(take(&heard), [projection(&link)]);
    let mut both = vec![
        ("inbox_snooze".to_owned(), text.clone()),
        ("inbox_snooze".to_owned(), link),
    ];
    both.sort();
    assert_eq!(push_queued(&f), both);

    // A duplicate answered without a write is no capture.
    let again = f.capture(json!({ "content": "Pick up the cable before Friday, please" }));
    assert_eq!(again["duplicate"], true, "{again}");
    assert!(take(&heard).is_empty());
}

#[test]
fn a_capture_asks_the_polling_google_runner_to_push() {
    let f = opened();
    let runner = polling_google(&f);
    clear_push_queue(&f);

    let id = f.capture(json!({ "content": "Pick up the cable before Friday, please" }));
    let id = id["item"]["id"].as_str().unwrap().to_owned();
    // The runner's next tick is an hour away: only the capture's push request drains its row (a
    // capture no snooze routes to Google plans `none`, so it leaves the queue unsent).
    until(|| !queued_for(&f, &id));
    assert!(runner.stop(Duration::from_secs(5)));
}

#[test]
fn a_voice_capture_sends_no_calendar_changed_and_asks_no_google_push() {
    let f = with_jobs();
    let heard = listen(&f, CalendarChangedEvent::NAME);
    let runner = polling_google(&f);
    clear_push_queue(&f);

    // `captureVoice` (`capture.ts:314-319`) sends `inbox:captured` but never `syncInboxCreate`:
    // the memo's effects wait for its attachment upload (`attachment-sync.ts:153`).
    let voice = capture_voice(&f, WAV, json!({ "duration": 3, "format": "wav" })).unwrap();
    assert_eq!(voice["success"], true, "{voice}");
    let id = voice["item"]["id"].as_str().unwrap().to_owned();
    assert_eq!(f.heard().last().unwrap()["item"]["id"], id.as_str());
    assert!(take(&heard).is_empty());
    // The core queues the memo's row; with no push request the hourly runner leaves it there.
    assert!(queued_for(&f, &id));
    std::thread::sleep(Duration::from_millis(500));
    assert!(runner.is_idle() && queued_for(&f, &id));
    assert!(runner.stop(Duration::from_secs(5)));
}

fn updated(id: &str, calendar: bool) -> InboxJobNotice {
    InboxJobNotice::Updated {
        item_id: id.to_owned(),
        changes: ItemChanges::default(),
        calendar,
    }
}

#[test]
fn a_job_write_with_sync_inbox_update_sends_calendar_changed_and_its_google_push() {
    let f = opened();
    let ids = captures(&f, 1);
    let id = ids[0].as_str();
    let runner = polling_google(&f);
    let heard = listen(&f, CalendarChangedEvent::NAME);
    let app = f.mocked.webview.app_handle().clone();
    clear_push_queue(&f);

    // The article's enrichment and the job's other notices carry no calendar effects.
    memry_tauri::shell::inbox_jobs::send(&app, updated(id, false));
    memry_tauri::shell::inbox_jobs::send(
        &app,
        InboxJobNotice::ProcessingError {
            item_id: id.to_owned(),
            operation: "metadata",
            error: "HTTP 500".to_owned(),
        },
    );
    assert!(take(&heard).is_empty());

    // The metadata job's preview or last failure (`jobs.ts:268,309`): its write queued the
    // capture's push row, and the notice drains it now.
    let queued = id.to_owned();
    db(&f, move |conn| {
        conn.execute(
            "INSERT INTO calendar_push_queue (source_type, source_id, queued_at)
             VALUES ('inbox_snooze', ?1, 1)",
            [queued],
        )
        .map(drop)
    });
    memry_tauri::shell::inbox_jobs::send(&app, updated(id, true));
    assert_eq!(take(&heard), [projection(id)]);
    until(|| !queued_for(&f, id));
    assert!(runner.stop(Duration::from_secs(5)));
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

/// A Google runner polling the fixture's vault, past its first pass, with an account connected
/// here, the primary calendar as the write target and Google unreachable (each request is
/// refused at once): the push queue shows what it sent.
pub(crate) fn polling_google(f: &Fixture) -> Arc<GoogleRunner> {
    let unreachable = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    polling_google_at(&f.mocked, unreachable)
}

/// [`polling_google`] over `mocked`, with Google's hosts resolved to `google`.
pub(crate) fn polling_google_at(mocked: &Mocked, google: SocketAddr) -> Arc<GoogleRunner> {
    let secrets = Arc::new(Secrets::default());
    for token in ["access-token", "refresh-token"] {
        let key = format!("{token}-{EMAIL}");
        secrets.set_secret(GOOGLE_SERVICE, &key, b"t").unwrap();
    }
    let client = memry_desktop::http::builder()
        .no_proxy()
        .resolve("www.googleapis.com", google)
        .resolve("oauth2.googleapis.com", google)
        .build()
        .unwrap();
    let auth = GoogleAuth::new(
        GoogleClientConfig {
            client_id: Some("cid.apps.googleusercontent.com".into()),
            client_secret: None,
        },
        client,
        Arc::new(ProviderCredentials::new(secrets, None)),
    );
    let session = mocked.session().inner().clone();
    let open = session.current().unwrap();
    let calendar = open.vault.calendar(mocked.store.clone()).unwrap();
    calendar
        .set_setting(
            "calendar.defaultWriteTarget".into(),
            json!({ "provider": "google", "remoteCalendarId": EMAIL }).to_string(),
        )
        .unwrap();
    calendar
        .google_connect(
            EMAIL.into(),
            None,
            CalendarGoogleCalendar {
                id: EMAIL.into(),
                title: "Mine".into(),
                timezone: None,
                color: None,
                is_primary: true,
                access_role: None,
            },
            Vec::new(),
            "UTC".into(),
        )
        .unwrap();
    let accounts = Arc::new(GoogleAccounts::new(auth, mocked.store.clone()));
    let runner = GoogleRunner::new(
        GoogleSync::new(accounts, Arc::new(|_| {})),
        session,
        tauri::async_runtime::handle().inner().clone(),
        Duration::from_secs(3600),
    );
    mocked.webview.manage(runner.clone());
    runner.start(&open);
    until(|| runner.is_idle());
    runner
}

pub(crate) fn until(mut done: impl FnMut() -> bool) {
    for _ in 0..400 {
        if done() {
            return;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    panic!("the Google runner never got there");
}

#[test]
fn an_inbox_write_asks_the_polling_google_runner_to_push() {
    let f = opened();
    let ids = captures(&f, 1);
    let runner = polling_google(&f);
    clear_push_queue(&f);

    f.ok(
        "inbox_snooze",
        json!({ "input": { "itemId": ids[0], "snoozeUntil": LATER } }),
    );
    // The runner's next tick is an hour away: only the write's push request sends now, and the
    // unreachable Google marks the row's attempt.
    until(|| {
        db(&f, |conn| {
            conn.query_row(
                "SELECT attempts FROM calendar_push_queue WHERE source_type = 'inbox_snooze'",
                [],
                |row| row.get::<_, i64>(0),
            )
        }) > 0
    });
    assert!(runner.stop(Duration::from_secs(5)));
}
