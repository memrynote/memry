//! SQLite reads behind [`super`]: full-vault reads for the settings lists and indexed batched
//! reads (`json_each`) for [`super::note_sync_states`].

use std::collections::HashMap;

use rusqlite::{Connection, params};

use super::{LargeNoteCandidate, NoteMeta, Pushes, Waiting, failed};
use crate::api::errors::StorageError;
use crate::sync::outbox::OP_CRDT_UPDATE;

/// Live syncing markdown notes that may meet or exceed `min_file_size`:
///
/// 1. rows in `note_large_files` (`> 1 MiB` large-file class, where the consumer
///    intentionally skips `lane.put` and leaves `note_files.file_size` at the
///    smaller size the CRDT document last took),
/// 2. rows with `file_size IS NULL` (unmeasured / imported), and
/// 3. rows with `file_size >= min_file_size`.
///
/// `UNION` deduplicates candidates present in multiple branches; `CROSS JOIN`
/// pins the tiny candidate set as the outer loop so SQLite never scans
/// `note_files`.
pub(super) fn large_note_candidates(
    conn: &Connection,
    min_file_size: i64,
) -> Result<Vec<LargeNoteCandidate>, StorageError> {
    let mut statement = conn
        .prepare_cached(
            "SELECT f.note_id, COALESCE(n.title, j.date, ''), f.path
               FROM (
                 SELECT note_id FROM note_large_files
                 UNION
                 SELECT note_id
                   FROM note_files
                  WHERE file_type = 'markdown' AND local_only = 0 AND file_size IS NULL
                 UNION
                 SELECT note_id
                   FROM note_files
                  WHERE file_type = 'markdown' AND local_only = 0 AND file_size >= ?1
               ) c
               CROSS JOIN note_files f ON f.note_id = c.note_id
               LEFT JOIN notes n ON n.id = f.note_id
               LEFT JOIN journal_entries j ON j.id = f.note_id
              WHERE f.file_type = 'markdown' AND f.local_only = 0
                AND n.deleted_at IS NULL AND j.deleted_at IS NULL",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![min_file_size], |row| {
            Ok(LargeNoteCandidate {
                id: row.get(0)?,
                meta: NoteMeta {
                    title: row.get(1)?,
                    path: row.get(2)?,
                    file_type: "markdown".to_owned(),
                    local_only: false,
                },
            })
        })
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}

/// Live notes and journal days with a file row.
pub(super) fn all_notes(conn: &Connection) -> Result<HashMap<String, NoteMeta>, StorageError> {
    let mut statement = conn
        .prepare_cached(
            "SELECT f.note_id, COALESCE(n.title, j.date, ''), f.path, f.file_type, f.local_only
               FROM note_files f
               LEFT JOIN notes n ON n.id = f.note_id
               LEFT JOIN journal_entries j ON j.id = f.note_id
              WHERE n.deleted_at IS NULL AND j.deleted_at IS NULL",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                NoteMeta {
                    title: row.get(1)?,
                    path: row.get(2)?,
                    file_type: row.get(3)?,
                    local_only: row.get::<_, i64>(4)? != 0,
                },
            ))
        })
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}

/// Live notes and journal days among `ids_json` (a JSON array of note ids), mapped to
/// `local_only`.
pub(super) fn live_notes_for_ids(
    conn: &Connection,
    ids_json: &str,
) -> Result<HashMap<String, bool>, StorageError> {
    let mut statement = conn
        .prepare_cached(
            "SELECT f.note_id, f.local_only
               FROM note_files f
               LEFT JOIN notes n ON n.id = f.note_id
               LEFT JOIN journal_entries j ON j.id = f.note_id
              WHERE f.note_id IN (SELECT value FROM json_each(?1))
                AND n.deleted_at IS NULL AND j.deleted_at IS NULL",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map([ids_json], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? != 0))
        })
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}

