//! Where a CLI backend reaches the vault MCP server: the part of Electron's `mcp/lifecycle.ts`
//! (`getPublicStatus`) a turn needs. The server belongs to the open vault's agent
//! ([`crate::agent::runtime::VaultAgent`]): it starts with the agent, as Electron's
//! `startVaultAgentServicesOnce` starts it (`vault/index.ts:1256`), and stops with it on close,
//! switch and quit. Its registry holds the write gate, so every tool call a CLI makes still
//! passes the gate.

use std::fmt;

use crate::agent::runtime::AgentService;

/// The server's base URL (clients post to `<url>/mcp`) and its bearer token.
#[derive(Clone, PartialEq, Eq)]
pub struct McpEndpoint {
    pub url: String,
    pub token: String,
}

/// The bearer stays out of logs and panic messages.
impl fmt::Debug for McpEndpoint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("McpEndpoint")
            .field("url", &self.url)
            .field("token", &"<redacted>")
            .finish()
    }
}

/// `getPublicStatus` for a turn: `None` when no server runs for the open vault.
pub trait McpEndpoints: Send + Sync {
    fn endpoint(&self) -> Option<McpEndpoint>;
}

impl McpEndpoints for AgentService {
    fn endpoint(&self) -> Option<McpEndpoint> {
        self.current()?.mcp_endpoint()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_debug_form_leaves_the_bearer_out() {
        let endpoint = McpEndpoint {
            url: "http://127.0.0.1:4100".into(),
            token: "placeholder-bearer".into(),
        };
        let shown = format!("{endpoint:?}");
        assert!(shown.contains("http://127.0.0.1:4100"), "{shown}");
        assert!(!shown.contains("placeholder-bearer"), "{shown}");
    }
}
