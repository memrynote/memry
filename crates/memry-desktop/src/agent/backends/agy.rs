//! Antigravity CLI: the arguments, environment and stdin of `cli/agy-spawn.ts`, the NDJSON
//! reader of `cli/agy-stream-parser.ts` and the `spawnAgyAdapter` of `bootstrap.ts:233-286`.
//!
//! agy has no per-run MCP config: it reads the static `~/.gemini/config/mcp_config.json`, whose
//! `memry` entry runs this app as a stdio bridge ([`super::agy_config`], [`super::agy_bridge`]).
//! The turn's capability reaches that bridge through the environment of the `agy` process,
//! which agy's MCP child inherits.

use std::ffi::OsString;

use serde_json::{Map, Value, json};
use tokio_util::sync::CancellationToken;

use super::agy_config::ensure_agy_config;
use super::process::{CliCommand, LineParser};
use super::{AGY, CliEnv, Detector, Prepared};
use crate::agent::chat::{
    AgentAccessMode, AgentBackendId, AgentTurnPermissions, BackendEvent, BackendEvents, BackendRun,
    ChatBackend, OneShotRun,
};
use crate::ai::local_agent::ToolError;

/// `spawnAgyTurn`'s argument vector (`agy-spawn.ts:62-82`). The prompt goes on stdin
/// ([`prompt_line`]): a turn carries whole notes, past any command line limit.
/// `--disable-slash-commands` keeps a note line that starts with `/` from ending the session.
pub fn agy_args(
    project_id: &str,
    permissions: AgentTurnPermissions,
    model: Option<&str>,
) -> Vec<OsString> {
    let mut args: Vec<OsString> = [
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--disable-slash-commands",
        "--project",
        project_id,
    ]
    .map(OsString::from)
    .to_vec();
    if permissions.access_mode == AgentAccessMode::ComputerAccess {
        args.extend(["--dangerously-skip-permissions", "--add-dir", "/"].map(OsString::from));
    }
    if let Some(model) = model {
        args.extend(["--model", model].map(OsString::from));
    }
    args
}

/// What the bridge agy launches reads (`agy-spawn.ts:91-101`). `mcp_url` is the vault server's
/// `<url>/mcp`. Electron also sets `ELECTRON_RUN_AS_NODE`, which only its Node bridge needs.
pub fn agy_env(
    mcp_url: &str,
    token: &str,
    write_grant: &str,
    window_id: &str,
) -> Vec<(&'static str, String)> {
    vec![
        ("MEMRY_MCP_URL", mcp_url.to_owned()),
        ("MEMRY_AGENT_TOKEN", token.to_owned()),
        ("MEMRY_AGENT_TURN", write_grant.to_owned()),
        ("MEMRY_AGENT_WINDOW", window_id.to_owned()),
    ]
}

/// The one stream-json line agy reads the prompt from (`agy-spawn.ts:125`). stdin is closed
/// after it, which ends the session once the turn completes.
pub fn prompt_line(prompt: &str) -> Vec<u8> {
    let mut line = json!({ "event": "user", "message": { "content": prompt } }).to_string();
    line.push('\n');
    line.into_bytes()
}

/// `AntigravityCliBackend` with `spawnAgyAdapter`.
pub(super) struct AgyBackend {
    pub(super) env: std::sync::Arc<CliEnv>,
    pub(super) detector: Detector,
}

#[async_trait::async_trait]
impl ChatBackend for AgyBackend {
    async fn run_turn(&self, run: BackendRun) -> Result<BackendEvents, String> {
        let prepared = self.env.prepare(&self.detector, AGY, &run.vault_id).await?;
        let endpoint = self.env.endpoint()?;
        let env = agy_env(
            &format!("{}/mcp", endpoint.url),
            &endpoint.token,
            &run.write_grant,
            &run.window_id,
        );
        let model = run.options.model;
        self.spawn(
            prepared,
            &run.prompt,
            model.as_deref(),
            run.permissions,
            env,
            run.cancel,
        )
        .await
    }

