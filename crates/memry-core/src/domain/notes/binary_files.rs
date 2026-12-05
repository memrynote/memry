//! A binary vault file (a PDF, an image, a recording) no row names becomes a file note, as
//! Electron's watcher and indexer make one (`handleNonMarkdownFileAdd`,
//! `apps/desktop/src/main/vault/watcher.ts:1249-1312`): a record with the file's title, folder,
//! type, MIME type and dates, no body, and its outbox row. Its bytes go up through the attachment
//! upload re-drive (`sync::attachments::backfill` offers a file note's own file whose note names
//! no attachment), which names the upload on the record (`notes::record_own_file`).
//!
//! The evidence rules are [`super::identity::adopt`]'s. A live file note of the file's type that
//! no row names, with the file's folder and title, may be this file: a pulled record whose row
//! the write-back has not placed yet. Its bytes are not here to compare, so the file defers
//! rather than mints a second id for it. Beside Electron's database a vault that mints no id
//! there defers too ([`Deferral::ElectronNotImported`]).

use rusqlite::{Connection, params};
use serde_json::json;

use super::identity::{Adopted, Deferral, mints_beside_electron};
use super::{ITEM_TYPE, failed, insert_local, iso, next_clock, object};
use crate::api::errors::StorageError;
use crate::storage::nested_tx;
use crate::storage::repositories::schema::Object;
use crate::sync::outbox;

/// What a binary file says about the note it is.
#[derive(Debug, Clone, Copy)]
pub struct BinaryFile<'a> {
    /// The file name without its extension (`path.basename(p, path.extname(p))`).
    pub title: &'a str,
    /// The folder the file is in; `None` at the vault root.
    pub folder_path: Option<&'a str>,
    /// The stored type: `pdf`, `image`, `audio` or `video`.
    pub file_type: &'a str,
    pub mime_type: Option<&'a str>,
    pub created_ms: i64,
    pub modified_ms: i64,
    /// `<vault>/.memry/data.db` of Electron is beside the core's database.
    pub electron_db_beside: bool,
}

/// The note of a binary file no row names: a new file note with `new_id`, in one transaction
/// with its outbox row, or a deferral (the module header).
pub fn adopt_binary(
    conn: &Connection,
    file: &BinaryFile<'_>,
    new_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Adopted, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    if has_unfiled_file_note(&tx, file)? {
        return Ok(Adopted::Deferred(Deferral::Undecided));
    }
    if file.electron_db_beside && !mints_beside_electron(&tx)? {
        return Ok(Adopted::Deferred(Deferral::ElectronNotImported));
    }
    insert_local(
        &tx,
        ITEM_TYPE,
        new_id,
        payload(file, device_id, now_ms)?,
        now_ms,
    )?;
    outbox::enqueue(&tx, &outbox::Change::upsert(ITEM_TYPE, new_id), now_ms)?;
    tx.commit().map_err(failed)?;
    Ok(Adopted::Created(new_id.to_owned()))
}

/// Electron's binary push payload (`buildNotePushPayload`,
/// `sync/item-handlers/note-handler-sync-helpers.ts:37-49`): no `content`, and no
/// `attachmentId` until the upload names one.
fn payload(file: &BinaryFile<'_>, device_id: &str, now_ms: i64) -> Result<Object, StorageError> {
    // A date no record can carry (a corrupt far-future time) is the creation's, as for a note.
    let carried = |ms: i64| if iso(ms).is_ok() { ms } else { now_ms };
    Ok(object(json!({
        "title": file.title,
        "fileType": file.file_type,
        "mimeType": file.mime_type,
        "folderPath": file.folder_path,
        "clock": next_clock(&Object::new(), device_id)?,
        "createdAt": iso(carried(file.created_ms))?,
        "modifiedAt": iso(carried(file.modified_ms))?,
    })))
}

fn has_unfiled_file_note(conn: &Connection, file: &BinaryFile<'_>) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM notes n
           WHERE n.deleted_at IS NULL AND n.title = ?1 AND n.folder_path IS ?2
             AND n.file_type = ?3
             AND NOT EXISTS (SELECT 1 FROM note_files f WHERE f.note_id = n.id))",
        params![file.title, file.folder_path, file.file_type],
        |row| row.get(0),
    )
    .map_err(failed)
}
