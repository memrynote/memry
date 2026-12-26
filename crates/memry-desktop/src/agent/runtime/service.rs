//! The agent of the open vault and its place in the vault lifecycle. The first use builds one
//! [`VaultAgent`] for the open vault (its tool registry with the write gate installed, its
//! turns); close, switch and quit shut it down, so no grant, card or backend outlives its vault.
//! The port of Electron's `lazy-services.ts` and `startVaultAgentServices` /
//! `stopVaultAgentServices` around `AgentRuntime.install` and `killAll` (`runtime.ts:327-345`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, Weak};

use serde::Serialize;
use serde_json::Value;
use tokio::runtime::Handle;

use super::turns::{KillBackend, TrackedBackend, Turn, TurnError, Turns};
use super::write_gate::{AgentWriteGate, GateHost};
use crate::agent::mcp::{McpEndpoint, McpServer, ToolRegistry};
use crate::agent::store::AgentStore;
use crate::session::{OpenVault, Session};
use crate::shell::shutdown::StepFn;

pub struct VaultAgent {
    vault_id: String,
    registry: Arc<ToolRegistry>,
    gate: Arc<AgentWriteGate>,
    turns: Arc<Turns>,
    store: Option<Arc<AgentStore>>,
    /// The vault MCP server over `registry`, taken by [`Self::shutdown`].
    mcp: Mutex<Option<McpServer>>,
}

impl VaultAgent {
    /// Installs a gate over `host` in `registry`: from here on every write tool asks it.
    pub fn new(vault_id: String, registry: Arc<ToolRegistry>, host: Arc<dyn GateHost>) -> Self {
        let gate = Arc::new(AgentWriteGate::new(host));
        registry.set_write_gate(Some(gate.clone()));
        Self {
            vault_id,
            registry,
            turns: Turns::new(Arc::clone(&gate)),
            gate,
            store: None,
            mcp: Mutex::default(),
        }
    }

    /// Serves the registry on a loopback MCP server for the agent's life
    /// (`startAgentMcpLifecycle`). A server that fails to bind leaves the agent without one, and
    /// a CLI turn then fails as Electron's does with no server running.
    fn serve_mcp(&self, runtime: &Handle) {
        let _context = runtime.enter();
        match McpServer::start(Arc::clone(&self.registry)) {
            Ok(server) => *lock(&self.mcp) = Some(server),
            Err(error) => {
                tracing::warn!(scope = "AgentMcp", %error, "MCP server failed to start");
            }
        }
    }

    /// `getPublicStatus`: the URL and bearer of this agent's server, `None` once it stopped.
    pub fn mcp_endpoint(&self) -> Option<McpEndpoint> {
        lock(&self.mcp).as_ref().map(|server| McpEndpoint {
            url: server.url().to_owned(),
            token: server.token(),
        })
    }

    /// `rotateToken`: mints a new bearer for this agent's server and returns the endpoint with
    /// it; the previous bearer is refused from the next request on. `None` once it stopped.
    pub fn rotate_mcp_token(&self) -> Option<McpEndpoint> {
        lock(&self.mcp).as_ref().map(|server| McpEndpoint {
            url: server.url().to_owned(),
            token: server.rotate_token(),
        })
    }

    /// The vault's conversations and messages, which the chat commands read and its turns write.
    /// An agent without them runs tools but no chat.
    pub fn with_store(mut self, store: Arc<AgentStore>) -> Self {
        self.store = Some(store);
        self
    }

    pub fn store(&self) -> Option<&Arc<AgentStore>> {
        self.store.as_ref()
    }

    pub fn vault_id(&self) -> &str {
        &self.vault_id
    }

    pub fn registry(&self) -> &Arc<ToolRegistry> {
        &self.registry
    }

    /// Answers and reads the approval cards (`agent_approve_tool`, `agent_get_tool_call`).
    pub fn gate(&self) -> &Arc<AgentWriteGate> {
        &self.gate
    }

    /// Takes the conversation's turn lock. With records, a conversation that is not live (never
    /// created, or a tombstone sync applied) is refused before the turn writes or queues a
    /// message (#3545 Design). Electron appends regardless (`turn.ts:79-96`).
    pub fn begin_turn(&self, conversation_id: &str) -> Result<Turn, TurnError> {
        let turn = self.turns.begin(conversation_id)?;
        let Some(store) = &self.store else {
            return Ok(turn);
        };
        match store.records().conversation(conversation_id) {
            Ok(Some(_)) => Ok(turn),
            Ok(None) => {
                tracing::warn!(
                    scope = "AgentTurn",
                    conversation_id,
                    "the conversation is not live; the turn is refused"
                );
                Err(TurnError::Missing(conversation_id.to_owned()))
            }
            Err(error) => {
                tracing::warn!(scope = "AgentTurn", conversation_id, %error, "the conversation could not be read; the turn is refused");
                Err(TurnError::Unreadable)
            }
        }
    }

