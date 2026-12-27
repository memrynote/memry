//! The reminder scheduler (Step 21f, #3538): desktop's `startReminderScheduler` and
//! `processDueReminders` (`apps/desktop/src/main/lib/reminders.ts`) on the shared minute tick.
//!
//! It ticks once when a vault opens, which fires the reminders that came due while the app was
//! closed, then every [`TICK`]. A tick that a sleeping machine missed runs once on wake
//! (`MissedTickBehavior::Delay`), never as a burst. Firing, repeat eligibility, and calendar
//! event alert evaluation belong to `memry_core::domain::{reminders, calendar_items::alerts}`;
//! this module drives them and hands what fired to the shell's [`ReminderSink`].

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use chrono::{Local, Offset, TimeZone};
use memry_core::api::calendar_records::CalendarZone;
use memry_core::api::errors::StorageError;
use memry_core::domain::app_settings;
pub use memry_core::domain::calendar_items::alerts::CalendarEventAlert;
use memry_core::domain::calendar_items::alerts::{self, AlertEvalOptions, MAX_REMINDER_MINUTES};
use memry_core::domain::calendar_items::series_delete::series_timezones;
use memry_core::domain::calendar_items::zone::LocalZone;
use memry_core::domain::reminders::{self, DueReminder, Reminder, fire};
use memry_core::storage::Db;
use memry_core::storage::repositories::instants;
use serde_json::Value;
use tokio::runtime::Handle;
use tokio::task::JoinHandle;
use tokio::time::MissedTickBehavior;

use super::zone_cache;
use crate::i18n::{self, Args};
use crate::session::{OpenStage, Session};

/// Desktop's `MINUTE_TICK_INTERVAL_MS`.
pub const TICK: Duration = Duration::from_secs(60);
/// The notification group of every reminder (`groupId` in `showDesktopNotification`).
pub const NOTIFICATION_GROUP: &str = "memry-reminders";
/// The click handler a reminder notification routes to.
pub const CLICK_HANDLER: &str = "reminder-clicked";
/// The click handler a calendar event alert notification routes to.
pub const CALENDAR_ALERT_CLICK_HANDLER: &str = "calendar-alert-clicked";
/// Notification key for the on-demand test reminder notification.
pub const TEST_REMINDER_KEY: &str = "reminder-test";

const ZONE_PAD_MS: i64 = 2 * 86_400_000;

/// Wall clock in epoch milliseconds; tests drive their own.
pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

/// What one tick did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TickReport {
    /// Whether desktop OS notifications are enabled in `reminders` settings.
    pub notifications_enabled: bool,
    /// The reminders fired for the first time by this tick, each with its inbox item filed.
    pub fired: Vec<DueReminder>,
    /// Already-fired reminders due for a repeat notification on this tick (no new inbox item).
    pub repeated: Vec<DueReminder>,
    /// Calendar event alerts due (or repeating) on this tick (never create inbox items).
    pub calendar_alerts: Vec<CalendarEventAlert>,
    /// Pending reminders after the tick, for the badge.
    pub pending: u32,
}

/// Where a tick's outcome goes: the notifications, the due events and the badge.
pub trait ReminderSink: Send + Sync {
    fn report(&self, report: &TickReport);
}

struct SystemLocalZone;

impl LocalZone for SystemLocalZone {
    fn offset_ms(&self, utc_ms: i64) -> i64 {
        Local.timestamp_millis_opt(utc_ms).single().map_or(0, |at| {
            i64::from(at.offset().fix().local_minus_utc()) * 1000
        })
    }
}

fn system_timezone_name() -> String {
    iana_time_zone::get_timezone().unwrap_or_else(|_| "UTC".to_owned())
}

fn build_named_zones(
    conn: &rusqlite::Connection,
    now_ms: i64,
    local_timezone: &str,
) -> HashMap<String, CalendarZone> {
    let mut names: HashSet<String> = series_timezones(conn)
        .unwrap_or_default()
        .into_iter()
        .collect();
    if names.is_empty() {
        return HashMap::new();
    }
    names.insert(local_timezone.to_owned());
    let until_ms = now_ms.saturating_add(i64::from(MAX_REMINDER_MINUTES) * 60_000 + ZONE_PAD_MS);
    let mut out = HashMap::with_capacity(names.len());
    for name in names {
        if let Some(zone) = zone_cache::cached_zone_from_epoch(&name, until_ms) {
            out.insert(name, zone);
        }
    }
    out
}

