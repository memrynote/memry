//! Ported from `cli/__tests__/agy-spawn.test.ts` and `agy-stream-parser.test.ts`. Events are
//! compared as the JSON Electron's parser emits; the stream lines are agy 1.2.7 transcripts.

use serde_json::json;

use super::*;

fn strings(args: Vec<OsString>) -> Vec<String> {
    args.into_iter()
        .map(|arg| arg.into_string().unwrap())
        .collect()
}

fn permissions(access_mode: AgentAccessMode, web_search_enabled: bool) -> AgentTurnPermissions {
    AgentTurnPermissions {
        access_mode,
        web_search_enabled,
    }
}

#[test]
fn a_turn_streams_the_prompt_over_stdin_and_carries_its_secrets_in_the_environment() {
    let args = strings(agy_args(
        AGY_VAULT,
        permissions(AgentAccessMode::VaultOnly, false),
        None,
    ));
    assert_eq!(
        args,
        [
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--disable-slash-commands",
            "--project",
            "memry-agent-vault",
        ]
    );
    assert_eq!(
        agy_env(
            "http://127.0.0.1:54321/mcp",
            "test-token",
            "turn-grant-1",
            "window-1"
        ),
        [
            ("MEMRY_MCP_URL", "http://127.0.0.1:54321/mcp".to_owned()),
            ("MEMRY_AGENT_TOKEN", "test-token".to_owned()),
            ("MEMRY_AGENT_TURN", "turn-grant-1".to_owned()),
            ("MEMRY_AGENT_WINDOW", "window-1".to_owned()),
        ]
    );
    assert_eq!(
        String::from_utf8(prompt_line("User: /notes please")).unwrap(),
        "{\"event\":\"user\",\"message\":{\"content\":\"User: /notes please\"}}\n"
    );
}

const AGY_VAULT: &str = "memry-agent-vault";

#[test]
fn computer_access_opens_the_sandbox_and_a_model_is_passed() {
    let args = strings(agy_args(
        "memry-agent-computer",
        permissions(AgentAccessMode::ComputerAccess, false),
        Some("gemini-3.1-pro-high"),
    ));
    assert_eq!(
        args[5..],
        [
            "--project",
            "memry-agent-computer",
            "--dangerously-skip-permissions",
            "--add-dir",
            "/",
            "--model",
            "gemini-3.1-pro-high",
        ]
    );
    let vault = strings(agy_args(
        AGY_VAULT,
        permissions(AgentAccessMode::VaultOnly, true),
        None,
    ));
    assert!(
        !vault
            .iter()
            .any(|arg| arg == "--dangerously-skip-permissions")
    );
}

const INIT: &str = r#"{"event":"init","conversation_id":"ce54","init":{"cwd":"/tmp/memry-agy","tools":["call_mcp_tool"],"permission_mode":"request-review"}}"#;
const TOOL_ACTIVE: &str = r#"{"event":"step_update","step_update":{"conversation_id":"ce54","step_index":4,"state":"ACTIVE","step_type":"tool","tool_name":"call_mcp_tool","tool_info":{"name":"call_mcp_tool","parameters":{"Arguments":{"query":"invoice"},"ServerName":"memry","ToolName":"notes_search"}}}}"#;
const TOOL_DONE: &str = r#"{"event":"step_update","step_update":{"conversation_id":"ce54","step_index":4,"state":"DONE","step_type":"tool","tool_name":"call_mcp_tool","tool_info":{"name":"call_mcp_tool","parameters":{"Arguments":{},"ServerName":"memry","ToolName":"notes_search"},"output":"{\"ok\":true,\"value\":\"PONG\"}"}}}"#;
const TOOL_ERROR: &str = r#"{"event":"step_update","step_update":{"conversation_id":"ce54","step_index":2,"state":"ERROR","step_type":"tool","tool_name":"call_mcp_tool","tool_info":{"name":"call_mcp_tool","parameters":{"Arguments":{},"ServerName":"memry","ToolName":"notes_create"},"output":"{\"code\":\"PERMISSION_DENIED\",\"message\":\"probe denied\"}","error":{"type":"TOOL_ERROR","message":"{\"code\":\"PERMISSION_DENIED\",\"message\":\"probe denied\"}"}}}}"#;
const THINKING_ONLY: &str = r#"{"event":"step_update","step_update":{"conversation_id":"ce54","step_index":1,"state":"DONE","step_type":"agent_response","duration_seconds":3.4}}"#;
const TEXT_ACTIVE: &str = r#"{"event":"step_update","step_update":{"conversation_id":"ce54","step_index":5,"state":"ACTIVE","step_type":"agent_response","text_delta":"Found "}}"#;
const TEXT_DONE: &str = r#"{"event":"step_update","step_update":{"conversation_id":"ce54","step_index":5,"state":"DONE","step_type":"agent_response","text_delta":"one note.\n"}}"#;
const RESULT_SUCCESS: &str = r#"{"event":"result","result":{"conversation_id":"ce54","status":"SUCCESS","response":"Found one note.\n","num_turns":1}}"#;
const RESULT_EMPTY: &str = r#"{"event":"result","result":{"conversation_id":"ce54","status":"SUCCESS","response":"","num_turns":1}}"#;
const RESULT_ERROR: &str = r#"{"event":"result","result":{"conversation_id":"","status":"ERROR","response":"","error":"authentication failed or timed out"}}"#;

