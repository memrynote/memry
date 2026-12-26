//! The agent's requests to a window (`shell::agent_rpc`, Step 28, #3545), Electron's
//! `mainToRendererInvoke` (`electron-final:src/main/lib/window-rpc.ts`): a scripted page hears
//! `AgentMcpRequestedEvent`, fetches the payload with `agent_mcp_get_request` and answers with
//! `agent_mcp_respond` over the app's IPC, as the renderer's responders do. Then the tools built
//! on it: `vault_get_current_note` and `vault_insert_at_cursor` (`tools/current-note.ts`).

use std::sync::{Arc, Mutex};
use std::time::Duration;

use memry_desktop::agent::mcp::{CallContext, RendererRpc as _, ToolError, VaultToolHost as _};
use memry_desktop::agent::mcp::{RpcTable, WindowReply};
use memry_desktop::agent::tools::{DesktopToolHost, FileViewer};
use memry_desktop::services::image_processing::ImageService;
use memry_desktop::session::Session;
use memry_tauri::events::AgentMcpRequestedEvent;
use memry_tauri::guards::process_gone::release_page_resources;
use memry_tauri::shell::agent_rpc::AppRpc;
use memry_tauri::shell::agent_tools::with_app_tools;
use serde_json::{Value, json};
use tauri::test::MockRuntime;
use tauri::{
    AppHandle, Listener as _, Manager as _, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use tauri_specta::Event as _;

use crate::agent_chat::{Chat, Script};
use crate::agent_tools::{cards, chat, with_source, write};
use crate::support::invoke_on;

/// What a scripted page heard: the channel and the payload it fetched, per request.
type Heard = Arc<Mutex<Vec<(String, Value)>>>;

/// A page in `webview` that fetches each request's payload and answers what `answer` makes of
/// the channel and the payload; `None` leaves the request unanswered.
pub(crate) fn page(
    webview: &WebviewWindow<MockRuntime>,
    answer: impl Fn(&str, &Value) -> Option<Value> + Send + Sync + 'static,
) -> Heard {
    let heard: Heard = Arc::default();
    let (sink, answer, page) = (Arc::clone(&heard), Arc::new(answer), webview.clone());
    webview.listen(AgentMcpRequestedEvent::NAME, move |event| {
        let event: Value = serde_json::from_str(event.payload()).unwrap();
        let (sink, answer, page) = (Arc::clone(&sink), Arc::clone(&answer), page.clone());
        std::thread::spawn(move || {
            let id = event["requestId"].clone();
            let channel = event["channel"].as_str().unwrap().to_owned();
            let payload = invoke_on(&page, "agent_mcp_get_request", json!({ "requestId": id }));
            let payload = payload.unwrap();
            sink.lock()
                .unwrap()
                .push((channel.clone(), payload.clone()));
            if let Some(reply) = answer(&channel, &payload) {
                let body = json!({ "requestId": id, "payload": reply });
                invoke_on(&page, "agent_mcp_respond", body).unwrap();
            }
        });
    });
    heard
}

pub(crate) fn window(app: &AppHandle<MockRuntime>, label: &str) -> WebviewWindow<MockRuntime> {
    WebviewWindowBuilder::new(app, label, WebviewUrl::default())
        .build()
        .unwrap()
}

/// The open vault's tools as `shell::agent` builds them, called with no write gate.
fn host(chat: &Chat) -> DesktopToolHost {
    let app = chat.mocked.webview.app_handle();
    let open = chat.mocked.session().current().unwrap();
    let viewer = FileViewer {
        images: Arc::new(ImageService::new()),
        pdf: None,
    };
    let session = app.state::<Session>().inner().clone();
    let tools = DesktopToolHost::new(session, open.vault_id.clone(), chat.mocked.store.clone());
    with_app_tools(app, tools, viewer, None)
}

fn call(host: &DesktopToolHost, tool: &str, args: Value, window: &str) -> Result<Value, ToolError> {
    let ctx = CallContext {
        write_grant: None,
        window: Some(window.to_owned()),
    };
    tauri::async_runtime::block_on(host.call(tool, args, &ctx)).map(|reply| reply.value)
}

fn ask(app: &AppHandle<MockRuntime>, window: &str, timeout: Duration) -> WindowReply {
    let rpc = AppRpc(app.clone());
    tauri::async_runtime::block_on(rpc.ask(window, "test:channel", json!({ "n": 1 }), timeout))
}

fn pending(app: &AppHandle<MockRuntime>) -> usize {
    app.state::<Arc<RpcTable>>().len()
}

/// The tool result a turn's call answered, and its error when it failed.
fn last_error(chat: &Chat) -> Value {
    let answer = chat.results().pop().unwrap();
    assert_eq!(answer["isError"], true, "{answer}");
    serde_json::from_str(answer["content"][0]["text"].as_str().unwrap()).unwrap()
}

#[test]
fn the_editor_tools_round_trip_through_the_window_of_the_turn() {
    let chat = chat();
    let snapshot = json!({
        "id": "note-1",
        "title": "Plan",
        "content_markdown": "# Plan\n",
        "tags": [],
    });
    let insert_answer = Arc::new(Mutex::new(json!({ "ok": true })));
    let (shown, inserted) = (snapshot.clone(), Arc::clone(&insert_answer));
    let heard = page(&chat.mocked.webview, move |channel, _| match channel {
        "agent_mcp:get_current_note" => Some(shown.clone()),
        "agent_mcp:insert_at_cursor" => Some(inserted.lock().unwrap().clone()),
        _ => None,
    });
    let conversation = chat.create();

    // A read: no card, the open editor's note as the page snapshots it.
    let sent = chat.send(
        &conversation,
        "claude_cli",
        Some(Script::Write("vault_get_current_note", json!({}))),
    );
    chat.ended(sent["turnId"].as_str().unwrap());
    let answer = chat.results().pop().unwrap();
    assert_eq!(answer["structuredContent"], with_source(snapshot, "note"));
    assert!(cards(&chat).is_empty());
    assert_eq!(
        heard.lock().unwrap().pop(),
        Some(("agent_mcp:get_current_note".to_owned(), Value::Null))
    );

    // A write: asks first, then sends the text and the link by its note's title.
    let target = write(
        &chat,
        &conversation,
        "vault_create_note",
        json!({ "title": "Target", "content_markdown": "body\n" }),
    );
    let linked = write(
        &chat,
        &conversation,
        "vault_create_note",
        json!({ "title": "Linked", "content_markdown": "other\n" }),
    );
    let target = target["id"].as_str().unwrap().to_owned();
    let args = json!({
        "id": target,
        "items": [
            { "type": "text", "text": "see" },
            { "type": "note_link", "note_id": linked["id"] },
        ],
    });
    let done = write(&chat, &conversation, "vault_insert_at_cursor", args.clone());
    assert_eq!(done, json!({ "id": target, "inserted": 2 }));
    assert_eq!(
        heard.lock().unwrap().pop(),
        Some((
            "agent_mcp:insert_at_cursor".to_owned(),
            json!({
                "noteId": target,
                "items": [
                    { "type": "text", "text": "see" },
                    { "type": "wikilink", "title": "Linked" },
                ],
            })
        ))
    );

    // The page has no editor for the note: Electron's refusal.
    *insert_answer.lock().unwrap() = json!({ "ok": false, "reason": "not-open" });
    let raised = cards(&chat).len();
    let sent = chat.send(
        &conversation,
        "claude_cli",
        Some(Script::Write("vault_insert_at_cursor", args)),
    );
    chat.wait("the insert's card", |chat| cards(chat).len() > raised);
    chat.approve(&conversation, &cards(&chat).pop().unwrap());
    chat.ended(sent["turnId"].as_str().unwrap());
    let error = last_error(&chat);
    assert_eq!(error["code"], "VALIDATION");
    assert_eq!(
        error["message"],
        format!("Note {target} is not open in an editor. Ask the user to open it, then try again.")
    );
    assert_eq!(pending(chat.mocked.webview.app_handle()), 0);
}

#[test]
fn a_link_to_a_missing_note_inserts_nothing() {
    let chat = chat();
    let heard = page(&chat.mocked.webview, |_, _| Some(json!({ "ok": true })));
    let args = json!({
        "id": "note-1",
        "items": [
            { "type": "text", "text": "see" },
            { "type": "note_link", "note_id": "gone" },
        ],
    });
    let error = call(&host(&chat), "vault_insert_at_cursor", args, "main").unwrap_err();
    assert_eq!(error.message, "Note not found: gone");
    assert!(heard.lock().unwrap().is_empty());
}

#[test]
fn a_reply_counts_only_from_the_window_that_was_asked() {
    let chat = chat();
    let app = chat.mocked.webview.app_handle().clone();
    let other = window(&app, "other");
    let (main, foreign) = (chat.mocked.webview.clone(), other.clone());
    let foreign_reads: Arc<Mutex<Vec<Value>>> = Arc::default();
    let reads = Arc::clone(&foreign_reads);
    main.clone()
        .listen(AgentMcpRequestedEvent::NAME, move |event| {
            let event: Value = serde_json::from_str(event.payload()).unwrap();
            let (main, foreign, reads) = (main.clone(), foreign.clone(), Arc::clone(&reads));
            std::thread::spawn(move || {
                let id = event["requestId"].clone();
                // Another window reads nothing and cannot settle the request.
                let read = invoke_on(
                    &foreign,
                    "agent_mcp_get_request",
                    json!({ "requestId": id }),
                );
                reads.lock().unwrap().push(read.unwrap());
                let body = json!({ "requestId": id, "payload": "foreign" });
                invoke_on(&foreign, "agent_mcp_respond", body).unwrap();
                let read = invoke_on(&main, "agent_mcp_get_request", json!({ "requestId": id }));
                assert_eq!(read.unwrap(), json!({ "n": 1 }));
                let body = json!({ "requestId": id, "payload": "mine" });
                invoke_on(&main, "agent_mcp_respond", body).unwrap();
            });
        });

    let reply = ask(&app, "main", Duration::from_secs(3600));
    assert_eq!(reply, WindowReply::Answered(json!("mine")));
    assert_eq!(*foreign_reads.lock().unwrap(), vec![Value::Null]);
    assert_eq!(pending(&app), 0);
}

#[test]
fn a_page_that_goes_away_ends_its_requests_at_once() {
    let chat = chat();
    let app = chat.mocked.webview.app_handle().clone();
    let aux = window(&app, "aux");
    let releaser = app.clone();
    // The page reloads (or its window closes) instead of answering. Without the release the
    // hour-long wait below never ends.
    aux.listen(AgentMcpRequestedEvent::NAME, move |_| {
        let app = releaser.clone();
        std::thread::spawn(move || release_page_resources(&app, "aux"));
    });

    assert_eq!(
        ask(&app, "aux", Duration::from_secs(3600)),
        WindowReply::NoAnswer
    );
    assert_eq!(pending(&app), 0);
}

#[test]
fn a_window_that_does_not_answer_times_out() {
    let chat = chat();
    let app = chat.mocked.webview.app_handle().clone();
    let heard = page(&chat.mocked.webview, |_, _| None);

    assert_eq!(
        ask(&app, "main", Duration::from_millis(50)),
        WindowReply::NoAnswer
    );
    assert_eq!(pending(&app), 0);

    // Electron's 2 s deadline (`window-rpc.ts:36`), then each tool's answer for silence.
    let host = host(&chat);
    let current = call(&host, "vault_get_current_note", json!({}), "main");
    assert_eq!(current.unwrap(), Value::Null);
    let args = json!({ "id": "note-1", "items": [{ "type": "text", "text": "x" }] });
    let error = call(&host, "vault_insert_at_cursor", args, "main").unwrap_err();
    assert_eq!(
        serde_json::to_value(&error).unwrap(),
        json!({
            "code": "INTERNAL",
            "message": "The editor did not answer the insert request.",
            "details": { "id": "note-1" },
        })
    );
    assert_eq!(heard.lock().unwrap().len(), 3);
    assert_eq!(pending(&app), 0);
}

#[test]
fn with_no_window_the_current_note_is_null_and_an_insert_is_refused() {
    let chat = chat();
    let app = chat.mocked.webview.app_handle().clone();
    assert_eq!(
        ask(&app, "gone", Duration::from_secs(3600)),
        WindowReply::NoWindow
    );

    let host = host(&chat);
    let current = call(&host, "vault_get_current_note", json!({}), "gone");
    assert_eq!(current.unwrap(), Value::Null);
    let args = json!({ "id": "note-1", "items": [{ "type": "text", "text": "x" }] });
    let refused = json!({
        "code": "VALIDATION",
        "message": "No memrynote window is attached to this conversation, so there is no cursor to insert at.",
        "details": { "id": "note-1" },
    });
    let error = call(&host, "vault_insert_at_cursor", args.clone(), "gone").unwrap_err();
    assert_eq!(serde_json::to_value(&error).unwrap(), refused);

    // An external client sends no window at all.
    let ctx = CallContext::default();
    let current =
        tauri::async_runtime::block_on(host.call("vault_get_current_note", json!({}), &ctx));
    assert_eq!(current.unwrap().value, Value::Null);
    let error = tauri::async_runtime::block_on(host.call("vault_insert_at_cursor", args, &ctx));
    assert_eq!(serde_json::to_value(error.unwrap_err()).unwrap(), refused);
    assert_eq!(pending(&app), 0);
}
