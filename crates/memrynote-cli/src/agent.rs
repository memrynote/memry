//! `agent *`: `runAgent` (`apps/cli/src/cli-commands-misc.ts:290-337`) and `runAgentExtras`
//! (`apps/cli/src/commands/agent.ts`), over the app's own agent owners instead of the
//! TypeScript's copies (`apps/cli/src/app-core/agent.ts`, `agent-extras.ts`).
//!
//! - `backends` and `models` check each CLI as the app does (`memry_desktop::agent::backends`),
//!   on this process's PATH; `models` probes the installed CLI for its live account catalogue
//!   and falls back to the app's built-in frontier list when absent; the local provider is not
//!   probed, as in the TypeScript.
//! - `local-settings`, `set-local-settings`, `local-models` and `test-local` read and write the
//!   local provider in `memry-config.json`, where the app keeps it
//!   (`memry_desktop::ai::local_provider`), and never read the keychain: requests go without the
//!   API key and `apiKeyConfigured` is `false`, as in the TypeScript.
//! - `conversations` and `conversation` read the metadata the vault keeps in the clear; titles
//!   and messages are sealed under the vault key, which the command line never holds.
//! - The rest need the running app and exit 1 with the TypeScript's words.

use std::future::Future;
use std::io::Write;

use memry_desktop::agent::backends::{
    AgentBackendStatus, AgentCliBackendId, login_shell, probe_cli_models, probe_cli_status,
};
use memry_desktop::agent::chat::AgentBackendId;
use memry_desktop::ai::catalog::ProbeClient;
use memry_desktop::ai::local_provider::probe::{self, AgentLocalModelList};
use memry_desktop::ai::local_provider::{
    self, AgentLocalProviderPreset, AgentLocalProviderSettings, AgentLocalProviderSettingsUpdate,
    LocalProvider,
};
use memry_desktop::registry::{AppConfig, CONFIG_FILE};
use serde_json::{Value, json};

use crate::context::VaultContext;
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::{parse_boolean_flag, require_first};
use crate::{CliError, CliIo, CliResult};

const USAGE: &str = "Usage: memrynote [--vault <path>] agent backends|models|local-settings|set-local-settings|conversations|conversation|preferences|set-preferences|local-models|test-local|mcp-status|mcp";

/// The app reads `memry-config.json` once and the process cannot tell whether it is open, so a
/// write always says this.
const APP_NOTICE: &str = "If MemryNote is open, it keeps its current local provider settings until it restarts or saves its settings again. Change them in the app to apply them now.";

pub fn run(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let value = match parsed.subcommand.as_deref() {
        Some("backends") => backends(&read_provider(vault)?)?,
        Some("models") => {
            let backend = parse_backend(
                parsed
                    .flags
                    .get("backend")
                    .or(parsed.positionals.first().map(String::as_str)),
            )?;
            let list = block_on(async {
                let path = login_shell::cli_path().await;
                probe_cli_models(backend, path).await
            })?;
            to_value(list)
        }
        Some("local-settings") => settings(&read_provider(vault)?),
        Some("set-local-settings") => set_local_settings(parsed, vault)?,
        Some("conversations") => conversations(vault, None)?,
        Some("conversation") => {
            let id = require_first(&parsed.positionals, "agent conversation id")?;
            match conversations(vault, Some(id))? {
                Value::Array(mut found) if !found.is_empty() => found.remove(0),
                _ => return Err(format!("Agent conversation not found: {id}").into()),
            }
        }
        Some("preferences") => return Err(needs_desktop("Agent chat preferences")),
        Some("set-preferences") => return Err(needs_desktop("Changing agent chat preferences")),
        Some("local-models") => local_models(&read_provider(vault)?)?,
        Some("test-local") => test_local(&read_provider(vault)?)?,
        Some("mcp-status") => return Err(needs_desktop("The agent MCP server status")),
        Some("mcp") => {
            return Err(match require_first(&parsed.positionals, "mcp action")? {
                "status" => needs_desktop("The agent MCP server status"),
                "rotate-token" if !parsed.flags.has("yes") => {
                    "Pass --yes to rotate the MCP token".into()
                }
                "rotate-token" => needs_desktop("Rotating the agent MCP token"),
                _ => "Usage: memrynote [--vault <path>] agent mcp status|rotate-token".into(),
            });
        }
        _ => return Err(USAGE.into()),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// `needsDesktop` of `agent-extras.ts`.
fn needs_desktop(what: &str) -> CliError {
    CliError(format!(
        "{what} needs the Memry desktop app: it holds that state in memory or its own config."
    ))
}

/// `parseAgentBackend`.
fn parse_backend(value: Option<&str>) -> Result<AgentCliBackendId, CliError> {
    match value {
        Some("claude_cli") => Ok(AgentCliBackendId::ClaudeCli),
        Some("codex_cli") => Ok(AgentCliBackendId::CodexCli),
        Some("antigravity_cli") => Ok(AgentCliBackendId::AntigravityCli),
        _ => Err("Agent backend must be claude_cli, codex_cli or antigravity_cli".into()),
    }
}

fn to_value(value: impl serde::Serialize) -> Value {
    serde_json::to_value(value).expect("the agent answers are plain JSON")
}

/// The app's config, where it keeps the local provider. The app owns the file: one that cannot
/// be read fails the command and stays as it is.
fn app_config(vault: &VaultContext) -> Result<AppConfig, CliError> {
    let dir = vault
        .data_dir
        .as_ref()
        .ok_or("MemryNote keeps no app data folder on this system.")?;
    AppConfig::load_strict(dir.join(CONFIG_FILE)).map_err(|error| CliError(error.to_string()))
}

fn read_provider(vault: &VaultContext) -> Result<LocalProvider, CliError> {
    Ok(local_provider::read_stored(&app_config(vault)?))
}

/// The renderer's copy of `provider`; the key is never looked up.
fn settings(provider: &LocalProvider) -> Value {
    to_value(AgentLocalProviderSettings {
        preset: provider.preset,
        base_url: provider.base_url.clone(),
        model: provider.model.clone(),
        api_key_configured: false,
        allow_non_loopback: provider.allow_non_loopback,
        thinking: provider.thinking,
    })
}

/// `set-local-settings`: the flags over the stored settings, as `setLocalProviderSettings` of
/// `apps/cli/src/app-core/agent.ts` merges them, written through the app's owner.
fn set_local_settings(parsed: &ParsedCli, vault: &VaultContext) -> Result<Value, CliError> {
    let preset = match parsed
        .flags
        .get("preset")
        .filter(|preset| !preset.is_empty())
    {
        None => None,
        Some("ollama") => Some(AgentLocalProviderPreset::Ollama),
        Some("lm_studio") => Some(AgentLocalProviderPreset::LmStudio),
        Some("llama_cpp") => Some(AgentLocalProviderPreset::LlamaCpp),
        Some("custom") => Some(AgentLocalProviderPreset::Custom),
        Some(_) => {
            return Err(
                "Local provider preset must be ollama, lm_studio, llama_cpp, or custom".into(),
            );
        }
    };
    let text = |key: &str| {
        parsed
            .flags
            .has(key)
            .then(|| parsed.flags.get(key).unwrap_or_default().to_owned())
    };
    let (base_url, model) = (text("base-url"), text("model"));
    let allow_non_loopback = parse_boolean_flag(&parsed.flags, "allow-non-loopback")?;
    let config = app_config(vault)?;
    let current = local_provider::read_stored(&config);
    let next = preset.unwrap_or(current.preset);
    let changed = preset.is_some_and(|preset| preset != current.preset);
    let update = AgentLocalProviderSettingsUpdate {
        preset: next,
        base_url: base_url.unwrap_or_else(|| {
            if changed {
                next.default_base_url().to_owned()
            } else {
                current.base_url
            }
        }),
        model: model.unwrap_or_else(|| {
            if changed {
                String::new()
            } else {
                current.model
            }
        }),
        allow_non_loopback: allow_non_loopback.unwrap_or(current.allow_non_loopback),
        api_key: None,
        clear_api_key: None,
        thinking: None,
    };
    local_provider::write_fields(&config, update).map_err(|error| CliError(error.to_string()))?;
    // Straight to the process's stderr, as readwise `set-options` does: stdout keeps the TypeScript's.
    let _ = writeln!(std::io::stderr().lock(), "{APP_NOTICE}");
    Ok(settings(&local_provider::read_stored(&config)))
}

/// Runs `future` to its end on a runtime of its own.
pub(crate) fn block_on<F: Future>(future: F) -> Result<F::Output, CliError> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| CliError(format!("the async runtime could not start: {error}")))?;
    Ok(runtime.block_on(future))
}

