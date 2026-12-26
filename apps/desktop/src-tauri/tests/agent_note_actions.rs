//! The agent's note tag, bulk, copy and HTML artifact writes and its journal day create and
//! delete (Electron's `tools/write-tools.ts:417-462`, `:595-681` and
//! `tools/note-action-tools.ts:53-104`), through a chat turn on a mock app over a real vault:
//! each asks through the write gate, lands through the notes or journal owner the app's
//! commands use, answers as Electron answers, and the app hears what it changed. A day's
//! delete asks even when writes are auto-accepted, and each card previews the write.

use std::path::Path;
use std::sync::Arc;

use memry_desktop::journal;
use memry_desktop::notes::read;
use memry_desktop::notes::service::NotesService;
use memry_desktop::session::OpenVault;
use memry_tauri::events::{
    JournalEntryCreatedEvent, JournalEntryDeletedEvent, NoteTagsChangedEvent, TaskUpdatedEvent,
};
use serde_json::{Value, json};
use tauri::Manager as _;
use tauri_specta::Event as _;

use crate::agent_chat::{Chat, Script};
use crate::agent_preview::{pending, preview};
use crate::agent_task_tools::{manage_device_store, tasks};
use crate::agent_tools::{cards, chat, heard, write};

fn open(chat: &Chat) -> OpenVault {
    chat.mocked.session().current().unwrap()
}

fn note(chat: &Chat, id: &str) -> Value {
    let note = read::get(&open(chat), id, None).unwrap().expect("the note");
    json!({ "path": note.path, "tags": note.tags, "content": note.content })
}

fn create(chat: &Chat, conversation: &str, title: &str, folder: &str, tags: Value) -> String {
    let args = json!({
        "title": title, "content_markdown": format!("{title} body\n"),
        "folder_path": folder, "tags": tags,
    });
    let created = write(chat, conversation, "vault_create_note", args);
    created["id"].as_str().unwrap().to_owned()
}

/// Every file under `dir` whose name ends with `suffix`.
fn files_ending(dir: &Path, suffix: &str) -> Vec<String> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() {
            found.extend(files_ending(&path, suffix));
        } else if path.to_string_lossy().ends_with(suffix) {
            found.push(path.to_string_lossy().into_owned());
        }
    }
    found
}

