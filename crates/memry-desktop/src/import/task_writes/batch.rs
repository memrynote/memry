//! Chunked write buffer for [`super::ImportTaskWrites`].
//!
//! Accumulates imported task creates, completions and archives up to [`IMPORT_TASK_FLUSH_AFTER`]
//! operations, validates project/parent/task existence synchronously before buffering so callers
//! receive immediate refusals and newly minted ids, and commits each chunk in a single SQLite
//! transaction through [`TasksService::apply_import_batch`].

use std::collections::{HashMap, HashSet};

use memry_core::api::errors::StorageError;
use memry_core::api::task_store::{ImportTaskOp, ImportTaskOutcome, NewDesktopTask};
use memry_core::domain::tasks::{UpdateRefusal, new_task_id};

use crate::import::sink::SinkError;
use crate::tasks::service::{TaskEvent, TasksService};

/// Default operations buffered before committing one chunked SQLite transaction,
/// matching [`crate::import::core_sink`]'s file-sync batch size.
pub const IMPORT_TASK_FLUSH_AFTER: usize = 256;

/// A committed chunk of bulk-imported task writes, carrying the earliest non-null
/// `due_date` task id per kind so the shell can coalesce IPC announcements without
/// leaving date-filtered renderer views (`useDayContext`) stale.
#[derive(Debug, Clone, PartialEq)]
pub struct TaskEventBatch {
    pub events: Vec<TaskEvent>,
    /// Among `Created` events in `events`, the id whose non-null `due_date` sorts
    /// earliest (`YYYY-MM-DD`, matching JS `<`).
    pub earliest_created_due: Option<String>,
    /// Among `Completed` events in `events`, the id whose non-null `due_date` sorts
    /// earliest.
    pub earliest_completed_due: Option<String>,
    /// Among `Updated` (archived) events in `events`, the id whose non-null `due_date`
    /// sorts earliest.
    pub earliest_updated_due: Option<String>,
}

#[derive(Debug, Clone)]
struct TaskMeta {
    project_id: String,
    parent_id: Option<String>,
    due_date: Option<String>,
}

enum OpTarget {
    Create {
        project_id: String,
        parent_id: Option<String>,
    },
    Task {
        id: String,
    },
}

/// Mutable batching state guarded by a mutex inside [`super::ImportTaskWrites`].
pub(super) struct BatchState {
    flush_after: usize,
    allow_nested: Option<bool>,
    known_projects: HashSet<String>,
    pending_tasks: HashMap<String, TaskMeta>,
    committed_tasks: HashMap<String, TaskMeta>,
    ops: Vec<ImportTaskOp>,
}

impl BatchState {
    pub(super) fn new(flush_after: usize) -> Self {
        Self {
            flush_after,
            allow_nested: None,
            known_projects: HashSet::new(),
            pending_tasks: HashMap::new(),
            committed_tasks: HashMap::new(),
            ops: Vec::new(),
        }
    }

    pub(super) fn enabled(&self) -> bool {
        self.flush_after > 0
    }

    pub(super) fn set_flush_after(&mut self, flush_after: usize) {
        self.flush_after = flush_after;
    }

    pub(super) fn note_project(&mut self, project_id: &str) {
        self.known_projects.insert(project_id.to_owned());
    }

    pub(super) fn forget_task(&mut self, task_id: &str) {
        self.pending_tasks.remove(task_id);
        self.committed_tasks.remove(task_id);
    }

    pub(super) fn knows_task(&self, id: &str) -> bool {
        self.pending_tasks.contains_key(id) || self.committed_tasks.contains_key(id)
    }

    pub(super) fn is_pending(&self, id: &str) -> bool {
        self.pending_tasks.contains_key(id)
    }

    pub(super) fn should_flush(&self) -> bool {
        self.flush_after > 0 && self.ops.len() >= self.flush_after
    }

    pub(super) fn has_pending(&self) -> bool {
        !self.ops.is_empty()
    }

