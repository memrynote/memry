//! Claude Code: the arguments and MCP config of `cli/spawn.ts` and the stream-json reader of
//! `cli/stream-parser.ts`.

use std::ffi::OsString;
use std::path::Path;

use serde_json::{Map, Value, json};

use super::process::LineParser;
use crate::agent::chat::{AgentAccessMode, AgentTurnPermissions, BackendEvent};
use crate::ai::local_agent::ToolError;

/// `DEFAULT_CLAUDE_EFFORT` (`ipc-agent.ts:78`).
pub const DEFAULT_CLAUDE_EFFORT: &str = "xhigh";

/// `CLAUDE_WEB_TOOLS` (`spawn.ts:17`).
const WEB_TOOLS: [&str; 2] = ["WebSearch", "WebFetch"];

/// The vault MCP server a turn's CLI reaches, with the turn's capability.
pub struct TurnMcp<'a> {
    /// `<server url>/mcp`.
    pub url: &'a str,
    pub token: &'a str,
    pub write_grant: &'a str,
    pub window_id: &'a str,
}

/// The `--mcp-config` file (`spawn.ts:72-85`). It holds the bearer token, so it lives in a
/// per-turn private temp folder and never on the command line.
pub fn mcp_config(mcp: &TurnMcp<'_>) -> String {
    json!({
        "mcpServers": {
            "memry": {
                "type": "http",
                "url": mcp.url,
                "headers": {
                    "Authorization": format!("Bearer {}", mcp.token),
                    "X-Memry-Turn": mcp.write_grant,
                    "X-Memry-Window": mcp.window_id,
                },
            },
        },
    })
    .to_string()
}

/// `ALLOWED_AGENT_TOOLS` (`bootstrap.ts:59`): every vault tool, as Claude names MCP tools.
pub fn allowed_agent_tools() -> String {
    crate::agent::mcp::catalog()
        .tools()
        .map(|tool| format!("mcp__memry__{}", tool.name()))
        .collect::<Vec<_>>()
        .join(",")
}

/// `spawnClaudeTurn`'s argument vector (`spawn.ts:54-98`). `mcp` is the config file and the
/// allowed tool list.
pub fn claude_args(
    effort: &str,
    model: Option<&str>,
    permissions: AgentTurnPermissions,
    mcp: Option<(&Path, &str)>,
) -> Vec<OsString> {
    let computer = permissions.access_mode == AgentAccessMode::ComputerAccess;
    let built_in = if computer {
        "default".to_owned()
    } else if permissions.web_search_enabled {
        WEB_TOOLS.join(",")
    } else {
        String::new()
    };
    let mut args: Vec<OsString> = [
        "-p",
        "--input-format",
        "text",
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--verbose",
    ]
    .map(OsString::from)
    .to_vec();
    if let Some((config, _)) = mcp {
        args.extend(["--mcp-config".into(), config.as_os_str().to_owned()]);
    }
    args.extend(["--strict-mcp-config", "--no-session-persistence", "--tools"].map(OsString::from));
    args.push(built_in.into());
    if computer {
        args.extend(["--add-dir", "/", "--permission-mode", "dontAsk"].map(OsString::from));
    }
    // Under `--permission-mode dontAsk`, Claude Code auto-denies any MCP tool not listed in
    // `--allowed-tools`, so computer-access turns must still allow the vault MCP tools (writes
    // still stop at MemryNote's own write gate, and explicit deny rules remain enforced).
    if let Some((_, allowed)) = mcp {
        let mut allowed = vec![allowed.to_owned()];
        if permissions.web_search_enabled {
            allowed.extend(WEB_TOOLS.map(str::to_owned));
        }
        args.extend(["--allowed-tools".into(), allowed.join(",").into()]);
    }
    args.extend(["--effort", effort].map(OsString::from));
    if let Some(model) = model {
        args.extend(["--model", model].map(OsString::from));
    }
    args
}

/// `createStreamParser`.
#[derive(Default)]
pub struct ClaudeParser {
    emitted_text: bool,
}

