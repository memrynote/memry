//! The saved-filter commands (`saved-filters:*` of `ipc/saved-filters-handlers.ts`), each one
//! call of `memry_desktop::tasks::service::TasksService`. A missing filter stays Electron's
//! `{ success: false, error }` envelope; a broken `saved-filters-api.ts` bound and a storage
//! failure reject with the `CommandError`. A landed create, update or delete sends its event.

use memry_desktop::tasks::saved_filters::{
    SavedFilterCreateInput, SavedFilterListView, SavedFilterMutation, SavedFilterReorderInput,
    SavedFilterResult, SavedFilterUpdateInput,
};
use tauri::{AppHandle, Runtime};

use super::error::{CommandError, ErrorKind, log_soft_failure};
use super::tasks::run;
use crate::events::{
    SavedFilterCreatedEvent, SavedFilterDeletedEvent, SavedFilterUpdatedEvent, broadcast,
};

fn log_if_refused(command: &str, success: bool, error: Option<&str>) {
    if !success && let Some(message) = error {
        log_soft_failure(command, ErrorKind::Invalid, "saved_filter_refused", message);
    }
}

#[tauri::command]
#[specta::specta]
pub async fn saved_filters_list<R: Runtime>(
    app: AppHandle<R>,
) -> Result<SavedFilterListView, CommandError> {
    run(app, "saved_filters_list", |tasks, _| tasks.saved_filters()).await
}

#[tauri::command]
#[specta::specta]
pub async fn saved_filters_create<R: Runtime>(
    app: AppHandle<R>,
    input: SavedFilterCreateInput,
) -> Result<SavedFilterMutation, CommandError> {
    let mutation = run(app.clone(), "saved_filters_create", move |tasks, _| {
        tasks.create_saved_filter(input)
    })
    .await?;
    log_if_refused(
        "saved_filters_create",
        mutation.success,
        mutation.error.as_deref(),
    );
    if let Some(saved_filter) = &mutation.saved_filter {
        let saved_filter = saved_filter.clone();
        broadcast(&app, SavedFilterCreatedEvent { saved_filter });
    }
    Ok(mutation)
}

#[tauri::command]
#[specta::specta]
pub async fn saved_filters_update<R: Runtime>(
    app: AppHandle<R>,
    input: SavedFilterUpdateInput,
) -> Result<SavedFilterMutation, CommandError> {
    let id = input.id.clone();
    let mutation = run(app.clone(), "saved_filters_update", move |tasks, _| {
        tasks.update_saved_filter(input)
    })
    .await?;
    log_if_refused(
        "saved_filters_update",
        mutation.success,
        mutation.error.as_deref(),
    );
    if let Some(saved_filter) = &mutation.saved_filter {
        let saved_filter = saved_filter.clone();
        broadcast(&app, SavedFilterUpdatedEvent { id, saved_filter });
    }
    Ok(mutation)
}

#[tauri::command]
#[specta::specta]
pub async fn saved_filters_delete<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<SavedFilterResult, CommandError> {
    let target = id.clone();
    let result = run(app.clone(), "saved_filters_delete", move |tasks, _| {
        tasks.delete_saved_filter(&target)
    })
    .await?;
    log_if_refused(
        "saved_filters_delete",
        result.success,
        result.error.as_deref(),
    );
    if result.success {
        broadcast(&app, SavedFilterDeletedEvent { id });
    }
    Ok(result)
}

#[tauri::command]
#[specta::specta]
pub async fn saved_filters_reorder<R: Runtime>(
    app: AppHandle<R>,
    input: SavedFilterReorderInput,
) -> Result<SavedFilterResult, CommandError> {
    let result = run(app, "saved_filters_reorder", move |tasks, _| {
        tasks.reorder_saved_filters(input)
    })
    .await?;
    log_if_refused(
        "saved_filters_reorder",
        result.success,
        result.error.as_deref(),
    );
    Ok(result)
}
