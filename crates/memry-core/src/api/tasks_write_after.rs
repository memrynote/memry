//! Post-write task bookkeeping: activity rows, note task-line flips/removals,
//! and header-status refreshes, batched in one nested transaction.

use std::collections::HashMap;

use rusqlite::Connection;
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::note_status;
use crate::domain::note_tasks;
use crate::domain::task_activity::{self, FieldChange};
use crate::domain::task_records;
use crate::domain::tasks::{self, TaskWrite};
use crate::storage::nested_tx;
use crate::sync::versioned;

/// The source note of every live task, read **before** a write that may
/// tombstone some of them.
pub(crate) fn source_notes(
    conn: &Connection,
) -> Result<HashMap<String, (String, String)>, StorageError> {
    // From the projection: three columns of the tasks that have a source
    // note, rather than every payload parsed.
    let mut statement = conn
        .prepare(
            "SELECT id, source_note_id, title FROM tasks
              WHERE deleted_at IS NULL AND source_note_id IS NOT NULL",
        )
        .map_err(sql_failed)?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                (row.get::<_, String>(1)?, row.get::<_, String>(2)?),
            ))
        })
        .map_err(sql_failed)?;
    rows.collect::<Result<HashMap<_, _>, _>>()
        .map_err(sql_failed)
}

pub(super) fn sql_failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

/// Logs a bookkeeping step [`after`] could not do and keeps it in `missed`: the write it
/// follows has committed, so the step's failure does not fail the write.
fn noted<T, E: std::fmt::Display>(
    missed: &mut Vec<String>,
    step: &str,
    task_id: &str,
    result: Result<T, E>,
) -> Option<T> {
    result
        .map_err(|error| {
            let miss = format!("{step} of task {task_id}: {error}");
            eprintln!("memry-core: a task write landed, but its {miss}");
            missed.push(miss);
        })
        .ok()
}

/// Activity rows, note lines and header statuses for a task write. Runs inside
/// the caller's transaction when one is open (one outer commit for the whole
/// write + bookkeeping), or opens one transaction of its own otherwise. Answers
/// the steps it missed, each already logged, and the notes whose header status
/// it refreshed ([`note_status::refresh`]).
pub(crate) fn after(
    conn: &Connection,
    write: &TaskWrite,
    before: &HashMap<String, (String, String)>,
    device_id: &str,
    now_ms: i64,
) -> (Vec<String>, Vec<String>) {
    if write.is_empty() {
        return (Vec::new(), Vec::new());
    }
    let mut missed = Vec::new();
    let Some(tx) = noted(
        &mut missed,
        "bookkeeping transaction",
        "(batch)",
        nested_tx::begin(conn),
    ) else {
        return (missed, Vec::new());
    };
    let conn = &*tx;
    let mut written = write.created.clone();
    written.extend(write.changed_ids());
    let current: HashMap<String, task_records::TaskRecord> = noted(
        &mut missed,
        "record read",
        "(written)",
        task_records::by_ids(conn, &written),
    )
    .unwrap_or_default()
    .into_iter()
    .map(|task| (task.id.clone(), task))
    .collect();
    let payload_of = |task_id: &str| -> Result<Value, String> {
        let row = crate::storage::repositories::sync_items::load(conn, tasks::ITEM_TYPE, task_id)
            .map_err(|error| error.to_string())?;
        match row.and_then(|row| row.payload) {
            Some(raw) => serde_json::from_str(&raw).map_err(|error| error.to_string()),
            None => Ok(Value::Null),
        }
    };
    let mut recorded_activity = false;

    for id in &write.created {
        if let Some(task) = current.get(id) {
            let row =
                task_activity::record_created_unpruned(conn, id, &task.title, device_id, now_ms);
            if noted(&mut missed, "created activity row", id, row)
                .is_some_and(|ids| !ids.is_empty())
            {
                recorded_activity = true;
            }
        }
    }
    for prior in &write.changed {
        let payload = payload_of(&prior.task_id);
        let payload = noted(&mut missed, "payload read", &prior.task_id, payload);
        let payload = payload.unwrap_or(Value::Null);
        let news: Vec<(String, Value, Value)> = prior
            .fields
            .iter()
            .flat_map(|(field, old)| {
                let new = payload.get(field).cloned().unwrap_or(Value::Null);
                if field != "fields" {
                    return vec![(field.clone(), old.clone(), new)];
                }
                let values = versioned::plain(Some(&new));
                old.as_object()
                    .into_iter()
                    .flatten()
                    .map(|(name, before)| {
                        (
                            format!("fields.{name}"),
                            before.clone(),
                            values.get(name).cloned().unwrap_or(Value::Null),
                        )
                    })
                    .collect()
            })
            .collect();
        let (moves, updates): (Vec<_>, Vec<_>) = news
            .iter()
            .partition(|(field, _, _)| field == "projectId" || field == "parentId");
        for (group, moved) in [(moves, true), (updates, false)] {
            let changes: Vec<FieldChange<'_>> = group
                .iter()
                .map(|(field, old, new)| FieldChange { field, old, new })
                .collect();
            if changes.is_empty() {
                continue;
            }
            let (step, row) = if moved {
                (
                    "moved activity row",
                    task_activity::record_moved_unpruned(
                        conn,
                        &prior.task_id,
                        &changes,
                        device_id,
                        now_ms,
                    ),
                )
            } else {
                (
                    "updated activity row",
                    task_activity::record_updated_unpruned(
                        conn,
                        &prior.task_id,
                        &changes,
                        device_id,
                        now_ms,
                    ),
                )
            };
            if noted(&mut missed, step, &prior.task_id, row).is_some_and(|ids| !ids.is_empty()) {
                recorded_activity = true;
            }
        }
        // FR-058: a completion flip reaches the task's line in its note.
        if let Some((_, _, new)) = news.iter().find(|(field, _, _)| field == "completedAt")
            && let Some(note) = current
                .get(&prior.task_id)
                .and_then(|task| task.source_note_id.clone())
        {
            let flip = note_tasks::set_task_checked(
                conn,
                &note,
                &prior.task_id,
                !new.is_null(),
                device_id,
                now_ms,
            );
            noted(&mut missed, "note line check", &prior.task_id, flip);
        }
    }
    let status_notes = note_status::refresh(conn, write, &current, before, device_id, now_ms);
    for id in &write.deleted {
        let known = before.get(id);
        let row = task_activity::record_deleted_unpruned(
            conn,
            id,
            known.map(|(_, title)| title.as_str()),
            device_id,
            now_ms,
        );
        if noted(&mut missed, "deleted activity row", id, row).is_some_and(|ids| !ids.is_empty()) {
            recorded_activity = true;
        }
        if let Some((note, _)) = known {
            let removal = note_tasks::remove_task_lines(conn, note, id, device_id, now_ms);
            noted(&mut missed, "note line removal", id, removal);
        }
    }
    if recorded_activity {
        let pruned = task_activity::prune_expired(conn, now_ms);
        noted(&mut missed, "activity prune", "(batch)", pruned);
    }
    let commit = tx.commit();
    if noted(&mut missed, "bookkeeping commit", "(batch)", commit).is_none() {
        return (missed, Vec::new());
    }
    (missed, status_notes)
}