impl LineParser for ClaudeParser {
    fn line(&mut self, line: &str) -> Vec<BackendEvent> {
        let events = match serde_json::from_str::<Value>(line) {
            Ok(Value::Object(object)) => translate(&object, self.emitted_text),
            Ok(other) => vec![BackendEvent::Unknown { raw: other }],
            Err(_) => vec![BackendEvent::Unknown {
                raw: Value::String(line.to_owned()),
            }],
        };
        self.emitted_text |= events
            .iter()
            .any(|event| matches!(event, BackendEvent::AssistantDelta { .. }));
        events
    }
}

type Object = Map<String, Value>;

fn translate(object: &Object, emitted_text: bool) -> Vec<BackendEvent> {
    // Claude Code delivers tool results inside user-role messages (`stream-parser.ts:54-57`).
    match object.get("type").and_then(Value::as_str) {
        Some("user") => blocks(object, "tool_result", tool_result),
        Some("assistant") => blocks(object, "tool_use", tool_use_block),
        _ => vec![translate_single(object, emitted_text)],
    }
}

/// The blocks of one kind in a whole message, or a `noop` (`stream-parser.ts:70-100`).
fn blocks(
    object: &Object,
    kind: &str,
    event: fn(&Object) -> Option<BackendEvent>,
) -> Vec<BackendEvent> {
    let message = object
        .get("message")
        .and_then(Value::as_object)
        .unwrap_or(object);
    let events: Vec<_> = message
        .get("content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object)
        .filter(|block| block.get("type").and_then(Value::as_str) == Some(kind))
        .filter_map(event)
        .collect();
    if events.is_empty() {
        vec![BackendEvent::Noop]
    } else {
        events
    }
}

/// A complete tool call of an `assistant` message, which fills in the arguments the streamed
/// `content_block_start` opened with `{}`.
fn tool_use_block(block: &Object) -> Option<BackendEvent> {
    Some(BackendEvent::ToolUse {
        tool_use_id: block.get("id")?.as_str()?.to_owned(),
        name: block.get("name")?.as_str()?.to_owned(),
        args: input(block),
    })
}

fn input(block: &Object) -> Value {
    match block.get("input") {
        None | Some(Value::Null) => json!({}),
        Some(input) => input.clone(),
    }
}

/// `toolResultEvent` (`stream-parser.ts:102-137`).
fn tool_result(event: &Object) -> Option<BackendEvent> {
    let tool_use_id = match event.get("tool_use_id") {
        Some(Value::String(id)) => id.clone(),
        Some(Value::Number(id)) => id.to_string(),
        _ => String::new(),
    };
    let text = match event.get("content") {
        Some(Value::Array(entries)) => entries
            .iter()
            .find(|entry| entry.get("type").and_then(Value::as_str) == Some("text"))
            .and_then(|entry| entry.get("text"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        Some(Value::String(text)) => text.clone(),
        _ => String::new(),
    };
    let parsed =
        serde_json::from_str::<Value>(&text).unwrap_or_else(|_| Value::String(text.clone()));
    if !truthy(event.get("is_error")) {
        return Some(BackendEvent::ToolResult {
            tool_use_id,
            ok: true,
            data: Some(parsed),
            error: None,
        });
    }
    let field = |key: &str| parsed.get(key).and_then(Value::as_str).map(str::to_owned);
    Some(BackendEvent::ToolResult {
        tool_use_id,
        ok: false,
        data: None,
        error: Some(ToolError {
            code: field("code").unwrap_or_else(|| "INTERNAL".to_owned()),
            message: field("message").unwrap_or(text),
        }),
    })
}

/// `Boolean(value)` of JavaScript.
fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(value)) => *value,
        Some(Value::Number(number)) => number.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        Some(Value::String(text)) => !text.is_empty(),
        Some(_) => true,
    }
}

