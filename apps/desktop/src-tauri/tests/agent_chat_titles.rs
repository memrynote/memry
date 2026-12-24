//! Conversation titles through `agent_send_turn` over the fake model (#3545, 28-STRUCTURED): the
//! first turn of a new conversation asks its backend for a title in a one-shot run, as
//! `maybeGenerateConversationTitle` (`runtime/turn.ts:478-516`) does; a failed, empty or
//! stopped run gives way to the first words of the message; later turns leave the title alone.

use memry_desktop::agent::chat::{AgentBackendId, BackendEvent};
use memry_tauri::events::AgentConversationUpdatedEvent;
use serde_json::{Value, json};
use tauri_specta::Event as _;

use crate::agent_chat::{Chat, Script, chat, delta};

const TITLE_PROMPT: &str = "Generate a short title for this memrynote Agent Chat conversation.\n\
                            Rules:\n\
                            - Use 2 to 6 words.\n\
                            - Preserve the user language.\n\
                            - Do not use quotes or trailing punctuation.\n\
                            - Return only the title.\n\
                            \n\
                            User message: plan my week from my notes please";

/// The title once every window has heard of it.
fn titled(chat: &Chat, conversation: &str) -> String {
    let heard = |chat: &Chat| {
        chat.named(AgentConversationUpdatedEvent::NAME)
            .iter()
            .any(|event| event["conversationId"] == conversation)
    };
    chat.wait("the conversation title", |chat| {
        heard(chat) && chat.title(conversation) != "New conversation"
    });
    chat.title(conversation)
}

#[test]
fn the_first_turn_titles_the_conversation_from_a_one_shot_run_of_its_backend() {
    let chat = chat();
    let conversation = chat.create();
    assert_eq!(chat.title(&conversation), "New conversation");
    chat.oneshot(Script::Events(vec![
        delta("\"Weekly "),
        delta("Review Plan.\"\nsecond line"),
    ]));
    let end = send(&chat, &conversation, Script::Events(vec![delta("Sure")]));
    assert_eq!(end["outcome"], "completed");
    assert_eq!(titled(&chat, &conversation), "Weekly Review Plan");
    assert_eq!(
        chat.oneshot_runs(),
        [(TITLE_PROMPT.to_owned(), AgentBackendId::ClaudeCli, false)]
    );

    // A later turn has a user message before it: no title run, the title stays.
    let end = send(&chat, &conversation, Script::Events(vec![delta("Again")]));
    assert_eq!(end["outcome"], "completed");
    assert_eq!(chat.oneshot_runs().len(), 1);
    assert_eq!(chat.title(&conversation), "Weekly Review Plan");
}

#[test]
fn a_failed_or_empty_title_run_titles_from_the_first_six_words() {
    let chat = chat();
    // No one-shot script: the backend cannot run one, as a CLI that is not installed.
    let missing = chat.create();
    send(&chat, &missing, Script::Events(vec![delta("ok")]));
    assert_eq!(titled(&chat, &missing), "plan my week from my notes");

    let failed = chat.create();
    chat.oneshot(Script::Events(vec![
        delta("Half a title"),
        BackendEvent::Error {
            message: "claude_cli exited with code 1".into(),
        },
    ]));
    send(&chat, &failed, Script::Events(vec![delta("ok")]));
    assert_eq!(titled(&chat, &failed), "plan my week from my notes");

    let empty = chat.create();
    chat.oneshot(Script::Events(vec![delta(" \"New conversation\" \n")]));
    send(&chat, &empty, Script::Events(vec![delta("ok")]));
    assert_eq!(titled(&chat, &empty), "plan my week from my notes");
}

#[test]
fn stop_kills_the_title_run_with_the_turn_and_the_title_falls_back() {
    let chat = chat();
    let conversation = chat.create();
    chat.oneshot(Script::Hang);
    chat.queue(Script::Hang);
    let sent = chat.send_text(
        &conversation,
        json!({ "backend": "claude_cli" }),
        "plan my week from my notes please",
    );
    let turn_id = sent["turnId"].as_str().unwrap().to_owned();
    chat.wait("the title run", |chat| chat.oneshot_runs().len() == 1);
    let stopped = chat.invoke(
        "agent_cancel_turn",
        json!({ "conversationId": conversation }),
    );
    assert_eq!(stopped.unwrap(), json!({ "ok": true }));
    assert_eq!(chat.ended(&turn_id)["outcome"], "cancelled");
    assert_eq!(titled(&chat, &conversation), "plan my week from my notes");
    assert!(chat.oneshot_runs()[0].2, "the title run was stopped");
}

/// Sends the message the title prompt quotes, with `script` for the turn's own run.
fn send(chat: &Chat, conversation: &str, script: Script) -> Value {
    chat.queue(script);
    let sent = chat.send_text(
        conversation,
        json!({ "backend": "claude_cli" }),
        "plan my week from my notes please",
    );
    chat.ended(sent["turnId"].as_str().unwrap())
}
