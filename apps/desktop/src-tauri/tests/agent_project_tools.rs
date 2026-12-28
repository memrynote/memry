//! The agent's project and status writes (`vault_create_project` through
//! `vault_reorder_statuses`, Electron's `tools/write-tools.ts:304-414`), through a chat turn on a
//! mock app over a real vault: each asks through the write gate, lands through the vault's
//! `TasksService`, answers the record as stored, and every window hears the events the app's
//! own `tasks_project_*` commands send. A rename reaches the project's linked notes as the
//! command's does. A delete always asks, auto-accept or not, and its card previews what the
//! delete takes.

use std::sync::Arc;

use memry_desktop::notes::service::NotesService;
use memry_desktop::tasks::project_contract::ProjectLinkItemInput;
use memry_desktop::tasks::service::TasksService;
use memry_tauri::events::{ProjectCreatedEvent, ProjectDeletedEvent, ProjectUpdatedEvent};
use serde_json::{Value, json};
use tauri::Manager as _;
use tauri_specta::Event as _;

use crate::agent_chat::{Chat, Script};
use crate::agent_preview::{pending, preview};
use crate::agent_task_tools::{manage_device_store, refused, tasks};
use crate::agent_tools::{cards, chat, heard, with_source, write};

fn project(tasks: &TasksService, id: &str) -> Value {
    serde_json::to_value(tasks.project(id).unwrap().expect("the project")).unwrap()
}

fn status(tasks: &TasksService, project_id: &str, id: &str) -> Value {
    let statuses = tasks.statuses(project_id).unwrap();
    let status = statuses.into_iter().find(|status| status.id == id);
    serde_json::to_value(status.expect("the status")).unwrap()
}

fn ids(log: &std::sync::Mutex<Vec<Value>>) -> Vec<Value> {
    log.lock()
        .unwrap()
        .iter()
        .map(|event| event["id"].clone())
        .collect()
}

fn id_of(record: &Value) -> String {
    record["id"].as_str().unwrap().to_owned()
}

