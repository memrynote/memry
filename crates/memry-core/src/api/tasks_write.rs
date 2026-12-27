//! The task writes of [`Tasks`] (spec 004 TP028).
//!
//! Every write returns a [`TaskChange`] — what it changed and what the fields
//! were before — which the shell holds for its Undo toast and hands back to
//! [`Tasks::undo`]. Around each domain write, and after it commits, two
//! desktop behaviours ride along:
//!
//! - **Activity** (`task_activity`): one user row per change, desktop's
//!   encoding. Best effort: a task write that landed is not reported as failed
//!   because its audit row did not; the miss is logged instead.
//! - **The note line** (FR-058): completing or reopening a task that came
//!   from a note flips its `{task:<id>}` line there; deleting one removes only
//!   its own line.

use rusqlite::Connection;
use serde_json::{Value, json};

use crate::api::errors::StorageError;
use crate::api::task_records::{RepeatRule, TaskChange, TaskCompletion};
use crate::api::tasks::Tasks;
use crate::domain::calendar::LocalDateTime;
use crate::domain::task_records;
use crate::domain::tasks::{self, SubtaskDisposal, TaskWrite};
use crate::storage::nested_tx;
use crate::storage::repositories::instants;

#[path = "tasks_write_after.rs"]
mod bookkeeping;
use bookkeeping::sql_failed;
pub(crate) use bookkeeping::{after, source_notes};

/// Everything a new task can carry.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct NewTaskInput {
    pub title: String,
    pub project_id: String,
    pub status_id: Option<String>,
    pub parent_id: Option<String>,
    pub priority: i64,
    pub description: Option<String>,
    pub due_date: Option<String>,
    pub due_time: Option<String>,
    pub start_date: Option<String>,
    pub repeat: Option<RepeatRule>,
    pub repeat_from: Option<String>,
    pub tags: Vec<String>,
    pub linked_note_ids: Vec<String>,
    pub linked_canvas_ids: Vec<String>,
    pub source_note_id: Option<String>,
    pub position: Option<i64>,
}

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default()
}

pub(crate) fn now_iso(now_ms: i64) -> String {
    instants::to_iso8601(now_ms).unwrap_or_default()
}

fn text(value: Option<String>) -> Value {
    value.map_or(Value::Null, Value::String)
}

impl Tasks {
    /// Runs one write with the before/after bookkeeping around it in one transaction.
    fn write(
        &self,
        work: impl FnOnce(&Connection, &str, i64) -> Result<TaskWrite, StorageError> + Send + 'static,
    ) -> Result<TaskChange, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            let now = now_ms();
            let tx = nested_tx::begin(conn).map_err(sql_failed)?;
            let before = source_notes(&tx)?;
            let write = work(&tx, &device_id, now)?;
            after(&tx, &write, &before, &device_id, now);
            tx.commit().map_err(sql_failed)?;
            Ok(write.into())
        })
    }

    fn fields(
        &self,
        id: String,
        fields: Vec<(&'static str, Value)>,
    ) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| {
            let changes = fields
                .into_iter()
                .map(|(key, value)| (key.to_owned(), value))
                .collect();
            tasks::write_fields(conn, &id, changes, device, now)
        })
    }
}

#[uniffi::export]
impl Tasks {
    /// Creates a task; `created[0]` of the answer is its id.
    pub fn create(&self, input: NewTaskInput) -> Result<TaskChange, StorageError> {
        bounds::new_task(&input)?;
        self.create_unchecked(input)
    }

    pub fn set_title(&self, id: String, title: String) -> Result<TaskChange, StorageError> {
        bounds::check(|patch| patch.title = Some(title.clone()))?;
        self.fields(id, vec![("title", json!(title))])
    }

    pub fn set_description(
        &self,
        id: String,
        description: Option<String>,
    ) -> Result<TaskChange, StorageError> {
        bounds::check(|patch| patch.description = bounds::nullable(&description))?;
        self.fields(id, vec![("description", text(description))])
    }

