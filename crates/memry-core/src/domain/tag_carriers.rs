//! Fast lookup of `(item_type, item_id, tag)` tag carriers and aggregated
//! `tag_admin::list` counts from the unified pre-folded `note_tag_index` and
//! `task_tags` tables, with an indexed fallback for any unprojected corrupt
//! rows in `sync_items`.

use std::collections::BTreeMap;

use rusqlite::Connection;

use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::domain::reads_tags::{cmp_nocase, col_str};
use crate::domain::tag_admin::{self, TagSummary};
use crate::domain::tags;
use crate::storage::tag_folds;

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
    let use_folded = !tag_folds::has_owed(conn)?;

    if want_docs {
        if use_folded && !has_corrupt {
            let sql = if key.is_some() {
                "SELECT nt.sync_kind, nt.note_id, nt.tag
                   FROM note_tag_index nt
                  WHERE nt.tag_folded = ?1 AND nt.source = 0 AND nt.sync_kind > 0"
            } else {
                "SELECT nt.sync_kind, nt.note_id, nt.tag
                   FROM note_tag_index nt
                  WHERE nt.source = 0 AND nt.sync_kind > 0"
            };
            let mut statement = conn.prepare_cached(sql).map_err(failed)?;
            let read_row = |row: &rusqlite::Row<'_>| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            };
            let rows = if key.is_some() {
                statement
                    .query_map([&key], read_row)
                    .map_err(failed)?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(failed)?
            } else {
                statement
                    .query_map([], read_row)
                    .map_err(failed)?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(failed)?
            };
            let want_journal = types.contains(&"journal");
            let want_note = types.contains(&"note");
            for (sync_kind, note_id, tag) in rows {
                if (sync_kind & 2) != 0 && want_journal {
                    out.push(("journal".to_owned(), note_id.clone(), tag.clone()));
                }
                if (sync_kind & 1) != 0 && want_note {
                    out.push(("note".to_owned(), note_id, tag));
                }
            }
        } else {
            let sql = match (use_folded, key.is_some()) {
                (true, true) => {
                    "SELECT s.item_type, nt.note_id, nt.tag
                       FROM note_tag_index nt
                      CROSS JOIN sync_items s
                         ON s.item_type IN ('note', 'journal') AND s.item_id = nt.note_id
                      WHERE nt.tag_folded = ?1 AND nt.source = 0
                        AND s.deleted_at IS NULL AND s.corrupt_at IS NULL AND s.payload IS NOT NULL"
                }
                (true, false) => {
                    "SELECT s.item_type, nt.note_id, nt.tag
                       FROM note_tag_index nt
                      CROSS JOIN sync_items s
                         ON s.item_type IN ('note', 'journal') AND s.item_id = nt.note_id
                      WHERE nt.source = 0
                        AND s.deleted_at IS NULL AND s.corrupt_at IS NULL AND s.payload IS NOT NULL"
                }
                (false, _) => {
                    "SELECT s.item_type, nt.note_id, nt.tag
                       FROM note_tags nt
                      CROSS JOIN sync_items s
                         ON s.item_type IN ('note', 'journal') AND s.item_id = nt.note_id
                      WHERE nt.deleted_at IS NULL AND s.deleted_at IS NULL
                        AND s.corrupt_at IS NULL AND s.payload IS NOT NULL
                        AND (?1 IS NULL OR tag_fold(nt.tag) = ?1)"
                }
            };
            let mut statement = conn.prepare_cached(sql).map_err(failed)?;
            let read_row =
                |row: &rusqlite::Row<'_>| Ok((row.get::<_, String>(0)?, row.get(1)?, row.get(2)?));
            let rows = if use_folded && key.is_none() {
                statement
                    .query_map([], read_row)
                    .map_err(failed)?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(failed)?
            } else {
                statement
                    .query_map([&key], read_row)
                    .map_err(failed)?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(failed)?
            };
            for row in rows {
                if types.contains(&row.0.as_str()) {
                    out.push(row);
                }
            }
        }
    }

    if want_tasks {
        let sql = match (use_folded, key.is_some(), has_corrupt) {
            (true, true, false) => {
                "SELECT 'task', tt.task_id, tt.tag
                   FROM task_tags tt
                  WHERE tt.tag_folded = ?1 AND tt.sync_live = 1"
            }
            (true, true, true) => {
                "SELECT 'task', tt.task_id, tt.tag
                   FROM task_tags tt
                  WHERE tt.tag_folded = ?1
                    AND tt.sync_live = 1
                    AND NOT EXISTS (
                        SELECT 1 FROM sync_items s
                         WHERE s.item_type = 'task'
                           AND s.item_id = tt.task_id
                           AND s.corrupt_at IS NOT NULL
                    )"
            }
            (true, false, false) => {
                "SELECT 'task', tt.task_id, tt.tag FROM task_tags tt WHERE tt.sync_live = 1"
            }
            (true, false, true) => {
                "SELECT 'task', tt.task_id, tt.tag
                   FROM task_tags tt
                  WHERE tt.sync_live = 1
                    AND NOT EXISTS (
                        SELECT 1 FROM sync_items s
                         WHERE s.item_type = 'task'
                           AND s.item_id = tt.task_id
                           AND s.corrupt_at IS NOT NULL
                    )"
            }
            (false, _, true) => {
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
            }
            (false, _, false) => {
                "SELECT 'task', t.id, je.value
                   FROM tasks t, json_each(t.tags) je
                  WHERE t.deleted_at IS NULL
                    AND t.tags IS NOT NULL
                    AND t.tags <> '[]'
                    AND json_valid(t.tags)
                    AND je.type = 'text'
                    AND (?1 IS NULL OR tag_fold(je.value) = ?1)"
            }
        };
        let mut statement = conn.prepare_cached(sql).map_err(failed)?;
        if use_folded && key.is_none() {
            let rows = statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
                .map_err(failed)?;
            for row in rows {
                out.push(row.map_err(failed)?);
            }
        } else {
            let rows = statement
                .query_map([&key], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
                .map_err(failed)?;
            for row in rows {
                out.push(row.map_err(failed)?);
            }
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

/// Fast streaming `tag_admin::list` over the pre-sorted `note_tag_index` and
/// `task_tags` B-trees when no corrupt `sync_items` rows and no unsettled
/// non-ASCII folds exist. Zero joins and zero SQLite temp B-trees.
/// Returns `Ok(None)` when the caller should run the fallback path.
pub(crate) fn list_summary(conn: &Connection) -> Result<Option<Vec<TagSummary>>, StorageError> {
    let has_corrupt: bool = conn
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM sync_items WHERE corrupt_at IS NOT NULL)")
        .and_then(|mut s| s.query_row([], |row| row.get(0)))
        .map_err(failed)?;
    if has_corrupt || tag_folds::has_owed(conn)? || tag_folds::has_padded(conn)? {
        return Ok(None);
    }

    let mut by_fold: BTreeMap<String, TagSummary> = BTreeMap::new();
    {
        // PK `(tag_folded, note_id, source, tag)` satisfies `ORDER BY tag_folded, note_id`
        // with zero SQLite temp B-trees and zero per-row joins.
        let mut stmt = conn
            .prepare_cached(
                "SELECT tag_folded, note_id, sync_kind, tag
                   FROM note_tag_index
                  WHERE sync_kind > 0
                  ORDER BY tag_folded, note_id",
            )
            .map_err(failed)?;
        let mut rows = stmt.query([]).map_err(failed)?;
        let mut has_cur = false;
        let mut cur_fold = String::new();
        let mut cur_note = String::new();
        let mut min_tag = String::new();
        let mut notes: i64 = 0;
        let mut journals: i64 = 0;
        let flush_doc = |by_fold: &mut BTreeMap<String, TagSummary>,
                         fold: &str,
                         name: String,
                         n: i64,
                         j: i64| {
            let entry = by_fold
                .entry(fold.trim().to_owned())
                .or_insert_with(|| TagSummary {
                    name,
                    color: None,
                    icon: None,
                    notes: 0,
                    journals: 0,
                    tasks: 0,
                });
            entry.notes += n;
            entry.journals += j;
        };
        while let Some(row) = rows.next().map_err(failed)? {
            let fold = col_str(row, 0)?;
            if fold.trim() != fold {
                return Ok(None);
            }
            let note_id = col_str(row, 1)?;
            let sync_kind = row.get::<_, i64>(2).map_err(failed)?;
            let tag = col_str(row, 3)?;
            if !has_cur || fold != cur_fold {
                if has_cur {
                    flush_doc(
                        &mut by_fold,
                        &cur_fold,
                        std::mem::take(&mut min_tag),
                        notes,
                        journals,
                    );
                }
                has_cur = true;
                cur_fold.clear();
                cur_fold.push_str(fold);
                cur_note.clear();
                cur_note.push_str(note_id);
                min_tag.clear();
                min_tag.push_str(tag);
                // Dual note+journal carrier (#5730) counts under `journals`, matching `origin/main`.
                journals = i64::from((sync_kind & 2) != 0);
                notes = i64::from((sync_kind & 2) == 0);
            } else {
                if note_id != cur_note {
                    cur_note.clear();
                    cur_note.push_str(note_id);
                    if (sync_kind & 2) != 0 {
                        journals += 1;
                    } else {
                        notes += 1;
                    }
                }
                if cmp_nocase(tag, &min_tag).is_lt() {
                    min_tag.clear();
                    min_tag.push_str(tag);
                }
            }
        }
        if has_cur {
            flush_doc(&mut by_fold, &cur_fold, min_tag, notes, journals);
        }
    }
    {
        // PK `(tag_folded, task_id, tag)` satisfies `ORDER BY tag_folded, task_id`.
        let mut stmt = conn
            .prepare_cached(
                "SELECT tag_folded, task_id, tag
                   FROM task_tags
                  WHERE sync_live = 1
                  ORDER BY tag_folded, task_id",
            )
            .map_err(failed)?;
        let mut rows = stmt.query([]).map_err(failed)?;
        let mut has_cur = false;
        let mut cur_fold = String::new();
        let mut cur_task = String::new();
        let mut min_tag = String::new();
        let mut tasks: i64 = 0;
        let flush_task =
            |by_fold: &mut BTreeMap<String, TagSummary>, fold: &str, name: String, t: i64| {
                let entry = by_fold
                    .entry(fold.trim().to_owned())
                    .or_insert_with(|| TagSummary {
                        name,
                        color: None,
                        icon: None,
                        notes: 0,
                        journals: 0,
                        tasks: 0,
                    });
                entry.tasks += t;
            };
        while let Some(row) = rows.next().map_err(failed)? {
            let fold = col_str(row, 0)?;
            if fold.trim() != fold {
                return Ok(None);
            }
            let task_id = col_str(row, 1)?;
            let tag = col_str(row, 2)?;
            if !has_cur || fold != cur_fold {
                if has_cur {
                    flush_task(&mut by_fold, &cur_fold, std::mem::take(&mut min_tag), tasks);
                }
                has_cur = true;
                cur_fold.clear();
                cur_fold.push_str(fold);
                cur_task.clear();
                cur_task.push_str(task_id);
                min_tag.clear();
                min_tag.push_str(tag);
                tasks = 1;
            } else {
                if task_id != cur_task {
                    cur_task.clear();
                    cur_task.push_str(task_id);
                    tasks += 1;
                }
                if tag < min_tag.as_str() {
                    min_tag.clear();
                    min_tag.push_str(tag);
                }
            }
        }
        if has_cur {
            flush_task(&mut by_fold, &cur_fold, min_tag, tasks);
        }
    }
    for (key, definition) in tag_admin::definitions(conn)? {
        let entry = by_fold.entry(key).or_insert_with(|| TagSummary {
            name: definition.id.clone(),
            color: None,
            icon: None,
            notes: 0,
            journals: 0,
            tasks: 0,
        });
        entry.color = Some(definition.color);
        entry.icon = definition.icon;
    }
    let mut out: Vec<TagSummary> = by_fold.into_values().collect();
    out.sort_by(|a, b| {
        (b.notes + b.journals + b.tasks)
            .cmp(&(a.notes + a.journals + a.tasks))
            .then_with(|| tags::fold(&a.name).cmp(&tags::fold(&b.name)))
    });
    Ok(Some(out))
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
