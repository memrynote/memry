//! The Google push over a real vault (`sync-service.ts` `pushSourceToGoogleCalendar`,
//! `push-conflict-retry.ts`), drained at the head of each pass: a local edit reaches Google once
//! and the pull after it sends nothing back; a create whose answer was lost is found by its own
//! id, not created twice, even after the app died mid-`POST` and the vault was reopened, and an
//! edit made after it still goes out; a push still queued at quit outlives the `stop-schedulers`
//! step and the next launch sends it once; a 412 merges Google's copy
//! (each field Google changed wins, the rest keep the local edit) and retries with its ETag; a
//! write Google refuses for good takes Google's copy, deletes only an event Google shows cancelled
//! or gone (410) and keeps one it answers 404 for, still bound; a failed push stays queued and
//! lands on the next pass; an account with no token here waits and pushes after its reconnect; a disconnected calendar and the one-way mode push
//! nothing. Google is a stateful fake on the local TLS server of `calendar_google.rs`.

use std::collections::{BTreeMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_records::{
    CalendarEventChanges, CalendarEventDraft, CalendarRangeRequest, CalendarTextChange,
    CalendarZone,
};
use memry_desktop::calendar_providers::calendar_change::CalendarChange;
use memry_desktop::calendar_providers::google::errors::GoogleMessage;
use memry_desktop::calendar_providers::google_accounts::GoogleAccounts;
use memry_desktop::calendar_providers::google_push::PENDING_CREATES_KEY;
use memry_desktop::calendar_providers::google_sync::{GoogleRunner, GoogleSync};
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::{OpenSource, OpenVault, Session};
use memry_desktop::shell::shutdown::{
    ShutdownContext, ShutdownReason, ShutdownRegistry, run_shutdown_sequence,
};
use serde_json::{Value, json};
use tokio::sync::Notify;

use crate::caldav_server::{Reply, Seen};
use crate::calendar_google::{
    EMAIL, Fake, GRANTED, Opened, browser, google, reply, tokens, url_of,
};
use crate::device_key::with_device_key;

const CALENDARS: &str = "/calendar/v3/calendars/";
/// A second calendar of the account.
const TEAM: &str = "team";

/// Google's copy of the account's calendars, and what the next writes answer.
#[derive(Default)]
struct Cal {
    events: BTreeMap<String, Value>,
    /// The calendar (as its path segment) each event is in.
    calendar_of: BTreeMap<String, String>,
    version: u32,
    /// Statuses the next `PATCH`es answer instead of applying.
    patch_fails: VecDeque<u16>,
    /// The next `POST` lands, but its answer is a 500.
    lose_post: bool,
    /// The next `POST` lands, this is notified, and its answer never comes (the app is killed).
    cut_post: Option<Arc<Notify>>,
    /// Statuses the next `DELETE`s answer instead of applying.
    delete_fails: VecDeque<u16>,
    /// The `error.errors[0].reason` a refused `PATCH` or `DELETE` names.
    refusal_reason: Option<&'static str>,
    /// Statuses the next `GET`s of one event answer instead of reading it.
    get_fails: VecDeque<u16>,
    /// What a request for an event Google does not hold answers (404 when unset).
    absent: Option<u16>,
    /// Events out of this account's reach (a calendar unshared), kept to give back.
    hidden: BTreeMap<String, Value>,
}

impl Cal {
    fn stamp(&mut self, mut event: Value) -> Value {
        self.version += 1;
        event["etag"] = json!(format!("\"v{}\"", self.version));
        event["status"] = json!("confirmed");
        self.events
            .insert(event["id"].as_str().unwrap().to_owned(), event.clone());
        event
    }

    fn answer(&mut self, seen: &Seen) -> Option<Reply> {
        let path = url_of(seen).path().to_owned();
        let body: Value = serde_json::from_str(&seen.body).unwrap_or(Value::Null);
        let (calendar, rest) = path.strip_prefix(CALENDARS)?.split_once("/events")?;
        if rest.is_empty() {
            return Some(match seen.method.as_str() {
                "POST" => {
                    let id = body["id"].as_str().unwrap_or("google-minted").to_owned();
                    if self.events.contains_key(&id) {
                        return Some(reply(409, json!({"error": {"status": "ALREADY_EXISTS"}})));
                    }
                    let mut event = body;
                    event["id"] = json!(id);
                    self.calendar_of.insert(id, calendar.to_owned());
                    let event = self.stamp(event);
                    if let Some(landed) = self.cut_post.take() {
                        landed.notify_one();
                        return Some(Reply::Gated {
                            gate: Arc::new(Notify::new()),
                            then: Box::new(reply(200, event)),
                        });
                    }
                    if std::mem::take(&mut self.lose_post) {
                        reply(500, json!({}))
                    } else {
                        reply(200, event)
                    }
                }
                _ => {
                    let items: Vec<&Value> = self
                        .events
                        .iter()
                        .filter(|(id, _)| {
                            self.calendar_of.get(*id).map(String::as_str) == Some(calendar)
                        })
                        .map(|(_, event)| event)
                        .collect();
                    reply(200, json!({"nextSyncToken": "sync", "items": items}))
                }
            });
        }
        let id = rest.strip_prefix('/')?.to_owned();
        let refusal = json!({"error": {"errors": [{"reason": self.refusal_reason}]}});
        if seen.method == "PATCH"
            && let Some(status) = self.patch_fails.pop_front()
        {
            return Some(reply(status, refusal));
        }
        if seen.method == "DELETE"
            && let Some(status) = self.delete_fails.pop_front()
        {
            return Some(reply(status, refusal));
        }
        if seen.method == "GET"
            && let Some(status) = self.get_fails.pop_front()
        {
            return Some(reply(status, json!({})));
        }
        let Some(stored) = self
            .events
            .get(&id)
            .filter(|_| self.calendar_of.get(&id).map(String::as_str) == Some(calendar))
            .cloned()
        else {
            return Some(reply(self.absent.unwrap_or(404), json!({})));
        };
        Some(match seen.method.as_str() {
            "GET" => reply(200, stored),
            "PATCH" => {
                if seen
                    .if_match
                    .as_deref()
                    .is_some_and(|tag| Some(tag) != stored["etag"].as_str())
                {
                    return Some(reply(412, json!({})));
                }
                let mut event = stored;
                // A `null` clears the field, as Google's PATCH does.
                for (key, value) in body.as_object().unwrap() {
                    if value.is_null() {
                        event.as_object_mut().unwrap().remove(key);
                    } else {
                        event[key] = value.clone();
                    }
                }
                reply(200, self.stamp(event))
            }
            "DELETE" => {
                self.events.remove(&id);
                self.calendar_of.remove(&id);
                reply(204, json!({}))
            }
            _ => reply(405, json!({})),
        })
    }
}

struct Rig {
    _dir: tempfile::TempDir,
    root: PathBuf,
    session: Session,
    fake: Fake,
    accounts: Arc<GoogleAccounts>,
    sync: Arc<GoogleSync>,
    cal: Arc<Mutex<Cal>>,
    changes: Arc<Mutex<Vec<CalendarChange>>>,
}

impl Rig {
    async fn new() -> Self {
        let cal = Arc::new(Mutex::new(Cal::default()));
        let base = google(tokens("acc-1", Some("ref-1"), GRANTED));
        let state = cal.clone();
        let fake = Fake::new(None, move |seen| {
            if url_of(seen).path() == "/calendar/v3/users/me/calendarList" {
                return reply(
                    200,
                    json!({"items": [
                        {"id": EMAIL, "summary": "Mine", "primary": true},
                        {"id": TEAM, "summary": "Team"},
                    ]}),
                );
            }
            let answer = state.lock().unwrap().answer(seen);
            answer.unwrap_or_else(|| base(seen))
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
            session,
            fake,
            accounts,
            sync,
            cal,
            changes,
        }
    }

    async fn connect(&self, open: &OpenVault) {
        let opened = Opened::default();
        self.accounts
            .connect(&self.session, open, &*browser(&opened, Some("code=c")))
            .await
            .unwrap();
    }

    async fn open(&self) -> OpenVault {
        let (session, vault) = (self.session.clone(), self.root.join("vault"));
        std::fs::create_dir_all(&vault).unwrap();
        tokio::task::spawn_blocking(move || session.open(&vault, OpenSource::Select).unwrap().vault)
            .await
            .unwrap()
    }

    async fn connected(&self) -> OpenVault {
        let open = self.open().await;
        self.connect(&open).await;
        open
    }

    /// Closes the vault (every handle on it dropped, as at quit) and opens it again. The tokens
    /// stay in the device's secret store, as the keychain keeps them over a restart.
    async fn reopen(&self, open: OpenVault) -> OpenVault {
        drop(open);
        let session = self.session.clone();
        tokio::task::spawn_blocking(move || session.close())
            .await
            .unwrap();
        self.open().await
    }

    /// The `POST`s and `PATCH`es Google got.
    fn writes(&self, method: &str) -> Vec<Seen> {
        self.fake
            .harness
            .seen()
            .into_iter()
            .filter(|s| s.method == method && url_of(s).path().starts_with(CALENDARS))
            .collect()
    }

    fn remote(&self) -> Vec<Value> {
        self.cal.lock().unwrap().events.values().cloned().collect()
    }

    /// Google's only event, changed by `edit` as a Google user would.
    fn edit_in_google(&self, edit: impl FnOnce(&mut Value)) -> Value {
        let mut cal = self.cal.lock().unwrap();
        let mut event = cal.events.values().next().unwrap().clone();
        edit(&mut event);
        cal.stamp(event)
    }

    /// A launch's Google runner, registered on the session as the app does; it polls hourly, so
    /// only an open or an explicit trigger runs a pass.
    fn runner(&self) -> Arc<GoogleRunner> {
        let runner = GoogleRunner::new(
            self.sync.clone(),
            self.session.clone(),
            tokio::runtime::Handle::current(),
            Duration::from_secs(3600),
        );
        runner.register();
        runner
    }

    /// Whether the user was told a write of the event was refused.
    fn write_refused(&self, id: &str) -> bool {
        self.changes
            .lock()
            .unwrap()
            .iter()
            .any(|c| matches!(c, CalendarChange::WriteRefused { source_id, .. } if source_id == id))
    }

    fn event_changed(&self, id: &str) -> bool {
        self.changes
            .lock()
            .unwrap()
            .contains(&CalendarChange::Event(id.to_owned()))
    }
}

fn calendar(open: &OpenVault) -> Arc<VaultCalendar> {
    open.vault.calendar(with_device_key()).unwrap()
}

fn tomorrow() -> jiff::Timestamp {
    let now = jiff::Timestamp::now().as_second();
    jiff::Timestamp::from_second(now - now % 3600 + 86_400).unwrap()
}

fn new_event(open: &OpenVault, title: &str) -> String {
    calendar(open)
        .create_event(CalendarEventDraft {
            title: title.to_owned(),
            description: None,
            location: None,
            start_at: tomorrow().to_string(),
            end_at: Some((tomorrow() + jiff::SignedDuration::from_hours(1)).to_string()),
            timezone: "UTC".to_owned(),
            is_all_day: false,
            target_calendar_id: Some(EMAIL.to_owned()),
            color: None,
            reminders_json: None,
        })
        .unwrap()
        .id
}

fn change(open: &OpenVault, id: &str, edit: impl FnOnce(&mut CalendarEventChanges)) {
    let mut changes = CalendarEventChanges {
        title: None,
        description: CalendarTextChange::Keep,
        location: CalendarTextChange::Keep,
        start_at: None,
        end_at: CalendarTextChange::Keep,
        timezone: None,
        is_all_day: None,
        target_calendar_id: CalendarTextChange::Keep,
        color: CalendarTextChange::Keep,
        reminders_json: CalendarTextChange::Keep,
    };
    edit(&mut changes);
    calendar(open).update_event(id.to_owned(), changes).unwrap();
}

fn set(value: &str) -> CalendarTextChange {
    CalendarTextChange::Set {
        value: value.to_owned(),
    }
}

fn retitle(open: &OpenVault, id: &str, title: &str) {
    change(open, id, |c| c.title = Some(title.to_owned()));
}

fn relocate(open: &OpenVault, id: &str, location: &str) {
    change(open, id, |c| c.location = set(location));
}

fn title(open: &OpenVault, id: &str) -> String {
    calendar(open).event(id.to_owned()).unwrap().unwrap().title
}

/// `(source_id, attempts)` of each queued push.
fn queued(open: &OpenVault) -> Vec<(String, i64)> {
    calendar(open)
        .push_queue()
        .unwrap()
        .into_iter()
        .map(|q| (q.source_id, q.attempts))
        .collect()
}

/// The device-local journal of creates whose `POST` may have landed unrecorded.
fn pending_creates(open: &OpenVault) -> Option<Value> {
    open.vault
        .app_settings(with_device_key())
        .unwrap()
        .get_local(PENDING_CREATES_KEY)
        .unwrap()
        .value
}

/// The items the calendar shows over the next three days.
fn shown(open: &OpenVault) -> usize {
    let start = jiff::Timestamp::now();
    let request = CalendarRangeRequest {
        start_at: start.to_string(),
        end_at: (start + jiff::SignedDuration::from_hours(72)).to_string(),
        include_unselected_sources: true,
        enabled_property_names: Vec::new(),
        show_notes_by_created: false,
    };
    let utc = CalendarZone {
        identifier: "UTC".to_owned(),
        base_offset_ms: 0,
        transitions: Vec::new(),
    };
    calendar(open).range(request, utc).unwrap().len()
}

fn summary(seen: &Seen) -> String {
    serde_json::from_str::<Value>(&seen.body).unwrap()["summary"]
        .as_str()
        .unwrap()
        .to_owned()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_local_edit_reaches_google_once_and_the_pull_sends_nothing_back() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");

    rig.sync.sync_now(&open).await.unwrap();
    let posts = rig.writes("POST");
    assert_eq!(posts.len(), 1);
    assert_eq!(summary(&posts[0]), "Plan");
    let remote = rig.remote();
    assert_eq!(remote.len(), 1);
    assert!(queued(&open).is_empty());

    retitle(&open, &id, "Plan B");
    rig.sync.sync_now(&open).await.unwrap();
    let patches = rig.writes("PATCH");
    assert_eq!(patches.len(), 1);
    assert_eq!(summary(&patches[0]), "Plan B");
    assert_eq!(
        patches[0].if_match.as_deref(),
        remote[0]["etag"].as_str(),
        "an update carries the ETag the create recorded"
    );

    rig.sync.sync_now(&open).await.unwrap();
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.writes("POST").len(), 1, "no echo of the pull");
    assert_eq!(rig.writes("PATCH").len(), 1, "no echo of the pull");
    assert!(queued(&open).is_empty());
    assert_eq!(title(&open, &id), "Plan B");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_create_whose_answer_was_lost_is_recorded_not_created_again() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");
    rig.cal.lock().unwrap().lose_post = true;

    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(
        queued(&open),
        vec![(id.clone(), 1)],
        "the failed push stays queued"
    );
    assert_eq!(rig.remote().len(), 1, "the create landed in Google");

    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.writes("POST").len(), 1, "never created twice");
    assert_eq!(rig.remote().len(), 1);
    assert!(queued(&open).is_empty());
    assert_eq!(pending_creates(&open), Some(json!({})));
}

