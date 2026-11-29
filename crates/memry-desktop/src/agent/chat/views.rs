//! The conversation and message rows as the renderer reads them: the fields of
//! `ConversationSchema` and `MessageSchema` (`ipc-agent.ts:489,519`) that the store holds. The
//! sync clocks stay in Rust.

use serde::Serialize;
use serde_json::Value;

use crate::agent::store::{Conversation, Message};

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ConversationView {
    pub id: String,
    pub vault_id: String,
    pub title: String,
    pub backend: String,
    pub backend_model: Option<String>,
    pub trust_list: Vec<String>,
    pub pinned: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

impl From<Conversation> for ConversationView {
    fn from(c: Conversation) -> Self {
        Self {
            id: c.id,
            vault_id: c.vault_id,
            title: c.title,
            backend: c.backend,
            backend_model: c.backend_model,
            trust_list: c.trust_list,
            pinned: c.pinned,
            created_at: c.created_at,
            updated_at: c.updated_at,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MessageView {
    pub id: String,
    pub conversation_id: String,
    pub role: String,
    /// `MessageContentSchema`: `{ role, data }`.
    pub content: Value,
    pub tool_call_id: Option<String>,
    pub attachments: Value,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
}

impl From<Message> for MessageView {
    fn from(m: Message) -> Self {
        Self {
            id: m.id,
            conversation_id: m.conversation_id,
            role: m.role,
            content: m.content,
            tool_call_id: m.tool_call_id,
            attachments: m.attachments,
            status: m.status,
            created_at: m.created_at,
            updated_at: m.updated_at,
        }
    }
}
