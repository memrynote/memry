//! Converting captures through the IPC a renderer calls, over a real vault (Electron's
//! `inbox:convertToNote`, `-Task`, `-Event` and `-Reminder`, `inbox/filing.ts:825-1122`): the
//! target carries the capture's title and text, and the capture is filed to it. A failure after
//! the target is written leaves the capture unfiled with its text and no target, so converting
//! it again makes exactly one (Low n37).

use std::path::PathBuf;

use memry_tauri::events::{
    CalendarChangedEvent, InboxFiledEvent, ReminderCreatedEvent, TaskCreatedEvent,
};
use serde_json::{Value, json};
use tauri_specta::Event;

use crate::inbox::{Fixture, opened};
use crate::inbox_batch::{db, get, listen, queued, take};

const CRASH_FILED: &str =
    "CREATE TRIGGER crash_mid_convert BEFORE UPDATE OF filed_at ON inbox_items
  WHEN NEW.filed_at IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'crash between steps'); END";

fn vault(f: &Fixture) -> PathBuf {
    f.mocked.session().current().unwrap().path.clone()
}

fn capture(f: &Fixture, content: &str, title: &str) -> String {
    let answer = f.capture(json!({ "content": content, "title": title, "tags": ["errand"] }));
    db(f, |conn| conn.execute("DELETE FROM outbox", []).map(drop));
    answer["item"]["id"].as_str().unwrap().to_owned()
}

/// The inbox project a vault's open seeds (`tasks/defaults.rs`).
fn seed_inbox_project(f: &Fixture) {
    db(f, |conn| {
        memry_core::domain::projects::ensure_inbox(conn, 0).unwrap();
        Ok(())
    });
}

fn crash_on_filing(f: &Fixture) {
    db(f, |conn| conn.execute(CRASH_FILED, []).map(drop));
}

fn recover(f: &Fixture) {
    db(f, |conn| {
        conn.execute("DROP TRIGGER crash_mid_convert", []).map(drop)
    });
}

fn count(f: &Fixture, sql: &'static str, arg: &str) -> i64 {
    let arg = arg.to_owned();
    db(f, move |conn| conn.query_row(sql, [arg], |row| row.get(0)))
}

fn outbox_rows(f: &Fixture) -> i64 {
    db(f, |conn| {
        conn.query_row("SELECT COUNT(*) FROM outbox", [], |row| row.get(0))
    })
}

fn md_files(f: &Fixture) -> Vec<PathBuf> {
    fn walk(dir: &std::path::Path, out: &mut Vec<PathBuf>) {
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            let name = entry.file_name();
            if name.to_string_lossy().starts_with('.') {
                continue;
            }
            if path.is_dir() {
                walk(&path, out);
            } else if path.extension().is_some_and(|ext| ext == "md") {
                out.push(path);
            }
        }
    }
    let mut out = Vec::new();
    walk(&vault(f), &mut out);
    out
}

fn assert_unfiled_with_text(f: &Fixture, id: &str, content: &str) {
    let item = get(f, id);
    assert_eq!(
        item["filedAt"],
        Value::Null,
        "filed without its target: {item}"
    );
    assert_eq!(item["content"], content, "{item}");
}

fn later() -> String {
    "2099-01-01T09:00:00.000Z".to_owned()
}

#[test]
fn convert_to_note_files_the_capture_as_a_new_note() {
    let f = opened();
    let filed = listen(&f, InboxFiledEvent::NAME);
    let id = capture(&f, "Read the paper\non sync", "Read the paper");

    let response = f.ok("inbox_convert_to_note", json!({ "itemId": id }));

    assert_eq!(response["success"], true, "{response}");
    let path = response["filedTo"].as_str().unwrap().to_owned();
    let text = std::fs::read_to_string(vault(&f).join(&path)).unwrap();
    assert!(text.contains("Read the paper\non sync"), "{text}");
    for tag in ["errand", "inbox"] {
        assert!(text.contains(tag), "tag {tag} missing from {text}");
    }
    let item = get(&f, &id);
    assert_eq!(item["filedAction"], "note", "{item}");
    assert_eq!(item["filedTo"], path.as_str());
    assert_eq!(
        take(&filed),
        vec![json!({ "id": id, "filedTo": path, "filedAction": "note" })]
    );
}

