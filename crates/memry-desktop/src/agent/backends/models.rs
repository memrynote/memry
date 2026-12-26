//! The model picker of each agent CLI: the fallback catalogue and model-rejection classifier
//! that `agent:listBackendModels` and `memrynote agent models` share. Live discovery
//! (`model_discovery.rs`) asks each installed CLI for its account-aware catalogue and falls back
//! here when the CLI is absent, offline, or fails to answer. Every list keeps
//! `supportsCustomModel`, so a model newer than the app stays typeable.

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
    pub const fn index(self) -> usize {
        match self {
            Self::ClaudeCli => 0,
            Self::CodexCli => 1,
            Self::AntigravityCli => 2,
        }
    }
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

/// Rolling Claude CLI aliases. Anthropic resolves each alias to the latest release of its tier,
/// so keeping them as the base guarantees Claude never loses a tier when headless discovery omits
/// gated entries.
pub const CLAUDE_ALIAS_MODELS: &[(&str, &str)] = &[
    ("fable", "Fable"),
    ("opus", "Opus"),
    ("sonnet", "Sonnet"),
    ("haiku", "Haiku"),
];

const CODEX_FALLBACK_MODELS: &[(&str, &str)] = &[
    ("gpt-6.3-astra", "GPT-6.3-Astra"),
    ("gpt-6.2-astra", "GPT-6.2-Astra"),
    ("gpt-6.2-sol", "GPT-6.2-Sol"),
    ("gpt-6.1-terra", "GPT-6.1 Terra"),
    ("gpt-6.1-sol", "GPT-6.1-Sol"),
    ("gpt-6-astra", "GPT-6-Astra"),
    ("gpt-6-sol", "GPT-6-Sol"),
    ("gpt-6-luna", "GPT-6-Luna"),
    ("gpt-5.6-luna", "GPT-5.6-Luna"),
];

const AGY_FALLBACK_MODELS: &[(&str, &str)] = &[
    ("gemini-4-neon-high", "Gemini Neon (High)"),
    ("gemini-4-neon-xhigh", "Gemini Neon (XHigh)"),
    ("gemini-4-neon-medium", "Gemini Neon (Medium)"),
    ("gemini-4-neon-low", "Gemini Neon (Low)"),
    ("gemini-4-carbon-high", "Gemini Carbon (High)"),
    ("gemini-4-carbon-medium", "Gemini Carbon (Medium)"),
    ("gemini-4-carbon-low", "Gemini Carbon (Low)"),
    ("gemini-helium-high", "Gemini Helium (High)"),
    ("gemini-helium-xhigh", "Gemini Helium (XHigh)"),
    ("gemini-helium-medium", "Gemini Helium (Medium)"),
    ("gemini-helium-low", "Gemini Helium (Low)"),
    ("gemini-4-hydrogen-high", "Gemini Hydrogen (High)"),
    ("gemini-4-hydrogen-xhigh", "Gemini Hydrogen (XHigh)"),
    ("gemini-4-hydrogen-medium", "Gemini Hydrogen (Medium)"),
    ("gemini-4-hydrogen-low", "Gemini Hydrogen (Low)"),
    ("gemini-pro-orchestrator-neon", "Orchestrator (Neon)"),
    ("gemini-pro-orchestrator", "Orchestrator (Carbon)"),
    ("claude-opus-5-5-high", "Claude Opus 5.5 (High)"),
    ("claude-opus-5-5-medium", "Claude Opus 5.5 (Medium)"),
    ("claude-opus-5-5-low", "Claude Opus 5.5 (Low)"),
    ("claude-sonnet-5-5-high", "Claude Sonnet 5.5 (High)"),
    ("claude-sonnet-5-5-medium", "Claude Sonnet 5.5 (Medium)"),
    ("claude-sonnet-5-5-low", "Claude Sonnet 5.5 (Low)"),
];

/// Fallback model list for `backend` when live CLI discovery is unavailable. Antigravity model
/// ids carry their own reasoning tier, so its list doubles as the effort picker.
pub fn cli_model_options(backend: AgentCliBackendId) -> AgentBackendModelList {
    let models: &[(&str, &str)] = match backend {
        AgentCliBackendId::ClaudeCli => CLAUDE_ALIAS_MODELS,
        AgentCliBackendId::CodexCli => CODEX_FALLBACK_MODELS,
        AgentCliBackendId::AntigravityCli => AGY_FALLBACK_MODELS,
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

/// Whether `message` reports that the CLI or provider rejected the chosen model (unsupported for
/// the active account/login, unknown, or unavailable). Used to invalidate the cached model
/// catalogue so the next picker open refreshes from the CLI.
pub fn is_model_rejected_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    if lower.contains("model_not_found")
        || lower.contains("model not found")
        || lower.contains("unknown model")
        || lower.contains("invalid model")
        || lower.contains("unsupported model")
        || lower.contains("not supported when using codex")
    {
        return true;
    }
    if !lower.contains("model") {
        return false;
    }
    [
        "not supported",
        "not available",
        "does not exist",
        "may not exist",
        "not found",
        "not allowed",
        "not permitted",
        "no access to",
        "not have access to",
        "issue with the selected model",
        "requires a pro",
        "requires a max",
        "unavailable for your",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_rejection_matches_codex_claude_and_agy_errors() {
        assert!(is_model_rejected_error(
            "The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account."
        ));
        assert!(is_model_rejected_error(
            "API Error: 404 model_not_found: The model `claude-opus-9` does not exist"
        ));
        assert!(is_model_rejected_error(
            "Invalid model: gemini-99-ultra is not available for your account"
        ));
        assert!(is_model_rejected_error(
            "There's an issue with the selected model (claude-opus-9). It may not exist or you may not have access to it."
        ));
        assert!(is_model_rejected_error("This model requires a Pro plan."));
    }

    #[test]
    fn model_rejection_ignores_unrelated_turn_errors() {
        assert!(!is_model_rejected_error("Connection refused"));
        assert!(!is_model_rejected_error(
            "Authentication failed: 401 Unauthorized"
        ));
        assert!(!is_model_rejected_error(
            "Rate limit exceeded, please retry later"
        ));
        assert!(!is_model_rejected_error(
            "Antigravity CLI produced no answer."
        ));
    }
}