struct TickSettings {
    notifications_enabled: bool,
    repeat_interval_ms: Option<i64>,
    default_event_reminder_minutes: Option<i32>,
    notify_external_events: bool,
}

fn read_tick_settings(conn: &rusqlite::Connection) -> Result<TickSettings, StorageError> {
    let rem_settings = app_settings::read_group_in(conn, "reminders")?;
    let notifications_enabled = rem_settings
        .get("notificationsEnabled")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let repeat_interval_ms = rem_settings
        .get("repeatIntervalMinutes")
        .and_then(Value::as_i64)
        .filter(|&mins| mins > 0)
        .map(|mins| mins.saturating_mul(60_000));

    let cal_settings = app_settings::read_group_in(conn, "calendar")?;
    let default_event_reminder_minutes = cal_settings
        .get("defaultEventReminderMinutes")
        .and_then(Value::as_i64)
        .and_then(|m| i32::try_from(m).ok())
        .filter(|m| (0..=MAX_REMINDER_MINUTES).contains(m));
    let notify_external_events = cal_settings
        .get("notifyExternalEvents")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    Ok(TickSettings {
        notifications_enabled,
        repeat_interval_ms,
        default_event_reminder_minutes,
        notify_external_events,
    })
}

/// One tick over a vault's data database:
/// 1. First-time due reminders (`fire::due` + `fire::fire`)
/// 2. Repeated reminders if `reminders.repeatIntervalMinutes` is set
/// 3. Due & repeated calendar event alerts (`calendar_items::alerts::process_due_alerts`)
///
/// Idle ticks (nothing due) complete entirely on the read pool without acquiring
/// the `data.db` writer lock. Nothing here reads the device identity, so a locked
/// keychain does not stop reminders.
pub fn tick(db: &Db, now_ms: i64) -> Result<TickReport, StorageError> {
    let local_timezone = system_timezone_name();
    tick_in_zone(db, now_ms, &SystemLocalZone, &local_timezone, None)
}

