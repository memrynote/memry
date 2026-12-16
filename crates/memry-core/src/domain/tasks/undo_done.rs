//! Undoing a completion that left nothing in memory to [`super::undo`]: the command line's
//! `tasks undo-done` (#7712). The command keeps no state between calls, so `tasks done` prints
//! what its completion overwrote and the caller hands it back as an [`UndoDone`].
//!
//! The roll ([`super::lifecycle`]) clears the task's `repeatConfig` and creates the next
//! occurrence under a new id. An undo puts the series back and deletes that occurrence, as the
//! app's Undo does. Unlike the app's Undo, which is offered only for moments after the completion
//! and checks nothing (`batch.rs`, [`super::undo`]), this undo can come any time later. It
//! therefore deletes the occurrence only when it is provably this roll's and still as the roll
//! left it, and refuses otherwise.

use rusqlite::{Connection, params};
use serde_json::{Value, json};

use crate::api::errors::StorageError;
use crate::sync::clock::clock_total;

use super::super::calendar::LocalDateTime;
use super::super::notes::failed;
use super::super::recurrence::complete_repeating_task;
use super::super::repeat_config::{RepeatConfig, with_completed_count};
use super::super::task_merge::as_clock;
use super::batch::{Batch, TaskWrite};
use super::lifecycle::is_complete;
use super::model::{
    ProjectStatuses, StatusKind, StoredTask, find_live, load_live, status_kind, subtask_ids,
};
use super::update::repeat_config_fits;

/// What `tasks done` overwrote, as the caller hands it back.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct UndoDone {
    /// The occurrence the roll created (`nextOccurrence.id`).
    pub next_id: Option<String>,
    /// The status before the completion, which must be one of the task's project's open
    /// statuses. `None` reopens the task as [`super::uncomplete`] does.
    pub status_id: Option<String>,
    /// The `repeatConfig` before the roll. With `next_id` and without this, it is read off the
    /// occurrence, whose config is the prior one with one more `completedCount`.
    pub repeat_config: Option<Value>,
    /// The device's offset from UTC in milliseconds, to read the completion's `completedAt` as
    /// the local wall clock a `repeatFrom: "completion"` series rolled from.
    pub utc_offset_ms: i64,
}

/// Reopens `task_id` and gives back what [`UndoDone`] names, in one transaction: the status, the
/// series and, with `next_id`, the deletion of the occurrence the roll created. Every refusal is
/// [`StorageError::Invalid`] and writes nothing.
pub fn undo_done(
    conn: &Connection,
    task_id: &str,
    how: &UndoDone,
    device_id: &str,
    now_ms: i64,
) -> Result<TaskWrite, StorageError> {
    let mut batch = Batch::open(conn, device_id, now_ms)?;
    let task = load_live(batch.conn(), task_id)?;
    let statuses = ProjectStatuses::load(batch.conn(), task.project_id())?;
    if !is_complete(&task, &statuses) {
        return refuse(format!("task {task_id} is not completed"));
    }
    let status = match how.status_id.as_deref() {
        Some(id) => match statuses.find(id) {
            Some(status) if status_kind(status) != StatusKind::Done => Some(json!(status.id)),
            _ => {
                return refuse(format!(
                    "status {id} is not an open status of the task's project"
                ));
            }
        },
        None if task.status_id().and_then(|id| statuses.find(id)).is_some() => {
            statuses.default_open().map(|status| json!(status.id))
        }
        None => None,
    };
    let prior = match &how.repeat_config {
        Some(config) if config.is_object() => Some(config.clone()),
        Some(_) => return refuse("the repeat config to restore is not an object".to_owned()),
        None => None,
    };
    if (prior.is_some() || how.next_id.is_some()) && !task.value("repeatConfig").is_null() {
        return refuse(format!(
            "task {task_id} repeats again since the completion, so its series is not restored over that"
        ));
    }
    let prior = match how.next_id.as_deref() {
        Some(next_id) => Some(next_is_the_roll(&batch, &task, next_id, prior, how)?),
        None if prior.is_some() && roll_is_live(batch.conn(), &task)? => {
            return refuse(format!(
                "the occurrence completing {task_id} created still exists: pass the `undo` that `tasks done` printed, unchanged, so it is removed with the series restored"
            ));
        }
        None => prior,
    };
    // The bounds `tasks update --repeat` holds a series to, with its message.
    if prior
        .as_ref()
        .is_some_and(|prior| !repeat_config_fits(prior))
    {
        return refuse("repeatConfig does not match RepeatConfigSchema".to_owned());
    }

    let mut changes = vec![("completedAt", Value::Null)];
    if let Some(status) = status {
        changes.insert(0, ("statusId", status));
    }
    if let Some(prior) = prior {
        changes.push(("repeatConfig", prior));
    }
    batch.edit(task_id, changes)?;
    if let Some(next_id) = &how.next_id {
        batch.delete(next_id)?;
    }
    batch.commit()
}

