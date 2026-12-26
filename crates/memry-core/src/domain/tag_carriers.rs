//! Fast lookup of `(item_type, item_id, tag)` tag carriers from the projected
//! `note_tags` and `tasks` tables, with an indexed fallback for any unprojected
//! corrupt rows in `sync_items`.

use rusqlite::Connection;

use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::domain::tags;

/// `(item_type, item_id, tag)` for every tag entry on a live note, journal or
/// task; optionally only entries matching `only`.
pub(crate) fn carriers(
    conn: &Connection,
    only: Option<&str>,
) -> Result<Vec<(String, String, String)>, StorageError> {
    carriers_of(conn, &["note", "journal", "task"], only)
}

/// [`carriers`] scoped to `types`, avoiding scanning unrelated tables or full
/// `sync_items` JSON payloads.
pub(crate) fn carriers_of(
    conn: &Connection,
    types: &[&str],
    only: Option<&str>,
) -> Result<Vec<(String, String, String)>, StorageError> {
    let want_docs = types.iter().any(|t| *t == "note" || *t == "journal");
    let want_tasks = types.contains(&"task");
    let key = only.map(tags::fold);
    let mut out = Vec::new();

    if want_docs {
        // `CROSS JOIN` pins `note_tags` as the outer loop so `tag_fold(nt.tag)`
        // filters before point-probing `sync_items`'s primary key.
        let mut statement = conn
            .prepare_cached(
                "SELECT s.item_type, nt.note_id, nt.tag
                   FROM note_tags nt
                  CROSS JOIN sync_items s
                     ON s.item_type IN ('note', 'journal') AND s.item_id = nt.note_id
                  WHERE nt.deleted_at IS NULL
                    AND s.deleted_at IS NULL
                    AND s.payload IS NOT NULL
                    AND (?1 IS NULL OR tag_fold(nt.tag) = ?1)",
            )
            .map_err(failed)?;
        let rows = statement
            .query_map([&key], |row| {
                Ok((row.get::<_, String>(0)?, row.get(1)?, row.get(2)?))
            })
            .map_err(failed)?;
        for row in rows {
            let row = row.map_err(failed)?;
            if types.contains(&row.0.as_str()) {
                out.push(row);
            }
        }
    }

    if want_tasks {
        let mut statement = conn
            .prepare_cached(
                "SELECT 'task', t.id, je.value
                   FROM tasks t, json_each(t.tags) je
                  WHERE t.deleted_at IS NULL
                    AND t.tags IS NOT NULL
                    AND t.tags <> '[]'
                    AND json_valid(t.tags)
                    AND je.type = 'text'
                    AND (?1 IS NULL OR tag_fold(je.value) = ?1)",
            )
            .map_err(failed)?;
        let rows = statement
            .query_map([&key], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .map_err(failed)?;
        for row in rows {
            out.push(row.map_err(failed)?);
        }
    }

    // Corrupt rows are not projected; check the partial index `sync_items_corrupt_at`
    // first so a healthy database skips the `sync_items` scan in O(1).
    let has_corrupt: bool = conn
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM sync_items WHERE corrupt_at IS NOT NULL)")
        .and_then(|mut s| s.query_row([], |row| row.get(0)))
        .map_err(failed)?;
    if has_corrupt {
        let mut statement = conn
            .prepare_cached(
                "SELECT s.item_type, s.item_id, t.value
                   FROM sync_items s, json_each(s.payload, '$.tags') t
                  WHERE s.corrupt_at IS NOT NULL
                    AND s.item_type IN ('note', 'journal', 'task')
                    AND s.deleted_at IS NULL
                    AND s.payload IS NOT NULL
                    AND json_valid(s.payload)
                    AND json_type(s.payload, '$.tags') = 'array'
                    AND t.type = 'text'
                    AND (?1 IS NULL OR tag_fold(t.value) = ?1)",
            )
            .map_err(failed)?;
        let rows = statement
            .query_map([&key], |row| {
                Ok((row.get::<_, String>(0)?, row.get(1)?, row.get(2)?))
            })
            .map_err(failed)?;
        for row in rows {
            let row = row.map_err(failed)?;
            if types.contains(&row.0.as_str()) {
                out.push(row);
            }
        }
    }

    Ok(out)
}