/// The app dies after Google stored the `POST` but before the binding was recorded: the journal
/// survives the vault's close, and the next open's pass finds the event by its id and sends
/// nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pass_cut_off_after_its_post_lands_one_event_after_a_restart() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");
    let landed = Arc::new(Notify::new());
    rig.cal.lock().unwrap().cut_post = Some(landed.clone());

    let (sync, cut) = (rig.sync.clone(), open.clone());
    let pass = tokio::spawn(async move { sync.sync_now(&cut).await });
    landed.notified().await;
    pass.abort();
    assert!(pass.await.unwrap_err().is_cancelled());
    assert_eq!(rig.remote().len(), 1, "the POST landed");
    assert_eq!(queued(&open), vec![(id.clone(), 0)], "nothing was recorded");

    let open = rig.reopen(open).await;
    let remote_id = rig.remote()[0]["id"].clone();
    let journal = pending_creates(&open).expect("the journal survives a close");
    let entries: Vec<&Value> = journal.as_object().unwrap().values().collect();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["eventId"], remote_id);
    assert_eq!(
        queued(&open),
        vec![(id.clone(), 0)],
        "the queue survives a close"
    );

    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.writes("POST").len(), 1, "never created twice");
    assert_eq!(rig.remote().len(), 1);
    assert!(queued(&open).is_empty());
    assert_eq!(pending_creates(&open), Some(json!({})));

    // The binding was recorded: the next edit updates that event.
    retitle(&open, &id, "Plan B");
    rig.sync.sync_now(&open).await.unwrap();
    let patches = rig.writes("PATCH");
    assert_eq!(patches.len(), 1);
    assert!(
        url_of(&patches[0])
            .path()
            .ends_with(remote_id.as_str().unwrap())
    );
    assert_eq!(rig.remote().len(), 1);
    assert_eq!(rig.remote()[0]["summary"], json!("Plan B"));
}

