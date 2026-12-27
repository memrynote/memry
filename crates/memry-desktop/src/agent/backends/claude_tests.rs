//! Ported from `cli/__tests__/spawn.test.ts` and `stream-parser.test.ts`.

use std::path::Path;

use serde_json::json;

use super::*;

fn strings(args: Vec<OsString>) -> Vec<String> {
    args.into_iter()
        .map(|arg| arg.into_string().unwrap())
        .collect()
}

const VAULT_ONLY: AgentTurnPermissions = AgentTurnPermissions {
    access_mode: AgentAccessMode::VaultOnly,
    web_search_enabled: false,
};

#[test]
fn a_turn_runs_with_the_strict_mcp_config_and_only_the_vault_tools() {
    let config = Path::new("/tmp/memry-claude-x/mcp-config.json");
    let args = claude_args(
        "low",
        None,
        VAULT_ONLY,
        Some((config, "mcp__memry__vault_read_note")),
    );
    assert_eq!(
        strings(args),
        [
            "-p",
            "--input-format",
            "text",
            "--output-format",
            "stream-json",
            "--include-partial-messages",
            "--verbose",
            "--mcp-config",
            "/tmp/memry-claude-x/mcp-config.json",
            "--strict-mcp-config",
            "--no-session-persistence",
            "--tools",
            "",
            "--allowed-tools",
            "mcp__memry__vault_read_note",
            "--effort",
            "low",
        ]
    );
}

#[test]
fn web_search_adds_the_web_tools_and_keeps_the_vault_scope() {
    let permissions = AgentTurnPermissions {
        web_search_enabled: true,
        ..VAULT_ONLY
    };
    let args = strings(claude_args(
        "low",
        Some("opus"),
        permissions,
        Some((Path::new("/c.json"), "mcp__memry__vault_read_note")),
    ));
    let after = |flag: &str| args[args.iter().position(|arg| arg == flag).unwrap() + 1].clone();
    assert_eq!(after("--tools"), "WebSearch,WebFetch");
    assert_eq!(
        after("--allowed-tools"),
        "mcp__memry__vault_read_note,WebSearch,WebFetch"
    );
    assert_eq!(args[args.len() - 2..], ["--model", "opus"]);
    assert!(!args.contains(&"--permission-mode".to_owned()));
}

#[test]
fn computer_access_keeps_vault_tools_allowed_under_dont_ask() {
    let permissions = AgentTurnPermissions {
        access_mode: AgentAccessMode::ComputerAccess,
        web_search_enabled: false,
    };
    let catalog_tools = allowed_agent_tools();
    let args = strings(claude_args(
        "low",
        None,
        permissions,
        Some((Path::new("/c.json"), &catalog_tools)),
    ));
    let tail = &args[args.iter().position(|arg| arg == "--tools").unwrap()..];
    assert_eq!(
        tail,
        [
            "--tools",
            "default",
            "--add-dir",
            "/",
            "--permission-mode",
            "dontAsk",
            "--allowed-tools",
            catalog_tools.as_str(),
            "--effort",
            "low"
        ]
    );
    let allowed: Vec<&str> = catalog_tools.split(',').collect();
    for tool in [
        "mcp__memry__vault_list_folder",
        "mcp__memry__vault_get_tags",
        "mcp__memry__vault_search_notes",
        "mcp__memry__memry_help_search",
        "mcp__memry__memry_help_read",
        "mcp__memry__vault_create_folder",
    ] {
        assert!(allowed.contains(&tool), "missing {tool}");
    }
}

#[test]
fn computer_access_with_web_search_allows_vault_and_web_tools_under_dont_ask() {
    let permissions = AgentTurnPermissions {
        access_mode: AgentAccessMode::ComputerAccess,
        web_search_enabled: true,
    };
    let args = strings(claude_args(
        "low",
        None,
        permissions,
        Some((Path::new("/c.json"), "mcp__memry__vault_read_note")),
    ));
    let after = |flag: &str| args[args.iter().position(|arg| arg == flag).unwrap() + 1].clone();
    assert_eq!(after("--tools"), "default");
    assert_eq!(after("--permission-mode"), "dontAsk");
    assert_eq!(
        after("--allowed-tools"),
        "mcp__memry__vault_read_note,WebSearch,WebFetch"
    );
}

#[test]
fn a_run_without_mcp_skips_user_mcp_servers_with_strict_flag() {
    let args = strings(claude_args(DEFAULT_CLAUDE_EFFORT, None, VAULT_ONLY, None));
    assert!(args.contains(&"--strict-mcp-config".to_owned()));
    for flag in ["--mcp-config", "--allowed-tools"] {
        assert!(!args.contains(&flag.to_owned()), "{flag}");
    }
}

#[test]
fn the_mcp_config_carries_the_bearer_and_the_turn() {
    let config: Value = serde_json::from_str(&mcp_config(&TurnMcp {
        url: "http://127.0.0.1:54321/mcp",
        token: "test-auth-value",
        write_grant: "turn-grant-1",
        window_id: "win-1",
    }))
    .unwrap();
    assert_eq!(
        config,
        json!({ "mcpServers": { "memry": {
            "type": "http",
            "url": "http://127.0.0.1:54321/mcp",
            "headers": {
                "Authorization": "Bearer test-auth-value",
                "X-Memry-Turn": "turn-grant-1",
                "X-Memry-Window": "win-1",
            },
        } } })
    );
}

#[test]
fn every_vault_tool_is_allowed_by_its_mcp_name() {
    let allowed = allowed_agent_tools();
    assert!(
        allowed
            .split(',')
            .all(|tool| tool.starts_with("mcp__memry__") && tool.len() > "mcp__memry__".len())
    );
    assert_eq!(
        allowed.split(',').count(),
        crate::agent::mcp::catalog().tools().count()
    );
}

