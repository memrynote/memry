//! A refused Google sync token over a real vault (`sync-service.ts` `restartAfterRefusedCursor`
//! :491-521, `syncGoogleCalendarSourceInner` :537-539 and :641-653, `incremental-sync-state.ts`):
//! a token Google refuses before it ever worked (a public holiday calendar) takes the row through
//! `pending` to one full listing in the same pass, then suspends incremental requests, so the
//! next pass lists in full at once and keeps no token; a token that worked and then expires is
//! listed in full once and incremental requests resume; a full listing after a refusal keeps a
//! local edit still waiting to be pushed and the events it does not list.
//! Google is a stateful fake on the local TLS server of `calendar_google.rs`.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_providers::CalendarFeedZones;
use memry_core::api::calendar_records::{
    CalendarEventChanges, CalendarEventDraft, CalendarSourceRecord, CalendarTextChange,
    CalendarZone,
};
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
const PRIMARY: &str = "/calendar/v3/calendars/me%40example.com/events";
const DAY_MS: i64 = 86_400_000;

fn event(id: &str, title: &str) -> Value {
    json!({"id": id, "summary": title, "status": "confirmed",
        "start": {"dateTime": "2026-01-05T06:00:00Z"}, "end": {"dateTime": "2026-01-05T06:30:00Z"}})
}

/// The primary calendar's events and how Google treats a sync token: `holiday` refuses every
/// one (410), `expire` refuses that one. Each listing hands out the next `t<n>`. `asked` is each
/// events request's token with the row's status and cursor while Google answered it.
struct Google {
    holiday: bool,
    expire: Option<String>,
    issued: u32,
    items: Vec<Value>,
    open: Option<OpenVault>,
    asked: Vec<(Option<String>, String, Option<String>)>,
}

struct Rig {
    _dir: tempfile::TempDir,
    root: PathBuf,
    google: Arc<Mutex<Google>>,
    session: Session,
    accounts: Arc<GoogleAccounts>,
    sync: Arc<GoogleSync>,
    _fake: Fake,
}

