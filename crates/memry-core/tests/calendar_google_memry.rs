//! The Memry-managed Google calendar's row (desktop `ensureMemryCalendarSource`,
//! `getMemryManagedGoogleSource`): an account gets at most one live Memry row, a disconnected
//! account gets none, and a push with no other target goes to the Memry calendar of the default
//! account (the first live account by title), waiting while that account has none. Only the
//! desktop drain asks for that target: the phone's `push_plan` leaves the item waiting.

use std::sync::Arc;

use memry_core::api::calendar_provider_sync::CalendarGoogleCalendar;
use memry_core::api::calendar_providers::CalendarFeedZones;
use memry_core::api::calendar_records::{CalendarEventDraft, CalendarZone};
use memry_core::api::vault::Vault;
use memry_core::crypto::sodium;
use memry_core::domain::calendar_items::providers::google::{self, GoogleCalendar};
use memry_core::domain::calendar_items::providers::google_memry;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::storage::{Db, open_data};

use crate::http_fakes::FakeSecureStore;

const NOW: i64 = 1_773_000_000_000;

fn open() -> Db {
    let dir = tempfile::Builder::new()
        .prefix("memry-cal-memry-")
        .tempdir()
        .expect("the scratch directory")
        .keep();
    open_data(&dir.join("data.db")).expect("open data.db")
}

fn cal(id: &str, title: &str, primary: bool) -> GoogleCalendar {
    GoogleCalendar {
        id: id.into(),
        title: title.into(),
        timezone: None,
        color: None,
        is_primary: primary,
        access_role: None,
    }
}

fn connect(db: &Db, email: &'static str, name: &'static str) {
    db.call_blocking(move |conn| {
        let primary = cal(email, "Mine", true);
        google::connect(conn, email, Some(name), &primary, &[], "UTC", "dev", NOW)
    })
    .expect("connect");
}

fn provision(db: &Db, email: &'static str, id: &'static str) -> Option<String> {
    db.call_blocking(move |conn| {
        google_memry::provision(conn, email, &cal(id, "memrynote", false), "UTC", "dev", NOW)
    })
    .expect("provision")
}

fn target(db: &Db) -> Option<String> {
    db.call_blocking(|conn| google_memry::target(conn))
        .expect("target")
}

#[test]
fn the_push_fallback_is_the_default_accounts_memry_calendar() {
    let db = open();
    assert_eq!(target(&db), None, "no account");
    connect(&db, "z@example.com", "Zed");
    connect(&db, "a@example.com", "Alpha");

    assert_eq!(
        provision(&db, "z@example.com", "memry-z"),
        Some("google-calendar:memry-z".into())
    );
    assert_eq!(target(&db), None, "Alpha is the default and has none yet");

    assert_eq!(
        provision(&db, "a@example.com", "memry-a"),
        Some("google-calendar:memry-a".into())
    );
    assert_eq!(target(&db), Some("memry-a".into()));
    assert_eq!(
        provision(&db, "a@example.com", "memry-a2"),
        None,
        "one live Memry row per account"
    );

    db.call_blocking(|conn| google::disconnect(conn, "a@example.com", "dev", NOW + 1))
        .expect("disconnect");
    assert_eq!(
        target(&db),
        Some("memry-z".into()),
        "Zed is the default now"
    );
    assert_eq!(
        provision(&db, "a@example.com", "memry-a3"),
        None,
        "a disconnected account gets no row"
    );
}

fn google_cal(id: &str, title: &str, primary: bool) -> CalendarGoogleCalendar {
    CalendarGoogleCalendar {
        id: id.into(),
        title: title.into(),
        timezone: None,
        color: None,
        is_primary: primary,
        access_role: None,
    }
}

fn utc() -> CalendarFeedZones {
    CalendarFeedZones {
        named: vec![],
        local: CalendarZone {
            identifier: "UTC".into(),
            base_offset_ms: 0,
            transitions: vec![],
        },
    }
}

/// REVIEW-6071 finding 1. iOS `pushPending` calls the exported `push_plan` with `google` held
/// (`CalendarStore+Providers.swift:208`) and never reads `pushEventsToGoogle`: an event nothing
/// routes waits there even though the default account has its Memry calendar. The desktop drain
/// sends it to that calendar only while `pushEventsToGoogle` is on.
#[test]
fn only_the_desktop_drain_with_push_on_targets_the_memry_calendar() {
    let dir = tempfile::Builder::new()
        .prefix("memry-cal-memry-api-")
        .tempdir()
        .expect("the scratch directory")
        .keep();
    let vault = Vault::open("vault-1".into(), dir.display().to_string()).expect("open");
    let (_public, secret) = sodium::sign_seed_keypair(&[5u8; 32]).expect("a keypair");
    let store: Arc<dyn SecureStore> = FakeSecureStore::new();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .expect("plant the signing key");
    let calendar = vault.calendar(store).expect("calendar");
    let email = "a@example.com".to_owned();
    calendar
        .google_connect(
            email.clone(),
            Some("Alpha".into()),
            google_cal(&email, "Mine", true),
            vec![],
            "UTC".into(),
        )
        .expect("connect");
    let memry = calendar
        .google_memry_provision(
            email,
            google_cal("memry-a", "memrynote", false),
            "UTC".into(),
        )
        .expect("provision");
    assert_eq!(memry, Some("google-calendar:memry-a".into()));
    let id = calendar
        .create_event(CalendarEventDraft {
            title: "Lunch".into(),
            description: None,
            location: None,
            start_at: "2026-03-10T12:00:00.000Z".into(),
            end_at: Some("2026-03-10T13:00:00.000Z".into()),
            timezone: "UTC".into(),
            is_all_day: false,
            target_calendar_id: None,
            color: None,
            reminders_json: None,
        })
        .expect("create")
        .id;

    let phone = calendar
        .push_plan(
            "event".into(),
            id.clone(),
            vec!["google".into()],
            utc(),
            None,
        )
        .expect("phone plan");
    assert_eq!(
        (phone.action.as_str(), phone.provider.as_str()),
        ("wait", "google")
    );
    let off = calendar
        .google_push_plan("event".into(), id.clone(), utc(), false)
        .expect("one-way plan");
    assert_eq!(off.action, "wait");
    let on = calendar
        .google_push_plan("event".into(), id, utc(), true)
        .expect("desktop plan");
    assert_eq!(
        (on.action.as_str(), on.calendar_id.as_str()),
        ("upsert", "memry-a")
    );
}
