//! The Memry-managed Google calendar's row (desktop `ensureMemryCalendarSource`,
//! `getMemryManagedGoogleSource`): an account gets at most one live Memry row, a disconnected
//! account gets none, and a push with no other target goes to the Memry calendar of the default
//! account (the first live account by title), waiting while that account has none.

use memry_core::domain::calendar_items::providers::google::{self, GoogleCalendar};
use memry_core::domain::calendar_items::providers::google_memry;
use memry_core::storage::{Db, open_data};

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
