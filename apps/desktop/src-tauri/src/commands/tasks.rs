//! The task reads, the task update and the status commands (`tasks:*` of
//! `ipc/tasks-handlers.ts`), each one call of `memry_desktop::tasks::service::TasksService`.
//! A refusal Electron answers with `{ success: false, error }` stays that envelope; a broken
//! `tasks-api.ts` bound and a storage failure reject with the `CommandError`.
//!
//! After a landed write [`announce`] sends the events the service lists, in `publisher.ts`'s
//! order. The status commands send nothing, as Electron's publisher sends nothing for them. Every
//! landed write, a status one included, asks sync for one push, as Electron's queue does for each
//! row it enqueues (`runtime.ts:899`). The notes whose header status a write moved take it into
//! their files through the vault's task store, whoever wrote
//! (`memry_desktop::notes::service::NotesService::register_task_status`). The other task writes
//! live in `task_writes`, the project commands in `task_projects`.

use std::sync::Arc;

use memry_desktop::error::CoreError;
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::session::Session;
use memry_desktop::tasks::contract::{
    StatusCreateInput, StatusMutation, StatusReorderInput, StatusUpdateInput, StatusView,
    TaskListInput, TaskListItemView, TaskMutation, TaskPageView, TaskStatsView, TaskTagCount,
    TaskUpdateInput, TaskView,
};
use memry_desktop::tasks::note_carried::{
    CarriedTasksInput, CarriedTasksResponse, carried_task_ids,
};
use memry_desktop::tasks::service::{TaskEvent, TaskWritten, TasksService};
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::calendar::{projection, source_changed};
use super::error::{CommandError, ErrorKind};
use super::notes::open_vault;
use crate::events::{
    NoteTagsChangedEvent, ProjectCreatedEvent, ProjectDeletedEvent, ProjectUpdatedEvent,
    TaskCompletedEvent, TaskCreatedEvent, TaskDeletedEvent, TaskMovedEvent, TaskReorderedEvent,
    TaskUpdatedEvent, broadcast,
};

pub(super) fn tasks_service<R: Runtime>(app: &AppHandle<R>) -> Result<TasksService, CommandError> {
    let open = open_vault(app)?;
    let store = app.state::<Arc<DeviceIdentityStore>>().inner().clone();
    TasksService::open(&open, store).map_err(|error| CommandError::from_core(&error))
}