#[test]
fn every_project_and_status_write_asks_lands_and_is_announced() {
    let chat = chat();
    let tasks = tasks(&chat);
    let created_heard = heard(&chat, ProjectCreatedEvent::NAME);
    let updated_heard = heard(&chat, ProjectUpdatedEvent::NAME);
    let deleted_heard = heard(&chat, ProjectDeletedEvent::NAME);
    let conversation = chat.create();

    let created = write(
        &chat,
        &conversation,
        "vault_create_project",
        json!({ "name": "Garden", "description": "Beds and paths" }),
    );
    let id = id_of(&created);
    assert_eq!(created, with_source(project(&tasks, &id), "project"));
    assert_eq!(created["name"], "Garden");
    assert_eq!(created["description"], "Beds and paths");
    // The schema's default colour, and the default statuses.
    assert_eq!(created["color"], "#6366f1");
    assert!(
        created["statuses"].as_array().unwrap().len() >= 2,
        "{created}"
    );
    chat.wait("the created project", |_| {
        ids(&created_heard) == [json!(id)]
    });

    let updated = write(
        &chat,
        &conversation,
        "vault_update_project",
        json!({ "id": id, "name": "Orchard", "description": null }),
    );
    assert_eq!(updated["name"], "Orchard");
    assert_eq!(updated["description"], Value::Null);
    assert_eq!(updated, with_source(project(&tasks, &id), "project"));
    chat.wait("the updated project", |_| {
        ids(&updated_heard).contains(&json!(id))
    });

    let order = [id.as_str(), "inbox"];
    let reordered = write(
        &chat,
        &conversation,
        "vault_reorder_projects",
        json!({ "project_ids": order, "positions": [0, 1] }),
    );
    assert_eq!(reordered["ids"], json!(order));
    assert_eq!(
        reordered["projects"],
        json!([project(&tasks, &id), project(&tasks, "inbox")])
    );
    assert_eq!(project(&tasks, &id)["position"], 0);
    assert_eq!(project(&tasks, "inbox")["position"], 1);

    let updates_before = ids(&updated_heard).len();
    let added = write(
        &chat,
        &conversation,
        "vault_create_status",
        json!({ "project_id": id, "name": "Blocked", "is_done": false }),
    );
    let status_id = id_of(&added);
    assert_eq!(added, status(&tasks, &id, &status_id));
    assert_eq!(added["projectId"], id.as_str());
    assert_eq!(added["color"], "#6b7280");
    chat.wait("project update after create status", |_| {
        let heard_ids = ids(&updated_heard);
        heard_ids.len() > updates_before && heard_ids.last() == Some(&json!(id))
    });

    let updates_before = ids(&updated_heard).len();
    let renamed = write(
        &chat,
        &conversation,
        "vault_update_status",
        json!({ "id": status_id, "name": "Waiting", "color": "#ff0000" }),
    );
    assert_eq!(renamed["name"], "Waiting");
    assert_eq!(renamed, status(&tasks, &id, &status_id));
    chat.wait("project update after update status", |_| {
        let heard_ids = ids(&updated_heard);
        heard_ids.len() > updates_before && heard_ids.last() == Some(&json!(id))
    });

    let updates_before = ids(&updated_heard).len();
    let first = tasks.statuses(&id).unwrap()[0].id.clone();
    let order = [status_id.as_str(), first.as_str()];
    let reordered = write(
        &chat,
        &conversation,
        "vault_reorder_statuses",
        json!({ "status_ids": order, "positions": [0, 1] }),
    );
    assert_eq!(reordered["ids"], json!(order));
    assert_eq!(
        reordered["statuses"],
        json!([status(&tasks, &id, &status_id), status(&tasks, &id, &first)])
    );
    assert_eq!(status(&tasks, &id, &status_id)["position"], 0);
    chat.wait("project update after reorder statuses", |_| {
        let heard_ids = ids(&updated_heard);
        heard_ids.len() > updates_before && heard_ids.last() == Some(&json!(id))
    });

    let updates_before = ids(&updated_heard).len();
    let gone = write(
        &chat,
        &conversation,
        "vault_delete_status",
        json!({ "id": status_id }),
    );
    assert_eq!(gone, json!({ "id": status_id }));
    assert!(
        tasks
            .statuses(&id)
            .unwrap()
            .iter()
            .all(|status| status.id != status_id)
    );
    chat.wait("project update after delete status", |_| {
        let heard_ids = ids(&updated_heard);
        heard_ids.len() > updates_before && heard_ids.last() == Some(&json!(id))
    });

    let archived = write(
        &chat,
        &conversation,
        "vault_archive_project",
        json!({ "id": id }),
    );
    assert!(archived["archivedAt"].is_string(), "{archived}");
    assert_eq!(archived, with_source(project(&tasks, &id), "project"));

    let deleted = write(
        &chat,
        &conversation,
        "vault_delete_project",
        json!({ "id": id }),
    );
    assert_eq!(deleted, json!({ "id": id }));
    assert!(tasks.project(&id).unwrap().is_none());
    chat.wait("the deleted project", |_| {
        ids(&deleted_heard) == [json!(id)]
    });
}

/// A rename writes the new name into the project's linked markdown notes, as
/// `tasks_project_update` does (`ProjectWrite::finish`).
#[test]
fn a_project_rename_reaches_its_linked_notes() {
    let chat = chat();
    let tasks = tasks(&chat);
    let conversation = chat.create();
    let id = id_of(&write(
        &chat,
        &conversation,
        "vault_create_project",
        json!({ "name": "Garden" }),
    ));
    let note = id_of(&write(
        &chat,
        &conversation,
        "vault_create_note",
        json!({ "title": "Beds", "content_markdown": "Tomatoes\n" }),
    ));
    let open = chat.mocked.session().current().unwrap();
    let app = chat.mocked.webview.app_handle();
    let notes = app.state::<Arc<NotesService>>().inner().clone();
    let link = ProjectLinkItemInput {
        project_id: id.clone(),
        item_type: "note".to_owned(),
        item_id: note,
    };
    let linked = tasks.link_project_item(link).unwrap();
    assert!(linked.finish(&notes, &open, |_| {}).success);
    let file = open.path.join("Beds.md");
    assert!(std::fs::read_to_string(&file).unwrap().contains("Garden"));

    write(
        &chat,
        &conversation,
        "vault_update_project",
        json!({ "id": id, "name": "Orchard" }),
    );
    chat.wait("the renamed note", |_| {
        let text = std::fs::read_to_string(&file).unwrap();
        text.contains("Orchard") && !text.contains("Garden")
    });
}

