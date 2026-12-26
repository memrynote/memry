//! The bulk commands of `ipc/inbox-batch-handlers.ts` (Step 27, #3544): `inbox:bulkSnooze`,
//! `bulkArchive` and `bulkTag`, each one call of `memry_desktop::services::inbox_items`. Every
//! item is its own write; after them the shell asks for one push and sends each written item's
//! event, as desktop's per-item `syncInboxUpdate` and `emitInboxEvent` do. Each call is tracked
//! once with the processed count (`trackBulk`).

use std::sync::Arc;

use memry_desktop::services::inbox_items::{
    self, BulkArchiveInput, BulkResponse, BulkSnoozeInput, BulkTagInput, BulkWritten, InboxItems,
};
use memry_desktop::telemetry::Service;
use memry_desktop::telemetry::events::Metrics;
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::error::CommandError;
use super::inbox::opened;
use super::inbox_crud::publish;

/// Publishes the writes and tracks the call as `trackBulk` does.
pub(super) fn finish<R: Runtime>(
    app: &AppHandle<R>,
    written: BulkWritten,
    tracked: Option<(&str, &str)>,
    source: &str,
) -> BulkResponse {
    publish(app, written.wrote);
    let response = written.response;
    if let Some((name, action)) = tracked
        && let Some(telemetry) = app.try_state::<Arc<Service>>()
    {
        let mut event = Service::event(name, "inbox", action);
        event.source = Some(source.to_owned());
        event.result = Some(
            if response.success {
                "success"
            } else {
                "failed"
            }
            .to_owned(),
        );
        event.metrics = Some(Metrics {
            item_count: Some(f64::from(response.processed_count)),
            ..Metrics::default()
        });
        telemetry.track_main_event(event);
    }
    response
}

/// Desktop's `requireDatabase` throw inside a per-item catch: with no vault open, `refuse`
/// answers each item with its message; any other failure to open the inbox rejects.
fn or_without_vault<R: Runtime, T>(
    app: &AppHandle<R>,
    input: T,
    write: impl FnOnce(InboxItems, T) -> BulkWritten,
    refuse: impl FnOnce(T, &str) -> BulkWritten,
) -> Result<BulkWritten, CommandError> {
    match opened(app) {
        Ok(items) => Ok(write(items, input)),
        Err(error) if error.code == "no_vault_open" => Ok(refuse(input, &error.message)),
        Err(error) => Err(error),
    }
}

/// `inbox:bulkSnooze`: a missing field answers `success: false`, as desktop's checks do, and so
/// does each item with no vault open.
#[tauri::command]
#[specta::specta]
pub async fn inbox_bulk_snooze<R: Runtime>(
    app: AppHandle<R>,
    input: Option<BulkSnoozeInput>,
) -> Result<BulkResponse, CommandError> {
    blocking("inbox_bulk_snooze", move || {
        let written = or_without_vault(
            &app,
            input,
            |items, input| items.bulk_snooze(input),
            inbox_items::bulk_snooze_without_vault,
        )?;
        Ok(finish(
            &app,
            written,
            Some(("inbox_snoozed", "snoozed")),
            "bulk",
        ))
    })
    .await
}

/// `inbox:bulkArchive`: a schema refusal rejects; with no vault open each item answers
/// `success: false`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_bulk_archive<R: Runtime>(
    app: AppHandle<R>,
    input: BulkArchiveInput,
) -> Result<BulkResponse, CommandError> {
    blocking("inbox_bulk_archive", move || {
        inbox_items::check_bulk_archive(&input).map_err(|e| CommandError::from_core(&e))?;
        let written = or_without_vault(
            &app,
            input,
            |items, input| items.bulk_archive(input),
            inbox_items::bulk_archive_without_vault,
        )?;
        Ok(finish(
            &app,
            written,
            Some(("inbox_archived", "archived")),
            "bulk",
        ))
    })
    .await
}

/// `inbox:bulkTag`: a schema refusal rejects, and so does a closed vault (desktop calls
/// `requireDatabase` outside its catch); device-local, so no push.
#[tauri::command]
#[specta::specta]
pub async fn inbox_bulk_tag<R: Runtime>(
    app: AppHandle<R>,
    input: BulkTagInput,
) -> Result<BulkResponse, CommandError> {
    blocking("inbox_bulk_tag", move || {
        inbox_items::check_bulk_tag(&input).map_err(|e| CommandError::from_core(&e))?;
        let written = opened(&app)?.bulk_tag(input);
        Ok(finish(&app, written, None, "bulk"))
    })
    .await
}
