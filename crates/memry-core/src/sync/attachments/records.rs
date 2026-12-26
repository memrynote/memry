//! What a finished transfer writes locally (#3535): Electron's tail of
//! `onSaved` (`ipc/sync-attachment-handlers.ts:540-552`,
//! `sync/note-attachment-metadata.ts:10-60`) and of an interactive download
//! (`:460-466`).

use rusqlite::{Connection, OptionalExtension, params};

use super::store::{download_failures, files, upload_queue};
use crate::api::errors::StorageError;
use crate::domain::notes;
use crate::storage::nested_tx;

/// A file note's own file as its upload starts: the attachment the note
/// names then.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OwnFile {
    pub named: Option<String>,
}

/// What [`record_uploaded`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Recorded {
    /// The id joined the note's `attachmentReferences`.
    Referenced,
    /// No live note owns the file (a canvas or home page records its own):
    /// the file is recorded, and the reference will not sync from here.
    NoNote,
    /// A peer's record replaced the file note while its file uploaded: nothing
    /// is recorded, and the queue row is dropped.
    Replaced,
    /// The file note's file holds the bytes its record names, which the server
    /// has, while the note names another attachment (a peer's replacement):
    /// the record takes the file's stamp, the note is not edited, and the
    /// queue row is dropped, so the replacement may land.
    Unchanged,
}

/// `path` as the own file of the live file note `owner_id`, or `None` for any
/// other file, such as a markdown note's embed.
pub fn own_file(
    conn: &Connection,
    owner_id: &str,
    path: &str,
) -> Result<Option<OwnFile>, StorageError> {
    conn.query_row(
        "SELECT n.attachment_id FROM notes n JOIN note_files f ON f.note_id = n.id
         WHERE n.id = ?1 AND n.deleted_at IS NULL AND n.file_type != 'markdown' AND f.path = ?2",
        params![owner_id, path],
        |row| row.get(0),
    )
    .optional()
    .map(|named| named.map(|named| OwnFile { named }))
    .map_err(failed)
}