#[test]
fn a_refused_project_or_status_write_answers_the_services_error() {
    let chat = chat();
    tasks(&chat);
    let cases = [
        (
            "vault_archive_project",
            json!({ "id": "missing" }),
            "Project not found",
        ),
        (
            "vault_delete_project",
            json!({ "id": "inbox" }),
            "Cannot delete the inbox project",
        ),
        (
            "vault_update_status",
            json!({ "id": "missing", "name": "x" }),
            "Status not found",
        ),
        (
            "vault_create_status",
            json!({ "project_id": "missing", "name": "x" }),
            "Failed to create status",
        ),
        (
            "vault_reorder_projects",
            json!({ "project_ids": ["inbox"], "positions": [] }),
            "Failed to reorder projects",
        ),
    ];
    for (tool, args, message) in cases {
        let conversation = chat.create();
        let error = refused(&chat, &conversation, tool, args);
        assert_eq!(error["code"], "INTERNAL", "{tool}");
        assert_eq!(error["message"], message, "{tool}");
    }
}

/// Auto-accept lands a project write with no card, but a project or status delete still asks
/// (Kaan, 18 Nov; 35(a)), and its card previews what the delete takes.
#[test]
fn a_project_or_status_delete_asks_even_when_writes_are_auto_accepted() {
    let chat = chat();
    let _keys = manage_device_store(&chat);
    let tasks = tasks(&chat);
    let conversation = chat.create();
    let id = id_of(&write(
        &chat,
        &conversation,
        "vault_create_project",
        json!({ "name": "Garden" }),
    ));
    write(
        &chat,
        &conversation,
        "vault_create_task",
        json!({ "title": "Dig", "project_id": id }),
    );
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
            "vault_update_project",
            json!({ "id": id, "icon": "leaf" }),
        )),
    );
    let end = chat.ended(sent["turnId"].as_str().unwrap());
    assert_eq!(end["outcome"], "completed");
    assert_eq!(
        cards(&chat).len(),
        raised,
        "an auto-accepted write raised a card"
    );
    assert_eq!(project(&tasks, &id)["icon"], "leaf");

    let status_id = tasks.statuses(&id).unwrap()[0].id.clone();
    let card = pending(
        &chat,
        &conversation,
        "vault_delete_status",
        json!({ "id": status_id }),
    );
    let item = json!({ "type": "status", "id": status_id, "title": status_id, "context": null });
    assert_eq!(
        preview(&chat, &conversation, &card).unwrap()["preview"],
        json!({
            "kind": "loss",
            "item": item,
            "intent": "delete",
            "fields": [],
            "body": null,
            "loss": [],
            "destructive": true,
        })
    );
    let answered = chat.results().len();
    chat.approve(&conversation, &card);
    chat.wait("the approved status delete", |chat| {
        chat.results().len() > answered
    });

    let card = pending(
        &chat,
        &conversation,
        "vault_delete_project",
        json!({ "id": id }),
    );
    assert_eq!(
        preview(&chat, &conversation, &card).unwrap(),
        json!({
            "title": "Garden",
            "current": "",
            "candidate": "",
            "preview": {
                "kind": "loss",
                "item": { "type": "project", "id": id, "title": "Garden", "context": null },
                "intent": "delete",
                "fields": [],
                "body": null,
                "loss": ["tasks:1"],
                "destructive": true,
            },
        })
    );
    assert!(
        tasks.project(&id).unwrap().is_some(),
        "the delete ran before Allow"
    );
    let answered = chat.results().len();
    chat.approve(&conversation, &card);
    chat.wait("the approved project delete", |chat| {
        chat.results().len() > answered
    });
    assert!(tasks.project(&id).unwrap().is_none());
}

