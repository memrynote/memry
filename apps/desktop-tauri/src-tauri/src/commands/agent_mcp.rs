//! The Agent MCP panel of Settings (Step 28, #3545): Electron's `agent_mcp:get_status` and
//! `agent_mcp:rotate_token` (`ipc/agent-mcp-handlers.ts`), over `lazy-services.ts:30-45` and
//! `mcp/lifecycle.ts:42-50`. Both start the open vault's agent on first use, as Electron's
//! `ensureLazyAgentServicesStarted` does, so the panel shows the server the CLI backends and
//! external clients reach.

use std::fmt;
use std::sync::Arc;

use memry_desktop::agent::mcp::McpEndpoint;
use memry_desktop::agent::runtime::{AgentService, VaultAgent};
use memry_desktop::session::Session;
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::error::{CommandError, ErrorKind};

/// Electron's `AgentMcpStatus` (`@memry/contracts/agent-mcp-channels`): the base URL (clients
/// post to `<url>/mcp`), the bearer, and the number of tools the server lists. All empty while
/// no server runs.
#[derive(Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentMcpStatus {
    pub url: Option<String>,
    pub token: Option<String>,
    pub tool_count: u32,
}

/// The bearer stays out of logs and panic messages.
impl fmt::Debug for AgentMcpStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AgentMcpStatus")
            .field("url", &self.url)
            .field("token", &self.token.as_ref().map(|_| "<redacted>"))
            .field("tool_count", &self.tool_count)
            .finish()
    }
}

/// `STOPPED_STATUS` (`lazy-services.ts:7`).
const STOPPED: AgentMcpStatus = AgentMcpStatus {
    url: None,
    token: None,
    tool_count: 0,
};

/// `getPublicStatus` (`mcp/lifecycle.ts:42`) for `endpoint` of `agent`.
fn status(agent: &VaultAgent, endpoint: Option<McpEndpoint>) -> AgentMcpStatus {
    let Some(McpEndpoint { url, token }) = endpoint else {
        return STOPPED;
    };
    let tools = agent.registry().catalog().tools().count();
    AgentMcpStatus {
        url: Some(url),
        token: Some(token),
        tool_count: u32::try_from(tools).unwrap_or(u32::MAX),
    }
}

/// The open vault's agent, started on first use; `None` without a vault.
async fn agent<R: Runtime>(
    app: &AppHandle<R>,
    command: &'static str,
) -> Result<Option<Arc<VaultAgent>>, CommandError> {
    let app = app.clone();
    blocking(command, move || {
        Ok(app
            .try_state::<Arc<AgentService>>()
            .and_then(|service| service.ensure_started(&app.state::<Session>())))
    })
    .await
}

/// `agent_mcp:get_status`: the running server's URL, bearer and tool count, empty without a
/// vault.
#[tauri::command]
#[specta::specta]
pub async fn agent_mcp_get_status<R: Runtime>(
    app: AppHandle<R>,
) -> Result<AgentMcpStatus, CommandError> {
    Ok(agent(&app, "agent_mcp_get_status")
        .await?
        .map_or(STOPPED, |agent| status(&agent, agent.mcp_endpoint())))
}

/// `agent_mcp:rotate_token`: mints a new bearer and returns the status with it. Fails as
/// Electron's does without a vault (`No vault is open`) or without a running server.
#[tauri::command]
#[specta::specta]
pub async fn agent_mcp_rotate_token<R: Runtime>(
    app: AppHandle<R>,
) -> Result<AgentMcpStatus, CommandError> {
    let agent = agent(&app, "agent_mcp_rotate_token")
        .await?
        .ok_or_else(|| {
            CommandError::new(ErrorKind::Invalid, "agent_unavailable", "No vault is open")
        })?;
    let endpoint = agent.rotate_mcp_token().ok_or_else(|| {
        CommandError::new(
            ErrorKind::Invalid,
            "agent_mcp_not_running",
            "Agent MCP server not running",
        )
    })?;
    Ok(status(&agent, Some(endpoint)))
}
