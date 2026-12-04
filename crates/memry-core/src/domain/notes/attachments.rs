//! Split from `notes.rs` along its existing seams; see `mod.rs`.

#[allow(unused_imports)]
use super::*;

use std::collections::HashSet;

use crate::domain::attachment_refs;
use crate::domain::{attachments, reads};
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
    edit_references(conn, note_id, merged, device_id, now_ms).map(Some)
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
    edit_references(conn, note_id, remaining, device_id, now_ms).map(Some)
}

/// [`edit`] of `attachmentReferences`, with the attachment rows following the
/// list in the same transaction (#5675). The merge runs before the list is
/// stored, because the stored list bounds the rows to drop the note from.
fn edit_references(
    conn: &Connection,
    note_id: &str,
    references: Vec<String>,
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

/// Every file name this note's body names, percent-decoded, or `None` when
/// this device holds no body for it.
///
/// The `next` set of the rename binding (#6671): `attachments::url_file_name`
/// of each block's `url` prop and each link target, the names the resolver
/// binds, plus desktop's `extractAttachmentFilenames` scan of the same values
/// (the tail after `attachments/<noteId>/`), so the shapes the resolver calls
/// remote (file marker, legacy absolute) count too. Captions, names and alt
/// text name nothing the resolver binds, so they are not read.
pub fn read_body_attachment_names(
    conn: &Connection,
    note_id: &str,
) -> Result<Option<HashSet<String>>, StorageError> {
    let Some(blocks) = reads::note_blocks(conn, note_id).map_err(|error| StorageError::Failed {
        what: error.to_string(),
    })?
    else {
        return Ok(None);
    };
    let markers = [
        format!("attachments/{note_id}/"),
        format!("attachments\\{note_id}\\"),
    ];
    let mut names = HashSet::new();
    let values = blocks.iter().flat_map(|block| {
        block
            .props
            .iter()
            .filter(|prop| prop.name == "url")
            .map(|prop| prop.value.as_str())
            .chain(
                block
                    .inline
                    .iter()
                    .filter(|run| run.marks.iter().any(|m| m == "link" || m == "href"))
                    .filter_map(|run| run.target.as_deref()),
            )
    });
    for value in values {
        if let Some(name) = attachments::url_file_name(value).filter(|name| !name.is_empty()) {
            names.insert(name);
        }
        for marker in &markers {
            for (start, _) in value.match_indices(marker.as_str()) {
                let tail = &value[start + marker.len()..];
                let end = tail
                    .find(|c: char| c.is_whitespace() || ")\"'<>\\".contains(c))
                    .unwrap_or(tail.len());
                if end > 0 {
                    names.insert(attachments::percent_decode(&tail[..end]));
                }
            }
        }
    }
    Ok(Some(names))
}