    /// 0 none .. 4 urgent.
    pub fn set_priority(&self, id: String, priority: i64) -> Result<TaskChange, StorageError> {
        bounds::check(|patch| patch.priority = Some(priority))?;
        self.fields(id, vec![("priority", json!(priority))])
    }

    /// Sets or clears the due date and time (`nil` is an explicit clear).
    pub fn set_due(
        &self,
        id: String,
        date: Option<String>,
        time: Option<String>,
    ) -> Result<TaskChange, StorageError> {
        let time = if date.is_none() { None } else { time };
        bounds::check(|patch| {
            patch.due_date = bounds::nullable(&date);
            patch.due_time = bounds::nullable(&time);
        })?;
        self.fields(id, vec![("dueDate", text(date)), ("dueTime", text(time))])
    }

    pub fn set_start_date(
        &self,
        id: String,
        date: Option<String>,
    ) -> Result<TaskChange, StorageError> {
        bounds::check(|patch| patch.start_date = bounds::nullable(&date))?;
        self.fields(id, vec![("startDate", text(date))])
    }

    /// Sets or stops the repeat. A new rule is laid over the stored config so
    /// keys this build does not model survive (D7).
    pub fn set_repeat(
        &self,
        id: String,
        rule: Option<RepeatRule>,
        repeat_from: Option<String>,
    ) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| {
            let previous = task_records::get(conn, &id)?.and_then(|task| task.repeat_config);
            let config = rule.as_ref().map_or(Value::Null, |rule| {
                rule.to_wire(previous.as_ref(), &now_iso(now))
            });
            let from = if config.is_null() {
                Value::Null
            } else {
                text(repeat_from)
            };
            tasks::write_fields(
                conn,
                &id,
                vec![("repeatConfig".into(), config), ("repeatFrom".into(), from)],
                device,
                now,
            )
        })
    }

    pub fn set_tags(&self, id: String, tags: Vec<String>) -> Result<TaskChange, StorageError> {
        bounds::check(|patch| patch.tags = Some(tags.clone()))?;
        self.fields(id, vec![("tags", json!(tags))])
    }

    pub fn set_linked_note_ids(
        &self,
        id: String,
        ids: Vec<String>,
    ) -> Result<TaskChange, StorageError> {
        self.fields(id, vec![("linkedNoteIds", json!(ids))])
    }

    pub fn set_linked_canvas_ids(
        &self,
        id: String,
        ids: Vec<String>,
    ) -> Result<TaskChange, StorageError> {
        self.fields(id, vec![("linkedCanvasIds", json!(ids))])
    }

    /// A status of the task's project; a done status stamps `completedAt`.
    pub fn set_status(&self, id: String, status_id: String) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| tasks::set_status(conn, &id, &status_id, device, now))
    }

    /// Moves the task (and its subtasks) to a project, resolving the
    /// equivalent status there.
    pub fn set_project(&self, id: String, project_id: String) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| tasks::set_project(conn, &id, &project_id, device, now))
    }

    /// Makes the task a subtask of `parent_id`, or top level with `nil`.
    pub fn set_parent(
        &self,
        id: String,
        parent_id: Option<String>,
    ) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| {
            let before = task_records::get(conn, &id)?.and_then(|task| task.parent_id);
            tasks::set_parent(conn, &id, parent_id.as_deref(), device, now)?.acknowledge();
            let mut write = TaskWrite::default();
            if before != parent_id {
                write.changed.push(tasks::Prior {
                    task_id: id.clone(),
                    fields: vec![("parentId".into(), text(before))],
                });
            }
            Ok(write)
        })
    }

    /// Completes a task (and its open subtasks); a repeating one rolls to its
    /// next occurrence. `local_now` is the shell's wall clock.
    pub fn complete(&self, id: String, local_now: String) -> Result<TaskCompletion, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            let local = LocalDateTime::parse(&local_now).ok_or_else(|| StorageError::Invalid {
                what: format!("`{local_now}` is not a local instant"),
            })?;
            let now = now_ms();
            let tx = nested_tx::begin(conn).map_err(sql_failed)?;
            let before = source_notes(&tx)?;
            let completion = tasks::complete(&tx, &id, local, &device_id, now)?;
            after(&tx, &completion.write, &before, &device_id, now);
            tx.commit().map_err(sql_failed)?;
            Ok(completion.into())
        })
    }

    pub fn uncomplete(&self, id: String) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| tasks::uncomplete(conn, &id, device, now))
    }

    pub fn duplicate(&self, id: String, with_subtasks: bool) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| tasks::duplicate(conn, &id, with_subtasks, device, now))
    }

    pub fn reorder(
        &self,
        ids: Vec<String>,
        positions: Vec<i64>,
    ) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| tasks::reorder(conn, &ids, &positions, device, now))
    }

    /// Deletes a task; its subtasks go with it, or are promoted to top level.
    pub fn delete(&self, id: String, promote_subtasks: bool) -> Result<TaskChange, StorageError> {
        let disposal = if promote_subtasks {
            SubtaskDisposal::Promote
        } else {
            SubtaskDisposal::Delete
        };
        self.write(move |conn, device, now| {
            tasks::delete_with_subtasks(conn, &id, disposal, device, now)
        })
    }

    /// Reverts a change this surface returned. A new write: it syncs.
    pub fn undo(&self, change: TaskChange) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| tasks::undo(conn, &change.write(), device, now))
    }

    pub fn complete_all_subtasks(&self, parent_id: String) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| {
            tasks::complete_all_subtasks(conn, &parent_id, device, now)
        })
    }

    pub fn incomplete_all_subtasks(&self, parent_id: String) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| {
            tasks::mark_all_subtasks_incomplete(conn, &parent_id, device, now)
        })
    }

    pub fn set_due_for_all_subtasks(
        &self,
        parent_id: String,
        date: Option<String>,
        include_completed: bool,
    ) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| {
            tasks::set_due_date_for_all_subtasks(
                conn,
                &parent_id,
                date.as_deref(),
                include_completed,
                device,
                now,
            )
        })
    }

    pub fn set_priority_for_all_subtasks(
        &self,
        parent_id: String,
        priority: i64,
        include_completed: bool,
    ) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| {
            tasks::set_priority_for_all_subtasks(
                conn,
                &parent_id,
                priority,
                include_completed,
                device,
                now,
            )
        })
    }

    pub fn delete_all_subtasks(&self, parent_id: String) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| {
            tasks::delete_all_subtasks(conn, &parent_id, device, now)
        })
    }

    pub fn bulk_complete(&self, ids: Vec<String>) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| tasks::bulk_complete(conn, &ids, device, now))
    }

    pub fn bulk_uncomplete(&self, ids: Vec<String>) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| tasks::bulk_uncomplete(conn, &ids, device, now))
    }

    pub fn bulk_delete(&self, ids: Vec<String>) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| tasks::bulk_delete(conn, &ids, device, now))
    }

    pub fn bulk_move(
        &self,
        ids: Vec<String>,
        project_id: String,
    ) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| tasks::bulk_move(conn, &ids, &project_id, device, now))
    }

    pub fn bulk_set_status(
        &self,
        ids: Vec<String>,
        status_id: String,
    ) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| {
            tasks::bulk_set_status(conn, &ids, &status_id, device, now)
        })
    }

    pub fn bulk_set_priority(
        &self,
        ids: Vec<String>,
        priority: i64,
    ) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| {
            tasks::bulk_set_priority(conn, &ids, priority, device, now)
        })
    }

    pub fn bulk_set_due(
        &self,
        ids: Vec<String>,
        date: Option<String>,
        time: Option<String>,
    ) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| {
            tasks::bulk_set_due(conn, &ids, date.as_deref(), time.as_deref(), device, now)
        })
    }

    pub fn bulk_archive(&self, ids: Vec<String>) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| tasks::bulk_archive(conn, &ids, device, now))
    }

    pub fn bulk_unarchive(&self, ids: Vec<String>) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| tasks::bulk_unarchive(conn, &ids, device, now))
    }
}

#[path = "tasks_write_bounds.rs"]
mod bounds;

#[cfg(test)]
#[path = "tasks_write_tests.rs"]
mod tests;
