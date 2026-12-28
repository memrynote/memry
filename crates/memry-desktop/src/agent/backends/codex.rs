//! Codex CLI: the arguments and environment of `cli/codex-spawn.ts`, the JSONL reader of
//! `cli/codex-stream-parser.ts` and the `spawnCodexAdapter` of `bootstrap.ts:176-230`.

use std::ffi::OsString;
use std::path::Path;

use serde_json::{Map, Value, json};

use super::process::{CliCommand, LineParser};
use super::{CODEX, CliEnv, Detector};
use crate::agent::chat::{
    AgentAccessMode, AgentBackendId, AgentBackendOptions, AgentTurnPermissions, BackendEvent,
    BackendEvents, BackendRun, ChatBackend, OneShotRun,
};
use crate::ai::local_agent::ToolError;

/// The default of `reasoningEffort` (`ipc-agent.ts:152`).
pub const DEFAULT_CODEX_EFFORT: &str = "medium";

/// `CodexReasoningEffortSchema` (`ipc-agent.ts:92`). The effort goes into a `-c` TOML value, so
/// nothing else may reach it.
const EFFORTS: [&str; 4] = ["low", "medium", "high", "xhigh"];

/// The longest prompt, in UTF-16 units, passed as Codex's last argument. A longer one goes on
/// stdin, clear of Windows' 32 767 character command line.
pub const ARGV_PROMPT_LIMIT: usize = 20_000;

/// Whether the prompt goes on the command line: when it is short, is not `-` (which `codex exec`
/// reads as "the prompt is on stdin", even after `--`), and the CLI is not a Windows `.cmd` or
/// `.bat` shim, whose arguments `cmd.exe` parses again (an injection path, and Rust refuses a
/// newline there). Otherwise Codex reads it on stdin (`exec ... -- -`).
pub fn prompt_on_argv(prompt: &str, program: &Path) -> bool {
    let batch = program.extension().is_some_and(|extension| {
        extension.eq_ignore_ascii_case("cmd") || extension.eq_ignore_ascii_case("bat")
    });
    !batch && prompt != "-" && prompt.encode_utf16().count() <= ARGV_PROMPT_LIMIT
}

/// `spawnCodexTurn`'s argument vector (`codex-spawn.ts:36-74`). `mcp_url` is the vault server's
/// `<url>/mcp`; the token and the turn's capability reach Codex only through
/// [`codex_env`]. `prompt` is the last argument, or `None` for `-` (stdin), after `--`: the user's
/// text is never read as an option (`- buy milk`, `--version`) or a subcommand (`resume`).
/// Electron passes no `--`; its prompt always starts with the system header.
pub fn codex_args(
    cwd: &Path,
    effort: &str,
    model: Option<&str>,
    permissions: AgentTurnPermissions,
    mcp_url: Option<&str>,
    prompt: Option<&str>,
) -> Vec<OsString> {
    let computer = permissions.access_mode == AgentAccessMode::ComputerAccess;
    let mut args: Vec<OsString> = ["--ask-for-approval", "never"].map(OsString::from).to_vec();
    if permissions.web_search_enabled {
        args.push("--search".into());
    }
    if !computer {
        args.extend(
            [
                "--disable",
                "shell_tool",
                "--disable",
                "apply_patch_freeform",
            ]
            .map(OsString::from),
        );
    }
    args.extend(
        [
            "exec",
            "--json",
            "--sandbox",
            if computer {
                "danger-full-access"
            } else {
                "read-only"
            },
            "--ephemeral",
            "--ignore-user-config",
            "--ignore-rules",
            "--skip-git-repo-check",
            "-C",
        ]
        .map(OsString::from),
    );
    args.push(cwd.as_os_str().to_owned());
    args.extend([
        "-c".into(),
        format!("model_reasoning_effort=\"{effort}\"").into(),
    ]);
    if let Some(model) = model {
        args.extend(["--model", model].map(OsString::from));
    }
    if let Some(url) = mcp_url {
        args.extend(
            [
                "-c",
                &format!("mcp_servers.memry.url=\"{url}\""),
                "-c",
                "mcp_servers.memry.bearer_token_env_var=\"MEMRY_AGENT_TOKEN\"",
                "-c",
                "mcp_servers.memry.env_http_headers={\"X-Memry-Turn\"=\"MEMRY_AGENT_TURN\",\"X-Memry-Window\"=\"MEMRY_AGENT_WINDOW\"}",
                "-c",
                "mcp_servers.memry.default_tools_approval_mode=\"approve\"",
            ]
            .map(OsString::from),
        );
    }
    args.extend(["--", prompt.unwrap_or("-")].map(OsString::from));
    args
}

