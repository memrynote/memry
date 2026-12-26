//! An all-day event from a provider keeps its day west of UTC (desktop `all-day-date.ts`,
//! `projection.ts` `toLocalAllDaySpan`): Google stores the day as UTC midnight, which in
//! Chicago is 18:00 the evening before. The range answers it as local midnights on its own
//! day, and an edit of it sends that day back to Google and CalDAV, not the day before.

use std::sync::Arc;

use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_provider_sync::CalendarGoogleCalendar;
use memry_core::api::calendar_providers::CalendarFeedZones;
use memry_core::api::calendar_records::{CalendarEventChanges, CalendarTextChange, CalendarZone};
use memry_core::api::vault::Vault;
use memry_core::crypto::sodium;
use memry_core::domain::calendar_items::projection::{ProjectionItem, RangeInput};
use memry_core::domain::calendar_items::providers::ical_write;
use memry_core::domain::calendar_items::zone::FixedZone;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use serde_json::{Value, json};

use crate::http_fakes::FakeSecureStore;

const EMAIL: &str = "a@example.com";
const CHICAGO_MS: i64 = -6 * 3_600_000;

fn chicago() -> CalendarZone {
    CalendarZone {
        identifier: "America/Chicago".into(),
        base_offset_ms: CHICAGO_MS,
        transitions: vec![],
    }
}

fn zones() -> CalendarFeedZones {
    CalendarFeedZones {
        named: vec![],
        local: chicago(),
    }
}

fn open_calendar() -> Arc<VaultCalendar> {
    let dir = tempfile::Builder::new()
        .prefix("memry-cal-all-day-")
        .tempdir()
        .expect("the scratch directory")
        .keep();
    let vault = Vault::open("vault-1".into(), dir.display().to_string()).expect("open");
    let (_public, secret) = sodium::sign_seed_keypair(&[7u8; 32]).expect("a keypair");
    let store: Arc<dyn SecureStore> = FakeSecureStore::new();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .expect("plant the signing key");
    vault.calendar(store).expect("calendar")
}

fn local_day(calendar: &VaultCalendar, start_at: &str, end_at: &str) -> Vec<ProjectionItem> {
    let input = RangeInput {
        start_at: start_at.into(),
        end_at: end_at.into(),
        include_unselected_sources: true,
        include_completed_tasks: false,
        include_external: true,
        external_providers: None,
        enabled_property_names: vec![],
        show_notes_by_created: false,
        local_timezone: "America/Chicago".into(),
        include_task_occurrences: false,
        now_ms: 0,
        event_zones: None,
    };
    calendar.project(input, chicago()).expect("range")
}

#[test]
fn a_google_all_day_event_shows_and_saves_on_its_own_day_west_of_utc() {
    let calendar = open_calendar();
    calendar
        .google_connect(
            EMAIL.into(),
            None,
            CalendarGoogleCalendar {
                id: EMAIL.into(),
                title: "Mine".into(),
                timezone: None,
                color: None,
                is_primary: true,
                access_role: None,
            },
            vec![],
            "America/Chicago".into(),
        )
        .expect("connect");
    let events = json!([{
        "id": "offsite", "status": "confirmed", "summary": "Offsite",
        "start": {"date": "2026-11-10"}, "end": {"date": "2026-11-11"},
    }]);
    calendar
        .google_apply_pull(
            format!("google-calendar:{EMAIL}"),
            EMAIL.into(),
            events.to_string(),
            None,
            zones(),
        )
        .expect("pull");

    // Chicago's 10 November runs 06:00Z to 06:00Z the next day.
    let day = local_day(
        &calendar,
        "2026-11-10T06:00:00.000Z",
        "2026-11-11T06:00:00.000Z",
    );
    let shown: Vec<_> = day
        .iter()
        .map(|i| (i.title.as_str(), i.start_at.as_str(), i.end_at.as_deref()))
        .collect();
    assert_eq!(
        shown,
        [(
            "Offsite",
            "2026-11-10T06:00:00.000Z",
            Some("2026-11-11T06:00:00.000Z")
        )],
        "the event spans its own local day"
    );
    let day_before = local_day(
        &calendar,
        "2026-11-09T06:00:00.000Z",
        "2026-11-10T06:00:00.000Z",
    );
    assert!(
        day_before.is_empty(),
        "nothing on 9 November: {day_before:?}"
    );

    let id = calendar
        .promote(day[0].source_id.clone())
        .expect("promote the mirror to edit it");
    calendar
        .update_event(
            id.clone(),
            CalendarEventChanges {
                title: Some("Offsite, room 4".into()),
                description: CalendarTextChange::Keep,
                location: CalendarTextChange::Keep,
                start_at: None,
                end_at: CalendarTextChange::Keep,
                timezone: None,
                is_all_day: None,
                target_calendar_id: CalendarTextChange::Keep,
                color: CalendarTextChange::Keep,
                reminders_json: CalendarTextChange::Keep,
            },
        )
        .expect("rename");
    let plan = calendar
        .push_plan("event".into(), id, vec!["google".into()], zones(), None)
        .expect("plan");
    assert_eq!(plan.action, "upsert");
    let body: Value = serde_json::from_str(plan.body.as_deref().expect("a body")).expect("json");
    assert_eq!(
        (&body["start"]["date"], &body["end"]["date"]),
        (&json!("2026-11-10"), &json!("2026-11-11")),
        "Google gets the event's own day back: {body}"
    );
}

#[test]
fn a_mirrored_all_day_event_writes_its_own_day_to_caldav_west_of_utc() {
    let event = json!({
        "sourceType": "event", "sourceId": "e", "title": "Offsite",
        "startAt": "2026-11-10T00:00:00.000Z", "endAt": "2026-11-11T00:00:00.000Z",
        "isAllDay": true, "timezone": "America/Chicago",
    });
    let text = ical_write::new_object(&event, "u", None, &FixedZone(CHICAGO_MS), 0);
    assert!(
        text.contains("DTSTART;VALUE=DATE:20261110\r\n")
            && text.contains("DTEND;VALUE=DATE:20261111\r\n"),
        "{text}"
    );
}
