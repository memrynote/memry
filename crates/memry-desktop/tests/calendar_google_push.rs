//! The Google push over a real vault (`sync-service.ts` `pushSourceToGoogleCalendar`,
//! `push-conflict-retry.ts`), drained at the head of each pass: a local edit reaches Google once
//! and the pull after it sends nothing back; a create whose answer was lost is found by its own
//! id, not created twice; a 412 merges Google's copy (each field Google changed wins, the rest keep the local edit) and retries with its
//! ETag; a failed push stays queued and lands on the next pass; an account with no token here
//! waits and pushes after its reconnect; a disconnected calendar and the one-way mode push
//! nothing. Google is a stateful fake on the local TLS server of `calendar_google.rs`.

use std::collections::{BTreeMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_records::{
    CalendarEventChanges, CalendarEventDraft, CalendarTextChange,
};
use memry_desktop::calendar_providers::google_accounts::GoogleAccounts;
use memry_desktop::calendar_providers::google_push::PENDING_CREATES_KEY;
use memry_desktop::calendar_providers::google_sync::GoogleSync;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::{OpenSource, OpenVault, Session};
use serde_json::{Value, json};

use crate::caldav_server::{Reply, Seen};
use crate::calendar_google::{
    EMAIL, Fake, GRANTED, Opened, browser, google, reply, tokens, url_of,
};
use crate::device_key::with_device_key;

const EVENTS: &str = "/calendar/v3/calendars/me%40example.com/events";

/// Google's copy of the primary calendar, and what the next writes answer.
#[derive(Default)]
struct Cal {
    events: BTreeMap<String, Value>,
    version: u32,
    /// Statuses the next `PATCH`es answer instead of applying.
    patch_fails: VecDeque<u16>,
    /// The next `POST` lands, but its answer is a 500.
    lose_post: bool,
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
        if path == EVENTS {
            return Some(match seen.method.as_str() {
                "POST" => {
                    let id = body["id"].as_str().unwrap_or("google-minted").to_owned();
                    if self.events.contains_key(&id) {
                        return Some(reply(409, json!({"error": {"status": "ALREADY_EXISTS"}})));
                    }
                    let mut event = body;
                    event["id"] = json!(id);
                    let event = self.stamp(event);
                    if std::mem::take(&mut self.lose_post) {
                        reply(500, json!({}))
                    } else {
                        reply(200, event)
                    }
                }
                _ => reply(
                    200,
                    json!({"nextSyncToken": "sync", "items": self.events.values().collect::<Vec<_>>()}),
                ),
            });
        }
        let id = path.strip_prefix(&format!("{EVENTS}/"))?.to_owned();
        let Some(stored) = self.events.get(&id).cloned() else {
            return Some(reply(404, json!({})));
        };
        Some(match seen.method.as_str() {
            "GET" => reply(200, stored),
            "PATCH" => {
                if let Some(status) = self.patch_fails.pop_front() {
                    return Some(reply(status, json!({})));
                }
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
                    json!({"items": [{"id": EMAIL, "summary": "Mine", "primary": true}]}),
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
        let sync = GoogleSync::new(accounts.clone());
        Self {
            _dir: dir,
            root,
            session,
            fake,
            accounts,
            sync,
            cal,
        }
    }

    async fn connect(&self, open: &OpenVault) {
        let opened = Opened::default();
        self.accounts
            .connect(&self.session, open, &*browser(&opened, Some("code=c")))
            .await
            .unwrap();
    }

    async fn connected(&self) -> OpenVault {
        let (session, vault) = (self.session.clone(), self.root.join("vault"));
        std::fs::create_dir_all(&vault).unwrap();
        let open = tokio::task::spawn_blocking(move || {
            session.open(&vault, OpenSource::Select).unwrap().vault
        })
        .await
        .unwrap();
        self.connect(&open).await;
        open
    }

    /// The `POST`s and `PATCH`es Google got.
    fn writes(&self, method: &str) -> Vec<Seen> {
        self.fake
            .harness
            .seen()
            .into_iter()
            .filter(|s| s.method == method && url_of(s).path().starts_with(EVENTS))
            .collect()
    }

    fn remote(&self) -> Vec<Value> {
        self.cal.lock().unwrap().events.values().cloned().collect()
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
        })
        .unwrap()
        .id
}

fn retitle(open: &OpenVault, id: &str, title: &str) {
    calendar(open)
        .update_event(
            id.to_owned(),
            CalendarEventChanges {
                title: Some(title.to_owned()),
                description: CalendarTextChange::Keep,
                location: CalendarTextChange::Keep,
                start_at: None,
                end_at: CalendarTextChange::Keep,
                timezone: None,
                is_all_day: None,
                target_calendar_id: CalendarTextChange::Keep,
                color: CalendarTextChange::Keep,
            },
        )
        .unwrap();
}

fn relocate(open: &OpenVault, id: &str, location: &str) {
    calendar(open)
        .update_event(
            id.to_owned(),
            CalendarEventChanges {
                title: None,
                description: CalendarTextChange::Keep,
                location: CalendarTextChange::Set {
                    value: location.to_owned(),
                },
                start_at: None,
                end_at: CalendarTextChange::Keep,
                timezone: None,
                is_all_day: None,
                target_calendar_id: CalendarTextChange::Keep,
                color: CalendarTextChange::Keep,
            },
        )
        .unwrap();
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
    let pending = open
        .vault
        .app_settings(with_device_key())
        .unwrap()
        .get_local(PENDING_CREATES_KEY)
        .unwrap();
    assert_eq!(pending, Some(json!({})));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_412_keeps_googles_change_and_the_local_edit_and_retries_with_its_etag() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");
    rig.sync.sync_now(&open).await.unwrap();
    // Changed in Google after the push, before any pull saw it.
    let changed = {
        let mut cal = rig.cal.lock().unwrap();
        let mut event = cal.events.values().next().unwrap().clone();
        event["summary"] = json!("Renamed in Google");
        cal.stamp(event)
    };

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
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_update_that_keeps_conflicting_stays_queued_after_three_sends() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let id = new_event(&open, "Plan");
    rig.sync.sync_now(&open).await.unwrap();
    rig.cal.lock().unwrap().patch_fails = VecDeque::from([412, 412, 412]);

    retitle(&open, &id, "Plan B");
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.writes("PATCH").len(), 3);
    assert_eq!(queued(&open), vec![(id.clone(), 1)]);
    assert_eq!(
        title(&open, &id),
        "Plan B",
        "the pull leaves the queued edit alone"
    );

    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.writes("PATCH").len(), 4);
    assert!(queued(&open).is_empty());
    assert_eq!(rig.remote()[0]["summary"], json!("Plan B"));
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
