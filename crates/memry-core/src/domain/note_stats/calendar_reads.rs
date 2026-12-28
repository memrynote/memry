//! Batched journal calendar reads over `note_stats`: one `json_each` PK lookup
//! for a year or month of journal days instead of one pool checkout per day.

use std::collections::HashMap;

use rusqlite::{Connection, params};

use super::{FileTags, json, strings};
use crate::api::errors::StorageError;
use crate::domain::notes::failed;

/// Counts (and optional tag metadata) of one indexed day file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DayStats {
    pub word_count: u32,
    pub character_count: u32,
    pub file: Option<FileTags>,
}

/// Reads counts (and, when `include_tags` is true, `header_tags` + `file_hash`)
/// for every note in `note_ids` that has a `note_stats` row, in one statement.
/// Notes without a row are omitted; an empty slice issues zero SQL statements.
pub fn day_stats_of(
    index: &Connection,
    note_ids: &[String],
    include_tags: bool,
) -> Result<HashMap<String, DayStats>, StorageError> {
    if note_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let ids_json = json(note_ids)?;
    let mut out = HashMap::with_capacity(note_ids.len());
    if include_tags {
        let mut stmt = index
            .prepare_cached(
                "SELECT note_id, word_count, character_count, header_tags, file_hash
                   FROM note_stats
                  WHERE note_id IN (SELECT value FROM json_each(?1))",
            )
            .map_err(failed)?;
        let rows = stmt
            .query_map(params![ids_json], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, u32>(1)?,
                    row.get::<_, u32>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                ))
            })
            .map_err(failed)?;
        for row in rows {
            let (note_id, word_count, character_count, raw_tags, file_hash) =
                row.map_err(failed)?;
            out.insert(
                note_id,
                DayStats {
                    word_count,
                    character_count,
                    file: Some(FileTags {
                        header_tags: strings(&raw_tags)?,
                        word_count,
                        file_hash,
                    }),
                },
            );
        }
    } else {
        let mut stmt = index
            .prepare_cached(
                "SELECT note_id, word_count, character_count
                   FROM note_stats
                  WHERE note_id IN (SELECT value FROM json_each(?1))",
            )
            .map_err(failed)?;
        let rows = stmt
            .query_map(params![ids_json], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, u32>(1)?,
                    row.get::<_, u32>(2)?,
                ))
            })
            .map_err(failed)?;
        for row in rows {
            let (note_id, word_count, character_count) = row.map_err(failed)?;
            out.insert(
                note_id,
                DayStats {
                    word_count,
                    character_count,
                    file: None,
                },
            );
        }
    }
    Ok(out)
}
