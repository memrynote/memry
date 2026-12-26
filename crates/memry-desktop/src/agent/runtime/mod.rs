//! The agent runtime (Step 28, #3545), the port of Electron's `agent/runtime`: the write gate
//! (turn grants, the gate order, the approval map), the turn locks, the vault's standing
//! approvals and the per-vault agent the app builds on first use.

mod approvals;
mod disclosure;
mod gate;
mod grants;
mod host;
mod preferences;
mod service;
mod trust;
mod turns;
mod write_gate;

pub use approvals::{
    APPROVAL_ABANDONED_CODE, APPROVAL_ABANDONED_MESSAGE, APPROVAL_EXPIRED_CODE,
    APPROVAL_EXPIRED_MESSAGE, APPROVAL_TIMEOUT, AlwaysAllowScope, ApproveToolDecision,
    PendingApproval,
};
pub use disclosure::{DisclosureState, accept_disclosure, disclosure_state};
pub use gate::{
    Gate, GateInput, IN_PAGE_REVIEW_TOOLS, PreviewKind, ReviewTarget, ToolApprovalMode,
    asks_every_time, classified_desktop_writes, decide_tool_gate, deletes_canvas_elements,
    is_in_page_review_tool, preview_kind_for_call, preview_kind_for_tool, previewed_tools,
    review_target_for_tool, standing_approval_covers,
};
pub use grants::{TurnGrant, TurnGrants};
pub use host::{AgentEvent, AgentEventError, AgentEvents, HostParts, TrackEvent, VaultGateHost};
pub use preferences::{
    AgentPreferences, AgentPreferencesUpdate, agent_preferences, set_agent_preferences,
};
pub use service::{AgentFactory, AgentService, ToolCall, VaultAgent, stop_chat_server};
pub use trust::{edit_conversation_trust_list, edit_vault_trust_list, vault_trust_list};
pub use turns::{KillBackend, TrackedBackend, Turn, TurnError};
pub use write_gate::{
    AgentWriteGate, ApprovalLabel, CANCELLED, DENIED, GateHost, NO_TURN, UNKNOWN_CONVERSATION,
};
