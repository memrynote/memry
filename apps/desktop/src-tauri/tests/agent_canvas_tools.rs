//! The agent's canvas writes (`vault_add_canvas_item` through `vault_edit_canvas_elements`,
//! Electron's `tools/write-tools.ts:702-788`), through a chat turn on a mock app over a real
//! vault: each asks through the write gate. A create lands in the vault's canvases and every
//! window hears it; the card and element writes reach the window that has the canvas open, else
//! the turn's, as `agent_mcp:canvas_write` requests a scripted page answers, and the tool answers
//! Electron's outcome. An element delete always asks, auto-accept or not, and its card is a loss.

use memry_desktop::canvas::live::LiveCanvases;
use memry_desktop::canvas::service::{CanvasCreateInput, CanvasService};
use memry_desktop::session::OpenVault;
use memry_tauri::events::CanvasCreatedEvent;
use serde_json::{Value, json};
use tauri::Manager as _;
use tauri_specta::Event as _;

use crate::agent_chat::{Chat, Script};
use crate::agent_preview::{pending, preview};
use crate::agent_renderer_rpc::{page, window};
use crate::agent_task_tools::manage_device_store;
use crate::agent_tools::{cards, chat, heard, write};

const CHANNEL: &str = "agent_mcp:canvas_write";

fn open(chat: &Chat) -> OpenVault {
    chat.mocked.session().current().unwrap()
}

fn canvases(chat: &Chat) -> CanvasService {
    CanvasService::open(&open(chat), chat.mocked.store.clone()).unwrap()
}

/// A canvas titled `title` at the vault's root; its id.
fn board(chat: &Chat, title: &str) -> String {
    let input = CanvasCreateInput {
        title: Some(title.to_owned()),
        ..CanvasCreateInput::default()
    };
    canvases(chat).create(&input, 1).unwrap().canvas.summary.id
}

fn note(chat: &Chat, conversation: &str) -> String {
    let args = json!({ "title": "Idea", "content_markdown": "body\n" });
    let note = write(chat, conversation, "vault_create_note", args);
    note["id"].as_str().unwrap().to_owned()
}

/// What the renderer's responder answers for `request`: every card applied, two drawn elements,
/// and every edited element updated or deleted.
fn renderer_answer(request: &Value) -> Value {
    let mut answer = json!({
        "ok": true,
        "applied": [],
        "skipped": [],
        "updatedAt": 7,
        "tooLarge": false,
        "path": "headless",
    });
    match request["op"].as_str().unwrap() {
        "add" => answer["applied"] = request["items"].clone(),
        "remove" => {
            let skip = json!({ "ref": request["items"][0], "reason": "not-on-canvas" });
            answer["skipped"] = json!([skip]);
        }
        "draw" => {
            answer["elements"] = json!({
                "refs": { "idea": "el-1" },
                "createdIds": ["el-1", "el-2"],
                "updatedIds": [],
                "deletedIds": [],
                "missingIds": [],
            });
        }
        _ => {
            let ids = |delete: bool| -> Vec<Value> {
                let edits = request["edits"].as_array().unwrap();
                let picked = edits
                    .iter()
                    .filter(|edit| (edit["delete"] == true) == delete);
                picked.map(|edit| edit["elementId"].clone()).collect()
            };
            answer["elements"] = json!({
                "refs": {},
                "createdIds": [],
                "updatedIds": ids(false),
                "deletedIds": ids(true),
                "missingIds": [],
            });
        }
    }
    answer
}

/// Runs `tool` with `args` in a turn, allows its card, and returns the refusal's `{code, message}`.
fn refused(chat: &Chat, conversation: &str, tool: &'static str, args: Value) -> Value {
    let card = pending(chat, conversation, tool, args);
    let answered = chat.results().len();
    chat.approve(conversation, &card);
    chat.wait("the refused write", |chat| chat.results().len() > answered);
    let answer = chat.results().pop().unwrap();
    assert_eq!(answer["isError"], true, "{tool}: {answer}");
    serde_json::from_str(answer["content"][0]["text"].as_str().unwrap()).unwrap()
}

