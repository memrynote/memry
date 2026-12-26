//! Golden prompts: `prompt_golden.json` holds each case's input and the prompt Electron's
//! `assemblePrompt` built from it, run in node with tsx (see the PR that added it).

use serde_json::{Value, json};

use super::{AssembleInput, MessageAttachment, PromptContext, assemble};
use crate::agent::chat::{AgentBackendId, AgentTurnPermissions};
use crate::agent::store::Message;

const GOLDEN: &str = include_str!("prompt_golden.json");

fn messages(history: &Value) -> Vec<Message> {
    history
        .as_array()
        .unwrap()
        .iter()
        .map(|message| Message {
            id: message["id"].as_str().unwrap().to_owned(),
            conversation_id: "c1".to_owned(),
            role: message["role"].as_str().unwrap().to_owned(),
            content: message["content"].clone(),
            attachments: Value::Array(Vec::new()),
            tool_call_id: None,
            status: "completed".to_owned(),
            created_at: message["createdAt"].as_i64().unwrap(),
            updated_at: message["createdAt"].as_i64().unwrap(),
        })
        .collect()
}

fn golden(name: &str) {
    let cases: Vec<Value> = serde_json::from_str(GOLDEN).unwrap();
    let case = cases.iter().find(|case| case["name"] == name).unwrap();
    let history = messages(&case["history"]);
    let attachments: Vec<MessageAttachment> =
        serde_json::from_value(case["attachments"].clone()).unwrap();
    let permissions: AgentTurnPermissions =
        serde_json::from_value(case["permissions"].clone()).unwrap();
    let backend: AgentBackendId = serde_json::from_value(case["backend"].clone()).unwrap();
    let context = PromptContext {
        now: jiff::Timestamp::from_millisecond(case["context"]["nowMs"].as_i64().unwrap()).unwrap(),
        timezone: case["context"]["timezone"].as_str().unwrap().to_owned(),
    };
    let prompt = assemble(&AssembleInput {
        history: &history,
        user_message: case["userMessage"].as_str().unwrap(),
        attachments: &attachments,
        permissions,
        backend,
        context: &context,
        tools_available: case["toolsAvailable"].as_bool().unwrap(),
    });
    let expected = case["expected"].as_str().unwrap();
    for (line, (ours, electrons)) in prompt.lines().zip(expected.lines()).enumerate() {
        assert_eq!(ours, electrons, "{name}: line {} differs", line + 1);
    }
    assert_eq!(prompt, expected, "{name}");
}

#[test]
fn a_first_turn_is_electrons_prompt() {
    golden("first_turn");
}

#[test]
fn a_turn_with_history_replays_the_compacted_conversation_as_electron_does() {
    golden("with_history");
}

#[test]
fn a_turn_with_page_context_frames_the_attached_references_as_electron_does() {
    golden("page_context");
}

#[test]
fn a_tools_off_turn_drops_the_tool_sections_and_an_unknown_zone_tells_the_utc_day() {
    golden("tools_off");
}

#[test]
fn markers_from_older_builds_keep_each_window_as_electron_does() {
    golden("older_markers");
}

/// A tools-on Claude Code turn over `history` (`{id, role, content, createdAt}` rows) with
/// `attachments`, as the Electron cases below call `assemblePrompt`.
fn prompt(history: Value, user_message: &str, attachments: Value) -> String {
    let cases: Vec<Value> = serde_json::from_str(GOLDEN).unwrap();
    let first = cases
        .iter()
        .find(|case| case["name"] == "first_turn")
        .unwrap();
    let attachments: Vec<MessageAttachment> = serde_json::from_value(attachments).unwrap();
    assemble(&AssembleInput {
        history: &messages(&history),
        user_message,
        attachments: &attachments,
        permissions: serde_json::from_value(first["permissions"].clone()).unwrap(),
        backend: AgentBackendId::ClaudeCli,
        context: &PromptContext {
            now: jiff::Timestamp::from_millisecond(0).unwrap(),
            timezone: "UTC".to_owned(),
        },
        tools_available: true,
    })
}

fn row(id: &str, role: &str, data: Value, created_at: i64) -> Value {
    json!({ "id": id, "role": role, "content": { "role": role, "data": data }, "createdAt": created_at })
}

fn marker(payload: Value, created_at: i64) -> Value {
    row(
        "compact-1",
        "system",
        json!({ "kind": "compacted", "payload": payload }),
        created_at,
    )
}

/// `prompt-assembler.test.ts:22`
#[test]
fn an_attached_memry_file_block_reaches_the_model_inside_the_user_message() {
    let block = "```memry-file name=\"app.log\" bytes=16\nERROR disk full\n\n```";
    let message = format!("what failed?\n\n{block}");
    let out = prompt(json!([]), &message, json!([]));
    assert!(out.ends_with(&format!("User: {message}")));
}