/// Waits for `done` on the runner's own schedule; fails after many short sleeps.
async fn eventually(what: &str, done: impl Fn() -> bool) {
    for _ in 0..400 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("never happened: {what}");
}

/// Quit with a push queued: the `stop-schedulers` step stops the runner and leaves the row in
/// `calendar_push_queue`, and the next launch's runner sends it once.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_push_queued_at_quit_survives_stop_schedulers_and_goes_out_once_after_relaunch() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let runner = rig.runner();
    runner.start(&open);
    eventually("the first pass ended", || runner.is_idle()).await;
    let id = new_event(&open, "Plan");
    assert_eq!(queued(&open), vec![(id.clone(), 0)]);

    let steps = ShutdownRegistry::default();
    steps
        .register("stop-schedulers", runner.shutdown_step())
        .unwrap();
    let ctx = ShutdownContext {
        installing_update: false,
        reason: ShutdownReason::Quit,
    };
    run_shutdown_sequence(&steps.steps(), ctx, Duration::from_secs(8), &|_| {})
        .await
        .expect("the sequence runs");
    assert!(!runner.is_running());
    assert!(rig.writes("POST").is_empty(), "nothing went out at quit");
    assert_eq!(
        queued(&open),
        vec![(id.clone(), 0)],
        "stop-schedulers keeps the queued push"
    );

    // The next launch: a new runner, started by the vault's open.
    let relaunched = rig.runner();
    let open = rig.reopen(open).await;
    eventually("the relaunch pushed", || {
        rig.writes("POST").len() == 1 && relaunched.is_idle()
    })
    .await;
    assert!(queued(&open).is_empty());
    assert!(!runner.is_running(), "the halted runner stays down");

    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.writes("POST").len(), 1, "sent once");
    assert_eq!(rig.remote().len(), 1);
    assert_eq!(rig.remote()[0]["summary"], json!("Plan"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_412_keeps_googles_change_and_the_local_edit_and_retries_with_its_etag() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");
    rig.sync.sync_now(&open).await.unwrap();
    // Changed in Google after the push, before any pull saw it.
    let changed = rig.edit_in_google(|e| e["summary"] = json!("Renamed in Google"));

    relocate(&open, &id, "Room 2");
    rig.sync.sync_now(&open).await.unwrap();
    let patches = rig.writes("PATCH");
    assert_eq!(patches.len(), 2);
    assert_ne!(patches[0].if_match.as_deref(), changed["etag"].as_str());
    assert_eq!(patches[1].if_match.as_deref(), changed["etag"].as_str());
    let sent: Value = serde_json::from_str(&patches[1].body).unwrap();
    assert_eq!(
        sent["summary"],
        json!("Renamed in Google"),
        "Google's change is not overwritten"
    );
    assert_eq!(
        sent["location"],
        json!("Room 2"),
        "the local edit still goes out"
    );
    assert_eq!(title(&open, &id), "Renamed in Google");
    let remote = &rig.remote()[0];
    assert_eq!(remote["summary"], json!("Renamed in Google"));
    assert_eq!(remote["location"], json!("Room 2"));
    assert!(queued(&open).is_empty());
    assert!(
        rig.event_changed(&id),
        "the merge reports the event it changed"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_update_that_keeps_conflicting_takes_googles_copy_after_three_sends() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");
    rig.sync.sync_now(&open).await.unwrap();
    rig.cal.lock().unwrap().patch_fails = VecDeque::from([412, 412, 412]);

    retitle(&open, &id, "Plan B");
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.writes("PATCH").len(), 3);
    assert!(queued(&open).is_empty(), "the push gave up");
    assert_eq!(
        title(&open, &id),
        "Plan",
        "Google's copy wins, as in Electron"
    );

    rig.edit_in_google(|e| e["summary"] = json!("Moved by the organizer"));
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.writes("PATCH").len(), 3, "nothing left to send");
    assert_eq!(title(&open, &id), "Moved by the organizer");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_push_stays_queued_and_lands_on_the_next_pass() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");
    rig.sync.sync_now(&open).await.unwrap();
    rig.cal.lock().unwrap().patch_fails = VecDeque::from([503]);

    retitle(&open, &id, "Plan B");
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(queued(&open), vec![(id.clone(), 1)]);
    assert_eq!(
        title(&open, &id),
        "Plan B",
        "the pull does not take Google's copy over the queued edit"
    );

    rig.sync.sync_now(&open).await.unwrap();
    assert!(queued(&open).is_empty());
    assert_eq!(rig.remote()[0]["summary"], json!("Plan B"));
    assert_eq!(rig.writes("PATCH").len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_edit_without_a_token_here_waits_and_pushes_after_the_reconnect() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    rig.fake.auth.clear(EMAIL).await.unwrap();
    let id = new_event(&open, "Plan");

    rig.sync.sync_now(&open).await.unwrap();
    assert!(rig.writes("POST").is_empty());
    assert_eq!(queued(&open), vec![(id.clone(), 0)]);

    rig.connect(&open).await;
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.writes("POST").len(), 1);
    assert!(queued(&open).is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_disconnected_calendar_and_the_one_way_mode_push_nothing() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let calendar = calendar(&open);
    let id = new_event(&open, "Plan");
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.writes("POST").len(), 1);

    let writer = calendar.clone();
    tokio::task::spawn_blocking(move || {
        writer.set_setting("calendar.google.pushEventsToGoogle".into(), "false".into())
    })
    .await
    .unwrap()
    .unwrap();
    retitle(&open, &id, "One way");
    rig.sync.sync_now(&open).await.unwrap();
    assert!(rig.writes("PATCH").is_empty());
    assert!(queued(&open).is_empty());

    let writer = calendar.clone();
    tokio::task::spawn_blocking(move || {
        writer.set_setting("calendar.google.pushEventsToGoogle".into(), "true".into())?;
        writer.google_disconnect(EMAIL.into())
    })
    .await
    .unwrap()
    .unwrap();
    retitle(&open, &id, "After the purge");
    new_event(&open, "New after the purge");
    rig.sync.sync_now(&open).await.unwrap();
    rig.connect(&open).await;
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(
        rig.writes("POST").len(),
        1,
        "an edit made while the calendar was disconnected never goes out"
    );
    assert!(rig.writes("PATCH").is_empty());
    assert!(queued(&open).is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_write_google_refuses_for_good_ends_and_the_pull_applies_googles_change() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");
    rig.sync.sync_now(&open).await.unwrap();
    // An event the user only attends: Google refuses every update.
    rig.cal.lock().unwrap().patch_fails = VecDeque::from([403]);

    retitle(&open, &id, "Plan B");
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.writes("PATCH").len(), 1);
    assert!(queued(&open).is_empty(), "a refused write leaves the queue");
    assert_eq!(title(&open, &id), "Plan", "Google's copy wins");
    assert!(rig.event_changed(&id));

    rig.edit_in_google(|e| e["summary"] = json!("Moved by the organizer"));
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(title(&open, &id), "Moved by the organizer");
    assert_eq!(rig.writes("PATCH").len(), 1, "nothing left to send");
}

