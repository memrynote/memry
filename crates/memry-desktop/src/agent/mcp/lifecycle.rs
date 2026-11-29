//! Where a CLI backend reaches the vault MCP server: the part of Electron's `mcp/lifecycle.ts`
//! (`getPublicStatus`) a turn needs. [`VaultMcpServer`] serves the open vault's agent, whose
//! registry holds the write gate, so every tool call a CLI makes still passes the gate. It
//! starts with the first turn that needs it and stops when the vault closes or switches.

use std::sync::{Arc, Mutex, MutexGuard};

use super::{McpServer, ToolRegistry};
use crate::agent::runtime::AgentService;
use crate::session::Session;

/// The server's base URL (clients post to `<url>/mcp`) and its bearer token.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpEndpoint {
    pub url: String,
    pub token: String,
}

/// `getPublicStatus` for a turn: `None` when no server runs for the open vault.
#[async_trait::async_trait]
pub trait McpEndpoints: Send + Sync {
    async fn endpoint(&self) -> Option<McpEndpoint>;
}

/// The vault MCP server of the open vault's agent.
pub struct VaultMcpServer {
    agents: Arc<AgentService>,
    serving: Mutex<Option<(Arc<ToolRegistry>, McpServer)>>,
}

impl VaultMcpServer {
    pub fn new(agents: Arc<AgentService>) -> Arc<Self> {
        Arc::new(Self {
            agents,
            serving: Mutex::default(),
        })
    }

    /// Stops the server on every close (a switch closes first), so no client of the old vault
    /// reaches the next one.
    pub fn attach(self: &Arc<Self>, session: &Session) {
        let server = Arc::downgrade(self);
        session.on_close(
            "agent-mcp",
            Arc::new(move |_| {
                if let Some(server) = server.upgrade() {
                    drop(server.serving().take());
                }
            }),
        );
    }

    fn serving(&self) -> MutexGuard<'_, Option<(Arc<ToolRegistry>, McpServer)>> {
        self.serving
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn endpoint_for(&self, registry: &Arc<ToolRegistry>) -> Option<McpEndpoint> {
        let serving = self.serving();
        let (served, server) = serving.as_ref()?;
        Arc::ptr_eq(served, registry).then(|| McpEndpoint {
            url: server.url().to_owned(),
            token: server.token(),
        })
    }
}

#[async_trait::async_trait]
impl McpEndpoints for VaultMcpServer {
    async fn endpoint(&self) -> Option<McpEndpoint> {
        let registry = Arc::clone(self.agents.current()?.registry());
        if let Some(endpoint) = self.endpoint_for(&registry) {
            return Some(endpoint);
        }
        let server = match McpServer::start(Arc::clone(&registry)).await {
            Ok(server) => server,
            Err(error) => {
                tracing::warn!(scope = "AgentMcp", %error, "MCP server failed to start");
                return None;
            }
        };
        {
            let mut serving = self.serving();
            let still_open = self
                .agents
                .current()
                .is_some_and(|agent| Arc::ptr_eq(agent.registry(), &registry));
            let raced = serving
                .as_ref()
                .is_some_and(|(served, _)| Arc::ptr_eq(served, &registry));
            // A close while it started leaves it unused; a concurrent start that won is kept.
            if !still_open || raced {
                drop(serving);
                return still_open.then(|| self.endpoint_for(&registry)).flatten();
            }
            *serving = Some((registry.clone(), server));
        }
        self.endpoint_for(&registry)
    }
}
