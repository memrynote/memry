//! Agent Chat turns (Step 28, #3545): the port of Electron's `ipc/agent-handlers.ts` send and
//! stop paths and `runtime/turn.ts`. A turn appends the user message, runs a [`ChatBackend`] with
//! the turn's write grant, streams its deltas and tool calls to the windows that show the
//! conversation, and finalises the assistant message. Every window learns of a record change
//! through a [`ChatNotice`] that carries ids only; nothing here logs a message, a tool argument
//! or a tool result.

mod attachments;
mod coalesce;
mod compaction;
mod prompt;
mod sources;
mod stream;
mod structured;
mod title;
mod turn;
mod views;

use std::pin::Pin;
use std::sync::Arc;

use futures_util::Stream;
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

pub use attachments::{AttachmentInput, snapshot_attachments};
pub use prompt::MessageAttachment;
pub(crate) use sources::decorate_tool_result;
pub use stream::{StreamSink, StreamTargets};
pub use structured::{MAX_REPLY_BYTES, ONESHOT_TIMEOUT, complete_structured};
pub use turn::{TurnInput, run_turn};
pub use views::{ConversationView, MessageView};

pub use crate::ai::local_agent::BackendEvent;

/// `DEFAULT_CONVERSATION_TITLE` (`turn.ts:45`): the title a conversation is created with, which
/// its first turn replaces.
pub const DEFAULT_CONVERSATION_TITLE: &str = "New conversation";

/// `AgentBackendIdSchema`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum AgentBackendId {
    ClaudeCli,
    CodexCli,
    AntigravityCli,
    LocalOpenaiCompatible,
}

impl AgentBackendId {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ClaudeCli => "claude_cli",
            Self::CodexCli => "codex_cli",
            Self::AntigravityCli => "antigravity_cli",
            Self::LocalOpenaiCompatible => "local_openai_compatible",
        }
    }

    /// `AGENT_BACKEND_CAPABILITIES`: only the CLIs reach the computer and the web.
    fn has_computer_and_web(self) -> bool {
        self != Self::LocalOpenaiCompatible
    }
}

/// `AgentBackendOptionsSchema`: the backend and the knobs of the one chosen. The backend reads
/// the knobs that are its own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentBackendOptions {
    pub backend: AgentBackendId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub claude_effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub reasoning_effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub tools_enabled: Option<bool>,
}

impl AgentBackendOptions {
    /// The schema's default: Claude Code at `DEFAULT_CLAUDE_EFFORT`.
    pub fn default_backend() -> Self {
        Self {
            backend: AgentBackendId::ClaudeCli,
            model: None,
            claude_effort: Some("xhigh".to_owned()),
            reasoning_effort: None,
            tools_enabled: None,
        }
    }
}

/// `AgentAccessModeSchema`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum AgentAccessMode {
    #[default]
    VaultOnly,
    ComputerAccess,
}

/// `AgentTurnPermissionsSchema`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentTurnPermissions {
    #[serde(default)]
    #[specta(optional)]
    pub access_mode: AgentAccessMode,
    #[serde(default)]
    #[specta(optional)]
    pub web_search_enabled: bool,
}

impl AgentTurnPermissions {
    /// `effectiveTurnPermissions`: the saved permissions, capped by what the backend delivers.
    pub fn effective(self, backend: AgentBackendId) -> Self {
        let reach = backend.has_computer_and_web();
        Self {
            access_mode: if reach {
                self.access_mode
            } else {
                AgentAccessMode::VaultOnly
            },
            web_search_enabled: reach && self.web_search_enabled,
        }
    }
}

/// The events a backend streams for one run, ending when the run ends.
pub type BackendEvents = Pin<Box<dyn Stream<Item = BackendEvent> + Send>>;

/// One chat run (`runTurn` input of `backends/types.ts`).
pub struct BackendRun {
    pub prompt: String,
    /// The open vault's id; a CLI runs in that vault's agent folder.
    pub vault_id: String,
    pub conversation_id: String,
    pub window_id: String,
    /// The turn's write capability (`X-Memry-Turn`, `MEMRY_AGENT_TURN`).
    pub write_grant: String,
    pub options: AgentBackendOptions,
    pub permissions: AgentTurnPermissions,
    /// Cancelled by stop, vault close and quit; the run ends its stream when it fires.
    pub cancel: CancellationToken,
}

