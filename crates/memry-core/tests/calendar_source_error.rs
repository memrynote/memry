//! A failed pull's mark on the synced calendar row. iOS calls the exported
//! `provider_source_error` with the bare code `"pull"` (`CalendarStore+Providers.swift:155`,
//! `GoogleCalendarAPI.swift:297`): the row turns `error` and `lastError` stays as it was, so the
//! phone's status line and desktop's source picker never show "pull". The desktop shell stores the
//! failure's text through `provider_source_failed`, cut at 200 UTF-16 units as Electron's
//! `message.slice(0, 200)` cuts it (`recordSyncError`, CalDAV `recordFailure`).

use std::sync::Arc;

use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_provider_sync::CalendarGoogleCalendar;
use memry_core::api::vault::Vault;
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};

use crate::http_fakes::FakeSecureStore;

const EMAIL: &str = "a@example.com";
const SOURCE: &str = "google-calendar:a@example.com";

fn connected() -> Arc<VaultCalendar> {
    let dir = tempfile::Builder::new()
        .prefix("memry-cal-source-error-")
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
    let primary = CalendarGoogleCalendar {
        id: EMAIL.into(),
        title: "Mine".into(),
        timezone: None,
        color: None,
        is_primary: true,
        access_role: None,
    };
    calendar
        .google_connect(EMAIL.into(), None, primary, vec![], "UTC".into())
        .expect("connect");
    calendar
}

/// The row's `(syncStatus, lastError)`.
fn status(calendar: &VaultCalendar) -> (String, Option<String>) {
    let row = calendar
        .sources()
        .expect("sources")
        .into_iter()
        .find(|s| s.id == SOURCE)
        .expect("the primary calendar's row");
    (row.sync_status, row.last_error)
}

#[test]
fn the_exported_pull_failure_leaves_last_error_as_it_was() {
    let calendar = connected();
    calendar
        .provider_source_error(SOURCE.into(), "pull".into())
        .expect("ios failure");
    assert_eq!(status(&calendar), ("error".into(), None));

    calendar
        .provider_source_failed(SOURCE.into(), "Google answered 500")
        .expect("desktop failure");
    calendar
        .provider_source_error(SOURCE.into(), "pull".into())
        .expect("ios failure");
    assert_eq!(
        status(&calendar),
        ("error".into(), Some("Google answered 500".into()))
    );
}

#[test]
fn the_desktop_failure_text_is_cut_at_200_utf16_units() {
    let calendar = connected();
    calendar
        .provider_source_failed(SOURCE.into(), &"x".repeat(250))
        .expect("long failure");
    assert_eq!(status(&calendar).1, Some("x".repeat(200)));

    // JS keeps the emoji's high surrogate as unit 200; Rust cannot hold half a character.
    let text = format!("{}\u{1F600}tail", "é".repeat(199));
    calendar
        .provider_source_failed(SOURCE.into(), &text)
        .expect("split failure");
    assert_eq!(status(&calendar).1, Some("é".repeat(199)));
}
