//! State writes on one capture (spec 006 IB022-IB024): viewed, snooze,
//! archive, delete, filed, tags. Clears are explicit `null`s, which is what
//! desktop's unsnooze, unarchive and unfile push.

use rusqlite::{Connection, params};
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::notes::{failed, iso};
use crate::storage::repositories::Change;
use crate::storage::{nested_tx, tag_folds};
use crate::sync::outbox::{self, Durable};

use super::write::{edit, edit_in, read_back, require_live};
use super::{ITEM_TYPE, InboxItem, attachments, queries};

/// `handleMarkViewed`.
pub fn mark_viewed(
    conn: &Connection,
    item_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<InboxItem>, StorageError> {
    edit(
        conn,
        item_id,
        vec![("viewedAt", Change::set(iso(now_ms)?))],
        device_id,
        now_ms,
    )
}

/// `snoozeItem`: a future instant, never on a filed capture.
pub fn snooze(
    conn: &Connection,
    item_id: &str,
    until_ms: i64,
    reason: Option<&str>,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<InboxItem>, StorageError> {
    if until_ms <= now_ms {
        return Err(StorageError::Invalid {
            what: "Snooze time must be in the future".to_owned(),
        });
    }
    let item = require_live(conn, item_id)?;
    if item.filed_at.is_some() {
        return Err(StorageError::Invalid {
            what: "Cannot snooze a filed item".to_owned(),
        });
    }
    let reason = reason
        .filter(|r| !r.is_empty())
        .map_or(Value::Null, Value::from);
    edit(
        conn,
        item_id,
        vec![
            ("snoozedUntil", Change::set(iso(until_ms)?)),
            ("snoozeReason", Change::Set(reason)),
        ],
        device_id,
        now_ms,
    )
}

/// `unsnoozeItem`: explicit `null`s, so a peer clears too.
pub fn unsnooze(
    conn: &Connection,
    item_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<InboxItem>, StorageError> {
    let item = require_live(conn, item_id)?;
    if item.snoozed_until.is_none() {
        return Err(StorageError::Invalid {
            what: "Item is not snoozed".to_owned(),
        });
    }
    edit(
        conn,
        item_id,
        clear(&["snoozedUntil", "snoozeReason"]),
        device_id,
        now_ms,
    )
}

/// The snooze scheduler's pass (`processDueItems`): every due snooze cleared
/// and pushed, in one transaction, so a failure or a close mid-pass leaves
/// every snooze in place for the next pass. Returns the captures that came
/// back.
pub fn resurface_due(
    conn: &Connection,
    device_id: &str,
    now_ms: i64,
) -> Result<Vec<InboxItem>, StorageError> {
    if !queries::has_due_snoozed(conn, now_ms)? {
        return Ok(Vec::new());
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let due = queries::due_snoozed(&tx, now_ms)?;
    let mut back = Vec::with_capacity(due.len());
    for item in due {
        let changes = clear(&["snoozedUntil", "snoozeReason"]);
        edit_in(&tx, &item.id, changes, device_id, now_ms)?;
        outbox::enqueue(&tx, &outbox::Change::upsert(ITEM_TYPE, &item.id), now_ms)?;
        back.push(read_back(&tx, &item.id)?);
    }
    tx.commit().map_err(failed)?;
    Ok(back)
}

fn clear(keys: &[&'static str]) -> Vec<(&'static str, Change)> {
    keys.iter()
        .map(|key| (*key, Change::Set(Value::Null)))
        .collect()
}

/// `handleArchive`.
pub fn archive(
    conn: &Connection,
    item_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<InboxItem>, StorageError> {
    require_live(conn, item_id)?;
    edit(
        conn,
        item_id,
        vec![("archivedAt", Change::set(iso(now_ms)?))],
        device_id,
        now_ms,
    )
}

/// `handleUnarchive` / `handleUndoArchive`.
pub fn unarchive(
    conn: &Connection,
    item_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<InboxItem>, StorageError> {
    let item = require_live(conn, item_id)?;
    if item.archived_at.is_none() {
        return Err(StorageError::Invalid {
            what: "Item is not archived".to_owned(),
        });
    }
    edit(conn, item_id, clear(&["archivedAt"]), device_id, now_ms)
}

/// `handleDeletePermanent`: a tombstone (desktop's delete push), the local
/// tags, and the upload bookkeeping of [`attachments::forget_deleted`]. The
/// shell removes `attachments/inbox/{id}/`.
pub fn delete_permanent(
    conn: &Connection,
    item_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<()>, StorageError> {
    let item = require_live(conn, item_id)?;
    outbox::commit(
        conn,
        &outbox::Change::delete(ITEM_TYPE, item_id),
        now_ms,
        |tx| {
            // The ticked clock first, while the row is live; then the tombstone on
            // the record and its projection.
            edit_in(tx, item_id, Vec::new(), device_id, now_ms)?;
            tx.execute(
                "UPDATE sync_items SET deleted_at = ?3, updated_at = ?3
              WHERE item_type = ?1 AND item_id = ?2",
                params![ITEM_TYPE, item_id, now_ms],
            )
            .map_err(failed)?;
            tx.execute(
                "UPDATE inbox_items SET deleted_at = ?2 WHERE id = ?1",
                params![item_id, now_ms],
            )
            .map_err(failed)?;
            tx.execute(
                "DELETE FROM inbox_item_tags WHERE item_id = ?1",
                params![item_id],
            )
            .map_err(failed)?;
            attachments::forget_deleted(tx, &item, now_ms)
        },
    )
}

/// `markItemAsFiled`: filed, any snooze cleared, and no upload left pending
/// (a filed capture's file belongs to its note).
pub fn mark_filed(
    conn: &Connection,
    item_id: &str,
    filed_to: &str,
    filed_action: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<InboxItem>, StorageError> {
    let at = iso(now_ms)?;
    let changes = vec![
        ("filedAt", Change::set(at)),
        ("filedTo", Change::set(filed_to)),
        ("filedAction", Change::set(filed_action)),
        ("snoozedUntil", Change::Set(Value::Null)),
        ("snoozeReason", Change::Set(Value::Null)),
    ];
    outbox::commit(
        conn,
        &outbox::Change::upsert(ITEM_TYPE, item_id),
        now_ms,
        |tx| {
            edit_in(tx, item_id, changes, device_id, now_ms)?;
            attachments::clear_pending(tx, item_id)?;
            read_back(tx, item_id)
        },
    )
}

/// `handleUndoFile`.
pub fn undo_file(
    conn: &Connection,
    item_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<InboxItem>, StorageError> {
    let item = require_live(conn, item_id)?;
    if item.filed_at.is_none() {
        return Err(StorageError::Invalid {
            what: "Item is not filed".to_owned(),
        });
    }
    edit(
        conn,
        item_id,
        clear(&["filedAt", "filedTo", "filedAction"]),
        device_id,
        now_ms,
    )
}

pub(crate) fn insert_tag(
    tx: &Connection,
    item_id: &str,
    tag: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    let tag = tag.trim();
    if tag.is_empty() {
        return Ok(());
    }
    // The primary key's `NOCASE` folds ASCII only; `tag_fold` is tag identity.
    tx.execute(
        "INSERT OR IGNORE INTO inbox_item_tags (item_id, tag, created_at)
         SELECT ?1, ?2, ?3 WHERE NOT EXISTS (SELECT 1 FROM inbox_item_tags
          WHERE item_id = ?1 AND tag_fold(tag) = tag_fold(?2))",
        params![item_id, tag, now_ms],
    )
    .map_err(failed)?;
    tag_folds::settle_one(tx, tag_folds::SOURCE_INBOX, item_id, tag)?;
    Ok(())
}

/// `handleAddTag`: device-local, no push (tags never sync).
pub fn add_tag(
    conn: &Connection,
    item_id: &str,
    tag: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    require_live(conn, item_id)?;
    insert_tag(conn, item_id, tag, now_ms)
}

/// `handleRemoveTag`.
pub fn remove_tag(conn: &Connection, item_id: &str, tag: &str) -> Result<(), StorageError> {
    conn.execute(
        "DELETE FROM inbox_item_tags WHERE item_id = ?1 AND tag_fold(tag) = tag_fold(?2)",
        params![item_id, tag],
    )
    .map_err(failed)?;
    Ok(())
}