/// Runs `work` on the open vault's service off the async runtime.
pub(super) async fn run<R, T, E, F>(
    app: AppHandle<R>,
    command: &'static str,
    work: F,
) -> Result<T, CommandError>
where
    R: Runtime,
    T: Send + 'static,
    E: CoreError,
    F: FnOnce(&TasksService, &AppHandle<R>) -> Result<T, E> + Send + 'static,
{
    blocking(command, move || {
        let tasks = tasks_service(&app)?;
        work(&tasks, &app).map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// The events of one task write, after it committed, in the order the service lists them, then
/// the calendar effects of each task it touched ([`announce_events`]). A refusal has none. The
/// write's outbox rows ask sync for their push themselves (#7126).
pub fn announce<R: Runtime, M>(app: &AppHandle<R>, written: &TaskWritten<M>) {
    announce_events(app, &written.events);
}

/// The `events` of one committed task write, then one calendar effect for every task they
/// touched (`publishTaskChanged` / `publishTaskRemoved`, `tasks/runtime-effects.ts:6-20`): the
/// app's commands, the agent's task tools and an import's checklist tasks all send these.
pub fn announce_events<R: Runtime>(app: &AppHandle<R>, events: &[TaskEvent]) {
    for event in events {
        announce_event(app, event);
    }
    let tasks = events.iter().flat_map(|event| match event {
        TaskEvent::Created(id)
        | TaskEvent::Updated(id)
        | TaskEvent::Deleted(id)
        | TaskEvent::Completed(id)
        | TaskEvent::Moved(id) => std::slice::from_ref(id),
        TaskEvent::Reordered(ids) => ids.as_slice(),
        TaskEvent::TagsChanged
        | TaskEvent::ProjectCreated(_)
        | TaskEvent::ProjectUpdated(_)
        | TaskEvent::ProjectDeleted(_) => &[],
    });
    source_changed(app, tasks.map(|id| projection(format!("task:{id}"))));
}

/// Runs one status write; a landed one rewrote its project's `statuses`.
async fn status_write<R, E, F>(
    app: AppHandle<R>,
    command: &'static str,
    work: F,
) -> Result<StatusMutation, CommandError>
where
    R: Runtime,
    E: CoreError,
    F: FnOnce(&TasksService) -> Result<StatusMutation, E> + Send + 'static,
{
    run(app, command, move |tasks, _| work(tasks)).await
}

/// The renderer event of one task write's `event`.
pub fn announce_event<R: Runtime>(app: &AppHandle<R>, event: &TaskEvent) {
    match event {
        TaskEvent::Created(id) => broadcast(app, TaskCreatedEvent { id: id.clone() }),
        TaskEvent::Updated(id) => broadcast(app, TaskUpdatedEvent { id: id.clone() }),
        TaskEvent::Deleted(id) => broadcast(app, TaskDeletedEvent { id: id.clone() }),
        TaskEvent::Completed(id) => broadcast(app, TaskCompletedEvent { id: id.clone() }),
        TaskEvent::Moved(id) => broadcast(app, TaskMovedEvent { id: id.clone() }),
        TaskEvent::TagsChanged => broadcast(app, NoteTagsChangedEvent),
        TaskEvent::ProjectCreated(id) => broadcast(app, ProjectCreatedEvent { id: id.clone() }),
        TaskEvent::ProjectUpdated(id) => broadcast(app, ProjectUpdatedEvent { id: id.clone() }),
        TaskEvent::ProjectDeleted(id) => broadcast(app, ProjectDeletedEvent { id: id.clone() }),
        TaskEvent::Reordered(ids) => broadcast(
            app,
            TaskReorderedEvent {
                task_ids: ids.clone(),
            },
        ),
    }
}

/// Runs one task write and, once it committed, sends its events; answers its envelope.
pub(super) async fn write<R, M, E, F>(
    app: AppHandle<R>,
    command: &'static str,
    work: F,
) -> Result<M, CommandError>
where
    R: Runtime,
    M: Send + 'static,
    E: CoreError,
    F: FnOnce(&TasksService) -> Result<TaskWritten<M>, E> + Send + 'static,
{
    run(app, command, move |tasks, app| {
        let written = work(tasks)?;
        announce(app, &written);
        if written
            .events
            .iter()
            .any(|event| matches!(event, TaskEvent::Updated(_)))
        {
            crate::shell::telemetry_hooks::track_task_updated(app);
        }
        Ok::<_, E>(written.mutation)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_get<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<Option<TaskListItemView>, CommandError> {
    run(app, "tasks_get", move |tasks, _| tasks.get(&id)).await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_list<R: Runtime>(
    app: AppHandle<R>,
    input: TaskListInput,
) -> Result<TaskPageView, CommandError> {
    run(app, "tasks_list", move |tasks, _| tasks.list(input)).await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_update<R: Runtime>(
    app: AppHandle<R>,
    input: TaskUpdateInput,
) -> Result<TaskMutation, CommandError> {
    write(app, "tasks_update", move |tasks| tasks.update(input)).await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_get_subtasks<R: Runtime>(
    app: AppHandle<R>,
    parent_id: String,
) -> Result<Vec<TaskListItemView>, CommandError> {
    run(app, "tasks_get_subtasks", move |tasks, _| {
        tasks.subtasks(&parent_id)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_get_tags<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<TaskTagCount>, CommandError> {
    run(app, "tasks_get_tags", |tasks, _| tasks.tags()).await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_get_stats<R: Runtime>(app: AppHandle<R>) -> Result<TaskStatsView, CommandError> {
    run(app, "tasks_get_stats", |tasks, _| tasks.stats()).await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_get_today<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<TaskListItemView>, CommandError> {
    run(app, "tasks_get_today", |tasks, _| tasks.today()).await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_get_upcoming<R: Runtime>(
    app: AppHandle<R>,
    days: Option<i64>,
) -> Result<Vec<TaskListItemView>, CommandError> {
    run(app, "tasks_get_upcoming", move |tasks, _| {
        tasks.upcoming(days)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_get_overdue<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<TaskListItemView>, CommandError> {
    run(app, "tasks_get_overdue", |tasks, _| tasks.overdue()).await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_get_linked_tasks<R: Runtime>(
    app: AppHandle<R>,
    note_id: String,
) -> Result<Vec<TaskView>, CommandError> {
    run(app, "tasks_get_linked_tasks", move |tasks, _| {
        tasks.linked_tasks(&note_id)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_status_list<R: Runtime>(
    app: AppHandle<R>,
    project_id: String,
) -> Result<Vec<StatusView>, CommandError> {
    run(app, "tasks_status_list", move |tasks, _| {
        tasks.statuses(&project_id)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_status_create<R: Runtime>(
    app: AppHandle<R>,
    input: StatusCreateInput,
) -> Result<StatusMutation, CommandError> {
    status_write(app, "tasks_status_create", move |tasks| {
        tasks.create_status(input)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_status_update<R: Runtime>(
    app: AppHandle<R>,
    input: StatusUpdateInput,
) -> Result<StatusMutation, CommandError> {
    status_write(app, "tasks_status_update", move |tasks| {
        tasks.update_status(input)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_status_delete<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<StatusMutation, CommandError> {
    status_write(app, "tasks_status_delete", move |tasks| {
        tasks.delete_status(&id)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_status_reorder<R: Runtime>(
    app: AppHandle<R>,
    input: StatusReorderInput,
) -> Result<StatusMutation, CommandError> {
    status_write(app, "tasks_status_reorder", move |tasks| {
        tasks.reorder_statuses(input)
    })
    .await
}

/// `notes:get-carried-tasks`: the tasks a delete of these notes and folders would leave behind
/// (`memry_desktop::tasks::note_carried`). Read-only: the renderer deletes them itself once the
/// notes are gone. With no vault open the answer is none, as Electron's with no database.
#[tauri::command]
#[specta::specta]
pub async fn notes_get_carried_tasks<R: Runtime>(
    app: AppHandle<R>,
    input: CarriedTasksInput,
) -> Result<CarriedTasksResponse, CommandError> {
    if input.out_of_bounds() {
        return Err(CommandError::new(
            ErrorKind::Invalid,
            "invalid_input",
            "too many notes or folders",
        ));
    }
    blocking("notes_get_carried_tasks", move || {
        let Some(open) = app.state::<Session>().current() else {
            return Ok(CarriedTasksResponse {
                task_ids: Vec::new(),
            });
        };
        let tasks = tasks_service(&app)?;
        carried_task_ids(&open, &tasks, input).map_err(|error| CommandError::from_core(&error))
    })
    .await
}
