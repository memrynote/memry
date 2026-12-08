//! The note list's task ids: each row's `task_ids`, which [`super::measure`] fills from the
//! body in document order, read for a page of notes at once.

use std::collections::HashMap;

use rusqlite::{Connection, params};

use super::{json, strings};
use crate::api::errors::StorageError;
use crate::domain::notes::failed;

/// The task ids of each note among `note_ids` that has a row, in the order its body lists
/// them (`note_cache.task_ids`, as `listNotesFromCache` reads it). A note with no row is left
/// out: the index has not measured its file. One statement, each row read by its key.
pub fn task_ids_of(
    index: &Connection,
    note_ids: &[String],
) -> Result<HashMap<String, Vec<String>>, StorageError> {
    let mut statement = index
        .prepare(
            "SELECT note_id, task_ids FROM note_stats
             WHERE note_id IN (SELECT value FROM json_each(?1))",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![json(note_ids)?], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(failed)?;
    let mut out = HashMap::new();
    for row in rows {
        let (note_id, task_ids) = row.map_err(failed)?;
        out.insert(note_id, strings(&task_ids)?);
    }
    Ok(out)
}
