//! The convert commands of `ipc/inbox-handlers.ts:149-168` (Step 27, #3544):
//! `inbox:convertToNote`, `-Task`, `-Event` and `-Reminder`, each over
//! `memry_desktop::services::inbox_items`. A refused conversion answers `success: false` with
//! Electron's message. After it lands: the target's event (`tasks:created`, `calendar:changed`,
//! `reminder:created`; a note's come from the notes service), `inbox:filed`, one push, and the
//! `inbox_filed` telemetry Electron's handler tracks.

use std::sync::Arc;

use memry_desktop::services::inbox_items::{
    ConvertEventInput, ConvertEventResponse, ConvertNoteOptions, ConvertReminderInput,
    ConvertReminderResponse, ConvertTaskInput, ConvertTaskResponse, FileResponse, FileTarget,
};
use memry_desktop::telemetry::Service;
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::calendar::{projection, source_changed};
use super::error::CommandError;
use super::inbox::opened;
use super::inbox_crud::publish;
use super::inbox_file::track;
use super::notes::{open_vault, service};
use crate::events::{
    CalendarChangeEntityType, CalendarChangedEvent, ReminderCreatedEvent, ReminderHint,
    TaskCreatedEvent, broadcast,
};

/// The `trackMainEvent` of a target made outside its own create command
/// (`source: inbox_conversion`).
fn track_created<R: Runtime>(app: &AppHandle<R>, name: &str, surface: &str, object: Option<&str>) {
    let Some(telemetry) = app.try_state::<Arc<Service>>() else {
        return;
    };
    let mut event = Service::event(name, surface, "created");
    event.object_type = object.map(str::to_owned);
    event.source = Some("inbox_conversion".to_owned());
    event.result = Some("success".to_owned());
    telemetry.track_main_event(event);
}

fn now_ms() -> i64 {
    i64::try_from(memry_desktop::telemetry::time::now_ms()).unwrap_or(i64::MAX)
}

/// `inbox:convertToNote`: the capture as a new note at the default folder.
#[tauri::command]
#[specta::specta]
pub async fn inbox_convert_to_note<R: Runtime>(
    app: AppHandle<R>,
    item_id: String,
    options: Option<ConvertNoteOptions>,
) -> Result<FileResponse, CommandError> {
    blocking("inbox_convert_to_note", move || {
        let plain = options.and_then(|o| o.plain_checklists).unwrap_or(false);
        let open = open_vault(&app)?;
        let notes = service(&app)?;
        let written = opened(&app)?.file(&notes, &open, item_id, FileTarget::NewNote, plain);
        let response = written.response;
        publish(&app, written.wrote);
        track(&app, "note", response.success);
        Ok(response)
    })
    .await
}

/// `inbox:convertToTask`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_convert_to_task<R: Runtime>(
    app: AppHandle<R>,
    item_id: String,
    input: Option<ConvertTaskInput>,
) -> Result<ConvertTaskResponse, CommandError> {
    blocking("inbox_convert_to_task", move || {
        let written = opened(&app)?.convert_to_task(item_id, input.unwrap_or_default());
        let response = written.response;
        publish(&app, written.wrote);
        if let Some(id) = response.task_id.clone() {
            source_changed(&app, [projection(format!("task:{id}"))]);
            broadcast(&app, TaskCreatedEvent { id });
            track_created(&app, "task_created", "inbox", Some("task"));
        }
        track(&app, "task", response.success);
        Ok(response)
    })
    .await
}

/// `inbox:convertToEvent`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_convert_to_event<R: Runtime>(
    app: AppHandle<R>,
    item_id: String,
    input: ConvertEventInput,
) -> Result<ConvertEventResponse, CommandError> {
    blocking("inbox_convert_to_event", move || {
        let written = opened(&app)?.convert_to_event(item_id, input);
        let response = written.response;
        if let Some(id) = response.event_id.clone() {
            broadcast(
                &app,
                CalendarChangedEvent {
                    entity_type: CalendarChangeEntityType::CalendarEvent,
                    id,
                },
            );
        }
        publish(&app, written.wrote);
        if response.success {
            track_created(&app, "calendar_event_created", "calendar", None);
        }
        track(&app, "event", response.success);
        Ok(response)
    })
    .await
}

/// `inbox:convertToReminder`.
#[tauri::command]
#[specta::specta]
pub async fn inbox_convert_to_reminder<R: Runtime>(
    app: AppHandle<R>,
    item_id: String,
    input: ConvertReminderInput,
) -> Result<ConvertReminderResponse, CommandError> {
    blocking("inbox_convert_to_reminder", move || {
        let open = open_vault(&app)?;
        let notes = service(&app)?;
        let reminded = opened(&app)?.convert_to_reminder(&notes, &open, item_id, input, now_ms());
        let response = reminded.written.response;
        if let (Some(id), Some(note_id)) = (reminded.reminder_id, response.note_id.as_deref()) {
            broadcast(
                &app,
                ReminderCreatedEvent {
                    reminder: ReminderHint::new(&id, "note", note_id),
                },
            );
        }
        publish(&app, reminded.written.wrote);
        track(&app, "reminder", response.success);
        Ok(response)
    })
    .await
}