#[test]
fn every_canvas_write_asks_lands_and_answers_electrons_outcome() {
    let chat = chat();
    let requests = page(&chat.mocked.webview, |channel, request| {
        (channel == CHANNEL).then(|| renderer_answer(request))
    });
    let created_heard = heard(&chat, CanvasCreatedEvent::NAME);
    let conversation = chat.create();

    let canvas = write(
        &chat,
        &conversation,
        "vault_create_canvas",
        json!({ "title": "Board" }),
    );
    let id = canvas["id"].as_str().unwrap().to_owned();
    assert_eq!(canvas["title"], "Board");
    assert!(canvas["scene"].is_string(), "{canvas}");
    assert_eq!(canvas.get("sha256"), None, "{canvas}");
    let listed = canvases(&chat).list().unwrap();
    assert_eq!(listed.iter().map(|c| &c.id).collect::<Vec<_>>(), [&id]);
    chat.wait("the created canvas", |_| {
        created_heard.lock().unwrap().len() == 1
    });
    assert_eq!(created_heard.lock().unwrap()[0]["canvas"]["id"], id);

    // Named by its title, as `vault_read_canvas` names it.
    let note = note(&chat, &conversation);
    let added = write(
        &chat,
        &conversation,
        "vault_add_canvas_item",
        json!({ "canvas_id": "board", "items": [{ "entity_type": "note", "entity_id": note }] }),
    );
    let card = json!({ "entity_type": "note", "entity_id": note });
    assert_eq!(
        added,
        json!({ "canvas_id": id, "applied": [card], "skipped": [], "updated_at": 7, "too_large": false })
    );
    let item = json!({ "entityType": "note", "entityId": note });
    assert_eq!(
        requests.lock().unwrap().pop(),
        Some((
            CHANNEL.to_owned(),
            json!({ "canvasId": id, "op": "add", "items": [item] })
        ))
    );

    let removed = write(
        &chat,
        &conversation,
        "vault_remove_canvas_item",
        json!({ "canvas_id": id, "entity_type": "task", "entity_id": "t-1" }),
    );
    let skip = json!({ "entity_type": "task", "entity_id": "t-1", "reason": "not-on-canvas" });
    assert_eq!(removed["applied"], json!([]));
    assert_eq!(removed["skipped"], json!([skip]));
    let request = requests.lock().unwrap().pop().unwrap().1;
    let task = json!({ "entityType": "task", "entityId": "t-1" });
    assert_eq!(
        request,
        json!({ "canvasId": id, "op": "remove", "items": [task] })
    );

    let elements = json!([
        { "ref": "idea", "type": "rectangle", "x": 0, "y": 0, "width": 200, "height": 80, "text": "Idea" },
        { "ref": "ship", "type": "ellipse", "x": 320, "y": 0, "width": 160, "height": 80 },
        { "type": "arrow", "start": { "ref": "idea" }, "end": { "ref": "ship" } },
    ]);
    let drawn = write(
        &chat,
        &conversation,
        "vault_draw_on_canvas",
        json!({ "canvas_id": id, "elements": elements }),
    );
    assert_eq!(
        drawn,
        json!({
            "canvas_id": id,
            "refs": { "idea": "el-1" },
            "created_ids": ["el-1", "el-2"],
            "updated_ids": [],
            "deleted_ids": [],
            "missing_ids": [],
            "updated_at": 7,
            "too_large": false,
        })
    );
    let request = requests.lock().unwrap().pop().unwrap().1;
    assert_eq!(request["op"], "draw");
    assert_eq!(request["elements"], elements);

    let edits = json!([{ "elementId": "el-1", "text": "Better idea" }]);
    let edited = write(
        &chat,
        &conversation,
        "vault_edit_canvas_elements",
        json!({ "canvas_id": id, "edits": edits }),
    );
    assert_eq!(edited["updated_ids"], json!(["el-1"]));
    assert_eq!(edited["deleted_ids"], json!([]));
    let request = requests.lock().unwrap().pop().unwrap().1;
    assert_eq!(
        request,
        json!({ "canvasId": id, "op": "edit", "edits": edits })
    );
}

