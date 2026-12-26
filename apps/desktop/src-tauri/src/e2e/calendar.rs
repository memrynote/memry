//! The calendar projection seed under test (Step 29, #3546): Electron's `seedCalendarProjection`
//! (`electron-final:src/main/test-hooks.ts:331`). The task, reminder, snoozed capture, provider
//! consent and Memry event each go through the command the renderer calls, so each lands with
//! that command's events and push. The imported Google event, which only a Google pull writes,
//! goes through the core's pull ([`calendar_seed::import_google_event`]) and is announced as the
//! Google runner announces a pass. `e2e/specs/calendar/calendar.e2e.ts` drives it.

use std::sync::Arc;

use memry_desktop::calendar::zone::system_zone;
use memry_desktop::e2e::calendar_seed::{
    self, CalendarSeedInput, GOOGLE_SOURCE, ahead, iso, local_ms,
};
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, Wry};

use crate::commands::error::{CommandError, ErrorKind};
use crate::commands::notes::open_vault;
use crate::commands::{
    blocking, calendar, inbox, inbox_snooze, reminders, settings, task_projects, task_writes,
};
use crate::events::{CalendarChangeEntityType, CalendarChangedEvent, broadcast};

const COMMAND: &str = "e2e_seed_calendar_projection";

fn failed(error: impl ToString) -> CommandError {
    CommandError::new(ErrorKind::Internal, COMMAND, error.to_string())
}

/// A command's input, as the renderer would send it.
fn shaped<T: DeserializeOwned>(value: Value) -> Result<T, CommandError> {
    serde_json::from_value(value).map_err(failed)
}

/// An envelope's `success: false` is a failed seed.
fn landed(what: &str, success: bool, error: Option<String>) -> Result<(), CommandError> {
    if success {
        return Ok(());
    }
    Err(failed(format!(
        "{what}: {}",
        error.unwrap_or_else(|| "refused".to_owned())
    )))
}

fn now_ms() -> i64 {
    i64::try_from(memry_desktop::telemetry::time::now_ms()).unwrap_or(i64::MAX)
}

/// Seeds `input.day` with a due task, a journal reminder, a snoozed capture and an imported
/// Google event, and with `overlapMemryTitle` a Memry event 9:00 to 10:00 that overlaps it.
#[tauri::command]
pub async fn e2e_seed_calendar_projection(
    app: AppHandle<Wry>,
    input: CalendarSeedInput,
) -> Result<(), CommandError> {
    let now = now_ms();
    let day = input.day.clone();

    // Electron's oldest project.
    let projects = task_projects::tasks_project_list(app.clone()).await?;
    let project = projects
        .projects
        .iter()
        .min_by(|a, b| a.project.created_at.cmp(&b.project.created_at))
        .ok_or_else(|| failed("no project to seed the task in"))?
        .project
        .id
        .clone();
    let task = task_writes::tasks_create(
        app.clone(),
        shaped(json!({
            "projectId": project,
            "title": input.task_title,
            "description": "Auto-seeded for calendar e2e",
            "dueDate": day,
        }))?,
    )
    .await?;
    landed("task", task.success, task.error)?;

    reminders::reminder_create(
        app.clone(),
        shaped(json!({
            "targetType": "journal",
            "targetId": day,
            "remindAt": ahead(&day, 11, 0, now).map_err(failed)?,
            "title": input.reminder_title,
            "note": "Take with breakfast",
        }))?,
    )
    .await?;

    let captured = inbox::inbox_capture_text(
        app.clone(),
        shaped(json!({ "content": "Seeded snoozed inbox item", "title": input.snooze_title }))?,
    )
    .await?;
    let item = captured
        .item
        .ok_or_else(|| failed(format!("capture: {:?}", captured.error)))?;
    let snoozed = inbox_snooze::inbox_snooze(
        app.clone(),
        shaped(json!({
            "itemId": item.id,
            "snoozeUntil": ahead(&day, 15, 30, now).map_err(failed)?,
            "reason": "Later today",
        }))?,
    )
    .await?;
    landed("snooze", snoozed.success, snoozed.error)?;

    blocking(COMMAND, {
        let (app, input) = (app.clone(), input.clone());
        move || {
            let store = app.state::<Arc<DeviceIdentityStore>>().inner().clone();
            let calendar = open_vault(&app)?.vault.calendar(store).map_err(failed)?;
            calendar_seed::import_google_event(&calendar, &input).map_err(failed)
        }
    })
    .await?;
    broadcast(
        &app,
        CalendarChangedEvent {
            entity_type: CalendarChangeEntityType::CalendarSource,
            id: GOOGLE_SOURCE.to_owned(),
        },
    );
    // A vault with a Google calendar went through the connect flow's one-time agent-access
    // question; denied is the safe answer, as Electron seeds it.
    settings::settings_set_group(
        app.clone(),
        "calendar.google".to_owned(),
        shaped(json!({ "agentReadEventsConsent": false }))?,
    )
    .await?;

    if let Some(title) = &input.overlap_memry_title {
        let (start, end) = (
            local_ms(&day, 9, 0).map_err(failed)?,
            local_ms(&day, 10, 0).map_err(failed)?,
        );
        let created = calendar::calendar_create_event(
            app.clone(),
            shaped(json!({
                "title": title,
                "description": "Seeded overlap memrynote event",
                "startAt": iso(start).map_err(failed)?,
                "endAt": iso(end).map_err(failed)?,
                "timezone": system_zone(start, end).identifier,
            }))?,
        )
        .await?;
        landed("overlap event", created.success, created.error)?;
    }
    Ok(())
}
