//! The desktop task surface: plain Rust over one opened vault, not on the FFI
//! surface. iOS keeps [`super::tasks::Tasks`]; desktop's tasks service calls
//! this and returns domain types.
//!
//! Every write runs on the vault's writer in one transaction with its outbox
//! rows, then the same after-commit bookkeeping as [`super::tasks::Tasks`]:
//! activity rows, the source note's task line and header status
//! ([`super::tasks_write::after`]). The notes whose header status a write refreshed go to the
//! shell's follower ([`StatusFollow`]).

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};

use crate::api::auth::LocalDevice;
use crate::api::errors::{AuthError, StorageError};
use crate::api::tasks_write::{after, now_ms, source_notes};
use crate::domain::calendar::LocalDateTime;
use crate::domain::notes::failed;
use crate::domain::projects::{
    self, NewStatus, Status, StatusPatch, create_status, delete_status, reorder_statuses,
    update_status,
};
use crate::domain::task_records::TaskRecord;
use crate::domain::tasks::batch_reads;
use crate::domain::tasks::list::{self, ListQuery, TagCount, TaskListItem, TaskPage};
use crate::domain::tasks::stats::{self, AllTaskStats, DayTaskContext, TaskStats};
use crate::domain::tasks::{self, TaskPatch, TaskUpdate, UpdateRefusal};
use crate::domain::{task_links, task_settings};
use crate::seams::secure_store::SecureStore;
use crate::storage::{Db, nested_tx};

mod import_batch;
mod project_writes;
mod saved_filters;
mod writes;

pub use import_batch::{ImportTaskOp, ImportTaskOutcome};
pub use project_writes::{NoteNames, ProjectRefusal, StoredProject};
pub use saved_filters::SavedFilterEdit;
pub use writes::NewDesktopTask;

/// What the shell does with the notes a landed task write refreshed the header status of
/// ([`crate::domain::note_status::refresh`]): on desktop a note's file owns its property values,
/// so the shell carries the status, and the checkbox flips core wrote into the note's document,
/// into each one's file.
pub type StatusFollower = Arc<dyn Fn(Vec<String>) + Send + Sync>;

/// The vault's [`StatusFollower`], shared by every [`TaskStore`] and
/// [`crate::api::external_feed::ExternalFeed`] it builds, so every task write that reaches
/// `note_status::refresh` hands its notes over, whoever made it. None is installed on iOS, whose
/// notes have no files.
#[derive(Clone, Default)]
pub(crate) struct StatusFollow(Arc<Mutex<Option<StatusFollower>>>);

impl StatusFollow {
    pub(crate) fn set(&self, follower: StatusFollower) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(follower);
    }

    /// Runs on the vault's writer, after the write committed, so the follower must not wait
    /// for the writer.
    pub(crate) fn reached(&self, notes: Vec<String>) {
        if notes.is_empty() {
            return;
        }
        let follower = self
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        if let Some(follower) = follower {
            follower(notes);
        }
    }
}

/// Built by [`crate::api::vault::Vault::task_store`].
pub struct TaskStore {
    db: Db,
    device_id: String,
    follow: StatusFollow,
}

impl TaskStore {
    pub(crate) fn over(
        db: Db,
        store: &Arc<dyn SecureStore>,
        follow: StatusFollow,
    ) -> Result<Self, AuthError> {
        Ok(Self::for_device(
            db,
            &LocalDevice::from_store(store.as_ref())?,
            follow,
        ))
    }

    /// [`Self::over`] under `device`, the public half of a device key (#3552).
    pub(crate) fn for_device(db: Db, device: &LocalDevice, follow: StatusFollow) -> Self {
        Self {
            db,
            device_id: device.device_id().to_owned(),
            follow,
        }
    }

