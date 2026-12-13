//! `agent_preview_diff` through the IPC a renderer calls, on a mock app over a real vault, for a
//! card the agent's real tools raise: a note body edit and a journal body edit preview the
//! stored body against the one the write lands, in Electron's `PreviewDiffResponse` shape, and
//! the approved write lands that body; a card of another conversation is refused. A desktop
//! write's card names its operation, and an export's also the note and the file it creates.

use std::sync::Arc;

use memry_desktop::journal;
use memry_desktop::journal::write::NewDay;
use memry_desktop::notes::read;
use memry_desktop::notes::service::NotesService;
use memry_desktop::session::Session;
use memry_tauri::events::{JournalEntryCreatedEvent, JournalEntryUpdatedEvent};
use serde_json::{Value, json};
use tauri::Manager as _;
use tauri_specta::Event as _;

use crate::agent_chat::{Chat, Script};
use crate::agent_tools::{cards, chat, heard, write};

/// Sends `tool` with `args` in a turn of `conversation` and leaves its card on screen.
pub(crate) fn pending(chat: &Chat, conversation: &str, tool: &'static str, args: Value) -> String {
    chat.settled(conversation);
    let raised = cards(chat).len();
    let sent = chat.send(conversation, "claude_cli", Some(Script::Write(tool, args)));
    assert_eq!(sent["ok"], true, "{tool}: {sent}");
    chat.wait("the write's approval card", |chat| {
        cards(chat).len() > raised
    });
    cards(chat).pop().unwrap()
}

pub(crate) fn preview(chat: &Chat, conversation: &str, card: &str) -> Result<Value, Value> {
    chat.invoke(
        "agent_preview_diff",
        json!({ "conversationId": conversation, "toolCallId": card }),
    )
}

fn body(item: Value, current: &str, candidate: &str) -> Value {
    json!({
        "title": item["title"],
        "current": current,
        "candidate": candidate,
        "preview": {
            "kind": "body",
            "item": item,
            "intent": "update",
            "fields": [],
            "body": { "current": current, "candidate": candidate },
            "loss": [],
            "destructive": false,
        },
    })
}

#[test]
fn a_note_body_edit_previews_the_stored_body_against_the_one_it_lands() {
    let chat = chat();
    let conversation = chat.create();
    let created = write(
        &chat,
        &conversation,
        "vault_create_note",
        json!({ "title": "Plan", "content_markdown": "Café ☕", "folder_path": "Work" }),
    );
    let id = created["id"].as_str().unwrap().to_owned();
    let args = json!({ "id": id, "mode": "append", "content_markdown": "Ωmega 🎉" });
    let card = pending(&chat, &conversation, "vault_update_note", args);

    let item = json!({ "type": "note", "id": id, "title": "Plan", "context": "Work" });
    let previewed = preview(&chat, &conversation, &card).unwrap();
    // The file keeps a final line end; the write drops it before the blank line it joins with.
    assert_eq!(previewed, body(item, "Café ☕\n", "Café ☕\n\nΩmega 🎉"));

    let other = chat.create();
    let refused = preview(&chat, &other, &card).unwrap_err();
    assert_eq!(refused["code"], "agent_preview_not_pending");
    assert_eq!(
        refused["message"],
        "No pending approval found for diff preview"
    );

    // The candidate is the body the approved write lands.
    let written = chat.results().len();
    chat.approve(&conversation, &card);
    chat.wait("the approved write", |chat| chat.results().len() > written);
    let open = chat.mocked.session().current().unwrap();
    let stored = read::get(&open, &id, None).unwrap().unwrap();
    assert_eq!(stored.content.trim_end(), previewed["candidate"]);
}

