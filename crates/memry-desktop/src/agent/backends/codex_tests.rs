//! Ported from `cli/__tests__/codex-spawn.test.ts` and `codex-stream-parser.test.ts`. Events
//! are compared as the JSON Electron's parser emits.

use std::path::Path;

use serde_json::json;

use super::*;

const WORKDIR: &str = "/tmp/memry-agent-workdir";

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
fn a_turn_passes_the_mcp_server_through_overrides_and_the_capability_through_env() {
    let args = codex_args(
        Path::new(WORKDIR),
        "high",
        None,
        permissions(AgentAccessMode::VaultOnly, false),
        Some("http://127.0.0.1:54321/mcp"),
        Some("hello"),
    );
    assert_eq!(
        strings(args),
        [
            "--ask-for-approval",
            "never",
            "--disable",
            "shell_tool",
            "--disable",
            "apply_patch_freeform",
            "exec",
            "--json",
            "--sandbox",
            "read-only",
            "--ephemeral",
            "--ignore-user-config",
            "--ignore-rules",
            "--skip-git-repo-check",
            "-C",
            WORKDIR,
            "-c",
            "model_reasoning_effort=\"high\"",
            "-c",
            "mcp_servers.memry.url=\"http://127.0.0.1:54321/mcp\"",
            "-c",
            "mcp_servers.memry.bearer_token_env_var=\"MEMRY_AGENT_TOKEN\"",
            "-c",
            "mcp_servers.memry.env_http_headers={\"X-Memry-Turn\"=\"MEMRY_AGENT_TURN\",\"X-Memry-Window\"=\"MEMRY_AGENT_WINDOW\"}",
            "-c",
            "mcp_servers.memry.default_tools_approval_mode=\"approve\"",
            "--",
            "hello",
        ]
    );
    assert_eq!(
        codex_env("test-token", "turn-grant-1", "window-1"),
        [
            ("MEMRY_AGENT_TOKEN", "test-token".to_owned()),
            ("MEMRY_AGENT_TURN", "turn-grant-1".to_owned()),
            ("MEMRY_AGENT_WINDOW", "window-1".to_owned()),
        ]
    );
}

#[test]
fn web_search_keeps_the_read_only_sandbox_and_computer_access_opens_it() {
    let web = strings(codex_args(
        Path::new(WORKDIR),
        "medium",
        None,
        permissions(AgentAccessMode::VaultOnly, true),
        None,
        Some("search for this"),
    ));
    assert_eq!(
        web[..7],
        [
            "--ask-for-approval",
            "never",
            "--search",
            "--disable",
            "shell_tool",
            "--disable",
            "apply_patch_freeform"
        ]
    );
    let sandbox =
        |args: &[String]| args[args.iter().position(|a| a == "--sandbox").unwrap() + 1].clone();
    assert_eq!(sandbox(&web), "read-only");

    let computer = strings(codex_args(
        Path::new(WORKDIR),
        "medium",
        None,
        permissions(AgentAccessMode::ComputerAccess, false),
        None,
        Some("inspect files"),
    ));
    assert!(
        !computer
            .iter()
            .any(|a| a == "shell_tool" || a == "apply_patch_freeform")
    );
    assert_eq!(sandbox(&computer), "danger-full-access");
}

#[test]
fn the_prompt_is_last_after_an_optional_model_and_the_end_of_options() {
    let args = |model, prompt| {
        strings(codex_args(
            Path::new(WORKDIR),
            "medium",
            model,
            AgentTurnPermissions::default(),
            None,
            prompt,
        ))
    };
    let plain = args(None, Some("PROMPT BODY"));
    assert_eq!(plain.last().unwrap(), "PROMPT BODY");
    assert!(!plain.iter().any(|a| a == "--model"));
    let model = args(Some("gpt-5.5"), Some("PROMPT BODY"));
    assert_eq!(
        model[model.len() - 4..],
        ["--model", "gpt-5.5", "--", "PROMPT BODY"]
    );
    assert_eq!(args(None, None)[plain.len() - 2..], ["--", "-"]);
}

#[test]
fn the_prompt_leaves_the_command_line_past_20000_utf16_units_or_for_a_batch_shim() {
    let exe = Path::new("/usr/local/bin/codex");
    assert!(prompt_on_argv(&"a".repeat(ARGV_PROMPT_LIMIT), exe));
    assert!(prompt_on_argv("- buy milk", exe));
    assert!(
        !prompt_on_argv("-", exe),
        "codex reads `-` as the stdin marker"
    );
    assert!(!prompt_on_argv(&"a".repeat(ARGV_PROMPT_LIMIT + 1), exe));
    // An emoji is two UTF-16 units: 10 001 characters, 20 002 units.
    assert!(!prompt_on_argv(&"😀".repeat(10_001), exe));
    assert!(prompt_on_argv(&"😀".repeat(10_000), exe));
    for shim in ["codex.cmd", "codex.CMD", "codex.bat", "codex.Bat"] {
        let shim = Path::new("C:/npm").join(shim);
        assert!(!prompt_on_argv("hi", &shim), "{}", shim.display());
    }
    assert!(prompt_on_argv("hi", Path::new("C:/npm/codex.exe")));
}

