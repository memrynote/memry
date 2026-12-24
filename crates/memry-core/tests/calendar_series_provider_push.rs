//! A repeating memrynote event on a Google or CalDAV calendar (#7731), through the calls the
//! desktop drain makes on `VaultCalendar`: each series write's plan carries the request the
//! writer sends (Google's event resource, the CalDAV object), and a pull of what was pushed
//! leaves the series as memrynote wrote it.

use std::collections::HashMap;
use std::sync::Arc;

use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_provider_sync::{
    CalendarCaldavCalendar, CalendarCaldavConnect, CalendarCaldavObject, CalendarGoogleCalendar,
    CalendarPushPlan,
};
use memry_core::api::calendar_providers::CalendarFeedZones;
use memry_core::api::calendar_records::CalendarZone;
use memry_core::api::calendar_series::SeriesZoneTables;
use memry_core::api::errors::StorageError;
use memry_core::api::vault::Vault;
use memry_core::crypto::sodium;
use memry_core::domain::calendar_items::providers::caldav;
use memry_core::domain::calendar_items::series_write::SeriesScope;
use memry_core::domain::calendar_items::write::{EventPatch, NewEvent};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use serde_json::{Value, json};

use crate::http_fakes::FakeSecureStore;

pub(crate) const EMAIL: &str = "me@example.com";
const DAV: &str = "https://dav.example/dav/";
pub(crate) const WORK: &str = "https://dav.example/dav/calendars/work/";
pub(crate) const IST: &str = "Europe/Istanbul";
const HOUR: i64 = 3_600_000;

#[derive(Clone, Copy, Debug)]
pub(crate) enum Provider {
    Google,
    Caldav,
}

impl Provider {
    pub(crate) const BOTH: [Provider; 2] = [Provider::Google, Provider::Caldav];

    pub(crate) fn name(self) -> &'static str {
        match self {
            Provider::Google => "google",
            Provider::Caldav => "caldav",
        }
    }

    pub(crate) fn calendar(self) -> &'static str {
        match self {
            Provider::Google => EMAIL,
            Provider::Caldav => WORK,
        }
    }
}

pub(crate) fn istanbul() -> CalendarZone {
    CalendarZone {
        identifier: IST.into(),
        base_offset_ms: 3 * HOUR,
        transitions: vec![],
    }
}

pub(crate) fn utc() -> CalendarZone {
    CalendarZone {
        identifier: "UTC".into(),
        base_offset_ms: 0,
        transitions: vec![],
    }
}

pub(crate) fn feed_zones() -> CalendarFeedZones {
    CalendarFeedZones {
        named: vec![istanbul()],
        local: utc(),
    }
}

pub(crate) fn series_zones() -> SeriesZoneTables {
    SeriesZoneTables {
        device: utc(),
        named: HashMap::from([(IST.to_owned(), istanbul())]),
    }
}

/// A vault with a Google account and a CalDAV calendar connected.
pub(crate) fn connected() -> Arc<VaultCalendar> {
    let dir = tempfile::Builder::new()
        .prefix("memry-cal-series-push-")
        .tempdir()
        .expect("the scratch directory")
        .keep();
    let vault = Vault::open("vault-1".into(), dir.display().to_string()).expect("open");
    let (_public, secret) = sodium::sign_seed_keypair(&[9u8; 32]).expect("a keypair");
    let store: Arc<dyn SecureStore> = FakeSecureStore::new();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .expect("plant the signing key");
    let calendar = vault.calendar(store).expect("calendar");
    calendar
        .google_connect(
            EMAIL.into(),
            Some("Me".into()),
            CalendarGoogleCalendar {
                id: EMAIL.into(),
                title: "Mine".into(),
                timezone: Some(IST.into()),
                color: None,
                is_primary: true,
                access_role: Some("owner".into()),
            },
            vec![],
            "UTC".into(),
        )
        .expect("google");
    calendar
        .caldav_connect(CalendarCaldavConnect {
            server_url: DAV.into(),
            username: "me".into(),
            principal_url: format!("{DAV}principals/me/"),
            home_url: format!("{DAV}calendars/"),
            preset: None,
            calendars: vec![CalendarCaldavCalendar {
                url: WORK.into(),
                display_name: "Work".into(),
                color: None,
                timezone: None,
                supports_sync_collection: true,
            }],
            selected: None,
        })
        .expect("caldav");
    calendar
}

