//! The task and project writes of the production import sink, over [`TasksService`] and
//! [`ReminderService`]: the `createDesktopTasksDomain` and `remindersService` calls Electron's
//! Todoist, TickTick, NotePlan and checklist imports make. Every row goes through the service,
//! so it carries the device's activity actor and its outbox entry; ids are minted by core, so
//! an import adds projects and tasks and never writes over one the vault holds.
//!
//! Like Electron's importers, these skip the `tasks:*` commands' zod bounds and keep the
//! domain's project and parent refusals: an export's dates, and its list, file and kanban
//! column names past the project and status name bounds, land as it wrote them
//! (`imported-note.ts`, `todoist-importer.ts`, `ticktick/apply-plan.ts`).

mod batch;

use std::sync::{Mutex, PoisonError};

use memry_core::api::errors::StorageError;
use memry_core::api::task_store::NewDesktopTask;

use batch::BatchState;
pub use batch::{IMPORT_TASK_FLUSH_AFTER, TaskEventBatch};

use super::checklist::CreatedChecklistTask;
use super::obsidian_tasks::{ObsidianTaskImport, RepeatFrom};
use super::sink::{
    ImportedProjectTask, ImportedStatus, ImportedTask, ImportedTickTickTask, ProjectStatus,
    SinkError, StatusKind,
};
use crate::journal::update::DayUpdated;
use crate::tasks::contract::TaskMutation;
use crate::tasks::project_contract::{ProjectCreateInput, ProjectStatusInput};
use crate::tasks::reminder_contract::{ReminderCreateInput, ReminderTargetType, ReminderView};
use crate::tasks::reminder_service::{ReminderError, ReminderService};
use crate::tasks::service::{TaskEvent, TaskWritten, TasksService};
use crate::tasks::write_contract::{TaskCompleteInput, TaskSubtasks};

/// A committed write the shell announces, as Electron's publisher, `remindersService`,
/// `createJournalEntry` and `emitCapturedAndSync` did.
#[derive(Debug, Clone, PartialEq)]
pub enum ImportWriteEvent {
    Task(TaskEvent),
    /// A committed chunk of bulk-imported task writes.
    TaskBatch(TaskEventBatch),
    /// `reminder:created`, with the pending count for the badge.
    ReminderCreated {
        reminder: Box<ReminderView>,
        pending: u32,
    },
    /// A journal day an import made or wrote below its text.
    JournalDay(Box<DayUpdated>),
    /// `inbox:captured`: an Inbox item an import brought in.
    InboxCaptured {
        item_id: String,
    },
}

/// A checklist line of an imported note (`createImportedNote`'s step,
/// `apps/desktop/src/main/import/_shared/imported-note.ts`), with the Obsidian Tasks fields
/// lifted off it when the line had any.
#[derive(Debug, Clone, PartialEq)]
pub struct ImportedChecklistTask {
    pub project_id: String,
    /// A task id this run created earlier.
    pub parent_id: Option<String>,
    pub title: String,
    pub tags: Vec<String>,
    /// The note the line lives in, linked to the task.
    pub note_id: String,
    pub obsidian: Option<ObsidianTaskImport>,
}

type Announce = Box<dyn Fn(ImportWriteEvent) + Send + Sync>;

pub struct ImportTaskWrites {
    tasks: TasksService,
    reminders: ReminderService,
    announce: Announce,
    now_ms: fn() -> i64,
    batch: Mutex<BatchState>,
}

impl ImportTaskWrites {
    /// `announce` runs after each write committed, once per event, in the service's order.
    pub fn new(
        tasks: TasksService,
        reminders: ReminderService,
        announce: impl Fn(ImportWriteEvent) + Send + Sync + 'static,
    ) -> Self {
        Self {
            tasks,
            reminders,
            announce: Box::new(announce),
            now_ms: wall_ms,
            batch: Mutex::new(BatchState::new(0)),
        }
    }

