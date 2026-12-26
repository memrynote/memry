//! Device-local calendar sources (migration 0053, #3546 L4a): macOS Calendar's "This Mac" account
//! and calendars live in `calendar_device_sources`, never in `sync_items` or the outbox
//! (`eventkit-mirror.ts:33-39`). The source list, show/hide, the range and the event card read
//! them, write routing finds their calendars, and a projection rebuild keeps them.

use std::sync::Arc;

use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_records::{CalendarEventDraft, CalendarRangeRequest, CalendarZone};
use memry_core::api::errors::StorageError;
use memry_core::api::vault::Vault;
use memry_core::crypto::sodium;
use memry_core::domain::calendar_items::device_sources::{AccountState, DeviceEvent, DeviceSource};
use memry_core::domain::calendar_items::providers::{self, Target};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::storage::Db;
use memry_core::storage::repositories::sync_items::rebuild_projections;

use crate::http_fakes::FakeSecureStore;

const PROVIDER: &str = "apple-eventkit";
const ACCOUNT: &str = "apple-eventkit-account:this-mac";
const WORK: &str = "apple-eventkit:cal-work";

fn open() -> (Arc<VaultCalendar>, Db) {
    let dir = tempfile::Builder::new()
        .prefix("memry-cal-device-sources-")
        .tempdir()
        .expect("the scratch directory")
        .keep();
    let vault = Vault::open("vault-1".into(), dir.display().to_string()).expect("open");
    let (_public, secret) = sodium::sign_seed_keypair(&[7u8; 32]).expect("a keypair");
    let store: Arc<dyn SecureStore> = FakeSecureStore::new();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .expect("plant the signing key");
    (vault.calendar(store).expect("calendar"), vault.db_handle())
}

fn source(id: &str, kind: &str, remote_id: &str, title: &str) -> DeviceSource {
    DeviceSource {
        id: id.into(),
        provider: PROVIDER.into(),
        kind: kind.into(),
        account_id: Some("this-mac".into()),
        remote_id: remote_id.into(),
        title: title.into(),
        timezone: None,
        color: Some("#ff0000".into()),
        is_primary: false,
        is_selected: true,
        is_memry_managed: false,
        sync_status: "idle".into(),
        last_synced_at: None,
        last_error: None,
        metadata_json: Some(r#"{"sourceTitle":"iCloud","connectedVia":null}"#.into()),
        archived_at: None,
        created_at: 1,
        modified_at: 1,
    }
}

fn event(remote_event_id: &str, start_at: &str, end_at: &str) -> DeviceEvent {
    DeviceEvent {
        remote_event_id: remote_event_id.into(),
        title: format!("Event {remote_event_id}"),
        description: None,
        location: Some("Room 1".into()),
        start_at: start_at.into(),
        end_at: Some(end_at.into()),
        timezone: Some("UTC".into()),
        is_all_day: false,
        status: "confirmed".into(),
        recurrence_rule_json: None,
        attendees_json: None,
        reminders_json: None,
        conference_data_json: None,
        raw_payload_json: Some(r#"{"idKind":"external"}"#.into()),
    }
}

fn count(db: &Db, sql: &'static str) -> i64 {
    db.call_blocking(move |conn| {
        conn.query_row(sql, [], |r| r.get(0))
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })
    })
    .expect("count")
}

/// Nothing a device source does reaches the synced record store or the outbox.
fn assert_never_synced(db: &Db) {
    assert_eq!(count(db, "SELECT COUNT(*) FROM outbox"), 0, "outbox");
    assert_eq!(
        count(db, "SELECT COUNT(*) FROM sync_items"),
        0,
        "sync_items"
    );
}

fn week(calendar: &VaultCalendar, include_unselected: bool) -> Vec<String> {
    let zone = CalendarZone {
        identifier: "UTC".into(),
        base_offset_ms: 0,
        transitions: vec![],
    };
    calendar
        .range(
            CalendarRangeRequest {
                start_at: "2026-03-09T00:00:00.000Z".into(),
                end_at: "2026-03-16T00:00:00.000Z".into(),
                include_unselected_sources: include_unselected,
                enabled_property_names: vec![],
                show_notes_by_created: false,
            },
            zone,
        )
        .expect("range")
        .into_iter()
        .filter(|item| item.source_type == "external_event")
        .map(|item| item.source_id)
        .collect()
}

fn connected() -> (Arc<VaultCalendar>, Db) {
    let (calendar, db) = open();
    calendar
        .device_source_upsert(source(ACCOUNT, "account", "this-mac", "This Mac"))
        .expect("account");
    calendar
        .device_source_upsert(source(WORK, "calendar", "cal-work", "Work"))
        .expect("calendar");
    (calendar, db)
}