/// `translateSingle` (`stream-parser.ts:139-214`).
fn translate_single(object: &Object, emitted_text: bool) -> BackendEvent {
    // `unwrapClaudeCodeEvent`: partial messages come wrapped in `stream_event`.
    let event = match (
        object.get("type").and_then(Value::as_str),
        object.get("event"),
    ) {
        (Some("stream_event"), Some(Value::Object(event))) => event,
        _ => object,
    };
    let kind = event.get("type").and_then(Value::as_str);
    let text_of =
        |value: &Value, key: &str| value.get(key).and_then(Value::as_str).map(str::to_owned);
    match kind {
        Some("content_block_delta") => {
            if let Some(delta) = event.get("delta") {
                match delta.get("type").and_then(Value::as_str) {
                    Some("text_delta") => {
                        if let Some(text) = text_of(delta, "text") {
                            return BackendEvent::AssistantDelta { text };
                        }
                    }
                    Some("thinking_delta") => {
                        if let Some(text) = text_of(delta, "thinking") {
                            return BackendEvent::ReasoningDelta {
                                text,
                                starts_block: false,
                            };
                        }
                    }
                    // Tool arguments are taken whole from the `assistant` message.
                    Some("input_json_delta" | "signature_delta") => return BackendEvent::Noop,
                    _ => {}
                }
            }
        }
        Some("content_block_start") => {
            if let Some(Value::Object(block)) = event.get("content_block") {
                match block.get("type").and_then(Value::as_str) {
                    Some("tool_use") => {
                        let id = block.get("id").and_then(Value::as_str).unwrap_or_default();
                        let name = block
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or_default();
                        if !id.is_empty() && !name.is_empty() {
                            return BackendEvent::ToolUse {
                                tool_use_id: id.to_owned(),
                                name: name.to_owned(),
                                args: input(block),
                            };
                        }
                    }
                    Some("thinking") => {
                        return BackendEvent::ReasoningDelta {
                            text: block
                                .get("thinking")
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .to_owned(),
                            starts_block: true,
                        };
                    }
                    Some("text" | "redacted_thinking") => return BackendEvent::Noop,
                    _ => {}
                }
            }
        }
        Some("tool_result") => {
            if let Some(result) = tool_result(event) {
                return result;
            }
        }
        Some("message_stop") => return BackendEvent::MessageStop,
        Some("result") => {
            if truthy(event.get("is_error")) {
                return BackendEvent::Error {
                    message: claude_result_error(event),
                };
            }
            if let Some(result) = event.get("result").and_then(Value::as_str) {
                return if emitted_text {
                    BackendEvent::Noop
                } else {
                    BackendEvent::AssistantDelta {
                        text: result.to_owned(),
                    }
                };
            }
        }
        Some("error") => {
            return BackendEvent::Error {
                message: claude_error_message(event),
            };
        }
        Some(
            "system" | "message_start" | "message_delta" | "content_block_stop" | "tool_progress"
            | "rate_limit_event",
        ) => return BackendEvent::Noop,
        _ => {}
    }
    BackendEvent::Unknown {
        raw: Value::Object(event.clone()),
    }
}

fn non_empty_str(value: Option<&Value>) -> Option<&str> {
    value
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
}

fn claude_result_error(event: &Object) -> String {
    if let Some(result) = non_empty_str(event.get("result")) {
        return result.trim().to_owned();
    }
    if let Some(errors) = event.get("errors").and_then(Value::as_array) {
        let joined: Vec<&str> = errors
            .iter()
            .filter_map(|item| non_empty_str(Some(item)).map(str::trim))
            .collect();
        if !joined.is_empty() {
            return joined.join("; ");
        }
    }
    claude_error_message(event)
}

fn claude_error_message(event: &Object) -> String {
    non_empty_str(event.get("error").and_then(|e| e.get("message")))
        .or_else(|| non_empty_str(event.get("error")))
        .or_else(|| non_empty_str(event.get("message")))
        .map(|s| s.trim().to_owned())
        .unwrap_or_else(|| "Claude CLI reported an error".to_owned())
}

#[cfg(test)]
#[path = "claude_tests.rs"]
mod tests;