    pub(super) fn queue_create(
        &mut self,
        tasks: &TasksService,
        task: NewDesktopTask,
    ) -> Result<String, SinkError> {
        let allow_nested = self.allow_nested(tasks)?;
        self.ensure_project(tasks, &task.project_id)?;
        if let Some(parent_id) = task.parent_id.as_deref() {
            self.ensure_parent(tasks, &task.project_id, parent_id, allow_nested)?;
        }
        let id = new_task_id();
        self.pending_tasks.insert(
            id.clone(),
            TaskMeta {
                project_id: task.project_id.clone(),
                parent_id: task.parent_id.clone(),
                due_date: task.due_date.clone(),
            },
        );
        self.ops.push(ImportTaskOp::Create {
            id: id.clone(),
            task: Box::new(task),
        });
        Ok(id)
    }

    pub(super) fn queue_complete(
        &mut self,
        tasks: &TasksService,
        id: &str,
        completed_at: Option<&str>,
    ) -> Result<(), SinkError> {
        self.ensure_task(tasks, id)?;
        let local_now = tasks.complete_anchor(completed_at);
        self.ops.push(ImportTaskOp::Complete {
            id: id.to_owned(),
            completed_at: completed_at.map(str::to_owned),
            local_now,
        });
        Ok(())
    }

    pub(super) fn queue_archive(
        &mut self,
        tasks: &TasksService,
        id: &str,
    ) -> Result<(), SinkError> {
        self.ensure_task(tasks, id)?;
        self.ops.push(ImportTaskOp::Archive { id: id.to_owned() });
        Ok(())
    }

    /// Commits all buffered operations in one SQLite transaction and returns the
    /// resulting [`TaskEventBatch`] (for any operations that committed) alongside
    /// the first per-op refusal or SQLite fault, if any.
    pub(super) fn flush(
        &mut self,
        tasks: &TasksService,
    ) -> Result<(Option<TaskEventBatch>, Option<SinkError>), SinkError> {
        if self.ops.is_empty() {
            return Ok((None, None));
        }
        let ops = std::mem::take(&mut self.ops);
        let mut pending = std::mem::take(&mut self.pending_tasks);
        let allow_nested = self.allow_nested.take().unwrap_or(false);
        let op_targets: Vec<OpTarget> = ops
            .iter()
            .map(|op| match op {
                ImportTaskOp::Create { task, .. } => OpTarget::Create {
                    project_id: task.project_id.clone(),
                    parent_id: task.parent_id.clone(),
                },
                ImportTaskOp::Complete { id, .. } | ImportTaskOp::Archive { id } => {
                    OpTarget::Task { id: id.clone() }
                }
            })
            .collect();

        let outcomes = tasks
            .apply_import_batch(ops, allow_nested)
            .map_err(storage)?;

        let mut events = Vec::with_capacity(outcomes.len());
        let mut earliest_created: Option<(String, String)> = None;
        let mut earliest_completed: Option<(String, String)> = None;
        let mut earliest_updated: Option<(String, String)> = None;
        let mut first_failure: Option<SinkError> = None;

        for (outcome, target) in outcomes.into_iter().zip(op_targets) {
            match outcome {
                ImportTaskOutcome::Created { id, has_tags } => {
                    if let Some(meta) = pending.remove(&id) {
                        update_earliest(&mut earliest_created, &id, meta.due_date.as_deref());
                        self.committed_tasks.insert(id.clone(), meta);
                    }
                    events.push(TaskEvent::Created(id));
                    if has_tags {
                        events.push(TaskEvent::TagsChanged);
                    }
                }
                ImportTaskOutcome::Completed { id } => {
                    let due = self
                        .committed_tasks
                        .get(&id)
                        .and_then(|meta| meta.due_date.as_deref());
                    update_earliest(&mut earliest_completed, &id, due);
                    events.push(TaskEvent::Completed(id));
                }
                ImportTaskOutcome::Archived { id } => {
                    let due = self
                        .committed_tasks
                        .get(&id)
                        .and_then(|meta| meta.due_date.as_deref());
                    update_earliest(&mut earliest_updated, &id, due);
                    events.push(TaskEvent::Updated(id));
                }
                ImportTaskOutcome::Refused(error) | ImportTaskOutcome::Failed(error) => {
                    tracing::warn!(
                        scope = "import",
                        %error,
                        "a batched imported task write did not land"
                    );
                    match target {
                        OpTarget::Create {
                            project_id,
                            parent_id,
                        } => {
                            if error == UpdateRefusal::ProjectMissing.error_key() {
                                self.known_projects.remove(&project_id);
                                self.committed_tasks
                                    .retain(|_, meta| meta.project_id != project_id);
                            } else if error == UpdateRefusal::InvalidParent.error_key()
                                && let Some(parent_id) = parent_id
                            {
                                self.committed_tasks.remove(&parent_id);
                            }
                        }
                        OpTarget::Task { id } => {
                            if error == UpdateRefusal::NotFound.error_key() {
                                self.committed_tasks.remove(&id);
                            }
                        }
                    }
                    first_failure.get_or_insert(SinkError(error));
                }
            }
        }

        let batch = (!events.is_empty()).then(|| TaskEventBatch {
            events,
            earliest_created_due: earliest_created.map(|(_, id)| id),
            earliest_completed_due: earliest_completed.map(|(_, id)| id),
            earliest_updated_due: earliest_updated.map(|(_, id)| id),
        });
        Ok((batch, first_failure))
    }

