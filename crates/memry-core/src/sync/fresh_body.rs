//! Durable `meta` marker `sync.fresh_body:<note_id>` for brand-new local notes
//! that have never reached the server.
//!
//! Only notes carrying this marker (alongside all other freshness predicates in
//! [`super::outbox::claim_fresh_crdt_docs`]) are eligible for bulk unclaimed
//! snapshot batching (`POST /sync/crdt/snapshot/batch`) and exempt from false
//! `sync.body_owed:` marking on the first legacy pull.
//!
//! Written inside the same transaction as fresh markdown note creation, and
//! cleared permanently on the first outbox ack, CRDT push/snapshot settlement,
//! `local_only` toggle, delete, or remote record/body landing. Notes created on
//! older builds lack this marker and are never misclassified as fresh.

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;

pub(crate) const FRESH_BODY_PREFIX: &str = "sync.fresh_body:";

fn key(note_id: &str) -> String {
    format!("{FRESH_BODY_PREFIX}{note_id}")
}

/// Marks a newly created local markdown note as never pushed to the server.
pub(crate) fn mark(tx: &Connection, note_id: &str) -> Result<(), StorageError> {
    tx.prepare_cached("INSERT INTO meta (key, value) VALUES (?1, '1') ON CONFLICT(key) DO NOTHING")
        .and_then(|mut stmt| stmt.execute(params![key(note_id)]))
        .map_err(failed)?;
    Ok(())
}

/// Permanently clears the fresh-body marker once the note has been acked,
/// pushed, settled, toggled local-only, deleted, or touched by remote state.
pub(crate) fn clear(tx: &Connection, note_id: &str) -> Result<(), StorageError> {
    tx.prepare_cached("DELETE FROM meta WHERE key = ?1")
        .and_then(|mut stmt| stmt.execute(params![key(note_id)]))
        .map_err(failed)?;
    Ok(())
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}
