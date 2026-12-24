//! Attached references through `agent_send_turn` (#3545 J3d, #7302): the composer attaches the
//! open note to every turn sent with a note tab open. Electron snapshots each attachment as a
//! reference (`attachment-snapshotter.ts:5-17`), keeps it on the user message and renders it
//! under `--- Attached references ---` (`prompt-assembler.ts:136-142,192-246`); the title run
//! lists it (`turn.ts:587-592`).

use serde_json::{Value, json};

use crate::agent_chat::{Chat, Script, chat, delta};

/// Sends `text` with `attachments` from window "main" on the fake model.
fn send(chat: &Chat, conversation: &str, attachments: Value) -> Value {
    let request = json!({
        "conversationId": conversation,
        "sourceWindowId": "main",
        "text": "summarize this",
        "attachments": attachments,
        "backendOptions": { "backend": "claude_cli" },
    });
    chat.invoke("agent_send_turn", json!({ "request": request }))
        .unwrap()
}

fn current_note() -> Value {
    json!([{ "kind": "current_note", "ref_id": "__current__", "label": "Weekly plan" }])
}

#[test]
fn a_turn_with_the_current_note_attached_reaches_the_backend_with_its_reference() {
    let chat = chat();
    let conversation = chat.create();
    chat.queue(Script::Events(vec![delta("Sure")]));
    let sent = send(&chat, &conversation, current_note());
    assert_eq!(sent["ok"], true, "refused: {sent}");
    let end = chat.ended(sent["turnId"].as_str().unwrap());
    assert_eq!(end["outcome"], "completed");

    let prompts = chat.turn_prompts();
    assert!(
        prompts[0].ends_with(
            "\n--- Attached references ---\n\
             Attached reference: Weekly plan (__current__)\n\
             \n\
             User: summarize this"
        ),
        "prompt tail: {:?}",
        &prompts[0][prompts[0].len().saturating_sub(200)..]
    );

    // The user message keeps the snapshot in `MessageAttachmentSchema`'s shape.
    let messages = chat.messages(&conversation);
    let attachments = messages[0]["attachments"].as_array().unwrap();
    assert_eq!(attachments.len(), 1);
    let attachment = &attachments[0];
    assert!(attachment["snapshotAt"].as_i64().unwrap() > 0);
    let mut shape = attachment.clone();
    shape.as_object_mut().unwrap().remove("snapshotAt");
    assert_eq!(
        shape,
        json!({
            "kind": "current_note",
            "refId": "__current__",
            "label": "Weekly plan",
            "snapshot": { "mode": "reference_only", "id": "__current__" },
        })
    );

    // The first turn's title run lists it (`assembleTitlePrompt`).
    chat.wait("the title run", |chat| !chat.oneshot_runs().is_empty());
    let title_prompt = &chat.oneshot_runs()[0].0;
    assert!(
        title_prompt.ends_with(
            "User message: summarize this\n\nAttached references:\n- current_note: Weekly plan"
        ),
        "title prompt: {title_prompt}"
    );
}

#[test]
fn a_folder_reference_names_its_path_and_the_tool_that_drills_in() {
    let chat = chat();
    let conversation = chat.create();
    chat.queue(Script::Events(vec![delta("Sure")]));
    let folder = json!([{ "kind": "folder", "ref_id": "Projects/Q3", "label": "Q3" }]);
    let sent = send(&chat, &conversation, folder);
    assert_eq!(sent["ok"], true, "refused: {sent}");
    chat.ended(sent["turnId"].as_str().unwrap());

    let prompts = chat.turn_prompts();
    assert!(prompts[0].ends_with(
        "\n--- Attached references ---\n\
         Attached folder reference: Projects/Q3 - use vault_list_folder to drill in\n\
         \n\
         User: summarize this"
    ));
    let messages = chat.messages(&conversation);
    assert_eq!(
        messages[0]["attachments"][0]["snapshot"],
        json!({ "mode": "reference_only", "path": "Projects/Q3" })
    );
}

/// `AttachmentInputSchema` admits eight kinds; Electron's IPC parse throws on any other. Here
/// the refusal is the response envelope the composer shows, and nothing is written or run.
#[test]
fn an_unsupported_attachment_kind_refuses_the_turn_visibly() {
    let chat = chat();
    let conversation = chat.create();
    let unknown = json!([
        { "kind": "current_note", "ref_id": "__current__", "label": "Weekly plan" },
        { "kind": "spreadsheet", "ref_id": "s1", "label": "Budget" },
    ]);
    let sent = send(&chat, &conversation, unknown);
    assert_eq!(sent["ok"], false);
    assert_eq!(
        sent["error"],
        "Agent Chat cannot attach a spreadsheet reference."
    );
    assert!(sent.get("turnId").is_none());
    assert!(chat.messages(&conversation).is_empty());
    assert!(chat.turn_prompts().is_empty());

    // The conversation is not left locked: the next turn goes through.
    chat.queue(Script::Events(vec![delta("Sure")]));
    let sent = send(&chat, &conversation, current_note());
    assert_eq!(sent["ok"], true, "refused: {sent}");
    chat.ended(sent["turnId"].as_str().unwrap());
}
