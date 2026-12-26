//! `vault_desktop_read` and `vault_desktop_write` (Step 28, #3545) through a chat turn on a mock
//! app: the operation runs in the window the turn came from on `agent_mcp:desktop_api`, as
//! Electron's `invokeDesktopApiFromWindow` (`tools/desktop-api.ts`) sends it, a write asks first,
//! a canvas operation honours the `spatialCanvas` flag, and a reply over 100 KiB is cut with the
//! operation's advice (`tools/desktop-api-reply.ts`). The page is scripted as the renderer's
//! `desktop-api-handler.ts` answers.

use memry_desktop::agent::mcp::{CallContext, VaultToolHost as _};
use memry_desktop::agent::tools::{DesktopToolHost, FileViewer};
use memry_desktop::services::image_processing::ImageService;
use memry_desktop::session::Session;
use memry_tauri::shell::agent_tools::with_app_tools;
use serde_json::{Value, json};
use std::sync::Arc;
use tauri::Manager as _;

use crate::agent_chat::{Chat, Script};
use crate::agent_renderer_rpc::page;
use crate::agent_tools::{cards, chat, write};

const CHANNEL: &str = "agent_mcp:desktop_api";

/// Runs the read `args` in a turn of a new conversation and answers its MCP result.
fn read(chat: &Chat, args: Value) -> Value {
    let conversation = chat.create();
    let sent = chat.send(
        &conversation,
        "claude_cli",
        Some(Script::Write("vault_desktop_read", args)),
    );
    chat.ended(sent["turnId"].as_str().unwrap());
    chat.results().pop().unwrap()
}

fn error_of(answer: &Value) -> Value {
    assert_eq!(answer["isError"], true, "{answer}");
    serde_json::from_str(answer["content"][0]["text"].as_str().unwrap()).unwrap()
}

#[test]
fn a_read_runs_in_the_turns_window_and_asks_no_card() {
    let chat = chat();
    let heard = page(&chat.mocked.webview, |channel, _| {
        (channel == CHANNEL).then(|| json!({ "ok": true, "data": { "templates": [] } }))
    });

    let answer = read(&chat, json!({ "operation": "templates.list", "args": [] }));
    assert_ne!(answer["isError"], true, "{answer}");
    assert_eq!(answer["structuredContent"]["templates"], json!([]));
    assert!(cards(&chat).is_empty());
    assert_eq!(
        heard.lock().unwrap().pop(),
        Some((
            CHANNEL.to_owned(),
            json!({ "operation": "templates.list", "args": [] })
        ))
    );
}

#[test]
fn a_write_asks_then_runs_in_the_turns_window() {
    let chat = chat();
    let created = json!({ "success": true, "template": { "id": "t1", "name": "Weekly" } });
    let answer = created.clone();
    let heard = page(&chat.mocked.webview, move |channel, _| {
        (channel == CHANNEL).then(|| json!({ "ok": true, "data": answer }))
    });
    let conversation = chat.create();

    let reply = write(
        &chat,
        &conversation,
        "vault_desktop_write",
        json!({ "operation": "templates.create", "args": [{ "name": "Weekly" }] }),
    );
    assert_eq!(reply["success"], true);
    assert_eq!(reply["template"], created["template"]);
    let (channel, request) = heard.lock().unwrap().pop().unwrap();
    assert_eq!(channel, CHANNEL);
    assert_eq!(request["operation"], "templates.create");
    assert_eq!(request["args"][0]["name"], "Weekly");
}