/// Each CLI found and checked on this process's PATH as the app checks it (its minimum version
/// included), and the local provider as the TypeScript left it: not probed.
fn backends(provider: &LocalProvider) -> Result<Value, CliError> {
    let (claude, codex, agy) = block_on(async {
        let path = login_shell::cli_path().await;
        tokio::join!(
            probe_cli_status(AgentCliBackendId::ClaudeCli, path.clone()),
            probe_cli_status(AgentCliBackendId::CodexCli, path.clone()),
            probe_cli_status(AgentCliBackendId::AntigravityCli, path),
        )
    })?;
    let local = AgentBackendStatus {
        backend: AgentBackendId::LocalOpenaiCompatible,
        available: false,
        reason: Some("not_probed".to_owned()),
        detail: Some(format!(
            "Configured at {}; use desktop Agent Chat to test live provider connectivity.",
            provider.base_url
        )),
        version: None,
        minimum_required: None,
    };
    Ok(json!({
        "claude_cli": to_value(claude),
        "codex_cli": to_value(codex),
        "antigravity_cli": to_value(agy),
        "local_openai_compatible": to_value(local),
    }))
}

/// `assertReachable`: a base URL the user did not confirm is refused before any request.
fn reachable(provider: &LocalProvider) -> Result<ProbeClient, CliError> {
    provider
        .endpoint()
        .map_err(|error| CliError(error.to_string()))?;
    Ok(ProbeClient::new(memry_desktop::http::builder()))
}

/// The provider's `/models`; an unreachable provider lists none, as the app shows it.
fn local_models(provider: &LocalProvider) -> Result<Value, CliError> {
    let client = reachable(provider)?;
    let models = block_on(probe::list_models(&client, provider))?.unwrap_or_default();
    Ok(to_value(AgentLocalModelList { models }))
}

/// The app's connection test, without the key.
fn test_local(provider: &LocalProvider) -> Result<Value, CliError> {
    let client = reachable(provider)?;
    Ok(to_value(block_on(probe::test_connection(
        &client, provider,
    ))?))
}

/// The live conversations, or only `id`, in the shape of `AgentConversationSummary`.
fn conversations(vault: &VaultContext, id: Option<&str>) -> Result<Value, CliError> {
    let summaries = vault
        .vault
        .agent_conversation_summaries(id)
        .map_err(crate::context::storage_error)?;
    Ok(summaries
        .into_iter()
        .map(|summary| {
            json!({
                "id": summary.id,
                "backend": summary.backend,
                "backendModel": summary.backend_model,
                "pinned": summary.pinned,
                "messageCount": summary.message_count,
                "createdAt": summary.created_at,
                "updatedAt": summary.updated_at,
            })
        })
        .collect())
}