#[test]
fn a_write_reaches_the_window_that_has_the_canvas_open() {
    let chat = chat();
    let app = chat.mocked.webview.app_handle().clone();
    let at_main = page(&chat.mocked.webview, |_, request| {
        Some(renderer_answer(request))
    });
    let aux = window(&app, "aux");
    let at_aux = page(&aux, |_, request| Some(renderer_answer(request)));
    let id = board(&chat, "Board");
    app.manage(LiveCanvases::default());
    app.state::<LiveCanvases>().open(&id, "aux");
    let conversation = chat.create();

    let edits = json!([{ "elementId": "e-1", "x": 10 }]);
    write(
        &chat,
        &conversation,
        "vault_edit_canvas_elements",
        json!({ "canvas_id": id, "edits": edits }),
    );
    assert_eq!(at_aux.lock().unwrap().len(), 1);
    assert!(at_main.lock().unwrap().is_empty());

    // The editor closed: the turn's window takes the write.
    app.state::<LiveCanvases>().close(&id, "aux");
    write(
        &chat,
        &conversation,
        "vault_edit_canvas_elements",
        json!({ "canvas_id": id, "edits": edits }),
    );
    assert_eq!(at_aux.lock().unwrap().len(), 1);
    assert_eq!(at_main.lock().unwrap().len(), 1);
}

#[test]
fn a_write_reaches_the_other_window_after_one_closes_the_canvas() {
    let chat = chat();
    let app = chat.mocked.webview.app_handle().clone();
    let at_main = page(&chat.mocked.webview, |_, request| {
        Some(renderer_answer(request))
    });
    let aux = window(&app, "aux");
    let at_aux = page(&aux, |_, request| Some(renderer_answer(request)));
    let w2 = window(&app, "w2");
    let at_w2 = page(&w2, |_, request| Some(renderer_answer(request)));
    let id = board(&chat, "Board");
    app.manage(LiveCanvases::default());
    let live = app.state::<LiveCanvases>();
    live.open(&id, "aux");
    live.open(&id, "w2");
    live.close(&id, "w2");
    let conversation = chat.create();

    let edits = json!([{ "elementId": "e-1", "x": 10 }]);
    let args = json!({ "canvas_id": id, "edits": edits });
    write(
        &chat,
        &conversation,
        "vault_edit_canvas_elements",
        args.clone(),
    );
    assert_eq!(at_aux.lock().unwrap().len(), 1);
    assert!(at_w2.lock().unwrap().is_empty());
    assert!(at_main.lock().unwrap().is_empty());

    // No editor has it: the turn's window writes the file headless.
    live.close(&id, "aux");
    write(&chat, &conversation, "vault_edit_canvas_elements", args);
    assert_eq!(at_aux.lock().unwrap().len(), 1);
    assert_eq!(at_main.lock().unwrap().len(), 1);
}

#[test]
fn a_refused_canvas_write_reaches_no_window() {
    let chat = chat();
    let requests = page(&chat.mocked.webview, |_, request| {
        Some(renderer_answer(request))
    });
    let id = board(&chat, "Board");
    board(&chat, "Twin");
    board(&chat, "Twin");
    let conversation = chat.create();

    // `assertEntityExists`: no card for an entity that is not there.
    let missing =
        json!({ "canvas_id": id, "items": [{ "entity_type": "note", "entity_id": "ghost" }] });
    let error = refused(&chat, &conversation, "vault_add_canvas_item", missing);
    assert_eq!(error["code"], "NOT_FOUND");
    assert_eq!(error["message"], "note ghost not found");

    // A bare title naming two canvases is refused with both.
    let edits = json!([{ "elementId": "e-1", "x": 1 }]);
    let ambiguous = json!({ "canvas_id": "Twin", "edits": edits });
    let error = refused(
        &chat,
        &conversation,
        "vault_edit_canvas_elements",
        ambiguous,
    );
    assert_eq!(error["code"], "VALIDATION");
    assert_eq!(error["details"]["candidates"].as_array().unwrap().len(), 2);

    // `assertSpatialCanvasEnabled`, before the canvas is touched.
    let open = open(&chat);
    open.vault
        .app_settings(chat.mocked.store.clone())
        .unwrap()
        .set_path("features.spatialCanvas", json!(false))
        .unwrap();
    let error = refused(
        &chat,
        &conversation,
        "vault_create_canvas",
        json!({ "title": "Off" }),
    );
    assert_eq!(error["code"], "PERMISSION_DENIED");
    assert_eq!(
        error["message"],
        "Spatial Canvas is disabled — enable it in Settings → Features."
    );
    assert_eq!(canvases(&chat).list().unwrap().len(), 3);
    assert!(requests.lock().unwrap().is_empty());
}

