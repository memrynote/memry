//! The read commands of `ipc/inbox-query-handlers.ts` (Step 27, #3544): `inbox:getJobs`,
//! `getTags`, `getStats`, `getPatterns`, `getStaleThreshold`, `setStaleThreshold`,
//! `listArchived` and `getFilingHistory`, each one call of
//! `memry_desktop::services::inbox_items` over the open vault.

use memry_desktop::services::inbox_items::{
    CapturePatternView, DEFAULT_STALE_DAYS, FilingHistoryInput, FilingHistoryResponse,
    InboxJobListInput, InboxJobsResponse, InboxListResponse, InboxStatsView, InboxSuccess,
    InboxTagCount, ListArchivedInput,
};
use memry_desktop::session::Session;
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::error::CommandError;
use super::inbox::opened;

/// `inbox:getJobs`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_get_jobs<R: Runtime>(
    app: AppHandle<R>,
    input: Option<InboxJobListInput>,
) -> Result<InboxJobsResponse, CommandError> {
    blocking("inbox_get_jobs", move || {
        opened(&app)?
            .jobs(input.unwrap_or_default())
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// `inbox:getTags`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_get_tags<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<InboxTagCount>, CommandError> {
    blocking("inbox_get_tags", move || {
        opened(&app)?
            .tags()
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// `inbox:getStats`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_get_stats<R: Runtime>(
    app: AppHandle<R>,
) -> Result<InboxStatsView, CommandError> {
    blocking("inbox_get_stats", move || {
        opened(&app)?
            .stats()
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// `inbox:getPatterns`: the empty pattern when the inbox cannot open (no vault, no device
/// identity) or the read fails, as desktop's two `try`/`catch` blocks answer.
#[tauri::command]
#[specta::specta]
pub async fn inbox_get_patterns<R: Runtime>(
    app: AppHandle<R>,
) -> Result<CapturePatternView, CommandError> {
    blocking("inbox_get_patterns", move || {
        let items = match opened(&app) {
            Ok(items) => items,
            Err(error) => {
                tracing::warn!(scope = "Inbox", %error, "the inbox is not ready for capture patterns");
                return Ok(CapturePatternView::empty());
            }
        };
        Ok(items.patterns().unwrap_or_else(|error| {
            tracing::error!(scope = "Inbox", %error, "capture patterns failed");
            CapturePatternView::empty()
        }))
    })
    .await
}

/// `inbox:getStaleThreshold`: the default while no vault is open, as desktop's read does.
#[tauri::command]
#[specta::specta]
pub async fn inbox_get_stale_threshold<R: Runtime>(app: AppHandle<R>) -> Result<u32, CommandError> {
    blocking("inbox_get_stale_threshold", move || {
        let days = if app.state::<Session>().current().is_none() {
            DEFAULT_STALE_DAYS
        } else {
            opened(&app)?.stale_threshold()
        };
        Ok(u32::try_from(days).unwrap_or(7))
    })
    .await
}

/// `inbox:setStaleThreshold`: clamped to 1..=365 days.
#[tauri::command]
#[specta::specta]
pub async fn inbox_set_stale_threshold<R: Runtime>(
    app: AppHandle<R>,
    days: f64,
) -> Result<InboxSuccess, CommandError> {
    blocking("inbox_set_stale_threshold", move || {
        Ok(opened(&app)?.set_stale_threshold(days))
    })
    .await
}

/// `inbox:listArchived`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_list_archived<R: Runtime>(
    app: AppHandle<R>,
    input: Option<ListArchivedInput>,
) -> Result<InboxListResponse, CommandError> {
    blocking("inbox_list_archived", move || {
        opened(&app)?
            .list_archived(input.unwrap_or_default())
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// `inbox:getFilingHistory`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_get_filing_history<R: Runtime>(
    app: AppHandle<R>,
    input: Option<FilingHistoryInput>,
) -> Result<FilingHistoryResponse, CommandError> {
    blocking("inbox_get_filing_history", move || {
        opened(&app)?
            .filing_history(input.unwrap_or_default())
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}