#[test]
fn a_journal_body_edit_previews_the_days_body() {
    let chat = chat();
    let conversation = chat.create();
    let app = chat.mocked.webview.app_handle();
    let open = app.state::<Session>().current().unwrap();
    let day = NewDay {
        date: "2024-05-01".into(),
        content: "Morning".into(),
        ..NewDay::default()
    };
    let notes = app.state::<Arc<NotesService>>();
    let id = notes.create_day(&open, day).unwrap().id;

    let args = json!({ "date": "2024-05-01", "content_markdown": "Evening" });
    let card = pending(&chat, &conversation, "vault_update_journal_entry", args);
    let item = json!({ "type": "journal", "id": id, "title": "2024-05-01", "context": null });
    let previewed = preview(&chat, &conversation, &card).unwrap();
    assert_eq!(previewed, body(item, "Morning", "Evening"));

    // A day with no file yet previews against nothing. The first card holds its conversation.
    let second = chat.create();
    let args = json!({ "date": "2024-05-02", "content_markdown": "New day" });
    let new_card = pending(&chat, &second, "vault_update_journal_entry", args);
    let item = json!({ "type": "journal", "id": null, "title": "2024-05-02", "context": null });
    let new_previewed = preview(&chat, &second, &new_card).unwrap();
    assert_eq!(new_previewed, body(item, "", "New day"));

    // Each candidate is the body the approved write lands, the missing day made by it, and the
    // journal page hears each as it hears the app's own save.
    let updated = heard(&chat, JournalEntryUpdatedEvent::NAME);
    let created = heard(&chat, JournalEntryCreatedEvent::NAME);
    let journal = notes.journal(&open).unwrap();
    let landed = [
        (&conversation, &card, "2024-05-01", &previewed),
        (&second, &new_card, "2024-05-02", &new_previewed),
    ];
    for (conversation, card, date, previewed) in landed {
        let written = chat.results().len();
        chat.approve(conversation, card);
        chat.wait("the approved write", |chat| chat.results().len() > written);
        let stored = journal::entry(&open, &journal, date).unwrap().unwrap();
        assert_eq!(stored.content.trim_end(), previewed["candidate"]);
    }
    let heard_dates = |log: &std::sync::Mutex<Vec<Value>>| -> Vec<Value> {
        let log = log.lock().unwrap();
        log.iter().map(|event| event["date"].clone()).collect()
    };
    assert_eq!(heard_dates(&updated), [json!("2024-05-01")]);
    assert_eq!(heard_dates(&created), [json!("2024-05-02")]);
}

#[test]
fn a_delete_card_previews_what_the_delete_takes() {
    let chat = chat();
    let conversation = chat.create();
    let args = json!({
        "title": "Plan",
        "content_markdown": "Café  ☕\n\nsecond line",
        "folder_path": "Work/Sub",
        "tags": ["a", "b"],
    });
    let id = write(&chat, &conversation, "vault_create_note", args)["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let card = pending(
        &chat,
        &conversation,
        "vault_delete_note",
        json!({ "id": id }),
    );
    let item = json!({ "type": "note", "id": id, "title": "Plan", "context": "Work/Sub" });
    let loss = ["words:4", "tags:2", "excerpt:Café ☕ second line"];
    assert_eq!(
        preview(&chat, &conversation, &card).unwrap(),
        loss_response(item, &loss)
    );

    // The folder counts what it holds at every depth. The first card holds its conversation.
    let second = chat.create();
    let card = pending(
        &chat,
        &second,
        "vault_delete_folder",
        json!({ "path": "Work" }),
    );
    let item = json!({ "type": "folder", "id": null, "title": "Work", "context": null });
    assert_eq!(
        preview(&chat, &second, &card).unwrap(),
        loss_response(item, &["notes:1", "folders:1"])
    );
}

#[test]
fn a_journal_day_delete_card_names_the_file_the_delete_trashes() {
    let chat = chat();
    let conversation = chat.create();
    let app = chat.mocked.webview.app_handle();
    let open = app.state::<Session>().current().unwrap();
    let day = NewDay {
        date: "2024-05-01".into(),
        content: "Morning run, then coffee".into(),
        tags: vec!["health".into()],
        ..NewDay::default()
    };
    let notes = app.state::<Arc<NotesService>>();
    let id = notes.create_day(&open, day).unwrap().id;
    let path = open.vault.note_files().by_id(&id).unwrap().unwrap().path;
    let (folder, _) = path.rsplit_once('/').unwrap();
    assert_eq!(path, format!("{folder}/2024-05-01.md"));

    let card = pending(
        &chat,
        &conversation,
        "vault_delete_note",
        json!({ "id": id }),
    );
    let item = json!({ "type": "note", "id": id, "title": "2024-05-01", "context": folder });
    let loss = ["words:4", "tags:1", "excerpt:Morning run, then coffee"];
    assert_eq!(
        preview(&chat, &conversation, &card).unwrap(),
        loss_response(item, &loss)
    );

    // Allow trashes the file the card names: its folder and its date.
    assert!(open.path.join(&path).exists());
    let written = chat.results().len();
    chat.approve(&conversation, &card);
    chat.wait("the approved delete", |chat| chat.results().len() > written);
    assert!(!open.path.join(&path).exists());
}

