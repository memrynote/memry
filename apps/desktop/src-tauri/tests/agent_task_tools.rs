//! The agent's task writes (`vault_create_task` through `vault_convert_subtask_to_task` and
//! `vault_update_task`, Electron's `tools/write-tools.ts:166-300`, `:620-632`), through a chat
//! turn on a mock app over a real vault: each asks through the write gate, lands through the
//! vault's `TasksService`, answers the task as stored, and every window hears the events the
//! app's own `tasks_*` commands send. A delete always asks, auto-accept or not, and its card
//! previews what the delete takes.

use std::sync::Arc;

use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore as _, SecureStoreKey};
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore, Store, StoreFactory};
use memry_desktop::session::OpenVault;
use memry_desktop::tasks::service::TasksService;
use memry_tauri::events::{
    TaskCompletedEvent, TaskCreatedEvent, TaskDeletedEvent, TaskMovedEvent, TaskReorderedEvent,
    TaskUpdatedEvent,
};
use serde_json::{Value, json};
use tauri::Manager as _;
use tauri_specta::Event as _;

use crate::agent_chat::{Chat, Script};
use crate::agent_preview::{pending, preview};
use crate::agent_tools::{cards, chat, heard, with_source, write};
use crate::support::WAIT;

/// One in-memory keychain, shared by every build.
struct Keychain(Store);

impl StoreFactory for Keychain {
    fn build(&self) -> keyring_core::Result<Store> {
        Ok(self.0.clone())
    }
}

/// The app's device identity store, which `agent_preview_diff` opens the vault's tasks with, as
/// the `tasks_*` commands do, holding the agent's signing key. Keep the directory alive.
pub(crate) fn manage_device_store(chat: &Chat) -> tempfile::TempDir {
    let keys = tempfile::tempdir().unwrap();
    let keychain = Keychain(keyring_core::mock::Store::new().unwrap());
    let keyring = Arc::new(KeyringStore::with_factory(keychain, None, WAIT));
    let store = Arc::new(DeviceIdentityStore::with_probe(
        &keyring,
        keys.path(),
        || false,
    ));
    let (_, secret) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .unwrap();
    chat.mocked.webview.app_handle().manage(store);
    keys
}

fn open(chat: &Chat) -> OpenVault {
    chat.mocked.session().current().unwrap()
}

/// The vault's tasks, with its Inbox seeded as every open seeds it.
pub(crate) fn tasks(chat: &Chat) -> TasksService {
    let open = open(chat);
    let store = chat.mocked.store.clone();
    open.vault
        .tasks(store.clone())
        .unwrap()
        .ensure_inbox()
        .unwrap();
    TasksService::open(&open, store).unwrap()
}

fn stored(tasks: &TasksService, id: &str) -> Value {
    serde_json::to_value(tasks.get(id).unwrap().expect("the task")).unwrap()
}

fn ids(log: &std::sync::Mutex<Vec<Value>>) -> Vec<Value> {
    log.lock()
        .unwrap()
        .iter()
        .map(|event| event["id"].clone())
        .collect()
}

/// Runs `tool` with `args` in a turn, allows its card, and returns the refusal's `{code, message}`.
pub(crate) fn refused(chat: &Chat, conversation: &str, tool: &'static str, args: Value) -> Value {
    let card = pending(chat, conversation, tool, args);
    let answered = chat.results().len();
    chat.approve(conversation, &card);
    chat.wait("the refused write", |chat| chat.results().len() > answered);
    let answer = chat.results().pop().unwrap();
    assert_eq!(answer["isError"], true, "{tool}: {answer}");
    serde_json::from_str(answer["content"][0]["text"].as_str().unwrap()).unwrap()
}