/// A delete another device already sent: Google answers 410 for the cancelled event. The delete is
/// done, so the binding ends and nothing is reported (#7367).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_delete_google_answers_gone_for_is_done_and_not_reported() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");
    rig.sync.sync_now(&open).await.unwrap();
    rig.cal.lock().unwrap().delete_fails = VecDeque::from([410]);

    calendar(&open).delete_event(id.clone()).unwrap();
    rig.sync.sync_now(&open).await.unwrap();
    assert!(queued(&open).is_empty());
    assert!(!rig.write_refused(&id));
    rig.sync.sync_now(&open).await.unwrap();
}

/// #7367: an edit or delete of an event in a calendar the account can only read (a holiday or
/// read-only shared calendar) is refused by Google, and the user is told why. A refused delete
/// ends the binding with the item, so no pull writes Google's copy onto the deleted item.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_write_to_a_read_only_calendar_is_reported_with_its_reason() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");
    rig.sync.sync_now(&open).await.unwrap();
    {
        let mut cal = rig.cal.lock().unwrap();
        cal.refusal_reason = Some("virtualCalendarManipulation");
        cal.patch_fails = VecDeque::from([403]);
        cal.delete_fails = VecDeque::from([403]);
    }
    let refused = |rig: &Rig| -> Vec<CalendarChange> {
        let refused = CalendarChange::WriteRefused {
            source_type: "event".to_owned(),
            source_id: id.clone(),
            message: GoogleMessage::CalendarReadOnly,
        };
        let changes = rig.changes.lock().unwrap();
        changes.iter().filter(|c| **c == refused).cloned().collect()
    };

    retitle(&open, &id, "Plan B");
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(refused(&rig).len(), 1, "the refused edit is reported");

    calendar(&open).delete_event(id.clone()).unwrap();
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.remote().len(), 1, "Google keeps its event");
    assert_eq!(refused(&rig).len(), 2, "the refused delete is reported");
    assert!(queued(&open).is_empty());

    // The event is gone here and Google keeps its own: the next pass writes nothing onto it.
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(refused(&rig).len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_edit_made_after_a_lost_create_answer_goes_out_and_survives_the_pull() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");
    rig.cal.lock().unwrap().lose_post = true;
    rig.sync.sync_now(&open).await.unwrap();

    retitle(&open, &id, "Plan B");
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.writes("POST").len(), 1, "never created twice");
    let patches = rig.writes("PATCH");
    assert_eq!(patches.len(), 1, "the edit goes out as an update");
    assert_eq!(summary(&patches[0]), "Plan B");
    assert_eq!(rig.remote()[0]["summary"], json!("Plan B"));
    assert!(queued(&open).is_empty());

    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(title(&open, &id), "Plan B", "the pull keeps the edit");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_create_routed_elsewhere_after_a_lost_answer_leaves_no_duplicate() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");
    rig.cal.lock().unwrap().lose_post = true;
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.remote().len(), 1, "the lost create landed");

    change(&open, &id, |c| c.target_calendar_id = set(TEAM));
    rig.sync.sync_now(&open).await.unwrap();
    assert!(queued(&open).is_empty());
    let cal = rig.cal.lock().unwrap();
    assert_eq!(cal.events.len(), 1, "the earlier create is gone");
    assert_eq!(
        cal.calendar_of.values().collect::<Vec<_>>(),
        vec![TEAM],
        "the event is in the calendar it was routed to"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_create_routed_elsewhere_goes_out_though_google_refuses_to_delete_the_earlier_one() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");
    rig.cal.lock().unwrap().lose_post = true;
    rig.sync.sync_now(&open).await.unwrap();
    rig.cal.lock().unwrap().delete_fails = VecDeque::from([403]);

    change(&open, &id, |c| c.target_calendar_id = set(TEAM));
    rig.sync.sync_now(&open).await.unwrap();
    assert!(queued(&open).is_empty());
    let cal = rig.cal.lock().unwrap();
    assert_eq!(
        cal.events.len(),
        2,
        "the refused delete leaves the earlier event"
    );
    assert!(
        cal.calendar_of.values().any(|c| c == TEAM),
        "the event is created in the calendar it was routed to"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_google_edit_made_before_a_lost_create_was_found_survives_the_edit_sent_after_it() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");
    rig.cal.lock().unwrap().lose_post = true;
    rig.sync.sync_now(&open).await.unwrap();
    let renamed = rig.edit_in_google(|e| e["summary"] = json!("Renamed in Google"));

    relocate(&open, &id, "Room 2");
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.writes("POST").len(), 1, "never created twice");
    let patches = rig.writes("PATCH");
    assert_eq!(patches.len(), 1);
    assert_eq!(
        patches[0].if_match.as_deref(),
        renamed["etag"].as_str(),
        "sent against the event found"
    );
    let remote = &rig.remote()[0];
    assert_eq!(remote["summary"], json!("Renamed in Google"));
    assert_eq!(remote["location"], json!("Room 2"));
    assert_eq!(title(&open, &id), "Renamed in Google");
    assert!(queued(&open).is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_412_retry_leaves_a_colour_google_changed_alone() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");
    change(&open, &id, |c| c.color = set("tomato"));
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.remote()[0]["colorId"], json!("11"));
    rig.edit_in_google(|e| e["colorId"] = json!("5"));

    relocate(&open, &id, "Room 2");
    rig.sync.sync_now(&open).await.unwrap();
    let patches = rig.writes("PATCH");
    assert_eq!(patches.len(), 2);
    let retry: Value = serde_json::from_str(&patches[1].body).unwrap();
    assert_eq!(
        retry["colorId"],
        json!("5"),
        "the retry keeps Google's colour"
    );
    assert_eq!(retry["location"], json!("Room 2"));
    let remote = &rig.remote()[0];
    assert_eq!(remote["colorId"], json!("5"));
    assert_eq!(remote["location"], json!("Room 2"));
}

