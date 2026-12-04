//! The inbox commands of `ipc/inbox-handlers.ts` and `ipc/inbox-query-handlers.ts` (Step 27,
//! #3544): `inbox:captureText`, `inbox:list` and `inbox:get`, each one call of
//! `memry_desktop::services::inbox_items` over the open vault's `Inbox`. A new capture sends
//! [`InboxCapturedEvent`] after it committed; a text, link or image capture then sends
//! `syncInboxCreate`'s calendar effects, as `emitCapturedAndSync` does.

use std::sync::Arc;

use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::services::inbox_items::{
    self, CaptureResponse, CaptureTextInput, InboxItemView, InboxItems, InboxListInput,
    InboxListResponse,
};
use memry_desktop::session::Session;
use memry_desktop::telemetry::Service;
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::error::CommandError;
use super::notes::open_vault;
use crate::events::{InboxCapturedEvent, broadcast};

pub(crate) fn opened<R: Runtime>(app: &AppHandle<R>) -> Result<InboxItems, CommandError> {
    let open = open_vault(app)?;
    let store = app.state::<Arc<DeviceIdentityStore>>().inner().clone();
    InboxItems::open(&open, store).map_err(|error| CommandError::from_core(&error))
}

/// `trackInboxCaptured`.
pub(super) fn track<R: Runtime>(app: &AppHandle<R>, capture_type: &str, success: bool) {
    let Some(telemetry) = app.try_state::<Arc<Service>>() else {
        return;
    };
    let mut event = Service::event("inbox_captured", "inbox", "captured");
    event.object_type = Some(format!("inbox_{capture_type}"));
    event.result = Some(if success { "success" } else { "failed" }.to_owned());
    event.dimensions = Some([("capture_type".to_owned(), capture_type.to_owned())].into());
    telemetry.track_main_event(event);
}

/// `inbox:captureText`: a schema refusal rejects; a write the core refuses answers
/// `success: false`; a duplicate of a live capture answers it unless `force`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_capture_text<R: Runtime>(
    app: AppHandle<R>,
    input: CaptureTextInput,
) -> Result<CaptureResponse, CommandError> {
    blocking("inbox_capture_text", move || {
        inbox_items::check_capture_text(&input).map_err(|e| CommandError::from_core(&e))?;
        let items = opened(&app)?;
        let response = items.capture_text(input);
        track(&app, "text", response.success);
        if let Some(item) = &response.item {
            announce_and_sync(&app, &items, &item.id);
        }
        Ok(response)
    })
    .await
}

/// The outbox row goes out now, not at the next 60 s tick, and the capture is announced as the
/// inbox list shows it. A voice memo stops here (`capture.ts:314-319`): its calendar effects wait
/// for its attachment upload (`attachment-sync.ts:153`).
pub(super) fn announce<R: Runtime>(app: &AppHandle<R>, items: &InboxItems, id: &str) {
    if let Some(supervisor) = app.state::<Session>().sync_supervisor() {
        supervisor.request_push();
    }
    match items.list_item(id.to_owned()) {
        Ok(Some(item)) => broadcast(app, InboxCapturedEvent { item }),
        Ok(None) => {}
        Err(error) => tracing::warn!(
            scope = "Inbox",
            %error,
            "a capture landed but its event was not sent"
        ),
    }
}

/// `emitCapturedAndSync`: [`announce`], then `syncInboxCreate`'s `calendar:changed` and Google
/// push request (`inbox/domain.ts:222-224`, `runtime-effects.ts:14-15`).
pub(super) fn announce_and_sync<R: Runtime>(app: &AppHandle<R>, items: &InboxItems, id: &str) {
    announce(app, items, id);
    super::inbox_crud::calendar_effects(app, &[id.to_owned()]);
}

/// `inbox:list`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_list<R: Runtime>(
    app: AppHandle<R>,
    input: Option<InboxListInput>,
) -> Result<InboxListResponse, CommandError> {
    blocking("inbox_list", move || {
        opened(&app)?
            .list(input.unwrap_or_default())
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// `inbox:get`: one live capture, or `null`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_get<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<Option<InboxItemView>, CommandError> {
    blocking("inbox_get", move || {
        opened(&app)?
            .get(id)
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}