/// A run outside a turn: `generateTitle` and `summarize` (`backends/types.ts:43-44`). It gets
/// no vault tools, no write grant and the default permissions, so it can only answer.
pub struct OneShotRun {
    pub prompt: String,
    /// The open vault's id; a CLI runs in that vault's agent folder.
    pub vault_id: String,
    /// The backend and the model and effort of the turn that asked.
    pub options: AgentBackendOptions,
    /// Cancelled by stop, vault close and quit; the run ends its stream when it fires.
    pub cancel: CancellationToken,
}

/// A chat backend: a CLI or the local engine. A failure to start is the error text the turn
/// shows; a failure while running is a [`BackendEvent::Error`].
#[async_trait::async_trait]
pub trait ChatBackend: Send + Sync {
    /// `turnHasTools`: false when the backend sends no tool schemas on a turn with `options`,
    /// so the prompt drops its tool sections. A CLI always sends them.
    async fn turn_has_tools(&self, _options: &AgentBackendOptions) -> bool {
        true
    }

    async fn run_turn(&self, run: BackendRun) -> Result<BackendEvents, String>;

    /// A [`OneShotRun`]. A backend without one fails it, and its callers fall back as they
    /// do for a backend that is not installed.
    async fn run_oneshot(&self, _run: OneShotRun) -> Result<BackendEvents, String> {
        Err("this agent backend has no one-shot run".to_owned())
    }
}

/// The backends by id (`AgentBackendRegistry`). `None` for a backend this build cannot run.
pub trait ChatBackends: Send + Sync {
    fn get(&self, backend: AgentBackendId) -> Option<Arc<dyn ChatBackend>>;

    /// Called when a turn fails because the CLI rejected the requested model, so the backend
    /// drops any cached model list for `backend`.
    fn on_model_rejected(&self, _backend: AgentBackendId) {}
}

/// How a turn ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum TurnOutcome {
    Completed,
    Cancelled,
    Error,
}

/// A change every window hears of. Ids only: a window fetches the record it needs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChatNotice {
    /// `message_upserted`.
    MessageUpserted {
        conversation_id: String,
        message_id: String,
    },
    /// `conversation_updated`.
    ConversationUpdated { conversation_id: String },
    /// `agent:conversations-changed`: a conversation was created or its row rewritten.
    ConversationsChanged { conversation_id: String },
    /// `turn_completed`, `turn_cancelled` and `turn_error`; `message` only for an error.
    TurnEnded {
        conversation_id: String,
        turn_id: String,
        outcome: TurnOutcome,
        message: Option<String>,
    },
}

/// The per-token and turn-scoped events, for the windows that show the conversation only
/// (`AgentEventSchema`'s deltas and tool calls). They carry text, arguments and results.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum StreamEvent {
    AssistantTextDelta {
        conversation_id: String,
        message_id: String,
        text: String,
    },
    AssistantReasoningDelta {
        conversation_id: String,
        message_id: String,
        text: String,
    },
    ToolCallStarted {
        conversation_id: String,
        tool_call_id: String,
        name: String,
        args: serde_json::Value,
    },
    ToolCallCompleted {
        conversation_id: String,
        tool_call_id: String,
        result: serde_json::Value,
    },
    ToolCallFailed {
        conversation_id: String,
        tool_call_id: String,
        error: crate::agent::runtime::AgentEventError,
    },
}

impl StreamEvent {
    pub fn conversation_id(&self) -> &str {
        match self {
            Self::AssistantTextDelta {
                conversation_id, ..
            }
            | Self::AssistantReasoningDelta {
                conversation_id, ..
            }
            | Self::ToolCallStarted {
                conversation_id, ..
            }
            | Self::ToolCallCompleted {
                conversation_id, ..
            }
            | Self::ToolCallFailed {
                conversation_id, ..
            } => conversation_id,
        }
    }
}

/// Where a turn reports: [`ChatNotice`]s to every window, [`StreamEvent`]s to the windows that
/// show the conversation.
pub trait ChatSink: Send + Sync {
    fn notice(&self, notice: ChatNotice);
    fn stream(&self, event: StreamEvent);
}