    /// `generateTitle` and `summarize`: the default permissions and no turn environment, so
    /// the bridge agy may launch answers that no turn is running (`agy-spawn.ts:91-101`).
    async fn run_oneshot(&self, run: OneShotRun) -> Result<BackendEvents, String> {
        let prepared = self.env.prepare(&self.detector, AGY, &run.vault_id).await?;
        let model = run.options.model;
        let permissions = AgentTurnPermissions::default();
        self.spawn(
            prepared,
            &run.prompt,
            model.as_deref(),
            permissions,
            Vec::new(),
            run.cancel,
        )
        .await
    }
}

impl AgyBackend {
    /// `spawnAgyTurn`: the config the run needs, then agy with the prompt on stdin.
    async fn spawn(
        &self,
        prepared: Prepared,
        prompt: &str,
        model: Option<&str>,
        permissions: AgentTurnPermissions,
        env: Vec<(&'static str, String)>,
        cancel: CancellationToken,
    ) -> Result<BackendEvents, String> {
        let paths = self.env.config.agy.clone().ok_or_else(|| {
            format!(
                "{} failed to start: the app's own path or the home folder is unknown",
                AGY.label
            )
        })?;
        let project_id =
            tokio::task::spawn_blocking(move || ensure_agy_config(&paths, permissions))
                .await
                .map_err(|error| format!("{} failed to start: {error}", AGY.label))??;
        let mode = if env.is_empty() { "oneshot" } else { "turn" };
        tracing::info!(
            scope = "AgentCli",
            mode,
            project = project_id,
            "Spawning agy"
        );
        let command = CliCommand {
            program: prepared.program,
            args: agy_args(project_id, permissions, model),
            env,
            path_var: prepared.path_var,
            cwd: prepared.cwd,
            stdin: Some(prompt_line(prompt)),
            label: AGY.label,
            backend: AgentBackendId::AntigravityCli,
            scratch: None,
        };
        self.env.start(command, AgyParser::default(), cancel)
    }
}

/// `createAgyStreamParser`. Steps carry no tool id, so `step_index` is one: a tool's `ACTIVE`
/// and `DONE` updates share it. A tool denied by policy does not fail the run (agy exits 0 with
/// `SUCCESS` and an empty response), so a success with no text is reported as an error.
#[derive(Default)]
pub struct AgyParser {
    emitted_text: bool,
}

impl LineParser for AgyParser {
    fn line(&mut self, line: &str) -> Vec<BackendEvent> {
        let event = match serde_json::from_str::<Value>(line) {
            Ok(Value::Object(object)) => translate(&object, self.emitted_text),
            Ok(other) => BackendEvent::Unknown { raw: other },
            Err(_) => BackendEvent::Unknown {
                raw: Value::String(line.to_owned()),
            },
        };
        self.emitted_text |= matches!(event, BackendEvent::AssistantDelta { .. });
        vec![event]
    }
}

type Object = Map<String, Value>;

fn text<'a>(object: &'a Object, key: &str) -> Option<&'a str> {
    object.get(key).and_then(Value::as_str)
}

fn object<'a>(object: &'a Object, key: &str) -> Option<&'a Object> {
    object.get(key).and_then(Value::as_object)
}

/// `translate` (`agy-stream-parser.ts:72-84`).
fn translate(line: &Object, emitted_text: bool) -> BackendEvent {
    match (
        text(line, "event"),
        object(line, "step_update"),
        object(line, "result"),
    ) {
        (Some("init"), _, _) => BackendEvent::Noop,
        (Some("step_update"), Some(step), _) => translate_step(step),
        (Some("result"), _, Some(result)) => translate_result(result, emitted_text),
        _ => BackendEvent::Unknown {
            raw: Value::Object(line.clone()),
        },
    }
}

