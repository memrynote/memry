//! The vault tools the app gives its agent (`shell::agent` over `shell::agent_tools`, Step 28, #3545),
//! through a chat turn on a mock app over a real vault: every note and folder write Electron's
//! `buildWriteTools` registers and the notes owner serves (`vault_create_note` to
//! `vault_move_to_folder`) asks through the write gate and lands in the vault, and the app hears
//! its effects. The host is the one `shell::agent` builds (`agent_tools::with_app_tools`). The tool list is Electron's (`ALL_TOOL_NAMES`, `tools/schemas.ts:792`, through
//! the generated `tools.json`), and the tools not ported yet are exactly [`UNPORTED`].

use std::collections::BTreeSet;
use std::path::Path;
use std::sync::{Arc, Mutex};

use memry_core::seams::secure_store::SecureStore;
use memry_desktop::agent::mcp::{CallContext, ToolRegistry, VaultToolHost as _};
use memry_desktop::agent::runtime::AgentEvent;
use memry_desktop::agent::tools::{DesktopToolHost, FileViewer};
use memry_desktop::import::task_writes::ImportTaskWrites;
use memry_desktop::services::image_processing::ImageService;
use memry_desktop::session::{OpenVault, Session};
use memry_desktop::tasks::reminder_service::ReminderService;
use memry_desktop::tasks::service::TasksService;
use memry_tauri::events::{
    NoteTagsChangedEvent, SettingsChangedEvent, TaskCreatedEvent, VaultConfigChangedEvent,
};
use memry_tauri::shell::agent_tools::with_app_tools;
use serde_json::{Value, json};
use tauri::test::MockRuntime;
use tauri::{AppHandle, Listener as _, Manager as _};
use tauri_specta::Event as _;

use crate::agent_chat::{Chat, Script, chat_on};
use crate::inbox::counted_passes;
use crate::task_push::one_push;

/// Electron's tools that answer "not available in this build yet" here: the task, project,
/// status, journal, inbox, tag, bulk note, cursor, canvas, artifact and desktop API writes, and
/// the current-note and desktop API reads, each ported by a later stage of Step 28.
const UNPORTED: [&str; 46] = [
    "vault_get_current_note",
    "vault_desktop_read",
    "vault_create_task",
    "vault_delete_task",
    "vault_complete_task",
    "vault_uncomplete_task",
    "vault_archive_task",
    "vault_unarchive_task",
    "vault_move_task",
    "vault_reorder_tasks",
    "vault_duplicate_task",
    "vault_convert_task_to_subtask",
    "vault_convert_subtask_to_task",
    "vault_create_project",
    "vault_update_project",
    "vault_delete_project",
    "vault_archive_project",
    "vault_reorder_projects",
    "vault_create_status",
    "vault_update_status",
    "vault_delete_status",
    "vault_reorder_statuses",
    "vault_create_journal_entry",
    "vault_delete_journal_entry",
    "vault_add_to_inbox",
    "vault_update_inbox_item",
    "vault_snooze_inbox_item",
    "vault_archive_inbox_item",
    "vault_unarchive_inbox_item",
    "vault_delete_inbox_item",
    "vault_add_inbox_tag",
    "vault_remove_inbox_tag",
    "vault_add_html_artifact",
    "vault_update_task",
    "vault_add_tag",
    "vault_remove_tag",
    "vault_bulk_tag_notes",
    "vault_bulk_move_notes",
    "vault_copy_notes",
    "vault_insert_at_cursor",
    "vault_add_canvas_item",
    "vault_remove_canvas_item",
    "vault_create_canvas",
    "vault_draw_on_canvas",
    "vault_edit_canvas_elements",
    "vault_desktop_write",
];

/// The host `shell::agent` builds for `open`, with no PDF worker and no PDF printer.
fn tools(
    app: &AppHandle<MockRuntime>,
    session: Session,
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
) -> DesktopToolHost {
    let viewer = FileViewer {
        images: Arc::new(ImageService::new()),
        pdf: None,
    };
    let tools = DesktopToolHost::new(session, open.vault_id.clone(), store);
    with_app_tools(app, tools, viewer, None)
}

