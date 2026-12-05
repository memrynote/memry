//! The bounds of `TaskCreateSchema` and `TaskUpdateSchema`
//! (`packages/contracts/src/tasks-api.ts:88-140`) on the exported task writes. Desktop checks
//! them before its handler runs (`ipc/tasks-handlers.ts:57-61`; memry-desktop
//! `tasks/writes.rs:30`), so a write out of bounds is refused with [`StorageError::Invalid`] and
//! writes nothing, with [`TaskPatch::validate`]'s text.
//!
//! [`Tasks::create_unchecked`] is the create without them, as Electron's sticky send calls the
//! domain's `createTask` (`main/stickies/send.ts:95`).

use crate::api::errors::StorageError;
use crate::api::task_records::TaskChange;
use crate::api::tasks::Tasks;
use crate::domain::tasks::{self, NewTask, Patch, TaskDetails, TaskPatch, TaskWrite};

use super::{NewTaskInput, now_iso, now_ms};

/// A write's fields, set on an empty patch, against the schema's bounds.
pub(super) fn check(set: impl FnOnce(&mut TaskPatch)) -> Result<(), StorageError> {
    let mut patch = TaskPatch::default();
    set(&mut patch);
    patch.validate()
}

/// An optional argument as a nullable field: `None` clears it.
pub(super) fn nullable(value: &Option<String>) -> Patch<String> {
    value.clone().map_or(Patch::Clear, Patch::Set)
}

/// The create's fields, read as memry-desktop's `TaskCreateInput::as_patch` reads them.
pub(super) fn new_task(input: &NewTaskInput) -> Result<(), StorageError> {
    let given = |value: &Option<String>| value.clone().map_or(Patch::Keep, Patch::Set);
    let repeat = input
        .repeat
        .as_ref()
        .map(|rule| rule.to_wire(None, &now_iso(now_ms())));
    TaskPatch {
        title: Some(input.title.clone()),
        description: given(&input.description),
        priority: Some(input.priority),
        due_date: given(&input.due_date),
        due_time: given(&input.due_time),
        start_date: given(&input.start_date),
        repeat_config: repeat.map_or(Patch::Keep, Patch::Set),
        repeat_from: given(&input.repeat_from),
        tags: Some(input.tags.clone()),
        ..TaskPatch::default()
    }
    .validate()
}

impl Tasks {
    /// [`Tasks::create`] without the schema's bounds: an input lands as given. The project and
    /// parent refusals still apply.
    pub fn create_unchecked(&self, input: NewTaskInput) -> Result<TaskChange, StorageError> {
        self.write(move |conn, device, now| {
            let id = tasks::new_task_id();
            let repeat = input
                .repeat
                .as_ref()
                .map(|rule| rule.to_wire(None, &now_iso(now)));
            let task = NewTask {
                id: &id,
                title: &input.title,
                project_id: &input.project_id,
                due_date: input.due_date.as_deref(),
                due_time: input.due_time.as_deref(),
                priority: input.priority,
                repeat_config: repeat.as_ref(),
                tags: &input.tags,
            };
            let details = TaskDetails {
                description: input.description.as_deref(),
                status_id: input.status_id.as_deref(),
                parent_id: input.parent_id.as_deref(),
                start_date: input.start_date.as_deref(),
                repeat_from: input.repeat_from.as_deref(),
                linked_note_ids: &input.linked_note_ids,
                linked_canvas_ids: &input.linked_canvas_ids,
                source_note_id: input.source_note_id.as_deref(),
                position: input.position,
                ..TaskDetails::default()
            };
            tasks::create_detailed(conn, &task, &details, device, now)?.acknowledge();
            Ok(TaskWrite {
                created: vec![id],
                ..TaskWrite::default()
            })
        })
    }
}