/// Records an upload of the vault file `path` (vault-relative) of `owner_id`
/// that the server now holds as `attachment_id`, and drops its queue row,
/// keyed `queued`: the path the row was queued under, vault-relative like
/// `path`, or absolute in a row an earlier build queued.
///
/// `started` is the note's [`own_file`] when the upload started. When the
/// note names another attachment now, a peer replaced the file while it
/// uploaded, and the upload is kept off the note (`recordUploadedFile`,
/// `note-attachment-metadata.ts:31-47`, `recordOnNote` `:122-133`): recorded,
/// it would push over the replacement. The caller checks that the file still
/// holds the uploaded bytes.
///
/// When the owner is a live note, the id joins the note's
/// `attachmentReferences` as a union, in one transaction with the note's
/// outbox row (`notes::add_attachment_reference`): no id another device added
/// is dropped, and the push tells every other device. An upload of the note's
/// own file also becomes the note's `attachmentId` in the same edit
/// (`notes::record_own_file`), so the note names the bytes its file holds and
/// a later change of the file goes up again (`backfill`). Then the file record,
/// the cleared download failure and the dropped queue row, in one more
/// transaction, recorded at `now_ms`: for an own file, when the read that
/// found it holding the uploaded bytes started, or its modification time when
/// that is later, so a change after the read is newer than the record and a
/// file dated ahead is not, with `stamp`, the file's [`files::stamp`] read
/// before its bytes were checked. A crash between the two leaves
/// the queue row; its retry finds the id among the note's references and
/// reuses it.
///
/// An own file whose upload reused the attachment its record names holds the
/// bytes it held when recorded (`files::holds_recorded` reads an unstamped
/// record as changed until this check). While the note names another
/// attachment, that is [`Recorded::Unchanged`]: the stamp is all it records,
/// so a peer's replacement is never pushed over with unchanged bytes, and the
/// next re-drive finds the file unchanged instead of uploading it again.
#[allow(clippy::too_many_arguments)]
pub fn record_uploaded(
    conn: &Connection,
    owner_id: &str,
    path: &str,
    queued: &str,
    attachment_id: &str,
    started: Option<&OwnFile>,
    stamp: Option<&str>,
    device_id: &str,
    now_ms: i64,
) -> Result<Recorded, StorageError> {
    let named = live_note_names(conn, owner_id)?;
    if started.is_some() && super::case_twin::has_active_own_download_debt(conn, owner_id)? {
        upload_queue::clear(conn, owner_id, queued)?;
        return Ok(Recorded::Replaced);
    }
    if started.is_some()
        && matches!(&named, Some(Some(named)) if named != attachment_id)
        && files::recorded_id(conn, owner_id, path)?.as_deref() == Some(attachment_id)
    {
        let transaction = nested_tx::begin(conn).map_err(failed)?;
        files::record(&transaction, owner_id, path, attachment_id, stamp, now_ms)?;
        upload_queue::clear(&transaction, owner_id, queued)?;
        transaction.commit().map_err(failed)?;
        return Ok(Recorded::Unchanged);
    }
    if let (Some(started), Some(named)) = (started, &named)
        && *named != started.named
    {
        upload_queue::clear(conn, owner_id, queued)?;
        return Ok(Recorded::Replaced);
    }
    match (&named, started) {
        (None, _) => {}
        (Some(_), Some(_)) => {
            notes::record_own_file(conn, owner_id, attachment_id, device_id, now_ms)?;
        }
        (Some(_), None) => {
            notes::add_attachment_reference(conn, owner_id, attachment_id, device_id, now_ms)?;
        }
    }
    let transaction = nested_tx::begin(conn).map_err(failed)?;
    download_failures::clear(&transaction, owner_id, attachment_id)?;
    files::record(&transaction, owner_id, path, attachment_id, stamp, now_ms)?;
    upload_queue::clear(&transaction, owner_id, queued)?;
    transaction.commit().map_err(failed)?;
    Ok(if named.is_some() {
        Recorded::Referenced
    } else {
        Recorded::NoNote
    })
}

/// Records a download that landed at the vault file `path` of `owner_id`, so
/// the backfill does not read it as a new file (`recordFile`), with its
/// [`files::stamp`] as it landed, and forgets its failures
/// (`markDownloadSucceeded`).
pub fn record_downloaded(
    conn: &Connection,
    owner_id: &str,
    path: &str,
    attachment_id: &str,
    stamp: Option<&str>,
    now_ms: i64,
) -> Result<(), StorageError> {
    let transaction = nested_tx::begin(conn).map_err(failed)?;
    files::record(&transaction, owner_id, path, attachment_id, stamp, now_ms)?;
    download_failures::clear(&transaction, owner_id, attachment_id)?;
    transaction.commit().map_err(failed)
}

/// Whether a download of `attachment_id` may land on the own file of note
/// `owner_id`, asked right before its bytes appear there
/// (`assertOwnAttachmentLands`, `note-attachment-metadata.ts:231-239`): not
/// when a newer record named another attachment while it downloaded (#5580),
/// so older bytes never land where the row names newer ones, and not when the
/// note's row is gone (REVIEW-5662), so a deleted note's file never comes
/// back. A row that names no attachment takes it, as Electron's does.
pub fn own_file_lands(
    conn: &Connection,
    owner_id: &str,
    attachment_id: &str,
) -> Result<bool, StorageError> {
    Ok(match live_note_names(conn, owner_id)? {
        None => false,
        Some(named) => named.is_none_or(|named| named.is_empty() || named == attachment_id),
    })
}

/// What the live note `note_id` names as its file, `None` when no live row.
fn live_note_names(
    conn: &Connection,
    note_id: &str,
) -> Result<Option<Option<String>>, StorageError> {
    conn.query_row(
        "SELECT attachment_id FROM notes WHERE id = ?1 AND deleted_at IS NULL",
        params![note_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(failed)
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}