#[test]
fn every_note_action_asks_and_lands_in_the_vault() {
    let chat = chat();
    let vault = chat.mocked.vault.clone();
    let tags_heard = heard(&chat, NoteTagsChangedEvent::NAME);
    let conversation = chat.create();
    let plan = create(&chat, &conversation, "Plan", "Work", json!(["weekly"]));
    let notes = create(&chat, &conversation, "Notes", "Work", json!([]));
    let heard_before = tags_heard.lock().unwrap().len();

    let tagged = write(
        &chat,
        &conversation,
        "vault_add_tag",
        json!({ "id": plan, "kind": "note", "tag": "urgent" }),
    );
    assert_eq!(tagged["id"], plan.as_str());
    assert_eq!(tagged["tags"], json!(["weekly", "urgent"]));
    chat.wait("the added tag", |_| {
        tags_heard.lock().unwrap().len() > heard_before
    });
    let untagged = write(
        &chat,
        &conversation,
        "vault_remove_tag",
        json!({ "id": plan, "kind": "note", "tag": "weekly" }),
    );
    assert_eq!(untagged["tags"], json!(["urgent"]));
    assert_eq!(note(&chat, &plan)["tags"], json!(["urgent"]));

    // One note failing does not stop the rest, and each id answers its outcome.
    let bulk = write(
        &chat,
        &conversation,
        "vault_bulk_tag_notes",
        json!({ "ids": [plan, "missing", notes], "add": ["q3"], "remove": ["urgent"] }),
    );
    assert_eq!(bulk["succeeded"], 2, "{bulk}");
    assert_eq!(bulk["failed"], 1, "{bulk}");
    assert_eq!(bulk["results"][0], json!({ "id": plan, "ok": true }));
    assert_eq!(bulk["results"][1]["ok"], false);
    assert!(bulk["results"][1]["error"].is_string(), "{bulk}");
    assert_eq!(note(&chat, &plan)["tags"], json!(["q3"]));
    assert_eq!(note(&chat, &notes)["tags"], json!(["q3"]));

    let moved = write(
        &chat,
        &conversation,
        "vault_bulk_move_notes",
        json!({ "ids": [plan, notes], "folder_path": "/Archive/2024/" }),
    );
    assert_eq!(
        moved,
        json!({
            "succeeded": 2, "failed": 0,
            "results": [
                { "created_folders": ["Archive", "Archive/2024"], "id": plan, "ok": true },
                { "id": notes, "ok": true },
            ],
        })
    );
    assert_eq!(note(&chat, &plan)["path"], "Archive/2024/Plan.md");
    assert_eq!(note(&chat, &notes)["path"], "Archive/2024/Notes.md");

    let copied = write(
        &chat,
        &conversation,
        "vault_copy_notes",
        json!({ "ids": [plan, "missing"], "folder_path": "Copies" }),
    );
    assert_eq!(copied["succeeded"], 1, "{copied}");
    let copy = &copied["results"][0];
    assert_eq!(copy["created_folders"], json!(["Copies"]));
    assert_eq!((&copy["id"], &copy["ok"]), (&json!(plan), &json!(true)));
    let copy_id = copy["copy_id"].as_str().unwrap();
    assert_ne!(copy_id, plan);
    let copy = note(&chat, copy_id);
    assert_eq!(copy["path"], "Copies/Plan.md");
    assert_eq!(copy["tags"], json!(["q3"]));
    assert_eq!(copy["content"], note(&chat, &plan)["content"]);
    assert_eq!(copied["results"][1]["ok"], false);

    let artifact = write(
        &chat,
        &conversation,
        "vault_add_html_artifact",
        json!({ "id": plan, "title": "Diagram", "html": "<!doctype html><p>hi</p>" }),
    );
    let url = artifact["url"].as_str().unwrap();
    assert!(url.ends_with("Diagram.html"), "{artifact}");
    assert_eq!(artifact["id"], plan.as_str());
    assert!(artifact.get("warnings").is_none(), "{artifact}");
    let body = note(&chat, &plan)["content"].as_str().unwrap().to_owned();
    assert!(body.starts_with("Plan body"), "{body}");
    assert!(body.contains("<!-- file:{") && body.contains(url), "{body}");
    let saved = files_ending(&vault, "Diagram.html");
    assert_eq!(saved.len(), 1, "{saved:?}");
    assert_eq!(
        std::fs::read_to_string(&saved[0]).unwrap(),
        "<!doctype html><p>hi</p>"
    );
}

/// On a task the tag tools are task writes: the task owner writes the tag list, every window
/// hears the task update, and the card previews the task's tags.
#[test]
fn a_tag_edit_on_a_task_lands_through_the_task_owner() {
    let chat = chat();
    let _keys = manage_device_store(&chat);
    let tasks = tasks(&chat);
    let updated_heard = heard(&chat, TaskUpdatedEvent::NAME);
    let conversation = chat.create();
    let task = write(
        &chat,
        &conversation,
        "vault_create_task",
        json!({ "title": "Call Ana", "tags": ["home"] }),
    );
    let id = task["id"].as_str().unwrap().to_owned();

    let card = pending(
        &chat,
        &conversation,
        "vault_add_tag",
        json!({ "id": id, "kind": "task", "tag": "Work" }),
    );
    let previewed = preview(&chat, &conversation, &card).unwrap()["preview"].clone();
    assert_eq!(
        previewed["item"],
        json!({ "type": "task", "id": id, "title": "Call Ana", "context": null })
    );
    assert_eq!(
        previewed["fields"],
        json!([{ "key": "tags", "before": "home", "after": "home, Work" }])
    );
    let answered = chat.results().len();
    chat.approve(&conversation, &card);
    chat.wait("the task tag", |chat| chat.results().len() > answered);
    let tagged = chat.results().pop().unwrap()["structuredContent"].clone();
    assert_eq!(tagged["tags"], json!(["home", "Work"]), "{tagged}");
    chat.wait("the task update", |_| {
        updated_heard
            .lock()
            .unwrap()
            .iter()
            .any(|e| e["id"] == id.as_str())
    });

    // A removal takes every spelling that folds to the tag.
    let untagged = write(
        &chat,
        &conversation,
        "vault_remove_tag",
        json!({ "id": id, "kind": "task", "tag": "WORK" }),
    );
    assert_eq!(untagged["tags"], json!(["home"]), "{untagged}");
    let stored = serde_json::to_value(tasks.get(&id).unwrap().unwrap()).unwrap();
    assert_eq!(stored["tags"], json!(["home"]));
}

