//! The agent events (Step 28, #3545): Electron's `agent:event` broadcast and
//! `agent:conversations-changed`. Every window hears them, so they carry ids and small hints
//! only: a window fetches the message (`agent_get_message`), the conversation
//! (`agent_get_conversation`) or the card's arguments (`agent_get_tool_call`) it shows. The
//! deltas and tool calls of a turn, which carry text, arguments and results, go only to the
//! windows that show the conversation, over the channel of `agent_set_stream_target`.

use memry_desktop::agent::chat::TurnOutcome;
use memry_desktop::agent::runtime::AgentEvent;
use serde::{Deserialize, Serialize};

/// The approval cards: `tool_call_pending_approval` and the `tool_call_failed` of a card nobody
/// answered.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
pub struct AgentEventEmittedEvent(pub AgentEvent);

/// `message_upserted`: the message was appended or rewritten.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct AgentMessageUpsertedEvent {
    pub conversation_id: String,
    pub message_id: String,
}

/// `conversation_updated`: the conversation's row changed during a turn (backend, title).
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct AgentConversationUpdatedEvent {
    pub conversation_id: String,
}

/// `agent:conversations-changed`: a conversation was created or its trust list rewritten.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct AgentConversationsChangedEvent {
    pub conversation_id: String,
}

/// `turn_completed`, `turn_cancelled` and `turn_error`. `message` only for an error.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct AgentTurnEndedEvent {
    pub conversation_id: String,
    pub turn_id: String,
    pub outcome: TurnOutcome,
    pub message: Option<String>,
}

/// A tool of the agent asks this window on `channel` (`agent_mcp:get_current_note`,
/// `agent_mcp:insert_at_cursor`, ...): the window fetches the payload with
/// `agent_mcp_get_request` and answers with `agent_mcp_respond`. Sent to the asked window only.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct AgentMcpRequestedEvent {
    pub request_id: String,
    pub channel: String,
}
