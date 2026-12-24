//! The calendar effects of a task write and a native event write, through the IPC a renderer
//! calls over a real vault: Electron's `publishTaskChanged` / `publishTaskRemoved`
//! (`tasks/runtime-effects.ts:6-20`) send one `calendar:changed` for the task's projection and
//! schedule the provider push, and `syncCalendarEventCreate` / `Update` / `Delete`
//! (`calendar/runtime-effects.ts:8-22`) schedule it for a native event. The core queued each
//! row in the write's own transaction; the Google runner polling the vault pushes it at once,
//! and with no runner polling (no account connected here) the row waits for the next pass. The
//! agent's task tools share Electron's publisher (`agent/mcp/tools/handles-adapter.ts:107`
//! `createTasksPublisher`), so their writes send the same effects.

use std::net::{SocketAddr, TcpListener};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use memry_desktop::calendar::service::CalendarService;
use memry_desktop::registry::AppConfig;
use memry_desktop::settings::SettingsService;
use memry_desktop::vault::device::Device;
use memry_tauri::events::CalendarChangedEvent;
use serde_json::{Value, json};
use tauri::Manager;
use tauri_specta::Event;

use crate::agent_task_tools::tasks;
use crate::agent_tools::{chat, heard, write};
use crate::inbox::{Fixture, opened};
use crate::inbox_batch::{Heard, listen, take};
use crate::inbox_calendar::{polling_google, polling_google_at, until};
use crate::support::Mocked;

fn task_projection(id: &str) -> Value {
    json!({ "entityType": "projection", "id": format!("task:{id}") })
}

/// The fixture with the inbox project a vault's open seeds (`tasks/defaults.rs`).
fn with_inbox_project() -> Fixture {
    let f = opened();
    db(&f.mocked, |conn| {
        memry_core::domain::projects::ensure_inbox(conn, 0).unwrap();
        Ok(())
    });
    f
}

fn db<T: Send + 'static>(
    f: &Mocked,
    read: impl FnOnce(&rusqlite::Connection) -> rusqlite::Result<T> + Send + 'static,
) -> T {
    let open = f.session().current().unwrap();
    open.vault
        .db_handle()
        .call_blocking(move |conn| Ok(read(conn).unwrap()))
        .unwrap()
}

fn clear_push_queue(f: &Mocked) {
    db(f, |conn| {
        conn.execute("DELETE FROM calendar_push_queue", [])
            .map(drop)
    });
}

/// The `attempts` of the queued push row of `(source_type, source_id)`, if one is queued.
fn queued(f: &Mocked, source_type: &'static str, source_id: &str) -> Option<i64> {
    let source_id = source_id.to_owned();
    db(f, move |conn| {
        let mut rows = conn.prepare(
            "SELECT attempts FROM calendar_push_queue WHERE source_type = ?1 AND source_id = ?2",
        )?;
        let attempts = rows
            .query_map([source_type, source_id.as_str()], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<i64>>>()?;
        Ok(attempts.first().copied())
    })
}

fn create_task(f: &Fixture, due: &str) -> String {
    let answer = f.ok(
        "tasks_create",
        json!({ "input": { "projectId": "inbox", "title": "Call the dentist", "dueDate": due } }),
    );
    assert_eq!(answer["success"], true, "{answer}");
    answer["task"]["id"].as_str().unwrap().to_owned()
}

/// `write` sends exactly one `calendar:changed` for `id`'s projection and leaves its push queued.
fn one_projection(f: &Fixture, heard: &Heard, id: &str, write: impl FnOnce(&Fixture) -> Value) {
    clear_push_queue(&f.mocked);
    take(heard);
    let answer = write(f);
    assert_eq!(answer["success"], true, "{answer}");
    assert_eq!(take(heard), [task_projection(id)], "{answer}");
    assert_eq!(queued(&f.mocked, "task", id), Some(0), "{answer}");
}

#[test]
fn creating_rescheduling_and_deleting_a_dated_task_each_send_one_projection_change() {
    let f = with_inbox_project();
    let heard = listen(&f, CalendarChangedEvent::NAME);

    let id = create_task(&f, "2026-10-05");
    assert_eq!(take(&heard), [task_projection(&id)]);
    assert_eq!(queued(&f.mocked, "task", &id), Some(0));

    one_projection(&f, &heard, &id, |f| {
        f.ok(
            "tasks_update",
            json!({ "input": { "id": id, "dueDate": "2026-10-07" } }),
        )
    });
    one_projection(&f, &heard, &id, |f| {
        f.ok("tasks_complete", json!({ "input": { "id": id } }))
    });
    one_projection(&f, &heard, &id, |f| {
        f.ok("tasks_delete", json!({ "id": id }))
    });
}

#[test]
fn a_task_write_asks_the_polling_google_runner_to_push() {
    let f = with_inbox_project();
    let runner = polling_google(&f);
    clear_push_queue(&f.mocked);

    let id = create_task(&f, "2026-10-05");
    // The runner's next tick is an hour away: only the write's push request sends now, and the
    // unreachable Google marks the row's attempt.
    until(|| queued(&f.mocked, "task", &id).is_some_and(|attempts| attempts > 0));
    assert!(runner.stop(Duration::from_secs(5)));
}

/// A fake Google that counts the connections made to it and closes each at once.
fn counted_google() -> (SocketAddr, Arc<AtomicUsize>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let requests = Arc::new(AtomicUsize::new(0));
    let count = requests.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            count.fetch_add(1, Ordering::SeqCst);
            drop(stream);
        }
    });
    (address, requests)
}