#[test]
fn a_window_refusal_is_the_tools_error() {
    let chat = chat();
    page(&chat.mocked.webview, |_, _| {
        Some(
            json!({ "ok": false, "error": { "code": "CANVAS_WRITE_ERROR", "message": "Canvas c not found" } }),
        )
    });
    let id = board(&chat, "Board");
    let conversation = chat.create();

    let edits = json!([{ "elementId": "e-1", "x": 1 }]);
    let error = refused(
        &chat,
        &conversation,
        "vault_edit_canvas_elements",
        json!({ "canvas_id": id, "edits": edits }),
    );
    assert_eq!(error["code"], "INTERNAL");
    assert_eq!(error["message"], "Canvas c not found");
    assert_eq!(
        error["details"],
        json!({ "canvasId": id, "code": "CANVAS_WRITE_ERROR" })
    );
}

/// Kaan's rule: an edit with `delete: true` deletes, so it asks in auto-accept mode too, and its
/// card is a loss. An edit that deletes nothing is auto-accepted.
#[test]
fn an_element_delete_always_asks_and_previews_a_loss() {
    let chat = chat();
    let _keys = manage_device_store(&chat);
    let requests = page(&chat.mocked.webview, |_, request| {
        Some(renderer_answer(request))
    });
    let id = board(&chat, "Board");
    let conversation = chat.create();
    chat.mocked
        .session()
        .registry()
        .config()
        .set_agent_field("toolApprovalMode", Some(json!("always_accept")))
        .unwrap();

    let raised = cards(&chat).len();
    let moved = json!({ "canvas_id": id, "edits": [{ "elementId": "e-1", "x": 5 }] });
    let sent = chat.send(
        &conversation,
        "claude_cli",
        Some(Script::Write("vault_edit_canvas_elements", moved)),
    );
    let end = chat.ended(sent["turnId"].as_str().unwrap());
    assert_eq!(end["outcome"], "completed");
    assert_eq!(
        cards(&chat).len(),
        raised,
        "an auto-accepted edit raised a card"
    );
    assert_eq!(requests.lock().unwrap().len(), 1);

    let edits = json!([{ "elementId": "e-1", "delete": true }, { "elementId": "e-2", "x": 1 }]);
    let card = pending(
        &chat,
        &conversation,
        "vault_edit_canvas_elements",
        json!({ "canvas_id": id, "edits": edits }),
    );
    let item = json!({ "type": "canvas", "id": id, "title": "Board", "context": null });
    assert_eq!(
        preview(&chat, &conversation, &card).unwrap()["preview"],
        json!({
            "kind": "loss",
            "item": item,
            "intent": "delete",
            "fields": [
                { "key": "edits", "before": null, "after": "2" },
                { "key": "deleted", "before": null, "after": "1" },
            ],
            "body": null,
            "loss": [],
            "destructive": true,
        })
    );
    assert_eq!(
        requests.lock().unwrap().len(),
        1,
        "the delete ran before Allow"
    );
    let answered = chat.results().len();
    chat.approve(&conversation, &card);
    chat.wait("the approved delete", |chat| {
        chat.results().len() > answered
    });
    let answer = chat.results().pop().unwrap();
    assert_eq!(answer["structuredContent"]["deleted_ids"], json!(["e-1"]));
    assert_eq!(requests.lock().unwrap().len(), 2);
}

fn decide(chat: &Chat, conversation: &str, card: &str, decision: Value) -> Value {
    let answered = chat.results().len();
    let answer = chat.invoke(
        "agent_approve_tool",
        json!({ "conversationId": conversation, "toolCallId": card, "decision": decision }),
    );
    assert_eq!(answer.unwrap(), json!({ "ok": true }));
    chat.wait("the tool's answer", |chat| chat.results().len() > answered);
    chat.results().pop().unwrap()
}

