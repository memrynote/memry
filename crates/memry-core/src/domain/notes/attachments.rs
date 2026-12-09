//! Split from `notes.rs` along its existing seams; see `mod.rs`.

#[allow(unused_imports)]
use super::*;

use crate::domain::attachment_refs;
use crate::sync::day_picture_refs;

/// Adds an attachment id to a note's `attachmentReferences` (§14.7).
///
/// **A union, never a replace.** A note can embed several attachments and each
/// upload lands separately, so replacing the list drops every id but the last
/// — which is the bug desktop's own `recordUploadedAttachment` carries a
/// comment about. It is also what §13.4 asks for on a field whose absence
/// means "this sender does not know": a merge cannot lose what another device
/// knew and this one did not.
///
/// Returns without writing when the id is already there, so a retried upload
/// does not enqueue a second push of an unchanged note.
pub fn add_attachment_reference(
    conn: &Connection,
    note_id: &str,
    attachment_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Option<Durable<String>>, StorageError> {
    add_attachment_references(
        conn,
        note_id,
        &[attachment_id.to_owned()],
        device_id,
        now_ms,
    )
}

/// [`add_attachment_reference`] for several ids in one edit: one clock tick
/// and one queued push, or none when the list holds every id already.
pub(crate) fn add_attachment_references(
    conn: &Connection,
    note_id: &str,
    attachment_ids: &[String],
    device_id: &str,
    now_ms: i64,
) -> Result<Option<Durable<String>>, StorageError> {
    let mut merged: Vec<String> = read_attachment_references(conn, note_id)?;
    let held = merged.len();
    for id in attachment_ids {
        if !merged.contains(id) {
            merged.push(id.clone());
        }
    }
    if merged.len() == held {
        return Ok(None);
    }
    edit_references(conn, note_id, merged, None, device_id, now_ms).map(Some)
}

/// A file note's upload of its own file (`recordOnNote`,
/// `note-attachment-metadata.ts:122-133`): the note names `attachment_id` as
/// its file and holds it among its references, in one edit with one queued
/// push, so a peer's download of the file lands its bytes and a later change
/// of the file is told apart from them. Returns without writing when the note
/// does both already, as a retried record does.
pub fn record_own_file(
    conn: &Connection,
    note_id: &str,
    attachment_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Option<Durable<String>>, StorageError> {
    let mut references = read_attachment_references(conn, note_id)?;
    let named = own_file(conn, note_id)?;
    let referenced = references.iter().any(|id| id == attachment_id);
    if referenced && named.as_deref() == Some(attachment_id) {
        return Ok(None);
    }
    if !referenced {
        references.push(attachment_id.to_owned());
    }
    edit_references(
        conn,
        note_id,
        references,
        Some(attachment_id),
        device_id,
        now_ms,
    )
    .map(Some)
}

/// The attachment the live note `note_id` names as its own file ([`record_own_file`]); `None`
/// when it names none or no live note has that id.
pub fn own_file(conn: &Connection, note_id: &str) -> Result<Option<String>, StorageError> {
    Ok(conn
        .query_row(
            "SELECT attachment_id FROM notes WHERE id = ?1 AND deleted_at IS NULL",
            params![note_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| StorageError::Failed {
            what: error.to_string(),
        })?
        .flatten())
}

/// Removes an attachment id from a note's `attachmentReferences`.
///
/// The one place a **positive** removal is correct: the user deleted the
/// picture, so this device has evidence of absence rather than silence. That
/// is what makes it different from an absent key, which must never prune.
pub fn remove_attachment_reference(
    conn: &Connection,
    note_id: &str,
    attachment_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Option<Durable<String>>, StorageError> {
    let existing = read_attachment_references(conn, note_id)?;
    if !existing.iter().any(|id| id == attachment_id) {
        return Ok(None);
    }
    let remaining = existing
        .into_iter()
        .filter(|id| id != attachment_id)
        .collect();
    edit_references(conn, note_id, remaining, None, device_id, now_ms).map(Some)
}

/// [`edit`] of `attachmentReferences`, and of `attachmentId` when `own` names
/// the note's file, with the attachment rows following the list in the same
/// transaction (#5675). The merge runs before the list is stored, because the
/// stored list bounds the rows to drop the note from.
fn edit_references(
    conn: &Connection,
    note_id: &str,
    references: Vec<String>,
    own: Option<&str>,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<String>, StorageError> {
    outbox::commit(
        conn,
        &outbox::Change::upsert(ITEM_TYPE, note_id),
        now_ms,
        |tx| {
            // A day with no `note` record, or a deleted one: its owner creates
            // it (#5800).
            if day_picture_refs::creates_day_note(tx, note_id)? {
                return day_picture_refs::create_day_note(
                    tx,
                    note_id,
                    &references,
                    device_id,
                    now_ms,
                );
            }
            let before = read_attachment_references(tx, note_id)?;
            attachment_refs::merge_note_references(tx, note_id, Some(&references))?;
            let mut changes = stamp(tx, ITEM_TYPE, note_id, device_id, now_ms)?;
            changes.extend(day_picture_refs::removals_after_edit(
                tx,
                note_id,
                &before,
                &references,
            )?);
            if let Some(own) = own {
                changes.push(("attachmentId", Change::set(own)));
            }
            changes.push((
                "attachmentReferences",
                Change::Set(Value::Array(
                    references.into_iter().map(Value::String).collect(),
                )),
            ));
            sync_items::apply_local_edit_in(tx, ITEM_TYPE, note_id, &changes, now_ms)
        },
    )
}

/// The note's current reference list, or empty when the column is null.
///
/// Empty here means "this row carries none", which is the local fact. It is
/// **not** the protocol's "the sender does not know" — that distinction lives
/// on the wire, and §14.7 keeps it there.
pub fn read_attachment_references(
    conn: &Connection,
    note_id: &str,
) -> Result<Vec<String>, StorageError> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT attachment_references FROM notes WHERE id = ?1 AND deleted_at IS NULL",
            params![note_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|error| StorageError::Failed {
            what: error.to_string(),
        })?
        .flatten();
    Ok(raw
        .as_deref()
        .and_then(|json| serde_json::from_str::<Vec<String>>(json).ok())
        .unwrap_or_default())
}
