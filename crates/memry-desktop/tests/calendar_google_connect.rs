//! The Google connect flow over a real vault (`google-provider.ts` `connectGoogle`,
//! `disconnectGoogle`, `status.ts`): connect writes the account row and one row per calendar
//! (the primary shown), a failed calendar list still connects the primary, disconnect forgets
//! this device's tokens but keeps the synced rows and never revokes the grant other devices
//! share, and a vault closed during the consent takes no write. Google is the
//! local fake of `calendar_google.rs`; the keychain is a fake. No real account is used.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use memry_core::api::calendar_provider_sync::CalendarGoogleCalendar;
use memry_core::api::calendar_records::CalendarSourceRecord;
use memry_desktop::calendar::views::{
    CalendarSourceKind, CalendarSourceSyncStatus, CalendarSourceView,
};
use memry_desktop::calendar_providers::google::errors::GoogleError;
use memry_desktop::calendar_providers::google::oauth::OpenBrowser;
use memry_desktop::calendar_providers::google_accounts::{GoogleAccountError, GoogleAccounts};
use memry_desktop::calendar_providers::provider_calendars;
use memry_desktop::calendar_providers::provider_status::AccountConnection;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::{OpenSource, OpenVault, Session};
use serde_json::{Value, json};
use url::Url;

use crate::caldav_server::{Reply, Seen};
use crate::calendar_google::{
    EMAIL, Fake, GRANTED, Opened, SERVICE, browser, google, reply, tokens, url_of,
};
use crate::device_key::with_device_key;
use crate::oauth_loopback::get;

/// [`google`], plus the account's calendar list (`calendarList`), or `list` as a status.
fn account(list: Result<Value, u16>) -> impl Fn(&Seen) -> Reply + Send + Sync + 'static {
    let base = google(tokens("acc-1", Some("ref-1"), GRANTED));
    move |seen| {
        if url_of(seen).path() == "/calendar/v3/users/me/calendarList" {
            return match &list {
                Ok(body) => reply(200, body.clone()),
                Err(status) => reply(*status, json!({})),
            };
        }
        base(seen)
    }
}

fn two_calendars() -> Value {
    json!({"items": [
        {"id": EMAIL, "summary": "Mine", "timeZone": "Europe/Istanbul", "backgroundColor": "#112233", "primary": true},
        {"id": "work@group.calendar.google.com", "summary": "Work", "backgroundColor": "#445566"},
    ]})
}

struct Rig {
    _dir: tempfile::TempDir,
    root: PathBuf,
    session: Session,
    fake: Fake,
    accounts: GoogleAccounts,
}

impl Rig {
    async fn new(list: Result<Value, u16>) -> Self {
        let fake = Fake::new(None, account(list)).await;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        std::fs::create_dir_all(root.join("app")).unwrap();
        let config = AppConfig::load(root.join("app").join("memry-config.json"));
        let session = Session::new(VaultRegistry::new(Arc::new(config)));
        let accounts = GoogleAccounts::new(fake.auth.clone(), with_device_key());
        Self {
            _dir: dir,
            root,
            session,
            fake,
            accounts,
        }
    }

    async fn open(&self, name: &str) -> OpenVault {
        let (session, vault) = (self.session.clone(), self.root.join(name));
        std::fs::create_dir_all(&vault).unwrap();
        tokio::task::spawn_blocking(move || session.open(&vault, OpenSource::Select).unwrap().vault)
            .await
            .unwrap()
    }

    async fn connect(&self, open: &OpenVault) -> Result<String, GoogleAccountError> {
        let opened = Opened::default();
        self.accounts
            .connect(&self.session, open, &*browser(&opened, Some("code=c")))
            .await
    }
}

