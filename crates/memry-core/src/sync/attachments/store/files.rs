//! `attachment_files`: the attachment files this device knows the server has
//! (`attachment-files.ts`, #2651). One row per (owner, vault-relative path),
//! written when an upload succeeds or a download lands. Attachment ids are
//! random per upload, so this record is the only way to tell a new file on a
//! note that already holds references from one already up.
//!
//! A row with a `NULL` attachment id is a file counted as known when an older
//! note was first seen: nothing says whether it went up, and uploading it again
//! would duplicate it. A row with the path [`COUNTED_EMPTY`] marks a note
//! counted while it had no file on disk. Paths are vault-relative and
//! `/`-separated; the caller drops every path outside the vault before it
//! reaches this module.

use std::collections::BTreeSet;
use std::fs::Metadata;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension, params};

use super::failed;
use crate::api::errors::StorageError;

/// `COUNTED_EMPTY` (`attachment-files.ts:27`).
pub const COUNTED_EMPTY: &str = "";

/// One row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredFile {
    pub path: String,
    /// `None` for a file counted as known, never uploaded by this device.
    pub attachment_id: Option<String>,
}

/// Every row of `owner_id`, by path.
pub fn records(conn: &Connection, owner_id: &str) -> Result<Vec<StoredFile>, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT path, attachment_id FROM attachment_files WHERE note_id = ?1 ORDER BY path",
        )
        .map_err(failed)?;
    statement
        .query_map(params![owner_id], |row| {
            Ok(StoredFile {
                path: row.get(0)?,
                attachment_id: row.get(1)?,
            })
        })
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

