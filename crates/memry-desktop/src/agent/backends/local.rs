//! The built-in engine as a chat backend: `LocalOpenAICompatibleBackend`
//! (`local-openai-compatible-backend.ts:62-260`) over Step 22's [`LocalAgent`], which owns the
//! request loop, the step limit, streaming, stop and the provider's error reason. A turn's tool
//! calls go to the open vault's [`ToolRegistry`] in process, the path the MCP handler takes, so
//! the tool names, schemas, write gate and grants are the ones a CLI meets; Electron reached the
//! same registry over its loopback MCP client (`tool-bridge.ts:100-150`).

use std::sync::Arc;
use std::time::Duration;

use rmcp::model::{CallToolResult, JsonObject};
use serde_json::Value;

use crate::agent::chat::{
    AgentBackendId, AgentBackendOptions, BackendEvents, BackendRun, ChatBackend, OneShotRun,
};
use crate::agent::mcp::{CallContext, ToolRegistry, catalog};
use crate::agent::runtime::AgentService;
use crate::ai::local_agent::{
    AgentToolHost, LocalAgent, LocalReasoningEffort, LocalRunInput, ToolCall, ToolError, ToolImage,
    ToolOutcome, ToolSpec,
};

/// `VAULT_TOOL_CALL_TIMEOUT_MS` (`tool-bridge.ts:18`): a write call waits on the user for up to
/// the gate's 30 minutes, and this deadline leaves the gate's own expiry to answer first.
pub const VAULT_TOOL_CALL_TIMEOUT: Duration = Duration::from_secs(31 * 60);

/// The tool registry of the vault a run belongs to; `None` once that vault's agent is gone.
pub trait VaultTools: Send + Sync {
    fn registry(&self, vault_id: &str) -> Option<Arc<ToolRegistry>>;
}

impl VaultTools for AgentService {
    fn registry(&self, vault_id: &str) -> Option<Arc<ToolRegistry>> {
        self.current()
            .filter(|agent| agent.vault_id() == vault_id)
            .map(|agent| Arc::clone(agent.registry()))
    }
}

/// `LocalOpenAICompatibleBackend`.
pub struct LocalBackend {
    engine: LocalAgent,
    tools: Arc<dyn VaultTools>,
}

impl LocalBackend {
    pub fn new(engine: LocalAgent, tools: Arc<dyn VaultTools>) -> Self {
        Self { engine, tools }
    }
}

#[async_trait::async_trait]
impl ChatBackend for LocalBackend {
    /// `turnHasTools` (`:130-137`): off when the chat turned tools off, else the probe's answer,
    /// which the run that follows reuses.
    async fn turn_has_tools(&self, options: &AgentBackendOptions) -> bool {
        let off = options.backend == AgentBackendId::LocalOpenaiCompatible
            && options.tools_enabled == Some(false);
        self.engine.turn_has_tools(!off).await
    }

    /// `runTurn` (`run(input, true)`): the vault tools with the turn's write grant and window.
    async fn run_turn(&self, run: BackendRun) -> Result<BackendEvents, String> {
        let host = RegistryHost {
            tools: Arc::clone(&self.tools),
            vault_id: run.vault_id,
            ctx: CallContext {
                write_grant: Some(run.write_grant),
                window: Some(run.window_id).filter(|window| !window.is_empty()),
            },
        };
        let input = run_input(run.prompt, &run.options, true);
        let host: Arc<dyn AgentToolHost> = Arc::new(host);
        Ok(Box::pin(self.engine.run(input, Some(host), run.cancel)))
    }

    /// `generateTitle` and `summarize` (`run(input, false)`): no tools and no probe.
    async fn run_oneshot(&self, run: OneShotRun) -> Result<BackendEvents, String> {
        let input = run_input(run.prompt, &run.options, false);
        Ok(Box::pin(self.engine.run(input, None, run.cancel)))
    }
}

/// The model, effort and tools switch of `run` (`:231-247`): the chat's knobs apply only when
/// they are the local backend's.
fn run_input(prompt: String, options: &AgentBackendOptions, allow_tools: bool) -> LocalRunInput {
    let own = (options.backend == AgentBackendId::LocalOpenaiCompatible).then_some(options);
    let mut input = LocalRunInput::new(prompt);
    input.model = own.and_then(|options| options.model.clone());
    input.tools_enabled = allow_tools && own.and_then(|o| o.tools_enabled).unwrap_or(true);
    input.reasoning_effort = match own.and_then(|o| o.reasoning_effort.as_deref()) {
        Some("high") => LocalReasoningEffort::High,
        Some("max") => LocalReasoningEffort::Max,
        _ => LocalReasoningEffort::Default,
    };
    input
}

/// `createAiSdkToolSet` with `callVaultMcpTool` (`tool-bridge.ts:56-150`): every tool of the
/// catalogue, each call made with the turn's capability.
struct RegistryHost {
    tools: Arc<dyn VaultTools>,
    vault_id: String,
    ctx: CallContext,
}

#[async_trait::async_trait]
impl AgentToolHost for RegistryHost {
    fn tool_specs(&self) -> Vec<ToolSpec> {
        catalog()
            .tools()
            .map(|spec| ToolSpec {
                name: spec.name().to_owned(),
                description: spec.tool.description.as_deref().unwrap_or("").to_owned(),
                input_schema: Value::Object(JsonObject::clone(&spec.tool.input_schema)),
            })
            .collect()
    }

