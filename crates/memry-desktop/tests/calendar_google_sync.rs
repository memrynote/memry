//! The Google pull and its runner over a real vault (`sync-service.ts` `syncGoogleCalendarNow`,
//! `google-sync-runner.ts`): a connected account's selected calendars are listed and mirrored,
//! the sync token is kept and sent back, a refused token pulls in full, one failing calendar
//! marks its row while the rest sync, and the runner polls at once after a connect and stops.
//! A disconnect that lands during a pass leaves no mirror; sign-out and disconnect-all stop the
//! runner before a token goes, and a sign-out that ends after a vault switch leaves the new
//! vault's runner polling.
//! Google is the local fake of `calendar_google.rs`; the keychain is a fake.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::Duration;

use memry_core::api::calendar_provider_sync::CalendarGoogleCalendar;
use memry_core::api::calendar_records::CalendarSourceRecord;
use memry_desktop::calendar_providers::google_accounts::GoogleAccounts;
use memry_desktop::calendar_providers::google_sync::{GoogleRunner, GoogleSync};
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::seams::secure_store::GenericSecrets;
use memry_desktop::session::{OpenSource, OpenVault, Session};
use serde_json::{Value, json};

use crate::caldav_server::{Reply, Seen};
use crate::calendar_google::{
    EMAIL, Fake, GRANTED, Opened, SERVICE, browser, google, reply, tokens, url_of,
};
use crate::device_key::with_device_key;

const PRIMARY: &str = "/calendar/v3/calendars/me%40example.com/events";
const WORK: &str = "/calendar/v3/calendars/work%40group.calendar.google.com/events";

fn query(seen: &Seen, key: &str) -> Option<String> {
    url_of(seen)
        .query_pairs()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.into_owned())
}

fn event(id: &str) -> Value {
    json!({"id": id, "summary": "Standup",
        "start": {"dateTime": "2026-01-05T09:00:00+03:00", "timeZone": "Europe/Istanbul"},
        "end": {"dateTime": "2026-01-05T09:30:00+03:00", "timeZone": "Europe/Istanbul"}})
}

/// Runs on the fake's thread before it answers a request for this path; it may block.
type Hook = Arc<dyn Fn(&str) + Send + Sync>;
type Hooks = Arc<Mutex<Option<Hook>>>;

/// OAuth and `calendarList` as connect needs them; the primary's events answer with `e1` and
/// `sync-2`, and a sync token `refused` answers 410. The work calendar answers 500. `hooks` sees
/// each request first.
fn responder(hooks: Hooks) -> impl Fn(&Seen) -> Reply + Send + Sync + 'static {
    let base = google(tokens("acc-1", Some("ref-1"), GRANTED));
    move |seen| {
        let path = url_of(seen).path().to_owned();
        let hook = hooks.lock().unwrap().clone();
        if let Some(hook) = hook {
            tokio::task::block_in_place(|| hook(&path));
        }
        answer(&base, seen)
    }
}

fn answer(base: &impl Fn(&Seen) -> Reply, seen: &Seen) -> Reply {
    match url_of(seen).path() {
        "/calendar/v3/users/me/calendarList" => reply(
            200,
            json!({"items": [
                {"id": EMAIL, "summary": "Mine", "primary": true},
                {"id": "work@group.calendar.google.com", "summary": "Work"},
            ]}),
        ),
        PRIMARY => match query(seen, "syncToken").as_deref() {
            Some("refused") => reply(410, json!({})),
            _ => reply(
                200,
                json!({"nextSyncToken": "sync-2", "items": [event("e1")]}),
            ),
        },
        WORK => reply(500, json!({})),
        OTHER => reply(200, json!({"nextSyncToken": "o", "items": []})),
        _ => base(seen),
    }
}

const OTHER_EMAIL: &str = "other@example.com";
const OTHER: &str = "/calendar/v3/calendars/other%40example.com/events";