fn waiting_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<(String, bool, i64)> {
    Ok((
        row.get::<_, String>(0)?,
        row.get::<_, bool>(1)?,
        row.get::<_, i64>(2)?,
    ))
}

fn merge_waiting_rows<I>(rows: I, found: &mut HashMap<String, Waiting>) -> Result<(), StorageError>
where
    I: Iterator<Item = rusqlite::Result<(String, bool, i64)>>,
{
    for row in rows {
        let (id, body, at) = row.map_err(failed)?;
        let entry = found.entry(id).or_default();
        let slot = if body {
            &mut entry.body
        } else {
            &mut entry.record
        };
        *slot = Some(slot.map_or(at, |held| held.min(at)));
    }
    Ok(())
}

/// Oldest waiting change of each kind across every note.
pub(super) fn all_waiting(conn: &Connection) -> Result<HashMap<String, Waiting>, StorageError> {
    let mut found: HashMap<String, Waiting> = HashMap::new();
    let mut queued = conn
        .prepare_cached(
            "SELECT item_id, op = ?1, MIN(enqueued_at) FROM outbox
              WHERE item_type IN ('note', 'journal')
              GROUP BY item_id, op = ?1",
        )
        .map_err(failed)?;
    let rows = queued
        .query_map(params![OP_CRDT_UPDATE], waiting_row)
        .map_err(failed)?;
    merge_waiting_rows(rows, &mut found)?;
    for (id, at) in crate::domain::owed_file_body::all_recorded(conn)? {
        found.entry(id).or_default().file_not_taken = Some(at);
    }
    Ok(found)
}

/// Oldest waiting change of each kind for the notes in `ids_json`.
pub(super) fn waiting_for_ids(
    conn: &Connection,
    ids_json: &str,
) -> Result<HashMap<String, Waiting>, StorageError> {
    let mut found: HashMap<String, Waiting> = HashMap::new();
    let mut queued = conn
        .prepare_cached(
            "SELECT item_id, op = ?2, MIN(enqueued_at) FROM outbox
              WHERE item_type IN ('note', 'journal')
                AND item_id IN (SELECT value FROM json_each(?1))
              GROUP BY item_id, op = ?2",
        )
        .map_err(failed)?;
    let rows = queued
        .query_map(params![ids_json, OP_CRDT_UPDATE], waiting_row)
        .map_err(failed)?;
    merge_waiting_rows(rows, &mut found)?;
    for (id, at) in crate::domain::owed_file_body::recorded_at_many(conn, ids_json)? {
        found.entry(id).or_default().file_not_taken = Some(at);
    }
    Ok(found)
}

fn push_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<(String, Pushes)> {
    Ok((
        row.get::<_, String>(0)?,
        Pushes {
            sent: row.get(1)?,
            confirmed: row.get(2)?,
            failed: row.get(3)?,
            rejected: row.get(4)?,
            snapshot: row.get(5)?,
        },
    ))
}

/// All `note_body_sync` rows.
pub(super) fn all_pushes(conn: &Connection) -> Result<HashMap<String, Pushes>, StorageError> {
    let mut statement = conn
        .prepare_cached(
            "SELECT note_id, last_sent_at, last_confirmed_at, last_failed_at,
                    last_rejected_at, last_snapshot_at
               FROM note_body_sync",
        )
        .map_err(failed)?;
    let rows = statement.query_map([], push_row).map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}

/// `note_body_sync` rows for the notes in `ids_json`.
pub(super) fn pushes_for_ids(
    conn: &Connection,
    ids_json: &str,
) -> Result<HashMap<String, Pushes>, StorageError> {
    let mut statement = conn
        .prepare_cached(
            "SELECT note_id, last_sent_at, last_confirmed_at, last_failed_at,
                    last_rejected_at, last_snapshot_at
               FROM note_body_sync
              WHERE note_id IN (SELECT value FROM json_each(?1))",
        )
        .map_err(failed)?;
    let rows = statement.query_map([ids_json], push_row).map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}