/// An artifact for a note that does not exist is refused before any file is saved.
#[test]
fn an_artifact_for_a_missing_note_saves_nothing() {
    let chat = chat();
    let vault = chat.mocked.vault.clone();
    let conversation = chat.create();
    let card = pending(
        &chat,
        &conversation,
        "vault_add_html_artifact",
        json!({ "id": "missing", "title": "Orphan", "html": "<p>x</p>" }),
    );
    let answered = chat.results().len();
    chat.approve(&conversation, &card);
    chat.wait("the refused artifact", |chat| {
        chat.results().len() > answered
    });
    assert_eq!(chat.results().pop().unwrap()["isError"], true);
    assert!(files_ending(&vault, "Orphan.html").is_empty());
}

/// A note too large to read whole is not copied: no read returns its body, so the copy would
/// be empty (Electron copies it so).
#[test]
fn a_note_too_large_to_read_is_not_copied_empty() {
    let chat = chat();
    let vault = chat.mocked.vault.clone();
    let conversation = chat.create();
    let big = create(&chat, &conversation, "Big", "Work", json!([]));
    let file = vault.join("Work/Big.md");
    let mut text = std::fs::read_to_string(&file).unwrap();
    text.push_str(&"word ".repeat(220_000));
    std::fs::write(&file, text).unwrap();

    let copied = write(
        &chat,
        &conversation,
        "vault_copy_notes",
        json!({ "ids": [big], "folder_path": "Copies" }),
    );
    assert_eq!(copied["failed"], 1, "{copied}");
    let error = copied["results"][0]["error"].as_str().unwrap();
    assert!(error.contains("too large"), "{error}");
    assert!(!vault.join("Copies").exists());
}

