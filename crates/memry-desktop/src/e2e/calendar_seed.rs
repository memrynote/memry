//! The calendar projection under test (#3546): the times and the imported Google event of
//! Electron's `seedCalendarProjection` (`apps/desktop/src/main/test-hooks.ts:331`). The shell's
//! `e2e_seed_calendar_projection` writes the task, reminder, snoozed capture and Memry event
//! through the commands the renderer calls; only the Google event, which nothing but a Google
//! pull writes, comes from here.

use chrono::{Local, NaiveDate, TimeZone, Utc};
use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_provider_sync::CalendarGoogleCalendar;
use memry_core::api::calendar_providers::CalendarFeedZones;
use serde::Deserialize;
use serde_json::json;

use crate::calendar::zone::system_zone;

/// Electron's seeded Google account and calendar; the calendar's source row is
/// `google-calendar:<id>`, as a connect names it.
const GOOGLE_ACCOUNT: &str = "google-account-e2e";
const GOOGLE_CALENDAR: &str = "google-calendar-e2e";
pub const GOOGLE_SOURCE: &str = "google-calendar:google-calendar-e2e";

/// How far past now a reminder or snooze lands once Electron's hour has passed: the minute tick
/// would fire or resurface it at once, and both owners refuse a past time.
pub const LEAD_MS: i64 = 10 * 60_000;

/// `CalendarProjectionSeedInput`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarSeedInput {
    /// The local day, `YYYY-MM-DD`.
    pub day: String,
    pub imported_title: String,
    pub task_title: String,
    pub reminder_title: String,
    pub snooze_title: String,
    #[serde(default)]
    pub overlap_memry_title: Option<String>,
}

/// `hour:minute` of the local `day`, in epoch milliseconds (`toLocalIso`).
pub fn local_ms(day: &str, hour: u32, minute: u32) -> Result<i64, String> {
    let date = NaiveDate::parse_from_str(day, "%Y-%m-%d").map_err(|e| format!("{day}: {e}"))?;
    let at = date
        .and_hms_opt(hour, minute, 0)
        .ok_or_else(|| format!("{hour}:{minute} is not a time"))?;
    Local
        .from_local_datetime(&at)
        .earliest()
        .map(|at| at.timestamp_millis())
        .ok_or_else(|| format!("{day} {hour}:{minute} does not exist here"))
}

/// The instant as `Date.prototype.toISOString` writes it.
pub fn iso(ms: i64) -> Result<String, String> {
    Utc.timestamp_millis_opt(ms)
        .single()
        .map(|at| at.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string())
        .ok_or_else(|| format!("{ms} is out of range"))
}

/// When a seeded reminder or snooze falls on `day`: Electron's `hour:minute`, or [`LEAD_MS`]
/// after `now_ms` once that is closer, never past the day's last minute. Refused once the day
/// has no minute left after `now_ms`.
pub fn ahead(day: &str, hour: u32, minute: u32, now_ms: i64) -> Result<String, String> {
    let last = local_ms(day, 23, 59)?;
    let at = local_ms(day, hour, minute)?.max(now_ms + LEAD_MS).min(last);
    if at <= now_ms {
        return Err(format!("{day} has no minute left to seed a reminder in"));
    }
    iso(at)
}

/// The imported event: Electron's `Work` calendar of a connected Google account
/// ([`VaultCalendar::google_connect`]) and one `events.list` answer holding it, 9:30 to 10:30,
/// applied as a Google pull applies it.
pub fn import_google_event(
    calendar: &VaultCalendar,
    input: &CalendarSeedInput,
) -> Result<(), String> {
    let (start, end) = (local_ms(&input.day, 9, 30)?, local_ms(&input.day, 10, 30)?);
    let zone = system_zone(start, end);
    let work = CalendarGoogleCalendar {
        id: GOOGLE_CALENDAR.to_owned(),
        title: "Work".to_owned(),
        timezone: Some(zone.identifier.clone()),
        color: Some("#2563eb".to_owned()),
        is_primary: true,
        access_role: None,
    };
    calendar
        .google_connect(
            GOOGLE_ACCOUNT.to_owned(),
            None,
            work,
            Vec::new(),
            zone.identifier.clone(),
        )
        .map_err(|e| e.to_string())?;
    let event = json!({
        "id": "google-event-e2e",
        "etag": "\"etag-e2e\"",
        "status": "confirmed",
        "summary": input.imported_title,
        "description": "Imported from Google",
        "start": { "dateTime": iso(start)?, "timeZone": zone.identifier },
        "end": { "dateTime": iso(end)?, "timeZone": zone.identifier },
        "updated": iso(start)?,
    });
    let zones = CalendarFeedZones {
        named: vec![zone.clone()],
        local: zone,
    };
    let listed = calendar
        .google_apply_pull(
            GOOGLE_SOURCE.to_owned(),
            GOOGLE_CALENDAR.to_owned(),
            json!([event]).to_string(),
            None,
            zones,
        )
        .map_err(|e| e.to_string())?;
    if listed != 1 {
        return Err(format!("the Google pull applied {listed} events, not 1"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: &str = "2030-05-14";
    const MINUTE: i64 = 60_000;

    #[test]
    fn electrons_hour_stands_while_it_is_further_off_than_the_lead() {
        let eleven = local_ms(DAY, 11, 0).unwrap();
        assert_eq!(ahead(DAY, 11, 0, eleven - LEAD_MS - MINUTE), iso(eleven));
    }

    #[test]
    fn a_passed_hour_moves_to_the_lead_after_now() {
        let now = local_ms(DAY, 14, 0).unwrap();
        assert_eq!(ahead(DAY, 11, 0, now), iso(now + LEAD_MS));
    }

    #[test]
    fn the_lead_stops_at_the_days_last_minute_and_then_refuses() {
        let last = local_ms(DAY, 23, 59).unwrap();
        assert_eq!(ahead(DAY, 15, 30, last - 2 * MINUTE), iso(last));
        assert!(ahead(DAY, 15, 30, last).is_err());
    }
}