#[test]
fn every_task_write_asks_lands_and_is_announced() {
    let chat = chat();
    let tasks = tasks(&chat);
    let created_heard = heard(&chat, TaskCreatedEvent::NAME);
    let updated_heard = heard(&chat, TaskUpdatedEvent::NAME);
    let completed_heard = heard(&chat, TaskCompletedEvent::NAME);
    let moved_heard = heard(&chat, TaskMovedEvent::NAME);
    let reordered_heard = heard(&chat, TaskReorderedEvent::NAME);
    let deleted_heard = heard(&chat, TaskDeletedEvent::NAME);
    let conversation = chat.create();

    // No project: the Inbox. `due` and `notes` stand in for `due_date` and `description`.
    let task = write(
        &chat,
        &conversation,
        "vault_create_task",
        json!({ "title": "Call Ana", "due": "2030-05-01", "notes": "about the trip", "priority": 2 }),
    );
    let id = task["id"].as_str().unwrap().to_owned();
    assert_eq!(task, with_source(stored(&tasks, &id), "task"));
    assert_eq!(task["projectId"], "inbox");
    assert_eq!(task["dueDate"], "2030-05-01");
    assert_eq!(task["description"], "about the trip");
    assert_eq!(task["priority"], 2);
    chat.wait("the created task", |_| ids(&created_heard) == [json!(id)]);

    let parent = write(
        &chat,
        &conversation,
        "vault_create_task",
        json!({ "title": "Trip" }),
    );
    let parent_id = parent["id"].as_str().unwrap().to_owned();

    let task = write(
        &chat,
        &conversation,
        "vault_update_task",
        json!({ "id": id, "title": "Call Ana back", "due_date": null, "due": "2030-06-01" }),
    );
    // `due_date` wins over `due` when the call carries it, `null` included.
    assert_eq!(task["title"], "Call Ana back");
    assert_eq!(task["dueDate"], Value::Null);
    assert_eq!(task, with_source(stored(&tasks, &id), "task"));

    let task = write(
        &chat,
        &conversation,
        "vault_complete_task",
        json!({ "id": id, "completed_at": "2030-05-02T10:00:00.000Z" }),
    );
    assert_eq!(task["completedAt"], "2030-05-02T10:00:00.000Z");
    chat.wait("the completed task", |_| {
        ids(&completed_heard) == [json!(id)]
    });

    let task = write(
        &chat,
        &conversation,
        "vault_uncomplete_task",
        json!({ "id": id }),
    );
    assert_eq!(task["completedAt"], Value::Null);

    // `status` `completed` completes; any other field of that call is left alone.
    let task = write(
        &chat,
        &conversation,
        "vault_update_task",
        json!({ "id": id, "status": "completed", "title": "ignored" }),
    );
    assert!(task["completedAt"].is_string(), "{task}");
    assert_eq!(task["title"], "Call Ana back");
    let task = write(
        &chat,
        &conversation,
        "vault_update_task",
        json!({ "id": id, "status": "open" }),
    );
    assert_eq!(task["completedAt"], Value::Null);

    let task = write(
        &chat,
        &conversation,
        "vault_archive_task",
        json!({ "id": id }),
    );
    assert!(task["archivedAt"].is_string(), "{task}");
    let task = write(
        &chat,
        &conversation,
        "vault_unarchive_task",
        json!({ "id": id }),
    );
    assert_eq!(task["archivedAt"], Value::Null);

    let task = write(
        &chat,
        &conversation,
        "vault_convert_task_to_subtask",
        json!({ "task_id": id, "parent_id": parent_id }),
    );
    assert_eq!(task["parentId"], parent_id.as_str());
    let task = write(
        &chat,
        &conversation,
        "vault_convert_subtask_to_task",
        json!({ "id": id }),
    );
    assert_eq!(task["parentId"], Value::Null);

    let task = write(
        &chat,
        &conversation,
        "vault_move_task",
        json!({ "task_id": id, "target_parent_id": parent_id, "position": 0 }),
    );
    assert_eq!(task["parentId"], parent_id.as_str());
    chat.wait("the moved task", |_| ids(&moved_heard) == [json!(id)]);

    let copy = write(
        &chat,
        &conversation,
        "vault_duplicate_task",
        json!({ "id": parent_id }),
    );
    let copy_id = copy["id"].as_str().unwrap().to_owned();
    assert_ne!(copy_id, parent_id);
    assert_eq!(copy, with_source(stored(&tasks, &copy_id), "task"));

    let order = [copy_id.as_str(), parent_id.as_str()];
    let reordered = write(
        &chat,
        &conversation,
        "vault_reorder_tasks",
        json!({ "task_ids": order, "positions": [0, 1] }),
    );
    assert_eq!(reordered["ids"], json!(order));
    assert_eq!(
        reordered["tasks"],
        json!([stored(&tasks, &copy_id), stored(&tasks, &parent_id)])
    );
    assert_eq!(stored(&tasks, &copy_id)["position"], 0);
    chat.wait("the reorder", |_| {
        reordered_heard
            .lock()
            .unwrap()
            .iter()
            .any(|event| event["taskIds"] == json!(order))
    });

    let deleted = write(
        &chat,
        &conversation,
        "vault_delete_task",
        json!({ "id": id }),
    );
    assert_eq!(deleted, json!({ "id": id }));
    assert!(tasks.get(&id).unwrap().is_none());
    chat.wait("the deleted task", |_| {
        ids(&deleted_heard).contains(&json!(id))
    });
    assert!(!ids(&updated_heard).is_empty());
}

