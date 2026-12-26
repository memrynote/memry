//! The Memry-managed Google calendar (`sync-service.ts` `ensureMemryCalendarSource` :90-133, run
//! each pass by `syncGoogleCalendarNow` :689-697) over a real vault: the first pass creates one
//! `memrynote` calendar and writes its row (Memry-managed, selected), a later pass and a second
//! device whose vault has no row yet find it and create none, a calendar the user deleted in
//! Google is not created again, a local event with no target is pushed into it, the one-way
//! mode creates nothing and pushes nothing into it, a refused create leaves the pass and the event
//! waiting for the next, a create whose answer was lost is adopted by name, and a push into the
//! calendar the user deleted leaves the queue without going anywhere else.
//! Google is a stateful fake on the local TLS server of `calendar_google.rs`.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_records::{CalendarEventDraft, CalendarSourceRecord};
use memry_desktop::calendar_providers::calendar_change::CalendarChange;
use memry_desktop::calendar_providers::google_accounts::GoogleAccounts;
use memry_desktop::calendar_providers::google_sync::GoogleSync;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::{OpenSource, OpenVault, Session};
use serde_json::{Value, json};

use crate::caldav_server::Seen;
use crate::calendar_google::{
    EMAIL, Fake, GRANTED, Opened, browser, google, reply, tokens, url_of,
};
use crate::device_key::with_device_key;

const LIST: &str = "/calendar/v3/users/me/calendarList";
const CREATE: &str = "/calendar/v3/calendars";
const MEMRY_ID: &str = "memry-1@group.calendar.google.com";
const MEMRY_EVENTS: &str = "/calendar/v3/calendars/memry-1%40group.calendar.google.com/events";

fn memry() -> Value {
    json!({"id": MEMRY_ID, "summary": "memrynote", "timeZone": "Europe/Istanbul"})
}

/// Google's calendar list, what the next `POST /calendars` answers (and whether a refused one
/// still created the calendar), whether the Memry calendar was deleted, and the events it took.
struct Google {
    list: Vec<Value>,
    create_status: u16,
    create_lands: bool,
    memry_gone: bool,
    events: Vec<(String, Value)>,
}

struct Rig {
    _dir: tempfile::TempDir,
    root: PathBuf,
    fake: Fake,
    google: Arc<Mutex<Google>>,
    session: Session,
    accounts: Arc<GoogleAccounts>,
    sync: Arc<GoogleSync>,
    changes: Arc<Mutex<Vec<CalendarChange>>>,
}