const EVENT_A: &str = "calendar_external_event:apple-eventkit:cal-work:a::2026-03-10T09:00:00.000Z";

#[test]
fn a_device_source_round_trips_and_lists_with_the_synced_sources() {
    let (calendar, db) = connected();
    let mut renamed = source(WORK, "calendar", "cal-work", "Work (renamed)");
    renamed.created_at = 99;
    renamed.modified_at = 5;
    calendar.device_source_upsert(renamed).expect("rename");

    let rows = calendar.device_sources(PROVIDER.into()).expect("list");
    assert_eq!(
        rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
        [ACCOUNT, WORK]
    );
    let work = &rows[1];
    assert_eq!(work.title, "Work (renamed)");
    assert_eq!(
        work.created_at, 1,
        "an existing row keeps its creation time"
    );
    assert_eq!(work.modified_at, 5);

    let listed = calendar.sources().expect("sources");
    assert_eq!(
        listed.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
        [ACCOUNT, WORK],
        "accounts first"
    );
    assert_eq!(listed[1].color.as_deref(), Some("#ff0000"));

    assert!(
        calendar
            .device_source_record_read(WORK.into(), Err("read_failed".into()))
            .expect("record a failure")
    );
    let work = calendar
        .sources()
        .expect("sources")
        .into_iter()
        .find(|s| s.id == WORK)
        .expect("work");
    assert_eq!(
        (work.sync_status.as_str(), work.last_error.as_deref()),
        ("error", Some("read_failed"))
    );
    assert!(
        !calendar
            .device_source_record_read("apple-eventkit:gone".into(), Ok("x".into()))
            .expect("record on a missing row")
    );

    let refused = calendar.device_source_upsert(DeviceSource {
        provider: "google".into(),
        ..source("google-calendar:x", "calendar", "x", "Synced")
    });
    assert!(matches!(refused, Err(StorageError::Invalid { .. })));

    assert_eq!(
        calendar
            .device_source_remove(vec![WORK.into()])
            .expect("remove"),
        1
    );
    assert_eq!(calendar.sources().expect("sources").len(), 1);
    assert_never_synced(&db);
}

#[test]
fn the_account_state_records_permission_and_creates_only_on_connect() {
    let (calendar, db) = open();
    let none = calendar
        .device_source_record_account_state(
            ACCOUNT.into(),
            AccountState {
                permission: Some("denied".into()),
                ..AccountState::default()
            },
        )
        .expect("a pass after disconnect");
    assert_eq!(none, None, "no row without a seed");

    let (row, written) = calendar
        .device_source_record_account_state(
            ACCOUNT.into(),
            AccountState {
                permission: Some("denied".into()),
                create: Some(source(ACCOUNT, "account", "this-mac", "This Mac")),
                ..AccountState::default()
            },
        )
        .expect("connect")
        .expect("created");
    assert!(written);
    assert_eq!(row.sync_status, "error");
    assert_eq!(row.last_error.as_deref(), Some("permission_denied"));

    let (row, written) = calendar
        .device_source_record_account_state(
            ACCOUNT.into(),
            AccountState {
                permission: Some("full_access".into()),
                synced_at: Some("2026-03-10T00:00:00.000Z".into()),
                ..AccountState::default()
            },
        )
        .expect("granted")
        .expect("row");
    assert!(written);
    assert_eq!((row.sync_status.as_str(), row.last_error), ("ok", None));
    let metadata: serde_json::Value =
        serde_json::from_str(row.metadata_json.as_deref().expect("metadata")).expect("json");
    assert_eq!(metadata["permission"], "full_access");
    assert_eq!(metadata["sourceTitle"], "iCloud", "other metadata stays");

    let (_, written) = calendar
        .device_source_record_account_state(ACCOUNT.into(), AccountState::default())
        .expect("same state")
        .expect("row");
    assert!(!written, "the helper being down keeps the last permission");
    assert_never_synced(&db);
}

