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

    // Corrupt rows are not projected; check the partial index `sync_items_corrupt_at`
    // first so a healthy database skips the `sync_items` scan and corrupt-task exclusion in O(1).
    let has_corrupt: bool = conn
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM sync_items WHERE corrupt_at IS NOT NULL)")
        .and_then(|mut s| s.query_row([], |row| row.get(0)))
        .map_err(failed)?;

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
                    AND s.corrupt_at IS NULL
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
        let sql = if has_corrupt {
            "SELECT 'task', t.id, je.value
               FROM tasks t, json_each(t.tags) je
              WHERE t.deleted_at IS NULL
                AND t.tags IS NOT NULL
                AND t.tags <> '[]'
                AND json_valid(t.tags)
                AND je.type = 'text'
                AND (?1 IS NULL OR tag_fold(je.value) = ?1)
                AND NOT EXISTS (
                    SELECT 1 FROM sync_items s
                     WHERE s.item_type = 'task'
                       AND s.item_id = t.id
                       AND s.corrupt_at IS NOT NULL
                )"
        } else {
            "SELECT 'task', t.id, je.value
               FROM tasks t, json_each(t.tags) je
              WHERE t.deleted_at IS NULL
                AND t.tags IS NOT NULL
                AND t.tags <> '[]'
                AND json_valid(t.tags)
                AND je.type = 'text'
                AND (?1 IS NULL OR tag_fold(je.value) = ?1)"
        };
        let mut statement = conn.prepare_cached(sql).map_err(failed)?;
        let rows = statement
            .query_map([&key], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .map_err(failed)?;
        for row in rows {
            out.push(row.map_err(failed)?);
        }
    }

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

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::storage::repositories::sync_items::{self, ApplyOutcome, InboundRecord};
    use crate::storage::{open_data, test_support::temp_dir};

    const NOW_MS: i64 = 1_796_000_000_000;

    fn inbound(
        conn: &Connection,
        item_type: &str,
        item_id: &str,
        payload: serde_json::Value,
    ) -> ApplyOutcome {
        let rec = InboundRecord {
            item_type: item_type.to_owned(),
            item_id: item_id.to_owned(),
            payload_json: serde_json::to_string(&payload).expect("json"),
            server_cursor: None,
            signer_device_id: Some("peer".to_owned()),
            updated_at: NOW_MS,
            deleted_at: None,
        };
        sync_items::apply_remote_in(conn, &rec, NOW_MS).expect("apply")
    }

    #[test]
    fn corrupt_overwrite_does_not_leak_ghost_projection_tags() {
        let dir = temp_dir("tag-carriers-corrupt");
        let db = open_data(&dir.path().join("data.db")).expect("open");
        db.call_blocking(|conn| {
            // Seed valid projected project, note, and task carrying `ghost`.
            assert_eq!(
                inbound(
                    conn,
                    "project",
                    "p-1",
                    json!({
                        "name": "P1",
                        "color": "#6366f1",
                        "position": 0,
                        "isInbox": true,
                        "statuses": [],
                        "clock": { "peer": 1 },
                        "fieldClocks": { "name": { "peer": 1 } },
                        "createdAt": "2026-01-01T00:00:00.000Z",
                        "modifiedAt": "2026-01-01T00:00:00.000Z"
                    })
                ),
                ApplyOutcome::Applied
            );
            assert_eq!(
                inbound(
                    conn,
                    "note",
                    "n-1",
                    json!({
                        "title": "Note 1",
                        "tags": ["ghost", "shared"],
                        "clock": { "peer": 1 }
                    })
                ),
                ApplyOutcome::Applied
            );
            assert_eq!(
                inbound(
                    conn,
                    "task",
                    "t-1",
                    json!({
                        "title": "Task 1",
                        "projectId": "p-1",
                        "statusId": null,
                        "priority": 1,
                        "position": 0,
                        "tags": ["ghost", "shared"],
                        "fields": {},
                        "clock": { "peer": 1 },
                        "fieldClocks": { "title": { "peer": 1 } },
                        "createdAt": "2026-01-01T00:00:00.000Z",
                        "modifiedAt": "2026-01-01T00:00:00.000Z"
                    })
                ),
                ApplyOutcome::Applied
            );

            // Overwrite both with corrupt inbound payloads (invalid `title` type) whose
            // `tags` no longer carry `ghost`, leaving stale rows in `note_tags` and `tasks`.
            assert!(matches!(
                inbound(
                    conn,
                    "note",
                    "n-1",
                    json!({
                        "title": 123,
                        "tags": ["shared", "corrupt-note-tag"],
                        "clock": { "peer": 2 }
                    })
                ),
                ApplyOutcome::Corrupt { .. }
            ));
            assert!(matches!(
                inbound(
                    conn,
                    "task",
                    "t-1",
                    json!({
                        "title": 123,
                        "projectId": "p-1",
                        "tags": ["shared", "corrupt-task-tag"],
                        "clock": { "peer": 2 }
                    })
                ),
                ApplyOutcome::Corrupt { .. }
            ));

            // Ghost tag from stale projections must not appear.
            assert!(carriers(conn, Some("ghost"))?.is_empty());

            // Shared tag appears once per item (no projection + corrupt double-counting).
            let mut shared = carriers(conn, Some("shared"))?;
            shared.sort();
            assert_eq!(
                shared,
                vec![
                    ("note".to_owned(), "n-1".to_owned(), "shared".to_owned()),
                    ("task".to_owned(), "t-1".to_owned(), "shared".to_owned()),
                ]
            );

            // Tags from the corrupt payload itself are still discovered.
            let mut all = carriers(conn, None)?;
            all.sort();
            assert_eq!(
                all,
                vec![
                    (
                        "note".to_owned(),
                        "n-1".to_owned(),
                        "corrupt-note-tag".to_owned()
                    ),
                    ("note".to_owned(), "n-1".to_owned(), "shared".to_owned()),
                    (
                        "task".to_owned(),
                        "t-1".to_owned(),
                        "corrupt-task-tag".to_owned()
                    ),
                    ("task".to_owned(), "t-1".to_owned(), "shared".to_owned()),
                ]
            );
            Ok(())
        })
        .expect("check");
    }
}