impl Rig {
    /// `listed`: the calendars Google lists besides the primary.
    async fn new(listed: Vec<Value>) -> Self {
        let mut list = vec![json!({"id": EMAIL, "summary": "Mine", "primary": true})];
        list.extend(listed);
        let google_state = Arc::new(Mutex::new(Google {
            list,
            create_status: 200,
            create_lands: false,
            memry_gone: false,
            events: Vec::new(),
        }));
        let state = google_state.clone();
        let base = google(tokens("acc-1", Some("ref-1"), GRANTED));
        let fake = Fake::new(None, move |seen: &Seen| {
            let path = url_of(seen).path().to_owned();
            let mut state = state.lock().unwrap();
            let body: Value = serde_json::from_str(&seen.body).unwrap_or(Value::Null);
            match (seen.method.as_str(), path.as_str()) {
                ("GET", LIST) => reply(200, json!({"items": state.list})),
                ("POST", CREATE) if state.create_status != 200 => {
                    if state.create_lands {
                        state.list.push(memry());
                    }
                    reply(state.create_status, json!({}))
                }
                ("POST", CREATE) => {
                    let created = json!({"id": MEMRY_ID, "summary": body["summary"],
                        "timeZone": body["timeZone"]});
                    state.list.push(created.clone());
                    reply(200, created)
                }
                ("POST", MEMRY_EVENTS) if state.memry_gone => {
                    reply(404, json!({"error": {"code": 404, "message": "Not Found"}}))
                }
                ("POST", p) if p.ends_with("/events") => {
                    let mut event = body;
                    event["etag"] = json!("\"v1\"");
                    event["status"] = json!("confirmed");
                    state.events.push((p.to_owned(), event.clone()));
                    reply(200, event)
                }
                ("GET", p) if p.ends_with("/events") => {
                    reply(200, json!({"nextSyncToken": "s", "items": []}))
                }
                _ => base(seen),
            }
        })
        .await;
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
            fake,
            google: google_state,
            session,
            accounts,
            sync,
            changes,
        }
    }

    async fn connected(&self) -> OpenVault {
        let (session, vault) = (self.session.clone(), self.root.join("vault"));
        std::fs::create_dir_all(&vault).unwrap();
        let open = tokio::task::spawn_blocking(move || {
            session.open(&vault, OpenSource::Select).unwrap().vault
        })
        .await
        .unwrap();
        self.accounts
            .connect(
                &self.session,
                &open,
                &*browser(&Opened::default(), Some("code=c")),
            )
            .await
            .unwrap();
        open
    }

    fn creates(&self) -> Vec<Seen> {
        self.fake
            .seen(CREATE)
            .into_iter()
            .filter(|s| s.method == "POST")
            .collect()
    }

    fn set(&self, change: impl FnOnce(&mut Google)) {
        change(&mut self.google.lock().unwrap());
    }

    fn pushed(&self) -> Vec<(String, Value)> {
        self.google.lock().unwrap().events.clone()
    }
}

fn calendar(open: &OpenVault) -> Arc<VaultCalendar> {
    open.vault.calendar(with_device_key()).unwrap()
}

fn managed(open: &OpenVault) -> Vec<CalendarSourceRecord> {
    calendar(open)
        .sources()
        .unwrap()
        .into_iter()
        .filter(|s| s.provider == "google" && s.kind == "calendar" && s.is_memry_managed)
        .collect()
}

fn google_calendars(open: &OpenVault) -> usize {
    calendar(open)
        .sources()
        .unwrap()
        .into_iter()
        .filter(|s| s.provider == "google" && s.kind == "calendar")
        .count()
}

/// An event with no target calendar: it goes to the default write target, else the Memry one.
fn untargeted_event(open: &OpenVault) -> String {
    let now = jiff::Timestamp::now().as_second();
    let start = jiff::Timestamp::from_second(now - now % 3600 + 86_400).unwrap();
    calendar(open)
        .create_event(CalendarEventDraft {
            title: "Lunch".to_owned(),
            description: None,
            location: None,
            start_at: start.to_string(),
            end_at: Some((start + jiff::SignedDuration::from_hours(1)).to_string()),
            timezone: "UTC".to_owned(),
            is_all_day: false,
            target_calendar_id: None,
            color: None,
            reminders_json: None,
        })
        .unwrap()
        .id
}