fn google_sources(open: &OpenVault) -> Vec<CalendarSourceRecord> {
    let mut sources = open
        .vault
        .calendar(with_device_key())
        .unwrap()
        .sources()
        .unwrap()
        .into_iter()
        .filter(|s| s.provider == "google")
        .collect::<Vec<_>>();
    sources.sort_by(|a, b| a.kind.cmp(&b.kind).then(a.title.cmp(&b.title)));
    sources
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn connect_writes_the_account_and_every_calendar_and_reads_connected() {
    let rig = Rig::new(Ok(two_calendars())).await;
    let open = rig.open("vault").await;
    assert_eq!(rig.connect(&open).await.unwrap(), EMAIL);

    let sources = google_sources(&open);
    let rows: Vec<(&str, &str, &str, bool)> = sources
        .iter()
        .map(|s| {
            (
                s.id.as_str(),
                s.kind.as_str(),
                s.title.as_str(),
                s.is_selected,
            )
        })
        .collect();
    assert_eq!(
        rows,
        [
            ("google-account:me@example.com", "account", "Me", false),
            ("google-calendar:me@example.com", "calendar", "Mine", true),
            (
                "google-calendar:work@group.calendar.google.com",
                "calendar",
                "Work",
                false
            ),
        ]
    );
    assert!(
        sources
            .iter()
            .all(|s| s.account_id.as_deref() == Some(EMAIL))
    );
    assert_eq!(rig.fake.secret("refresh-token").as_deref(), Some("ref-1"));

    let status = rig.accounts.status(&open).await.unwrap();
    assert!(status.connected && status.has_local_auth);
    assert_eq!(status.accounts.len(), 1);
    assert_eq!(status.accounts[0].email, EMAIL);
    assert_eq!(status.accounts[0].status, AccountConnection::Connected);
    assert_eq!((status.calendars.total, status.calendars.selected), (2, 1));
}

/// `calendar:list-provider-calendars` for Google (`google-provider.ts:380-391`, `onboarding.ts`):
/// nothing with no account, then the account's live list in Google's order, colours as
/// `calendarDisplayHex` reads them, the primary, and the stored default.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_default_account_lists_its_calendars_live() {
    let rig = Rig::new(Ok(two_calendars())).await;
    let open = rig.open("vault").await;
    assert_eq!(
        rig.accounts.default_account_calendars(&open).await.unwrap(),
        None
    );
    rig.connect(&open).await.unwrap();
    let listed = rig.accounts.default_account_calendars(&open).await.unwrap();
    let view = provider_calendars::google(
        listed.unwrap(),
        Some("work@group.calendar.google.com".into()),
    );
    let mine = json!({"id": EMAIL, "title": "Mine", "timezone": "Europe/Istanbul", "color": "#112233", "isPrimary": true});
    assert_eq!(
        serde_json::to_value(view).unwrap(),
        json!({
            "provider": "google",
            "calendars": [
                mine,
                {"id": "work@group.calendar.google.com", "title": "Work", "timezone": null, "color": "#445566", "isPrimary": false},
            ],
            "primary": mine,
            "currentDefaultId": "work@group.calendar.google.com",
        })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_calendar_list_still_connects_the_primary() {
    let rig = Rig::new(Err(500)).await;
    let open = rig.open("vault").await;
    rig.connect(&open).await.unwrap();
    let ids: Vec<String> = google_sources(&open).into_iter().map(|s| s.id).collect();
    assert_eq!(
        ids,
        [
            "google-account:me@example.com",
            "google-calendar:me@example.com"
        ]
    );
}

/// Disconnect and sign-out (#7458): only this device lets go. Its tokens go; the synced rows
/// stay for the other devices, and here the account reads reconnect-required.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disconnect_forgets_this_devices_tokens_keeps_the_rows_and_never_revokes() {
    let rig = Rig::new(Ok(two_calendars())).await;
    let open = rig.open("vault").await;
    rig.connect(&open).await.unwrap();
    let rows = google_sources(&open);
    assert_eq!(rig.accounts.disconnect(&open, None).await.unwrap(), 1);

    assert!(
        rig.fake.seen("/revoke").is_empty(),
        "the shared grant stays"
    );
    assert_eq!(rig.fake.secret("refresh-token"), None);
    assert_eq!(rig.fake.secret("access-token"), None);
    assert_eq!(
        google_sources(&open),
        rows,
        "the synced rows stay as they were for the other devices"
    );
    let status = rig.accounts.status(&open).await.unwrap();
    assert!(status.connected && !status.has_local_auth);
    assert_eq!(
        status.accounts[0].status,
        AccountConnection::ReconnectRequired
    );
    // `listGoogleAccountIds`: every live account is gone through, token or not.
    assert_eq!(rig.accounts.disconnect(&open, None).await.unwrap(), 1);

    rig.connect(&open).await.unwrap();
    let status = rig.accounts.status(&open).await.unwrap();
    assert_eq!(status.accounts[0].status, AccountConnection::Connected);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_token_lost_on_this_device_reads_reconnect_required() {
    let rig = Rig::new(Ok(two_calendars())).await;
    let open = rig.open("vault").await;
    rig.connect(&open).await.unwrap();
    use memry_desktop::seams::secure_store::GenericSecrets;
    rig.fake
        .secrets
        .delete_secret(SERVICE, &format!("refresh-token-{EMAIL}"))
        .unwrap();
    let status = rig.accounts.status(&open).await.unwrap();
    assert!(status.connected && !status.has_local_auth);
    assert_eq!(
        status.accounts[0].status,
        AccountConnection::ReconnectRequired
    );
}

#[tokio::test(start_paused = true)]
async fn a_late_calendar_callback_cannot_show_success_and_a_timely_retry_connects() {
    let rig = Rig::new(Ok(two_calendars())).await;
    let open = rig.open("vault").await;
    let callback = async |opened: &Opened| {
        let consent = Url::parse(&opened.lock().unwrap()[0]).unwrap();
        let params: HashMap<_, _> = consent.query_pairs().into_owned().collect();
        let redirect = &params["redirect_uri"];
        assert!(redirect.starts_with("http://127.0.0.1:"));
        let state = &params["state"];
        get(&format!("{redirect}?code=c&state={state}")).await
    };

    let opened = Opened::default();
    let started = tokio::time::Instant::now();
    let error = rig
        .accounts
        .connect(&rig.session, &open, &*browser(&opened, None))
        .await
        .unwrap_err();
    assert!(matches!(
        error,
        GoogleAccountError::Google(GoogleError::TimedOut)
    ));
    assert_eq!(started.elapsed(), Duration::from_secs(600));
    tokio::time::resume();

    match callback(&opened).await {
        Err(error) => assert_eq!(error.kind(), std::io::ErrorKind::ConnectionRefused),
        Ok((status, body)) => {
            assert_ne!(status, 200);
            assert!(!body.contains("Google Calendar connected"));
        }
    }
    assert!(rig.fake.seen("/token").is_empty());
    assert_eq!(rig.fake.secrets.len(), 0);
    let status = rig.accounts.status(&open).await.unwrap();
    assert!(!status.connected && status.accounts.is_empty());
    assert_eq!(status.calendars.total, 0);

    let retry = Opened::default();
    let browser = browser(&retry, None);
    tokio::time::pause();
    let (result, response) = tokio::join!(
        rig.accounts.connect(&rig.session, &open, &*browser),
        async {
            tokio::time::sleep(Duration::from_secs(9 * 60)).await;
            // Don't let the paused clock skip past expiry during loopback I/O.
            tokio::time::resume();
            callback(&retry).await
        }
    );
    let (status, body) = response.unwrap();
    assert_eq!(status, 200);
    assert!(body.contains("Google Calendar connected"));
    assert_eq!(result.unwrap(), EMAIL);
    assert_eq!(rig.fake.seen("/token").len(), 1);
    let status = rig.accounts.status(&open).await.unwrap();
    assert_eq!(status.accounts.len(), 1);
    assert_eq!(status.accounts[0].email, EMAIL);
    assert_eq!(status.accounts[0].status, AccountConnection::Connected);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_declined_consent_writes_nothing() {
    let rig = Rig::new(Ok(two_calendars())).await;
    let open = rig.open("vault").await;
    let error = rig
        .accounts
        .connect(
            &rig.session,
            &open,
            &*browser(&Opened::default(), Some("error=access_denied")),
        )
        .await
        .unwrap_err();
    assert!(
        matches!(error, GoogleAccountError::Google(GoogleError::Denied)),
        "{error:?}"
    );
    assert!(google_sources(&open).is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_vault_closed_during_the_consent_takes_no_write() {
    let rig = Rig::new(Ok(two_calendars())).await;
    let open = rig.open("vault").await;
    let session = rig.session.clone();
    let closing: Box<OpenBrowser> = {
        let answer = browser(&Opened::default(), Some("code=c"));
        Box::new(move |consent: &str| {
            session.close();
            answer(consent)
        })
    };
    let error = rig
        .accounts
        .connect(&rig.session, &open, &*closing)
        .await
        .unwrap_err();
    assert!(matches!(error, GoogleAccountError::Closed), "{error:?}");
    assert!(google_sources(&open).is_empty());
    assert_eq!(
        rig.fake.secret("refresh-token"),
        None,
        "no orphan token stays"
    );
    assert!(rig.fake.seen("/revoke").is_empty(), "the grant stays");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_closed_vault_keeps_the_token_of_an_account_connected_before() {
    let rig = Rig::new(Ok(two_calendars())).await;
    let open = rig.open("vault").await;
    rig.connect(&open).await.unwrap();
    let session = rig.session.clone();
    let closing: Box<OpenBrowser> = {
        let answer = browser(&Opened::default(), Some("code=c"));
        Box::new(move |consent: &str| {
            session.close();
            answer(consent)
        })
    };
    let error = rig
        .accounts
        .connect(&rig.session, &open, &*closing)
        .await
        .unwrap_err();
    assert!(matches!(error, GoogleAccountError::Closed), "{error:?}");
    assert_eq!(rig.fake.secret("refresh-token").as_deref(), Some("ref-1"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disconnect_forgets_an_access_token_left_without_its_refresh_token() {
    use memry_desktop::seams::secure_store::GenericSecrets;
    let rig = Rig::new(Ok(two_calendars())).await;
    let open = rig.open("vault").await;
    rig.connect(&open).await.unwrap();
    rig.fake
        .secrets
        .delete_secret(SERVICE, &format!("refresh-token-{EMAIL}"))
        .unwrap();

    assert_eq!(rig.accounts.disconnect(&open, None).await.unwrap(), 1);
    assert_eq!(rig.fake.secret("access-token"), None);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_closed_vault_keeps_the_token_another_vault_connected() {
    let rig = Rig::new(Ok(two_calendars())).await;
    let elsewhere = rig.open("elsewhere").await;
    rig.connect(&elsewhere).await.unwrap();
    rig.session.close();
    let open = rig.open("vault").await;
    let session = rig.session.clone();
    let closing: Box<OpenBrowser> = {
        let answer = browser(&Opened::default(), Some("code=c"));
        Box::new(move |consent: &str| {
            session.close();
            answer(consent)
        })
    };
    let error = rig
        .accounts
        .connect(&rig.session, &open, &*closing)
        .await
        .unwrap_err();
    assert!(matches!(error, GoogleAccountError::Closed), "{error:?}");
    assert_eq!(rig.fake.secret("refresh-token").as_deref(), Some("ref-1"));
    assert!(rig.fake.seen("/revoke").is_empty(), "the grant stays");
}

const OTHER: &str = "other@example.com";

/// The rows another device's connect of `OTHER` synced here. No token of it is on this device.
async fn other_devices_account(open: &OpenVault) {
    let calendar = open.vault.calendar(with_device_key()).unwrap();
    let primary = CalendarGoogleCalendar {
        id: OTHER.into(),
        title: "Other".into(),
        timezone: Some("UTC".into()),
        color: None,
        is_primary: true,
        access_role: None,
    };
    tokio::task::spawn_blocking(move || {
        calendar.google_connect(OTHER.into(), None, primary, Vec::new(), "UTC".into())
    })
    .await
    .unwrap()
    .unwrap();
}

/// The Google calendars as this device lists them (`calendar:list-sources`).
async fn listed(rig: &Rig, open: &OpenVault) -> Vec<CalendarSourceView> {
    let mut views: Vec<CalendarSourceView> = google_sources(open)
        .into_iter()
        .filter_map(CalendarSourceView::from_core)
        .filter(|s| s.kind == CalendarSourceKind::Calendar)
        .collect();
    rig.accounts.flag_without_local_auth(open, &mut views).await;
    views
}

fn titled<'a>(views: &'a [CalendarSourceView], title: &str) -> &'a CalendarSourceView {
    views.iter().find(|s| s.title == title).unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_calendar_of_an_account_connected_on_another_device_reads_error_here_only() {
    let rig = Rig::new(Ok(two_calendars())).await;
    let open = rig.open("vault").await;
    rig.connect(&open).await.unwrap();
    other_devices_account(&open).await;
    let synced = google_sources(&open);
    use memry_desktop::seams::secure_store::GenericSecrets;

    let views = listed(&rig, &open).await;
    let other = titled(&views, "Other");
    assert_eq!(other.sync_status, CalendarSourceSyncStatus::Error);
    assert_eq!(
        other.last_error.as_deref(),
        Some("Google Calendar is not connected for account other@example.com")
    );
    for title in ["Mine", "Work"] {
        let own = titled(&views, title);
        assert_ne!(own.sync_status, CalendarSourceSyncStatus::Error, "{title}");
        assert_eq!(own.last_error, None, "{title}");
    }
    // Nothing is written: the synced rows the other devices read keep their own status.
    assert_eq!(google_sources(&open), synced);

    // Connecting the account on this device clears it.
    rig.fake
        .secrets
        .set_secret(SERVICE, &format!("refresh-token-{OTHER}"), b"o-ref")
        .unwrap();
    let views = listed(&rig, &open).await;
    let other = titled(&views, "Other");
    let row = synced.iter().find(|s| s.title == "Other").unwrap();
    assert_eq!(
        serde_json::to_value(other.sync_status).unwrap(),
        json!(row.sync_status)
    );
    assert_eq!(other.last_error, None);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn with_no_google_account_connected_here_the_calendars_keep_their_status() {
    // Electron's pass runs only while a Google account here has a token
    // (`hasGoogleCalendarConnection`), so nothing marks the other calendars.
    let rig = Rig::new(Ok(two_calendars())).await;
    let open = rig.open("vault").await;
    rig.connect(&open).await.unwrap();
    other_devices_account(&open).await;
    use memry_desktop::seams::secure_store::GenericSecrets;
    rig.fake
        .secrets
        .delete_secret(SERVICE, &format!("refresh-token-{EMAIL}"))
        .unwrap();
    let views = listed(&rig, &open).await;
    assert!(
        views
            .iter()
            .all(|s| s.sync_status != CalendarSourceSyncStatus::Error && s.last_error.is_none())
    );
}