/// `prompt-assembler.test.ts:161,223`
#[test]
fn attachments_print_their_optional_fields_only_when_present() {
    let attachment = |kind: &str, ref_id: &str, label: &str, snapshot: Value| json!({ "kind": kind, "refId": ref_id, "label": label, "snapshotAt": 0, "snapshot": snapshot });
    let out = prompt(
        json!([]),
        "q",
        json!([attachment(
            "journal",
            "journal:2026-05-14",
            "Today",
            json!({ "mode": "inline_journal", "date": "2026-05-14", "contentMarkdown": "Journal body", "truncated": true }),
        )]),
    );
    assert!(out.contains("Attached journal entry: 2026-05-14 (journal:2026-05-14)"));
    assert!(out.contains("Journal body"));
    assert!(out.contains("[truncated; use vault_get_journal_entry for full content]"));

    let out = prompt(
        json!([]),
        "q",
        json!([
            attachment(
                "journal",
                "journal:2026-05-15",
                "Tomorrow",
                json!({ "mode": "inline_journal", "date": "2026-05-15", "contentMarkdown": "Short entry", "truncated": false }),
            ),
            attachment(
                "task",
                "task-2",
                "No date",
                json!({ "mode": "inline_task", "title": "No date", "status": "todo" }),
            ),
            attachment(
                "project",
                "project-2",
                "Empty Project",
                json!({ "mode": "inline_project", "name": "Empty Project" }),
            ),
        ]),
    );
    assert!(out.contains("Attached journal entry: 2026-05-15 (journal:2026-05-15)"));
    assert!(!out.contains("vault_get_journal_entry for full content"));
    assert!(out.contains("Attached task: No date (task-2) status=todo"));
    assert!(!out.contains("due="));
    assert!(!out.contains("project="));
    assert!(out.contains("Attached project: Empty Project (project-2)"));
    assert!(!out.contains("tasks=0"));
}

/// `prompt-assembler.test.ts:271`
#[test]
fn a_tool_call_and_its_result_are_summarized_in_history() {
    let history = json!([
        row(
            "m1",
            "tool_call",
            json!({ "tool": "vault_create_task", "args": { "title": "X" }, "status": "completed" }),
            1,
        ),
        row(
            "m2",
            "tool_result",
            json!({ "ok": true, "data": { "id": "t1" } }),
            2
        ),
    ]);
    let out = prompt(history, "q", json!([]));
    assert!(
        out.contains("Tool call: vault_create_task\nArgs: {\"title\":\"X\"}\nStatus: completed")
    );
    assert!(out.contains("Tool result: {\"id\":\"t1\"}"));
}

/// `prompt-assembler.test.ts:467`: a marker from before `summarizedFromStart` covers through its
/// id; what came after that id, before the marker, stays.
#[test]
fn the_latest_summary_replaces_the_summarized_prefix() {
    let history = json!([
        row(
            "old-1",
            "user",
            json!({ "text": "summarized user text" }),
            1
        ),
        row(
            "old-2",
            "assistant",
            json!({ "text": "summarized assistant text" }),
            2
        ),
        row("keep-1", "user", json!({ "text": "kept user text" }), 3),
        marker(
            json!({
                "summary": "Earlier in this conversation: old decisions",
                "summarizedThroughId": "old-2",
                "summarizedAt": 1,
            }),
            4,
        ),
    ]);
    let out = prompt(history, "now", json!([]));
    let summary = out
        .find("Earlier in this conversation: old decisions")
        .unwrap();
    let kept = out.find("kept user text").unwrap();
    assert!(summary < kept);
    assert!(!out.contains("summarized user text"));
    assert!(!out.contains("summarized assistant text"));
}

/// `prompt-assembler.test.ts:516,548`
#[test]
fn a_marker_with_incomplete_metadata_keeps_the_history() {
    let out = prompt(
        json!([
            row("old-1", "user", json!({ "text": "original text" }), 1),
            marker(json!({ "summary": "Missing summarized id" }), 2),
        ]),
        "now",
        json!([]),
    );
    assert!(out.contains("original text"));
    assert!(out.contains("Missing summarized id"));

    let out = prompt(
        json!([
            row("old-1", "user", json!({ "text": "visible old text" }), 1),
            marker(
                json!({ "summary": 123, "summarizedThroughId": "missing" }),
                2
            ),
        ]),
        "now",
        json!([]),
    );
    assert!(out.contains("visible old text"));
    assert!(out.contains("Earlier in this conversation: compacted."));
}