#[test]
fn a_journal_day_is_made_once_and_its_delete_always_asks() {
    let chat = chat();
    let created_heard = heard(&chat, JournalEntryCreatedEvent::NAME);
    let deleted_heard = heard(&chat, JournalEntryDeletedEvent::NAME);
    let conversation = chat.create();
    let app = chat.mocked.webview.app_handle().clone();
    let notes = app.state::<Arc<NotesService>>();
    let open = open(&chat);
    let day = notes.journal(&open).unwrap();
    let body = || {
        journal::entry(&open, &day, "2030-01-02")
            .unwrap()
            .map(|entry| entry.content)
    };

    let made = write(
        &chat,
        &conversation,
        "vault_create_journal_entry",
        json!({ "date": "2030-01-02", "content_markdown": "Morning run" }),
    );
    assert_eq!(made["id"], "j2030-01-02");
    assert_eq!(made["date"], "2030-01-02");
    assert_eq!(made["created"], true, "{made}");
    assert!(made.get("warnings").is_none(), "{made}");
    assert_eq!(body().as_deref().map(str::trim_end), Some("Morning run"));
    chat.wait("the made day", |_| {
        created_heard
            .lock()
            .unwrap()
            .iter()
            .any(|e| e["date"] == "2030-01-02")
    });

    // A day that has an entry is left as it is.
    let again = write(
        &chat,
        &conversation,
        "vault_create_journal_entry",
        json!({ "date": "2030-01-02", "content_markdown": "Overwrite" }),
    );
    assert_eq!(again["created"], false, "{again}");
    assert_eq!(again["body_bytes"], made["body_bytes"]);
    assert_eq!(body().as_deref().map(str::trim_end), Some("Morning run"));

    // Auto-accept covers no delete (Kaan, 18 Nov; 35(a)): the card waits, and nothing is gone.
    chat.mocked
        .session()
        .registry()
        .config()
        .set_agent_field("toolApprovalMode", Some(json!("always_accept")))
        .unwrap();
    let raised = cards(&chat).len();
    let sent = chat.send(
        &conversation,
        "claude_cli",
        Some(Script::Write(
            "vault_create_folder",
            json!({ "path": "Auto" }),
        )),
    );
    chat.ended(sent["turnId"].as_str().unwrap());
    assert_eq!(
        cards(&chat).len(),
        raised,
        "an auto-accepted write raised a card"
    );

    let card = pending(
        &chat,
        &conversation,
        "vault_delete_journal_entry",
        json!({ "date": "2030-01-02" }),
    );
    let previewed = preview(&chat, &conversation, &card).unwrap()["preview"].clone();
    assert_eq!(previewed["kind"], "loss");
    assert_eq!(previewed["intent"], "delete");
    assert_eq!(previewed["destructive"], true);
    assert_eq!(previewed["item"]["title"], "2030-01-02");
    assert_eq!(previewed["loss"], json!(["words:2", "excerpt:Morning run"]));
    assert!(body().is_some(), "the delete ran before Allow");

    let answered = chat.results().len();
    chat.approve(&conversation, &card);
    chat.wait("the approved delete", |chat| {
        chat.results().len() > answered
    });
    let answer = chat.results().pop().unwrap();
    assert_eq!(
        answer["structuredContent"],
        json!({ "date": "2030-01-02", "deleted": true })
    );
    assert!(body().is_none());
    chat.wait("the deleted day", |_| {
        deleted_heard
            .lock()
            .unwrap()
            .iter()
            .any(|e| e["date"] == "2030-01-02")
    });
}

/// A live day whose file is not written yet (another device's day waiting for its write-back)
/// exists: the create leaves it, writes no file, and its card is not a create.
#[test]
fn a_day_with_a_record_but_no_file_yet_is_left_as_it_is() {
    let chat = chat();
    let conversation = chat.create();
    let app = chat.mocked.webview.app_handle().clone();
    let notes = app.state::<Arc<NotesService>>();
    let open = open(&chat);
    let day = notes.journal(&open).unwrap();
    let made = write(
        &chat,
        &conversation,
        "vault_create_journal_entry",
        json!({ "date": "2030-01-02", "content_markdown": "Morning run" }),
    );
    let file = journal::entry(&open, &day, "2030-01-02").unwrap().unwrap();
    let path = open
        .vault
        .note_files()
        .by_id(&file.id)
        .unwrap()
        .unwrap()
        .path;
    std::fs::remove_file(open.path.join(&path)).unwrap();
    assert!(journal::entry(&open, &day, "2030-01-02").unwrap().is_none());
    assert!(day.stamp("2030-01-02").unwrap().is_some());

    let args = json!({ "date": "2030-01-02", "content_markdown": "Overwrite" });
    let card = pending(&chat, &conversation, "vault_create_journal_entry", args);
    let previewed = preview(&chat, &conversation, &card).unwrap()["preview"].clone();
    assert_eq!(previewed["intent"], "update", "{previewed}");
    assert_eq!(previewed["item"]["id"], made["id"]);
    assert_eq!(previewed["body"]["current"], previewed["body"]["candidate"]);
    let answered = chat.results().len();
    chat.approve(&conversation, &card);
    chat.wait("the create", |chat| chat.results().len() > answered);
    let again = chat.results().pop().unwrap()["structuredContent"].clone();
    assert_eq!(again["created"], false, "{again}");
    assert!(
        journal::entry(&open, &day, "2030-01-02").unwrap().is_none(),
        "the create wrote the day"
    );
}

