//! The reminder scheduler's shell (Step 21f, #3538): OS notifications, due/repeat/calendar-alert
//! events and badge of every tick, notification click handlers, and the `stop-schedulers` step.
//! The scheduler itself is `memry_desktop::tasks::reminders`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use memry_desktop::locale::LocaleService;
use memry_desktop::session::Session;
use memry_desktop::tasks::reminders::{
    self, CALENDAR_ALERT_CLICK_HANDLER, CLICK_HANDLER, CalendarEventAlert, ReminderScheduler,
    ReminderSink, TickReport, calendar_alert_notice_text, notice_text, parse_alert_key,
};
use tauri::{AppHandle, Manager, Wry};

use crate::badge::BadgeService;
use crate::events::{
    CalendarEventAlertClickedEvent, CalendarEventAlertDueEvent, CalendarEventAlertView,
    ReminderClickedEvent, ReminderDueEvent, ReminderHint, broadcast,
};
use crate::notifications::{NotificationRequest, NotificationRoute, NotificationService};
use crate::shutdown::ShutdownService;

/// Last shown calendar alerts by `alert_key`, so a click knows `(source_type, event_id, start_at)`.
type AlertCache = Arc<Mutex<HashMap<String, CalendarEventAlert>>>;

/// Registered before the first open, so the open that launches the app ticks.
pub fn register(app: &AppHandle<Wry>, session: &Session) {
    let alert_cache: AlertCache = Arc::new(Mutex::new(HashMap::new()));
    let scheduler = ReminderScheduler::new(
        tauri::async_runtime::handle().inner().clone(),
        Arc::new(Shell {
            app: app.clone(),
            alert_cache: alert_cache.clone(),
        }),
        Arc::new(|| i64::try_from(memry_desktop::telemetry::time::now_ms()).unwrap_or(i64::MAX)),
    );
    scheduler.register(session);

    let stopping = scheduler.clone();
    let registered = app.state::<ShutdownService>().register(
        "stop-schedulers",
        Arc::new(move |_, _| {
            let scheduler = stopping.clone();
            Box::pin(async move {
                tauri::async_runtime::spawn_blocking(move || scheduler.stop())
                    .await
                    .map_err(|error| error.to_string())
            })
        }),
    );
    if let Err(error) = registered {
        tracing::error!(scope = "Reminders", "{error}");
    }

    let notifications = app.state::<NotificationService>();
    let clicked = session.clone();
    notifications.on_click(
        CLICK_HANDLER,
        Arc::new(move |app, id| match hint_of(&clicked, id) {
            Some(reminder) => broadcast(app, ReminderClickedEvent { reminder }),
            None => tracing::info!(scope = "Reminders", "a clicked reminder is gone: {id}"),
        }),
    );

    let click_cache = alert_cache;
    notifications.on_click(
        CALENDAR_ALERT_CLICK_HANDLER,
        Arc::new(move |app, key| {
            let cached = click_cache
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .get(key)
                .cloned();
            let event = cached.map_or_else(
                || parse_alert_click_fallback(key),
                |alert| {
                    Some(CalendarEventAlertClickedEvent {
                        alert_key: alert.alert_key,
                        source_type: alert.source_type,
                        event_id: alert.event_id,
                        start_at: alert.start_at,
                    })
                },
            );
            if let Some(event) = event {
                broadcast(app, event);
            }
        }),
    );

    app.manage(scheduler);
}

/// Parses `{source_type}:{event_id}:{start_ms}:{minutes_before}` when a notification click
/// arrives for an alert not in the in-memory cache (e.g. after an app restart).
fn parse_alert_click_fallback(key: &str) -> Option<CalendarEventAlertClickedEvent> {
    let (source_type, event_id, start_at) = parse_alert_key(key)?;
    Some(CalendarEventAlertClickedEvent {
        alert_key: key.to_owned(),
        source_type,
        event_id,
        start_at,
    })
}

