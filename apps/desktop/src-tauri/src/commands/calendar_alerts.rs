//! Calendar event alert actions: dismiss and snooze an active calendar alert and
//! withdraw its delivered OS notification.

use std::sync::Arc;

use memry_desktop::calendar::service::{CalendarError, CalendarService};
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::error::CommandError;
use super::notes::open_vault;
use crate::notifications::NotificationWithdrawer;

fn failed(error: &CalendarError) -> CommandError {
    CommandError::from_core(error)
}

/// Dismisses a calendar event alert so it will not repeat and withdraws its OS banner.
#[tauri::command]
#[specta::specta]
pub async fn calendar_dismiss_event_alert<R: Runtime>(
    app: AppHandle<R>,
    alert_key: String,
) -> Result<(), CommandError> {
    let key = alert_key.clone();
    blocking("calendar_dismiss_event_alert", move || {
        let open = open_vault(&app)?;
        let service = app.state::<Arc<CalendarService>>().inner().clone();
        service
            .dismiss_event_alert(&open, alert_key)
            .map_err(|e| failed(&e))?;
        if let Some(withdrawer) = app.try_state::<NotificationWithdrawer>() {
            withdrawer.withdraw(key);
        }
        Ok(())
    })
    .await
}

/// Snoozes a calendar event alert until `snooze_until_ms` and withdraws its OS banner.
#[tauri::command]
#[specta::specta]
pub async fn calendar_snooze_event_alert<R: Runtime>(
    app: AppHandle<R>,
    alert_key: String,
    snooze_until_ms: i64,
) -> Result<(), CommandError> {
    let key = alert_key.clone();
    blocking("calendar_snooze_event_alert", move || {
        let open = open_vault(&app)?;
        let service = app.state::<Arc<CalendarService>>().inner().clone();
        service
            .snooze_event_alert(&open, alert_key, snooze_until_ms)
            .map_err(|e| failed(&e))?;
        if let Some(withdrawer) = app.try_state::<NotificationWithdrawer>() {
            withdrawer.withdraw(key);
        }
        Ok(())
    })
    .await
}
