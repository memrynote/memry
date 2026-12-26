//! Durable republish markers armed when a vault is rebound to a new account
//! key (`agent_records::rebind_verifier`, Electron's `BODY_REPUBLISH_PENDING`).
//!
//! A sync reset deletes the server copies encrypted under the old key. While
//! [`META_BODY_REPUBLISH_PENDING`] is set:
//!
//! - [`crate::sync::push::PushCoordinator`] pushes the full CRDT body snapshot
//!   of every non-delete `note` and `journal` record before `POST /sync/push`,
//!   so an edit pushed before the manifest check never lands on the server
//!   without its body.
//! - [`crate::sync::hardening::manifest::ManifestCheck`] skips its in-session
//!   30-minute throttle and lists the full manifest from cursor 0.
//!
//! When the manifest check queues a missing `note` or `journal` as `create`, it
//! records [`mark_doc`] in the same transaction. That per-document mark
//! survives a crash or restart after [`META_BODY_REPUBLISH_PENDING`] is
//! cleared, so the push wave still pushes the document's full body snapshot
//! before its `create` record reaches `POST /sync/push`.

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;
use crate::sync::first_sync_store::{read_meta, write_meta};

/// `'1'` from the moment this vault is rebound to a different account key until
/// a complete manifest check has queued every record the server lacks.
pub const META_BODY_REPUBLISH_PENDING: &str = "sync.body_republish_pending";

/// Per-document prefix for a note or journal whose body snapshot must go up
/// before its queued record reaches `POST /sync/push`.
const DOC_PREFIX: &str = "sync.body_republish:";

/// Whether `item_type` has a CRDT body stored separately from its record.
pub fn is_body_item(item_type: &str) -> bool {
    matches!(item_type, "note" | "journal")
}

/// Arms vault-wide body republishing inside the caller's transaction.
pub fn arm_all(conn: &Connection) -> Result<(), StorageError> {
    write_meta(conn, META_BODY_REPUBLISH_PENDING, "1")
}

/// Whether vault-wide body republishing is armed.
pub fn is_pending(conn: &Connection) -> Result<bool, StorageError> {
    Ok(read_meta(conn, META_BODY_REPUBLISH_PENDING)?.as_deref() == Some("1"))
}

/// Clears the vault-wide body republish flag once a complete manifest check has
/// settled every missing note and journal.
pub fn clear_all(conn: &Connection) -> Result<(), StorageError> {
    conn.execute(
        "DELETE FROM meta WHERE key = ?1",
        params![META_BODY_REPUBLISH_PENDING],
    )
    .map(drop)
    .map_err(failed)
}

/// Marks `doc_id` as owing a body snapshot before its next non-delete record
/// push.
pub fn mark_doc(conn: &Connection, doc_id: &str) -> Result<(), StorageError> {
    write_meta(conn, &doc_key(doc_id), "1")
}

/// Whether `doc_id` owes a body snapshot before its next non-delete record
/// push.
pub fn is_doc_pending(conn: &Connection, doc_id: &str) -> Result<bool, StorageError> {
    Ok(read_meta(conn, &doc_key(doc_id))?.as_deref() == Some("1"))
}

/// Clears `doc_id`'s per-document body republish mark once its snapshot is
/// stored or no longer applicable.
pub fn clear_doc(conn: &Connection, doc_id: &str) -> Result<(), StorageError> {
    conn.execute("DELETE FROM meta WHERE key = ?1", params![doc_key(doc_id)])
        .map(drop)
        .map_err(failed)
}

/// Every document id currently carrying a per-document body republish mark.
pub fn pending_docs(conn: &Connection) -> Result<Vec<String>, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT substr(key, ?1) FROM meta
              WHERE key LIKE ?2 AND value = '1'
              ORDER BY key",
        )
        .map_err(failed)?;
    let start = (DOC_PREFIX.len() + 1) as i64;
    let pattern = format!("{DOC_PREFIX}%");
    statement
        .query_map(params![start, pattern], |row| row.get(0))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

fn doc_key(doc_id: &str) -> String {
    format!("{DOC_PREFIX}{doc_id}")
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}