/// The turn's MCP capability (`codex-spawn.ts:80-89`), which Codex's `-c` settings name.
pub fn codex_env(token: &str, write_grant: &str, window_id: &str) -> Vec<(&'static str, String)> {
    vec![
        ("MEMRY_AGENT_TOKEN", token.to_owned()),
        ("MEMRY_AGENT_TURN", write_grant.to_owned()),
        ("MEMRY_AGENT_WINDOW", window_id.to_owned()),
    ]
}

/// `CodexCliBackend` with `spawnCodexAdapter`.
pub(super) struct CodexBackend {
    pub(super) env: std::sync::Arc<CliEnv>,
    pub(super) detector: Detector,
}

#[async_trait::async_trait]
impl ChatBackend for CodexBackend {
    async fn run_turn(&self, run: BackendRun) -> Result<BackendEvents, String> {
        let effort = effort(&run.options)?;
        let turn = self
            .env
            .prepare(&self.detector, CODEX, &run.vault_id)
            .await?;
        let endpoint = self.env.endpoint()?;
        let on_argv = prompt_on_argv(&run.prompt, &turn.program);
        let args = codex_args(
            &turn.cwd,
            effort,
            run.options.model.as_deref(),
            run.permissions,
            Some(&format!("{}/mcp", endpoint.url)),
            on_argv.then_some(run.prompt.as_str()),
        );
        tracing::info!(
            scope = "AgentCli",
            "Spawning codex with ephemeral MCP config"
        );
        let command = CliCommand {
            program: turn.program,
            args,
            env: codex_env(&endpoint.token, &run.write_grant, &run.window_id),
            path_var: turn.path_var,
            cwd: turn.cwd,
            stdin: (!on_argv).then(|| run.prompt.into_bytes()),
            label: CODEX.label,
            backend: AgentBackendId::CodexCli,
            scratch: None,
        };
        self.env.start(command, CodexParser, run.cancel)
    }

    /// `generateTitle` and `summarize`: no MCP server, the default permissions (read-only
    /// sandbox, no shell).
    async fn run_oneshot(&self, run: OneShotRun) -> Result<BackendEvents, String> {
        let effort = effort(&run.options)?;
        let prepared = self
            .env
            .prepare(&self.detector, CODEX, &run.vault_id)
            .await?;
        let on_argv = prompt_on_argv(&run.prompt, &prepared.program);
        let args = codex_args(
            &prepared.cwd,
            effort,
            run.options.model.as_deref(),
            AgentTurnPermissions::default(),
            None,
            on_argv.then_some(run.prompt.as_str()),
        );
        tracing::info!(
            scope = "AgentCli",
            mode = "oneshot",
            "Spawning codex without MCP config"
        );
        let command = CliCommand {
            program: prepared.program,
            args,
            env: Vec::new(),
            path_var: prepared.path_var,
            cwd: prepared.cwd,
            stdin: (!on_argv).then(|| run.prompt.into_bytes()),
            label: CODEX.label,
            backend: AgentBackendId::CodexCli,
            scratch: None,
        };
        self.env.start(command, CodexParser, run.cancel)
    }
}

/// The run's reasoning effort, the default when it names none.
fn effort(options: &AgentBackendOptions) -> Result<&str, String> {
    let effort = options
        .reasoning_effort
        .as_deref()
        .unwrap_or(DEFAULT_CODEX_EFFORT);
    if EFFORTS.contains(&effort) {
        Ok(effort)
    } else {
        Err(format!("Unknown Codex reasoning effort: {effort}"))
    }
}

