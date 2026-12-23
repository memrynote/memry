//! The project commands (`tasks:project-*` of `ipc/tasks-handlers.ts`, other than `capture-url`
//! and `import-files`, which live in `project_capture`), each one call of `memry_desktop::tasks::service::TasksService`. A refusal
//! stays Electron's envelope; a broken `tasks-api.ts` bound and a storage failure reject with the
//! `CommandError`. Each landed write sends the events the service lists
//! ([`super::tasks::announce`]) and their telemetry ([`super::task_writes::tracked`]); a link,
//! unlink, rename or delete also writes the linked markdown notes' files, in Electron's order
//! ([`ProjectWrite::finish`]).

use std::sync::Arc;

use memry_desktop::error::CoreError;
use memry_desktop::notes::error::NotesError;
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::session::Session;
use memry_desktop::tasks::project_contract::{
    ProjectContentsView, ProjectCreateInput, ProjectLinkItemInput, ProjectLinkView,
    ProjectListForItemInput, ProjectListView, ProjectMutation, ProjectRefView, ProjectReorderInput,
    ProjectSetHomeNoteInput, ProjectSetLinkPinnedInput, ProjectUpdateInput,
    ProjectWithStatusesView,
};
use memry_desktop::tasks::project_notes::ProjectWrite;
use memry_desktop::tasks::service::TasksService;
use memry_desktop::telemetry::TelemetryEvent;
use memry_desktop::telemetry::task_events::{project_home_note_set, project_item_linked};
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::error::CommandError;
use super::notes::{open_vault, service};
use super::task_writes::{track, track_events, tracked};
use super::tasks::{announce, run};

/// [`tracked`] for a project write that leaves linked notes to the property writer. `landed` is
/// tracked only when the whole write, the notes' files included, answered success.
async fn write_notes<R, E, F>(
    app: AppHandle<R>,
    command: &'static str,
    landed: Option<TelemetryEvent>,
    work: F,
) -> Result<ProjectMutation, CommandError>
where
    R: Runtime,
    E: CoreError,
    F: FnOnce(&TasksService) -> Result<ProjectWrite, E> + Send + 'static,
{
    let notes = service(&app)?;
    let open = open_vault(&app)?;
    blocking(command, move || {
        app.state::<Session>()
            .with_open(&open, || {
                let store = app.state::<Arc<DeviceIdentityStore>>().inner().clone();
                let tasks = TasksService::open(&open, store)
                    .map_err(|error| CommandError::from_core(&error))?;
                let written = work(&tasks).map_err(|error| CommandError::from_core(&error))?;
                let mutation = written.finish(&notes, &open, |written| {
                    announce(&app, written);
                    track_events(&app, &written.events);
                });
                if let Some(landed) = landed.filter(|_| mutation.success) {
                    track(&app, landed);
                }
                Ok(mutation)
            })
            .ok_or_else(|| CommandError::from_core(&NotesError::Closed))?
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_project_create<R: Runtime>(
    app: AppHandle<R>,
    input: ProjectCreateInput,
) -> Result<ProjectMutation, CommandError> {
    tracked(app, "tasks_project_create", None, move |tasks| {
        tasks.create_project(input)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_project_get<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<Option<ProjectWithStatusesView>, CommandError> {
    run(app, "tasks_project_get", move |tasks, _| tasks.project(&id)).await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_project_update<R: Runtime>(
    app: AppHandle<R>,
    input: ProjectUpdateInput,
) -> Result<ProjectMutation, CommandError> {
    write_notes(app, "tasks_project_update", None, move |tasks| {
        tasks.update_project(input)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_project_delete<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<ProjectMutation, CommandError> {
    write_notes(app, "tasks_project_delete", None, move |tasks| {
        tasks.delete_project(&id)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_project_list<R: Runtime>(
    app: AppHandle<R>,
) -> Result<ProjectListView, CommandError> {
    run(app, "tasks_project_list", |tasks, _| tasks.projects()).await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_project_archive<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<ProjectMutation, CommandError> {
    tracked(app, "tasks_project_archive", None, move |tasks| {
        tasks.archive_project(&id)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_project_reorder<R: Runtime>(
    app: AppHandle<R>,
    input: ProjectReorderInput,
) -> Result<ProjectMutation, CommandError> {
    tracked(app, "tasks_project_reorder", None, move |tasks| {
        tasks.reorder_projects(input)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_project_link_item<R: Runtime>(
    app: AppHandle<R>,
    input: ProjectLinkItemInput,
) -> Result<ProjectMutation, CommandError> {
    let linked = project_item_linked(&input.item_type);
    write_notes(app, "tasks_project_link_item", Some(linked), move |tasks| {
        tasks.link_project_item(input)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_project_unlink_item<R: Runtime>(
    app: AppHandle<R>,
    input: ProjectLinkItemInput,
) -> Result<ProjectMutation, CommandError> {
    write_notes(app, "tasks_project_unlink_item", None, move |tasks| {
        tasks.unlink_project_item(input)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_project_list_links<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<Vec<ProjectLinkView>, CommandError> {
    run(app, "tasks_project_list_links", move |tasks, _| {
        tasks.project_links(&id)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_project_list_contents<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<ProjectContentsView, CommandError> {
    let open = open_vault(&app)?;
    run(app, "tasks_project_list_contents", move |tasks, _| {
        tasks.project_contents(&id, &open.vault, &open.path)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_project_set_link_pinned<R: Runtime>(
    app: AppHandle<R>,
    input: ProjectSetLinkPinnedInput,
) -> Result<ProjectMutation, CommandError> {
    tracked(app, "tasks_project_set_link_pinned", None, move |tasks| {
        tasks.set_project_link_pinned(input)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_project_set_home_note<R: Runtime>(
    app: AppHandle<R>,
    input: ProjectSetHomeNoteInput,
) -> Result<ProjectMutation, CommandError> {
    tracked(
        app,
        "tasks_project_set_home_note",
        Some(project_home_note_set),
        move |tasks| tasks.set_project_home_note(input),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn tasks_project_list_for_item<R: Runtime>(
    app: AppHandle<R>,
    input: ProjectListForItemInput,
) -> Result<Vec<ProjectRefView>, CommandError> {
    run(app, "tasks_project_list_for_item", move |tasks, _| {
        tasks.projects_for_item(input)
    })
    .await
}