/// Checks that `next_id` is the occurrence completing `task` created, untouched since, and
/// answers the `repeatConfig` the task had before the roll. In this order, so each refusal names
/// its cause: the link (id, project, parent, and the `createdAt` the roll stamped from the
/// completion's own clock), then any later work on the occurrence, then the series it carries.
fn next_is_the_roll(
    batch: &Batch<'_>,
    task: &StoredTask,
    next_id: &str,
    prior: Option<Value>,
    how: &UndoDone,
) -> Result<Value, StorageError> {
    let not_roll = || {
        refuse(format!(
            "task {next_id} is not the occurrence completing {} created",
            task.id
        ))
    };
    let Some(next) = find_live(batch.conn(), next_id)? else {
        return not_roll();
    };
    let linked = next.id != task.id
        && next.value("projectId") == task.value("projectId")
        && next.parent_id() == task.parent_id()
        && next.str("createdAt").is_some()
        && next.str("createdAt") == task.str("completedAt");
    if !linked {
        return not_roll();
    }
    let untouched = clock_total(&as_clock(&next.value("clock"))?) == 1
        && next.str("modifiedAt") == next.str("createdAt")
        && subtask_ids(batch.conn(), next_id)?.is_empty();
    if !untouched {
        return refuse(format!(
            "task {next_id} was edited, completed or given subtasks since the roll, so undoing would lose that work"
        ));
    }
    if is_referenced(batch.conn(), next_id)? {
        return refuse(format!(
            "task {next_id} has a reminder, bookmark or project link since the roll, so undoing would lose it"
        ));
    }
    let carried = next.value("repeatConfig");
    let prior = match prior {
        Some(prior) => prior,
        None => match carried.get("completedCount").and_then(Value::as_i64) {
            Some(count) if count > 0 => with_completed_count(&carried, count - 1),
            _ => return not_roll(),
        },
    };
    let same_roll = rolled(task, &prior, how).is_some_and(|rolled| {
        rolled.repeat_config == carried && next.str("dueDate") == Some(rolled.due_date.as_str())
    });
    if next.value("title") != task.value("title") || !same_roll {
        return not_roll();
    }
    Ok(prior)
}

/// The `repeatConfig` and `dueDate` the roll of `task` from `prior` gave its next occurrence
/// (`spawn_next` in [`super::lifecycle`]), or `None` when that roll created none.
fn rolled(task: &StoredTask, prior: &Value, how: &UndoDone) -> Option<Rolled> {
    let config = RepeatConfig::from_wire(prior)?;
    let due = task.str("dueDate").and_then(LocalDateTime::parse)?.date();
    let completed = LocalDateTime::parse(task.str("completedAt")?)?;
    let local = LocalDateTime::from_ms(completed.ms() + how.utc_offset_ms);
    let completion = complete_repeating_task(due, &config, task.str("repeatFrom"), local);
    Some(Rolled {
        repeat_config: with_completed_count(prior, completion.completed_count),
        due_date: completion.next_due_date?.key(),
    })
}

struct Rolled {
    repeat_config: Value,
    due_date: String,
}

/// Whether a live task of `task`'s project was created by the write that completed it: the
/// occurrence its roll created, which a restored series without `--next` would leave beside it.
fn roll_is_live(conn: &Connection, task: &StoredTask) -> Result<bool, StorageError> {
    let Some(completed) = task.str("completedAt").and_then(LocalDateTime::parse) else {
        return Ok(false);
    };
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM tasks
                         WHERE project_id = ?1 AND created_at = ?2 AND id <> ?3
                           AND deleted_at IS NULL)",
        params![task.project_id(), completed.ms(), task.id],
        |row| row.get(0),
    )
    .map_err(failed)
}

/// Whether a live reminder, bookmark or project link names the task: work done on the
/// occurrence that its deletion would leave pointing at nothing.
fn is_referenced(conn: &Connection, task_id: &str) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM reminders
                         WHERE target_type = 'task' AND target_id = ?1 AND deleted_at IS NULL)
             OR EXISTS (SELECT 1 FROM bookmarks
                         WHERE item_type = 'task' AND item_id = ?1 AND deleted_at IS NULL)
             OR EXISTS (SELECT 1 FROM project_links
                         WHERE item_type = 'task' AND item_id = ?1 AND deleted_at IS NULL)",
        params![task_id],
        |row| row.get(0),
    )
    .map_err(failed)
}

fn refuse<T>(what: String) -> Result<T, StorageError> {
    Err(StorageError::Invalid { what })
}
