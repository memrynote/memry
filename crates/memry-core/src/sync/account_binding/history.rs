//! Evidence owned by the folder, not its registry entry.
use rusqlite::Connection;

use super::{StorageError, failed, read_meta, write_meta};

pub(crate) fn no_pending_work(conn: &Connection) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT NOT EXISTS (SELECT 1 FROM outbox)
         AND NOT EXISTS (SELECT 1 FROM note_attachment_uploads)
         AND NOT EXISTS (SELECT 1 FROM attachment_upload_queue)
         AND NOT EXISTS (SELECT 1 FROM inbox_attachment_uploads)
         AND NOT EXISTS (SELECT 1 FROM inbox_attachment_releases)
         AND NOT EXISTS (SELECT 1 FROM deleted_asset_releases)",
        [],
        |row| row.get(0),
    )
    .map_err(failed)
}

pub(super) fn missing_owner(conn: &Connection) -> Result<bool, StorageError> {
    // Legacy mobile Cloud databases have neither a desktop UUID nor a server
    // binding. A private attachment always writes a server ID and guard.
    if crate::storage::vault_identity::read(conn)?.is_none() {
        return conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM meta WHERE key GLOB 'sync.private-*')",
                [],
                |r| r.get(0),
            )
            .map_err(failed);
    }
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sync_cursors)
         OR EXISTS (SELECT 1 FROM sync_history)
         OR EXISTS (SELECT 1 FROM meta WHERE key GLOB 'first_sync.*' OR key GLOB 'sync.private-*')
         OR EXISTS (SELECT 1 FROM sync_items WHERE server_cursor IS NOT NULL OR signer_device_id IS NOT NULL)
         OR EXISTS (SELECT 1 FROM note_body_sync)
         OR EXISTS (SELECT 1 FROM yjs_updates WHERE doc_id NOT GLOB 'local.*')
         OR EXISTS (SELECT 1 FROM yjs_snapshots WHERE server_revision IS NOT NULL)
         OR EXISTS (SELECT 1 FROM outbox WHERE attempt_count <> 0 OR last_error IS NOT NULL)
         OR EXISTS (SELECT 1 FROM attachments WHERE manifest IS NOT NULL OR downloaded_at IS NOT NULL)
         OR EXISTS (SELECT 1 FROM attachment_upload_queue WHERE attempts <> 0)
         OR EXISTS (SELECT 1 FROM sync_refused_items)
         OR EXISTS (SELECT 1 FROM sync_quarantine)",
        [], |row|row.get(0)).map_err(failed)
}

// A local delete leaves its own clock behind, even after a later local re-create
// supersedes the delete in the outbox. Require both the record and its queued write.
pub(super) fn prior_sync(conn: &Connection, device: &str) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sync_cursors)
         OR EXISTS (SELECT 1 FROM sync_history)
         OR EXISTS (SELECT 1 FROM meta WHERE key GLOB 'first_sync.*' OR key GLOB 'policy.*'
                    OR (key GLOB 'sync.*' AND key NOT GLOB 'sync.fresh_body:*')
                    OR key IN ('vault.crypto.verifier.v1', 'schema.account_id')
                    OR (key='vault.origin.v1' AND value <> 'native'))
         OR EXISTS (SELECT 1 FROM sync_items WHERE server_cursor IS NOT NULL
                    OR signer_device_id IS NOT NULL OR payload_state <> 'full'
                    OR (clock IS NOT NULL AND CASE WHEN json_valid(clock) THEN json_type(clock) <> 'object' ELSE 1 END))
         OR EXISTS (
             SELECT 1 FROM sync_tombstone_clocks t WHERE NOT EXISTS (
                 SELECT 1 FROM sync_items s JOIN outbox o USING(item_type, item_id),
                     json_each(CASE WHEN json_valid(t.clock) THEN t.clock END) d,
                     json_each(s.clock) c
                 WHERE s.item_type = t.item_type AND s.item_id = t.item_id
                   AND o.payload IS NULL AND d.key = ?1 AND c.key = ?1
                   AND d.type = 'integer' AND c.type = 'integer'
                   AND d.value BETWEEN 1 AND ?2 AND c.value BETWEEN d.value AND ?2
                   AND t.clock = json_object(?1, d.value) AND s.clock = json_object(?1, c.value)
                   AND ((s.deleted_at IS NOT NULL AND o.op = 'delete' AND c.value = d.value)
                     OR (s.deleted_at IS NULL AND o.op IN ('create','upsert') AND c.value > d.value))))
         OR EXISTS (SELECT 1 FROM note_body_sync)
         OR EXISTS (SELECT 1 FROM yjs_updates WHERE doc_id NOT GLOB 'local.*')
         OR EXISTS (SELECT 1 FROM yjs_snapshots WHERE server_revision IS NOT NULL OR doc_id NOT GLOB 'local.*')
         OR EXISTS (SELECT 1 FROM outbox WHERE attempt_count <> 0 OR last_error IS NOT NULL)
         OR EXISTS (SELECT 1 FROM attachments WHERE manifest IS NOT NULL OR downloaded_at IS NOT NULL)
         OR EXISTS (SELECT 1 FROM attachment_upload_queue WHERE attempts <> 0)
         OR EXISTS (SELECT 1 FROM deleted_asset_releases)
         OR EXISTS (SELECT 1 FROM inbox_attachment_releases)
         OR EXISTS (SELECT 1 FROM attachment_download_failures)
         OR EXISTS (SELECT 1 FROM sync_refused_items)
         OR EXISTS (SELECT 1 FROM sync_quarantine)",
        rusqlite::params![device, i64::try_from(crate::sync::clock::MAX_TICK).expect("53-bit tick")], |row| row.get(0)).map_err(failed)
}

pub(crate) const ACK: &str = "sync.private-ack.v1:";

pub(crate) fn record_accepted(
    conn: &Connection,
    items: &[serde_json::Value],
    accepted: &[String],
) -> Result<(), StorageError> {
    if read_meta(conn, super::PRIVATE)?.is_none() {
        return Ok(());
    }
    for item in items {
        let (Some(id), Some(kind), Some(clock)) = (
            item["id"].as_str(),
            item["type"].as_str(),
            item.get("clock"),
        ) else {
            continue;
        };
        if accepted.iter().any(|key| key == id) {
            write_meta(conn, &format!("{ACK}{kind}:{id}"), &clock.to_string())?;
        }
    }
    Ok(())
}