fn parse(lines: &[Value]) -> Value {
    let mut parser = CodexParser;
    let events: Vec<_> = lines
        .iter()
        .flat_map(|line| parser.line(&line.to_string()))
        .collect();
    serde_json::to_value(events).unwrap()
}

#[test]
fn messages_reasoning_stops_and_errors() {
    assert_eq!(
        parse(&[
            json!({ "type": "item.completed", "item": { "type": "agent_message", "text": "Done" } }),
            json!({ "type": "item.completed", "item": { "id": "item_0", "type": "reasoning", "text": "**Planning**" } }),
            json!({ "type": "turn.completed", "usage": {} }),
            json!({ "type": "error", "message": "rate limited" }),
            json!({ "type": "error", "error": "network unavailable" }),
            json!({ "type": "error", "error": { "message": "model missing" } }),
            json!({ "type": "error", "error": {} }),
            json!({ "type": "turn.failed", "error": { "message": "usage limit reached" } }),
        ]),
        json!([
            { "kind": "assistant_delta", "text": "Done" },
            { "kind": "reasoning_delta", "text": "**Planning**", "startsBlock": true },
            { "kind": "message_stop" },
            { "kind": "error", "message": "rate limited" },
            { "kind": "error", "message": "network unavailable" },
            { "kind": "error", "message": "model missing" },
            { "kind": "error", "message": "Codex backend reported an error" },
            { "kind": "error", "message": "usage limit reached" },
        ])
    );
}

#[test]
fn mcp_tool_calls_become_tool_events() {
    let call = |kind: &str, extra: Value| {
        let mut item =
            json!({ "id": "item_1", "type": "mcp_tool_call", "tool": "vault_create_task" });
        item.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        json!({ "type": kind, "item": item })
    };
    assert_eq!(
        parse(&[
            call("item.started", json!({ "arguments": { "title": "Plan" } })),
            call("item.started", json!({})),
            call(
                "item.completed",
                json!({ "result": { "id": "t1" }, "status": "completed" })
            ),
            call("item.completed", json!({ "status": "completed" })),
            call(
                "item.completed",
                json!({ "status": "failed", "error": { "code": "DENIED", "message": "no" } })
            ),
            call(
                "item.completed",
                json!({ "status": "failed", "error": { "code": "BAD_REQUEST" } })
            ),
            call(
                "item.completed",
                json!({ "status": "failed", "error": "approval denied" })
            ),
            call("item.completed", json!({ "status": "failed" })),
        ]),
        json!([
            { "kind": "tool_use", "toolUseId": "item_1", "name": "vault_create_task", "args": { "title": "Plan" } },
            { "kind": "tool_use", "toolUseId": "item_1", "name": "vault_create_task", "args": {} },
            { "kind": "tool_result", "toolUseId": "item_1", "ok": true, "data": { "id": "t1" } },
            { "kind": "tool_result", "toolUseId": "item_1", "ok": true, "data": null },
            { "kind": "tool_result", "toolUseId": "item_1", "ok": false, "error": { "code": "DENIED", "message": "no" } },
            { "kind": "tool_result", "toolUseId": "item_1", "ok": false, "error": { "code": "MCP_TOOL_ERROR", "message": "Codex MCP tool call failed" } },
            { "kind": "tool_result", "toolUseId": "item_1", "ok": false, "error": { "code": "MCP_TOOL_ERROR", "message": "approval denied" } },
            { "kind": "tool_result", "toolUseId": "item_1", "ok": false, "error": { "code": "MCP_TOOL_ERROR", "message": "Codex MCP tool call failed" } },
        ])
    );
}

#[test]
fn lifecycle_noise_is_ignored_and_the_rest_kept_as_unknown() {
    let mut parser = CodexParser;
    assert_eq!(
        serde_json::to_value(parser.line("not-json")).unwrap(),
        json!([{ "kind": "unknown", "raw": "not-json" }])
    );
    assert_eq!(
        parse(&[
            json!({ "type": "thread.started" }),
            json!({ "type": "turn.started" }),
            json!({ "type": "item.completed", "item": { "type": "reasoning" } }),
            json!({ "type": "unexpected.event", "value": 1 }),
        ]),
        json!([
            { "kind": "noop" },
            { "kind": "noop" },
            { "kind": "noop" },
            { "kind": "unknown", "raw": { "type": "unexpected.event", "value": 1 } },
        ])
    );
}