/// [`tick`] with an explicit local zone (and optional named zone tables), for deterministic tests.
pub fn tick_in_zone(
    db: &Db,
    now_ms: i64,
    zone: &(dyn LocalZone + Sync),
    local_timezone: &str,
    named_zones: Option<HashMap<String, CalendarZone>>,
) -> Result<TickReport, StorageError> {
    let local_tz = local_timezone.to_owned();
    let zone_ref: &(dyn LocalZone + Sync) = zone;
    let mut report: Result<TickReport, StorageError> = Ok(TickReport {
        notifications_enabled: true,
        fired: Vec::new(),
        repeated: Vec::new(),
        calendar_alerts: Vec::new(),
        pending: 0,
    });
    std::thread::scope(|_| {
        // Read-first pass on the pooled reader so idle ticks never take the writer lock.
        let read_pass = db.read_blocking(|conn| {
            let settings = read_tick_settings(conn)?;
            let (pending, has_due_rem) = fire::pending_and_has_due(conn, now_ms)?;
            let has_due_repeat = if has_due_rem {
                false
            } else if let Some(interval_ms) = settings.repeat_interval_ms {
                !fire::due_repeats(conn, now_ms, interval_ms)?.is_empty()
            } else {
                false
            };
            let has_due_cal = if has_due_rem || has_due_repeat {
                false
            } else {
                let built;
                let zones = match &named_zones {
                    Some(provided) => provided,
                    None => {
                        built = build_named_zones(conn, now_ms, &local_tz);
                        &built
                    }
                };
                alerts::has_due_alerts(
                    conn,
                    &AlertEvalOptions {
                        now_ms,
                        default_event_reminder_minutes: settings.default_event_reminder_minutes,
                        notify_external_events: settings.notify_external_events,
                        repeat_interval_ms: settings.repeat_interval_ms,
                        zone: zone_ref,
                        local_timezone: &local_tz,
                        named_zones: zones,
                    },
                )?
            };
            let any_due = has_due_rem || has_due_repeat || has_due_cal;
            Ok((settings.notifications_enabled, pending, any_due))
        });

        let (notifications_enabled, pending, any_due) = match read_pass {
            Ok(outcome) => outcome,
            Err(error) => {
                report = Err(error);
                return;
            }
        };

        if !any_due {
            report = Ok(TickReport {
                notifications_enabled,
                fired: Vec::new(),
                repeated: Vec::new(),
                calendar_alerts: Vec::new(),
                pending,
            });
            return;
        }

        // At least one reminder, repeat, or calendar alert is due: run atomically on the writer.
        report = db.call_blocking(move |conn| {
            let settings = read_tick_settings(conn)?;
            let (pending_before, has_due_rem) = fire::pending_and_has_due(conn, now_ms)?;
            let mut fired = Vec::new();
            if has_due_rem {
                for due in fire::due(conn, now_ms)? {
                    match fire::fire(conn, &due, now_ms) {
                        Ok(Some(_)) => fired.push(due),
                        Ok(None) => {}
                        Err(error) => tracing::error!(
                            scope = "Reminders",
                            reminder = %due.reminder.id,
                            "could not fire a due reminder: {error}"
                        ),
                    }
                }
            }

            let mut repeated = Vec::new();
            if let Some(interval_ms) = settings.repeat_interval_ms {
                for due in fire::due_repeats(conn, now_ms, interval_ms)? {
                    match fire::mark_repeat_notified(conn, &due.reminder.id, due.fire_at_ms, now_ms)
                    {
                        Ok(()) => repeated.push(due),
                        Err(error) => tracing::error!(
                            scope = "Reminders",
                            reminder = %due.reminder.id,
                            "could not mark reminder repeat notified: {error}"
                        ),
                    }
                }
            }

            let zones = named_zones.unwrap_or_else(|| build_named_zones(conn, now_ms, &local_tz));
            let calendar_alerts = alerts::process_due_alerts(
                conn,
                &AlertEvalOptions {
                    now_ms,
                    default_event_reminder_minutes: settings.default_event_reminder_minutes,
                    notify_external_events: settings.notify_external_events,
                    repeat_interval_ms: settings.repeat_interval_ms,
                    zone: zone_ref,
                    local_timezone: &local_tz,
                    named_zones: &zones,
                },
            )?;

            let pending_after = if fired.is_empty() {
                pending_before
            } else {
                fire::pending_count(conn)?
            };

            Ok(TickReport {
                notifications_enabled: settings.notifications_enabled,
                fired,
                repeated,
                calendar_alerts,
                pending: pending_after,
            })
        });
    });
    report
}

/// One live reminder by id, read from the pool (a notification click names it).
pub fn get(db: &Db, id: &str) -> Result<Option<Reminder>, StorageError> {
    let id = id.to_owned();
    db.read_blocking(move |conn| reminders::get(conn, &id))
}

/// Parses `{source_type}:{event_id}:{start_ms}:{minutes_before}` into
/// `(source_type, event_id, start_at_iso)` for notification click fallback.
pub fn parse_alert_key(key: &str) -> Option<(String, String, String)> {
    let (prefix, _minutes) = key.rsplit_once(':')?;
    let (rest, start_ms_str) = prefix.rsplit_once(':')?;
    let (source_type, event_id) = rest.split_once(':')?;
    let start_ms: i64 = start_ms_str.parse().ok()?;
    let start_at = instants::to_iso8601(start_ms)?;
    Some((source_type.to_owned(), event_id.to_owned(), start_at))
}

