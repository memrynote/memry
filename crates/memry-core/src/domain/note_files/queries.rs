//! Read queries over `note_files` separated from the mutation surface to keep
//! `note_files.rs` under the line ceiling.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{Connection, params};

use super::{COLUMNS, NoteFile, failed, row_to_file};
use crate::api::errors::StorageError;

/// The markdown rows of tombstoned notes and journal days, by path, each with whether its note
/// is owed a move ([`crate::domain::notes::identity::owed_places`]): files a deletion on
/// another device, or one whose file operation a crash cut short, left in the vault. A note
/// this vault has no record of is not among them: its record may not have arrived yet, and
/// a file is not given up on an absence. An owed one is the caller's to decide: a crossing a
/// crash cut short leaves its record deleted and owed, and its file is the item the next
/// crossing makes, not a deleted one's (#4258). A tombstoned `notes` row whose id a live journal
/// day holds is not among them: the id reads as the day (the invariant on `unfiled`'s query, #5786).
pub fn rows_of_deleted_notes(conn: &Connection) -> Result<Vec<(NoteFile, bool)>, StorageError> {
    // Drive from the partial deleted-row indexes (`idx_notes_deleted` and
    // `idx_journal_entries_deleted`, migration 0062) instead of scanning every
    // `note_files` row with 3 correlated subqueries per row. `UNION` preserves
    // single-row semantics if an id is tombstoned in both tables; `CROSS JOIN`
    // keeps `deleted_ids` as the outer loop before and after `ANALYZE`.
    let mut statement = conn
        .prepare_cached(&format!(
            "WITH deleted_ids(id) AS (
               SELECT n.id FROM notes n
                WHERE n.deleted_at IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM journal_entries d
                                   WHERE d.id = n.id AND d.deleted_at IS NULL)
               UNION
               SELECT j.id FROM journal_entries j
                WHERE j.deleted_at IS NOT NULL
             )
             SELECT {COLUMNS},
                    EXISTS (SELECT 1 FROM note_place_owed o WHERE o.note_id = f.note_id)
               FROM deleted_ids d
               CROSS JOIN note_files f ON f.note_id = d.id
               LEFT JOIN note_file_hashes h ON h.note_id = f.note_id
              WHERE f.file_type = 'markdown'
              ORDER BY f.path"
        ))
        .map_err(failed)?;
    statement
        .query_map([], |row| Ok((row_to_file(row)?, row.get(9)?)))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

/// The paths of the `file_type` rows whose file name, lowercased, is one of `names`, grouped
/// by that name, each group in path order. For the vault tier's embed lookup
/// (`lookupByFilenames` of `vault/resolve-embed.ts`). Reads only the requested `file_type`
/// slice through the covering `idx_note_files_type_path` index (migration 0062).
pub fn by_filename_lower(
    conn: &Connection,
    file_type: &str,
    names: &BTreeSet<String>,
) -> Result<BTreeMap<String, Vec<String>>, StorageError> {
    let mut found: BTreeMap<String, Vec<String>> = BTreeMap::new();
    if names.is_empty() {
        return Ok(found);
    }
    let (min_len, max_len) = names.iter().fold((usize::MAX, 0usize), |(lo, hi), n| {
        (lo.min(n.len()), hi.max(n.len()))
    });
    let mut statement = conn
        .prepare_cached("SELECT path FROM note_files WHERE file_type = ?1 ORDER BY path")
        .map_err(failed)?;
    let mut rows = statement.query(params![file_type]).map_err(failed)?;
    let mut ascii_buf = String::new();
    while let Some(row) = rows.next().map_err(failed)? {
        let path = row
            .get_ref(0)
            .and_then(|v| Ok(v.as_str()?))
            .map_err(failed)?;
        let raw_name = path.rsplit('/').next().unwrap_or(path);
        if raw_name.is_ascii() {
            if raw_name.len() < min_len || raw_name.len() > max_len {
                continue;
            }
            ascii_buf.clear();
            ascii_buf.push_str(raw_name);
            ascii_buf.make_ascii_lowercase();
            if let Some(key) = names.get(&ascii_buf) {
                found.entry(key.clone()).or_default().push(path.to_owned());
            }
        } else {
            let lowered = raw_name.to_lowercase();
            if names.contains(&lowered) {
                found.entry(lowered).or_default().push(path.to_owned());
            }
        }
    }
    Ok(found)
}
