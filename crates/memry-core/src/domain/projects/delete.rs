//! Project delete (D2): the project's tasks are deleted or moved to the
//! Inbox, each through its own task write, then the project is tombstoned and
//! its name removed from every linked markdown note.

use std::collections::HashMap;

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;
use crate::storage::nested_tx;
use crate::storage::repositories::Change;
use crate::sync::field_merge::TASK_SYNCABLE_FIELDS;
use crate::sync::outbox::{self, Durable};

use super::super::notes::{self, failed};
use super::super::tasks;
use super::{
    ITEM_TYPE, equivalent_status_from, inbox, links, require_live, status_by_id, statuses,
};

/// What happens to a deleted project's tasks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskDisposition {
    /// Each task moves to the Inbox, onto the equivalent status there.
    MoveToInbox,
    /// Each task is deleted — desktop's only behaviour.
    Delete,
}

/// Deletes the project (`deleteProject`). The Inbox cannot be deleted.
///
/// Its tasks — completed, archived and subtasks included — are deleted or
/// moved to the Inbox first, each through its own task write. Desktop only
/// deletes; moving is the phone's second option, and a moved task takes the
/// Inbox's equivalent status ([`super::equivalent_status`]), exactly as a
/// desktop project change does. The project is tombstoned after its tasks, and
/// its name is then removed from every linked markdown note
/// (`propagateProjectDelete`). Everything commits in one transaction.
pub fn delete(
    conn: &Connection,
    project_id: &str,
    disposition: TaskDisposition,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<()>, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let project = require_live(&tx, project_id)?;
    let note_ids = links::markdown_note_ids(&tx, project_id)?;
    let deleted = delete_leaving_notes(&tx, project_id, disposition, device_id, now_ms)?;
    links::remove_name_from_notes(&tx, &note_ids, &project.name, device_id, now_ms)?;
    tx.commit().map_err(failed)?;
    Ok(deleted)
}

/// [`delete`] without the name leaving the linked notes: for a shell that rewrites each note
/// itself through its own property writer, from the [`super::targets`] it took before.
pub fn delete_leaving_notes(
    conn: &Connection,
    project_id: &str,
    disposition: TaskDisposition,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<()>, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let project = require_live(&tx, project_id)?;
    if project.is_inbox {
        return Err(StorageError::Invalid {
            what: "cannot delete the inbox project".to_owned(),
        });
    }
    let target = match disposition {
        TaskDisposition::Delete => None,
        TaskDisposition::MoveToInbox => {
            let inbox = inbox(&tx)?.ok_or_else(|| StorageError::Invalid {
                what: "there is no inbox project to move the tasks to".to_owned(),
            })?;
            let inbox_statuses = statuses(&tx, &inbox.id)?;
            Some((inbox, inbox_statuses))
        }
    };
    let mut mapped_status: HashMap<Option<String>, Option<String>> = HashMap::new();
    for (task_id, status_id) in live_tasks(&tx, project_id)? {
        // Re-read: a task write may cascade to subtasks listed after it.
        if !task_is_live(&tx, &task_id)? {
            continue;
        }
        match &target {
            None => {
                notes::tombstone_local(&tx, tasks::ITEM_TYPE, &task_id, device_id, now_ms)?;
                outbox::enqueue(
                    &tx,
                    &outbox::Change::delete(tasks::ITEM_TYPE, &task_id),
                    now_ms,
                )?;
            }
            Some((inbox, inbox_statuses)) => {
                let mut changes = vec![("projectId", Change::set(inbox.id.as_str()))];
                let next_status = match mapped_status.get(&status_id) {
                    Some(cached) => cached.clone(),
                    None => {
                        let source = match status_id.as_deref() {
                            Some(id) => status_by_id(&tx, id)?,
                            None => None,
                        };
                        let resolved = equivalent_status_from(inbox_statuses, source.as_ref())
                            .map(|status| status.id);
                        mapped_status.insert(status_id, resolved.clone());
                        resolved
                    }
                };
                if let Some(status_id) = next_status {
                    changes.push(("statusId", Change::set(status_id)));
                }
                tasks::edit_merged_in(
                    &tx,
                    tasks::ITEM_TYPE,
                    &TASK_SYNCABLE_FIELDS,
                    &task_id,
                    changes,
                    device_id,
                    now_ms,
                )?;
                outbox::enqueue(
                    &tx,
                    &outbox::Change::upsert(tasks::ITEM_TYPE, &task_id),
                    now_ms,
                )?;
            }
        }
    }

    let deleted = outbox::commit(
        &tx,
        &outbox::Change::delete(ITEM_TYPE, project_id),
        now_ms,
        |inner| notes::tombstone_local(inner, ITEM_TYPE, project_id, device_id, now_ms),
    )?;
    tx.commit().map_err(failed)?;
    Ok(deleted)
}

/// Every live task filed under the project, with its status id: parents
/// before subtasks, so a cascading delete meets the parent first.
fn live_tasks(
    conn: &Connection,
    project_id: &str,
) -> Result<Vec<(String, Option<String>)>, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT id, status_id FROM tasks
              WHERE project_id = ?1 AND deleted_at IS NULL
              ORDER BY parent_id IS NOT NULL, position, id",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![project_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(failed)?;
    let mut tasks = Vec::new();
    for row in rows {
        tasks.push(row.map_err(failed)?);
    }
    Ok(tasks)
}

fn task_is_live(conn: &Connection, task_id: &str) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM tasks WHERE id = ?1 AND deleted_at IS NULL)",
        params![task_id],
        |row| row.get(0),
    )
    .map_err(failed)
}