#[test]
fn a_refused_task_write_answers_the_services_error() {
    let chat = chat();
    tasks(&chat);
    let conversation = chat.create();

    let error = refused(
        &chat,
        &conversation,
        "vault_complete_task",
        json!({ "id": "missing" }),
    );
    assert_eq!(error["code"], "INTERNAL");
    assert_eq!(error["message"], "Task not found");

    let second = chat.create();
    let error = refused(
        &chat,
        &second,
        "vault_create_task",
        json!({ "title": "Nowhere", "project_id": "no-such-project" }),
    );
    assert_eq!(error["message"], "Failed to create task");
}

/// Auto-accept lands a task write with no card, but a delete still asks (Kaan, 18 Nov; 35(a)),
/// and its card previews the description and due date the delete takes.
#[test]
fn a_task_delete_asks_even_when_writes_are_auto_accepted() {
    let chat = chat();
    let _keys = manage_device_store(&chat);
    let tasks = tasks(&chat);
    let conversation = chat.create();
    let id = write(
        &chat,
        &conversation,
        "vault_create_task",
        json!({ "title": "Pay rent", "due_date": "2030-05-01", "description": "  Bank  transfer\n" }),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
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
        Some(Script::Write("vault_complete_task", json!({ "id": id }))),
    );
    let end = chat.ended(sent["turnId"].as_str().unwrap());
    assert_eq!(end["outcome"], "completed");
    assert_eq!(
        cards(&chat).len(),
        raised,
        "an auto-accepted write raised a card"
    );
    assert!(stored(&tasks, &id)["completedAt"].is_string());

    let card = pending(
        &chat,
        &conversation,
        "vault_delete_task",
        json!({ "id": id }),
    );
    let item = json!({ "type": "task", "id": id, "title": "Pay rent", "context": "inbox" });
    assert_eq!(
        preview(&chat, &conversation, &card).unwrap(),
        json!({
            "title": "Pay rent",
            "current": "",
            "candidate": "",
            "preview": {
                "kind": "loss",
                "item": item,
                "intent": "delete",
                "fields": [],
                "body": null,
                "loss": ["excerpt:Bank transfer", "due:2030-05-01"],
                "destructive": true,
            },
        })
    );
    assert!(
        tasks.get(&id).unwrap().is_some(),
        "the delete ran before Allow"
    );
    let answered = chat.results().len();
    chat.approve(&conversation, &card);
    chat.wait("the approved delete", |chat| {
        chat.results().len() > answered
    });
    assert!(tasks.get(&id).unwrap().is_none());
}

