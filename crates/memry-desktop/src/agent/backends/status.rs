//! Whether each agent backend can run: the `getStatus` of Electron's four backends and the
//! answer of `agent:getBackendStatuses` (`ipc/agent-handlers.ts:461-487`). A CLI is available
//! when it is found on the spawn PATH and new enough; the local provider when its server lists
//! the configured model.

use std::ffi::OsString;
use std::future::Future;

use serde::{Deserialize, Serialize};

use super::models::AgentCliBackendId;
use super::{AGY, BinaryStatus, CLAUDE, CODEX, CliBackends, probe};
use crate::agent::chat::AgentBackendId;
use crate::ai::local_provider::probe::AgentLocalProviderProbeResult;

/// `AgentBackendStatusSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentBackendStatus {
    pub backend: AgentBackendId,
    pub available: bool,
    pub reason: Option<String>,
    pub detail: Option<String>,
    pub version: Option<String>,
    pub minimum_required: Option<String>,
}

impl AgentBackendStatus {
    /// The answer of `registerUnavailableAgentHandlers` (`agent-handlers.ts:364-391`).
    pub fn unavailable(backend: AgentBackendId, detail: &str) -> Self {
        Self {
            backend,
            available: false,
            reason: Some("agent_unavailable".to_owned()),
            detail: Some(detail.to_owned()),
            version: None,
            minimum_required: None,
        }
    }

    /// `getStatus` of the CLI backends (`claude-cli-backend.ts:35-45` and its twins).
    fn of_cli(backend: AgentBackendId, binary: BinaryStatus) -> Self {
        let available = binary.usable().is_some();
        Self {
            backend,
            available,
            reason: (!available).then(|| "missing_binary".to_owned()),
            detail: binary.install_hint.map(str::to_owned),
            version: binary.version,
            minimum_required: Some(binary.minimum_required.to_owned()),
        }
    }

    /// `getStatus` of `local-openai-compatible-backend.ts:118-128`, over the connection test.
    pub fn of_local(test: AgentLocalProviderProbeResult) -> Self {
        Self {
            backend: AgentBackendId::LocalOpenaiCompatible,
            available: test.connected && test.model_available,
            reason: (!test.connected).then(|| "connection_failed".to_owned()),
            detail: test.detail,
            version: None,
            minimum_required: None,
        }
    }
}

/// `BackendStatusesResponseSchema`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct BackendStatuses {
    pub claude_cli: AgentBackendStatus,
    pub codex_cli: AgentBackendStatus,
    pub antigravity_cli: AgentBackendStatus,
    pub local_openai_compatible: AgentBackendStatus,
    /// False when this device cannot produce the vault key, so the transcript lives in memory
    /// only.
    #[serde(rename = "historyPersisted")]
    pub history_persisted: bool,
}

impl BackendStatuses {
    /// Every backend unavailable for `detail`. Nothing runs, so there is no transcript to warn
    /// about.
    pub fn unavailable(detail: &str) -> Self {
        Self {
            claude_cli: AgentBackendStatus::unavailable(AgentBackendId::ClaudeCli, detail),
            codex_cli: AgentBackendStatus::unavailable(AgentBackendId::CodexCli, detail),
            antigravity_cli: AgentBackendStatus::unavailable(
                AgentBackendId::AntigravityCli,
                detail,
            ),
            local_openai_compatible: AgentBackendStatus::unavailable(
                AgentBackendId::LocalOpenaiCompatible,
                detail,
            ),
            history_persisted: true,
        }
    }
}

/// One CLI found and checked on `path_var` with no cache: the status a process that runs no turn
/// reports (the command line's `agent backends`).
pub async fn probe_cli_status(
    backend: AgentCliBackendId,
    path_var: OsString,
) -> AgentBackendStatus {
    let (id, cli) = match backend {
        AgentCliBackendId::ClaudeCli => (AgentBackendId::ClaudeCli, CLAUDE),
        AgentCliBackendId::CodexCli => (AgentBackendId::CodexCli, CODEX),
        AgentCliBackendId::AntigravityCli => (AgentBackendId::AntigravityCli, AGY),
    };
    AgentBackendStatus::of_cli(id, probe(cli, path_var).await)
}

impl CliBackends {
    /// One CLI found and checked on the PATH its turns spawn with, through the detection cache
    /// its turns share.
    pub async fn cli_status(&self, backend: AgentCliBackendId) -> AgentBackendStatus {
        let path_var = self.env.path_var().await;
        let (id, detector) = match backend {
            AgentCliBackendId::ClaudeCli => (AgentBackendId::ClaudeCli, &self.claude.detector),
            AgentCliBackendId::CodexCli => (AgentBackendId::CodexCli, &self.codex.detector),
            AgentCliBackendId::AntigravityCli => {
                (AgentBackendId::AntigravityCli, &self.agy.detector)
            }
        };
        AgentBackendStatus::of_cli(id, detector.detect(path_var).await)
    }

    /// Every backend at once, `local` being the local provider's status.
    pub async fn statuses(
        &self,
        local: impl Future<Output = AgentBackendStatus>,
        history_persisted: bool,
    ) -> BackendStatuses {
        let (claude_cli, codex_cli, antigravity_cli, local_openai_compatible) = tokio::join!(
            self.cli_status(AgentCliBackendId::ClaudeCli),
            self.cli_status(AgentCliBackendId::CodexCli),
            self.cli_status(AgentCliBackendId::AntigravityCli),
            local,
        );
        BackendStatuses {
            claude_cli,
            codex_cli,
            antigravity_cli,
            local_openai_compatible,
            history_persisted,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_local_provider_is_available_when_its_server_lists_the_model() {
        let up = AgentLocalProviderProbeResult {
            connected: true,
            model_available: true,
            ..Default::default()
        };
        let status = AgentBackendStatus::of_local(up);
        assert!(status.available);
        assert_eq!(status.reason, None);

        let missing_model = AgentLocalProviderProbeResult {
            connected: true,
            model_available: false,
            detail: Some("Model m was not returned by /v1/models.".into()),
            ..Default::default()
        };
        let status = AgentBackendStatus::of_local(missing_model);
        assert!(!status.available);
        // Electron names only a failed connection.
        assert_eq!(status.reason, None);
        assert_eq!(
            status.detail.as_deref(),
            Some("Model m was not returned by /v1/models.")
        );

        let down = AgentLocalProviderProbeResult::default();
        let status = AgentBackendStatus::of_local(down);
        assert_eq!(status.reason.as_deref(), Some("connection_failed"));
    }
}