    fn allow_nested(&mut self, tasks: &TasksService) -> Result<bool, SinkError> {
        if let Some(cached) = self.allow_nested {
            return Ok(cached);
        }
        let value = tasks.nested_subtasks().map_err(storage)?;
        self.allow_nested = Some(value);
        Ok(value)
    }

    fn ensure_project(&mut self, tasks: &TasksService, project_id: &str) -> Result<(), SinkError> {
        if self.known_projects.contains(project_id) {
            return Ok(());
        }
        if tasks.project(project_id).map_err(storage)?.is_some() {
            self.known_projects.insert(project_id.to_owned());
            return Ok(());
        }
        Err(SinkError(
            UpdateRefusal::ProjectMissing.error_key().to_owned(),
        ))
    }

    fn ensure_parent(
        &mut self,
        tasks: &TasksService,
        project_id: &str,
        parent_id: &str,
        allow_nested: bool,
    ) -> Result<(), SinkError> {
        let meta = if let Some(meta) = self
            .pending_tasks
            .get(parent_id)
            .or_else(|| self.committed_tasks.get(parent_id))
        {
            meta.clone()
        } else if let Some(view) = tasks.get(parent_id).map_err(storage)? {
            let meta = TaskMeta {
                project_id: view.task.project_id,
                parent_id: view.task.parent_id,
                due_date: view.task.due_date,
            };
            self.committed_tasks
                .insert(parent_id.to_owned(), meta.clone());
            meta
        } else {
            return Err(SinkError(
                UpdateRefusal::InvalidParent.error_key().to_owned(),
            ));
        };
        if meta.project_id != project_id || (!allow_nested && meta.parent_id.is_some()) {
            return Err(SinkError(
                UpdateRefusal::InvalidParent.error_key().to_owned(),
            ));
        }
        Ok(())
    }

    fn ensure_task(&mut self, tasks: &TasksService, id: &str) -> Result<(), SinkError> {
        if self.knows_task(id) {
            return Ok(());
        }
        let Some(view) = tasks.get(id).map_err(storage)? else {
            return Err(SinkError(UpdateRefusal::NotFound.error_key().to_owned()));
        };
        self.committed_tasks.insert(
            id.to_owned(),
            TaskMeta {
                project_id: view.task.project_id,
                parent_id: view.task.parent_id,
                due_date: view.task.due_date,
            },
        );
        Ok(())
    }
}

fn update_earliest(slot: &mut Option<(String, String)>, id: &str, due_date: Option<&str>) {
    let Some(due) = due_date else {
        return;
    };
    let replace = match slot {
        None => true,
        Some((best, _)) => due < best.as_str(),
    };
    if replace {
        *slot = Some((due.to_owned(), id.to_owned()));
    }
}

fn storage(error: StorageError) -> SinkError {
    SinkError(error.to_string())
}
