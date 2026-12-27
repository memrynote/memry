//! Journal body writes: a block edit addressed by a day or by a live journal id
//! (spec 005-journal JP020).
//!
//! The body is the same collaborative document a note's is, keyed by the
//! journal record's id (§7.1), so the edit is authored and stored exactly as
//! [`crate::domain::body_write::edit_block`] does it. Two things differ:
//!
//! - liveness is [`journal::journal_exists`], not the notes table;
//! - the change is queued as `("journal", id)`. The item type of a CRDT change
//!   never reaches the wire (JP003d), so this is for readability only.
//!
//! **A day is created by its first write (D2), in the write's transaction.**
//! An edit that fails (a block the body does not hold) or that authors nothing
//! rolls the transaction back, so it leaves no entry behind and pushes nothing.

use rusqlite::Connection;

use crate::api::errors::StorageError;
use crate::crdt::body_edit::{self, BlockEdit};
use crate::crdt::errors::CrdtError;
use crate::domain::body_write;
use crate::domain::journal::{self, ITEM_TYPE};
use crate::storage::nested_tx;

/// What [`edit_day`] did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EditDayOutcome {
    /// The journal record id, which is also the document id. For a day with no
    /// entry and an edit that changed nothing, the id the day would get.
    pub id: String,
    /// Whether this edit created the day's entry.
    pub created: bool,
    /// Whether this edit cleared a tombstone on the day's entry.
    pub revived: bool,
    /// Whether the edit authored an update (and therefore wrote anything).
    pub changed: bool,
}

/// Applies one block edit to the body of the day `date`, creating or reviving
/// the day's entry when it has no live one.
///
/// The id is resolved through [`journal::open_day_in`]: an existing record's id
/// wins over `j<date>`, even a tombstoned one, which is revived under its own
/// id (D5) with a new body. Creation and the update row commit in one
/// transaction. A locked day refuses it ([`CrdtError::Locked`]), as
/// [`edit_entry`] does.
pub fn edit_day(
    conn: &Connection,
    date: &str,
    edit: &BlockEdit,
    device_id: &str,
    now_ms: i64,
) -> Result<EditDayOutcome, CrdtError> {
    let (outcome, _) = edit_day_with_before(conn, date, edit, device_id, now_ms, |_| ())?;
    Ok(outcome)
}

/// [`edit_day`], running `inspect` against the checked-out document before
/// `edit` mutates it so checkbox flip detection reuses the resident document.
pub(crate) fn edit_day_with_before<T>(
    conn: &Connection,
    date: &str,
    edit: &BlockEdit,
    device_id: &str,
    now_ms: i64,
    inspect: impl FnOnce(&crate::crdt::Document) -> T,
) -> Result<(EditDayOutcome, Option<T>), CrdtError> {
    // Opened first, so a revive's new body (#5351) is what the edit authors
    // on. Dropping `tx` before the commit rolls the day back with the edit.
    let tx = nested_tx::begin(conn).map_err(storage_failed)?;
    let opened = journal::open_day_in(&tx, date, device_id, now_ms)?;
    let id = opened.id;
    body_write::refuse_locked(&tx, &id)?;

    let mut inspected = None;
    let Some(update) = body_write::author_with(&tx, &id, device_id, |document| {
        inspected = Some(inspect(document));
        body_edit::apply(document, edit)
    })?
    else {
        return Ok((
            EditDayOutcome {
                id,
                created: false,
                revived: false,
                changed: false,
            },
            inspected,
        ));
    };
    body_write::append_in(&tx, ITEM_TYPE, &id, &update, now_ms)?;
    tx.commit().map_err(storage_failed)?;

    Ok((
        EditDayOutcome {
            id,
            created: opened.created,
            revived: opened.revived,
            changed: true,
        },
        inspected,
    ))
}

/// Applies one block edit to the body of an already-live journal entry.
///
/// - Returns: `Ok(false)` when no live journal entry has that id; it never
///   creates or revives one. `Ok(true)` when the entry is live, including an
///   edit that authored nothing (which writes nothing).
pub fn edit_entry(
    conn: &Connection,
    id: &str,
    edit: &BlockEdit,
    device_id: &str,
    now_ms: i64,
) -> Result<bool, CrdtError> {
    if !journal::journal_exists(conn, id) {
        return Ok(false);
    }
    body_write::refuse_locked(conn, id)?;
    let tx = nested_tx::begin(conn).map_err(storage_failed)?;
    let Some(update) = body_write::author(&tx, id, edit, device_id)? else {
        return Ok(true);
    };
    body_write::append_in(&tx, ITEM_TYPE, id, &update, now_ms)?;
    tx.commit().map_err(storage_failed)?;
    Ok(true)
}

/// Reads one block's snapshot from a live journal day's body. Returns `None`
/// when `date` has no live entry; never creates or revives one (D2).
pub fn snapshot_day_block(
    conn: &Connection,
    date: &str,
    block_id: &str,
    device_id: &str,
) -> Result<Option<String>, CrdtError> {
    let Some(id) = journal::live_entry(conn, date)? else {
        return Ok(None);
    };
    body_write::snapshot_block(conn, &id, block_id, device_id).map(Some)
}

/// Appends a block snapshot (from any note or journal day) to the end of
/// `date`'s body, creating or reviving the day when it has no live entry (D2,
/// D5), in one transaction.
pub fn append_snapshot_to_day(
    conn: &Connection,
    date: &str,
    snapshot: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<EditDayOutcome, CrdtError> {
    let tx = nested_tx::begin(conn).map_err(storage_failed)?;
    let opened = journal::open_day_in(&tx, date, device_id, now_ms)?;
    let id = opened.id;
    let Some(update) = body_write::author_with(&tx, &id, device_id, |document| {
        body_edit::append_snapshot(document, snapshot)
    })?
    else {
        return Ok(EditDayOutcome {
            id,
            created: false,
            revived: false,
            changed: false,
        });
    };
    body_write::append_in(&tx, ITEM_TYPE, &id, &update, now_ms)?;
    tx.commit().map_err(storage_failed)?;

    Ok(EditDayOutcome {
        id,
        created: opened.created,
        revived: opened.revived,
        changed: true,
    })
}

fn storage_failed(error: rusqlite::Error) -> CrdtError {
    StorageError::Failed {
        what: error.to_string(),
    }
    .into()
}