/// Owners with at least one row: recorded uploads, downloads, or a count
/// (`notesWithRecords`).
pub fn owners_with_records(conn: &Connection) -> Result<BTreeSet<String>, StorageError> {
    let mut statement = conn
        .prepare("SELECT DISTINCT note_id FROM attachment_files")
        .map_err(failed)?;
    statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

/// Records a file the server has under `attachment_id` (`insertRecord`),
/// replacing what the row said before, and the file's [`stamp`] as it was
/// when the bytes were read or landed (`None` when unknown, read as changed
/// by [`holds_recorded`]).
pub fn record(
    conn: &Connection,
    owner_id: &str,
    path: &str,
    attachment_id: &str,
    stamp: Option<&str>,
    now_ms: i64,
) -> Result<(), StorageError> {
    conn.execute(
        "INSERT INTO attachment_files (note_id, path, attachment_id, recorded_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (note_id, path) DO UPDATE SET
           attachment_id = excluded.attachment_id,
           recorded_at = excluded.recorded_at",
        params![owner_id, path, attachment_id, now_ms],
    )
    .map_err(failed)?;
    match stamp {
        Some(stamp) => conn.execute(
            "INSERT OR REPLACE INTO attachment_file_stamps (note_id, path, stamp)
             VALUES (?1, ?2, ?3)",
            params![owner_id, path, stamp],
        ),
        None => conn.execute(
            "DELETE FROM attachment_file_stamps WHERE note_id = ?1 AND path = ?2",
            params![owner_id, path],
        ),
    }
    .map(|_| ())
    .map_err(failed)
}

/// What tells a file's bytes apart without reading them: its inode (unix) or
/// creation time (Windows), size and modification time in nanoseconds
/// (Electron's `fileIdentity`, `note-attachment-metadata.ts:112-120`, without
/// the device number, which a remount changes). A write, a rename over the
/// file or a restore of other bytes changes it even when the modification time
/// goes back; an attribute change does not. Times before 1970 count back from
/// it, so every file a platform dates has one. `None` when the modification
/// time is unknown.
pub fn stamp(metadata: &Metadata) -> Option<String> {
    let nanos = |time: SystemTime| match time.duration_since(UNIX_EPOCH) {
        Ok(after) => after.as_nanos().to_string(),
        Err(before) => format!("-{}", before.duration().as_nanos()),
    };
    let modified = nanos(metadata.modified().ok()?);
    #[cfg(unix)]
    let identity = std::os::unix::fs::MetadataExt::ino(metadata).to_string();
    #[cfg(not(unix))]
    let identity = metadata.created().ok().map_or_else(String::new, nanos);
    Some(format!("{identity}:{}:{modified}", metadata.len()))
}

/// Whether the file at `path` of `owner_id`, as `metadata` shows it now
/// (`None` when unknown), still holds the bytes a row records there under an
/// attachment id: the same [`stamp`] as the record's. `None` when no such row
/// records it; an unknown file reads as changed.
///
/// A record with no stamp (Electron's, imported, or an earlier build's) is
/// decided by content, and reads as changed until then: no modification time
/// tells a restore of older bytes apart. Its file goes up once
/// ([`crate::sync::attachments::backfill`]), and the upload compares the
/// file's sha256 with the checksum of the attachment the record names, as
/// Electron compares an unhashed file with the named attachment's manifest
/// (`checkUnhashedBinaryFile`, `binary-hash-check.ts`, #5608): equal bytes
/// reuse that attachment, nothing is sent, and the record takes its stamp
/// (`records::record_uploaded`); other bytes go up as a new attachment.
pub fn holds_recorded(
    conn: &Connection,
    owner_id: &str,
    path: &str,
    metadata: Option<&Metadata>,
) -> Result<Option<bool>, StorageError> {
    let recorded: Option<Option<String>> = conn
        .query_row(
            "SELECT s.stamp FROM attachment_files f
             LEFT JOIN attachment_file_stamps s ON s.note_id = f.note_id AND s.path = f.path
             WHERE f.note_id = ?1 AND f.path = ?2 AND f.attachment_id IS NOT NULL",
            params![owner_id, path],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    Ok(recorded.map(|recorded| {
        recorded.is_some_and(|recorded| metadata.and_then(stamp).is_some_and(|now| now == recorded))
    }))
}

/// The attachment a row records at `path` of `owner_id`: the bytes the server
/// has for the file as this device last uploaded or landed them.
pub fn recorded_id(
    conn: &Connection,
    owner_id: &str,
    path: &str,
) -> Result<Option<String>, StorageError> {
    conn.query_row(
        "SELECT attachment_id FROM attachment_files
         WHERE note_id = ?1 AND path = ?2 AND attachment_id IS NOT NULL",
        params![owner_id, path],
        |row| row.get(0),
    )
    .optional()
    .map_err(failed)
}

/// A modification time in the unit of `recorded_at`, Unix milliseconds.
pub fn modified_ms(modified: Option<SystemTime>) -> Option<i64> {
    let since = modified?.duration_since(UNIX_EPOCH).ok()?;
    i64::try_from(since.as_millis()).ok()
}

/// Counts an older note's files as known (`countNoteFiles`): one row with no
/// attachment id per path a row does not hold yet, or one [`COUNTED_EMPTY`]
/// row for a note with none. A recorded row is never overwritten.
pub fn count_known(
    conn: &Connection,
    owner_id: &str,
    paths: &[String],
    now_ms: i64,
) -> Result<(), StorageError> {
    let mut statement = conn
        .prepare(
            "INSERT INTO attachment_files (note_id, path, attachment_id, recorded_at)
             VALUES (?1, ?2, NULL, ?3)
             ON CONFLICT (note_id, path) DO NOTHING",
        )
        .map_err(failed)?;
    let empty = [COUNTED_EMPTY.to_owned()];
    let paths = if paths.is_empty() { &empty[..] } else { paths };
    for path in paths {
        statement
            .execute(params![owner_id, path, now_ms])
            .map_err(failed)?;
    }
    Ok(())
}

/// Moves the row of `from` to `to` (a renamed file, `takeOverRenamedRecord`,
/// or a download placed at its linked path, `moveRecord`). A row already at
/// `to` is stale, since the file there is the moved one: it goes even when
/// `from` has no row, as `moveRecord` deletes it first. The row's move is one
/// statement, so a crash leaves either the old row or the new one; its stamp
/// follows in a second, and a crash between leaves the moved row unstamped
/// (decided by content, [`holds_recorded`]).
pub fn move_record(
    conn: &Connection,
    owner_id: &str,
    from: &str,
    to: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    let moved = conn
        .execute(
            "UPDATE OR REPLACE attachment_files SET path = ?3, recorded_at = ?4
             WHERE note_id = ?1 AND path = ?2",
            params![owner_id, from, to, now_ms],
        )
        .map_err(failed)?;
    if moved == 0 {
        conn.execute(
            "DELETE FROM attachment_files WHERE note_id = ?1 AND path = ?2",
            params![owner_id, to],
        )
        .map_err(failed)?;
    }
    // A rename keeps the file's stamp, so it follows the row.
    let stamped = conn
        .execute(
            "UPDATE OR REPLACE attachment_file_stamps SET path = ?3
             WHERE note_id = ?1 AND path = ?2",
            params![owner_id, from, to],
        )
        .map_err(failed)?;
    if stamped == 0 {
        conn.execute(
            "DELETE FROM attachment_file_stamps WHERE note_id = ?1 AND path = ?2",
            params![owner_id, to],
        )
        .map_err(failed)?;
    }
    Ok(())
}

/// The path this device recorded for `attachment_id` of `owner_id`
/// (`recordedFileOf`, before its disk check): the latest record when there are
/// several.
pub fn path_of(
    conn: &Connection,
    owner_id: &str,
    attachment_id: &str,
) -> Result<Option<String>, StorageError> {
    conn.query_row(
        "SELECT path FROM attachment_files
         WHERE note_id = ?1 AND attachment_id = ?2 AND path != ''
         ORDER BY recorded_at DESC, path
         LIMIT 1",
        params![owner_id, attachment_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(failed)
}
