//! The vault tools the app gives its agent (`shell::agent` over `shell::agent_tools`, Step 28, #3545),
//! through a chat turn on a mock app over a real vault: every note and folder write Electron's
//! `buildWriteTools` registers and the notes owner serves (`vault_create_note` to
//! `vault_move_to_folder`) asks through the write gate and lands in the vault, and the app hears
//! its effects. The tool list is Electron's (`ALL_TOOL_NAMES`, `tools/schemas.ts:792`, through
//! the generated `tools.json`), and the tools not ported yet are exactly [`UNPORTED`].

use std::collections::BTreeSet;
use std::path::Path;
use std::sync::{Arc, Mutex};

use memry_core::seams::secure_store::SecureStore;
use memry_desktop::agent::mcp::{CallContext, ToolRegistry, VaultToolHost as _};
use memry_desktop::agent::runtime::AgentEvent;
use memry_desktop::agent::tools::{DesktopToolHost, FileViewer};
use memry_desktop::services::image_processing::ImageService;
use memry_desktop::session::{OpenVault, Session};
use memry_tauri::events::NoteTagsChangedEvent;
use memry_tauri::shell::agent_tools::with_app_writes;
use serde_json::{Value, json};
use tauri::test::MockRuntime;
use tauri::{AppHandle, Listener as _, Manager as _};
use tauri_specta::Event as _;

use crate::agent_chat::{Chat, Script, chat_on};

/// Electron's tools that answer "not available in this build yet" here: the task, project,
/// status, journal, inbox, tag, bulk note, cursor, canvas, artifact and desktop API writes, and
/// the current-note and desktop API reads, each ported by a later stage of Step 28.
const UNPORTED: [&str; 48] = [
    "vault_get_current_note",
    "vault_desktop_read",
    "vault_desktop_describe",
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
    "vault_update_journal_entry",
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

/// The host `shell::agent` builds for `open`.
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
    let tools = DesktopToolHost::new(session, open.vault_id.clone(), store).with_file_view(viewer);
    with_app_writes(app, tools)
}

/// A chat whose agent calls the tools the app builds.
fn chat() -> Chat {
    chat_on(
        Some(Box::new(|app, open, store| {
            let session = app.state::<Session>().inner().clone();
            Arc::new(tools(app, session, open, store))
        })),
        |_, _| None,
    )
}

fn cards(chat: &Chat) -> Vec<String> {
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
fn write(chat: &Chat, conversation: &str, tool: &'static str, args: Value) -> Value {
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

fn exists(vault: &Path, rel: &str) -> bool {
    vault.join(rel).exists()
}

#[test]
fn every_ported_note_and_folder_write_asks_and_lands_in_the_vault() {
    let chat = chat();
    let vault = chat.mocked.vault.clone();
    let tags_heard = Arc::new(Mutex::new(0));
    let heard = Arc::clone(&tags_heard);
    chat.mocked
        .webview
        .listen_any(NoteTagsChangedEvent::NAME, move |_| {
            *heard.lock().unwrap() += 1;
        });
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
        *tags_heard.lock().unwrap() > 0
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