    pub fn track_backend(&self, conversation_id: &str, kill: KillBackend) -> TrackedBackend {
        self.turns.track_backend(conversation_id, kill)
    }

    pub fn cancel_turn(&self, conversation_id: &str) {
        self.turns.cancel(conversation_id);
    }

    /// Kills every backend, revokes every grant, denies every card, stops the MCP server and
    /// takes the gate out of the registry. Idempotent.
    pub fn shutdown(&self) {
        self.turns.shutdown();
        drop(lock(&self.mcp).take());
        self.registry.set_write_gate(None);
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// What `agent_get_tool_call` serves for a card on screen: the arguments the all-window event
/// leaves out.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct ToolCall {
    pub name: String,
    pub args: Value,
}

/// Builds the agent of the open vault; `None` leaves it without one until the next use.
pub type AgentFactory = Arc<dyn Fn(&OpenVault) -> Option<VaultAgent> + Send + Sync>;

pub struct AgentService {
    factory: AgentFactory,
    current: Mutex<Option<Arc<VaultAgent>>>,
    /// Set by [`Self::serve_mcp`]: the runtime each agent's MCP server runs on.
    mcp: OnceLock<Handle>,
    /// Set by `stop-chat-server`: the app is quitting and no use starts an agent again.
    quitting: AtomicBool,
}

impl AgentService {
    pub fn new(factory: AgentFactory) -> Arc<Self> {
        Arc::new(Self {
            factory,
            current: Mutex::new(None),
            mcp: OnceLock::new(),
            quitting: AtomicBool::new(false),
        })
    }

    /// From here on every agent this service starts serves its registry on a loopback MCP
    /// server on `runtime`, for the CLI backends and external clients, and stops it with the
    /// agent. Call it before the first use.
    pub fn serve_mcp(&self, runtime: Handle) {
        let _ = self.mcp.set(runtime);
    }

    fn current_slot(&self) -> MutexGuard<'_, Option<Arc<VaultAgent>>> {
        lock(&self.current)
    }

    /// Shuts the agent down on every close (a switch closes first). Register it after the
    /// at-rest key's close hook, so the agent lets go of the vault key before the key is cleared.
    pub fn attach(self: &Arc<Self>, session: &Session) {
        let service = Arc::downgrade(self);
        session.on_close(
            "agent",
            Arc::new(move |_| {
                if let Some(service) = Weak::upgrade(&service) {
                    service.stop();
                }
            }),
        );
    }

    /// The open vault's agent, built on the first use (`ensureLazyAgentServicesStarted`). Runs
    /// behind the vault lifecycle, so no close slips between the build and the install. `None`
    /// when no vault is open, the build failed (the next use tries again) or the app is quitting.
    pub fn ensure_started(&self, session: &Session) -> Option<Arc<VaultAgent>> {
        session
            .with_current(|open| {
                let mut slot = self.current_slot();
                // Read under the slot: `stop-chat-server` sets it before it takes the slot.
                if self.quitting.load(Ordering::SeqCst) {
                    return None;
                }
                if let Some(agent) = slot.as_ref().filter(|a| a.vault_id == open.vault_id) {
                    return Some(Arc::clone(agent));
                }
                // The server starts here, under the lifecycle queue and the slot, so a close
                // either runs before it (no agent) or after the install (it stops the server).
                let agent = (self.factory)(open).map(|agent| {
                    if let Some(runtime) = self.mcp.get() {
                        agent.serve_mcp(runtime);
                    }
                    Arc::new(agent)
                });
                if let Some(previous) = std::mem::replace(&mut *slot, agent.clone()) {
                    previous.shutdown();
                }
                agent
            })
            .flatten()
    }

    pub fn current(&self) -> Option<Arc<VaultAgent>> {
        self.current_slot().clone()
    }

    /// The card `tool_call_id` of `conversation_id` on screen now, with its arguments.
    pub fn pending_tool_call(&self, conversation_id: &str, tool_call_id: &str) -> Option<ToolCall> {
        let approval = self.current()?.gate.pending_approval(tool_call_id)?;
        (approval.conversation_id == conversation_id).then(|| ToolCall {
            name: approval.name,
            args: approval.args,
        })
    }

    /// Shuts the open vault's agent down (vault close).
    pub fn stop(&self) {
        let agent = self.current_slot().take();
        if let Some(agent) = agent {
            agent.shutdown();
        }
    }
}

/// The `stop-chat-server` shutdown step: the agent stops before the vault closes, so a card on
/// screen at quit settles at once instead of holding the close.
pub fn stop_chat_server(service: Arc<AgentService>) -> StepFn {
    Arc::new(move |_, _| {
        let service = Arc::clone(&service);
        Box::pin(async move {
            service.quitting.store(true, Ordering::SeqCst);
            service.stop();
            Ok(())
        })
    })
}