/// A chat whose agent calls the tools the app builds.
pub(crate) fn chat() -> Chat {
    chat_on(
        Some(Box::new(|app, open, store| {
            let session = app.state::<Session>().inner().clone();
            Arc::new(tools(app, session, open, store))
        })),
        |_, _| None,
    )
}

pub(crate) fn cards(chat: &Chat) -> Vec<String> {
    let cards = chat.cards.lock().unwrap();
    cards
        .iter()
        .filter_map(|event| match event {
            AgentEvent::ToolCallPendingApproval { tool_call_id, .. } => Some(tool_call_id.clone()),
            AgentEvent::ToolCallFailed { .. } => None,
        })
        .collect()
}

/// Runs `tool` with `args` in a turn of `conversation`, allows the card it raises, and returns
/// what the tool answered.
pub(crate) fn write(chat: &Chat, conversation: &str, tool: &'static str, args: Value) -> Value {
    let raised = cards(chat).len();
    let sent = chat.send(conversation, "claude_cli", Some(Script::Write(tool, args)));
    chat.wait("the write's approval card", |chat| {
        cards(chat).len() > raised
    });
    let card = cards(chat).pop().unwrap();
    chat.approve(conversation, &card);
    let end = chat.ended(sent["turnId"].as_str().unwrap());
    assert_eq!(end["outcome"], "completed", "{tool}");
    let answer = chat.results().pop().unwrap();
    assert_ne!(answer["isError"], true, "{tool} failed: {answer}");
    answer["structuredContent"].clone()
}

/// The payloads of every `event` the app sends from now on.
pub(crate) fn heard(chat: &Chat, event: &str) -> Arc<Mutex<Vec<Value>>> {
    let heard: Arc<Mutex<Vec<Value>>> = Arc::default();
    let sink = Arc::clone(&heard);
    chat.mocked.webview.listen_any(event, move |event| {
        let payload = serde_json::from_str(event.payload()).unwrap();
        sink.lock().unwrap().push(payload);
    });
    heard
}

fn exists(vault: &Path, rel: &str) -> bool {
    vault.join(rel).exists()
}

/// A project for a checklist's tasks, and the setting that makes an agent's checklists tasks.
pub(crate) fn checklists_become_tasks(chat: &Chat) {
    let open = chat.mocked.session().current().unwrap();
    let store = chat.mocked.store.clone();
    ImportTaskWrites::new(
        TasksService::open(&open, store.clone()).unwrap(),
        ReminderService::open(&open, store.clone()),
        |_| {},
    )
    .create_project("Work")
    .unwrap();
    open.vault
        .app_settings(store)
        .unwrap()
        .set_path("editor.convertAgentChecklistsToTasks", json!(true))
        .unwrap();
}

#[test]
fn every_ported_note_and_folder_write_asks_and_lands_in_the_vault() {
    let chat = chat();
    let vault = chat.mocked.vault.clone();
    let tags_heard = heard(&chat, NoteTagsChangedEvent::NAME);
    let conversation = chat.create();

    let folder = write(
        &chat,
        &conversation,
        "vault_create_folder",
        json!({ "path": "Work" }),
    );
    assert_eq!(folder["path"], "Work");
    assert!(exists(&vault, "Work"));

    let note = write(
        &chat,
        &conversation,
        "vault_create_note",
        json!({
            "title": "Plan",
            "content_markdown": "first line\n",
            "folder_path": "Work",
            "tags": ["weekly"],
        }),
    );
    let id = note["id"].as_str().unwrap().to_owned();
    assert!(exists(&vault, "Work/Plan.md"));
    chat.wait("the tags of the new note", |_| {
        !tags_heard.lock().unwrap().is_empty()
    });

    write(
        &chat,
        &conversation,
        "vault_update_note",
        json!({ "id": id, "mode": "append", "content_markdown": "second line" }),
    );
    let body = std::fs::read_to_string(vault.join("Work/Plan.md")).unwrap();
    assert!(
        body.contains("first line") && body.contains("second line"),
        "{body}"
    );

    write(
        &chat,
        &conversation,
        "vault_rename_note",
        json!({ "id": id, "title": "Plan B" }),
    );
    assert!(exists(&vault, "Work/Plan B.md") && !exists(&vault, "Work/Plan.md"));

    let moved = write(
        &chat,
        &conversation,
        "vault_move_to_folder",
        json!({ "id": id, "folder_path": "Archive" }),
    );
    assert_eq!(moved["id"], id.as_str());
    assert!(exists(&vault, "Archive/Plan B.md") && !exists(&vault, "Work/Plan B.md"));

    write(
        &chat,
        &conversation,
        "vault_rename_folder",
        json!({ "old_path": "Work", "new_path": "Projects" }),
    );
    assert!(exists(&vault, "Projects") && !exists(&vault, "Work"));

    write(
        &chat,
        &conversation,
        "vault_delete_note",
        json!({ "id": id }),
    );
    assert!(!exists(&vault, "Archive/Plan B.md"));

    write(
        &chat,
        &conversation,
        "vault_delete_folder",
        json!({ "path": "Projects" }),
    );
    assert!(!exists(&vault, "Projects"));
}