/// How Google shows the bound event when an update of it met a status.
enum Shown {
    /// Not held: a request for it answers this status.
    Absent(u16),
    Cancelled,
}

/// The item's update met `status` while Google showed its event as `shown`.
async fn an_update_met(status: u16, shown: Shown) -> (Rig, OpenVault, String) {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");
    rig.sync.sync_now(&open).await.unwrap();
    rig.changes.lock().unwrap().clear();
    {
        let mut cal = rig.cal.lock().unwrap();
        match shown {
            Shown::Absent(answer) => {
                cal.hidden = std::mem::take(&mut cal.events);
                cal.absent = Some(answer);
            }
            Shown::Cancelled => {
                for event in cal.events.values_mut() {
                    event["status"] = json!("cancelled");
                }
            }
        }
        cal.patch_fails = VecDeque::from([status]);
    }
    retitle(&open, &id, "Plan B");
    rig.sync.sync_now(&open).await.unwrap();
    (rig, open, id)
}

/// `applyProviderDelete` reached through a push: an event Google shows deleted is deleted here
/// too and named (`calendar_event`), though no pull lists it again.
async fn an_event_google_shows_deleted_is_deleted(status: u16, shown: Shown) {
    let (rig, open, id) = an_update_met(status, shown).await;
    assert!(calendar(&open).event(id.clone()).unwrap().is_none());
    assert!(queued(&open).is_empty());
    assert!(rig.event_changed(&id), "{status}: the delete is reported");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_412_on_an_event_deleted_in_google_deletes_it_and_reports_it() {
    an_event_google_shows_deleted_is_deleted(412, Shown::Absent(404)).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_update_of_an_event_google_shows_cancelled_deletes_it() {
    an_event_google_shows_deleted_is_deleted(403, Shown::Cancelled).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_update_of_an_event_google_answers_gone_deletes_it() {
    an_event_google_shows_deleted_is_deleted(403, Shown::Absent(410)).await;
}

/// A 404 is also a calendar removed or no longer shared: the event, its edit and its binding
/// stay, and only the queued push is dropped, so once access returns the pull matches the event
/// and the next edit updates it (Electron's failed push only logs).
async fn a_refused_update_of_an_event_google_answers_404_for_keeps_it_bound(status: u16) {
    let (rig, open, id) = an_update_met(status, Shown::Absent(404)).await;
    assert_eq!(
        title(&open, &id),
        "Plan B",
        "{status}: the item and its edit stay"
    );
    assert!(queued(&open).is_empty(), "{status}: the push is dropped");
    // A 404 only says the event is out of reach; a 403 is Google refusing the write.
    assert_eq!(rig.write_refused(&id), status == 403, "{status}: reported");

    {
        let mut cal = rig.cal.lock().unwrap();
        cal.events = std::mem::take(&mut cal.hidden);
        cal.absent = None;
    }
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(shown(&open), 1, "{status}: the pull adds no copy");

    retitle(&open, &id, "Plan C");
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.writes("POST").len(), 1, "{status}: no second event");
    assert_eq!(summary(rig.writes("PATCH").last().unwrap()), "Plan C");
    let remote = rig.remote();
    assert_eq!(remote.len(), 1);
    assert_eq!(remote[0]["summary"], json!("Plan C"));
    assert_eq!(shown(&open), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_403_on_an_event_google_answers_404_for_keeps_it_bound() {
    a_refused_update_of_an_event_google_answers_404_for_keeps_it_bound(403).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_404_on_an_event_google_answers_404_for_keeps_it_bound() {
    a_refused_update_of_an_event_google_answers_404_for_keeps_it_bound(404).await;
}

/// A lost create Google then answers 404 for, and refuses to create again (409): Google holds the
/// earlier body, so an edit made since it was sent goes out, not reverted to that body.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lost_create_met_by_a_409_keeps_the_edit_made_since() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");
    rig.cal.lock().unwrap().lose_post = true;
    rig.sync.sync_now(&open).await.unwrap();

    retitle(&open, &id, "Plan B");
    rig.cal.lock().unwrap().get_fails = VecDeque::from([404]);
    rig.sync.sync_now(&open).await.unwrap();
    let posts = rig.writes("POST");
    assert_eq!(posts.len(), 2, "the create is sent again under its id");
    assert_eq!(summary(rig.writes("PATCH").last().unwrap()), "Plan B");
    let remote = rig.remote();
    assert_eq!(remote.len(), 1);
    assert_eq!(remote[0]["summary"], json!("Plan B"));
    assert_eq!(title(&open, &id), "Plan B");
    assert!(queued(&open).is_empty());
}
