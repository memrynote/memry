//! A vault's standing tool approvals, the port of Electron's `agent/settings.ts`
//! (`getAlwaysAllowedTools`, `grantAlwaysAllowedTool`, `revokeAlwaysAllowedTool`). They live in
//! the app config under `agent.alwaysAllowedTools[vaultUuid]`, never synced, and outlive the chat
//! that granted them, which is why Settings lists them and revokes them. The gate reads them at
//! every write call, so a revoke holds from the next call on.

use std::sync::Mutex;

use crate::agent::store::{AgentError, AgentStore, Conversation, ConversationPatch};
use crate::registry::{AppConfig, ConfigError};

/// The tools carrying a standing approval in `vault_uuid`.
pub fn vault_trust_list(config: &AppConfig, vault_uuid: &str) -> Vec<String> {
    config
        .agent()
        .always_allowed_tools
        .remove(vault_uuid)
        .unwrap_or_default()
}

/// Grants `add`, then revokes `remove`, as the `agent:editTrustList` vault branch does
/// (`agent-handlers.ts:283-289`). Returns the list as written.
pub fn edit_vault_trust_list(
    config: &AppConfig,
    vault_uuid: &str,
    add: &[String],
    remove: &[String],
) -> Result<Vec<String>, ConfigError> {
    config.edit_always_allowed_tools(vault_uuid, |tools| {
        for tool in add {
            if !tools.contains(tool) {
                tools.push(tool.clone());
            }
        }
        tools.retain(|tool| !remove.contains(tool));
    })
}

/// Adds `add`, then removes `remove`, from a conversation's trust list, as the
/// `agent:editTrustList` conversation branch does (`agent-handlers.ts:294-299`, over
/// `addToTrustList` / `removeFromTrustList`). A tool already listed is not added twice, and an
/// edit that changes nothing writes nothing. Returns the conversation as written; `None` when it
/// is gone.
///
/// The read and the write hold one lock, so a gate grant and a chat edit landing together both
/// stay in the list (Electron gets this from its single thread).
pub fn edit_conversation_trust_list(
    store: &AgentStore,
    conversation_id: &str,
    add: &[String],
    remove: &[String],
) -> Result<Option<Conversation>, AgentError> {
    static EDITS: Mutex<()> = Mutex::new(());
    let _edit = EDITS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let records = store.records();
    let Some(conversation) = records.conversation(conversation_id)? else {
        return Ok(None);
    };
    let mut trust_list = conversation.trust_list.clone();
    for tool in add {
        if !trust_list.contains(tool) {
            trust_list.push(tool.clone());
        }
    }
    trust_list.retain(|tool| !remove.contains(tool));
    if trust_list == conversation.trust_list {
        return Ok(Some(conversation));
    }
    let patch = ConversationPatch {
        trust_list: Some(&trust_list),
        ..ConversationPatch::default()
    };
    records
        .update_conversation(conversation_id, &patch)
        .map(Some)
}