#[test]
fn convert_to_task_carries_the_capture_and_files_it_to_the_task() {
    let f = opened();
    let filed = listen(&f, InboxFiledEvent::NAME);
    let created = listen(&f, TaskCreatedEvent::NAME);
    seed_inbox_project(&f);
    let id = capture(&f, "Call the bank\nabout the card", "Call the bank");

    let response = f.ok(
        "inbox_convert_to_task",
        json!({ "itemId": id, "input": { "dueDate": "2030-01-02", "priority": 2 } }),
    );

    assert_eq!(response["success"], true, "{response}");
    let task_id = response["taskId"].as_str().unwrap().to_owned();
    let row: (String, Option<String>, Option<String>, i64) = {
        let task_id = task_id.clone();
        db(&f, move |conn| {
            conn.query_row(
                "SELECT title, description, due_date, priority FROM tasks WHERE id = ?1",
                [task_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
        })
    };
    assert_eq!(row.0, "Call the bank");
    assert_eq!(row.1.as_deref(), Some("Call the bank\nabout the card"));
    assert_eq!(row.2.as_deref(), Some("2030-01-02"));
    assert_eq!(row.3, 2);
    let item = get(&f, &id);
    assert_eq!(item["filedAction"], "task", "{item}");
    assert_eq!(item["filedTo"], task_id.as_str());
    assert_eq!(queued(&f, &id), 1, "the capture's filed row");
    assert!(queued(&f, &task_id) >= 1, "the task's create row");
    assert_eq!(take(&created), vec![json!({ "id": task_id })]);
    assert_eq!(
        take(&filed),
        vec![json!({ "id": id, "filedTo": task_id, "filedAction": "task" })]
    );

    let again = f.ok("inbox_convert_to_task", json!({ "itemId": id }));
    assert_eq!(again["success"], false);
    assert_eq!(again["error"], "Item has already been filed");
    assert_eq!(again["taskId"], Value::Null);
}

#[test]
fn a_crash_between_the_task_and_the_filed_mark_leaves_neither() {
    let f = opened();
    seed_inbox_project(&f);
    let id = capture(&f, "Renew passport\nbefore May", "Renew passport");
    crash_on_filing(&f);

    let crashed = f.ok("inbox_convert_to_task", json!({ "itemId": id }));

    assert_eq!(crashed["success"], false, "{crashed}");
    assert_eq!(crashed["taskId"], Value::Null);
    assert_unfiled_with_text(&f, &id, "Renew passport\nbefore May");
    let tasks = "SELECT COUNT(*) FROM tasks WHERE title = ?1";
    assert_eq!(
        count(&f, tasks, "Renew passport"),
        0,
        "a task without its filing"
    );
    assert_eq!(outbox_rows(&f), 0, "a sync row for a task that rolled back");

    recover(&f);
    let again = f.ok("inbox_convert_to_task", json!({ "itemId": id }));
    assert_eq!(again["success"], true, "{again}");
    assert_eq!(count(&f, tasks, "Renew passport"), 1);
}

#[test]
fn convert_to_event_carries_the_capture_and_files_it_to_the_event() {
    let f = opened();
    let filed = listen(&f, InboxFiledEvent::NAME);
    let changed = listen(&f, CalendarChangedEvent::NAME);
    let id = capture(&f, "Dentist\nbring the card", "Dentist");
    // The capture's own (`syncInboxCreate`, runtime-effects.ts:14).
    assert_eq!(
        take(&changed),
        [json!({ "entityType": "projection", "id": format!("inbox:{id}") })]
    );

    let response = f.ok(
        "inbox_convert_to_event",
        json!({ "itemId": id, "input": {
            "startAt": "2030-03-04T09:00:00.000Z",
            "endAt": "2030-03-04T10:00:00.000Z",
            "location": "Clinic",
        } }),
    );

    assert_eq!(response["success"], true, "{response}");
    let event_id = response["eventId"].as_str().unwrap().to_owned();
    let row: (String, Option<String>, Option<String>, String, String) = {
        let event_id = event_id.clone();
        db(&f, move |conn| {
            conn.query_row(
                "SELECT title, description, location, start_at, timezone
                   FROM calendar_events WHERE id = ?1",
                [event_id],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
        })
    };
    assert_eq!(row.0, "Dentist");
    assert_eq!(row.1.as_deref(), Some("Dentist\nbring the card"));
    assert_eq!(row.2.as_deref(), Some("Clinic"));
    assert_eq!(row.3, "2030-03-04T09:00:00.000Z");
    assert_eq!(row.4, "UTC");
    let item = get(&f, &id);
    assert_eq!(item["filedAction"], "event", "{item}");
    assert_eq!(item["filedTo"], event_id.as_str());
    assert!(queued(&f, &event_id) >= 1, "the event's create row");
    // The event's own, then the filed capture's projection (`markItemAsFiled` ->
    // `syncInboxUpdate`, filing.ts:1048, runtime-effects.ts:22).
    assert_eq!(
        take(&changed),
        vec![
            json!({ "entityType": "calendar_event", "id": event_id }),
            json!({ "entityType": "projection", "id": format!("inbox:{id}") }),
        ]
    );
    assert_eq!(
        take(&filed),
        vec![json!({ "id": id, "filedTo": event_id, "filedAction": "event" })]
    );
}

#[test]
fn a_crash_between_the_event_and_the_filed_mark_leaves_neither() {
    let f = opened();
    let id = capture(&f, "Team lunch\nFriday", "Team lunch");
    crash_on_filing(&f);
    let input = json!({ "itemId": id, "input": { "startAt": "2030-03-04T12:00:00.000Z" } });

    let crashed = f.ok("inbox_convert_to_event", input.clone());

    assert_eq!(crashed["success"], false, "{crashed}");
    assert_eq!(crashed["eventId"], Value::Null);
    assert_unfiled_with_text(&f, &id, "Team lunch\nFriday");
    let events = "SELECT COUNT(*) FROM calendar_events WHERE title = ?1";
    assert_eq!(
        count(&f, events, "Team lunch"),
        0,
        "an event without its filing"
    );
    assert_eq!(
        outbox_rows(&f),
        0,
        "a sync row for an event that rolled back"
    );

    recover(&f);
    let again = f.ok("inbox_convert_to_event", input);
    assert_eq!(again["success"], true, "{again}");
    assert_eq!(count(&f, events, "Team lunch"), 1);
}

#[test]
fn convert_to_reminder_makes_a_note_with_its_reminder_and_files_it_to_the_note() {
    let f = opened();
    let filed = listen(&f, InboxFiledEvent::NAME);
    let created = listen(&f, ReminderCreatedEvent::NAME);
    let id = capture(&f, "Water the plants\nthe big ones", "Water the plants");
    let at = later();

    let response = f.ok(
        "inbox_convert_to_reminder",
        json!({ "itemId": id, "input": { "remindAt": at } }),
    );

    assert_eq!(response["success"], true, "{response}");
    let note_id = response["noteId"].as_str().unwrap().to_owned();
    let item = get(&f, &id);
    assert_eq!(item["filedAction"], "reminder", "{item}");
    let path = item["filedTo"].as_str().unwrap().to_owned();
    let text = std::fs::read_to_string(vault(&f).join(&path)).unwrap();
    assert!(text.contains("Water the plants\nthe big ones"), "{text}");
    let reminder: (String, String, Option<String>) = {
        let note_id = note_id.clone();
        db(&f, move |conn| {
            conn.query_row(
                "SELECT id, target_type, title FROM reminders WHERE target_id = ?1",
                [note_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
        })
    };
    assert_eq!(reminder.1, "note");
    assert_eq!(reminder.2.as_deref(), Some("Water the plants"));
    assert!(queued(&f, &reminder.0) >= 1, "the reminder's create row");
    assert_eq!(
        take(&created),
        vec![
            json!({ "reminder": { "id": reminder.0, "targetType": "note", "targetId": note_id } })
        ]
    );
    assert_eq!(
        take(&filed),
        vec![json!({ "id": id, "filedTo": path, "filedAction": "reminder" })]
    );
}

#[test]
fn a_crash_between_the_reminder_and_the_filed_mark_keeps_one_note_and_no_reminder() {
    let f = opened();
    let id = capture(&f, "Pay rent\nby the 1st", "Pay rent");
    crash_on_filing(&f);
    let input = json!({ "itemId": id, "input": { "remindAt": later() } });

    let crashed = f.ok("inbox_convert_to_reminder", input.clone());

    assert_eq!(crashed["success"], false, "{crashed}");
    assert_eq!(crashed["noteId"], Value::Null);
    assert_unfiled_with_text(&f, &id, "Pay rent\nby the 1st");
    let reminders = "SELECT COUNT(*) FROM reminders WHERE title = ?1";
    assert_eq!(
        count(&f, reminders, "Pay rent"),
        0,
        "a reminder without its filing"
    );
    assert_eq!(md_files(&f).len(), 1, "the note stays, journaled");

    recover(&f);
    let again = f.ok("inbox_convert_to_reminder", input);
    assert_eq!(again["success"], true, "{again}");
    assert_eq!(
        md_files(&f).len(),
        1,
        "converting again takes the journaled note"
    );
    assert_eq!(count(&f, reminders, "Pay rent"), 1);
    assert!(
        !vault(&f)
            .join(".memry/inbox-filing")
            .join(format!("{id}.json"))
            .exists()
    );
}

#[test]
fn refused_conversions_answer_electrons_messages_and_write_nothing() {
    let f = opened();
    let id = capture(&f, "Some text", "Some text");
    let missing = json!({ "itemId": "nope" });
    for (cmd, key) in [
        ("inbox_convert_to_note", "filedTo"),
        ("inbox_convert_to_task", "taskId"),
    ] {
        let answer = f.ok(cmd, missing.clone());
        assert_eq!(answer["success"], false, "{cmd}: {answer}");
        assert_eq!(answer["error"], "Inbox item not found", "{cmd}");
        assert_eq!(answer[key], Value::Null, "{cmd}");
    }
    let event = f.ok(
        "inbox_convert_to_event",
        json!({ "itemId": "nope", "input": { "startAt": "2030-01-01T00:00:00.000Z" } }),
    );
    assert_eq!(event["error"], "Inbox item not found");

    let past = f.ok(
        "inbox_convert_to_reminder",
        json!({ "itemId": id, "input": { "remindAt": "2001-01-01T00:00:00.000Z" } }),
    );
    assert_eq!(past["success"], false);
    assert_eq!(past["error"], "Reminder time must be in the future");
    assert!(md_files(&f).is_empty(), "a refused reminder made a note");
    assert_eq!(outbox_rows(&f), 0);
    assert_unfiled_with_text(&f, &id, "Some text");
}
