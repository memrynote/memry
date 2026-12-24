//! Desktop's file text runner reads its queue through these: the oldest pending job, the jobs
//! in one status, a note's attachment jobs, and the rescan that forgets gone notes. iOS drives
//! one file at a time and reads none of them.

use rusqlite::{Connection, OptionalExtension as _, params};

use super::{
    FileTextJob, FileTextJobStatus, FileTextOwner, JOB_COLUMNS, TextSource, iso, job_row,
    validate_owner,
};
use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::storage::nested_tx;

/// Every job in `status`, oldest first.
pub fn jobs_with_status(
    conn: &Connection,
    status: FileTextJobStatus,
) -> Result<Vec<FileTextJob>, StorageError> {
    let mut stmt = conn
        .prepare_cached(&format!(
            "SELECT {JOB_COLUMNS} FROM file_text_jobs WHERE status = ?1
             ORDER BY updated_at, note_id, source"
        ))
        .map_err(failed)?;
    stmt.query_map([status.as_str()], job_row)
        .and_then(|rows| rows.collect())
        .map_err(failed)
}

/// The oldest job still owed work (`nextPendingTextJob`).
pub fn next_pending(conn: &Connection) -> Result<Option<FileTextJob>, StorageError> {
    conn.query_row(
        &format!(
            "SELECT {JOB_COLUMNS} FROM file_text_jobs WHERE status = 'pending'
             ORDER BY updated_at, note_id, source LIMIT 1"
        ),
        [],
        job_row,
    )
    .optional()
    .map_err(failed)
}

/// Attachment jobs of the given notes, or of every owner (`listAttachmentJobs`).
pub fn attachment_jobs(
    conn: &Connection,
    note_ids: Option<&[String]>,
) -> Result<Vec<TextSource>, StorageError> {
    let ids = note_ids
        .map(serde_json::to_string)
        .transpose()
        .map_err(|err| StorageError::Failed {
            what: err.to_string(),
        })?;
    let mut stmt = conn
        .prepare_cached(
            "SELECT note_id, source FROM file_text_jobs WHERE source <> ''
               AND (?1 IS NULL OR note_id IN (SELECT value FROM json_each(?1)))",
        )
        .map_err(failed)?;
    stmt.query_map([ids], |row| {
        let key: String = row.get(0)?;
        Ok(TextSource::new(
            FileTextOwner::from_storage_key(&key),
            row.get::<_, String>(1)?,
        ))
    })
    .and_then(|rows| rows.collect())
    .map_err(failed)
}

/// Queue a finished job again with every part it stored (`requeueFileTextJob`); the reader
/// decides which to replace.
pub fn requeue(conn: &Connection, of: &TextSource, now_ms: i64) -> Result<(), StorageError> {
    validate_owner(&of.owner)?;
    conn.execute(
        "UPDATE file_text_jobs SET status = 'pending', error = NULL, updated_at = ?3
         WHERE note_id = ?1 AND source = ?2",
        params![of.owner.storage_key(), of.source, iso(now_ms)?],
    )
    .map(drop)
    .map_err(failed)
}

/// Records how many pages the job's file has, before its last page is read.
pub fn set_page_count(
    conn: &Connection,
    of: &TextSource,
    page_count: u32,
) -> Result<(), StorageError> {
    validate_owner(&of.owner)?;
    conn.execute(
        "UPDATE file_text_jobs SET page_count = ?3 WHERE note_id = ?1 AND source = ?2",
        params![of.owner.storage_key(), of.source, page_count],
    )
    .map(drop)
    .map_err(failed)
}

/// Every owner key (`<id>` or `inbox:<id>`) that has a job or a part, for desktop's rescan
/// that forgets the gone notes.
pub fn note_ids(conn: &Connection) -> Result<Vec<String>, StorageError> {
    let mut stmt = conn
        .prepare_cached(
            "SELECT note_id FROM file_text_jobs UNION SELECT note_id FROM extracted_text
              ORDER BY note_id",
        )
        .map_err(failed)?;
    stmt.query_map([], |row| row.get(0))
        .and_then(|rows| rows.collect())
        .map_err(failed)
}

/// Forget every job and part of these owner keys: what Electron's cascade from `note_cache`
/// did.
pub fn delete_notes(conn: &Connection, note_ids: &[String]) -> Result<(), StorageError> {
    let ids = serde_json::to_string(note_ids).map_err(|err| StorageError::Failed {
        what: err.to_string(),
    })?;
    let tx = nested_tx::begin(conn).map_err(failed)?;
    for table in ["extracted_text", "file_text_jobs"] {
        tx.execute(
            &format!("DELETE FROM {table} WHERE note_id IN (SELECT value FROM json_each(?1))"),
            [&ids],
        )
        .map_err(failed)?;
    }
    tx.commit().map_err(failed)
}

#[cfg(test)]
#[path = "file_text_queue_tests.rs"]
mod tests;