/// Electron's response for a delete: no body, the loss list and the destructive flag.
fn loss_response(item: Value, loss: &[&str]) -> Value {
    json!({
        "title": item["title"],
        "current": "",
        "candidate": "",
        "preview": {
            "kind": "loss",
            "item": item,
            "intent": "delete",
            "fields": [],
            "body": null,
            "loss": loss,
            "destructive": true,
        },
    })
}

/// Electron's `desktopWrite` card: the operation and how many arguments it takes.
#[test]
fn a_desktop_write_card_names_its_operation() {
    let chat = chat();
    let conversation = chat.create();
    let card = pending(
        &chat,
        &conversation,
        "vault_desktop_write",
        json!({ "operation": "notes.ensurePropertyDefinition", "args": ["priority", "select"] }),
    );
    let item = json!({
        "type": "note",
        "id": null,
        "title": "notes.ensurePropertyDefinition",
        "context": null,
    });
    let fields = json!([
        { "key": "operation", "before": null, "after": "notes.ensurePropertyDefinition" },
        { "key": "arguments", "before": null, "after": "2" },
    ]);
    assert_eq!(
        preview(&chat, &conversation, &card).unwrap(),
        fields_response(item, fields)
    );
}

/// #3551: an export's card names the note and the file the export creates, the canonical path,
/// and Allow writes that file. A path the export would refuse has no card to approve.
#[test]
fn an_export_card_names_the_note_and_the_file_it_creates() {
    let chat = chat();
    let conversation = chat.create();
    let note = write(
        &chat,
        &conversation,
        "vault_create_note",
        json!({ "title": "Plan", "content_markdown": "Ship it\n" }),
    );
    let id = note["id"].as_str().unwrap();
    let out = tempfile::tempdir().unwrap();
    let export = |path: &std::path::Path| {
        json!({
            "operation": "notes.exportHtml",
            "args": [{ "noteId": id, "outputPath": path }],
        })
    };
    let target = out.path().join("plan.html");
    let raised = cards(&chat).len();
    let script = Script::Write("vault_desktop_write", export(&target));
    let sent = chat.send(&conversation, "claude_cli", Some(script));
    chat.wait("the export's card", |chat| cards(chat).len() > raised);
    let card = cards(&chat).pop().unwrap();
    let written = std::fs::canonicalize(out.path()).unwrap().join("plan.html");
    // The card shows a Windows path without the `\\?\` prefix `canonicalize` adds.
    let shown = written.to_str().unwrap();
    let shown = shown.strip_prefix(r"\\?\").unwrap_or(shown);
    let item = json!({ "type": "note", "id": id, "title": "Plan", "context": null });
    let fields = json!([
        { "key": "operation", "before": null, "after": "notes.exportHtml" },
        { "key": "arguments", "before": null, "after": "1" },
        { "key": "outputPath", "before": null, "after": shown },
        { "key": "note", "before": null, "after": "Plan" },
    ]);
    assert_eq!(
        preview(&chat, &conversation, &card).unwrap(),
        fields_response(item, fields)
    );
    chat.approve(&conversation, &card);
    let end = chat.ended(sent["turnId"].as_str().unwrap());
    assert_eq!(end["outcome"], "completed");
    let answer = chat.results().pop().unwrap();
    assert_ne!(answer["isError"], true, "{answer}");
    let html = std::fs::read_to_string(&written).unwrap();
    assert!(html.contains("Ship it"), "{html}");

    // The file exists now, so a second export to it is refused on the card already.
    let again = pending(&chat, &conversation, "vault_desktop_write", export(&target));
    let refused = preview(&chat, &conversation, &again).unwrap_err();
    assert_eq!(refused["code"], "agent_preview_export_refused");
    let message = refused["message"].as_str().unwrap();
    assert!(message.ends_with("Nothing was run."), "{message}");
}

fn fields_response(item: Value, fields: Value) -> Value {
    json!({
        "title": item["title"],
        "current": "",
        "candidate": "",
        "preview": {
            "kind": "fields",
            "item": item,
            "intent": "update",
            "fields": fields,
            "body": null,
            "loss": [],
            "destructive": false,
        },
    })
}
