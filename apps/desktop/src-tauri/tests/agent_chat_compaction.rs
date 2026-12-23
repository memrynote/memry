//! Compaction and source refs through `agent_send_turn` over the fake model (#3545,
//! 28-COMPACT-SOURCES). A turn whose prompt reaches 100 000 estimated tokens summarizes the older
//! half of the conversation in a one-shot run of its backend before it runs, as
//! `runtime/turn.ts:141-181` does, and a completed reply keeps the items its tool results named
//! (`turn.ts:259-389`). Ports of Electron's `turn.test.ts` cases with the same expectations.

use memry_desktop::agent::chat::{AgentBackendId, BackendEvent};
use serde_json::{Value, json};

use crate::agent_chat::{Chat, Script, chat, delta};

const COMPACT_PROMPT: &str = "Summarize the following conversation history concisely. Begin your output with \"Earlier in this conversation:\" and preserve the user's intents, decisions, and any task ids or note ids that were created. Skip pleasantries.";
const SUMMARY: &str = "Earlier in this conversation: old summary";

/// Sends `text` with `script` for the turn's own run and returns the end of the turn.
fn send(chat: &Chat, conversation: &str, text: &str, script: Script) -> Value {
    chat.queue(script);
    let sent = chat.send_text(conversation, json!({ "backend": "claude_cli" }), text);
    chat.ended(sent["turnId"].as_str().unwrap())
}

/// A conversation whose next prompt is over the threshold: a 210 000-character question and a
/// 210 000-character answer (Electron's seed). Its first turn's title run has finished.
fn oversized(chat: &Chat) -> String {
    let conversation = chat.create();
    let before = chat.oneshot_runs().len();
    let end = send(
        chat,
        &conversation,
        &"a".repeat(210_000),
        Script::Events(vec![delta(&"b".repeat(210_000))]),
    );
    assert_eq!(end["outcome"], "completed");
    chat.wait("the title run", |chat| {
        chat.oneshot_runs().len() == before + 1 && chat.title(&conversation) != "New conversation"
    });
    conversation
}

fn markers(chat: &Chat, conversation: &str) -> Vec<Value> {
    let messages = chat.messages(conversation);
    messages
        .into_iter()
        .filter(|message| message["role"] == "system")
        .collect()
}

#[test]
fn an_oversized_prompt_is_compacted_before_the_turn_runs() {
    let chat = chat();
    let conversation = oversized(&chat);
    let first_user = chat.messages(&conversation)[0]["id"].clone();
    chat.oneshot(Script::Events(vec![
        delta("  Earlier in this conversation: "),
        delta("old summary \n"),
    ]));

    let end = send(
        &chat,
        &conversation,
        "continue",
        Script::Events(vec![delta("ok")]),
    );
    assert_eq!(end["outcome"], "completed");

    // One summary run on the turn's backend, over the older half: the question, not the answer.
    let runs = chat.oneshot_runs();
    assert_eq!(runs.len(), 2);
    let (summary_prompt, backend, stopped) = &runs[1];
    assert_eq!(*backend, AgentBackendId::ClaudeCli);
    assert!(!stopped);
    let expected = format!(
        "{COMPACT_PROMPT}\n\n[user] {{\"text\":\"{}\"}}",
        "a".repeat(210_000)
    );
    assert_eq!(summary_prompt, &expected);

    // The turn's prompt shows the summary in place of what it covers.
    let prompt = chat.turn_prompts().pop().unwrap();
    assert!(prompt.contains(&format!("--- Prior turns ---\n{SUMMARY}\nAssistant: b")));
    assert!(!prompt.contains(&"a".repeat(210_000)));
    assert!(prompt.contains(&"b".repeat(210_000)));
    assert!(prompt.ends_with("\n\nUser: continue"));

    // `compactor.test.ts:145`: the summary only adds a marker; what it covers stays stored.
    let users: Vec<Value> = chat
        .messages(&conversation)
        .into_iter()
        .filter(|message| message["role"] == "user")
        .map(|message| message["id"].clone())
        .collect();
    assert_eq!(users.len(), 2);
    assert_eq!(users[0], first_user);

    // The marker is Electron's compacted system message, kept and listed with the transcript.
    let markers = markers(&chat, &conversation);
    assert_eq!(markers.len(), 1);
    let marker = &markers[0];
    assert_eq!(marker["status"], "completed");
    let payload = &marker["content"]["data"]["payload"];
    assert_eq!(marker["content"]["role"], "system");
    assert_eq!(marker["content"]["data"]["kind"], "compacted");
    assert_eq!(payload["summary"], SUMMARY);
    assert_eq!(payload["summarizedThroughId"], first_user);
    assert_eq!(payload["summarizedFromStart"], true);
    assert!(payload["summarizedAt"].as_i64().unwrap() > 0);
    let keys: Vec<&String> = payload.as_object().unwrap().keys().collect();
    assert_eq!(
        keys,
        [
            "summary",
            "summarizedThroughId",
            "summarizedAt",
            "summarizedFromStart"
        ]
    );

    // The next turn reads the marker back from the store: the question stays out.
    send(
        &chat,
        &conversation,
        "again",
        Script::Events(vec![delta("ok")]),
    );
    let prompt = chat.turn_prompts().pop().unwrap();
    assert!(prompt.contains(SUMMARY));
    assert!(!prompt.contains(&"a".repeat(210_000)));
}