#[test]
fn a_canvas_operation_is_refused_while_the_canvas_is_off() {
    let chat = chat();
    let heard = page(&chat.mocked.webview, |_, _| {
        Some(json!({ "ok": true, "data": [] }))
    });
    let open = chat.mocked.session().current().unwrap();
    open.vault
        .app_settings(chat.mocked.store.clone())
        .unwrap()
        .set_path("features.spatialCanvas", json!(false))
        .unwrap();

    let answer = read(&chat, json!({ "operation": "canvas.list", "args": [] }));
    let error = error_of(&answer);
    assert_eq!(error["code"], "PERMISSION_DENIED");
    assert_eq!(
        error["message"],
        "Spatial Canvas is disabled — enable it in Settings → Features."
    );
    assert!(heard.lock().unwrap().is_empty());
}

#[test]
fn a_reply_over_100_kib_is_cut_with_the_operations_advice() {
    let chat = chat();
    let items: Vec<Value> = (0..2_000)
        .map(|n| json!({ "id": format!("event-{n}"), "title": "x".repeat(64) }))
        .collect();
    let data = json!({ "items": items });
    page(&chat.mocked.webview, move |_, _| {
        Some(json!({ "ok": true, "data": data }))
    });

    let answer = read(
        &chat,
        json!({
            "operation": "calendar.getRange",
            "args": [{ "startAt": "2026-05-14T00:00:00.000Z", "endAt": "2026-06-14T00:00:00.000Z" }],
        }),
    );
    let reply = &answer["structuredContent"];
    assert_eq!(reply["truncated"], true, "{answer}");
    assert!(answer["content"][0]["text"].as_str().unwrap().len() <= 100 * 1024);
    let message = reply["message"].as_str().unwrap();
    assert!(
        message.ends_with("Call calendar.getRange again with a shorter date range."),
        "{message}"
    );
}

/// The host `shell::agent` builds, called with `ctx` and no write gate.
fn call(chat: &Chat, args: Value, ctx: &CallContext) -> Value {
    let app = chat.mocked.webview.app_handle();
    let open = chat.mocked.session().current().unwrap();
    let viewer = FileViewer {
        images: Arc::new(ImageService::new()),
        pdf: None,
    };
    let session = app.state::<Session>().inner().clone();
    let tools = DesktopToolHost::new(session, open.vault_id.clone(), chat.mocked.store.clone());
    let host = with_app_tools(app, tools, viewer, None);
    let error = tauri::async_runtime::block_on(host.call("vault_desktop_read", args, ctx));
    serde_json::to_value(error.unwrap_err()).unwrap()
}

#[test]
fn without_the_turns_window_or_with_a_refusal_the_agent_hears_electrons_error() {
    let chat = chat();
    page(&chat.mocked.webview, |_, request| {
        Some(match request["operation"].as_str() {
            Some("notes.get") => json!({
                "ok": true,
                "data": { "success": false, "error": "The owner made this note read-only." },
            }),
            _ => json!({
                "ok": false,
                "error": { "code": "DESKTOP_API_ERROR", "message": "Disk full" },
            }),
        })
    });
    let list = json!({ "operation": "notes.list", "args": [] });

    assert_eq!(
        call(&chat, list.clone(), &CallContext::default()),
        json!({
            "code": "VALIDATION",
            "message": "Desktop API operations require X-Memry-Window header.",
        })
    );
    let in_window = |label: &str| CallContext {
        write_grant: None,
        window: Some(label.to_owned()),
    };
    assert_eq!(
        call(&chat, list.clone(), &in_window("gone")),
        json!({
            "code": "VALIDATION",
            "message": "Desktop API operation could not find the memrynote window.",
            "details": { "windowId": "gone" },
        })
    );
    assert_eq!(
        call(&chat, list, &in_window("main")),
        json!({
            "code": "INTERNAL",
            "message": "Disk full",
            "details": { "operation": "notes.list", "code": "DESKTOP_API_ERROR" },
        })
    );
    assert_eq!(
        call(
            &chat,
            json!({ "operation": "notes.get", "args": ["n1"] }),
            &in_window("main")
        ),
        json!({
            "code": "PERMISSION_DENIED",
            "message": "The owner made this note read-only.",
            "details": { "operation": "notes.get" },
        })
    );
}