/// The clicked reminder in the open vault (`showDesktopNotification`'s click sends the
/// reminder; the renderer fetches it by id).
fn hint_of(session: &Session, id: &str) -> Option<ReminderHint> {
    let open = session.current()?;
    match reminders::get(&open.vault.db_handle(), id) {
        Ok(reminder) => reminder.map(|r| ReminderHint::new(&r.id, &r.target_type, &r.target_id)),
        Err(error) => {
            tracing::warn!(
                scope = "Reminders",
                "could not read a clicked reminder: {error}"
            );
            None
        }
    }
}

struct Shell {
    app: AppHandle<Wry>,
    alert_cache: AlertCache,
}

impl Shell {
    fn show_notification(&self, request: NotificationRequest) {
        let app = self.app.clone();
        let key = request.key.clone();
        // Spawned: on macOS the first show waits for the user to answer the permission
        // prompt. Every fired reminder has its inbox item, so a refused banner is logged.
        tauri::async_runtime::spawn(async move {
            let service = app.state::<NotificationService>();
            if let Err(error) = service.show(&app, request).await {
                tracing::warn!(
                    scope = "Reminders",
                    "notification for {key} failed: {error}"
                );
            }
        });
    }
}

impl ReminderSink for Shell {
    fn report(&self, report: &TickReport) {
        let locale = self.app.state::<Arc<LocaleService>>().get();

        if report.notifications_enabled {
            for due in report.fired.iter().chain(report.repeated.iter()) {
                let (title, body) = notice_text(locale, due);
                self.show_notification(NotificationRequest {
                    key: due.reminder.id.clone(),
                    title,
                    body,
                    silent: false,
                    route: NotificationRoute::Handler(CLICK_HANDLER.to_owned()),
                });
            }
            for alert in &report.calendar_alerts {
                let (title, body) = calendar_alert_notice_text(locale, alert);
                self.show_notification(NotificationRequest {
                    key: alert.alert_key.clone(),
                    title,
                    body,
                    silent: false,
                    route: NotificationRoute::Handler(CALENDAR_ALERT_CLICK_HANDLER.to_owned()),
                });
            }
        }

        if !report.fired.is_empty() {
            let reminders: Vec<ReminderHint> = report
                .fired
                .iter()
                .map(|due| {
                    let r = &due.reminder;
                    ReminderHint::new(&r.id, &r.target_type, &r.target_id)
                })
                .collect();
            let count = u32::try_from(reminders.len()).unwrap_or(u32::MAX);
            broadcast(
                &self.app,
                ReminderDueEvent {
                    reminders,
                    count,
                    is_repeat: false,
                },
            );
        }

        if !report.repeated.is_empty() {
            let reminders: Vec<ReminderHint> = report
                .repeated
                .iter()
                .map(|due| {
                    let r = &due.reminder;
                    ReminderHint::new(&r.id, &r.target_type, &r.target_id)
                })
                .collect();
            let count = u32::try_from(reminders.len()).unwrap_or(u32::MAX);
            broadcast(
                &self.app,
                ReminderDueEvent {
                    reminders,
                    count,
                    is_repeat: true,
                },
            );
        }

        if !report.calendar_alerts.is_empty() {
            {
                let mut cache = self
                    .alert_cache
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                for alert in &report.calendar_alerts {
                    cache.insert(alert.alert_key.clone(), alert.clone());
                }
            }
            let alerts: Vec<CalendarEventAlertView> = report
                .calendar_alerts
                .iter()
                .map(|alert| CalendarEventAlertView {
                    alert_key: alert.alert_key.clone(),
                    source_type: alert.source_type.clone(),
                    event_id: alert.event_id.clone(),
                    title: alert.title.clone(),
                    start_at: alert.start_at.clone(),
                    end_at: alert.end_at.clone(),
                    is_all_day: alert.is_all_day,
                    location: alert.location.clone(),
                    minutes_before: alert.minutes_before,
                    is_repeat: alert.is_repeat,
                })
                .collect();
            broadcast(&self.app, CalendarEventAlertDueEvent { alerts });
        }

        self.app
            .state::<BadgeService>()
            .set(&self.app, report.pending);
    }
}