/// `createCodexStreamParser`.
pub struct CodexParser;

impl LineParser for CodexParser {
    fn line(&mut self, line: &str) -> Vec<BackendEvent> {
        vec![match serde_json::from_str::<Value>(line) {
            Ok(Value::Object(object)) => translate(&object),
            Ok(other) => BackendEvent::Unknown { raw: other },
            Err(_) => BackendEvent::Unknown {
                raw: Value::String(line.to_owned()),
            },
        }]
    }
}

type Object = Map<String, Value>;

fn text<'a>(object: &'a Object, key: &str) -> Option<&'a str> {
    object.get(key).and_then(Value::as_str)
}

/// `translate` (`codex-stream-parser.ts:45-101`).
fn translate(object: &Object) -> BackendEvent {
    let kind = text(object, "type");
    let item = object.get("item").and_then(Value::as_object);
    if let (Some(kind @ ("item.started" | "item.completed")), Some(item)) = (kind, item)
        && text(item, "type") == Some("mcp_tool_call")
    {
        let tool_use_id = text(item, "id").unwrap_or_default().to_owned();
        if kind == "item.started" {
            return BackendEvent::ToolUse {
                tool_use_id,
                name: text(item, "tool").unwrap_or_default().to_owned(),
                args: present(item, "arguments").unwrap_or_else(|| json!({})),
            };
        }
        if text(item, "status") == Some("failed") {
            return BackendEvent::ToolResult {
                tool_use_id,
                ok: false,
                data: None,
                error: Some(tool_error(item)),
            };
        }
        return BackendEvent::ToolResult {
            tool_use_id,
            ok: true,
            data: Some(present(item, "result").unwrap_or(Value::Null)),
            error: None,
        };
    }
    match (kind, item) {
        (Some("item.completed"), Some(item)) => match (text(item, "type"), text(item, "text")) {
            (Some("agent_message"), Some(text)) => BackendEvent::AssistantDelta {
                text: text.to_owned(),
            },
            // A reasoning summary arrives whole, one item per summary section.
            (Some("reasoning"), Some(text)) if !text.is_empty() => BackendEvent::ReasoningDelta {
                text: text.to_owned(),
                starts_block: true,
            },
            _ => BackendEvent::Noop,
        },
        (Some("turn.completed"), _) => BackendEvent::MessageStop,
        (Some("error" | "turn.failed"), _) => BackendEvent::Error {
            message: error_message(object),
        },
        (Some("thread.started" | "turn.started"), _) => BackendEvent::Noop,
        _ => BackendEvent::Unknown {
            raw: Value::Object(object.clone()),
        },
    }
}

/// `value ?? fallback` of JavaScript: a field that is there and not `null`.
fn present(object: &Object, key: &str) -> Option<Value> {
    object.get(key).filter(|value| !value.is_null()).cloned()
}

/// A non-blank string.
fn filled(value: Option<&Value>) -> Option<&str> {
    value
        .and_then(Value::as_str)
        .filter(|text| !text.trim().is_empty())
}

/// `extractMcpToolError` (`codex-stream-parser.ts:111-127`).
fn tool_error(item: &Object) -> ToolError {
    const CODE: &str = "MCP_TOOL_ERROR";
    let (code, message) = match item.get("error") {
        Some(Value::Object(error)) => match filled(error.get("message")) {
            Some(message) => (text(error, "code").unwrap_or(CODE), Some(message)),
            None => (CODE, None),
        },
        error => (CODE, filled(error)),
    };
    ToolError {
        code: code.to_owned(),
        message: message.unwrap_or("Codex MCP tool call failed").to_owned(),
    }
}

/// `extractErrorMessage` (`codex-stream-parser.ts:129-143`).
fn error_message(object: &Object) -> String {
    filled(object.get("message"))
        .or_else(|| filled(object.get("error")))
        .or_else(|| filled(object.get("error").and_then(|error| error.get("message"))))
        .unwrap_or("Codex backend reported an error")
        .to_owned()
}

#[cfg(test)]
#[path = "codex_tests.rs"]
mod tests;
