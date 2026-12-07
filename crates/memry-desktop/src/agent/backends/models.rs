//! The model picker of each agent CLI: `CLI_MODEL_OPTIONS` of Electron's
//! `agent/cli-model-options.ts`, which `agent:listBackendModels` answers without the runtime
//! (`ipc/agent-handlers.ts:313-316`). Every list keeps `supportsCustomModel`, so a model newer
//! than the app stays typeable.

use serde::{Deserialize, Serialize};

/// `AgentCliBackendIdSchema`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum AgentCliBackendId {
    ClaudeCli,
    CodexCli,
    AntigravityCli,
}

impl AgentCliBackendId {
    pub const ALL: [Self; 3] = [Self::ClaudeCli, Self::CodexCli, Self::AntigravityCli];
}

/// `AgentBackendModelOptionSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct AgentBackendModelOption {
    pub id: String,
    pub label: String,
}

/// `AgentBackendModelListSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentBackendModelList {
    pub backend: AgentCliBackendId,
    pub supports_custom_model: bool,
    pub models: Vec<AgentBackendModelOption>,
}

/// `CLI_MODEL_OPTIONS[backend]` (`cli-model-options.ts:12-45`). Antigravity model ids carry
/// their own reasoning tier, so its list doubles as the effort picker.
pub fn cli_model_options(backend: AgentCliBackendId) -> AgentBackendModelList {
    let models: &[(&str, &str)] = match backend {
        AgentCliBackendId::ClaudeCli => {
            &[("sonnet", "Sonnet"), ("haiku", "Haiku"), ("opus", "Opus")]
        }
        AgentCliBackendId::CodexCli => &[
            ("gpt-5.5", "GPT-5.5"),
            ("gpt-5.4", "GPT-5.4"),
            ("gpt-5.4-mini", "GPT-5.4 Mini"),
        ],
        AgentCliBackendId::AntigravityCli => &[
            ("gemini-3.8-flash-high", "Gemini 3.8 Flash (High)"),
            ("gemini-3.8-flash-medium", "Gemini 3.8 Flash (Medium)"),
            ("gemini-3.1-pro-high", "Gemini 3.1 Pro (High)"),
            ("gemini-3.1-pro-low", "Gemini 3.1 Pro (Low)"),
            ("claude-sonnet-4-6", "Claude Sonnet 4.6 (Thinking)"),
        ],
    };
    AgentBackendModelList {
        backend,
        supports_custom_model: true,
        models: models
            .iter()
            .map(|(id, label)| AgentBackendModelOption {
                id: (*id).to_owned(),
                label: (*label).to_owned(),
            })
            .collect(),
    }
}