#[test]
fn a_write_announces_the_settings_and_the_tasks_it_changed() {
    let chat = chat();
    let vault = chat.mocked.vault.clone();
    checklists_become_tasks(&chat);
    let settings_heard = heard(&chat, VaultConfigChangedEvent::NAME);
    let tasks_heard = heard(&chat, TaskCreatedEvent::NAME);
    let conversation = chat.create();

    write(
        &chat,
        &conversation,
        "vault_create_folder",
        json!({ "path": "Life" }),
    );
    // The journal's days live in a folder under it from here on.
    let config = vault.join(".memry/config.json");
    let mut settings: Value = std::fs::read_to_string(&config)
        .map_or_else(|_| json!({}), |text| serde_json::from_str(&text).unwrap());
    settings["journalFolder"] = json!("Life/Daily");
    std::fs::write(&config, settings.to_string()).unwrap();
    write(
        &chat,
        &conversation,
        "vault_rename_folder",
        json!({ "old_path": "Life", "new_path": "Home" }),
    );
    chat.wait("the journal folder that followed the rename", |_| {
        settings_heard
            .lock()
            .unwrap()
            .iter()
            .any(|settings| settings["journalFolder"] == "Home/Daily")
    });

    let note = write(
        &chat,
        &conversation,
        "vault_create_note",
        json!({ "title": "Calls", "content_markdown": "- [ ] Call Ana\n" }),
    );
    let created = note["created_tasks"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    assert_eq!(created.len(), 1, "{note}");
    chat.wait("the task the checklist became", |_| {
        tasks_heard
            .lock()
            .unwrap()
            .iter()
            .any(|task| task["id"] == created[0]["id"])
    });
}

/// The folder shortcuts that followed the agent's folder move reach every window as a
/// `keyboard` settings write, as Electron's agent rename broadcasts it (`handles-adapter.ts:367`,
/// `followFolderRenameInShortcuts`, `writeGroupSettings`).
#[test]
fn a_folder_move_announces_the_folder_shortcuts_that_followed_it() {
    let chat = chat();
    let open = chat.mocked.session().current().unwrap();
    let settings = open.vault.app_settings(chat.mocked.store.clone()).unwrap();
    let conversation = chat.create();
    write(
        &chat,
        &conversation,
        "vault_create_folder",
        json!({ "path": "Work/Plans" }),
    );
    let binding = json!({ "key": "1", "modifiers": { "meta": true } });
    let Value::Object(patch) = json!({
        "folderNoteShortcuts": [{ "folder": "Work/Plans", "binding": binding }]
    }) else {
        unreachable!()
    };
    settings.set_group("keyboard", patch).unwrap();
    let settings_heard = heard(&chat, SettingsChangedEvent::NAME);

    write(
        &chat,
        &conversation,
        "vault_rename_folder",
        json!({ "old_path": "Work", "new_path": "Projects" }),
    );

    chat.wait("the keyboard settings write", |_| {
        settings_heard.lock().unwrap().contains(&json!({
            "key": "keyboard",
            "fields": ["folderNoteShortcuts"]
        }))
    });
    assert_eq!(
        settings.get_group("keyboard").unwrap().value["folderNoteShortcuts"],
        json!([{ "folder": "Projects/Plans", "binding": binding }])
    );
}

/// A note write whose checklist lines became tasks asks sync for one push after the call, as
/// Electron's queue does for the rows the write enqueued (`runtime.ts:899`), so the tasks leave
/// the device now instead of at the next 60 s tick (#6234).
#[test]
fn a_write_whose_checklist_became_tasks_requests_one_push() {
    let chat = chat();
    checklists_become_tasks(&chat);
    let passes = counted_passes(&chat.mocked);
    let conversation = chat.create();

    let note = write(
        &chat,
        &conversation,
        "vault_create_note",
        json!({ "title": "Calls", "content_markdown": "- [ ] Call Ana\n- [ ] Call Bo\n" }),
    );
    assert_eq!(
        note["created_tasks"].as_array().map(Vec::len),
        Some(2),
        "{note}"
    );
    one_push(&passes, 1, "the created note's tasks");

    let note = write(
        &chat,
        &conversation,
        "vault_update_note",
        json!({ "id": note["id"], "content_markdown": "- [ ] Call Cy\n", "mode": "append" }),
    );
    assert_eq!(
        note["created_tasks"].as_array().map(Vec::len),
        Some(1),
        "{note}"
    );
    one_push(&passes, 2, "the updated note's tasks");
}

/// A created note asks for one push even when no checklist became a task: its record is an
/// outbox row Electron's queue pushes (`notes/runtime-effects.ts:52`, `runtime.ts:899`).
#[test]
fn a_created_note_without_checklists_requests_one_push() {
    let chat = chat();
    let passes = counted_passes(&chat.mocked);
    let conversation = chat.create();

    let note = write(
        &chat,
        &conversation,
        "vault_create_note",
        json!({ "title": "Plain", "content_markdown": "Just text\n" }),
    );

    assert!(note["created_tasks"].is_null(), "{note}");
    one_push(&passes, 1, "the created note");
}

/// #3551: `notes.exportHtml` through `vault_desktop_write` shows its card, then writes the note
/// where the agent named.
#[test]
fn an_export_asks_and_writes_the_file_the_agent_named() {
    let chat = chat();
    let conversation = chat.create();
    let note = write(
        &chat,
        &conversation,
        "vault_create_note",
        json!({ "title": "Plan", "content_markdown": "Ship the export\n" }),
    );
    let out = tempfile::tempdir().unwrap();
    let target = out.path().join("plan.html");

    let reply = write(
        &chat,
        &conversation,
        "vault_desktop_write",
        json!({
            "operation": "notes.exportHtml",
            "args": [{ "noteId": note["id"], "outputPath": target }],
        }),
    );
    assert_eq!(reply, json!({ "success": true, "path": target }));
    let html = std::fs::read_to_string(&target).unwrap();
    assert!(html.contains("Ship the export"), "{html}");
}

#[test]
fn the_tools_are_electrons_and_only_the_named_ones_are_not_ported() {
    let chat = chat();
    let app = chat.mocked.webview.app_handle().clone();
    let session = chat.mocked.session().inner().clone();
    let open = session.current().unwrap();
    let host = || tools(&app, session.clone(), &open, chat.mocked.store.clone());
    let registry = ToolRegistry::new(Arc::new(host()));
    let tools = host();

    let vector: Value = serde_json::from_str(include_str!(
        "../../../../packages/contracts/test-vectors/agent-mcp/tools.json"
    ))
    .unwrap();
    let electron: Vec<&str> = vector["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    let listed: Vec<&str> = registry.catalog().tools().map(|spec| spec.name()).collect();
    assert_eq!(listed, electron);

    // Arguments that name nothing in the vault: a ported tool refuses them, or reads nothing.
    let probe = json!({ "id": "missing", "path": "probe-nothing", "query": "probe" });
    let unported: BTreeSet<&str> = electron
        .iter()
        .copied()
        .filter(|tool| {
            let answer = tauri::async_runtime::block_on(tools.call(
                tool,
                probe.clone(),
                &CallContext::default(),
            ));
            answer.is_err_and(|error| {
                error
                    .message
                    .ends_with("is not available in this build yet.")
            })
        })
        .collect();
    assert_eq!(unported, BTreeSet::from(UNPORTED));
}
