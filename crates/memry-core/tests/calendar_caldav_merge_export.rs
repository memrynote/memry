//! The iOS drain's 412 path (`CalendarStore+Providers.swift` `mergeAndRetry`) through the calls
//! it makes on the exported `VaultCalendar`: the update's plan, the server's copy merged in with
//! `caldav_merge_conflict`, the plan again with that copy as base, and `push_done` with the stamp
//! the merge answered. Desktop's drain makes the same calls (`caldav_conflict.rs`).

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_caldav_merge;
use memry_core::api::calendar_provider_sync::{
    CalendarCaldavCalendar, CalendarCaldavConnect, CalendarCaldavObject,
};
use memry_core::api::calendar_providers::CalendarFeedZones;
use memry_core::api::calendar_records::{
    CalendarEventChanges, CalendarEventDraft, CalendarTextChange, CalendarZone,
};
use memry_core::api::vault::Vault;
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::storage::repositories::instants::to_iso8601;

use crate::http_fakes::FakeSecureStore;

const SERVER: &str = "https://dav.example/dav/";
const WORK: &str = "https://dav.example/dav/calendars/work/";

fn connected() -> Arc<VaultCalendar> {
    let dir = tempfile::Builder::new()
        .prefix("memry-cal-caldav-merge-")
        .tempdir()
        .expect("the scratch directory")
        .keep();
    let vault = Vault::open("vault-1".into(), dir.display().to_string()).expect("open");
    let (_public, secret) = sodium::sign_seed_keypair(&[7u8; 32]).expect("a keypair");
    let store: Arc<dyn SecureStore> = FakeSecureStore::new();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .expect("plant the signing key");
    let calendar = vault.calendar(store).expect("calendar");
    calendar
        .caldav_connect(CalendarCaldavConnect {
            server_url: SERVER.into(),
            username: "me".into(),
            principal_url: format!("{SERVER}principals/me/"),
            home_url: format!("{SERVER}calendars/"),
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
        .expect("connect");
    calendar
}

fn zones() -> CalendarFeedZones {
    CalendarFeedZones {
        named: Vec::new(),
        local: CalendarZone {
            identifier: "UTC".into(),
            base_offset_ms: 0,
            transitions: Vec::new(),
        },
    }
}

fn held() -> Vec<String> {
    vec!["caldav".into()]
}

/// An hour tomorrow, `offset_hours` later, inside the push window around the real clock.
fn tomorrow(offset_hours: i64) -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("after the epoch")
        .as_millis() as i64;
    to_iso8601(now - now % 3_600_000 + (24 + offset_hours) * 3_600_000).expect("in range")
}

#[test]
fn a_412_update_merges_the_server_copy_and_the_retry_sends_both_edits() {
    // The FFI symbol the Swift bindings check at load; it exists only for an exported method.
    let _ = calendar_caldav_merge::uniffi_memry_core_checksum_method_vaultcalendar_caldav_merge_conflict();
    let calendar = connected();
    let id = calendar
        .create_event(CalendarEventDraft {
            title: "Standup".into(),
            description: None,
            location: None,
            start_at: tomorrow(0),
            end_at: Some(tomorrow(1)),
            timezone: "UTC".into(),
            is_all_day: false,
            target_calendar_id: Some(WORK.into()),
            color: None,
            reminders_json: None,
        })
        .expect("create")
        .id;

    // The create lands.
    let item = calendar.push_queue().expect("queue").remove(0);
    let create = calendar
        .push_plan(
            item.source_type.clone(),
            item.source_id.clone(),
            held(),
            zones(),
            None,
        )
        .expect("create plan");
    assert_eq!(create.action, "upsert");
    let href = create.href.clone().expect("the object URL");
    let sent = create.body.clone().expect("the created object");
    calendar
        .push_done(
            item.source_type.clone(),
            item.source_id.clone(),
            item.queued_at,
            create.provider.clone(),
            create.calendar_id.clone(),
            href.clone(),
            Some("\"e1\"".into()),
            Some(sent.clone()),
            zones(),
        )
        .expect("create done");
    assert!(calendar.push_queue().expect("queue").is_empty());

    // This device retitles; another client sets a location on the server.
    calendar
        .update_event(
            id.clone(),
            CalendarEventChanges {
                title: Some("Local".into()),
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
        .expect("retitle");
    let item = calendar.push_queue().expect("queue").remove(0);
    let update = calendar
        .push_plan(
            item.source_type.clone(),
            item.source_id.clone(),
            held(),
            zones(),
            None,
        )
        .expect("update plan");
    assert_eq!(update.action, "upsert");
    assert_eq!(update.if_match.as_deref(), Some("\"e1\""));

    // The PUT met a 412: the shell GETs the object and the core merges it.
    let server = CalendarCaldavObject {
        href: href.clone(),
        etag: Some("\"e2\"".into()),
        data: sent.replace("END:VEVENT", "LOCATION:Room 2\r\nEND:VEVENT"),
    };
    let stamp = calendar
        .caldav_merge_conflict(
            item.source_type.clone(),
            item.source_id.clone(),
            server.clone(),
            zones(),
        )
        .expect("merge")
        .expect("the merge queues the item again");
    let queued = calendar.push_queue().expect("queue");
    assert_eq!(queued.len(), 1);
    assert_eq!(queued[0].queued_at, stamp);

    let retry = calendar
        .push_plan(
            item.source_type.clone(),
            item.source_id.clone(),
            held(),
            zones(),
            Some(server),
        )
        .expect("retry plan");
    assert_eq!(retry.action, "upsert");
    assert_eq!(retry.if_match.as_deref(), Some("\"e2\""));
    let body = retry.body.clone().expect("the merged object");
    assert!(body.contains("SUMMARY:Local"), "{body}");
    assert!(body.contains("LOCATION:Room 2"), "{body}");

    calendar
        .push_done(
            item.source_type.clone(),
            item.source_id.clone(),
            stamp,
            retry.provider.clone(),
            retry.calendar_id.clone(),
            href,
            Some("\"e3\"".into()),
            retry.body.clone(),
            zones(),
        )
        .expect("retry done");
    assert!(calendar.push_queue().expect("queue").is_empty());
    let event = calendar.event(id).expect("read").expect("the event");
    assert_eq!(event.title, "Local");
    assert_eq!(event.location.as_deref(), Some("Room 2"));
}
