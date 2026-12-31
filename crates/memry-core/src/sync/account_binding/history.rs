//! Evidence owned by the folder, not its registry entry.
use rusqlite::Connection;

use super::{
    OFFLINE_CLOCK_DEVICE_ID, StorageError, failed, has_foreign_history, read_meta, write_meta,
};
use crate::storage::import::IMPORT_MARKER_KEY;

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

pub(super) fn missing_owner(
    conn: &Connection,
    bound: bool,
    devices: &[String],
) -> Result<bool, StorageError> {
    // Registration can precede the first push. A matching server ID cannot
    // claim an unattempted private queue, even without cursor history.
    if bound && !no_pending_work(conn)? {
        // Electron ticks the registered device; subsequent local edits tick
        // its key-derived ID. Neither can establish ownership outside an import.
        // Never-signed-in creates carry only the reserved _offline clock.
        let own = if read_meta(conn, IMPORT_MARKER_KEY)?.is_some() {
            devices
        } else {
            &[]
        };
        if has_foreign_history(conn, own)? {
            return Ok(true);
        }
        let legacy_records: bool = conn
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM outbox)
             AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.op = 'crdt-update'
               OR NOT EXISTS (SELECT 1 FROM sync_items s, json_each(s.clock) c
                 WHERE s.item_type = o.item_type AND s.item_id = o.item_id
                   AND json_valid(s.clock) AND c.value > 0
                   AND (c.key = ?1 OR c.key IN (SELECT value FROM json_each(?2)))))",
                rusqlite::params![OFFLINE_CLOCK_DEVICE_ID, serde_json::json!(own).to_string()],
                |r| r.get(0),
            )
            .map_err(failed)?;
        if !legacy_records {
            return Ok(true);
        }
    }
    // Legacy mobile Cloud databases have neither a desktop UUID nor a server
    // binding. A private attachment always writes a server ID and guard.
    if !bound && crate::storage::vault_identity::read(conn)?.is_none() {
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

pub(super) fn prior_sync(conn: &Connection) -> Result<bool, StorageError> {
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
         OR EXISTS (SELECT 1 FROM sync_tombstone_clocks)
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
        [], |row| row.get(0)).map_err(failed)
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