    async fn call(&self, call: ToolCall) -> ToolOutcome {
        // Looked up per call, as Electron reads the server status per call: a vault closed
        // mid-turn fails the call instead of writing to the next vault.
        let Some(registry) = self.tools.registry(&self.vault_id) else {
            tracing::warn!(
                scope = "AgentToolBridge",
                "Vault tool call skipped: the vault's agent is not running"
            );
            return failure("MCP_UNAVAILABLE", "Agent MCP server is not running.");
        };
        // `toRecord`: arguments that are not an object go as `{}`.
        let arguments = match call.input {
            Value::Object(arguments) => arguments,
            _ => JsonObject::new(),
        };
        let called = registry.call(&call.name, Some(arguments), &self.ctx);
        match tokio::time::timeout(VAULT_TOOL_CALL_TIMEOUT, called).await {
            Ok(result) => outcome(result),
            Err(_) => {
                tracing::warn!(scope = "AgentToolBridge", tool = %call.name, "vault tool call timed out");
                failure(
                    "MCP_TOOL_CALL_FAILED",
                    "MCP error -32001: Request timed out",
                )
            }
        }
    }
}

fn failure(code: &str, message: &str) -> ToolOutcome {
    ToolOutcome::Err(ToolError {
        code: code.to_owned(),
        message: message.to_owned(),
    })
}

/// What `callVaultMcpTool` makes of the MCP result: `parseMcpError` for an error,
/// `extractMcpResult` and `imageContent` for a reply.
fn outcome(result: CallToolResult) -> ToolOutcome {
    let text = result
        .content
        .iter()
        .find_map(|block| block.as_text())
        .map(|text| text.text.as_str());
    if result.is_error == Some(true) {
        return ToolOutcome::Err(parse_error(text));
    }
    let data = match (result.structured_content, text) {
        (Some(structured), _) => structured,
        (None, Some(text)) => {
            serde_json::from_str(text).unwrap_or_else(|_| Value::String(text.to_owned()))
        }
        (None, None) => Value::Null,
    };
    let images = result
        .content
        .iter()
        .filter_map(|block| block.as_image())
        .map(|image| ToolImage {
            data: image.data.clone(),
            mime_type: image.mime_type.clone(),
        })
        .collect();
    ToolOutcome::Ok { data, images }
}

/// `parseMcpError`: `{code, message}` at the top level (or under `error`), else the text.
fn parse_error(text: Option<&str>) -> ToolError {
    let fallback = |message: &str| ToolError {
        code: "MCP_TOOL_ERROR".to_owned(),
        message: message.to_owned(),
    };
    let Some(text) = text.filter(|text| !text.is_empty()) else {
        return fallback("Tool call failed.");
    };
    let Ok(parsed) = serde_json::from_str::<Value>(text) else {
        return fallback(text);
    };
    let payload = match parsed.get("error") {
        Some(nested) if !nested.is_null() => nested,
        _ => &parsed,
    };
    match payload["message"]
        .as_str()
        .filter(|message| !message.is_empty())
    {
        Some(message) => ToolError {
            code: payload["code"]
                .as_str()
                .filter(|code| !code.is_empty())
                .unwrap_or("MCP_TOOL_ERROR")
                .to_owned(),
            message: message.to_owned(),
        },
        None => fallback(text),
    }
}

#[cfg(test)]
mod tests {
    use rmcp::model::ContentBlock;
    use serde_json::json;

    use super::*;

    #[test]
    fn a_server_error_keeps_its_code_and_message_and_other_text_is_the_message() {
        let error = |text: &str| outcome(CallToolResult::error(vec![ContentBlock::text(text)]));
        let denied = r#"{"code":"PERMISSION_DENIED","message":"User denied request."}"#;
        assert_eq!(
            error(denied),
            failure("PERMISSION_DENIED", "User denied request.")
        );
        let nested = r#"{"error":{"code":"NOT_FOUND","message":"gone"}}"#;
        assert_eq!(error(nested), failure("NOT_FOUND", "gone"));
        let sdk = "MCP error -32602: Tool vault_nope not found";
        assert_eq!(error(sdk), failure("MCP_TOOL_ERROR", sdk));
        assert_eq!(
            outcome(CallToolResult::error(Vec::new())),
            failure("MCP_TOOL_ERROR", "Tool call failed.")
        );
    }

    #[test]
    fn a_reply_is_its_structured_content_with_its_images() {
        let mut result = CallToolResult::success(vec![
            ContentBlock::text("{\"a\":1}"),
            ContentBlock::image("aGk=", "image/png"),
        ]);
        result.structured_content = Some(json!({ "a": 1 }));
        let ToolOutcome::Ok { data, images } = outcome(result) else {
            panic!("a reply");
        };
        assert_eq!(data, json!({ "a": 1 }));
        assert_eq!(
            images,
            [ToolImage {
                data: "aGk=".into(),
                mime_type: "image/png".into()
            }]
        );
        let text_only = outcome(CallToolResult::success(vec![ContentBlock::text("plain")]));
        assert_eq!(
            text_only,
            ToolOutcome::Ok {
                data: json!("plain"),
                images: Vec::new()
            }
        );
    }

    #[test]
    fn the_chat_knobs_apply_only_to_the_local_backend() {
        let mut options = AgentBackendOptions::default_backend();
        options.model = Some("claude-model".into());
        options.tools_enabled = Some(false);
        let input = run_input("p".into(), &options, true);
        assert_eq!((input.model, input.tools_enabled), (None, true));

        options.backend = AgentBackendId::LocalOpenaiCompatible;
        options.model = Some("qwen3".into());
        options.reasoning_effort = Some("max".into());
        let input = run_input("p".into(), &options, true);
        assert_eq!(input.model.as_deref(), Some("qwen3"));
        assert!(!input.tools_enabled);
        assert_eq!(input.reasoning_effort, LocalReasoningEffort::Max);
        options.tools_enabled = None;
        assert!(!run_input("p".into(), &options, false).tools_enabled);
    }
}