#[test]
fn with_no_google_runner_polling_here_a_task_write_sends_no_request_and_stays_queued() {
    let f = with_inbox_project();
    let (google, requests) = counted_google();
    let runner = polling_google_at(&f.mocked, google);
    assert!(runner.stop(Duration::from_secs(5)));
    clear_push_queue(&f.mocked);
    let before = requests.load(Ordering::SeqCst);

    let id = create_task(&f, "2026-10-05");
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(requests.load(Ordering::SeqCst), before);
    assert_eq!(queued(&f.mocked, "task", &id), Some(0));
}

#[test]
fn an_agent_task_write_sends_its_projection_and_asks_the_polling_google_runner_to_push() {
    let chat = chat();
    tasks(&chat);
    let runner = polling_google_at(&chat.mocked, unreachable());
    let heard = heard(&chat, CalendarChangedEvent::NAME);
    clear_push_queue(&chat.mocked);
    let conversation = chat.create();

    let task = write(
        &chat,
        &conversation,
        "vault_create_task",
        json!({ "title": "Call Ana", "due": "2030-05-01" }),
    );
    let id = task["id"].as_str().unwrap().to_owned();
    until(|| queued(&chat.mocked, "task", &id).is_some_and(|attempts| attempts > 0));
    assert_eq!(*heard.lock().unwrap(), [task_projection(&id)]);
    assert!(runner.stop(Duration::from_secs(5)));
}

/// An address nothing listens on: each request to it is refused at once.
fn unreachable() -> SocketAddr {
    TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
}

/// The native calendar commands' service, over the fixture's device key.
fn with_calendar(f: &Fixture) {
    let app = f.mocked.webview.app_handle();
    let config = Arc::new(AppConfig::load(f.mocked.vault.join("memry-config.json")));
    let store = f.mocked.store.clone();
    app.manage(Arc::new(CalendarService::new(
        Device::Store(store.clone()),
        SettingsService::new(store, config),
    )));
}

#[test]
fn a_native_event_write_asks_the_polling_google_runner_to_push() {
    let f = with_inbox_project();
    with_calendar(&f);
    let runner = polling_google(&f);
    // Sent and refused by the unreachable Google, or planned `none` and dropped (a delete of an
    // event Google never had): either way the runner took the row before its hourly tick.
    let pushed = |id: &str| queued(&f.mocked, "event", id).is_none_or(|attempts| attempts > 0);

    clear_push_queue(&f.mocked);
    let created = f.ok(
        "calendar_create_event",
        json!({ "input": {
            "title": "Design review", "startAt": "2026-09-29T09:00:00.000Z",
            "endAt": "2026-09-29T10:00:00.000Z", "timezone": "UTC"
        }}),
    );
    assert_eq!(created["success"], true, "{created}");
    let id = created["event"]["id"].as_str().unwrap().to_owned();
    until(|| pushed(&id));

    clear_push_queue(&f.mocked);
    let updated = f.ok(
        "calendar_update_event",
        json!({ "input": { "id": id, "title": "Design sync" } }),
    );
    assert_eq!(updated["success"], true, "{updated}");
    until(|| pushed(&id));

    clear_push_queue(&f.mocked);
    let deleted = f.ok("calendar_delete_event", json!({ "id": id }));
    assert_eq!(deleted["success"], true, "{deleted}");
    until(|| pushed(&id));
    assert!(runner.stop(Duration::from_secs(5)));
}