    /// Desktop's `updateTask`: every field of `patch` in one transaction
    /// ([`tasks::update::apply`]). `Ok(Err(_))` is a refusal desktop answers
    /// with `{ success: false, error }`; nothing was written. `allow_nested`
    /// is the `tasks.nestedSubtasks` setting.
    pub fn update(
        &self,
        id: String,
        patch: TaskPatch,
        local_now: LocalDateTime,
        allow_nested: bool,
    ) -> Result<Result<TaskUpdate, UpdateRefusal>, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            let now = now_ms();
            let (update, notes) = {
                let tx = nested_tx::begin(conn).map_err(failed)?;
                let before = source_notes(&tx)?;
                let update = tasks::update::apply(
                    &tx,
                    &id,
                    &patch,
                    local_now,
                    allow_nested,
                    &device_id,
                    now,
                )?;
                let notes = match &update {
                    Ok(update) => after(&tx, &update.write, &before, &device_id, now).1,
                    Err(_) => Vec::new(),
                };
                tx.commit().map_err(failed)?;
                (update, notes)
            };
            self.follow.reached(notes);
            Ok(update)
        })
    }

    /// `tasks:get` ([`list::get`]).
    pub fn get(&self, id: &str) -> Result<Option<TaskListItem>, StorageError> {
        self.db.read_blocking(|conn| list::get(conn, id))
    }

    /// Live task titles for `ids`, in one batched read ([`list::titles_by_ids`]).
    pub fn task_titles(&self, ids: &[String]) -> Result<HashMap<String, String>, StorageError> {
        let refs: Vec<&str> = ids.iter().map(String::as_str).collect();
        self.db
            .read_blocking(|conn| list::titles_by_ids(conn, &refs))
    }

    /// `tasks:list` ([`list::page`]).
    pub fn list(&self, query: &ListQuery) -> Result<TaskPage, StorageError> {
        self.db.read_blocking(|conn| list::page(conn, query))
    }

    /// `tasks:get-subtasks` ([`list::subtasks`]).
    pub fn subtasks(&self, parent_id: &str) -> Result<Vec<TaskListItem>, StorageError> {
        self.db
            .read_blocking(|conn| list::subtasks(conn, parent_id))
    }

    /// `tasks:get-tags` ([`list::tag_counts`]).
    pub fn tag_counts(&self) -> Result<Vec<TagCount>, StorageError> {
        self.db.read_blocking(list::tag_counts)
    }

    /// `tasks:get-stats`; `local_now` is the device's wall clock.
    pub fn stats(&self, local_now: LocalDateTime) -> Result<TaskStats, StorageError> {
        self.db
            .read_blocking(|conn| stats::stats(conn, local_now.date()))
    }

    /// `tasks:get-today`.
    pub fn today(&self, local_now: LocalDateTime) -> Result<Vec<TaskListItem>, StorageError> {
        self.db
            .read_blocking(|conn| stats::today(conn, local_now.date()))
    }

    /// `tasks:get-upcoming`: due within `days` of today.
    pub fn upcoming(
        &self,
        local_now: LocalDateTime,
        days: i64,
    ) -> Result<Vec<TaskListItem>, StorageError> {
        self.db
            .read_blocking(|conn| stats::upcoming(conn, local_now.date(), days))
    }

    /// `tasks:get-overdue`.
    pub fn overdue(&self, local_now: LocalDateTime) -> Result<Vec<TaskListItem>, StorageError> {
        self.db
            .read_blocking(|conn| stats::overdue(conn, local_now.date()))
    }

    /// `journal context`: open, unarchived tasks due on `date` plus overdue count,
    /// without hydrating unrelated tasks. Not on the FFI surface.
    #[doc(hidden)]
    pub fn day_context(&self, date: &str) -> Result<DayTaskContext, StorageError> {
        let date = date.to_owned();
        self.db
            .read_blocking(move |conn| stats::day_context(conn, &date))
    }

    /// Single-query SQL aggregate for CLI `tasks stats` (completed and archived included).
    pub fn all_stats(&self, date: &str) -> Result<AllTaskStats, StorageError> {
        let date = date.to_owned();
        self.db
            .read_blocking(move |conn| stats::all_stats(conn, &date))
    }

    /// Open, unarchived live tasks with `due_date = date`, in `(position, id)` order.
    pub fn open_due_on(&self, date: &str) -> Result<Vec<TaskRecord>, StorageError> {
        let date = date.to_owned();
        self.db
            .read_blocking(move |conn| stats::open_due_on(conn, &date))
    }

    /// Open, unarchived live tasks with `from <= due_date <= until`, in `(position, id)` order.
    pub fn open_due_between(
        &self,
        from: &str,
        until: &str,
    ) -> Result<Vec<TaskRecord>, StorageError> {
        let (from, until) = (from.to_owned(), until.to_owned());
        self.db
            .read_blocking(move |conn| stats::open_due_between(conn, &from, &until))
    }

    /// Open, unarchived live tasks with non-empty `due_date < date`, in `(position, id)` order.
    pub fn open_overdue(&self, date: &str) -> Result<Vec<TaskRecord>, StorageError> {
        let date = date.to_owned();
        self.db
            .read_blocking(move |conn| stats::open_overdue(conn, &date))
    }

    /// One past the largest `position` among live tasks in `project_id`, or `0` if empty.
    pub fn next_project_position(&self, project_id: &str) -> Result<i64, StorageError> {
        let project_id = project_id.to_owned();
        self.db
            .read_blocking(move |conn| batch_reads::next_project_position(conn, &project_id))
    }

    /// Which ids among `ids` name a live task, in one chunked pooled read.
    pub fn existing_ids(&self, ids: &[String]) -> Result<HashSet<String>, StorageError> {
        let refs: Vec<&str> = ids.iter().map(String::as_str).collect();
        self.db
            .read_blocking(|conn| batch_reads::existing_ids(conn, &refs))
    }

    /// Distinct note ids referenced (`source_note_id`, `linked_note_ids`) by live tasks in
    /// `root_ids`, optionally following subtasks breadth-first.
    pub fn note_refs_for_tasks(
        &self,
        root_ids: &[String],
        include_subtasks: bool,
    ) -> Result<Vec<String>, StorageError> {
        let refs: Vec<&str> = root_ids.iter().map(String::as_str).collect();
        self.db
            .read_blocking(|conn| batch_reads::note_refs_for_tasks(conn, &refs, include_subtasks))
    }

    /// Filters `found_ids` to live tasks with no surviving linked note outside `deleting_notes`.
    pub fn filter_carried_tasks(
        &self,
        found_ids: &[String],
        deleting_notes: &HashSet<String>,
    ) -> Result<Vec<String>, StorageError> {
        let refs: Vec<&str> = found_ids.iter().map(String::as_str).collect();
        self.db
            .read_blocking(|conn| batch_reads::filter_carried_tasks(conn, &refs, deleting_notes))
    }

    /// `tasks:get-linked-tasks` ([`task_links::linked_tasks`]).
    pub fn linked_tasks(&self, note_id: &str) -> Result<Vec<TaskRecord>, StorageError> {
        self.db
            .read_blocking(|conn| task_links::linked_tasks(conn, note_id))
    }

    /// `tasks:status-list` ([`projects::statuses`]).
    pub fn statuses(&self, project_id: &str) -> Result<Vec<Status>, StorageError> {
        self.db
            .read_blocking(|conn| projects::statuses(conn, project_id))
    }

    /// `getStatusById`: one live status of a live project, `None` when none holds the id.
    pub fn status(&self, id: &str) -> Result<Option<Status>, StorageError> {
        self.db
            .read_blocking(|conn| projects::status_by_id(conn, id))
    }

    /// `tasks:status-create` ([`projects::create_status`]).
    pub fn create_status(&self, status: NewStatus<'_>) -> Result<Status, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            create_status(conn, &status, &device_id, now_ms()).map(|d| d.acknowledge())
        })
    }

    /// `tasks:status-update` ([`projects::update_status`]): the status after
    /// the edit. An edit that changes nothing writes nothing and reads it back.
    pub fn update_status(&self, id: &str, patch: StatusPatch<'_>) -> Result<Status, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            if let Some(written) = update_status(conn, id, &patch, &device_id, now_ms())? {
                return Ok(written.acknowledge());
            }
            projects::status_by_id(conn, id)?.ok_or_else(|| StorageError::NotFound {
                what: format!("no status {id}"),
            })
        })
    }

    /// The `tasks.nestedSubtasks` setting [`TaskStore::update`] takes.
    pub fn nested_subtasks(&self) -> Result<bool, StorageError> {
        self.db
            .read_blocking(|conn| task_settings::read(conn).map(|s| s.nested_subtasks))
    }

    /// `resolveImportTarget`: the project an imported note's checklist tasks land in. The
    /// configured default (`tasks.defaultProjectId`), then the Inbox, then the first by
    /// position; never an archived one. `None` when the vault has no live project. One read of
    /// the project rows, with no task counts.
    pub fn import_target(&self) -> Result<Option<String>, StorageError> {
        self.db.read_blocking(|conn| {
            let configured = task_settings::read(conn)?.default_project_id;
            let live = projects::list(conn, false)?;
            let target = configured
                .and_then(|id| live.iter().find(|p| p.id == id))
                .or_else(|| live.iter().find(|p| p.is_inbox))
                .or_else(|| live.first());
            Ok(target.map(|p| p.id.clone()))
        })
    }

    /// `tasks:status-delete` ([`projects::delete_status`]): the project the
    /// status left, `None` when no live project held it.
    pub fn delete_status(&self, id: &str) -> Result<Option<String>, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            delete_status(conn, id, &device_id, now_ms())
                .map(|written| written.map(|d| d.acknowledge()))
        })
    }

    /// `tasks:status-reorder` ([`projects::reorder_statuses`]): the moved
    /// statuses, one commit per project.
    pub fn reorder_statuses(
        &self,
        ids: &[&str],
        positions: &[i64],
    ) -> Result<Vec<Status>, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            let written = reorder_statuses(conn, ids, positions, &device_id, now_ms())?;
            Ok(written.into_iter().flat_map(|d| d.acknowledge()).collect())
        })
    }
}
