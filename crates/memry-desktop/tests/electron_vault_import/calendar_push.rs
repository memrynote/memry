//! Stage 36d1: an imported push must not create a second provider event. Electron and the core
//! both find an item's remote event only through its binding (`findProviderBinding`,
//! `bindings::find`); neither stamps a client id on a Google insert or adopts a remote event by
//! `memrySourceId`. So a queued change to an event Electron already wrote reaches the provider
//! as an update only when its binding comes across with it.

use memry_core::api::calendar_providers::CalendarFeedZones;
use memry_core::api::calendar_records::CalendarZone;
use memry_core::api::vault::Vault as CoreVault;

use memry_core::api::calendar_provider_sync::CalendarPushPlan;
use rusqlite::types::Value;

use super::inbox_calendar::{inbox_item, int, seed, seed_calendar, source};
use super::queue::{queue, text};
use super::{Vault, device_key, import};

#[test]
fn a_queued_event_electron_already_wrote_to_google_updates_that_event() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    conn.pragma_update(None, "foreign_keys", false).unwrap();
    // `ev-1` is on Google as `g-1` (binding `bd-1`), with a local edit not yet synced.
    seed_calendar(&conn);
    queue(
        &conn,
        "calendar_event",
        "ev-1",
        "update",
        "{}",
        1_767_000_000,
    );
    drop(conn);
    import(&vault);

    let (queued, plans) = push_plans(&vault);
    assert_eq!(queued, vec!["event:ev-1"]);
    let plan = &plans[0];
    assert_eq!(
        (
            plan.action.as_str(),
            plan.provider.as_str(),
            plan.calendar_id.as_str(),
            plan.remote_event_id.as_deref(),
        ),
        ("upsert", "google", "primary", Some("g-1")),
        "a plan without remote_event_id is a POST: a second Google event"
    );
}

/// Electron routes an event targeting a This Mac calendar to EventKit: `resolveWriteRoute`
/// (`write-routing.ts:217-227`) finds its device-only source row through `findCalendarByRemoteId`
/// (`:79-96`), and EventKit never writes (`capabilities.ts:63-66`, `write-dispatch.ts:20`), so no
/// provider pushes it. The import drops that source row; the plan must still name EventKit, or
/// the Google push creates the event in Google.
#[test]
fn a_queued_eventkit_event_stays_with_eventkit_and_a_google_one_with_google() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    conn.pragma_update(None, "foreign_keys", false).unwrap();
    source(
        &conn,
        "src-g",
        "google",
        text(r#"{"dev-A":1}"#),
        &[("remote_id", text("primary")), ("is_selected", int(1))],
    );
    // EventKit sources never sync, so Electron never clocks one.
    source(
        &conn,
        "src-k",
        "apple-eventkit",
        Value::Null,
        &[("remote_id", text("EK-CAL-1")), ("is_selected", int(1))],
    );
    for (id, target) in [("ev-g", "primary"), ("ev-k", "EK-CAL-1")] {
        seed(
            &conn,
            "calendar_events",
            &[
                ("id", text(id)),
                ("title", text(id)),
                ("start_at", text("2026-03-03T18:00:00.000Z")),
                ("target_calendar_id", text(target)),
                ("clock", text(r#"{"dev-A":5}"#)),
                ("created_at", text("2026-01-02T03:04:05.000Z")),
                ("modified_at", text("2026-01-03T03:04:05.000Z")),
            ],
        );
        queue(&conn, "calendar_event", id, "update", "{}", 1_767_000_000);
    }
    drop(conn);
    import(&vault);

    let (queued, plans) = push_plans(&vault);
    assert_eq!(queued, vec!["event:ev-g", "event:ev-k"]);
    let routes: Vec<(&str, &str, &str)> = plans
        .iter()
        .map(|p| {
            (
                p.action.as_str(),
                p.provider.as_str(),
                p.calendar_id.as_str(),
            )
        })
        .collect();
    assert_eq!(
        routes,
        vec![
            ("upsert", "google", "primary"),
            ("none", "apple-eventkit", "")
        ]
    );
}

/// #7249 (REVIEW-7251 M1): a profile that never signed in queues its rows for the first memrynote
/// push only. Electron's `seedUnclocked` (`calendar-event-handler.ts:247-266`,
/// `inbox-handler.ts:176-193`) never writes to a provider; only a local edit does
/// (`runtime-effects.ts:8-16`). An event created before Google was connected has no binding, so a
/// queued push would create it in Google at first launch.
#[test]
fn a_never_signed_in_vault_queues_no_provider_push() {
    let mut vault = Vault::new();
    vault.device_id = None;
    let conn = vault.data_conn();
    conn.pragma_update(None, "foreign_keys", false).unwrap();
    source(
        &conn,
        "src-g",
        "google",
        Value::Null,
        &[("remote_id", text("primary")), ("is_selected", int(1))],
    );
    seed(
        &conn,
        "calendar_events",
        &[
            ("id", text("ev-new")),
            ("title", text("Unbound")),
            ("start_at", text("2026-03-03T18:00:00.000Z")),
            ("created_at", text("2026-01-02T03:04:05.000Z")),
            ("modified_at", text("2026-01-03T03:04:05.000Z")),
        ],
    );
    inbox_item(
        &conn,
        "snoozed",
        &[
            ("clock", Value::Null),
            ("synced_at", Value::Null),
            ("snoozed_until", text("2026-02-01T09:00:00.000Z")),
        ],
    );
    drop(conn);
    import(&vault);

    let (queued, plans) = push_plans(&vault);
    assert!(queued.is_empty(), "provider pushes queued: {queued:?}");
    assert!(plans.is_empty());
}

/// The imported vault's push queue and, for each queued item, the plan a device holding Google
/// gets for it.
fn push_plans(vault: &Vault) -> (Vec<String>, Vec<CalendarPushPlan>) {
    let core =
        CoreVault::open("vault".into(), vault.core().to_string_lossy().into_owned()).unwrap();
    let calendar = core.calendar(device_key::with_device_key()).unwrap();
    let mut queue = calendar.push_queue().unwrap();
    queue.sort_by(|a, b| a.source_id.cmp(&b.source_id));
    let zones = CalendarFeedZones {
        named: Vec::new(),
        local: CalendarZone {
            identifier: "UTC".into(),
            base_offset_ms: 0,
            transitions: Vec::new(),
        },
    };
    let plans = queue
        .iter()
        .map(|item| {
            calendar
                .push_plan(
                    item.source_type.clone(),
                    item.source_id.clone(),
                    vec!["google".into()],
                    zones.clone(),
                    None,
                )
                .unwrap()
        })
        .collect();
    let queued = queue
        .into_iter()
        .map(|item| format!("{}:{}", item.source_type, item.source_id))
        .collect();
    (queued, plans)
}