/// Resolves the `reminderId` for any inbox items of type `'reminder'` in `ids`,
/// so the shell can withdraw their delivered OS notifications immediately when
/// the user archives, files, snoozes, or deletes the inbox item.
pub fn reminder_ids_for_inbox_items(db: &Db, ids: &[String]) -> Vec<String> {
    if ids.is_empty() {
        return Vec::new();
    }
    let ids = ids.to_vec();
    db.read_blocking(move |conn| {
        let mut out = Vec::new();
        for id in &ids {
            let meta: Option<(Option<String>, Option<String>)> = conn
                .query_row(
                    "SELECT json_extract(payload, '$.type'),
                            json_extract(payload, '$.metadata.reminderId')
                       FROM sync_items
                      WHERE item_type = 'inbox' AND item_id = ?1 AND json_valid(payload)",
                    [id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .ok();
            if let Some((Some(kind), Some(rem_id))) = meta
                && kind == "reminder"
                && !rem_id.is_empty()
            {
                out.push(rem_id);
            } else if let Some(rest) = id.strip_prefix("inbox_rem_")
                && let Some((rem_id, _)) = rest.rsplit_once('_')
                && !rem_id.is_empty()
            {
                out.push(rem_id.to_owned());
            }
        }
        Ok::<_, StorageError>(out)
    })
    .unwrap_or_default()
}

/// Localized title and body for the on-demand test reminder notification.
pub fn test_reminder_notice_text(locale: &str) -> (String, String) {
    let title = i18n::t(
        locale,
        "system:notification.reminder.testTitle",
        &Args::new(),
    );
    let body = i18n::t(
        locale,
        "system:notification.reminder.testBody",
        &Args::new(),
    );
    (format!("\u{1F514} {title}"), body)
}

/// Localized title and body for a calendar event alert notification.
pub fn calendar_alert_notice_text(locale: &str, alert: &CalendarEventAlert) -> (String, String) {
    let timing = if alert.is_all_day && alert.minutes_before == 0 {
        i18n::t(
            locale,
            "system:notification.calendarAlert.allDay",
            &Args::new(),
        )
    } else if alert.minutes_before <= 0 {
        i18n::t(
            locale,
            "system:notification.calendarAlert.startingNow",
            &Args::new(),
        )
    } else if alert.minutes_before % 1440 == 0 {
        let mut args = Args::new();
        args.insert(
            "days".to_owned(),
            i64::from(alert.minutes_before / 1440).into(),
        );
        i18n::t(
            locale,
            "system:notification.calendarAlert.startsInDays",
            &args,
        )
    } else if alert.minutes_before % 60 == 0 {
        let mut args = Args::new();
        args.insert(
            "hours".to_owned(),
            i64::from(alert.minutes_before / 60).into(),
        );
        i18n::t(
            locale,
            "system:notification.calendarAlert.startsInHours",
            &args,
        )
    } else {
        let mut args = Args::new();
        args.insert("minutes".to_owned(), i64::from(alert.minutes_before).into());
        i18n::t(
            locale,
            "system:notification.calendarAlert.startsInMinutes",
            &args,
        )
    };
    let body = match alert
        .location
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(location) => format!("{timing} \u{b7} {location}"),
        None => timing,
    };
    (format!("\u{1F514} {}", alert.title), body)
}

/// A reminder notification's title and body (`showDesktopNotification`): the target's title,
/// else the reminder's, else the localized default, after a bell, so the banner names the task
/// or note it is about (#7200). The body's first line is a task's due date and project, then
/// the reminder's own title when it differs, then a highlight's text in quotes (100 UTF-16
/// units, then `...`) or the reminder's note, one per line; with none, the target type.
pub fn notice_text(locale: &str, due: &DueReminder) -> (String, String) {
    let text = |key: &str| {
        i18n::t(
            locale,
            &format!("system:notification.reminder.{key}"),
            &Args::new(),
        )
    };
    let truthy = |value: &Option<String>| value.clone().filter(|v| !v.is_empty());
    let reminder = &due.reminder;
    let title = truthy(&due.target_title)
        .or_else(|| truthy(&reminder.title))
        .unwrap_or_else(|| text("default"));
    let reminder_title = truthy(&reminder.title).filter(|own| *own != title);
    let highlight =
        truthy(&reminder.highlight_text).filter(|_| reminder.target_type == "highlight");
    let detail = if let Some(highlight) = highlight {
        let units: Vec<u16> = highlight.encode_utf16().collect();
        let cut = String::from_utf16_lossy(&units[..units.len().min(100)]);
        let more = if units.len() > 100 { "..." } else { "" };
        Some(format!("\"{cut}{more}\""))
    } else {
        truthy(&reminder.note)
    };
    let due_line = truthy(&due.target_due_date)
        .and_then(|date| due_label(&date, due.target_due_time.as_deref()))
        .map(|date| {
            let mut args = Args::new();
            args.insert("date".to_owned(), date.as_str().into());
            i18n::t(locale, "system:notification.reminder.due", &args)
        });
    let context: Vec<String> = due_line
        .into_iter()
        .chain(truthy(&due.target_project))
        .collect();
    let context = (!context.is_empty()).then(|| context.join(" \u{b7} "));
    let lines: Vec<String> = context
        .into_iter()
        .chain(reminder_title)
        .chain(detail)
        .collect();
    let body = if lines.is_empty() {
        match reminder.target_type.as_str() {
            kind @ ("note" | "journal" | "highlight" | "task") => text(kind),
            _ => text("fallback"),
        }
    } else {
        lines.join("\n")
    };
    (format!("\u{1F514} {title}"), body)
}

/// `Tue, Dec 8` or `Tue, Dec 8, 2:00 PM` from a task's local `dueDate` (`YYYY-MM-DD`) and
/// `dueTime` (`HH:mm`), in Electron's `en-US` form; `None` when the date is unusable.
fn due_label(date: &str, time: Option<&str>) -> Option<String> {
    let day = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()?;
    let day_text = day.format("%a, %b %-d").to_string();
    match time.and_then(|time| chrono::NaiveTime::parse_from_str(time, "%H:%M").ok()) {
        Some(at) => Some(format!("{day_text}, {}", at.format("%-I:%M %p"))),
        None => Some(day_text),
    }
}

/// The open vault's database, held while a tick runs so a close waits for it.
type Target = Option<Db>;

/// Runs the tick loop for the open vault: started by every open, stopped by every close and
/// by the `stop-schedulers` shutdown step.
pub struct ReminderScheduler {
    runtime: Handle,
    sink: Arc<dyn ReminderSink>,
    clock: Clock,
    period: Duration,
    target: Arc<Mutex<Target>>,
    task: Mutex<Option<JoinHandle<()>>>,
}

impl ReminderScheduler {
    pub fn new(runtime: Handle, sink: Arc<dyn ReminderSink>, clock: Clock) -> Arc<Self> {
        Self::with_period(runtime, sink, clock, TICK)
    }

    /// [`Self::new`] with another tick period, for tests.
    pub fn with_period(
        runtime: Handle,
        sink: Arc<dyn ReminderSink>,
        clock: Clock,
        period: Duration,
    ) -> Arc<Self> {
        Arc::new(Self {
            runtime,
            sink,
            clock,
            period,
            target: Arc::new(Mutex::new(None)),
            task: Mutex::new(None),
        })
    }

    /// Starts with every open, once the vault is open (desktop's tick returns early while
    /// `getStatus().isOpen` is false), and stops with every close.
    pub fn register(self: &Arc<Self>, session: &Session) {
        let scheduler = self.clone();
        session.on_open(
            "reminder-scheduler",
            OpenStage::SyncStart,
            Arc::new(move |open| {
                scheduler.start(open.vault.db_handle());
                Ok(())
            }),
        );
        let scheduler = self.clone();
        session.on_close("reminder-scheduler", Arc::new(move |_| scheduler.stop()));
    }

    /// Ticks now over `db`, then every period. Replaces a loop already running.
    pub fn start(&self, db: Db) {
        self.stop();
        *lock(&self.target) = Some(db);
        let (target, sink, clock) = (self.target.clone(), self.sink.clone(), self.clock.clone());
        let period = self.period;
        let task = self.runtime.spawn(async move {
            let mut interval = tokio::time::interval(period);
            interval.set_missed_tick_behavior(MissedTickBehavior::Delay);
            loop {
                interval.tick().await;
                let (target, sink, clock) = (target.clone(), sink.clone(), clock.clone());
                let ran = tokio::task::spawn_blocking(move || run_tick(&target, &*sink, &clock));
                if ran.await.is_err() {
                    tracing::error!(scope = "Reminders", "a reminder tick panicked");
                }
            }
        });
        *lock(&self.task) = Some(task);
    }

    /// Stops the loop. Waits for a tick in flight, so no tick touches a closing vault.
    pub fn stop(&self) {
        if let Some(task) = lock(&self.task).take() {
            task.abort();
        }
        *lock(&self.target) = None;
    }
}

fn run_tick(target: &Mutex<Target>, sink: &dyn ReminderSink, clock: &Clock) {
    let held = lock(target);
    let Some(db) = held.as_ref() else {
        return;
    };
    let outcome = tick(db, clock());
    drop(held);
    match outcome {
        Ok(report) => sink.report(&report),
        Err(error) => tracing::error!(scope = "Reminders", "reminder tick failed: {error}"),
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}