/// Tuesdays 10:00 Istanbul (07:00Z) from 2026-03-03, an hour, on `provider`'s calendar.
pub(crate) fn timed_series(calendar: &VaultCalendar, provider: Provider) -> String {
    calendar
        .create_event_full(NewEvent {
            title: "Standup".into(),
            start_at: "2026-03-03T07:00:00.000Z".into(),
            end_at: Some("2026-03-03T08:00:00.000Z".into()),
            timezone: IST.into(),
            target_calendar_id: Some(provider.calendar().into()),
            recurrence_rule: Some(json!({ "rrule": "FREQ=WEEKLY;BYDAY=TU" })),
            ..NewEvent::default()
        })
        .expect("create")
        .id
}

pub(crate) fn plan(calendar: &VaultCalendar, provider: Provider, id: &str) -> CalendarPushPlan {
    calendar
        .push_plan(
            "event".into(),
            id.into(),
            vec![provider.name().into()],
            feed_zones(),
            None,
        )
        .expect("the plan")
}

/// The plan for `id`, sent and landed as `remote` (a Google id, or the plan's CalDAV href).
pub(crate) fn push(
    calendar: &VaultCalendar,
    provider: Provider,
    id: &str,
    remote: &str,
) -> CalendarPushPlan {
    let planned = plan(calendar, provider, id);
    assert_eq!(planned.action, "upsert", "{provider:?}: {planned:?}");
    let queued = calendar
        .push_queue()
        .expect("queue")
        .into_iter()
        .find(|item| item.source_id == id)
        .expect("queued");
    let remote = match provider {
        Provider::Google => remote.to_owned(),
        Provider::Caldav => planned.remote_event_id.clone().expect("the object URL"),
    };
    calendar
        .push_done(
            "event".into(),
            id.into(),
            queued.queued_at,
            provider.name().into(),
            planned.calendar_id.clone(),
            remote,
            Some("\"1\"".into()),
            planned.body.clone(),
            feed_zones(),
        )
        .expect("landed");
    planned
}

/// The lines of the object's VEVENT (its VTIMEZONE has DTSTARTs of its own).
pub(crate) fn vevent(body: &str) -> impl Iterator<Item = &str> {
    body.lines().skip_while(|line| *line != "BEGIN:VEVENT")
}