/// `translateStep` (`agy-stream-parser.ts:86-128`).
fn translate_step(step: &Object) -> BackendEvent {
    match text(step, "step_type") {
        // A thinking-only step reports no text at all; only deltas are content.
        Some("agent_response") => {
            return match text(step, "text_delta") {
                Some(delta) if !delta.is_empty() => BackendEvent::AssistantDelta {
                    text: delta.to_owned(),
                },
                _ => BackendEvent::Noop,
            };
        }
        Some("tool") => {}
        _ => return BackendEvent::Noop,
    }
    let tool_use_id = match step.get("step_index") {
        Some(Value::Number(index)) => index.to_string(),
        Some(Value::String(index)) => index.clone(),
        _ => String::new(),
    };
    let empty = Object::new();
    let info = object(step, "tool_info").unwrap_or(&empty);
    let params = object(info, "parameters").unwrap_or(&empty);
    let mcp_call = text(step, "tool_name") == Some("call_mcp_tool");
    match text(step, "state") {
        Some("ACTIVE") => {
            // A vault call is named by the tool the agent asked for, not by agy's
            // `call_mcp_tool` wrapper; it arrives unprefixed, as the runtime expects.
            let (name, args) = if mcp_call {
                let args = params
                    .get("Arguments")
                    .filter(|args| !args.is_null())
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                (text(params, "ToolName").unwrap_or("call_mcp_tool"), args)
            } else {
                let name = text(step, "tool_name").unwrap_or_default();
                (name, Value::Object(params.clone()))
            };
            BackendEvent::ToolUse {
                tool_use_id,
                name: name.to_owned(),
                args,
            }
        }
        Some("ERROR" | "FAILED" | "CANCELLED") => BackendEvent::ToolResult {
            tool_use_id,
            ok: false,
            data: None,
            error: Some(tool_error(info)),
        },
        Some("DONE") => BackendEvent::ToolResult {
            tool_use_id,
            ok: true,
            data: Some(parse_output(info.get("output"))),
            error: None,
        },
        _ => BackendEvent::Noop,
    }
}

/// `translateResult` (`agy-stream-parser.ts:130-150`). The deltas already carry the whole
/// response, so a success ends the message without repeating it.
fn translate_result(result: &Object, emitted_text: bool) -> BackendEvent {
    if text(result, "status") != Some("SUCCESS") {
        return BackendEvent::Error {
            message: result_error(result),
        };
    }
    let response = text(result, "response").unwrap_or_default();
    if !emitted_text && response.trim().is_empty() {
        return BackendEvent::Error {
            message: "Antigravity CLI produced no answer. A tool it needed was denied by policy — check `agy` permissions, then try again.".to_owned(),
        };
    }
    BackendEvent::MessageStop
}

/// `toolError` (`agy-stream-parser.ts:152-175`). Vault tools fail with a JSON body, so the
/// real code survives agy flattening the MCP result into a string.
fn tool_error(info: &Object) -> ToolError {
    let raw = match info.get("error") {
        Some(Value::Object(error)) => text(error, "message").unwrap_or_default(),
        Some(Value::Array(_)) => "",
        Some(Value::String(error)) => error,
        _ => text(info, "output").unwrap_or_default(),
    };
    let parsed = serde_json::from_str::<Value>(raw).ok();
    if let Some(Value::Object(parsed)) = &parsed
        && let Some(message) = text(parsed, "message").filter(|m| !m.trim().is_empty())
    {
        return ToolError {
            code: text(parsed, "code").unwrap_or("TOOL_ERROR").to_owned(),
            message: message.to_owned(),
        };
    }
    let raw = raw.trim();
    ToolError {
        code: "TOOL_ERROR".to_owned(),
        message: if raw.is_empty() {
            "Antigravity CLI tool call failed".to_owned()
        } else {
            raw.to_owned()
        },
    }
}

/// `resultError` (`agy-stream-parser.ts:177-184`).
fn result_error(result: &Object) -> String {
    match result.get("error") {
        Some(Value::String(error)) if !error.trim().is_empty() => error.clone(),
        Some(Value::Object(error)) if error.get("message").is_some_and(Value::is_string) => {
            text(error, "message").unwrap_or_default().to_owned()
        }
        _ => format!(
            "Antigravity CLI reported status {}",
            text(result, "status").unwrap_or("unknown")
        ),
    }
}

/// `parseOutput` (`agy-stream-parser.ts:187-194`): agy flattens an MCP result's text into a
/// string; the JSON in it is recovered.
fn parse_output(output: Option<&Value>) -> Value {
    match output {
        Some(Value::String(output)) => {
            serde_json::from_str(output).unwrap_or_else(|_| Value::String(output.clone()))
        }
        Some(output) => output.clone(),
        None => Value::Null,
    }
}

#[cfg(test)]
#[path = "agy_tests.rs"]
mod tests;