/// Each card names what the write changes, as Electron's builders draw it.
#[test]
fn each_note_action_card_previews_its_change() {
    let chat = chat();
    let conversation = chat.create();
    let plan = create(&chat, &conversation, "Plan", "Work", json!(["weekly"]));
    let notes = create(&chat, &conversation, "Notes", "Work", json!([]));
    let card = |tool: &'static str, args: Value| {
        let conversation = chat.create();
        let card = pending(&chat, &conversation, tool, args);
        preview(&chat, &conversation, &card).unwrap()["preview"].clone()
    };
    let note_item = |id: &str, title: &str, context: Value| json!({ "type": "note", "id": id, "title": title, "context": context });

    let tag = card(
        "vault_add_tag",
        json!({ "id": plan, "kind": "note", "tag": "urgent" }),
    );
    assert_eq!(tag["kind"], "fields");
    assert_eq!(tag["item"], note_item(&plan, "Plan", Value::Null));
    assert_eq!(
        tag["fields"],
        json!([{ "key": "tags", "before": "weekly", "after": "weekly, urgent" }])
    );
    let untag = card(
        "vault_remove_tag",
        json!({ "id": plan, "kind": "note", "tag": "WEEKLY" }),
    );
    // Every spelling the edit removes leaves the card too.
    assert_eq!(
        untag["fields"],
        json!([{ "key": "tags", "before": "weekly", "after": null }])
    );

    let bulk = card(
        "vault_bulk_tag_notes",
        json!({ "ids": [plan, notes, "gone", "x"], "add": ["a", "b"] }),
    );
    assert_eq!(bulk["intent"], "update");
    assert_eq!(
        bulk["item"],
        json!({ "type": "note", "id": null, "title": "Plan, Notes, gone +1", "context": null })
    );
    assert_eq!(
        bulk["fields"],
        json!([
            { "key": "notes", "before": null, "after": "4" },
            { "key": "add", "before": null, "after": "a, b" },
        ])
    );
    let moved = card(
        "vault_bulk_move_notes",
        json!({ "ids": [plan, notes], "folder_path": "Archive" }),
    );
    assert_eq!(moved["intent"], "move");
    assert_eq!(
        moved["fields"][1],
        json!({ "key": "folder", "before": "Work", "after": "Archive" })
    );
    let copied = card(
        "vault_copy_notes",
        json!({ "ids": [plan], "folder_path": "Copies" }),
    );
    assert_eq!(copied["intent"], "create");
    assert_eq!(
        copied["fields"],
        json!([
            { "key": "notes", "before": null, "after": "1" },
            { "key": "folder", "before": null, "after": "Copies" },
        ])
    );

    let artifact = card(
        "vault_add_html_artifact",
        json!({ "id": plan, "title": "Chart", "html": "x".repeat(1025) }),
    );
    assert_eq!(artifact["item"], note_item(&plan, "Plan", json!("Work")));
    assert_eq!(
        artifact["fields"],
        json!([
            { "key": "html artifact", "before": null, "after": "Chart.html" },
            { "key": "size", "before": null, "after": "2 KB" },
        ])
    );

    let day = card(
        "vault_create_journal_entry",
        json!({ "date": "2030-03-04", "content_markdown": "New day" }),
    );
    assert_eq!(day["kind"], "body");
    assert_eq!(day["intent"], "create");
    assert_eq!(
        day["item"],
        json!({ "type": "journal", "id": null, "title": "2030-03-04", "context": null })
    );
    assert_eq!(
        day["body"],
        json!({ "current": "", "candidate": "New day" })
    );
}
