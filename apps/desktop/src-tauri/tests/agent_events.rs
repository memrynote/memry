//! The all-window agent events stay under 1 KiB (#3545 Events): every window hears them, so
//! they carry ids and small hints, and a window fetches the record it shows. A turn with a 50 KiB
//! message, a 200 KiB tool result, a 200 KiB tool error and a backend error past stderr's 8 KiB
//! tail, a backend switch, and an approval card with a long note id that Stop denies, emit every
//! all-window event the shell sends; each payload is measured as the renderer receives it.

use memry_desktop::agent::chat::BackendEvent;
use memry_desktop::agent::runtime::AgentEvent;
use memry_desktop::ai::local_agent::ToolError;
use memry_tauri::events::{
    AgentConversationUpdatedEvent, AgentConversationsChangedEvent, AgentEventEmittedEvent,
    AgentMessageUpsertedEvent, AgentTurnEndedEvent,
};
use serde_json::json;
use tauri_specta::Event;

use crate::agent_chat::{Chat, Script, chat_with};

const LIMIT: usize = 1024;

fn kib(n: usize, unit: &str) -> String {
    unit.repeat(n * 1024 / unit.len())
}

fn assert_small(what: &str, payload: &str) {
    assert!(
        payload.len() <= LIMIT,
        "{what} is {} bytes: {}…",
        payload.len(),
        &payload[..payload.len().min(200)]
    );
}

#[test]
fn every_all_window_agent_event_stays_under_one_kib() {
    let chat = chat_with(|_, _| None);
    let conversation = chat.create();

    // Control characters escape to six bytes each in JSON: the worst case for an error's size.
    let backend_error = format!(
        "{}\u{1b}[31m\"failed\"\u{1b}[0m\n",
        kib(50, "Ωrror at line \\ ")
    );
    let script = Script::Events(vec![
        BackendEvent::ReasoningDelta {
            text: kib(50, "thinking "),
            starts_block: true,
        },
        BackendEvent::AssistantDelta {
            text: kib(50, "answer ☕ "),
        },
        BackendEvent::ToolUse {
            tool_use_id: "t1".into(),
            name: "vault_get_note".into(),
            args: json!({ "id": kib(1, "n"), "body": kib(200, "a") }),
        },
        BackendEvent::ToolResult {
            tool_use_id: "t1".into(),
            ok: true,
            data: Some(json!({ "content_markdown": kib(200, "r") })),
            error: None,
        },
        BackendEvent::ToolUse {
            tool_use_id: "t2".into(),
            name: "vault_search_notes".into(),
            args: json!({ "query": kib(1, "q") }),
        },
        BackendEvent::ToolResult {
            tool_use_id: "t2".into(),
            ok: false,
            data: None,
            error: Some(ToolError {
                code: "INTERNAL".into(),
                message: kib(200, "e"),
            }),
        },
        BackendEvent::Error {
            message: backend_error.clone(),
        },
    ]);
    let sent = chat.send(&conversation, "claude_cli", Some(script));
    let end = chat.ended(sent["turnId"].as_str().unwrap());
    assert_eq!(end["outcome"], "error");
    // The event carries the start of the error; the stored reply keeps all of it.
    let shown = end["message"].as_str().unwrap();
    let kept = shown
        .strip_suffix('…')
        .expect("a cut error ends in an ellipsis");
    assert!(backend_error.starts_with(kept));
    let assistant = &chat.messages(&conversation)[1];
    assert_eq!(assistant["content"]["data"]["text"], backend_error.as_str());

    // A backend switch, then a backend this build cannot run.
    let switched = chat.send(&conversation, "codex_cli", None);
    let end = chat.ended(switched["turnId"].as_str().unwrap());
    assert_eq!(end["message"], "Unknown agent backend: codex_cli");

    // An approval card for a body edit names its note; Stop denies it.
    let note = "n".repeat(200);
    let edit = json!({ "id": note, "mode": "append", "content_markdown": kib(200, "b") });
    let sent = chat.send(
        &conversation,
        "claude_cli",
        Some(Script::Write("vault_update_note", edit)),
    );
    chat.card();
    let stopped = chat.invoke(
        "agent_cancel_turn",
        json!({ "conversationId": conversation }),
    );
    assert_eq!(stopped.unwrap(), json!({ "ok": true }));
    chat.ended(sent["turnId"].as_str().unwrap());

    assert_every_event_is_small(&chat, &note);
}

fn assert_every_event_is_small(chat: &Chat, note: &str) {
    for name in [
        AgentMessageUpsertedEvent::NAME,
        AgentConversationUpdatedEvent::NAME,
        AgentConversationsChangedEvent::NAME,
        AgentTurnEndedEvent::NAME,
    ] {
        let payloads = chat.named(name);
        assert!(!payloads.is_empty(), "the turns sent no {name}");
        for payload in payloads {
            assert_small(name, &serde_json::to_string(&payload).unwrap());
        }
    }
    let cards = chat.cards.lock().unwrap().clone();
    let pending = cards.iter().find_map(|card| match card {
        AgentEvent::ToolCallPendingApproval { review_target, .. } => Some(review_target),
        AgentEvent::ToolCallFailed { .. } => None,
    });
    assert_eq!(
        serde_json::to_value(pending.expect("an approval card")).unwrap(),
        json!({ "kind": "note", "id": note })
    );
    assert!(
        cards
            .iter()
            .any(|card| matches!(card, AgentEvent::ToolCallFailed { .. }))
    );
    for card in cards {
        let payload = serde_json::to_string(&AgentEventEmittedEvent(card)).unwrap();
        assert_small(AgentEventEmittedEvent::NAME, &payload);
    }
}
