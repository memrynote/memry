//! Agent conversations: the `agent_conversation` sync type
//! (`AgentConversationSyncPayloadSchema`, `packages/contracts/src/sync-payloads.ts:699-711`;
//! chapter 13 §13.7.26), the record half of desktop's
//! `apps/desktop/src/main/agent/storage/conversation-store.ts`. Step 28
//! (#3545) builds the agent on these functions.
//!
//! The payload is Electron's `plainLocalPayload`
//! (`apps/desktop/src/main/sync/item-handlers/agent-conversation-handler.ts:38-56`):
//! `{vaultId, title, backend, backendModel, trustList, pinned, clock,
//! fieldClocks, createdAt, updatedAt, deletedAt}`, instants in epoch
//! milliseconds. `title` is stored sealed ([`crate::crypto::agent_payload`]),
//! so every write and every read of a sealed title needs the vault key
//! ([`AgentError::SealerUnavailable`] without one). The five
//! [`SYNCABLE_FIELDS`] merge field by field ([`merge`]).

pub mod merge;

use rusqlite::{Connection, params};
use serde_json::{Value, json};

use crate::api::errors::StorageError;
use crate::crypto::agent_envelope::AtRestKey;
use crate::crypto::agent_payload::seal_object;
use crate::domain::agent_queue::{self, Queue};
use crate::domain::agent_records::{AgentError, opened};
use crate::domain::desktop_records::{self, live};
use crate::domain::notes::{failed, insert_local, next_clock, object};
use crate::domain::saved_filters::mint_id;
use crate::domain::task_merge::next_field_clocks;
use crate::storage::repositories::Change;
use crate::storage::repositories::projectors::agent::set_sealed_pending;
use crate::storage::repositories::schema::Object;
use crate::sync::outbox;
use crate::sync::server_vault::RecordVault;

/// The sync type of a conversation record.
pub const ITEM_TYPE: &str = "agent_conversation";

/// `AGENT_CONVERSATION_SYNCABLE_FIELDS`
/// (`packages/sync-client/src/agent-conversation-fields.ts:1-7`).
pub const SYNCABLE_FIELDS: [&str; 5] = ["title", "backend", "backendModel", "trustList", "pinned"];

/// The keys `AgentConversationSyncPayloadSchema` does not mark `.nullable()`
/// (`packages/contracts/src/sync-payloads.ts:699-711`): a remote with `null`
/// in one is refused.
pub const NOT_NULL: [&str; 9] = [
    "vaultId",
    "title",
    "backend",
    "trustList",
    "pinned",
    "clock",
    "fieldClocks",
    "createdAt",
    "updatedAt",
];

/// One live conversation, its title opened. Instants are epoch milliseconds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Conversation {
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

#[derive(Debug, Clone, Copy)]
pub struct NewConversation<'a> {
    pub vault_id: &'a str,
    pub title: &'a str,
    pub backend: &'a str,
    pub backend_model: Option<&'a str>,
}

/// The fields an update changes; `None` keeps a field.
#[derive(Debug, Clone, Copy, Default)]
pub struct ConversationPatch<'a> {
    pub title: Option<&'a str>,
    pub backend: Option<&'a str>,
    pub backend_model: Option<Option<&'a str>>,
    pub trust_list: Option<&'a [String]>,
    pub pinned: Option<bool>,
}

/// Creates a conversation with an empty trust list, unpinned, queued under
/// [`Queue::Outbox`]. It states the [`RecordVault`] stamp of the vault whose
/// local id is `new.vault_id`.
pub fn create(
    conn: &Connection,
    key: &AtRestKey,
    new: &NewConversation<'_>,
    queue: Queue,
    device_id: &str,
    now_ms: i64,
) -> Result<Conversation, AgentError> {
    let conversation = Conversation {
        id: mint_id(),
        vault_id: RecordVault::read(conn, new.vault_id)?.stamp().to_owned(),
        title: new.title.to_owned(),
        backend: new.backend.to_owned(),
        backend_model: new.backend_model.map(str::to_owned),
        trust_list: Vec::new(),
        pinned: false,
        created_at: now_ms,
        updated_at: now_ms,
    };
    import(conn, key, &conversation, queue, device_id, now_ms)?;
    Ok(conversation)
}