#[tokio::test(flavor = "multi_thread")]
async fn first_pass_creates_one_memry_calendar_and_its_row() {
    let rig = Rig::new(Vec::new()).await;
    let open = rig.connected().await;

    rig.sync.sync_now(&open).await.unwrap();

    let creates = rig.creates();
    assert_eq!(creates.len(), 1, "one calendar created");
    let sent: Value = serde_json::from_str(&creates[0].body).unwrap();
    assert_eq!(sent["summary"], "memrynote");
    assert!(sent["timeZone"].as_str().is_some_and(|z| !z.is_empty()));
    let rows = managed(&open);
    assert_eq!(rows.len(), 1);
    let row = &rows[0];
    assert_eq!(row.id, format!("google-calendar:{MEMRY_ID}"));
    assert_eq!(row.remote_id, MEMRY_ID);
    assert_eq!(row.account_id.as_deref(), Some(EMAIL));
    assert_eq!(row.title, "memrynote");
    assert!(row.is_selected, "selected, as Electron writes it");
    assert!(!row.is_primary);
    assert_eq!(row.sync_status, "ok");
    assert!(
        rig.changes
            .lock()
            .unwrap()
            .contains(&CalendarChange::Source(row.id.clone()))
    );
    let status = rig.accounts.status(&open).await.unwrap();
    assert_eq!(status.calendars.memry_managed, 1);
    assert!(
        rig.fake
            .seen(&format!(
                "/calendar/v3/calendars/{}/events",
                MEMRY_ID.replace('@', "%40")
            ))
            .iter()
            .all(|s| s.method != "GET"),
        "the Memry calendar is a push target, never pulled"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_later_pass_finds_it_and_creates_none() {
    let rig = Rig::new(Vec::new()).await;
    let open = rig.connected().await;
    rig.sync.sync_now(&open).await.unwrap();
    let rows = google_calendars(&open);

    rig.sync.sync_now(&open).await.unwrap();
    rig.sync.sync_now(&open).await.unwrap();

    assert_eq!(rig.creates().len(), 1, "still one calendar in Google");
    assert_eq!(managed(&open).len(), 1);
    assert_eq!(google_calendars(&open), rows, "no second row");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_device_finds_it_by_name_and_creates_none() {
    // What the first device left in Google; this vault has not synced its row yet.
    let rig = Rig::new(vec![memry()]).await;
    let open = rig.connected().await;

    rig.sync.sync_now(&open).await.unwrap();

    assert!(rig.creates().is_empty(), "no duplicate calendar");
    let rows = managed(&open);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, format!("google-calendar:{MEMRY_ID}"));
    assert!(rows[0].is_selected);
    assert_eq!(
        google_calendars(&open),
        2,
        "Mine and memrynote, one row each"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_calendar_the_user_deleted_in_google_is_not_created_again() {
    let rig = Rig::new(Vec::new()).await;
    let open = rig.connected().await;
    rig.sync.sync_now(&open).await.unwrap();
    rig.set(|g| g.list.retain(|c| c["id"] != MEMRY_ID));

    rig.sync.sync_now(&open).await.unwrap();

    // `ensureMemryCalendarSource` returns the row it has; the list no longer naming the calendar
    // keeps that row (`discoverGoogleCalendarSources` walks only the listed ones).
    assert_eq!(rig.creates().len(), 1, "not created again");
    let rows = managed(&open);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].remote_id, MEMRY_ID);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_local_event_with_no_target_is_pushed_into_it() {
    let rig = Rig::new(Vec::new()).await;
    let open = rig.connected().await;
    rig.sync.sync_now(&open).await.unwrap();
    let id = untargeted_event(&open);

    rig.sync.sync_now(&open).await.unwrap();

    let pushed = rig.pushed();
    assert_eq!(pushed.len(), 1);
    assert_eq!(pushed[0].0, MEMRY_EVENTS);
    assert_eq!(pushed[0].1["summary"], "Lunch");
    assert!(calendar(&open).push_queue().unwrap().is_empty());
    let binding = calendar(&open).event(id).unwrap().expect("the event stays");
    assert_eq!(binding.title, "Lunch");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_one_way_mode_creates_no_calendar() {
    let rig = Rig::new(Vec::new()).await;
    let open = rig.connected().await;
    let writer = calendar(&open);
    tokio::task::spawn_blocking(move || {
        writer.set_setting("calendar.google.pushEventsToGoogle".into(), "false".into())
    })
    .await
    .unwrap()
    .unwrap();

    rig.sync.sync_now(&open).await.unwrap();

    assert!(rig.creates().is_empty());
    assert!(managed(&open).is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_create_keeps_the_event_queued_until_a_later_pass_creates_it() {
    let rig = Rig::new(Vec::new()).await;
    let open = rig.connected().await;
    rig.set(|g| g.create_status = 503);
    untargeted_event(&open);

    rig.sync.sync_now(&open).await.unwrap();

    assert_eq!(rig.creates().len(), 1);
    assert!(managed(&open).is_empty());
    assert!(rig.pushed().is_empty());
    assert_eq!(calendar(&open).push_queue().unwrap().len(), 1, "it waits");

    rig.set(|g| g.create_status = 200);
    rig.sync.sync_now(&open).await.unwrap();

    assert_eq!(rig.creates().len(), 2);
    assert_eq!(managed(&open).len(), 1);
    assert_eq!(rig.pushed().len(), 1);
    assert_eq!(rig.pushed()[0].0, MEMRY_EVENTS);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_one_way_mode_pushes_nothing_into_it_and_the_event_waits() {
    let rig = Rig::new(Vec::new()).await;
    let open = rig.connected().await;
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(managed(&open).len(), 1);
    let push = |on: &'static str| {
        let writer = calendar(&open);
        tokio::task::spawn_blocking(move || {
            writer.set_setting("calendar.google.pushEventsToGoogle".into(), on.into())
        })
    };
    push("false").await.unwrap().unwrap();
    untargeted_event(&open);

    rig.sync.sync_now(&open).await.unwrap();

    assert!(rig.pushed().is_empty());
    assert_eq!(calendar(&open).push_queue().unwrap().len(), 1, "it waits");

    push("true").await.unwrap().unwrap();
    rig.sync.sync_now(&open).await.unwrap();

    assert_eq!(rig.pushed().len(), 1);
    assert_eq!(rig.pushed()[0].0, MEMRY_EVENTS);
    assert!(calendar(&open).push_queue().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_create_whose_answer_was_lost_is_adopted_by_name() {
    let rig = Rig::new(Vec::new()).await;
    let open = rig.connected().await;
    // Google made the calendar, but the answer never arrived.
    rig.set(|g| {
        g.create_status = 503;
        g.create_lands = true;
    });
    untargeted_event(&open);

    rig.sync.sync_now(&open).await.unwrap();

    assert!(managed(&open).is_empty());
    assert_eq!(calendar(&open).push_queue().unwrap().len(), 1, "it waits");

    rig.set(|g| g.create_status = 200);
    rig.sync.sync_now(&open).await.unwrap();

    assert_eq!(rig.creates().len(), 1, "found by name, not created again");
    let rows = managed(&open);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].remote_id, MEMRY_ID);
    assert_eq!(rig.pushed().len(), 1);
    assert_eq!(rig.pushed()[0].0, MEMRY_EVENTS);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_push_into_the_calendar_the_user_deleted_leaves_the_queue_and_goes_nowhere_else() {
    let rig = Rig::new(Vec::new()).await;
    let open = rig.connected().await;
    rig.sync.sync_now(&open).await.unwrap();
    rig.set(|g| {
        g.list.retain(|c| c["id"] != MEMRY_ID);
        g.memry_gone = true;
    });
    let id = untargeted_event(&open);

    rig.sync.sync_now(&open).await.unwrap();

    let tried: Vec<Seen> = rig
        .fake
        .seen(MEMRY_EVENTS)
        .into_iter()
        .filter(|s| s.method == "POST")
        .collect();
    assert!(!tried.is_empty(), "the push went to the Memry calendar");
    assert!(rig.pushed().is_empty(), "no other calendar took it");
    assert_eq!(rig.creates().len(), 1, "the calendar is not created again");
    assert_eq!(managed(&open).len(), 1);
    assert!(
        calendar(&open).push_queue().unwrap().is_empty(),
        "it left the queue"
    );
    assert!(
        calendar(&open).event(id).unwrap().is_some(),
        "the event stays"
    );

    rig.sync.sync_now(&open).await.unwrap();

    assert_eq!(
        rig.fake.seen(MEMRY_EVENTS).len(),
        tried.len(),
        "not sent again"
    );
    assert!(rig.pushed().is_empty());
}