    /// Enables chunked SQLite write batching at [`IMPORT_TASK_FLUSH_AFTER`] operations per
    /// transaction. Callers must call [`Self::finish`] (or drop the sink) to flush the tail.
    pub fn with_batching(self) -> Self {
        self.with_batch_size(IMPORT_TASK_FLUSH_AFTER)
    }

    /// Enables chunked SQLite write batching at `flush_after` operations per transaction
    /// (`0` disables batching).
    pub fn with_batch_size(self, flush_after: usize) -> Self {
        self.batch
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .set_flush_after(flush_after);
        self
    }

    /// Flushes all buffered task writes in one SQLite transaction and announces the chunk.
    /// Any committed operations in the chunk are announced even when a single operation in
    /// the chunk was refused or faulted, and the first failure is returned as `Err`.
    pub fn flush(&self) -> Result<(), SinkError> {
        let (batch, first_failure) = {
            let mut state = self.batch.lock().unwrap_or_else(PoisonError::into_inner);
            state.flush(&self.tasks)?
        };
        if let Some(batch) = batch {
            (self.announce)(ImportWriteEvent::TaskBatch(batch));
        }
        match first_failure {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    /// Flushes any remaining buffered task writes at the end of an import run.
    pub fn finish(&self) -> Result<(), SinkError> {
        self.flush()
    }

    /// The same writes on another clock for the reminders' "later than now" check (tests).
    pub fn with_clock(mut self, now_ms: fn() -> i64) -> Self {
        self.now_ms = now_ms;
        self
    }

    /// Runs the announce of this run's writes for a write the sink made elsewhere.
    pub fn announce(&self, event: ImportWriteEvent) {
        (self.announce)(event);
    }

    fn publish<M>(&self, written: TaskWritten<M>) -> M {
        for event in written.events {
            (self.announce)(ImportWriteEvent::Task(event));
        }
        written.mutation
    }

    fn create(&self, task: NewDesktopTask) -> Result<String, SinkError> {
        let mut pending_task = Some(task);
        let (batched, flushed, flush_error) = {
            let mut state = self.batch.lock().unwrap_or_else(PoisonError::into_inner);
            if state.enabled() {
                let id = state.queue_create(&self.tasks, pending_task.take().expect("task"))?;
                let (flushed, flush_error) = if state.should_flush() {
                    state.flush(&self.tasks)?
                } else {
                    (None, None)
                };
                (Some(id), flushed, flush_error)
            } else {
                (None, None, None)
            }
        };
        if let Some(batch) = flushed {
            (self.announce)(ImportWriteEvent::TaskBatch(batch));
        }
        if let Some(error) = flush_error {
            return Err(error);
        }
        if let Some(id) = batched {
            return Ok(id);
        }
        let TaskMutation { task, error, .. } = self.publish(
            self.tasks
                .create_unchecked(pending_task.expect("task"))
                .map_err(storage)?,
        );
        match task {
            Some(task) => Ok(task.task.id),
            None => Err(SinkError(
                error.unwrap_or_else(|| "Task creation failed".to_owned()),
            )),
        }
    }

    /// `getInboxProject`. A read that fails is logged and answers no Inbox, which the
    /// importers report as skipped tasks.
    pub fn inbox_project_id(&self) -> Option<String> {
        self.tasks.inbox_project_id().unwrap_or_else(|error| {
            tracing::warn!(scope = "import", %error, "reading the Inbox project failed");
            None
        })
    }

    /// `getTaskSettings().nestedSubtasks`. A read that fails is logged and answers `false`,
    /// the stricter rule: a subtask then never parents a task.
    pub fn nested_subtasks(&self) -> bool {
        self.tasks.nested_subtasks().unwrap_or_else(|error| {
            tracing::warn!(scope = "import", %error, "reading tasks.nestedSubtasks failed");
            false
        })
    }

    /// `resolveImportTarget` ([`TasksService::import_target`]). `None` when the vault has no
    /// live project, or the read fails (logged): the checklist then stays markdown.
    pub fn import_target(&self) -> Option<String> {
        self.tasks.import_target().unwrap_or_else(|error| {
            tracing::warn!(scope = "import", %error, "reading the import target project failed");
            None
        })
    }

    /// `deleteImportedTasks`: takes back the rows one note's checklist step created when the
    /// note write failed after them. Children first, as `created` lists parents first. Each
    /// delete is the service's, with its outbox entry and its events; one that fails is
    /// logged and the others go on.
    pub fn delete_imported_tasks(&self, note_id: &str, created: &[CreatedChecklistTask]) {
        if let Err(error) = self.flush() {
            tracing::warn!(
                scope = "import",
                note_id,
                %error,
                "flushing pending checklist tasks before rollback failed"
            );
        }
        for task in created.iter().rev() {
            match self.tasks.delete(&task.id, TaskSubtasks::Delete) {
                Ok(written) => {
                    self.batch
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .forget_task(&task.id);
                    self.publish(written);
                }
                Err(error) => tracing::warn!(
                    scope = "import",
                    note_id,
                    task_id = task.id.as_str(),
                    %error,
                    "rolling back a checklist task after the note write failed failed"
                ),
            }
        }
    }

    /// `getTaskById(db, id) !== undefined`. A read that fails is logged and answers `false`:
    /// the checklist step then files the line top-level rather than under a dangling parent.
    pub fn task_exists(&self, id: &str) -> bool {
        if self
            .batch
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .knows_task(id)
        {
            return true;
        }
        self.tasks.get(id).map(|task| task.is_some()).unwrap_or_else(|error| {
            tracing::warn!(scope = "import", %error, "reading an imported checklist's parent task failed");
            false
        })
    }

    /// NotePlan's and the checklist step's `createTask`.
    pub fn create_task(&self, task: ImportedTask) -> Result<String, SinkError> {
        self.create(NewDesktopTask {
            title: task.title,
            project_id: task.project_id,
            parent_id: task.parent_id,
            due_date: task.due_date,
            source_note_id: Some(task.source_note_id),
            ..blank()
        })
    }

    /// The checklist step's `createTask`: priority, dates, repeat and the verbatim line from
    /// the Obsidian fields, the note linked. A line with a done date is then completed at it
    /// ([`Self::complete_task`]), as Electron does after the create.
    pub fn create_checklist_task(&self, task: ImportedChecklistTask) -> Result<String, SinkError> {
        let obsidian = task.obsidian.as_ref();
        let repeat_config = obsidian
            .and_then(|o| o.repeat_config.as_ref())
            .map(|repeat| serde_json::to_value(repeat).map_err(|e| SinkError(e.to_string())))
            .transpose()?;
        self.create(NewDesktopTask {
            title: task.title,
            project_id: task.project_id,
            parent_id: task.parent_id,
            priority: obsidian.and_then(|o| o.priority).map_or(0, i64::from),
            due_date: obsidian.and_then(|o| o.due_date.clone()),
            start_date: obsidian.and_then(|o| o.start_date.clone()),
            repeat_config,
            repeat_from: obsidian.and_then(|o| o.repeat_from).map(|from| {
                match from {
                    RepeatFrom::Due => "due",
                    RepeatFrom::Completion => "completion",
                }
                .to_owned()
            }),
            description: obsidian.map(|o| o.description.clone()),
            tags: task.tags,
            linked_note_ids: vec![task.note_id],
            ..blank()
        })
    }

    /// `completeTask({ id, completedAt, recordOnly: true })`.
    pub fn complete_task(&self, id: &str, completed_at: Option<&str>) -> Result<(), SinkError> {
        let (handled, flushed, flush_error) = {
            let mut state = self.batch.lock().unwrap_or_else(PoisonError::into_inner);
            if state.enabled() {
                state.queue_complete(&self.tasks, id, completed_at)?;
                let (flushed, flush_error) = if state.should_flush() {
                    state.flush(&self.tasks)?
                } else {
                    (None, None)
                };
                (true, flushed, flush_error)
            } else {
                (false, None, None)
            }
        };
        if let Some(batch) = flushed {
            (self.announce)(ImportWriteEvent::TaskBatch(batch));
        }
        if let Some(error) = flush_error {
            return Err(error);
        }
        if handled {
            return Ok(());
        }
        let input = TaskCompleteInput {
            id: id.to_owned(),
            completed_at: completed_at.map(str::to_owned),
            record_only: Some(true),
        };
        let done = self.publish(self.tasks.complete_unchecked(input).map_err(storage)?);
        if done.success {
            Ok(())
        } else {
            Err(SinkError(
                done.error
                    .unwrap_or_else(|| "Task completion failed".to_owned()),
            ))
        }
    }

    /// `archiveTask`.
    pub fn archive_task(&self, id: &str) -> Result<(), SinkError> {
        let (handled, flushed, flush_error) = {
            let mut state = self.batch.lock().unwrap_or_else(PoisonError::into_inner);
            if state.enabled() {
                state.queue_archive(&self.tasks, id)?;
                let (flushed, flush_error) = if state.should_flush() {
                    state.flush(&self.tasks)?
                } else {
                    (None, None)
                };
                (true, flushed, flush_error)
            } else {
                (false, None, None)
            }
        };
        if let Some(batch) = flushed {
            (self.announce)(ImportWriteEvent::TaskBatch(batch));
        }
        if let Some(error) = flush_error {
            return Err(error);
        }
        if handled {
            return Ok(());
        }
        let ack = self.publish(self.tasks.set_archived(id, true).map_err(storage)?);
        if ack.success {
            Ok(())
        } else {
            Err(SinkError(
                ack.error
                    .unwrap_or_else(|| "Task archive failed".to_owned()),
            ))
        }
    }

    /// Todoist's `createProject({ name })`: the default statuses.
    pub fn create_project(&self, name: &str) -> Result<String, SinkError> {
        self.project(ProjectCreateInput {
            name: name.to_owned(),
            ..ProjectCreateInput::default()
        })
    }

    /// TickTick's `createProject({ name, statuses })`.
    pub fn create_status_project(
        &self,
        name: &str,
        statuses: &[ImportedStatus],
    ) -> Result<String, SinkError> {
        let statuses = statuses
            .iter()
            .map(|status| ProjectStatusInput {
                id: None,
                name: status.name.clone(),
                color: Some(status.color.clone()),
                status_type: status_type(status.kind).to_owned(),
                order: i64::try_from(status.order).unwrap_or(i64::MAX),
            })
            .collect();
        self.project(ProjectCreateInput {
            name: name.to_owned(),
            statuses: Some(statuses),
            ..ProjectCreateInput::default()
        })
    }

    fn project(&self, input: ProjectCreateInput) -> Result<String, SinkError> {
        let created = self.publish(
            self.tasks
                .create_project_unchecked(input)
                .map_err(storage)?,
        );
        match created.project {
            Some(project) => {
                self.batch
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .note_project(&project.project.id);
                Ok(project.project.id)
            }
            None => Err(SinkError(
                created
                    .error
                    .unwrap_or_else(|| "Project creation failed".to_owned()),
            )),
        }
    }

    /// `getStatusesByProject`. A read that fails is logged and answers none, so the tasks of
    /// that project land in its default status.
    pub fn project_statuses(&self, project_id: &str) -> Vec<ProjectStatus> {
        match self.tasks.statuses(project_id) {
            Ok(statuses) => statuses
                .into_iter()
                .map(|status| ProjectStatus {
                    id: status.id,
                    is_default: status.is_default,
                    is_done: status.is_done,
                })
                .collect(),
            Err(error) => {
                tracing::warn!(scope = "import", %error, "reading a project's statuses failed");
                Vec::new()
            }
        }
    }

    /// Todoist's `createTask`.
    pub fn create_project_task(&self, task: ImportedProjectTask) -> Result<String, SinkError> {
        self.create(NewDesktopTask {
            title: task.title,
            project_id: task.project_id,
            parent_id: task.parent_id,
            priority: i64::from(task.priority),
            description: task.description,
            due_date: task.due_date,
            due_time: task.due_time,
            position: Some(i64::try_from(task.position).unwrap_or(i64::MAX)),
            ..blank()
        })
    }

    /// TickTick's `createTask`: a repeat runs from the due date (`repeatFrom: 'due'`).
    pub fn create_ticktick_task(&self, task: ImportedTickTickTask) -> Result<String, SinkError> {
        let repeat_from = task.repeat.as_ref().map(|_| "due".to_owned());
        self.create(NewDesktopTask {
            title: task.title,
            project_id: task.project_id,
            status_id: task.status_id,
            parent_id: task.parent_id,
            priority: i64::from(task.priority),
            description: task.description,
            due_date: task.due_date,
            due_time: task.due_time,
            start_date: task.start_date,
            repeat_config: task.repeat.as_ref().map(|repeat| repeat.to_repeat_config()),
            repeat_from,
            tags: task.tags,
            position: Some(i64::try_from(task.position).unwrap_or(i64::MAX)),
            ..blank()
        })
    }

    /// `createReminder({ targetType: 'task', targetId, remindAt })`.
    pub fn create_reminder(&self, task_id: &str, remind_at: &str) -> Result<(), SinkError> {
        // Ensure a pending task row is committed before a reminder referencing it lands
        // and announces to the renderer.
        if self
            .batch
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_pending(task_id)
        {
            self.flush()?;
        }
        let input = ReminderCreateInput {
            target_type: ReminderTargetType::Task,
            target_id: task_id.to_owned(),
            remind_at: remind_at.to_owned(),
            title: None,
            note: None,
            highlight_text: None,
            highlight_start: None,
            highlight_end: None,
            anchor_id: None,
        };
        let written = self
            .reminders
            .create(&input, (self.now_ms)())
            .map_err(|error: ReminderError| SinkError(error.to_string()))?;
        (self.announce)(ImportWriteEvent::ReminderCreated {
            reminder: Box::new(written.value),
            pending: written.pending,
        });
        Ok(())
    }
}

impl Drop for ImportTaskWrites {
    fn drop(&mut self) {
        let has_pending = self
            .batch
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .has_pending();
        if has_pending && let Err(error) = self.flush() {
            tracing::warn!(
                scope = "import",
                %error,
                "flushing remaining imported task writes on drop failed"
            );
        }
    }
}

/// A task with every optional field empty and priority 0, as the domain defaults them.
fn blank() -> NewDesktopTask {
    NewDesktopTask {
        title: String::new(),
        project_id: String::new(),
        status_id: None,
        parent_id: None,
        priority: 0,
        description: None,
        due_date: None,
        due_time: None,
        duration_minutes: None,
        start_date: None,
        repeat_config: None,
        repeat_from: None,
        tags: Vec::new(),
        linked_note_ids: Vec::new(),
        linked_canvas_ids: Vec::new(),
        source_note_id: None,
        position: None,
        fields: None,
    }
}

fn status_type(kind: StatusKind) -> &'static str {
    match kind {
        StatusKind::Todo => "todo",
        StatusKind::InProgress => "in_progress",
        StatusKind::Done => "done",
    }
}

fn storage(error: StorageError) -> SinkError {
    SinkError(error.to_string())
}

fn wall_ms() -> i64 {
    i64::try_from(crate::telemetry::time::now_ms()).unwrap_or(i64::MAX)
}