fn collect(lines: &[&str]) -> Value {
    let mut parser = AgyParser::default();
    let events: Vec<_> = lines.iter().flat_map(|line| parser.line(line)).collect();
    serde_json::to_value(events).unwrap()
}

#[test]
fn translates_a_vault_tool_call_its_result_and_the_streamed_answer() {
    assert_eq!(
        collect(&[
            INIT,
            THINKING_ONLY,
            TOOL_ACTIVE,
            TOOL_DONE,
            TEXT_ACTIVE,
            TEXT_DONE,
            RESULT_SUCCESS
        ]),
        json!([
            { "kind": "noop" },
            { "kind": "noop" },
            { "kind": "tool_use", "toolUseId": "4", "name": "notes_search", "args": { "query": "invoice" } },
            { "kind": "tool_result", "toolUseId": "4", "ok": true, "data": { "ok": true, "value": "PONG" } },
            { "kind": "assistant_delta", "text": "Found " },
            { "kind": "assistant_delta", "text": "one note.\n" },
            { "kind": "message_stop" },
        ])
    );
}

#[test]
fn recovers_the_vault_error_code_from_the_string_agy_flattens_a_failed_call_into() {
    assert_eq!(
        collect(&[TOOL_ERROR]),
        json!([{
            "kind": "tool_result",
            "toolUseId": "2",
            "ok": false,
            "error": { "code": "PERMISSION_DENIED", "message": "probe denied" }
        }])
    );
}

#[test]
fn a_successful_run_with_no_answer_is_an_error_unless_text_streamed() {
    let events = collect(&[INIT, RESULT_EMPTY]);
    assert_eq!(events[1]["kind"], "error");
    assert!(
        events[1]["message"]
            .as_str()
            .unwrap()
            .contains("denied by policy")
    );
    assert_eq!(
        collect(&[TEXT_ACTIVE, RESULT_EMPTY])[1],
        json!({ "kind": "message_stop" })
    );
}

#[test]
fn failed_results_report_their_error_or_status() {
    assert_eq!(
        collect(&[
            RESULT_ERROR,
            r#"{"event":"result","result":{"status":"ERROR","response":"","error":{"message":"quota exhausted"}}}"#,
            r#"{"event":"result","result":{"status":"TIMEOUT","response":""}}"#,
        ]),
        json!([
            { "kind": "error", "message": "authentication failed or timed out" },
            { "kind": "error", "message": "quota exhausted" },
            { "kind": "error", "message": "Antigravity CLI reported status TIMEOUT" },
        ])
    );
}

#[test]
fn failed_tool_steps_fall_back_to_the_output_then_to_a_generic_message() {
    assert_eq!(
        collect(&[
            r#"{"event":"step_update","step_update":{"step_index":7,"state":"CANCELLED","step_type":"tool","tool_name":"call_mcp_tool","tool_info":{"parameters":{"ServerName":"memry","ToolName":"notes_create"}}}}"#,
            r#"{"event":"step_update","step_update":{"step_index":3,"state":"ERROR","step_type":"tool","tool_name":"run_command","tool_info":{"parameters":{},"output":"command denied by policy"}}}"#,
        ]),
        json!([
            { "kind": "tool_result", "toolUseId": "7", "ok": false, "error": { "code": "TOOL_ERROR", "message": "Antigravity CLI tool call failed" } },
            { "kind": "tool_result", "toolUseId": "3", "ok": false, "error": { "code": "TOOL_ERROR", "message": "command denied by policy" } },
        ])
    );
}

#[test]
fn built_in_tools_keep_their_name_arguments_and_plain_output() {
    assert_eq!(
        collect(&[
            r#"{"event":"step_update","step_update":{"step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"view_file","tool_info":{"name":"view_file","parameters":{"AbsolutePath":"/tmp/x"}}}}"#,
            r#"{"event":"step_update","step_update":{"step_index":2,"state":"DONE","step_type":"tool","tool_name":"view_file","tool_info":{"parameters":{},"output":"107 lines, 5465 bytes"}}}"#,
            r#"{"event":"step_update","step_update":{"step_index":0,"state":"DONE","step_type":"user_input"}}"#,
        ]),
        json!([
            { "kind": "tool_use", "toolUseId": "2", "name": "view_file", "args": { "AbsolutePath": "/tmp/x" } },
            { "kind": "tool_result", "toolUseId": "2", "ok": true, "data": "107 lines, 5465 bytes" },
            { "kind": "noop" },
        ])
    );
}

#[test]
fn unknown_shapes_and_unparseable_lines_are_reported_not_dropped() {
    assert_eq!(
        collect(&[
            r#"{"event":"presence","presence":{"host":"laptop"}}"#,
            "not json"
        ]),
        json!([
            { "kind": "unknown", "raw": { "event": "presence", "presence": { "host": "laptop" } } },
            { "kind": "unknown", "raw": "not json" },
        ])
    );
}