/// The recurrence lines a plan sends: Google's `recurrence`, or the object's RRULE/EXDATE lines.
pub(crate) fn recurrence(provider: Provider, planned: &CalendarPushPlan) -> Vec<String> {
    let body = planned.body.as_deref().expect("a body");
    match provider {
        Provider::Google => {
            let resource: Value = serde_json::from_str(body).expect("JSON");
            resource["recurrence"]
                .as_array()
                .map(|lines| {
                    lines
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default()
        }
        Provider::Caldav => vevent(body)
            .filter(|line| line.starts_with("RRULE") || line.starts_with("EXDATE"))
            .map(str::to_owned)
            .collect(),
    }
}

/// Google's start `dateTime`/`date` and zone, or the object's DTSTART line.
pub(crate) fn start(provider: Provider, planned: &CalendarPushPlan) -> String {
    let body = planned.body.as_deref().expect("a body");
    match provider {
        Provider::Google => {
            let resource: Value = serde_json::from_str(body).expect("JSON");
            let start = &resource["start"];
            format!(
                "{} {}",
                start["dateTime"]
                    .as_str()
                    .or(start["date"].as_str())
                    .unwrap_or(""),
                start["timeZone"].as_str().unwrap_or("")
            )
        }
        Provider::Caldav => vevent(body)
            .find(|line| line.starts_with("DTSTART"))
            .unwrap_or("")
            .to_owned(),
    }
}

fn title(provider: Provider, planned: &CalendarPushPlan) -> String {
    let body = planned.body.as_deref().expect("a body");
    match provider {
        Provider::Google => serde_json::from_str::<Value>(body).expect("JSON")["summary"]
            .as_str()
            .unwrap_or("")
            .to_owned(),
        Provider::Caldav => body
            .lines()
            .find_map(|line| line.strip_prefix("SUMMARY:"))
            .unwrap_or("")
            .to_owned(),
    }
}

#[test]
fn a_new_series_goes_out_with_its_rule_in_its_zone() {
    for provider in Provider::BOTH {
        let calendar = connected();
        let id = timed_series(&calendar, provider);
        let planned = plan(&calendar, provider, &id);
        assert_eq!(planned.action, "upsert", "{provider:?}");
        assert_eq!(
            recurrence(provider, &planned),
            ["RRULE:FREQ=WEEKLY;BYDAY=TU"],
            "{provider:?}"
        );
        let expected = match provider {
            Provider::Google => "2026-03-03T07:00:00.000Z Europe/Istanbul",
            Provider::Caldav => "DTSTART;TZID=Europe/Istanbul:20260303T100000",
        };
        assert_eq!(start(provider, &planned), expected);
    }
}

#[test]
fn deleting_one_timed_occurrence_sends_an_exdate_in_the_series_zone() {
    for provider in Provider::BOTH {
        let calendar = connected();
        let id = timed_series(&calendar, provider);
        push(&calendar, provider, &id, "g-series");
        calendar
            .delete_occurrence(
                id.clone(),
                "2026-03-10T07:00:00.000Z".into(),
                SeriesScope::This,
                series_zones(),
            )
            .expect("delete this");
        let planned = plan(&calendar, provider, &id);
        assert_eq!(planned.action, "upsert", "{provider:?}");
        assert!(
            planned.remote_event_id.is_some(),
            "the series' own remote event"
        );
        assert_eq!(
            recurrence(provider, &planned),
            [
                "RRULE:FREQ=WEEKLY;BYDAY=TU",
                "EXDATE;TZID=Europe/Istanbul:20260310T100000"
            ],
            "{provider:?}"
        );
    }
}

#[test]
fn deleting_one_all_day_occurrence_excludes_its_date() {
    for provider in Provider::BOTH {
        let calendar = connected();
        let id = calendar
            .create_event_full(NewEvent {
                title: "Bins out".into(),
                start_at: "2026-03-03T00:00:00.000Z".into(),
                end_at: Some("2026-03-04T00:00:00.000Z".into()),
                timezone: "UTC".into(),
                is_all_day: true,
                target_calendar_id: Some(provider.calendar().into()),
                recurrence_rule: Some(json!({ "rrule": "FREQ=WEEKLY" })),
                ..NewEvent::default()
            })
            .expect("create")
            .id;
        push(&calendar, provider, &id, "g-bins");
        calendar
            .delete_occurrence(
                id.clone(),
                "2026-03-10T00:00:00.000Z".into(),
                SeriesScope::This,
                series_zones(),
            )
            .expect("delete this");
        let planned = plan(&calendar, provider, &id);
        assert_eq!(
            recurrence(provider, &planned),
            ["RRULE:FREQ=WEEKLY", "EXDATE;VALUE=DATE:20260310"],
            "{provider:?}"
        );
        let expected = match provider {
            Provider::Google => "2026-03-03 UTC",
            Provider::Caldav => "DTSTART;VALUE=DATE:20260303",
        };
        assert_eq!(start(provider, &planned), expected);
    }
}

#[test]
fn this_and_following_ends_the_series_and_starts_a_new_one() {
    for provider in Provider::BOTH {
        let calendar = connected();
        let id = timed_series(&calendar, provider);
        push(&calendar, provider, &id, "g-series");
        let patch = EventPatch {
            title: Some("Retro".into()),
            ..EventPatch::default()
        };
        let following = calendar
            .edit_occurrence(
                id.clone(),
                "2026-03-17T07:00:00.000Z".into(),
                SeriesScope::Following,
                patch,
                series_zones(),
            )
            .expect("this and following")
            .id;
        assert_ne!(following, id);

        let ended = plan(&calendar, provider, &id);
        assert_eq!(ended.action, "upsert", "{provider:?}");
        assert!(ended.remote_event_id.is_some(), "an update of the series");
        assert_eq!(
            recurrence(provider, &ended),
            ["RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20260317T065959Z"],
            "{provider:?}"
        );
        assert_eq!(title(provider, &ended), "Standup");

        let started = plan(&calendar, provider, &following);
        assert_eq!(started.action, "upsert", "{provider:?}");
        assert_eq!(
            started.calendar_id,
            provider.calendar(),
            "the same calendar"
        );
        if let Provider::Google = provider {
            assert_eq!(started.remote_event_id, None, "a new Google event");
        } else {
            assert_ne!(
                started.remote_event_id, ended.remote_event_id,
                "a new object"
            );
        }
        assert_eq!(
            recurrence(provider, &started),
            ["RRULE:FREQ=WEEKLY;BYDAY=TU"]
        );
        assert_eq!(title(provider, &started), "Retro");
        let expected = match provider {
            Provider::Google => "2026-03-17T07:00:00.000Z Europe/Istanbul",
            Provider::Caldav => "DTSTART;TZID=Europe/Istanbul:20260317T100000",
        };
        assert_eq!(start(provider, &started), expected);
    }
}

#[test]
fn moving_all_events_moves_the_series_and_its_weekday() {
    for provider in Provider::BOTH {
        let calendar = connected();
        let id = timed_series(&calendar, provider);
        push(&calendar, provider, &id, "g-series");
        calendar
            .delete_occurrence(
                id.clone(),
                "2026-03-24T07:00:00.000Z".into(),
                SeriesScope::This,
                series_zones(),
            )
            .expect("an exception first");
        // The 10 March occurrence dragged to Wednesday 11 March, 11:00 Istanbul.
        let patch = EventPatch {
            start_at: Some("2026-03-11T08:00:00.000Z".into()),
            end_at: Some(Some("2026-03-11T09:00:00.000Z".into())),
            ..EventPatch::default()
        };
        calendar
            .edit_occurrence(
                id.clone(),
                "2026-03-10T07:00:00.000Z".into(),
                SeriesScope::All,
                patch,
                series_zones(),
            )
            .expect("move all");
        let planned = plan(&calendar, provider, &id);
        assert_eq!(planned.action, "upsert", "{provider:?}");
        assert!(planned.remote_event_id.is_some(), "an update of the series");
        assert_eq!(
            recurrence(provider, &planned),
            [
                "RRULE:FREQ=WEEKLY;BYDAY=WE",
                "EXDATE;TZID=Europe/Istanbul:20260325T110000"
            ],
            "{provider:?}"
        );
        let expected = match provider {
            Provider::Google => "2026-03-04T08:00:00.000Z Europe/Istanbul",
            Provider::Caldav => "DTSTART;TZID=Europe/Istanbul:20260304T110000",
        };
        assert_eq!(start(provider, &planned), expected);
    }
}

#[test]
fn ending_the_repeat_clears_the_remote_recurrence() {
    for provider in Provider::BOTH {
        let calendar = connected();
        let id = timed_series(&calendar, provider);
        push(&calendar, provider, &id, "g-series");
        let patch = EventPatch {
            recurrence_rule: Some(json!({})),
            ..EventPatch::default()
        };
        calendar
            .update_event_patch(id.clone(), patch)
            .expect("end the repeat");
        let planned = plan(&calendar, provider, &id);
        assert_eq!(planned.action, "upsert", "{provider:?}");
        assert!(recurrence(provider, &planned).is_empty(), "{provider:?}");
        if let Provider::Google = provider {
            let resource: Value =
                serde_json::from_str(planned.body.as_deref().expect("body")).expect("JSON");
            assert_eq!(
                resource["recurrence"],
                json!([]),
                "the PATCH replaces Google's rule"
            );
        }
    }
}

#[test]
fn one_occurrence_of_a_pushed_series_cannot_change_alone() {
    for provider in Provider::BOTH {
        let calendar = connected();
        let id = timed_series(&calendar, provider);
        let patch = EventPatch {
            title: Some("Just this one".into()),
            ..EventPatch::default()
        };
        let refused = calendar.edit_occurrence(
            id.clone(),
            "2026-03-10T07:00:00.000Z".into(),
            SeriesScope::This,
            patch,
            series_zones(),
        );
        assert!(
            matches!(refused, Err(StorageError::Invalid { .. })),
            "{provider:?}: {refused:?}"
        );
        assert_eq!(
            calendar
                .push_queue()
                .expect("queue")
                .iter()
                .filter(|item| item.source_id != id)
                .count(),
            0,
            "no override row was written"
        );
    }
}

#[test]
fn a_google_pull_of_the_series_instances_leaves_the_series_alone() {
    let calendar = connected();
    let id = timed_series(&calendar, Provider::Google);
    push(&calendar, Provider::Google, &id, "g-series");
    let instances = json!([
        {
            "id": "g-series_20260310T070000Z", "recurringEventId": "g-series",
            "status": "confirmed", "summary": "Standup", "etag": "\"2\"",
            "start": { "dateTime": "2026-03-10T10:00:00+03:00", "timeZone": IST },
            "end": { "dateTime": "2026-03-10T11:00:00+03:00", "timeZone": IST },
            "originalStartTime": { "dateTime": "2026-03-10T10:00:00+03:00", "timeZone": IST },
            "extendedProperties": { "private": { "memrySourceType": "event", "memrySourceId": id } }
        }
    ]);
    calendar
        .google_apply_pull(
            format!("google-calendar:{EMAIL}"),
            EMAIL.into(),
            instances.to_string(),
            None,
            feed_zones(),
        )
        .expect("pull");
    assert!(
        calendar.external_event_rows().expect("mirrors").is_empty(),
        "no mirror of the series' own instances"
    );
    let series = calendar.event(id).expect("read").expect("the series");
    assert_eq!(series.start_at, "2026-03-03T07:00:00.000Z");
}

#[test]
fn a_caldav_pull_of_the_series_object_leaves_the_series_alone() {
    let calendar = connected();
    let id = timed_series(&calendar, Provider::Caldav);
    let pushed = push(&calendar, Provider::Caldav, &id, "");
    let href = pushed.href.clone().expect("href");
    // The server answers its copy under a new ETag, as one that re-serialises it does.
    calendar
        .caldav_apply_pull(
            caldav::calendar_source_id(WORK),
            WORK.into(),
            vec![CalendarCaldavObject {
                href,
                etag: Some("\"2\"".into()),
                data: pushed.body.clone().expect("body"),
            }],
            vec![],
            true,
            None,
            feed_zones(),
        )
        .expect("pull");
    let series = calendar.event(id).expect("read").expect("the series");
    assert_eq!(
        series.start_at, "2026-03-03T07:00:00.000Z",
        "not moved onto its first occurrence in the pull window"
    );
    assert!(calendar.external_event_rows().expect("mirrors").is_empty());
}
