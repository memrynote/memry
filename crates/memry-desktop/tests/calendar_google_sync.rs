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
use std::time::{Duration, Instant};

use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_provider_sync::CalendarGoogleCalendar;
use memry_core::api::calendar_providers::CalendarFeedZones;
use memry_core::api::calendar_records::{CalendarEventDraft, CalendarSourceRecord, CalendarZone};
use memry_desktop::calendar_providers::calendar_change::CalendarChange;
use memry_desktop::calendar_providers::google_accounts::GoogleAccounts;
use memry_desktop::calendar_providers::google_sync::{
    GoogleRunner, GoogleSync, Trigger, Triggered,
};
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::seams::secure_store::GenericSecrets;
use memry_desktop::session::{OpenSource, OpenVault, Session};
use memry_desktop::shell::power::PowerEvent;
use serde_json::{Value, json};

use crate::caldav_server::{Reply, Seen};
use crate::calendar_google::{
    EMAIL, Fake, GRANTED, Opened, SERVICE, browser, google, reply, tokens, url_of,
};
use crate::device_key::with_device_key;

const PRIMARY: &str = "/calendar/v3/calendars/me%40example.com/events";
const WORK: &str = "/calendar/v3/calendars/work%40group.calendar.google.com/events";
const PRIMARY_WATCH: &str = "/calendar/v3/calendars/me%40example.com/events/watch";
const WORK_WATCH: &str = "/calendar/v3/calendars/work%40group.calendar.google.com/events/watch";
const STOP: &str = "/calendar/v3/channels/stop";

fn utc() -> CalendarFeedZones {
    CalendarFeedZones {
        named: Vec::new(),
        local: CalendarZone {
            identifier: "UTC".into(),
            base_offset_ms: 0,
            transitions: Vec::new(),
        },
    }
}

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
/// `quiet` makes the primary answer with no events, `cancelled` with `e1` deleted, `watch_down`
/// its watch with 503, `stop_down` a channel stop with 503. The API refuses the access token
/// `stale` with 401, which sends the client to `/token`. `revoked` is the account's one grant, which linked devices share: a
/// `/revoke` ends it, and from then on Google refuses every token of it.
fn responder(
    hooks: Hooks,
    quiet: Arc<AtomicBool>,
    cancelled: Arc<AtomicBool>,
    watch_down: Arc<AtomicBool>,
    stop_down: Arc<AtomicBool>,
    revoked: Arc<AtomicBool>,
) -> impl Fn(&Seen) -> Reply + Send + Sync + 'static {
    let base = google(tokens("acc-1", Some("ref-1"), GRANTED));
    move |seen| {
        let path = url_of(seen).path().to_owned();
        let hook = hooks.lock().unwrap().clone();
        if let Some(hook) = hook {
            tokio::task::block_in_place(|| hook(&path));
        }
        if path.starts_with("/calendar/v3/")
            && seen.authorization.as_deref() == Some("Bearer stale")
        {
            return reply(401, json!({"error": {"status": "UNAUTHENTICATED"}}));
        }
        if path == "/revoke" {
            revoked.store(true, Ordering::SeqCst);
            return reply(200, json!({}));
        }
        if revoked.load(Ordering::SeqCst) {
            if path == "/token" {
                return reply(400, json!({"error": "invalid_grant"}));
            }
            if path.starts_with("/calendar/v3/") {
                return reply(401, json!({"error": {"status": "UNAUTHENTICATED"}}));
            }
        }
        if path == PRIMARY_WATCH && watch_down.load(Ordering::SeqCst)
            || path == STOP && stop_down.load(Ordering::SeqCst)
        {
            return reply(503, json!({}));
        }
        if path == PRIMARY && quiet.load(Ordering::SeqCst) {
            return reply(200, json!({"nextSyncToken": "sync-3", "items": []}));
        }
        if path == PRIMARY && cancelled.load(Ordering::SeqCst) {
            let items = json!([{"id": "e1", "status": "cancelled"}]);
            return reply(200, json!({"nextSyncToken": "sync-3", "items": items}));
        }
        answer(&base, seen)
    }
}

