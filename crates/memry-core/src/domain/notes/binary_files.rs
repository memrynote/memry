//! A binary vault file (a PDF, an image, a recording) no row names becomes a file note, as
//! Electron's watcher and indexer make one (`handleNonMarkdownFileAdd`,
//! `apps/desktop/src/main/vault/watcher.ts:1249-1312`): a record with the file's title, folder,
//! type, MIME type and dates, no body, and its outbox row. Its bytes go up through the attachment
//! upload re-drive (`sync::attachments::backfill` offers a file note's own file whose note names
//! no attachment), which names the upload on the record (`notes::record_own_file`).
//!
//! The evidence rules are [`super::identity::adopt`]'s. A live file note of the file's type that
//! no row names, with the file's folder and title, may be this file. One this device made (its
//! clock names only this device) is a record a crash or a failed row write left between its
//! create and its row: it is the file's ([`Adopted::Existing`]), and the row completes it. One
//! another device made is a pulled record whose row the write-back has not placed yet. Its bytes
//! are not here to compare, so the file defers rather than mints a second id for it, or takes a
//! note whose upload may be in flight from its own device. The deferral delays a duplicate rather
//! than prevents it: the write-back places that record at the next free name, and the file mints
//! its own note on a later open. Beside Electron's database a vault that mints no id there
//! defers too ([`Deferral::ElectronNotImported`]).

use rusqlite::{Connection, OptionalExtension as _, params};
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
/// with its outbox row; the record this device made for it before a crash; or a deferral (the
/// module header).
pub fn adopt_binary(
    conn: &Connection,
    file: &BinaryFile<'_>,
    new_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Adopted, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    match unfiled_file_note(&tx, file, device_id)? {
        Some((id, true)) => return Ok(Adopted::Existing(id)),
        Some((_, false)) => return Ok(Adopted::Deferred(Deferral::Undecided)),
        None => {}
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

/// A live file note no row names with the file's folder, title and type, and whether this
/// device made it (its clock names only `device_id`); this device's first.
fn unfiled_file_note(
    conn: &Connection,
    file: &BinaryFile<'_>,
    device_id: &str,
) -> Result<Option<(String, bool)>, StorageError> {
    conn.query_row(
        "SELECT n.id,
                EXISTS (SELECT 1 FROM json_each(s.clock) c WHERE c.key = ?5)
                AND NOT EXISTS (SELECT 1 FROM json_each(s.clock) c WHERE c.key <> ?5) AS own
           FROM notes n
           LEFT JOIN sync_items s ON s.item_type = ?4 AND s.item_id = n.id
          WHERE n.deleted_at IS NULL AND n.title = ?1 AND n.folder_path IS ?2
            AND n.file_type = ?3
            AND NOT EXISTS (SELECT 1 FROM note_files f WHERE f.note_id = n.id)
          ORDER BY own DESC, n.id
          LIMIT 1",
        params![
            file.title,
            file.folder_path,
            file.file_type,
            ITEM_TYPE,
            device_id
        ],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
    .map_err(failed)
}