impl Rig {
    async fn new(items: Vec<Value>) -> Self {
        let google_state = Arc::new(Mutex::new(Google {
            holiday: false,
            expire: None,
            issued: 0,
            items,
            open: None,
            asked: Vec::new(),
        }));
        let state = google_state.clone();
        let base = google(tokens("acc-1", Some("ref-1"), GRANTED));
        let fake = Fake::new(None, move |seen: &Seen| {
            let url = url_of(seen);
            match (seen.method.as_str(), url.path()) {
                ("GET", LIST) => reply(
                    200,
                    json!({"items": [{"id": EMAIL, "summary": "Mine", "primary": true}]}),
                ),
                ("GET", PRIMARY) => {
                    let token = url
                        .query_pairs()
                        .find(|(k, _)| k == "syncToken")
                        .map(|(_, v)| v.into_owned());
                    let open = state.lock().unwrap().open.clone();
                    let row = open.map(|open| tokio::task::block_in_place(|| primary(&open)));
                    let mut state = state.lock().unwrap();
                    state.asked.push((
                        token.clone(),
                        row.as_ref()
                            .map(|r| r.sync_status.clone())
                            .unwrap_or_default(),
                        row.and_then(|r| r.sync_cursor),
                    ));
                    if token.is_some() && (state.holiday || token == state.expire) {
                        return reply(410, json!({"error": {"code": 410}}));
                    }
                    state.issued += 1;
                    let next = format!("t{}", state.issued);
                    reply(200, json!({"nextSyncToken": next, "items": state.items}))
                }
                ("PATCH", _) | ("POST", _) if url.path().starts_with("/calendar/") => {
                    reply(500, json!({}))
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
        let sync = GoogleSync::new(accounts.clone(), Arc::new(|_| {}));
        Self {
            _dir: dir,
            root,
            google: google_state,
            session,
            accounts,
            sync,
            _fake: fake,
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
        self.google.lock().unwrap().open = Some(open.clone());
        open
    }

    fn set(&self, change: impl FnOnce(&mut Google)) {
        change(&mut self.google.lock().unwrap());
    }

    /// The tokens of the events requests so far.
    fn tokens(&self) -> Vec<Option<String>> {
        let asked = &self.google.lock().unwrap().asked;
        asked.iter().map(|(token, ..)| token.clone()).collect()
    }

    /// The row's status and cursor while Google answered the latest events request.
    fn row_at_last_request(&self) -> (String, Option<String>) {
        let asked = &self.google.lock().unwrap().asked;
        let (_, status, cursor) = asked.last().unwrap().clone();
        (status, cursor)
    }
}

fn calendar(open: &OpenVault) -> Arc<VaultCalendar> {
    open.vault.calendar(with_device_key()).unwrap()
}

fn primary(open: &OpenVault) -> CalendarSourceRecord {
    calendar(open)
        .sources()
        .unwrap()
        .into_iter()
        .find(|s| s.provider == "google" && s.kind == "calendar" && s.title == "Mine")
        .unwrap()
}

fn metadata(open: &OpenVault) -> Value {
    primary(open)
        .metadata_json
        .map_or(Value::Null, |json| serde_json::from_str(&json).unwrap())
}

fn t(token: &str) -> Option<String> {
    Some(token.to_owned())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_token_refused_before_it_ever_worked_suspends_incremental_requests() {
    let rig = Rig::new(vec![event("h1", "Holiday")]).await;
    rig.set(|g| g.holiday = true);
    let open = rig.connected().await;

    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.tokens(), vec![None]);
    assert_eq!(metadata(&open), json!({"cursorUnproven": true}));
    assert_eq!(primary(&open).sync_cursor, t("t1"));

    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.tokens(), vec![None, t("t1"), None]);
    assert_eq!(
        rig.row_at_last_request(),
        ("pending".to_owned(), None),
        "the row goes through pending with no token before the full listing"
    );
    let source = primary(&open);
    assert_eq!(source.sync_status, "ok");
    assert_eq!(source.sync_cursor, None, "no token is kept while suspended");
    let until = metadata(&open)["incrementalUnsupportedUntil"]
        .as_str()
        .unwrap()
        .parse::<jiff::Timestamp>()
        .unwrap()
        .as_millisecond();
    let now = jiff::Timestamp::now().as_millisecond();
    assert!(
        until > now + 7 * DAY_MS - 3_600_000 && until <= now + 7 * DAY_MS,
        "suspended for a week"
    );
    let record = metadata(&open);

    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(
        rig.tokens(),
        vec![None, t("t1"), None, None],
        "a suspended calendar is listed in full at once, without a refused request first"
    );
    assert_eq!(primary(&open).sync_cursor, None);
    assert_eq!(metadata(&open), record);
    assert!(
        calendar(&open)
            .external_event(format!("calendar_external_event:{}:h1", source.id))
            .unwrap()
            .is_some(),
        "every full listing still mirrors the calendar"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_expired_token_lists_in_full_once_and_incremental_requests_resume() {
    let rig = Rig::new(Vec::new()).await;
    rig.set(|g| g.expire = Some("t2".into()));
    let open = rig.connected().await;

    rig.sync.sync_now(&open).await.unwrap();
    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.tokens(), vec![None, t("t1")]);
    assert_eq!(metadata(&open), Value::Null, "the token proved itself");
    assert_eq!(primary(&open).sync_cursor, t("t2"));

    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.tokens(), vec![None, t("t1"), t("t2"), None]);
    assert_eq!(rig.row_at_last_request(), ("pending".to_owned(), None));
    assert_eq!(primary(&open).sync_cursor, t("t3"));
    assert_eq!(
        metadata(&open),
        json!({"cursorUnproven": true}),
        "an expiry suspends nothing"
    );

    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(rig.tokens(), vec![None, t("t1"), t("t2"), None, t("t3")]);
    assert_eq!(metadata(&open), Value::Null);
}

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

/// A Memry event bound to Google's `e1` on the primary calendar, its create already pushed.
fn bound_event(calendar: &VaultCalendar) -> String {
    let created = calendar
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
    let queued_at = calendar.push_queue().unwrap()[0].queued_at;
    calendar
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
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_full_listing_after_a_refusal_keeps_a_pending_local_edit_and_unlisted_events() {
    let rig = Rig::new(vec![event("e1", "Standup"), event("e2", "Review")]).await;
    let open = rig.connected().await;
    let calendar = calendar(&open);
    let writer = calendar.clone();
    let bound = tokio::task::spawn_blocking(move || bound_event(&writer))
        .await
        .unwrap();
    rig.sync.sync_now(&open).await.unwrap();
    let mine = primary(&open);
    let e2 = format!("calendar_external_event:{}:e2", mine.id);
    assert!(calendar.external_event(e2.clone()).unwrap().is_some());

    let changes = CalendarEventChanges {
        title: Some("Local edit".into()),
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
    calendar.update_event(bound.clone(), changes).unwrap();
    // Google refuses the token and lists only `e1`, edited there; the push of the local edit fails.
    rig.set(|g| {
        g.holiday = true;
        g.items = vec![event("e1", "Remote edit")];
    });
    rig.sync.sync_now(&open).await.unwrap();

    assert_eq!(rig.tokens(), vec![None, t("t1"), None]);
    assert_eq!(
        calendar.event(bound.clone()).unwrap().unwrap().title,
        "Local edit",
        "the full listing does not write over a local edit still waiting to be pushed"
    );
    assert!(
        calendar
            .push_queue()
            .unwrap()
            .iter()
            .any(|item| item.source_id == bound),
        "the local edit still waits to be pushed"
    );
    let unlisted = calendar.external_event(e2).unwrap().unwrap();
    assert_eq!(
        (unlisted.title.as_str(), unlisted.status.as_str()),
        ("Review", "confirmed"),
        "an event the listing does not name is kept as it was"
    );
}