#[test]
fn a_failed_or_empty_summary_writes_no_marker_and_the_turn_runs_uncompacted() {
    let chat = chat();
    // No one-shot script: the backend cannot run one.
    let missing = oversized(&chat);
    let end = send(
        &chat,
        &missing,
        "continue",
        Script::Events(vec![delta("ok")]),
    );
    assert_eq!(end["outcome"], "completed");
    assert!(markers(&chat, &missing).is_empty());
    let prompt = chat.turn_prompts().pop().unwrap();
    assert!(prompt.contains(&"a".repeat(210_000)));
    assert!(prompt.ends_with("\n\nUser: continue"));

    let failed = oversized(&chat);
    chat.oneshot(Script::Events(vec![
        delta("Earlier in this conversation: half"),
        BackendEvent::Error {
            message: "claude_cli exited with code 1".into(),
        },
    ]));
    let end = send(
        &chat,
        &failed,
        "continue",
        Script::Events(vec![delta("ok")]),
    );
    assert_eq!(end["outcome"], "completed");
    assert!(markers(&chat, &failed).is_empty());
    assert!(
        chat.turn_prompts()
            .pop()
            .unwrap()
            .contains(&"a".repeat(210_000))
    );

    let empty = oversized(&chat);
    chat.oneshot(Script::Events(vec![delta(" \n\t ")]));
    let end = send(&chat, &empty, "continue", Script::Events(vec![delta("ok")]));
    assert_eq!(end["outcome"], "completed");
    assert!(markers(&chat, &empty).is_empty());
    assert!(
        chat.turn_prompts()
            .pop()
            .unwrap()
            .contains(&"a".repeat(210_000))
    );
}

#[test]
fn stop_kills_the_summary_run_and_ends_the_turn_cancelled() {
    let chat = chat();
    let conversation = oversized(&chat);
    let turns_before = chat.turn_prompts().len();
    chat.oneshot(Script::Hang);
    chat.queue(Script::Events(vec![delta("never")]));
    let sent = chat.send_text(
        &conversation,
        json!({ "backend": "claude_cli" }),
        "continue",
    );
    chat.wait("the summary run", |chat| chat.oneshot_runs().len() == 2);
    let stopped = chat.invoke(
        "agent_cancel_turn",
        json!({ "conversationId": conversation }),
    );
    assert_eq!(stopped.unwrap(), json!({ "ok": true }));
    assert_eq!(
        chat.ended(sent["turnId"].as_str().unwrap())["outcome"],
        "cancelled"
    );
    assert!(chat.oneshot_runs()[1].2, "the summary run was stopped");
    assert!(markers(&chat, &conversation).is_empty());
    assert_eq!(
        chat.turn_prompts().len(),
        turns_before,
        "the turn never ran"
    );
}

