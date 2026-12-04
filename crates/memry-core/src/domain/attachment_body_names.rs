//! One body read per note per resolve pass (#6703).
//!
//! The prefix fallback of [`super::attachments::resolve_for_block`] needs the
//! note's [`BodyAttachmentNames`], and reading them replays the note's update
//! log. iOS resolves one url per call, so a note with N renamed or pending
//! attachments replayed its log N times to answer N questions about one body.
//!
//! The names are a function of the database alone, so the last answer is kept
//! per connection with the [`Mark`] of the database it was read from, and
//! served while the mark is unchanged. The mark moves on any write: this
//! connection's `total_changes` on its own writes, `PRAGMA data_version` on a
//! commit by any other connection, another process included. A read inside an
//! open transaction is never kept, because a rollback would undo the write the
//! names saw without moving `total_changes` back.
//!
//! The names are decrypted file names, so they go when their connection closes,
//! as the kept bodies of `crdt::resident` do. Keying on the connection's
//! address alone would let a later connection at the same address, with
//! counters that happen to match, read another vault's names.

use std::sync::{Arc, Mutex, PoisonError};

use rusqlite::Connection;

use crate::api::errors::StorageError;
use crate::domain::notes::{BodyAttachmentNames, read_body_attachment_names};

static KEPT: Mutex<Vec<Kept>> = Mutex::new(Vec::new());

/// One connection's last read. One slot each: iOS resolves a note's urls in a
/// row, so the note before is not asked about again until something changed.
struct Kept {
    connection: usize,
    note_id: String,
    mark: Mark,
    names: Option<Arc<BodyAttachmentNames>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Mark {
    total_changes: u64,
    data_version: i64,
}

fn connection_id(conn: &Connection) -> usize {
    std::ptr::from_ref(conn) as usize
}

fn mark(conn: &Connection) -> Result<Mark, StorageError> {
    let data_version = conn
        .query_row("PRAGMA data_version", [], |row| row.get(0))
        .map_err(|error| StorageError::Failed {
            what: error.to_string(),
        })?;
    Ok(Mark {
        total_changes: conn.total_changes(),
        data_version,
    })
}

/// [`read_body_attachment_names`], read at most once per note between writes.
pub(crate) fn body_attachment_names(
    conn: &Connection,
    note_id: &str,
) -> Result<Option<Arc<BodyAttachmentNames>>, StorageError> {
    let connection = connection_id(conn);
    let before = mark(conn)?;
    {
        let kept = KEPT.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(hit) = kept.iter().find(|kept| {
            kept.connection == connection && kept.note_id == note_id && kept.mark == before
        }) {
            return Ok(hit.names.clone());
        }
    }
    let names = read_body_attachment_names(conn, note_id)?.map(Arc::new);
    if conn.is_autocommit() && mark(conn)? == before {
        let mut kept = KEPT.lock().unwrap_or_else(PoisonError::into_inner);
        kept.retain(|kept| kept.connection != connection);
        kept.push(Kept {
            connection,
            note_id: note_id.to_owned(),
            mark: before,
            names: names.clone(),
        });
    }
    Ok(names)
}

/// Drops what `conn` kept, as it closes.
pub(crate) fn release_connection(conn: &Connection) {
    let connection = connection_id(conn);
    KEPT.lock()
        .unwrap_or_else(PoisonError::into_inner)
        .retain(|kept| kept.connection != connection);
}