/// Kaan's rule (7 Dec): removing a card is a delete. It cuts the bindings of the user's arrows,
/// and adding the card back does not restore them, so it asks in auto-accept mode and after
/// "always allow", and its card is a loss. Deny leaves the canvas untouched.
#[test]
fn a_card_removal_always_asks_and_deny_leaves_the_canvas() {
    let chat = chat();
    let _keys = manage_device_store(&chat);
    let requests = page(&chat.mocked.webview, |_, request| {
        Some(renderer_answer(request))
    });
    let id = board(&chat, "Board");
    let conversation = chat.create();
    chat.mocked
        .session()
        .registry()
        .config()
        .set_agent_field("toolApprovalMode", Some(json!("always_accept")))
        .unwrap();
    let removal = json!({ "canvas_id": id, "entity_type": "note", "entity_id": "n1" });

    let card = pending(
        &chat,
        &conversation,
        "vault_remove_canvas_item",
        removal.clone(),
    );
    let shown = preview(&chat, &conversation, &card).unwrap()["preview"].clone();
    assert_eq!(shown["kind"], "loss");
    let denied = decide(&chat, &conversation, &card, json!({ "kind": "deny" }));
    assert_eq!(denied["isError"], true, "{denied}");
    assert!(
        requests.lock().unwrap().is_empty(),
        "a denied removal reached the canvas"
    );

    // "Always allow" lets this one through, and the next one still asks.
    let card = pending(
        &chat,
        &conversation,
        "vault_remove_canvas_item",
        removal.clone(),
    );
    let always = json!({ "kind": "allow_always", "scope": "vault" });
    let allowed = decide(&chat, &conversation, &card, always);
    assert_ne!(allowed["isError"], true, "{allowed}");
    assert_eq!(requests.lock().unwrap().len(), 1);
    pending(&chat, &conversation, "vault_remove_canvas_item", removal);
    assert_eq!(
        requests.lock().unwrap().len(),
        1,
        "the removal ran before Allow"
    );
}

/// The cards of the other canvas writes name the canvas and what the write adds.
#[test]
fn a_canvas_write_card_previews_what_it_changes() {
    let chat = chat();
    let _keys = manage_device_store(&chat);
    let id = board(&chat, "Board");
    let fields = |conversation: &str, tool, args| {
        let card = pending(&chat, conversation, tool, args);
        preview(&chat, conversation, &card).unwrap()["preview"].clone()
    };
    let item = json!({ "type": "canvas", "id": id, "title": "Board", "context": null });

    let create = fields(
        &chat.create(),
        "vault_create_canvas",
        json!({ "title": "Plan" }),
    );
    assert_eq!(create["kind"], "fields");
    assert_eq!(create["intent"], "create");
    assert_eq!(
        create["item"],
        json!({ "type": "canvas", "id": null, "title": "Plan", "context": null })
    );
    assert_eq!(
        create["fields"],
        json!([{ "key": "title", "before": null, "after": "Plan" }])
    );

    let items = json!([{ "entity_type": "note", "entity_id": "n1" }, { "entity_type": "task", "entity_id": "t1" }]);
    let add = fields(
        &chat.create(),
        "vault_add_canvas_item",
        json!({ "canvas_id": id, "items": items }),
    );
    assert_eq!(add["item"], item);
    assert_eq!(
        add["fields"],
        json!([{ "key": "items", "before": "0", "after": "2" }])
    );

    let remove = fields(
        &chat.create(),
        "vault_remove_canvas_item",
        json!({ "canvas_id": id, "entity_type": "note", "entity_id": "n1" }),
    );
    assert_eq!(remove["kind"], "loss");
    assert_eq!(remove["intent"], "delete");
    assert_eq!(remove["destructive"], true);
    assert_eq!(
        remove["fields"],
        json!([{ "key": "removed", "before": null, "after": "n1" }])
    );

    // A canvas that is not there is named by the id the call gave.
    let draw = fields(
        &chat.create(),
        "vault_draw_on_canvas",
        json!({ "canvas_id": "gone", "elements": [{ "type": "rectangle", "x": 0, "y": 0, "width": 10, "height": 10 }] }),
    );
    assert_eq!(
        draw["item"],
        json!({ "type": "canvas", "id": "gone", "title": "gone", "context": null })
    );
    assert_eq!(
        draw["fields"],
        json!([{ "key": "elements", "before": null, "after": "1" }])
    );
}