fn parse(lines: &[Value]) -> Vec<BackendEvent> {
    let mut parser = ClaudeParser::default();
    lines
        .iter()
        .flat_map(|line| parser.line(&line.to_string()))
        .collect()
}

fn delta(text: &str) -> BackendEvent {
    BackendEvent::AssistantDelta { text: text.into() }
}

#[test]
fn text_deltas_stream_and_the_final_result_is_not_replayed() {
    let events = parse(&[
        json!({ "type": "stream_event", "event": { "type": "content_block_delta", "delta": { "type": "text_delta", "text": "Hel" } } }),
        json!({ "type": "content_block_delta", "delta": { "type": "text_delta", "text": "lo" } }),
        json!({ "type": "result", "result": "Hello" }),
        json!({ "type": "message_stop" }),
    ]);
    assert_eq!(
        events,
        [
            delta("Hel"),
            delta("lo"),
            BackendEvent::Noop,
            BackendEvent::MessageStop
        ]
    );
}

#[test]
fn a_result_without_streamed_text_is_the_reply() {
    assert_eq!(
        parse(&[json!({ "type": "result", "result": "Hello" })]),
        [delta("Hello")]
    );
}

#[test]
fn error_results_and_error_events_become_backend_errors() {
    assert_eq!(
        parse(&[
            json!({ "type": "result", "is_error": true, "result": "You've hit your limit · resets 5am" }),
            json!({ "type": "result", "is_error": true, "errors": ["quota exceeded", "try later"] }),
            json!({ "type": "error", "error": { "type": "rate_limit_error", "message": "Rate limit exceeded" } }),
            json!({ "type": "error", "message": "Auth expired" }),
        ]),
        [
            BackendEvent::Error {
                message: "You've hit your limit · resets 5am".into()
            },
            BackendEvent::Error {
                message: "quota exceeded; try later".into()
            },
            BackendEvent::Error {
                message: "Rate limit exceeded".into()
            },
            BackendEvent::Error {
                message: "Auth expired".into()
            },
        ]
    );
}

#[test]
fn tool_calls_open_empty_and_are_filled_from_the_whole_message() {
    let events = parse(&[
        json!({ "type": "content_block_start", "content_block": { "type": "tool_use", "id": "t1", "name": "vault_read_note", "input": {} } }),
        json!({ "type": "content_block_delta", "delta": { "type": "input_json_delta", "partial_json": "{\"id\"" } }),
        json!({ "type": "assistant", "message": { "content": [
            { "type": "text", "text": "x" },
            { "type": "tool_use", "id": "t1", "name": "vault_read_note", "input": { "id": "n1" } },
        ] } }),
    ]);
    let call = |args| BackendEvent::ToolUse {
        tool_use_id: "t1".into(),
        name: "vault_read_note".into(),
        args,
    };
    assert_eq!(
        events,
        [
            call(json!({})),
            BackendEvent::Noop,
            call(json!({ "id": "n1" }))
        ]
    );
}

#[test]
fn tool_results_come_from_user_messages() {
    let events = parse(&[
        json!({ "type": "user", "message": { "content": [
            { "type": "tool_result", "tool_use_id": "t1", "content": [{ "type": "text", "text": "{\"ok\":true}" }] },
            { "type": "tool_result", "tool_use_id": "t2", "is_error": true, "content": "{\"code\":\"NOT_FOUND\",\"message\":\"gone\"}" },
            { "type": "tool_result", "tool_use_id": "t3", "is_error": true, "content": "plain failure" },
        ] } }),
        json!({ "type": "user", "message": { "content": "hi" } }),
    ]);
    let failed = |id: &str, code: &str, message: &str| BackendEvent::ToolResult {
        tool_use_id: id.into(),
        ok: false,
        data: None,
        error: Some(ToolError {
            code: code.into(),
            message: message.into(),
        }),
    };
    assert_eq!(
        events,
        [
            BackendEvent::ToolResult {
                tool_use_id: "t1".into(),
                ok: true,
                data: Some(json!({ "ok": true })),
                error: None,
            },
            failed("t2", "NOT_FOUND", "gone"),
            failed("t3", "INTERNAL", "plain failure"),
            BackendEvent::Noop,
        ]
    );
}

#[test]
fn thinking_streams_as_reasoning_marking_each_block_start() {
    let events = parse(&[
        json!({ "type": "content_block_start", "content_block": { "type": "thinking", "thinking": "" } }),
        json!({ "type": "content_block_delta", "delta": { "type": "thinking_delta", "thinking": "hmm" } }),
        json!({ "type": "content_block_start", "content_block": { "type": "redacted_thinking" } }),
    ]);
    assert_eq!(
        events,
        [
            BackendEvent::ReasoningDelta {
                text: String::new(),
                starts_block: true
            },
            BackendEvent::ReasoningDelta {
                text: "hmm".into(),
                starts_block: false
            },
            BackendEvent::Noop,
        ]
    );
}

#[test]
fn lifecycle_events_are_noops_and_anything_else_is_unknown() {
    let mut parser = ClaudeParser::default();
    for kind in [
        "system",
        "message_start",
        "message_delta",
        "content_block_stop",
        "tool_progress",
        "rate_limit_event",
    ] {
        assert_eq!(
            parser.line(&json!({ "type": kind }).to_string()),
            [BackendEvent::Noop]
        );
    }
    assert_eq!(
        parser.line("{not json"),
        [BackendEvent::Unknown {
            raw: json!("{not json")
        }]
    );
    assert_eq!(
        parser.line(r#"{"type":"brand_new"}"#),
        [BackendEvent::Unknown {
            raw: json!({ "type": "brand_new" })
        }]
    );
}
