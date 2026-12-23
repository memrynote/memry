//! The snooze commands of `ipc/inbox-handlers.ts` (Step 27, #3544): `inbox:snooze`,
//! `inbox:unsnooze` and `inbox:getSnoozed`, each one call of
//! `memry_desktop::services::inbox_items`. After a committed edit the shell asks for a push and
//! sends its event, as `syncInboxUpdate` and `emitSnoozeEvent` do. Snooze and unsnooze are
//! tracked as `inbox_snoozed`; the resurface pass that closes the funnel is
//! `shell::inbox_review`.

use std::sync::Arc;

use memry_desktop::services::inbox_items::{CaptureResponse, SnoozeInput, SnoozedItemView};
use memry_desktop::telemetry::Service;
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::error::CommandError;
use super::inbox::opened;
use super::inbox_crud::publish;

/// `trackMainEvent('inbox_snoozed', { surface: 'inbox', action, result })`.
fn track<R: Runtime>(app: &AppHandle<R>, action: &str, success: bool) {
    let Some(telemetry) = app.try_state::<Arc<Service>>() else {
        return;
    };
    let mut event = Service::event("inbox_snoozed", "inbox", action);
    event.result = Some(if success { "success" } else { "failed" }.to_owned());
    telemetry.track_main_event(event);
}

/// `inbox:snooze`: a refusal answers `success: false`; a snooze sends `inbox:snoozed`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_snooze<R: Runtime>(
    app: AppHandle<R>,
    input: SnoozeInput,
) -> Result<CaptureResponse, CommandError> {
    blocking("inbox_snooze", move || {
        let written = opened(&app)?.snooze_item(input);
        publish(&app, written.wrote);
        track(&app, "snoozed", written.response.success);
        Ok(written.response)
    })
    .await
}

/// `inbox:unsnooze`: a refusal answers `success: false`; desktop sends no event for it.
#[tauri::command]
#[specta::specta]
pub async fn inbox_unsnooze<R: Runtime>(
    app: AppHandle<R>,
    item_id: String,
) -> Result<CaptureResponse, CommandError> {
    blocking("inbox_unsnooze", move || {
        let written = opened(&app)?.unsnooze(item_id);
        publish(&app, written.wrote);
        track(&app, "unsnoozed", written.response.success);
        Ok(written.response)
    })
    .await
}

/// `inbox:getSnoozed`: snoozed, unfiled captures, soonest first.
#[tauri::command]
#[specta::specta]
pub async fn inbox_get_snoozed<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<SnoozedItemView>, CommandError> {
    blocking("inbox_get_snoozed", move || {
        opened(&app)?
            .snoozed()
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}
