//! `TasksService`: the open vault's task and status commands (`tasks:*` of
//! `apps/desktop/src/main/ipc/tasks-handlers.ts`) over core's [`TaskStore`]. The core decides
//! every rule; this layer checks the zod bounds the core does not, maps a refusal to the
//! `withDb` envelope (`{ success: false, error }`) and says what the shell must announce.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use memry_core::api::auth::{LocalDevice, ensure_device_identity};
use memry_core::api::errors::{AuthError, StorageError};
use memry_core::api::task_store::TaskStore;
use memry_core::domain::calendar::LocalDateTime;
use memry_core::domain::projects::{NewStatus, StatusPatch};
use memry_core::domain::tasks::stats::AllTaskStats;
use memry_core::seams::secure_store::SecureStore;

use super::contract::{
    StatusCreateInput, StatusMutation, StatusReorderInput, StatusUpdateInput, StatusView,
    TaskListInput, TaskListItemView, TaskMutation, TaskPageView, TaskStatsView, TaskTagCount,
    TaskUpdateInput, TaskView,
};
use crate::session::OpenVault;

/// `createStatus` falls back to this when its write throws (`tasks-handlers.ts`).
pub const STATUS_CREATE_FAILED: &str = "errors:taskStatus.createFailed";
/// `updateStatus`'s refusal of an id no project holds.
pub const STATUS_NOT_FOUND: &str = "Status not found";

/// The device's wall clock as a local date and time.
pub fn local_now() -> LocalDateTime {
    let local = chrono::Local::now().naive_local();
    LocalDateTime::from_ms(local.and_utc().timestamp_millis())
}

/// One event of a committed task write, as the domain publishes it. The shell sends each one's
/// renderer event as `publisher.ts` does, and a write with any event asks sync for a push.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TaskEvent {
    /// `tasks:created`.
    Created(String),
    /// `tasks:updated`.
    Updated(String),
    /// `tasks:deleted`.
    Deleted(String),
    /// `tasks:completed`.
    Completed(String),
    /// `tasks:moved`.
    Moved(String),
    /// `notes:tags-changed`: task tags share the global tag list.
    TagsChanged,
    /// `tasks:project-created`.
    ProjectCreated(String),
    /// `tasks:project-updated`.
    ProjectUpdated(String),
    /// `tasks:project-deleted`.
    ProjectDeleted(String),
    /// `taskReordered`, once for one reorder call with every id it named, so the renderer
    /// refetches once. Electron publishes one per id and sends the renderer nothing.
    Reordered(Vec<String>),
}

/// A task command's answer and the events the shell sends for it, in Electron's order. A
/// refusal has no events.
#[derive(Debug, Clone, PartialEq)]
pub struct TaskWritten<M = TaskMutation> {
    pub mutation: M,
    pub events: Vec<TaskEvent>,
}

impl<M> TaskWritten<M> {
    pub fn quiet(mutation: M) -> Self {
        Self {
            mutation,
            events: Vec::new(),
        }
    }
}

pub struct TasksService {
    pub(super) store: TaskStore,
    pub(super) now: fn() -> LocalDateTime,
}

impl TasksService {
    /// The service of the open vault, with the device's signing identity in place.
    pub fn open(open: &OpenVault, store: Arc<dyn SecureStore>) -> Result<Self, AuthError> {
        ensure_device_identity(store.clone())?;
        Ok(Self::new(open.vault.task_store(&store)?))
    }

    /// [`Self::open`] for a process that holds only the public half of the device key (the
    /// command line, #3552): the writes tick clocks under `device`.
    pub fn open_for(open: &OpenVault, device: &LocalDevice) -> Self {
        Self::new(open.vault.task_store_for(device))
    }

    pub fn new(store: TaskStore) -> Self {
        Self {
            store,
            now: local_now,
        }
    }

    /// The same service on another clock (tests).
    pub fn with_clock(self, now: fn() -> LocalDateTime) -> Self {
        Self { now, ..self }
    }

    /// `tasks:get`.
    pub fn get(&self, id: &str) -> Result<Option<TaskListItemView>, StorageError> {
        Ok(self.store.get(id)?.map(Into::into))
    }

    /// Live task titles for `ids`, in one batched read.
    pub fn task_titles(&self, ids: &[String]) -> Result<HashMap<String, String>, StorageError> {
        self.store.task_titles(ids)
    }

    /// `tasks:list`; a `TaskListSchema` bound it breaks is `Invalid`.
    pub fn list(&self, input: TaskListInput) -> Result<TaskPageView, StorageError> {
        let query = input.query().map_err(invalid)?;
        Ok(self.store.list(&query)?.into())
    }