struct Rig {
    _dir: tempfile::TempDir,
    root: PathBuf,
    session: Session,
    fake: Fake,
    accounts: Arc<GoogleAccounts>,
    sync: Arc<GoogleSync>,
    hooks: Hooks,
}

impl Rig {
    async fn new() -> Self {
        let hooks = Hooks::default();
        let fake = Fake::new(None, responder(hooks.clone())).await;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        std::fs::create_dir_all(root.join("app")).unwrap();
        let config = AppConfig::load(root.join("app").join("memry-config.json"));
        let session = Session::new(VaultRegistry::new(Arc::new(config)));
        let accounts = Arc::new(GoogleAccounts::new(fake.auth.clone(), with_device_key()));
        let sync = GoogleSync::new(accounts.clone());
        Self {
            _dir: dir,
            root,
            session,
            fake,
            accounts,
            sync,
            hooks,
        }
    }

    fn hook(&self, hook: impl Fn(&str) + Send + Sync + 'static) {
        *self.hooks.lock().unwrap() = Some(Arc::new(hook));
    }

    fn runner(&self, tick: Duration) -> Arc<GoogleRunner> {
        GoogleRunner::new(
            self.sync.clone(),
            self.session.clone(),
            tokio::runtime::Handle::current(),
            tick,
        )
    }

    async fn open(&self, name: &str) -> OpenVault {
        let (session, vault) = (self.session.clone(), self.root.join(name));
        std::fs::create_dir_all(&vault).unwrap();
        tokio::task::spawn_blocking(move || {
            session.close();
            session.open(&vault, OpenSource::Select).unwrap().vault
        })
        .await
        .unwrap()
    }

    async fn connected(&self) -> OpenVault {
        let open = self.open("vault").await;
        let opened = Opened::default();
        self.accounts
            .connect(&self.session, &open, &*browser(&opened, Some("code=c")))
            .await
            .unwrap();
        open
    }
}

fn calendar_source(open: &OpenVault, title: &str) -> CalendarSourceRecord {
    open.vault
        .calendar(with_device_key())
        .unwrap()
        .sources()
        .unwrap()
        .into_iter()
        .find(|s| s.provider == "google" && s.kind == "calendar" && s.title == title)
        .unwrap()
}