fn answer(base: &impl Fn(&Seen) -> Reply, seen: &Seen) -> Reply {
    match url_of(seen).path() {
        "/calendar/v3/users/me/calendarList" => reply(
            200,
            json!({"items": [
                {"id": EMAIL, "summary": "Mine", "timeZone": "Europe/Istanbul",
                    "backgroundColor": "#112233", "primary": true},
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
        PRIMARY_WATCH => reply(
            200,
            json!({"id": "watched", "resourceId": "res-mine", "expiration": "1800000000000"}),
        ),
        WORK_WATCH => reply(
            400,
            json!({"error": {"status": "INVALID_ARGUMENT",
                "errors": [{"reason": "pushNotSupportedForRequestedResource"}]}}),
        ),
        STOP => reply(200, json!({})),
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
    quiet: Arc<AtomicBool>,
    cancelled: Arc<AtomicBool>,
    watch_down: Arc<AtomicBool>,
    stop_down: Arc<AtomicBool>,
    /// The account's grant at Google, shared by the rigs of linked devices.
    revoked: Arc<AtomicBool>,
    /// What each pass reported changed.
    changes: Arc<Mutex<Vec<CalendarChange>>>,
}

impl Rig {
    async fn new() -> Self {
        Self::sharing_grant(Arc::new(AtomicBool::new(false))).await
    }

    /// A device whose Google account shares `revoked`'s grant with another rig's.
    async fn sharing_grant(revoked: Arc<AtomicBool>) -> Self {
        let hooks = Hooks::default();
        let quiet = Arc::new(AtomicBool::new(false));
        let cancelled = Arc::new(AtomicBool::new(false));
        let watch_down = Arc::new(AtomicBool::new(false));
        let stop_down = Arc::new(AtomicBool::new(false));
        let flags = (quiet.clone(), cancelled.clone(), watch_down.clone());
        let responder = responder(
            hooks.clone(),
            flags.0,
            flags.1,
            flags.2,
            stop_down.clone(),
            revoked.clone(),
        );
        let fake = Fake::new(None, responder).await;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        std::fs::create_dir_all(root.join("app")).unwrap();
        let config = AppConfig::load(root.join("app").join("memry-config.json"));
        let session = Session::new(VaultRegistry::new(Arc::new(config)));
        let accounts = Arc::new(GoogleAccounts::new(fake.auth.clone(), with_device_key()));
        let changes = Arc::new(Mutex::new(Vec::new()));
        let sink = changes.clone();
        let sync = GoogleSync::new(
            accounts.clone(),
            Arc::new(move |change| sink.lock().unwrap().push(change)),
        );
        Self {
            _dir: dir,
            root,
            session,
            fake,
            accounts,
            sync,
            hooks,
            quiet,
            cancelled,
            watch_down,
            stop_down,
            revoked,
            changes,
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
        writer.google_apply_pull(id, EMAIL.into(), "[]".into(), Some("refused".into()), utc())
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

/// Runs `hook` before each keychain delete of the account's tokens on this device.
fn on_forget(rig: &Rig, hook: impl Fn() + Send + Sync + 'static) {
    *rig.fake.secrets.2.lock().unwrap() = Some(Arc::new(move |account: &str| {
        if account.ends_with(EMAIL) {
            hook();
        }
    }));
}

/// Records whether the runner polled when the account's tokens were first deleted here.
fn polling_at_forget(rig: &Rig, runner: &Arc<GoogleRunner>) -> Arc<Mutex<Option<bool>>> {
    let seen = Arc::new(Mutex::new(None));
    let (record, runner) = (seen.clone(), runner.clone());
    on_forget(rig, move || {
        record
            .lock()
            .unwrap()
            .get_or_insert_with(|| runner.is_running());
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
    let at_forget = polling_at_forget(&rig, &runner);

    runner.sign_out().await;
    assert_eq!(*at_forget.lock().unwrap(), Some(false));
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
    let at_forget = polling_at_forget(&rig, &runner);

    assert_eq!(runner.disconnect(&open, None).await.unwrap(), 1);
    assert_eq!(*at_forget.lock().unwrap(), Some(false));
    assert_eq!(rig.fake.secret("refresh-token"), None);
}

/// #7458 review M1: a pass's token refresh is in flight at Google when Disconnect forgets the
/// tokens. Its answer is dropped, so the account stays disconnected here and no later pass
/// reaches Google.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_refresh_in_flight_during_a_disconnect_never_writes_the_tokens_back() {
    use memry_desktop::calendar_providers::provider_status::AccountConnection;
    let rig = Rig::new().await;
    let open = rig.connected().await;
    rig.fake
        .secrets
        .set_secret(SERVICE, &format!("access-token-{EMAIL}"), b"stale")
        .unwrap();
    let (arrived_tx, arrived) = mpsc::channel::<()>();
    let (release, released) = mpsc::channel::<()>();
    let (arrived_tx, released) = (Mutex::new(arrived_tx), Mutex::new(released));
    let once = AtomicBool::new(false);
    rig.hook(move |path| {
        if path == "/token" && !once.swap(true, Ordering::SeqCst) {
            arrived_tx.lock().unwrap().send(()).unwrap();
            released.lock().unwrap().recv().unwrap();
        }
    });
    let pass = tokio::spawn({
        let (sync, open) = (rig.sync.clone(), open.clone());
        async move { sync.sync_now(&open).await }
    });
    tokio::task::spawn_blocking(move || arrived.recv().unwrap())
        .await
        .unwrap();

    let runner = rig.runner(Duration::from_secs(3600));
    runner.disconnect(&open, Some(EMAIL)).await.unwrap();
    release.send(()).unwrap();
    let _ = pass.await.unwrap();

    assert_eq!(rig.fake.secret("refresh-token"), None);
    assert_eq!(rig.fake.secret("access-token"), None);
    let status = rig.accounts.status(&open).await.unwrap();
    assert_eq!(
        status.accounts[0].status,
        AccountConnection::ReconnectRequired
    );
    let asked = rig.fake.harness.seen().len();
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(
        rig.fake.harness.seen().len(),
        asked,
        "no pass reaches Google"
    );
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
        access_role: None,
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
    let once = AtomicBool::new(false);
    on_forget(&rig, move || {
        if !once.swap(true, Ordering::SeqCst) {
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

/// A runner polling the connected vault, past its first pass and waiting for its tick.
async fn idle_runner(rig: &Rig, open: &OpenVault) -> Arc<GoogleRunner> {
    let runner = rig.runner(Duration::from_secs(3600));
    runner.register();
    runner.start(open);
    eventually(|| rig.fake.seen(PRIMARY).len() == 1 && runner.is_idle()).await;
    runner
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_resume_triggers_one_pass() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let runner = idle_runner(&rig, &open).await;
    let (power, events) = tokio::sync::broadcast::channel(4);
    runner.listen(events);

    power.send(PowerEvent::Suspend).unwrap();
    power.send(PowerEvent::Resume).unwrap();
    eventually(|| rig.fake.seen(PRIMARY).len() == 2 && runner.is_idle()).await;
    // A second wake inside the 10 s cooldown (`TRIGGER_COOLDOWN_MS`) adds no pass.
    power.send(PowerEvent::Resume).unwrap();
    let later = Instant::now() + Duration::from_secs(5);
    assert_eq!(
        runner.trigger_at(Trigger::Resume, later),
        Triggered::Cooldown
    );
    assert_eq!(rig.fake.seen(PRIMARY).len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_focus_within_the_two_minute_cooldown_does_not_pass() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let runner = idle_runner(&rig, &open).await;
    let t0 = Instant::now();

    assert_eq!(runner.trigger_at(Trigger::Focus, t0), Triggered::Pass);
    eventually(|| rig.fake.seen(PRIMARY).len() == 2 && runner.is_idle()).await;
    let in_cooldown = t0 + Duration::from_secs(60);
    assert_eq!(
        runner.trigger_at(Trigger::Focus, in_cooldown),
        Triggered::Cooldown
    );
    // A wake past its own 10 s cooldown still passes: the focus above added nothing.
    assert_eq!(
        runner.trigger_at(Trigger::Resume, in_cooldown),
        Triggered::Pass
    );
    eventually(|| rig.fake.seen(PRIMARY).len() == 3 && runner.is_idle()).await;
    assert_eq!(
        runner.trigger_at(Trigger::Focus, in_cooldown + Duration::from_secs(121)),
        Triggered::Pass
    );
    eventually(|| rig.fake.seen(PRIMARY).len() == 4).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_trigger_during_a_pass_coalesces_into_it() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let runner = idle_runner(&rig, &open).await;
    let (arrived_tx, arrived) = mpsc::channel::<()>();
    let (release, released) = mpsc::channel::<()>();
    let (arrived_tx, released) = (Mutex::new(arrived_tx), Mutex::new(released));
    rig.hook(move |path| {
        if path == PRIMARY {
            arrived_tx.lock().unwrap().send(()).unwrap();
            released.lock().unwrap().recv().unwrap();
        }
    });
    let t0 = Instant::now();
    assert_eq!(runner.trigger_at(Trigger::Resume, t0), Triggered::Pass);
    tokio::task::spawn_blocking(move || arrived.recv().unwrap())
        .await
        .unwrap();

    let busy = t0 + Duration::from_secs(11);
    assert_eq!(runner.trigger_at(Trigger::Resume, busy), Triggered::Busy);
    *rig.hooks.lock().unwrap() = None;
    release.send(()).unwrap();
    eventually(|| runner.is_idle()).await;
    assert_eq!(
        rig.fake.seen(PRIMARY).len(),
        2,
        "no pass after the busy one"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn no_trigger_passes_after_sign_out_or_for_a_closed_vault() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let runner = idle_runner(&rig, &open).await;
    runner.sign_out().await;
    eventually(|| !runner.is_running()).await;
    assert_eq!(runner.trigger(Trigger::Resume), Triggered::NotPolling);

    drop(open);
    let open = rig.connected().await;
    runner.start(&open);
    eventually(|| runner.is_idle()).await;
    let session = rig.session.clone();
    drop(open);
    tokio::task::spawn_blocking(move || session.close())
        .await
        .unwrap();
    assert_eq!(
        runner.trigger_at(Trigger::Focus, Instant::now() + Duration::from_secs(600)),
        Triggered::NotPolling
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pass_reports_a_calendar_only_when_it_changed_rows() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let mine = calendar_source(&open, "Mine");

    rig.sync.sync_now(&open).await.unwrap();
    let source = vec![CalendarChange::Source(mine.id.clone())];
    assert_eq!(*rig.changes.lock().unwrap(), source);

    rig.quiet.store(true, Ordering::SeqCst);
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(
        *rig.changes.lock().unwrap(),
        source,
        "an answer with no events changes no row"
    );
}

/// A Memry event bound to Google's `e1` on the primary calendar.
async fn bound_event(open: &OpenVault) -> (Arc<VaultCalendar>, String) {
    let calendar = open.vault.calendar(with_device_key()).unwrap();
    let writer = calendar.clone();
    let bound = tokio::task::spawn_blocking(move || {
        let created = writer
            .create_event(CalendarEventDraft {
                title: "Old title".into(),
                description: None,
                location: None,
                start_at: "2026-01-05T06:00:00.000Z".into(),
                end_at: Some("2026-01-05T06:30:00.000Z".into()),
                timezone: "UTC".into(),
                is_all_day: false,
                target_calendar_id: None,
                color: None,
                reminders_json: None,
            })
            .unwrap();
        // The stamp the create was queued with: the push landed and the item left the queue.
        let queued_at = writer.push_queue().unwrap()[0].queued_at;
        writer
            .push_done(
                "event".into(),
                created.id.clone(),
                queued_at,
                "google".into(),
                EMAIL.into(),
                "e1".into(),
                None,
                None,
                utc(),
            )
            .unwrap();
        created.id
    })
    .await
    .unwrap();
    (calendar, bound)
}

/// `write-engine.ts` `applyGoogleCalendarWriteback`: a Google edit written onto a bound Memry
/// event names that event (`calendar_event`), so a canvas card showing it refreshes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pass_that_writes_onto_a_bound_event_reports_the_event() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let mine = calendar_source(&open, "Mine");
    let (calendar, bound) = bound_event(&open).await;

    rig.sync.sync_now(&open).await.unwrap();
    let event = calendar.event(bound.clone()).unwrap().unwrap();
    assert_eq!(event.title, "Standup", "the Google edit was written back");
    assert_eq!(
        *rig.changes.lock().unwrap(),
        vec![
            CalendarChange::Event(bound),
            CalendarChange::Source(mine.id.clone())
        ]
    );
}

/// `write-engine.ts` `applyProviderDelete`: a Google delete of a bound Memry event deletes it
/// and names it (`calendar_event`), so a canvas card showing it turns dangling.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pass_that_deletes_a_bound_event_reports_the_event() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let mine = calendar_source(&open, "Mine");
    let (calendar, bound) = bound_event(&open).await;

    rig.cancelled.store(true, Ordering::SeqCst);
    rig.sync.sync_now(&open).await.unwrap();
    assert!(
        calendar.event(bound.clone()).unwrap().is_none(),
        "the Google delete deleted the Memry event"
    );
    assert_eq!(
        *rig.changes.lock().unwrap(),
        vec![
            CalendarChange::Event(bound),
            CalendarChange::Source(mine.id.clone())
        ]
    );
}

/// A Memry event on the primary calendar, queued for its push.
fn queued_event(open: &OpenVault) {
    open.vault
        .calendar(with_device_key())
        .unwrap()
        .create_event(CalendarEventDraft {
            title: "Plan".into(),
            description: None,
            location: None,
            start_at: "2026-01-05T06:00:00.000Z".into(),
            end_at: Some("2026-01-05T06:30:00.000Z".into()),
            timezone: "UTC".into(),
            is_all_day: false,
            target_calendar_id: Some(EMAIL.into()),
            color: None,
            reminders_json: None,
        })
        .unwrap();
}

fn sent(rig: &Rig, method: &str) -> usize {
    rig.fake
        .seen(PRIMARY)
        .iter()
        .filter(|s| s.method == method)
        .count()
}

fn listed_calendars(rig: &Rig) -> usize {
    rig.fake.seen("/calendar/v3/users/me/calendarList").len()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_local_change_is_pushed_at_once_with_no_list_and_no_pull() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let runner = idle_runner(&rig, &open).await;
    let (pulls, lists) = (sent(&rig, "GET"), listed_calendars(&rig));
    queued_event(&open);

    assert_eq!(runner.push_soon(), Triggered::Pass);
    eventually(|| sent(&rig, "POST") == 1 && runner.is_idle()).await;
    assert_eq!(sent(&rig, "GET"), pulls, "the push pulls nothing");
    assert_eq!(listed_calendars(&rig), lists, "the push lists no calendar");
    // No cooldown: the next local change is pushed at once too.
    assert_eq!(runner.push_soon(), Triggered::Pass);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_local_change_during_a_pass_is_pushed_right_after_it() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let runner = idle_runner(&rig, &open).await;
    let (arrived_tx, arrived) = mpsc::channel::<()>();
    let (release, released) = mpsc::channel::<()>();
    let (arrived_tx, released) = (Mutex::new(arrived_tx), Mutex::new(released));
    rig.hook(move |path| {
        if path == PRIMARY {
            arrived_tx.lock().unwrap().send(()).unwrap();
            released.lock().unwrap().recv().unwrap();
        }
    });
    assert_eq!(
        runner.trigger_at(Trigger::Resume, Instant::now()),
        Triggered::Pass
    );
    tokio::task::spawn_blocking(move || arrived.recv().unwrap())
        .await
        .unwrap();

    // The pass already drained its queue: this change is the push owed after it.
    queued_event(&open);
    assert_eq!(runner.push_soon(), Triggered::Busy);
    assert_eq!(runner.push_soon(), Triggered::Busy);
    *rig.hooks.lock().unwrap() = None;
    release.send(()).unwrap();
    eventually(|| sent(&rig, "POST") == 1 && runner.is_idle()).await;
    assert_eq!(
        sent(&rig, "GET"),
        2,
        "one push after the pass, no second pull"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_google_connected_here_a_local_change_schedules_nothing() {
    let rig = Rig::new().await;
    let open = rig.open("vault").await;
    let runner = rig.runner(Duration::from_secs(3600));
    runner.start(&open);
    eventually(|| !runner.is_running()).await;
    queued_event(&open);

    assert_eq!(runner.push_soon(), Triggered::NotPolling);
    assert!(rig.fake.harness.seen().is_empty(), "no request to Google");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn steady_local_changes_never_hold_back_the_periodic_pull() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    // Scaled down: a write every 100 ms against a 400 ms tick, as inbox writes every minute
    // against the 5 min `RUN_INTERVAL_MS`.
    let runner = rig.runner(Duration::from_millis(400));
    runner.register();
    runner.start(&open);
    eventually(|| rig.fake.seen(PRIMARY).len() == 1 && runner.is_idle()).await;

    let mut pushes = 0;
    while rig.fake.seen(PRIMARY).len() < 3 && pushes < 400 {
        runner.push_soon();
        pushes += 1;
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(
        rig.fake.seen(PRIMARY).len() >= 3,
        "{pushes} local changes held back every periodic pull"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_manual_pass_asked_during_a_push_runs_after_it() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let runner = idle_runner(&rig, &open).await;
    let (pulls, lists) = (sent(&rig, "GET"), listed_calendars(&rig));
    let (arrived_tx, arrived) = mpsc::channel::<()>();
    let (release, released) = mpsc::channel::<()>();
    let (arrived_tx, released) = (Mutex::new(arrived_tx), Mutex::new(released));
    rig.hook(move |path| {
        if path == PRIMARY {
            arrived_tx.lock().unwrap().send(()).unwrap();
            released.lock().unwrap().recv().unwrap();
        }
    });
    queued_event(&open);
    assert_eq!(runner.push_soon(), Triggered::Pass);
    tokio::task::spawn_blocking(move || arrived.recv().unwrap())
        .await
        .unwrap();

    // `refreshGoogle` calls the pass directly, as the Sync now button does.
    let (sync, manual_open) = (rig.sync.clone(), open.clone());
    let manual = tokio::spawn(async move { sync.sync_now(&manual_open).await });
    tokio::time::sleep(Duration::from_millis(200)).await;
    *rig.hooks.lock().unwrap() = None;
    release.send(()).unwrap();
    manual.await.unwrap().unwrap();

    assert_eq!(listed_calendars(&rig), lists + 1, "the manual pass listed");
    assert_eq!(sent(&rig, "GET"), pulls + 1, "the manual pass pulled");
}

/// Retry now on a calendar in error (`retryGoogleSource`, `sync-service.ts`
/// `syncGoogleCalendarSource`): that calendar's pull alone, with no calendar list and no other
/// calendar, which clears its error and reports it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_retry_pulls_one_calendar_in_error_and_clears_it() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let mine = calendar_source(&open, "Mine");
    let calendar = open.vault.calendar(with_device_key()).unwrap();
    let (writer, id) = (calendar.clone(), mine.id.clone());
    tokio::task::spawn_blocking(move || writer.provider_source_failed(id, "offline"))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(calendar_source(&open, "Mine").sync_status, "error");
    let listed = rig.fake.seen("/calendar/v3/users/me/calendarList").len();
    rig.quiet.store(true, Ordering::SeqCst);

    rig.sync.retry_source(&open, &mine.id).await.unwrap();
    let mine = calendar_source(&open, "Mine");
    assert_eq!(mine.sync_status, "ok");
    assert_eq!(mine.last_error, None);
    assert_eq!(mine.sync_cursor.as_deref(), Some("sync-3"));
    assert_eq!(rig.fake.seen(PRIMARY).len(), 1);
    assert_eq!(
        rig.fake.seen("/calendar/v3/users/me/calendarList").len(),
        listed,
        "a retry lists no calendars"
    );
    assert!(rig.fake.seen(WORK).is_empty());
    assert_eq!(
        *rig.changes.lock().unwrap(),
        vec![CalendarChange::Source(mine.id.clone())],
        "a retry reports the calendar even when its answer listed no events"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_retry_marks_the_calendar_and_answers_the_failure() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let work = calendar_source(&open, "Work");

    assert!(rig.sync.retry_source(&open, &work.id).await.is_err());
    let work = calendar_source(&open, "Work");
    assert_eq!(work.sync_status, "error");
    assert!(work.last_error.is_some());
    assert_eq!(rig.fake.seen(WORK).len(), 1);
    assert!(rig.fake.seen(PRIMARY).is_empty());
    assert_eq!(
        *rig.changes.lock().unwrap(),
        vec![CalendarChange::Source(work.id.clone())]
    );
}

/// Retry now on a calendar turned off while in error (`syncGoogleCalendarSourceInner`, whose
/// `rereadSyncableSource` drops only a calendar turned off during the pull): it is pulled, its
/// error cleared and its events mirrored, while a pass still skips it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_retry_pulls_a_calendar_turned_off_in_error_and_clears_it() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let mine = calendar_source(&open, "Mine");
    let calendar = open.vault.calendar(with_device_key()).unwrap();
    let (writer, id) = (calendar.clone(), mine.id.clone());
    tokio::task::spawn_blocking(move || {
        writer.provider_source_failed(id.clone(), "offline")?;
        writer.set_source_selected(id, false)
    })
    .await
    .unwrap()
    .unwrap();
    let off = calendar_source(&open, "Mine");
    assert_eq!(
        (off.sync_status.as_str(), off.is_selected),
        ("error", false)
    );

    rig.sync.retry_source(&open, &mine.id).await.unwrap();
    let mine = calendar_source(&open, "Mine");
    assert_eq!(mine.sync_status, "ok");
    assert_eq!(mine.last_error, None);
    assert_eq!(mine.sync_cursor.as_deref(), Some("sync-2"));
    assert!(!mine.is_selected, "a retry leaves the calendar off");
    assert!(mirrored(&open, &mine, "e1"));
    assert_eq!(rig.fake.seen(PRIMARY).len(), 1);

    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(
        rig.fake.seen(PRIMARY).len(),
        1,
        "a pass still skips a calendar turned off"
    );
}

/// A calendar removed before the Retry reads it (`syncGoogleCalendarSourceInner` throws
/// `Calendar source not found: <id>`): a failure, and nothing is asked of Google.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_retry_of_a_calendar_gone_answers_not_found() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let gone = "calendar_source:gone";

    let error = rig.sync.retry_source(&open, gone).await.unwrap_err();
    assert_eq!(
        error.to_string(),
        format!("Calendar source not found: {gone}")
    );
    assert!(rig.fake.seen(PRIMARY).is_empty());
    assert!(rig.changes.lock().unwrap().is_empty());
}

#[path = "calendar_google_sync/arrival.rs"]
mod arrival;
#[path = "calendar_google_sync/push_hint.rs"]
mod push_hint;

mod push_channels {
    //! The pass keeps a push channel on each calendar it pulls (`google-channel-manager.ts`,
    //! `push-runtime.ts`): registered on the sync server, watched at Google, its resource id
    //! sent back; refused calendars are kept off, a channel near its end is replaced, one whose
    //! calendar left the pass stops, and a runner stop stops them all. Signed out, none starts.

    use memry_core::api::errors::TransportError;
    use memry_core::seams::transport::{
        HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
    };
    use memry_desktop::calendar_providers::google::channels::{
        ChannelServer, GoogleChannels, MemrySession, PUSH_UNSUPPORTED_KEY, ROTATION_MARGIN, TTL,
    };

    use super::*;
    use crate::caldav_server::{Harness, serve_for};
    use crate::on_warning::logged;

    const WEBHOOK: &str = "https://sync.example/webhooks/google-calendar";

    struct Signed(Option<&'static str>);

    #[async_trait::async_trait]
    impl MemrySession for Signed {
        async fn access_token(&self) -> Option<String> {
            self.0.map(str::to_owned)
        }
    }

    async fn sync_server() -> Harness {
        sync_server_with(|_| None).await
    }

    /// `answer` first; else 201 to a POST and 200 to the rest.
    async fn sync_server_with(
        answer: impl Fn(&Seen) -> Option<Reply> + Send + Sync + 'static,
    ) -> Harness {
        serve_for(&["sync.example"], move |seen: &Seen| {
            answer(seen).unwrap_or_else(|| match seen.method.as_str() {
                "POST" => reply(201, json!({})),
                _ => reply(200, json!({})),
            })
        })
        .await
    }

    fn watched_id(rig: &Rig, n: usize) -> String {
        body(&rig.fake.seen(PRIMARY_WATCH)[n])["id"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    /// The pinned transport's part the channels use: one request to the fake sync server, its
    /// status back. The app's transport serves only memry hosts, so the test relays instead.
    struct Relay(reqwest::Client);

    #[async_trait::async_trait]
    impl Transport for Relay {
        async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
            let method = reqwest::Method::from_bytes(request.method.as_bytes()).unwrap();
            let mut wire = self.0.request(method, &request.url);
            for (name, value) in &request.headers {
                wire = wire.header(name, value);
            }
            if let Some(body) = request.body {
                wire = wire.body(body);
            }
            let response = wire.send().await.map_err(|error| TransportError::Failed {
                what: error.to_string(),
            })?;
            Ok(HttpResponse {
                status: response.status().as_u16(),
                headers: Default::default(),
                body: response.bytes().await.unwrap_or_default().to_vec(),
            })
        }

        fn open_socket(
            &self,
            _: SocketRequest,
            _: Arc<dyn SocketListener>,
        ) -> Result<Arc<dyn SocketHandle>, TransportError> {
            unreachable!("the channels open no socket")
        }
    }

    fn channels(server: &Harness, signed: Signed, ttl: Duration) -> GoogleChannels {
        let relay = Arc::new(Relay(server.builder().build().unwrap()));
        let server = ChannelServer::new(relay, "https://sync.example", Arc::new(signed));
        GoogleChannels::with_ttl(server, WEBHOOK.into(), ttl, ROTATION_MARGIN)
    }

    fn body(seen: &Seen) -> Value {
        serde_json::from_str(&seen.body).unwrap()
    }

    /// The sync server's requests as `METHOD path`.
    fn calls(server: &Harness) -> Vec<String> {
        server
            .seen()
            .iter()
            .map(|s| format!("{} {}", s.method, url_of(s).path()))
            .collect()
    }

    async fn select(open: &OpenVault, title: &str, on: bool) {
        let (calendar, id) = (
            open.vault.calendar(with_device_key()).unwrap(),
            calendar_source(open, title).id,
        );
        tokio::task::spawn_blocking(move || calendar.set_source_selected(id, on))
            .await
            .unwrap()
            .unwrap();
    }

    fn unsupported(open: &OpenVault) -> Option<Value> {
        let settings = open.vault.app_settings(with_device_key()).unwrap();
        settings.get_local(PUSH_UNSUPPORTED_KEY).unwrap().value
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_pass_registers_and_watches_each_pulled_calendar_once() {
        let rig = Rig::new().await;
        let open = rig.connected().await;
        select(&open, "Work", true).await;
        let server = sync_server().await;
        rig.sync
            .enable_push(channels(&server, Signed(Some("memry-session")), TTL));

        let _ = rig.sync.sync_now(&open).await;
        rig.sync.push_settled().await;
        let (mine, work) = (
            calendar_source(&open, "Mine"),
            calendar_source(&open, "Work"),
        );
        let watched = rig.fake.seen(PRIMARY_WATCH);
        assert_eq!(watched.len(), 1);
        let watch = body(&watched[0]);
        let registered = server.seen();
        let posted: Vec<Value> = registered
            .iter()
            .filter(|s| s.method == "POST")
            .map(body)
            .collect();
        let mine_post = posted
            .iter()
            .find(|p| p["sourceId"] == mine.id.as_str())
            .unwrap();
        assert_eq!(mine_post["channelId"], watch["id"]);
        assert_eq!(mine_post["token"], watch["token"]);
        let token = watch["token"].as_str().unwrap();
        assert!(token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_eq!(watch["address"], WEBHOOK);
        assert_eq!(watch["type"], "web_hook");
        let now = i64::try_from(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_secs(),
        )
        .unwrap();
        let expires = mine_post["expiresAt"].as_i64().unwrap();
        assert!((now + 604_800 - 60..=now + 604_800).contains(&expires));
        assert!(
            registered
                .iter()
                .all(|s| s.authorization.as_deref() == Some("Bearer memry-session"))
        );
        let channel = watch["id"].as_str().unwrap().to_owned();
        let patch = registered
            .iter()
            .find(|s| s.method == "PATCH")
            .expect("the resource id goes to the server");
        assert_eq!(
            url_of(patch).path(),
            format!("/calendar/channels/{channel}")
        );
        assert_eq!(body(patch), json!({"resourceId": "res-mine"}));

        // Google refuses the work calendar: its server row goes and it is never asked again.
        assert_eq!(rig.fake.seen(WORK_WATCH).len(), 1);
        let work_post = posted
            .iter()
            .find(|p| p["sourceId"] == work.id.as_str())
            .unwrap();
        let work_channel = work_post["channelId"].as_str().unwrap();
        assert!(calls(&server).contains(&format!("DELETE /calendar/channels/{work_channel}")));
        assert_eq!(unsupported(&open), Some(json!([work.id])));

        let before = server.seen().len();
        let _ = rig.sync.sync_now(&open).await;
        rig.sync.push_settled().await;
        assert_eq!(server.seen().len(), before, "a live channel is kept");
        assert_eq!(rig.fake.seen(PRIMARY_WATCH).len(), 1);
        assert_eq!(rig.fake.seen(WORK_WATCH).len(), 1);

        // Deselected, the calendar's channel stops at Google and on the server.
        select(&open, "Mine", false).await;
        let _ = rig.sync.sync_now(&open).await;
        rig.sync.push_settled().await;
        let stopped = rig.fake.seen(STOP);
        assert_eq!(stopped.len(), 1);
        assert_eq!(
            body(&stopped[0]),
            json!({"id": channel, "resourceId": "res-mine"})
        );
        assert!(calls(&server).contains(&format!("DELETE /calendar/channels/{channel}")));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_channel_near_its_end_is_replaced_and_a_runner_stop_stops_it() {
        let rig = Rig::new().await;
        let open = rig.connected().await;
        let server = sync_server().await;
        // A lifetime no longer than the margin: the next pass rotates.
        rig.sync.enable_push(channels(
            &server,
            Signed(Some("memry-session")),
            ROTATION_MARGIN,
        ));
        let runner = idle_runner(&rig, &open).await;
        eventually(|| rig.fake.seen(PRIMARY_WATCH).len() == 1).await;
        let first = body(&rig.fake.seen(PRIMARY_WATCH)[0])["id"].clone();

        assert_eq!(runner.trigger(Trigger::Resume), Triggered::Pass);
        eventually(|| rig.fake.seen(PRIMARY_WATCH).len() == 2 && runner.is_idle()).await;
        let stopped = rig.fake.seen(STOP);
        assert_eq!(stopped.len(), 1);
        assert_eq!(body(&stopped[0])["id"], first);
        assert!(calls(&server).contains(&format!(
            "DELETE /calendar/channels/{}",
            first.as_str().unwrap()
        )));
        let second = body(&rig.fake.seen(PRIMARY_WATCH)[1])["id"].clone();
        assert_ne!(first, second);

        assert!(runner.stop(Duration::from_secs(5)));
        eventually(|| rig.fake.seen(STOP).len() == 2).await;
        assert_eq!(body(&rig.fake.seen(STOP)[1])["id"], second);
        let delete = format!("DELETE /calendar/channels/{}", second.as_str().unwrap());
        eventually(|| calls(&server).contains(&delete)).await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn signed_out_of_memry_no_channel_starts() {
        let rig = Rig::new().await;
        let open = rig.connected().await;
        let server = sync_server().await;
        rig.sync.enable_push(channels(&server, Signed(None), TTL));

        rig.sync.sync_now(&open).await.unwrap();
        rig.sync.push_settled().await;
        assert!(rig.fake.seen(PRIMARY_WATCH).is_empty());
        assert!(server.seen().is_empty());
    }

    /// A Memry session that a sign-in brings while the runner polls.
    struct SignsIn(Arc<AtomicBool>);

    #[async_trait::async_trait]
    impl MemrySession for SignsIn {
        async fn access_token(&self) -> Option<String> {
            self.0
                .load(Ordering::SeqCst)
                .then(|| "memry-session".to_owned())
        }
    }

    /// A sign-in that is not a device link (#7393, `device-registration.ts:272`): the runner
    /// polling signed out registers its channels now, not at the next tick; one that ended
    /// starts again.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_sign_in_registers_the_channels_at_once() {
        let rig = Rig::new().await;
        let open = rig.connected().await;
        let server = sync_server().await;
        let signed = Arc::new(AtomicBool::new(false));
        let relay = Arc::new(Relay(server.builder().build().unwrap()));
        let session = Arc::new(SignsIn(signed.clone()));
        let channel_server = ChannelServer::new(relay, "https://sync.example", session);
        rig.sync
            .enable_push(GoogleChannels::new(channel_server, WEBHOOK.into()));
        let runner = idle_runner(&rig, &open).await;
        rig.sync.push_settled().await;
        assert!(rig.fake.seen(PRIMARY_WATCH).is_empty(), "signed out");

        signed.store(true, Ordering::SeqCst);
        runner.signed_in();
        eventually(|| rig.fake.seen(PRIMARY_WATCH).len() == 1).await;
        eventually(|| calls(&server).iter().any(|c| c.starts_with("PATCH"))).await;

        // No task polls: the sign-in starts one, whose first pass reaches Google.
        assert!(runner.stop(Duration::from_secs(5)));
        let pulls = rig.fake.seen(PRIMARY).len();
        runner.signed_in();
        eventually(|| rig.fake.seen(PRIMARY).len() == pulls + 1 && runner.is_idle()).await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_pass_returns_before_its_channel_registers_and_a_stop_still_catches_it() {
        let rig = Rig::new().await;
        let open = rig.connected().await;
        let gate = Arc::new(tokio::sync::Notify::new());
        let held = gate.clone();
        let server = sync_server_with(move |seen| {
            (seen.method == "POST").then(|| Reply::Gated {
                gate: held.clone(),
                then: Box::new(reply(201, json!({}))),
            })
        })
        .await;
        rig.sync
            .enable_push(channels(&server, Signed(Some("memry-session")), TTL));

        rig.sync.sync_now(&open).await.unwrap();
        eventually(|| calls(&server) == ["POST /calendar/channels"]).await;
        rig.sync.push_now(&open).await.unwrap();
        let runner = rig.runner(Duration::from_secs(3600));
        assert!(runner.stop(Duration::from_secs(5)));
        gate.notify_one();
        rig.sync.push_settled().await;

        // The runner's stop runs behind it (`stop_push_soon`): the check stops the channel when
        // the stop came first, and the stop takes it when the check kept it first.
        let channel = watched_id(&rig, 0);
        let delete = format!("DELETE /calendar/channels/{channel}");
        eventually(|| calls(&server).contains(&delete)).await;
        let stopped = rig.fake.seen(STOP);
        assert_eq!(stopped.len(), 1, "registered after the stop, stopped once");
        assert_eq!(body(&stopped[0])["id"], channel.as_str());
    }

    /// A rig connected with a live push channel on its primary calendar; returns the channel.
    async fn watching(rig: &Rig, server: &Harness) -> (OpenVault, String) {
        let open = rig.connected().await;
        rig.sync
            .enable_push(channels(server, Signed(Some("memry-session")), TTL));
        rig.sync.sync_now(&open).await.unwrap();
        rig.sync.push_settled().await;
        (open, watched_id(rig, 0))
    }

    // An admitted pass starts with a blocking device-key read; a pass queued behind
    // disconnect starts no work. Isolate just that first poll. Hold the worker until
    // the poll returns, then join it before inspecting the flag, even on a slow host.
    fn first_poll<F: Future>(pass: std::pin::Pin<&mut F>) -> (std::task::Poll<F::Output>, bool) {
        use std::task::{Context, Waker};

        tokio::task::block_in_place(|| {
            let started = Arc::new(Mutex::new(false));
            let worker = started.clone();
            let runtime = tokio::runtime::Builder::new_current_thread()
                .on_thread_start(move || *worker.lock().unwrap() = true)
                .build()
                .unwrap();
            let held = started.lock().unwrap();
            let entered = runtime.enter();
            let result = pass.poll(&mut Context::from_waker(Waker::noop()));
            drop(entered);
            drop(held);
            drop(runtime);
            (result, *started.lock().unwrap())
        })
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn sync_now_during_disconnect_cannot_replace_the_stopped_watch() {
        let rig = Rig::new().await;
        let server = sync_server().await;
        let open = rig.connected().await;
        rig.sync
            .enable_push(channels(&server, Signed(Some("memry-session")), TTL));
        // Control: never mistake an ordinary pass's first pending I/O for serialization.
        let initial = rig.sync.sync_now(&open);
        tokio::pin!(initial);
        let (result, started) = first_poll(initial.as_mut());
        assert!(result.is_pending() && started, "expected calendar work");
        initial.await.unwrap();
        rig.sync.push_settled().await;
        let channel = watched_id(&rig, 0);
        let calendar = open.vault.calendar(with_device_key()).unwrap();
        let account = calendar
            .sources()
            .unwrap()
            .into_iter()
            .find(|s| s.provider == "google" && s.kind == "account")
            .unwrap();

        // Pause the first delete while both tokens are still readable (#7482).
        let (entered, deleting) = tokio::sync::oneshot::channel();
        let (release, wait) = mpsc::channel::<()>();
        let first = Mutex::new(Some((entered, wait)));
        on_forget(&rig, move || {
            let gate = first.lock().unwrap().take();
            if let Some((entered, wait)) = gate
                && entered.send(()).is_ok()
            {
                // Dropping the sole sender also releases deletion on panic or cancellation.
                let _ = wait.recv();
            }
        });
        let runner = rig.runner(Duration::from_secs(3600));
        let disconnect = runner.disconnect(&open, Some(EMAIL));
        tokio::pin!(disconnect);
        let mine = tokio::time::timeout(Duration::from_secs(30), async {
            tokio::select! {
                reached = deleting => reached.unwrap(),
                result = &mut disconnect => panic!("disconnect skipped credential deletion: {result:?}"),
            }
            let pass = rig.sync.sync_now(&open);
            tokio::pin!(pass);
            let (result, started) = first_poll(pass.as_mut());
            let queued = result.is_pending() && !started;
            if let std::task::Poll::Ready(done) = result {
                done.unwrap();
            } else if started {
                pass.as_mut().await.unwrap();
            }
            rig.sync.push_settled().await;
            // A pull can update the calendar's sync time and cursor metadata. Disconnect cannot.
            let mine = calendar_source(&open, "Mine");
            drop(release);
            assert_eq!(disconnect.await.unwrap(), 1);
            if queued {
                pass.await.unwrap();
            }
            rig.sync.push_settled().await;
            mine
        })
        .await
        .expect("calendar pass and disconnect did not settle");

        assert_eq!(
            rig.fake.seen(PRIMARY_WATCH).len(),
            1,
            "no replacement watch"
        );
        let stopped = rig.fake.seen(STOP);
        assert_eq!(stopped.len(), 1);
        assert_eq!(
            body(&stopped[0]),
            json!({"id": channel, "resourceId": "res-mine"})
        );
        assert_eq!(
            calls(&server),
            [
                "POST /calendar/channels".to_owned(),
                format!("PATCH /calendar/channels/{channel}"),
                format!("DELETE /calendar/channels/{channel}"),
            ]
        );
        assert_eq!(rig.fake.secret("access-token"), None);
        assert_eq!(rig.fake.secret("refresh-token"), None);
        assert!(rig.fake.seen("/revoke").is_empty());
        assert!(calendar.sources().unwrap().contains(&account));
        assert_eq!(calendar_source(&open, "Mine"), mine);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn another_vault_cannot_rewatch_the_same_google_account_during_disconnect() {
        cross_vault_disconnect(Some(EMAIL)).await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn another_vault_cannot_rewatch_the_same_google_account_during_disconnect_all() {
        cross_vault_disconnect(None).await;
    }

    async fn cross_vault_disconnect(account: Option<&str>) {
        let rig = Rig::new().await;
        let server = sync_server().await;
        let other = rig.open("other").await;
        let opened = Opened::default();
        rig.accounts
            .connect(&rig.session, &other, &*browser(&opened, Some("code=c")))
            .await
            .unwrap();
        drop(other);
        let open = rig.connected().await;
        rig.sync
            .enable_push(channels(&server, Signed(Some("memry-session")), TTL));
        // Control: never mistake an ordinary pass's first pending I/O for serialization.
        let initial = rig.sync.sync_now(&open);
        tokio::pin!(initial);
        let (result, started) = first_poll(initial.as_mut());
        assert!(result.is_pending() && started, "expected calendar work");
        initial.await.unwrap();
        rig.sync.push_settled().await;
        let channel = watched_id(&rig, 0);

        // Switch vaults after the watch stops but before the shared device tokens go.
        let (entered, deleting) = tokio::sync::oneshot::channel();
        let (release, wait) = mpsc::channel::<()>();
        let first = Mutex::new(Some((entered, wait)));
        on_forget(&rig, move || {
            let gate = first.lock().unwrap().take();
            if let Some((entered, wait)) = gate
                && entered.send(()).is_ok()
            {
                let _ = wait.recv();
            }
        });
        let runner = rig.runner(Duration::from_secs(3600));
        let disconnect = runner.disconnect(&open, account);
        tokio::pin!(disconnect);
        tokio::time::timeout(Duration::from_secs(30), async {
            tokio::select! {
                reached = deleting => reached.unwrap(),
                result = &mut disconnect => panic!("skipped credential deletion: {result:?}"),
            }
            let other = rig.open("other").await;
            assert_ne!(other.vault_id, open.vault_id);
            assert!(calendar_source(&other, "Mine").is_selected);
            assert!(rig.sync.connected(&other).await.unwrap());
            let pass = rig.sync.sync_now(&other);
            tokio::pin!(pass);
            let (result, started) = first_poll(pass.as_mut());
            let queued = result.is_pending() && !started;
            if let std::task::Poll::Ready(done) = result {
                done.unwrap();
            } else if started {
                pass.as_mut().await.unwrap();
            }
            rig.sync.push_settled().await;
            drop(release);
            assert_eq!(disconnect.await.unwrap(), 1);
            if queued {
                pass.await.unwrap();
            }
            rig.sync.push_settled().await;
            assert!(!rig.sync.connected(&other).await.unwrap());
        })
        .await
        .expect("cross-vault pass and disconnect did not settle");

        assert_eq!(rig.fake.seen(PRIMARY_WATCH).len(), 1, "cross-vault rewatch");
        assert_eq!(rig.fake.seen(STOP).len(), 1);
        assert_eq!(
            calls(&server),
            [
                "POST /calendar/channels".to_owned(),
                format!("PATCH /calendar/channels/{channel}"),
                format!("DELETE /calendar/channels/{channel}"),
            ]
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn failed_account_listing_cannot_take_the_watch_from_a_concurrent_disconnect() {
        use memry_desktop::calendar_providers::google_accounts::GoogleAccountError;

        let rig = Rig::new().await;
        let server = Arc::new(sync_server().await);
        let (open, channel) = watching(&rig, &server).await;
        // Only disconnect-all lists sources. Make the temporary account row unreadable
        // as a String; a disconnect with the explicit account id can still proceed.
        let changed = open
            .vault
            .db_handle()
            .call_blocking(|conn| {
                Ok(conn
                    .execute(
                        "UPDATE calendar_sources SET title = x'ff' WHERE kind = 'account' AND account_id = ?1",
                        [EMAIL],
                    )
                    .unwrap())
            })
            .unwrap();
        assert_eq!(changed, 1);

        let stopped = Arc::new(tokio::sync::Notify::new());
        let entered = stopped.clone();
        let (release, wait) = mpsc::channel::<()>();
        let wait = Mutex::new(wait);
        rig.hook(move |path| {
            if path == STOP {
                entered.notify_one();
                let _ = wait.lock().unwrap().recv();
            }
        });
        let delete = format!("DELETE /calendar/channels/{channel}");
        let before_delete = Arc::new(AtomicBool::new(false));
        let early = before_delete.clone();
        let log = server.clone();
        let expected = delete.clone();
        on_forget(&rig, move || {
            if !calls(&log).contains(&expected) {
                early.store(true, Ordering::SeqCst);
            }
        });

        let runner = rig.runner(Duration::from_secs(3600));
        tokio::time::timeout(Duration::from_secs(30), async {
            let all = runner.disconnect(&open, None);
            tokio::pin!(all);
            let single = runner.disconnect(&open, Some(EMAIL));
            let (failed, count, took_watch) = tokio::select! {
                failed = &mut all => {
                    assert!(rig.fake.seen(STOP).is_empty());
                    assert!(!calls(&server).contains(&delete));
                    assert!(rig.fake.secret("refresh-token").is_some());
                    drop(release);
                    (failed, single.await, false)
                }
                () = stopped.notified() => {
                    // Start the competing request, but release Google on the same
                    // poll even if the single disconnect queues behind the first.
                    let (count, failed) = tokio::join!(biased; single, async {
                        drop(release);
                        all.await
                    });
                    (failed, count, true)
                }
            };
            assert!(matches!(failed, Err(GoogleAccountError::Storage(_))));
            assert_eq!(count.unwrap(), 1);
            assert!(!took_watch, "failed account listing started a channel stop");
        })
        .await
        .expect("concurrent disconnects did not settle");

        let stops = rig.fake.seen(STOP);
        assert_eq!(stops.len(), 1);
        assert_eq!(body(&stops[0])["id"], channel.as_str());
        assert!(calls(&server).contains(&delete));
        assert_eq!(rig.fake.secret("refresh-token"), None);
        assert!(
            !before_delete.load(Ordering::SeqCst),
            "tokens deleted before channel cleanup"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn disconnect_and_sign_out_stop_the_channels_before_the_auth_is_deleted() {
        for case in ["one account", "every account", "sign-out"] {
            let rig = Rig::new().await;
            let server = sync_server().await;
            let (open, channel) = watching(&rig, &server).await;
            let auth_at_stop = Arc::new(Mutex::new(None));
            let (record, secrets) = (auth_at_stop.clone(), rig.fake.secrets.clone());
            let key = format!("refresh-token-{EMAIL}");
            rig.hook(move |path| {
                if path == STOP {
                    *record.lock().unwrap() = Some(secrets.get(SERVICE, &key).is_some());
                }
            });

            let runner = rig.runner(Duration::from_secs(3600));
            match case {
                "one account" => {
                    runner.disconnect(&open, Some(EMAIL)).await.unwrap();
                }
                "every account" => {
                    runner.disconnect(&open, None).await.unwrap();
                }
                _ => runner.sign_out().await,
            }
            assert_eq!(*auth_at_stop.lock().unwrap(), Some(true), "{case}");
            assert!(rig.fake.seen(STOP)[0].authorization.is_some(), "{case}");
            assert_eq!(rig.fake.secret("refresh-token"), None, "{case}");
            assert!(rig.fake.seen("/revoke").is_empty(), "{case}: no revoke");
            assert!(
                calls(&server).contains(&format!("DELETE /calendar/channels/{channel}")),
                "{case}"
            );
        }
    }

    /// #7458: B is linked from A, so both hold the account's one grant and see the same synced
    /// rows (one vault stands for both after sync). B's disconnect ends only B's part: A still
    /// lists the account as connected, pulls, and stops its own channel at Google; B reads
    /// reconnect-required and sends Google nothing, however often it is asked.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn one_devices_disconnect_leaves_the_other_connected_pulling_and_able_to_stop_its_channel()
     {
        use memry_desktop::calendar_providers::provider_status::AccountConnection;
        use memry_desktop::seams::secure_store::GenericSecrets;
        let a = Rig::new().await;
        let b = Rig::sharing_grant(a.revoked.clone()).await;
        let server = sync_server().await;
        let (open, a_channel) = watching(&a, &server).await;
        for (key, value) in [("access-token", "acc-1"), ("refresh-token", "ref-1")] {
            let account = format!("{key}-{EMAIL}");
            b.fake
                .secrets
                .set_secret(SERVICE, &account, value.as_bytes())
                .unwrap();
        }
        assert!(
            b.sync.connected(&open).await.unwrap(),
            "B imported A's token"
        );

        let disconnected = b.runner(Duration::from_secs(3600));
        disconnected.disconnect(&open, Some(EMAIL)).await.unwrap();
        assert_eq!(b.fake.secret("refresh-token"), None);

        let status = a.accounts.status(&open).await.unwrap();
        assert_eq!(status.accounts[0].status, AccountConnection::Connected);
        let pulls = a.fake.seen(PRIMARY).len();
        a.sync.sync_now(&open).await.unwrap();
        assert_eq!(a.fake.seen(PRIMARY).len(), pulls + 1);
        assert_eq!(a.fake.secret("refresh-token").as_deref(), Some("ref-1"));

        let status = b.accounts.status(&open).await.unwrap();
        assert!(status.connected && !status.has_local_auth);
        assert_eq!(
            status.accounts[0].status,
            AccountConnection::ReconnectRequired
        );
        assert!(!b.sync.connected(&open).await.unwrap());
        let asked = b.fake.harness.seen().len();
        for _ in 0..3 {
            b.sync.sync_now(&open).await.unwrap();
            b.sync.push_now(&open).await.unwrap();
        }
        assert_eq!(b.fake.harness.seen().len(), asked, "B sends Google nothing");

        let runner = a.runner(Duration::from_secs(3600));
        runner.disconnect(&open, Some(EMAIL)).await.unwrap();
        let stopped = a.fake.seen(STOP);
        assert_eq!(stopped.len(), 1);
        assert_eq!(body(&stopped[0])["id"], a_channel.as_str());
        assert!(
            !a.revoked.load(Ordering::SeqCst),
            "the grant stays at Google"
        );
        assert!(
            a.fake.seen("/token").len() == 1,
            "only the connect's exchange: no call was refused"
        );
    }

    /// A channel stop Google refuses is logged, and the disconnect still forgets the auth; the
    /// synced rows stay.
    #[test]
    fn a_failed_channel_stop_is_logged_and_the_disconnect_goes_on() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let ((rig, open), lines) = logged(
            "memry_desktop::calendar_providers::google::channels",
            || {
                runtime.block_on(async {
                    let rig = Rig::new().await;
                    let server = sync_server().await;
                    let (open, channel) = watching(&rig, &server).await;
                    rig.stop_down.store(true, Ordering::SeqCst);

                    let runner = rig.runner(Duration::from_secs(3600));
                    assert_eq!(runner.disconnect(&open, Some(EMAIL)).await.unwrap(), 1);
                    assert_eq!(rig.fake.seen(STOP).len(), 1);
                    assert!(
                        calls(&server).contains(&format!("DELETE /calendar/channels/{channel}"))
                    );
                    (rig, open)
                })
            },
        );
        assert!(
            lines
                .iter()
                .any(|l| l.starts_with("WARN") && l.contains("stopChannel on Google failed")),
            "{lines:?}"
        );
        assert_eq!(rig.fake.secret("refresh-token"), None);
        assert_eq!(rig.fake.secret("access-token"), None);
        let sources = open.vault.calendar(with_device_key()).unwrap().sources();
        assert!(
            sources.unwrap().iter().any(|s| s.provider == "google"),
            "the synced rows stay"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_calendar_whose_watch_fails_waits_before_the_next_try() {
        let rig = Rig::new().await;
        let open = rig.connected().await;
        let server = sync_server().await;
        rig.sync
            .enable_push(channels(&server, Signed(Some("memry-session")), TTL));
        rig.watch_down.store(true, Ordering::SeqCst);

        for _ in 0..2 {
            rig.sync.sync_now(&open).await.unwrap();
            rig.sync.push_settled().await;
        }
        assert_eq!(rig.fake.seen(PRIMARY_WATCH).len(), 1);
        assert_eq!(calls(&server), ["POST /calendar/channels"]);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_channel_the_server_cannot_route_is_stopped_at_google() {
        let rig = Rig::new().await;
        let open = rig.connected().await;
        let server =
            sync_server_with(|seen| (seen.method == "PATCH").then(|| reply(500, json!({})))).await;
        rig.sync
            .enable_push(channels(&server, Signed(Some("memry-session")), TTL));

        rig.sync.sync_now(&open).await.unwrap();
        rig.sync.push_settled().await;
        let channel = watched_id(&rig, 0);
        let stopped = rig.fake.seen(STOP);
        assert_eq!(stopped.len(), 1);
        assert_eq!(
            body(&stopped[0]),
            json!({"id": channel, "resourceId": "res-mine"})
        );
        assert!(calls(&server).contains(&format!("DELETE /calendar/channels/{channel}")));

        rig.sync.sync_now(&open).await.unwrap();
        rig.sync.push_settled().await;
        assert_eq!(
            rig.fake.seen(PRIMARY_WATCH).len(),
            1,
            "it waits before the next try"
        );
    }
}