    /// `tasks:get-subtasks`.
    pub fn subtasks(&self, parent_id: &str) -> Result<Vec<TaskListItemView>, StorageError> {
        Ok(views(self.store.subtasks(parent_id)?))
    }

    /// `tasks:get-tags`.
    pub fn tags(&self) -> Result<Vec<TaskTagCount>, StorageError> {
        Ok(views(self.store.tag_counts()?))
    }

    /// `tasks:get-stats`.
    pub fn stats(&self) -> Result<TaskStatsView, StorageError> {
        Ok(self.store.stats((self.now)())?.into())
    }

    /// `tasks:get-today`.
    pub fn today(&self) -> Result<Vec<TaskListItemView>, StorageError> {
        Ok(views(self.store.today((self.now)())?))
    }

    /// `tasks:get-upcoming`; `GetUpcomingSchema` bounds `days` to 1 through 365, default 7.
    pub fn upcoming(&self, days: Option<i64>) -> Result<Vec<TaskListItemView>, StorageError> {
        let days = days.unwrap_or(7);
        if !(1..=365).contains(&days) {
            return Err(invalid("days must be 1 to 365"));
        }
        Ok(views(self.store.upcoming((self.now)(), days)?))
    }

    /// `tasks:get-overdue`.
    pub fn overdue(&self) -> Result<Vec<TaskListItemView>, StorageError> {
        Ok(views(self.store.overdue((self.now)())?))
    }

    /// `tasks:get-linked-tasks`: the tasks whose `linkedNoteIds` name the note.
    pub fn linked_tasks(&self, note_id: &str) -> Result<Vec<TaskView>, StorageError> {
        Ok(views(self.store.linked_tasks(note_id)?))
    }

    /// Single-query SQL aggregate over every live task (completed and archived included).
    pub fn all_stats(&self, date: &str) -> Result<AllTaskStats, StorageError> {
        self.store.all_stats(date)
    }

    /// Open, unarchived live tasks with `due_date = date`, in `(position, id)` order.
    pub fn open_due_on(&self, date: &str) -> Result<Vec<TaskView>, StorageError> {
        Ok(views(self.store.open_due_on(date)?))
    }

    /// Open, unarchived live tasks with `from <= due_date <= until`, in `(position, id)` order.
    pub fn open_due_between(&self, from: &str, until: &str) -> Result<Vec<TaskView>, StorageError> {
        Ok(views(self.store.open_due_between(from, until)?))
    }

    /// Open, unarchived live tasks with non-empty `due_date < date`, in `(position, id)` order.
    pub fn open_overdue(&self, date: &str) -> Result<Vec<TaskView>, StorageError> {
        Ok(views(self.store.open_overdue(date)?))
    }

    /// One past the largest `position` among live tasks in `project_id`, or `0` if empty.
    pub fn next_project_position(&self, project_id: &str) -> Result<i64, StorageError> {
        self.store.next_project_position(project_id)
    }

    /// Which ids among `ids` name a live task, in one batched read.
    pub fn existing_ids(&self, ids: &[String]) -> Result<HashSet<String>, StorageError> {
        self.store.existing_ids(ids)
    }

    /// Distinct note ids referenced by live tasks in `root_ids`, optionally following subtasks.
    pub fn note_refs_for_tasks(
        &self,
        root_ids: &[String],
        include_subtasks: bool,
    ) -> Result<Vec<String>, StorageError> {
        self.store.note_refs_for_tasks(root_ids, include_subtasks)
    }

    /// Filters `found_ids` to live tasks with no surviving linked note outside `deleting_notes`.
    pub fn filter_carried_tasks(
        &self,
        found_ids: &[String],
        deleting_notes: &HashSet<String>,
    ) -> Result<Vec<String>, StorageError> {
        self.store.filter_carried_tasks(found_ids, deleting_notes)
    }

    /// `tasks:update`. A refusal is the envelope with `UpdateRefusal::error_key` and writes
    /// nothing; a `TaskUpdateSchema` bound the patch breaks is `Invalid`.
    pub fn update(&self, input: TaskUpdateInput) -> Result<TaskWritten, StorageError> {
        let (id, patch) = input.patch();
        let allow_nested = self.store.nested_subtasks()?;
        let update = match self
            .store
            .update(id.clone(), patch, (self.now)(), allow_nested)?
        {
            Ok(update) => update,
            Err(refusal) => return Ok(TaskWritten::quiet(refused(refusal.error_key()))),
        };
        // `taskUpdated`, its tags-changed, then the rolled occurrence's `taskCreated`.
        let mut events = vec![TaskEvent::Updated(id.clone())];
        if update.changed_fields.iter().any(|field| field == "tags") {
            events.push(TaskEvent::TagsChanged);
        }
        events.extend(
            update
                .next_occurrence
                .map(|next| TaskEvent::Created(next.id)),
        );
        Ok(TaskWritten {
            mutation: self.landed(&id)?,
            events,
        })
    }

