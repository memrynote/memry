//! The task writes other than `tasks:update` (`tasks:create` through `tasks:bulk-archive` of
//! `ipc/tasks-handlers.ts`) and `tasks:get-activity`, each one call of
//! `memry_desktop::tasks::service::TasksService`. A refusal stays Electron's envelope; a broken
//! `tasks-api.ts` bound and a storage failure reject with the `CommandError`. Each landed write
//! sends the events the service lists ([`super::tasks::announce`]) and the telemetry Electron's
//! publisher tracks for them ([`tracked`]).

use std::sync::Arc;

use memry_desktop::error::CoreError;
use memry_desktop::tasks::contract::TaskMutation;
use memry_desktop::tasks::service::{TaskEvent, TaskWritten, TasksService};
use memry_desktop::tasks::write_contract::{
    BulkDeletion, BulkIdsInput, BulkMoveInput, BulkMutation, ConvertToSubtaskInput, TaskAck,
    TaskActivityListInput, TaskActivityPageView, TaskCompleteInput, TaskCompletion,
    TaskCompletionUndo, TaskCreateInput, TaskMoveInput, TaskReorderInput, TaskSubtasks,
};
use memry_desktop::telemetry::task_events::{for_task_event, task_reopened};
use memry_desktop::telemetry::{Service, TelemetryEvent};
use tauri::{AppHandle, Manager, Runtime};

use super::error::CommandError;
use super::tasks::{announce, run};

/// Queues one main-process telemetry event; without a telemetry service there is none to queue.
pub(super) fn track<R: Runtime>(app: &AppHandle<R>, event: TelemetryEvent) {
    if let Some(telemetry) = app.try_state::<Arc<Service>>() {
        telemetry.track_main_event(event);
    }
}

/// The telemetry of a committed write's events, as `publisher.ts:50-135` tracks each one.
pub(crate) fn track_events<R: Runtime>(app: &AppHandle<R>, events: &[TaskEvent]) {
    for event in events.iter().filter_map(for_task_event) {
        track(app, event);
    }
}

/// [`super::tasks::write`] that also tracks the write's events. When the write landed (it has
/// events; a refusal has none), `landed` is tracked after them, as the handlers that track their
/// own event do after the domain's publisher ran.
pub(super) async fn tracked<R, M, E, F>(
    app: AppHandle<R>,
    command: &'static str,
    landed: Option<fn() -> TelemetryEvent>,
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
        track_events(app, &written.events);
        if let Some(landed) = landed.filter(|_| !written.events.is_empty()) {
            track(app, landed());
        }
        Ok::<_, E>(written.mutation)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_create<R: Runtime>(
    app: AppHandle<R>,
    input: TaskCreateInput,
) -> Result<TaskMutation, CommandError> {
    tracked(app, "tasks_create", None, move |tasks| tasks.create(input)).await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_delete<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    subtasks: Option<TaskSubtasks>,
) -> Result<TaskAck, CommandError> {
    let subtasks = subtasks.unwrap_or_default();
    tracked(app, "tasks_delete", None, move |tasks| {
        tasks.delete(&id, subtasks)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_complete<R: Runtime>(
    app: AppHandle<R>,
    input: TaskCompleteInput,
) -> Result<TaskCompletion, CommandError> {
    tracked(app, "tasks_complete", None, move |tasks| {
        tasks.complete(input)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_uncomplete<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<TaskMutation, CommandError> {
    tracked(app, "tasks_uncomplete", Some(task_reopened), move |tasks| {
        tasks.uncomplete(&id)
    })
    .await
}

/// Tauri-only: reverts what `tasks_complete` answered in `undo`, next occurrence included.
#[tauri::command]
#[specta::specta]
pub async fn tasks_undo_completion<R: Runtime>(
    app: AppHandle<R>,
    undo: TaskCompletionUndo,
) -> Result<TaskAck, CommandError> {
    tracked(app, "tasks_undo_completion", None, move |tasks| {
        tasks.undo_completion(undo)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_archive<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<TaskAck, CommandError> {
    tracked(app, "tasks_archive", None, move |tasks| {
        tasks.set_archived(&id, true)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_unarchive<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<TaskAck, CommandError> {
    tracked(app, "tasks_unarchive", None, move |tasks| {
        tasks.set_archived(&id, false)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_move<R: Runtime>(
    app: AppHandle<R>,
    input: TaskMoveInput,
) -> Result<TaskMutation, CommandError> {
    tracked(app, "tasks_move", None, move |tasks| tasks.move_task(input)).await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_reorder<R: Runtime>(
    app: AppHandle<R>,
    input: TaskReorderInput,
) -> Result<TaskAck, CommandError> {
    tracked(app, "tasks_reorder", None, move |tasks| {
        tasks.reorder(input)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_duplicate<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<TaskMutation, CommandError> {
    tracked(app, "tasks_duplicate", None, move |tasks| {
        tasks.duplicate(&id)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_convert_to_subtask<R: Runtime>(
    app: AppHandle<R>,
    input: ConvertToSubtaskInput,
) -> Result<TaskMutation, CommandError> {
    tracked(app, "tasks_convert_to_subtask", None, move |tasks| {
        tasks.convert_to_subtask(input)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_convert_to_task<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<TaskMutation, CommandError> {
    tracked(app, "tasks_convert_to_task", None, move |tasks| {
        tasks.convert_to_task(&id)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_bulk_complete<R: Runtime>(
    app: AppHandle<R>,
    input: BulkIdsInput,
) -> Result<BulkMutation, CommandError> {
    tracked(app, "tasks_bulk_complete", None, move |tasks| {
        tasks.bulk_complete(input)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_bulk_delete<R: Runtime>(
    app: AppHandle<R>,
    input: BulkIdsInput,
) -> Result<BulkDeletion, CommandError> {
    tracked(app, "tasks_bulk_delete", None, move |tasks| {
        tasks.bulk_delete(input)
    })
    .await
}

/// Tauri-only: undoes a bulk delete under the same ids, from the `deletedIds` it answered.
#[tauri::command]
#[specta::specta]
pub async fn tasks_restore<R: Runtime>(
    app: AppHandle<R>,
    input: BulkIdsInput,
) -> Result<BulkMutation, CommandError> {
    tracked(app, "tasks_restore", None, move |tasks| {
        tasks.restore(input)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_bulk_move<R: Runtime>(
    app: AppHandle<R>,
    input: BulkMoveInput,
) -> Result<BulkMutation, CommandError> {
    tracked(app, "tasks_bulk_move", None, move |tasks| {
        tasks.bulk_move(input)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_bulk_archive<R: Runtime>(
    app: AppHandle<R>,
    input: BulkIdsInput,
) -> Result<BulkMutation, CommandError> {
    tracked(app, "tasks_bulk_archive", None, move |tasks| {
        tasks.bulk_archive(input)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_get_activity<R: Runtime>(
    app: AppHandle<R>,
    input: TaskActivityListInput,
) -> Result<TaskActivityPageView, CommandError> {
    run(app, "tasks_get_activity", move |tasks, _| {
        tasks.activity(input)
    })
    .await
}