fn mirrored(open: &OpenVault, source: &CalendarSourceRecord, remote: &str) -> bool {
    open.vault
        .calendar(with_device_key())
        .unwrap()
        .external_event(format!("calendar_external_event:{}:{remote}", source.id))
        .unwrap()
        .is_some_and(|e| e.title == "Standup")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pass_mirrors_the_selected_calendar_and_sends_its_sync_token_back() {
    let rig = Rig::new().await;
    let open = rig.connected().await;

    rig.sync.sync_now(&open).await.unwrap();
    let mine = calendar_source(&open, "Mine");
    assert!(mirrored(&open, &mine, "e1"));
    assert_eq!(mine.sync_cursor.as_deref(), Some("sync-2"));
    assert_eq!(mine.sync_status, "ok");
    let first = rig.fake.seen(PRIMARY);
    assert_eq!(first.len(), 1);
    assert!(
        query(&first[0], "timeMin").is_some(),
        "the first pass lists a window"
    );
    assert!(
        rig.fake.seen(WORK).is_empty(),
        "an unselected calendar is not pulled"
    );

    rig.sync.sync_now(&open).await.unwrap();
    let calls = rig.fake.seen(PRIMARY);
    assert_eq!(query(&calls[1], "syncToken").as_deref(), Some("sync-2"));
    assert_eq!(query(&calls[1], "timeMin"), None);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_sync_token_pulls_the_calendar_in_full() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let mine = calendar_source(&open, "Mine");
    let calendar = open.vault.calendar(with_device_key()).unwrap();
    let (writer, id) = (calendar.clone(), mine.id.clone());
    tokio::task::spawn_blocking(move || {
        writer.google_apply_pull(
            id,
            EMAIL.into(),
            "[]".into(),
            Some("refused".into()),
            memry_core::api::calendar_providers::CalendarFeedZones {
                named: Vec::new(),
                local: memry_core::api::calendar_records::CalendarZone {
                    identifier: "UTC".into(),
                    base_offset_ms: 0,
                    transitions: Vec::new(),
                },
            },
        )
    })
    .await
    .unwrap()
    .unwrap();

    rig.sync.sync_now(&open).await.unwrap();
    let calls = rig.fake.seen(PRIMARY);
    assert_eq!(calls.len(), 2);
    assert_eq!(query(&calls[0], "syncToken").as_deref(), Some("refused"));
    assert!(query(&calls[1], "syncToken").is_none());
    assert!(query(&calls[1], "timeMin").is_some());
    let mine = calendar_source(&open, "Mine");
    assert_eq!(mine.sync_cursor.as_deref(), Some("sync-2"));
    assert!(mirrored(&open, &mine, "e1"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failing_calendar_marks_its_row_and_the_others_still_sync() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let work = calendar_source(&open, "Work");
    let calendar = open.vault.calendar(with_device_key()).unwrap();
    let id = work.id.clone();
    tokio::task::spawn_blocking(move || calendar.set_source_selected(id, true))
        .await
        .unwrap()
        .unwrap();

    assert!(rig.sync.sync_now(&open).await.is_err());
    assert_eq!(calendar_source(&open, "Work").sync_status, "error");
    let mine = calendar_source(&open, "Mine");
    assert_eq!(mine.sync_status, "ok");
    assert!(mirrored(&open, &mine, "e1"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_a_token_here_nothing_is_pulled() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    rig.fake.auth.clear(EMAIL).await.unwrap();

    rig.sync.sync_now(&open).await.unwrap();
    assert!(!rig.sync.connected(&open).await.unwrap());
    assert!(rig.fake.seen(PRIMARY).is_empty());
}

/// Waits for `done` on the runner's own schedule; fails after many short sleeps.
async fn eventually(mut done: impl FnMut() -> bool) {
    for _ in 0..400 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("the runner never got there");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_runner_pulls_at_once_after_connect_and_stops() {
    let rig = Rig::new().await;
    let runner = rig.runner(Duration::from_secs(3600));
    let open = rig.open("vault").await;
    runner.start(&open);
    eventually(|| !runner.is_running()).await;
    assert!(rig.fake.seen(PRIMARY).is_empty(), "no account: no pass");

    let opened = Opened::default();
    rig.accounts
        .connect(&rig.session, &open, &*browser(&opened, Some("code=c")))
        .await
        .unwrap();
    runner.start(&open);
    eventually(|| rig.fake.seen(PRIMARY).len() == 1).await;
    assert!(runner.is_running());
    runner.start(&open);
    assert_eq!(
        rig.fake.seen(PRIMARY).len(),
        1,
        "a second start while polling is a no-op"
    );

    let stopper = runner.clone();
    assert!(
        tokio::task::spawn_blocking(move || stopper.stop(Duration::from_secs(5)))
            .await
            .unwrap()
    );
    assert!(!runner.is_running());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_disconnect_during_the_list_call_leaves_no_mirror_and_no_cursor() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let calendar = open.vault.calendar(with_device_key()).unwrap();
    let once = AtomicBool::new(false);
    rig.hook(move |path| {
        if path == PRIMARY && !once.swap(true, Ordering::SeqCst) {
            calendar.google_disconnect(EMAIL.into()).unwrap();
        }
    });

    let mine = calendar_source(&open, "Mine");

    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.fake.seen(PRIMARY).len(), 1);
    assert!(!mirrored(&open, &mine, "e1"), "no mirror over the purge");
}

/// Records whether the runner polled when Google's `/revoke` arrived.
fn polling_at_revoke(rig: &Rig, runner: &Arc<GoogleRunner>) -> Arc<Mutex<Option<bool>>> {
    let seen = Arc::new(Mutex::new(None));
    let (record, runner) = (seen.clone(), runner.clone());
    rig.hook(move |path| {
        if path == "/revoke" {
            *record.lock().unwrap() = Some(runner.is_running());
        }
    });
    seen
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sign_out_stops_the_runner_before_it_forgets_the_tokens() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let runner = rig.runner(Duration::from_secs(3600));
    runner.start(&open);
    eventually(|| rig.fake.seen(PRIMARY).len() == 1).await;
    let at_revoke = polling_at_revoke(&rig, &runner);

    runner.sign_out().await;
    assert_eq!(*at_revoke.lock().unwrap(), Some(false));
    assert_eq!(rig.fake.secret("refresh-token"), None);
    eventually(|| !runner.is_running()).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn disconnecting_every_account_stops_the_runner_before_it_forgets_the_tokens() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let runner = rig.runner(Duration::from_secs(3600));
    runner.start(&open);
    eventually(|| rig.fake.seen(PRIMARY).len() == 1).await;
    let at_revoke = polling_at_revoke(&rig, &runner);

    assert_eq!(runner.disconnect(&open, None).await.unwrap(), 1);
    assert_eq!(*at_revoke.lock().unwrap(), Some(false));
    assert_eq!(rig.fake.secret("refresh-token"), None);
}

/// A vault holding a Google account other than the fake's, with its tokens on this device.
async fn other_account(rig: &Rig, open: &OpenVault) {
    let calendar = open.vault.calendar(with_device_key()).unwrap();
    let primary = CalendarGoogleCalendar {
        id: OTHER_EMAIL.into(),
        title: "Other".into(),
        timezone: Some("UTC".into()),
        color: None,
        is_primary: true,
    };
    tokio::task::spawn_blocking(move || {
        calendar.google_connect(OTHER_EMAIL.into(), None, primary, Vec::new(), "UTC".into())
    })
    .await
    .unwrap()
    .unwrap();
    for (key, value) in [("access-token", "o-acc"), ("refresh-token", "o-ref")] {
        rig.fake
            .secrets
            .set_secret(SERVICE, &format!("{key}-{OTHER_EMAIL}"), value.as_bytes())
            .unwrap();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sign_out_that_ends_after_a_vault_switch_leaves_the_new_vaults_runner_polling() {
    let rig = Rig::new().await;
    let runner = rig.runner(Duration::from_millis(20));
    runner.register();
    let other = rig.open("other").await;
    other_account(&rig, &other).await;
    // A reopen refuses a vault something still holds.
    drop(other);
    let open = rig.connected().await;
    runner.start(&open);
    eventually(|| !rig.fake.seen(PRIMARY).is_empty()).await;

    let (arrived_tx, arrived) = mpsc::channel::<()>();
    let (release, released) = mpsc::channel::<()>();
    let (arrived_tx, released) = (Mutex::new(arrived_tx), Mutex::new(released));
    rig.hook(move |path| {
        if path == "/revoke" {
            arrived_tx.lock().unwrap().send(()).unwrap();
            released.lock().unwrap().recv().unwrap();
        }
    });
    let signing_out = tokio::spawn({
        let runner = runner.clone();
        async move { runner.sign_out().await }
    });
    tokio::task::spawn_blocking(move || arrived.recv().unwrap())
        .await
        .unwrap();
    rig.open("other").await;
    eventually(|| !rig.fake.seen(OTHER).is_empty()).await;
    release.send(()).unwrap();
    signing_out.await.unwrap();

    let polled = rig.fake.seen(OTHER).len();
    eventually(|| rig.fake.seen(OTHER).len() >= polled + 2).await;
    assert_eq!(
        rig.fake.secret("refresh-token"),
        None,
        "the old vault's account is forgotten"
    );
}
