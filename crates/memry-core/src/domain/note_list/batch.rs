//! Chunked `IN (...)` batch lookups matching [`super::by_id`]'s liveness and `note_files` join
//! without running `TAGS_COLUMN` or `ICON_COLOR_COLUMN` per row.

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, params_from_iter};

use crate::api::errors::StorageError;
use crate::domain::notes::failed;

/// Maximum `note_id`s per `IN (?, ...)` chunk (stays well below SQLite's variable cap).
const ID_CHUNK_SIZE: usize = 500;

/// Minimal fields needed to verify and title a listed note or file on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoteFileRef {
    pub title: String,
    pub path: String,
    pub file_type: String,
    pub attachment_id: Option<String>,
}

/// Live note titles for `ids` that have a `note_files` row (matching [`super::by_id`]:
/// `notes` only, never journals, `deleted_at IS NULL`).
pub fn titles_by_ids(
    conn: &Connection,
    ids: &[&str],
) -> Result<HashMap<String, String>, StorageError> {
    let unique = dedup(ids);
    let mut out = HashMap::with_capacity(unique.len());
    for chunk in unique.chunks(ID_CHUNK_SIZE) {
        let ph = placeholder_list(chunk.len());
        let mut statement = conn
            .prepare(&format!(
                "SELECT n.id, n.title
                   FROM notes n
                   JOIN note_files f ON f.note_id = n.id
                  WHERE n.deleted_at IS NULL AND n.id IN ({ph})"
            ))
            .map_err(failed)?;
        let rows = statement
            .query_map(params_from_iter(chunk.iter()), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(failed)?;
        for row in rows {
            let (id, title) = row.map_err(failed)?;
            out.insert(id, title);
        }
    }
    Ok(out)
}

/// Live note file references for `ids` that have a `note_files` row (matching [`super::by_id`]).
pub fn file_refs_by_ids(
    conn: &Connection,
    ids: &[&str],
) -> Result<HashMap<String, NoteFileRef>, StorageError> {
    let unique = dedup(ids);
    let mut out = HashMap::with_capacity(unique.len());
    for chunk in unique.chunks(ID_CHUNK_SIZE) {
        let ph = placeholder_list(chunk.len());
        let mut statement = conn
            .prepare(&format!(
                "SELECT n.id, n.title, f.path, f.file_type, n.attachment_id
                   FROM notes n
                   JOIN note_files f ON f.note_id = n.id
                  WHERE n.deleted_at IS NULL AND n.id IN ({ph})"
            ))
            .map_err(failed)?;
        let rows = statement
            .query_map(params_from_iter(chunk.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    NoteFileRef {
                        title: row.get(1)?,
                        path: row.get(2)?,
                        file_type: row.get(3)?,
                        attachment_id: row.get(4)?,
                    },
                ))
            })
            .map_err(failed)?;
        for row in rows {
            let (id, info) = row.map_err(failed)?;
            out.insert(id, info);
        }
    }
    Ok(out)
}

fn dedup<'a>(ids: &[&'a str]) -> Vec<&'a str> {
    let mut seen = HashSet::with_capacity(ids.len());
    ids.iter().copied().filter(|id| seen.insert(*id)).collect()
}

fn placeholder_list(count: usize) -> String {
    let mut out = String::with_capacity(count.saturating_mul(2));
    for i in 0..count {
        if i > 0 {
            out.push(',');
        }
        out.push('?');
    }
    out
}