/// The cards of the other task writes name the task and the fields the write moves.
#[test]
fn a_task_write_card_previews_the_fields_it_moves() {
    let chat = chat();
    let _keys = manage_device_store(&chat);
    tasks(&chat);
    let conversation = chat.create();
    let id = write(
        &chat,
        &conversation,
        "vault_create_task",
        json!({ "title": "Plan", "priority": 1 }),
    )["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let fields = |chat: &Chat, conversation: &str, tool, args| {
        let card = pending(chat, conversation, tool, args);
        preview(chat, conversation, &card).unwrap()["preview"].clone()
    };

    let update = fields(
        &chat,
        &conversation,
        "vault_update_task",
        json!({ "id": id, "priority": 3, "title": "Plan", "due": "2030-01-02" }),
    );
    assert_eq!(update["kind"], "fields");
    assert_eq!(update["intent"], "update");
    assert_eq!(
        update["item"],
        json!({ "type": "task", "id": id, "title": "Plan", "context": "inbox" })
    );
    assert_eq!(
        update["fields"],
        json!([
            { "key": "due_date", "before": null, "after": "2030-01-02" },
            { "key": "priority", "before": "1", "after": "3" },
        ])
    );

    // One card at a time per conversation: each next card gets its own.
    let second = chat.create();
    let complete = fields(&chat, &second, "vault_complete_task", json!({ "id": id }));
    assert_eq!(
        complete["fields"],
        json!([{ "key": "completed_at", "before": null, "after": "now" }])
    );

    let third = chat.create();
    let create = fields(
        &chat,
        &third,
        "vault_create_task",
        json!({ "title": "New", "tags": ["a", "b"], "notes": "n" }),
    );
    assert_eq!(create["intent"], "create");
    assert_eq!(
        create["item"],
        json!({ "type": "task", "id": null, "title": "New", "context": null })
    );
    assert_eq!(
        create["fields"],
        json!([
            { "key": "tags", "before": null, "after": "a, b" },
            { "key": "description", "before": null, "after": "n" },
        ])
    );

    let fourth = chat.create();
    let reorder = fields(
        &chat,
        &fourth,
        "vault_reorder_tasks",
        json!({ "task_ids": [id, "x"], "positions": [1, 0] }),
    );
    assert_eq!(reorder["intent"], "reorder");
    assert_eq!(reorder["item"]["title"], "2");
    assert_eq!(
        reorder["fields"],
        json!([{ "key": "order", "before": null, "after": format!("{id}, x") }])
    );
}

/// `build-change-preview.test.ts:167,186,198`: an update card lists only the columns that move,
/// reads a key the call left out as leave alone, and prints a priority of 0 as set.
#[test]
fn a_task_update_card_lists_only_what_moves_and_leaves_absent_keys_alone() {
    let chat = chat();
    let _keys = manage_device_store(&chat);
    let tasks = tasks(&chat);
    let conversation = chat.create();
    let title = "Ship the preview API";
    let created = write(
        &chat,
        &conversation,
        "vault_create_task",
        json!({ "title": title, "due_date": "2026-10-12", "priority": 0 }),
    );
    let id = created["id"].as_str().unwrap().to_owned();
    let task = stored(&tasks, &id);
    let todo = task["statusId"].as_str().unwrap().to_owned();
    let doing = tasks
        .statuses(task["projectId"].as_str().unwrap())
        .unwrap()
        .into_iter()
        .map(|status| status.id)
        .find(|status| *status != todo)
        .expect("a second status");
    let fields = |args: Value| {
        let conversation = chat.create();
        let card = pending(&chat, &conversation, "vault_update_task", args);
        preview(&chat, &conversation, &card).unwrap()["preview"]["fields"].clone()
    };

    assert_eq!(
        fields(json!({ "id": id, "title": title, "due_date": "2026-10-15", "status_id": doing })),
        json!([
            { "key": "status", "before": todo, "after": doing },
            { "key": "due_date", "before": "2026-10-12", "after": "2026-10-15" },
        ])
    );
    assert_eq!(
        fields(json!({ "id": id, "title": "Renamed" })),
        json!([{ "key": "title", "before": title, "after": "Renamed" }])
    );
    assert_eq!(
        fields(json!({ "id": id, "priority": 2 })),
        json!([{ "key": "priority", "before": "0", "after": "2" }])
    );
}