#[test]
fn events_of_a_device_source_appear_in_range_reads_and_the_event_card() {
    let (calendar, db) = connected();
    let changed = calendar
        .device_events_apply(
            WORK.into(),
            vec![
                event(
                    "a::2026-03-10T09:00:00.000Z",
                    "2026-03-10T09:00:00.000Z",
                    "2026-03-10T10:00:00.000Z",
                ),
                event(
                    "b::2026-03-11T09:00:00.000Z",
                    "2026-03-11T09:00:00.000Z",
                    "2026-03-11T10:00:00.000Z",
                ),
            ],
            "2026-01-01T00:00:00.000Z".into(),
        )
        .expect("apply");
    assert_eq!(changed, Some(2));
    assert_eq!(week(&calendar, false).len(), 2);

    let card = calendar
        .external_event(EVENT_A.into())
        .expect("card")
        .expect("found");
    assert_eq!(card.source_id.as_deref(), Some(WORK));
    assert_eq!(card.source_provider.as_deref(), Some(PROVIDER));
    assert_eq!(card.account_title.as_deref(), Some("iCloud"));
    assert!(!card.is_promotable);

    // Unchanged again is no write; one gone from the read goes.
    let changed = calendar
        .device_events_apply(
            WORK.into(),
            vec![event(
                "a::2026-03-10T09:00:00.000Z",
                "2026-03-10T09:00:00.000Z",
                "2026-03-10T10:00:00.000Z",
            )],
            "2026-01-01T00:00:00.000Z".into(),
        )
        .expect("apply");
    assert_eq!(changed, Some(1));
    assert_eq!(week(&calendar, false), [EVENT_A]);

    let not_device = calendar
        .device_events_apply("ics:feed".into(), vec![], "2026-01-01T00:00:00.000Z".into())
        .expect("apply to a non-device source");
    assert_eq!(not_device, None);

    assert_eq!(
        calendar
            .device_events_purge(vec![WORK.into()])
            .expect("purge"),
        1
    );
    assert!(week(&calendar, true).is_empty());
    assert_never_synced(&db);
}

#[test]
fn hiding_a_device_calendar_drops_its_events_without_syncing_anything() {
    let (calendar, db) = connected();
    calendar
        .device_events_apply(
            WORK.into(),
            vec![event(
                "a::2026-03-10T09:00:00.000Z",
                "2026-03-10T09:00:00.000Z",
                "2026-03-10T10:00:00.000Z",
            )],
            "2026-01-01T00:00:00.000Z".into(),
        )
        .expect("apply");

    calendar
        .set_source_selected(WORK.into(), false)
        .expect("hide");
    let work = calendar
        .device_sources(PROVIDER.into())
        .expect("list")
        .into_iter()
        .find(|s| s.id == WORK)
        .expect("work");
    assert!(!work.is_selected);
    assert!(week(&calendar, true).is_empty(), "the mirror went with it");

    calendar
        .set_source_selected(WORK.into(), true)
        .expect("show");
    assert!(calendar.device_sources(PROVIDER.into()).expect("list")[1].is_selected);
    let refused = calendar.set_source_selected(ACCOUNT.into(), false);
    assert!(matches!(refused, Err(StorageError::Invalid { .. })));
    let missing = calendar.set_source_selected("apple-eventkit:gone".into(), false);
    assert!(matches!(missing, Err(StorageError::NotFound { .. })));
    assert_never_synced(&db);
}

#[test]
fn a_projection_rebuild_keeps_device_sources_and_their_events() {
    let (calendar, db) = connected();
    calendar
        .device_events_apply(
            WORK.into(),
            vec![event(
                "a::2026-03-10T09:00:00.000Z",
                "2026-03-10T09:00:00.000Z",
                "2026-03-10T10:00:00.000Z",
            )],
            "2026-01-01T00:00:00.000Z".into(),
        )
        .expect("apply");

    db.call_blocking(|conn| {
        conn.execute_batch("DELETE FROM calendar_sources")
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
        rebuild_projections(conn, 1)
    })
    .expect("rebuild");

    assert_eq!(calendar.sources().expect("sources").len(), 2);
    assert_eq!(week(&calendar, false), [EVENT_A]);
    assert_never_synced(&db);
}

/// An event put on a This Mac calendar routes to macOS Calendar, not Google, while the calendar is
/// here; once it is removed, an id no source knows goes to Google as before.
#[test]
fn an_event_on_a_device_calendar_routes_to_its_provider_until_the_calendar_goes() {
    let (calendar, db) = connected();
    let created = calendar
        .create_event(CalendarEventDraft {
            title: "On the Mac".into(),
            description: None,
            location: None,
            start_at: "2026-03-10T09:00:00.000Z".into(),
            end_at: Some("2026-03-10T10:00:00.000Z".into()),
            timezone: "UTC".into(),
            is_all_day: false,
            target_calendar_id: Some("cal-work".into()),
            color: None,
            reminders_json: None,
        })
        .expect("create");
    let route = |db: &Db| {
        let target = Target {
            source_type: "event".into(),
            source_id: created.id.clone(),
        };
        db.call_blocking(move |conn| providers::route(conn, &target))
            .expect("route")
            .provider
    };
    assert_eq!(route(&db), PROVIDER);

    calendar
        .device_source_remove(vec![WORK.into()])
        .expect("remove");
    assert_eq!(route(&db), "google");
}
