//! Golden prompts: `prompt_golden.json` holds each case's input and the prompt Electron's
//! `assemblePrompt` built from it, run in node with tsx (see the PR that added it).

use serde_json::Value;

use super::{AssembleInput, MessageAttachment, PromptContext, assemble};
use crate::agent::chat::{AgentBackendId, AgentTurnPermissions};
use crate::agent::store::Message;

const GOLDEN: &str = include_str!("prompt_golden.json");

fn golden(name: &str) {
    let cases: Vec<Value> = serde_json::from_str(GOLDEN).unwrap();
    let case = cases.iter().find(|case| case["name"] == name).unwrap();
    let history: Vec<Message> = case["history"]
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
        .collect();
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