/// Stores a conversation as given, with its id and times: [`create`], and a
/// conversation the agent kept in memory while the vault key was not readable.
pub fn import(
    conn: &Connection,
    key: &AtRestKey,
    conversation: &Conversation,
    queue: Queue,
    device_id: &str,
    now_ms: i64,
) -> Result<(), AgentError> {
    let mut payload = object(json!({
        "vaultId": conversation.vault_id,
        "title": conversation.title,
        "backend": conversation.backend,
        "backendModel": conversation.backend_model,
        "trustList": conversation.trust_list,
        "pinned": conversation.pinned,
        "clock": next_clock(&Object::new(), device_id)?,
        "fieldClocks": next_field_clocks(
            &Object::new(),
            &SYNCABLE_FIELDS,
            &SYNCABLE_FIELDS,
            device_id,
        )?,
        "createdAt": conversation.created_at,
        "updatedAt": conversation.updated_at,
        "deletedAt": null,
    }));
    seal_object(ITEM_TYPE, &mut payload, key)?;
    let id = &conversation.id;
    agent_queue::commit(
        conn,
        queue,
        &outbox::Change::upsert(ITEM_TYPE, id),
        now_ms,
        |tx| insert_local(tx, ITEM_TYPE, id, payload, now_ms),
    )?;
    Ok(())
}