#[test]
fn a_short_prompt_runs_no_summary() {
    let chat = chat();
    let conversation = chat.create();
    send(
        &chat,
        &conversation,
        "plan my week",
        Script::Events(vec![delta("ok")]),
    );
    chat.wait("the title run", |chat| chat.oneshot_runs().len() == 1);
    send(
        &chat,
        &conversation,
        "again",
        Script::Events(vec![delta("ok")]),
    );
    assert_eq!(chat.oneshot_runs().len(), 1, "only the title run");
    assert!(markers(&chat, &conversation).is_empty());
}

fn tool_turn(name: &str, data: Value, text: &str) -> Script {
    Script::Events(vec![
        BackendEvent::ToolUse {
            tool_use_id: "tool-1".into(),
            name: name.into(),
            args: json!({}),
        },
        BackendEvent::ToolResult {
            tool_use_id: "tool-1".into(),
            ok: true,
            data: Some(data),
            error: None,
        },
        delta(text),
    ])
}

fn reply(chat: &Chat, conversation: &str) -> Value {
    let messages = chat.messages(conversation);
    let assistant = messages.iter().find(|m| m["role"] == "assistant").unwrap();
    assistant["content"].clone()
}

#[test]
fn a_completed_reply_keeps_the_source_refs_its_tool_results_named() {
    let chat = chat();
    let conversation = chat.create();
    let result = json!([{ "id": "note-1", "title": "Movies", "snippet": "", "folder_path": null, "icon": "🎬" }]);
    let text = "Found [Movies](memry://note/note-1).";
    send(
        &chat,
        &conversation,
        "list movie notes",
        tool_turn("vault_search_notes", result, text),
    );
    assert_eq!(
        reply(&chat, &conversation),
        json!({ "role": "assistant", "data": {
            "text": text,
            "sources": [
                { "kind": "note", "id": "note-1", "title": "Movies", "href": "memry://note/note-1", "icon": "🎬" }
            ]
        }})
    );
}

#[test]
fn a_completed_reply_keeps_the_source_refs_of_wrapped_mcp_tool_results() {
    let chat = chat();
    let conversation = chat.create();
    let items = json!([{
        "id": "inbox-1", "title": "Tweet", "type": "social", "visual_type": "twitter",
        "href": "memry://inbox/inbox-1",
        "source_ref": { "kind": "inbox", "id": "inbox-1", "title": "Tweet",
                        "href": "memry://inbox/inbox-1", "itemType": "social", "visualType": "twitter" }
    }]);
    let data = json!({ "content": [{ "type": "text", "text": items.to_string() }] });
    let text = "Found [Tweet](memry://inbox/inbox-1).";
    send(
        &chat,
        &conversation,
        "list inbox",
        tool_turn("mcp__memry__vault_list_inbox_items", data, text),
    );
    assert_eq!(
        reply(&chat, &conversation),
        json!({ "role": "assistant", "data": {
            "text": text,
            "sources": [{ "kind": "inbox", "id": "inbox-1", "title": "Tweet",
                          "href": "memry://inbox/inbox-1", "itemType": "social", "visualType": "twitter" }]
        }})
    );
}

#[test]
fn a_reply_that_does_not_complete_keeps_no_sources() {
    let chat = chat();
    let conversation = chat.create();
    let result = json!([{ "id": "note-1", "title": "Movies" }]);
    let Script::Events(mut events) = tool_turn("vault_search_notes", result, "Found") else {
        unreachable!()
    };
    events.push(BackendEvent::Error {
        message: "Claude Code exited with code 1".into(),
    });
    let end = send(&chat, &conversation, "list", Script::Events(events));
    assert_eq!(end["outcome"], "error");
    let content = reply(&chat, &conversation);
    assert!(content["data"].get("sources").is_none(), "{content}");
}