/// The cards of the other project and status writes name the item and the fields it moves.
#[test]
fn a_project_or_status_write_card_previews_the_fields_it_moves() {
    let chat = chat();
    let _keys = manage_device_store(&chat);
    tasks(&chat);
    let conversation = chat.create();
    let id = id_of(&write(
        &chat,
        &conversation,
        "vault_create_project",
        json!({ "name": "Garden", "color": "#112233" }),
    ));
    let fields = |chat: &Chat, tool, args| {
        let conversation = chat.create();
        let card = pending(chat, &conversation, tool, args);
        preview(chat, &conversation, &card).unwrap()["preview"].clone()
    };

    let create = fields(
        &chat,
        "vault_create_project",
        json!({ "name": "Orchard", "description": "Trees" }),
    );
    assert_eq!(create["kind"], "fields");
    assert_eq!(create["intent"], "create");
    assert_eq!(
        create["item"],
        json!({ "type": "project", "id": null, "title": "Orchard", "context": null })
    );
    assert_eq!(
        create["fields"],
        json!([
            { "key": "description", "before": null, "after": "Trees" },
            { "key": "color", "before": null, "after": "#6366f1" },
        ])
    );

    let update = fields(
        &chat,
        "vault_update_project",
        json!({ "id": id, "name": "Grove", "color": "#112233" }),
    );
    assert_eq!(update["intent"], "update");
    assert_eq!(
        update["item"],
        json!({ "type": "project", "id": id, "title": "Garden", "context": null })
    );
    assert_eq!(
        update["fields"],
        json!([{ "key": "name", "before": "Garden", "after": "Grove" }])
    );

    let archive = fields(&chat, "vault_archive_project", json!({ "id": id }));
    assert_eq!(
        archive["fields"],
        json!([{ "key": "archived_at", "before": null, "after": "now" }])
    );

    let reorder = fields(
        &chat,
        "vault_reorder_projects",
        json!({ "project_ids": [id, "inbox"], "positions": [1, 0] }),
    );
    assert_eq!(reorder["intent"], "reorder");
    assert_eq!(
        reorder["item"],
        json!({ "type": "project", "id": null, "title": "2", "context": null })
    );
    assert_eq!(
        reorder["fields"],
        json!([{ "key": "order", "before": null, "after": format!("{id}, inbox") }])
    );

    let create = fields(
        &chat,
        "vault_create_status",
        json!({ "project_id": id, "name": "Blocked", "is_done": true }),
    );
    assert_eq!(
        create["item"],
        json!({ "type": "status", "id": null, "title": "Blocked", "context": id })
    );
    assert_eq!(
        create["fields"],
        json!([
            { "key": "color", "before": null, "after": "#6b7280" },
            { "key": "is_done", "before": null, "after": "true" },
        ])
    );

    let update = fields(
        &chat,
        "vault_update_status",
        json!({ "id": "s1", "position": 2, "is_default": true }),
    );
    assert_eq!(
        update["item"],
        json!({ "type": "status", "id": "s1", "title": "s1", "context": null })
    );
    assert_eq!(
        update["fields"],
        json!([
            { "key": "position", "before": null, "after": "2" },
            { "key": "is_default", "before": null, "after": "true" },
        ])
    );

    let reorder = fields(
        &chat,
        "vault_reorder_statuses",
        json!({ "status_ids": ["s1"], "positions": [0] }),
    );
    assert_eq!(reorder["item"]["type"], "status");
    assert_eq!(reorder["item"]["title"], "1");
}

/// `build-change-preview.test.ts:330`: a project with no tasks or links loses nothing, and its
/// delete card still says it is destructive and names it.
#[test]
fn an_empty_project_delete_card_lists_no_loss() {
    let chat = chat();
    let _keys = manage_device_store(&chat);
    tasks(&chat);
    let conversation = chat.create();
    let id = id_of(&write(
        &chat,
        &conversation,
        "vault_create_project",
        json!({ "name": "Empty" }),
    ));
    let conversation = chat.create();
    let card = pending(
        &chat,
        &conversation,
        "vault_delete_project",
        json!({ "id": id }),
    );
    let preview = preview(&chat, &conversation, &card).unwrap()["preview"].clone();
    assert_eq!(preview["kind"], "loss");
    assert_eq!(preview["loss"], json!([]));
    assert_eq!(preview["destructive"], true);
    assert_eq!(preview["item"]["title"], "Empty");
}