/// Changes the patched fields of a live conversation, ticks its clock and
/// each changed field's clock, queued under [`Queue::Outbox`]. An empty patch
/// writes nothing.
pub fn update_fields(
    conn: &Connection,
    key: &AtRestKey,
    id: &str,
    patch: &ConversationPatch<'_>,
    queue: Queue,
    device_id: &str,
    now_ms: i64,
) -> Result<Conversation, AgentError> {
    let current = get(conn, key, id)?.ok_or_else(|| StorageError::NotFound {
        what: format!("no agent conversation {id}"),
    })?;
    let mut changed = Object::new();
    if let Some(title) = patch.title {
        changed.insert("title".to_owned(), json!(title));
    }
    if let Some(backend) = patch.backend {
        changed.insert("backend".to_owned(), json!(backend));
    }
    if let Some(model) = patch.backend_model {
        changed.insert("backendModel".to_owned(), json!(model));
    }
    if let Some(trust_list) = patch.trust_list {
        changed.insert("trustList".to_owned(), json!(trust_list));
    }
    if let Some(pinned) = patch.pinned {
        changed.insert("pinned".to_owned(), json!(pinned));
    }
    if changed.is_empty() {
        return Ok(current);
    }
    let touched: Vec<&str> = SYNCABLE_FIELDS
        .into_iter()
        .filter(|field| changed.contains_key(*field))
        .collect();
    seal_object(ITEM_TYPE, &mut changed, key)?;
    let change = outbox::Change::upsert(ITEM_TYPE, id);
    agent_queue::commit(conn, queue, &change, now_ms, |tx| {
        let stored = live(tx, ITEM_TYPE, id, "agent conversation")?;
        let mut changes: Vec<(&'static str, Change)> = SYNCABLE_FIELDS
            .into_iter()
            .filter_map(|field| Some((field, Change::Set(changed.get(field)?.clone()))))
            .collect();
        let field_clocks =
            next_field_clocks(stored.object(), &SYNCABLE_FIELDS, &touched, device_id)?;
        changes.push(("fieldClocks", Change::Set(field_clocks)));
        changes.push(("updatedAt", Change::set(now_ms)));
        // A sealed title replaces a sealed-pending one, and the title is the
        // only sealed key.
        if changed.contains_key("title") {
            set_sealed_pending(tx, ITEM_TYPE, id, false)?;
        }
        desktop_records::edit(tx, ITEM_TYPE, id, &stored, changes, device_id, now_ms).map(drop)
    })?;
    get(conn, key, id)?.ok_or_else(|| {
        AgentError::Storage(StorageError::Failed {
            what: format!("agent conversation {id} did not read back"),
        })
    })
}

/// Deletes a conversation, stating `deletedAt` as Electron's soft delete
/// does, and queues the delete under [`Queue::Outbox`]. `false` when there
/// was none. Its messages are their own records.
pub fn soft_delete(
    conn: &Connection,
    id: &str,
    queue: Queue,
    device_id: &str,
    now_ms: i64,
) -> Result<bool, StorageError> {
    if !is_live(conn, id)? {
        return Ok(false);
    }
    let change = outbox::Change::delete(ITEM_TYPE, id);
    agent_queue::commit(conn, queue, &change, now_ms, |tx| {
        let stored = live(tx, ITEM_TYPE, id, "agent conversation")?;
        let changes = vec![
            ("deletedAt", Change::set(now_ms)),
            ("updatedAt", Change::set(now_ms)),
        ];
        desktop_records::tombstone(tx, ITEM_TYPE, id, &stored, changes, device_id, now_ms)
    })?;
    Ok(true)
}

/// One live conversation by id. `updated_at` reflects the latest live message in the
/// conversation so follow-up turns advance its recency without dirtying sync clocks.
pub fn get(
    conn: &Connection,
    key: &AtRestKey,
    id: &str,
) -> Result<Option<Conversation>, AgentError> {
    if !is_live(conn, id)? {
        return Ok(None);
    }
    let Some(payload) = opened(conn, ITEM_TYPE, id, key)? else {
        return Ok(None);
    };
    let mut conversation = from_payload(id, &payload);
    conversation.updated_at = conversation.updated_at.max(latest_message_at(conn, id)?);
    Ok(Some(conversation))
}

/// Every live conversation of the vault whose local id is `vault_id`, most
/// recently active first (`listByVault`): every one once the vault is bound
/// ([`RecordVault::lists_every_record`]), else those stating its local id.
pub fn list(
    conn: &Connection,
    key: &AtRestKey,
    vault_id: &str,
) -> Result<Vec<Conversation>, AgentError> {
    let vault = RecordVault::read(conn, vault_id)?;
    let rows: Vec<(String, i64)> = {
        let mut statement = conn
            .prepare_cached(
                "SELECT c.id,
                        COALESCE(
                            (SELECT MAX(m.created_at) FROM agent_messages m
                             WHERE m.conversation_id = c.id AND m.deleted_at IS NULL),
                            0
                        ) AS latest_message_at
                 FROM agent_conversations c
                 WHERE (?3 OR c.vault_id IN (?1, ?2)) AND c.deleted_at IS NULL
                 ORDER BY MAX(COALESCE(c.updated_at, 0), latest_message_at) DESC, c.id",
            )
            .map_err(failed)?;
        statement
            .query_map(
                params![vault.stamp(), vault.local(), vault.lists_every_record()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(failed)?
            .collect::<Result<_, _>>()
            .map_err(failed)?
    };
    let mut conversations = Vec::with_capacity(rows.len());
    for (id, latest) in rows {
        if let Some(payload) = opened(conn, ITEM_TYPE, &id, key)? {
            let mut conversation = from_payload(&id, &payload);
            conversation.updated_at = conversation.updated_at.max(latest);
            conversations.push(conversation);
        }
    }
    Ok(conversations)
}

/// A live conversation without its sealed title, with its count of live messages: what a
/// process that holds no vault key reads (the command line's `agent conversations`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Summary {
    pub id: String,
    pub backend: String,
    pub backend_model: Option<String>,
    pub pinned: bool,
    pub message_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Every live conversation of this `data.db`, or only `id`, most recently updated first. Reads
/// the projection's plain columns only, so it needs no key.
pub fn summaries(conn: &Connection, id: Option<&str>) -> Result<Vec<Summary>, StorageError> {
    let mut statement = conn
        .prepare_cached(
            "SELECT c.id, c.backend, c.backend_model, c.pinned,
                    (SELECT COUNT(*) FROM agent_messages m
                     WHERE m.conversation_id = c.id AND m.deleted_at IS NULL),
                    c.created_at, c.updated_at
             FROM agent_conversations c
             WHERE c.deleted_at IS NULL AND (?1 IS NULL OR c.id = ?1)
             ORDER BY c.updated_at DESC, c.id",
        )
        .map_err(failed)?;
    statement
        .query_map(params![id], |row| {
            Ok(Summary {
                id: row.get(0)?,
                backend: row.get(1)?,
                backend_model: row.get(2)?,
                pinned: row.get(3)?,
                message_count: row.get(4)?,
                created_at: row.get::<_, Option<i64>>(5)?.unwrap_or(0),
                updated_at: row.get::<_, Option<i64>>(6)?.unwrap_or(0),
            })
        })
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

fn is_live(conn: &Connection, id: &str) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT COUNT(*) FROM agent_conversations WHERE id = ?1 AND deleted_at IS NULL",
        params![id],
        |row| row.get::<_, i64>(0),
    )
    .map(|count| count > 0)
    .map_err(failed)
}

fn latest_message_at(conn: &Connection, conversation_id: &str) -> Result<i64, StorageError> {
    conn.query_row(
        "SELECT COALESCE(MAX(created_at), 0) FROM agent_messages
         WHERE conversation_id = ?1 AND deleted_at IS NULL",
        params![conversation_id],
        |row| row.get(0),
    )
    .map_err(failed)
}

fn from_payload(id: &str, payload: &Object) -> Conversation {
    let text = |key: &str| payload.get(key).and_then(Value::as_str).map(str::to_owned);
    let number = |key: &str| payload.get(key).and_then(Value::as_i64).unwrap_or(0);
    Conversation {
        id: id.to_owned(),
        vault_id: text("vaultId").unwrap_or_default(),
        title: text("title").unwrap_or_default(),
        backend: text("backend").unwrap_or_default(),
        backend_model: text("backendModel"),
        trust_list: payload
            .get("trustList")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default(),
        pinned: payload
            .get("pinned")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        created_at: number("createdAt"),
        updated_at: number("updatedAt"),
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod apply_tests;