    /// The `{ success: true, task }` envelope of a write that landed on `id`.
    pub(super) fn landed(&self, id: &str) -> Result<TaskMutation, StorageError> {
        Ok(TaskMutation {
            success: true,
            task: self.get(id)?,
            error: None,
        })
    }

    /// `tasks:status-list`.
    pub fn statuses(&self, project_id: &str) -> Result<Vec<StatusView>, StorageError> {
        Ok(views(self.store.statuses(project_id)?))
    }

    /// One status by id, as the agent's status writes read it back (`getStatusById`).
    pub fn status(&self, id: &str) -> Result<Option<StatusView>, StorageError> {
        Ok(self.store.status(id)?.map(Into::into))
    }

    /// `tasks:status-create`. A project no vault holds is Electron's fallback key, as its
    /// foreign key throws there.
    pub fn create_status(
        &self,
        input: StatusCreateInput,
    ) -> Result<TaskWritten<StatusMutation>, StorageError> {
        let status = NewStatus {
            project_id: &input.project_id,
            name: &input.name,
            color: input.color.as_deref(),
            is_done: input.is_done.unwrap_or(false),
        };
        match self.store.create_status(status) {
            Ok(status) => {
                let project_id = status.project_id.clone();
                Ok(TaskWritten {
                    mutation: StatusMutation::ok(Some(status.into())),
                    events: vec![TaskEvent::ProjectUpdated(project_id)],
                })
            }
            Err(StorageError::NotFound { .. }) => Ok(TaskWritten::quiet(StatusMutation::refused(
                STATUS_CREATE_FAILED,
            ))),
            Err(error) => Err(error),
        }
    }

    /// `tasks:status-update`.
    pub fn update_status(
        &self,
        input: StatusUpdateInput,
    ) -> Result<TaskWritten<StatusMutation>, StorageError> {
        let patch = StatusPatch {
            name: input.name.as_deref(),
            color: input.color.as_deref(),
            position: input.position,
            is_default: input.is_default,
            is_done: input.is_done,
        };
        match self.store.update_status(&input.id, patch) {
            Ok(status) => {
                let project_id = status.project_id.clone();
                Ok(TaskWritten {
                    mutation: StatusMutation::ok(Some(status.into())),
                    events: vec![TaskEvent::ProjectUpdated(project_id)],
                })
            }
            Err(StorageError::NotFound { .. }) => Ok(TaskWritten::quiet(StatusMutation::refused(
                STATUS_NOT_FOUND,
            ))),
            Err(error) => Err(error),
        }
    }

    /// `tasks:status-delete`: succeeds for an id no project holds, as Electron does.
    pub fn delete_status(&self, id: &str) -> Result<TaskWritten<StatusMutation>, StorageError> {
        let events = self
            .store
            .delete_status(id)?
            .into_iter()
            .map(TaskEvent::ProjectUpdated)
            .collect();
        Ok(TaskWritten {
            mutation: StatusMutation::ok(None),
            events,
        })
    }

    /// `tasks:status-reorder`.
    pub fn reorder_statuses(
        &self,
        input: StatusReorderInput,
    ) -> Result<TaskWritten<StatusMutation>, StorageError> {
        let ids: Vec<&str> = input.status_ids.iter().map(String::as_str).collect();
        let moved = self.store.reorder_statuses(&ids, &input.positions)?;
        let mut seen = HashSet::new();
        let events = moved
            .into_iter()
            .filter_map(|status| {
                seen.insert(status.project_id.clone())
                    .then_some(TaskEvent::ProjectUpdated(status.project_id))
            })
            .collect();
        Ok(TaskWritten {
            mutation: StatusMutation::ok(None),
            events,
        })
    }
}

/// The `{ success: false, task: null, error }` envelope.
pub(super) fn refused(error: &str) -> TaskMutation {
    TaskMutation {
        success: false,
        task: None,
        error: Some(error.to_owned()),
    }
}

fn views<T, V: From<T>>(items: Vec<T>) -> Vec<V> {
    items.into_iter().map(Into::into).collect()
}

pub(super) fn invalid(what: &str) -> StorageError {
    StorageError::Invalid {
        what: what.to_owned(),
    }
}
