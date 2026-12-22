//! The calendar list on every Google pass (`sync-service.ts` `syncGoogleCalendarNow` :671-683,
//! `discoverGoogleCalendarSources` :148-191) over a real vault: a calendar created in Google
//! shows up (selected only when it is the primary), a renamed or recoloured one updates in place
//! and keeps the user's choice and its cursor, one Google no longer lists keeps its row, events
//! and bindings, a refused list changes nothing and the pull goes on, and a disconnect during
//! the list revives no row.
//! Google is the local fake of `calendar_google.rs`; the keychain is a fake.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_providers::CalendarFeedZones;
use memry_core::api::calendar_records::{CalendarEventDraft, CalendarSourceRecord, CalendarZone};
use memry_core::domain::calendar_items::SOURCE_TYPE;
use memry_core::storage::repositories::{Change, sync_items};
use memry_desktop::calendar_providers::calendar_change::CalendarChange;
use memry_desktop::calendar_providers::google_accounts::GoogleAccounts;
use memry_desktop::calendar_providers::google_sync::GoogleSync;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::{OpenSource, OpenVault, Session};
use serde_json::{Value, json};

use crate::caldav_server::{Reply, Seen};
use crate::calendar_google::{
    EMAIL, Fake, GRANTED, Opened, browser, google, reply, tokens, url_of,
};
use crate::device_key::with_device_key;

const LIST: &str = "/calendar/v3/users/me/calendarList";
const PRIMARY: &str = "/calendar/v3/calendars/me%40example.com/events";
const WORK_ID: &str = "work@group.calendar.google.com";
const WORK: &str = "/calendar/v3/calendars/work%40group.calendar.google.com/events";
const TEAM_ID: &str = "team@group.calendar.google.com";
const TEAM: &str = "/calendar/v3/calendars/team%40group.calendar.google.com/events";

fn event(id: &str) -> Value {
    json!({"id": id, "summary": "Standup",
        "start": {"dateTime": "2026-01-05T09:00:00+03:00", "timeZone": "Europe/Istanbul"},
        "end": {"dateTime": "2026-01-05T09:30:00+03:00", "timeZone": "Europe/Istanbul"}})
}

/// The primary as `calendarList/primary` answers it at connect.
fn mine(title: &str, color: &str) -> Value {
    json!({"id": EMAIL, "summary": title, "timeZone": "Europe/Istanbul", "backgroundColor": color,
        "primary": true})
}

fn work() -> Value {
    json!({"id": WORK_ID, "summary": "Work"})
}

/// What the fake answers; tests change it between passes.
struct Google {
    /// `calendarList`'s status and items.
    list: (u16, Vec<Value>),
    /// The primary's events answer 404 (the calendar is gone or no longer shared).
    primary_gone: bool,
}

type Hook = Arc<dyn Fn(&str) + Send + Sync>;

struct Rig {
    _dir: tempfile::TempDir,
    fake: Fake,
    google: Arc<Mutex<Google>>,
    hook: Arc<Mutex<Option<Hook>>>,
    session: Session,
    accounts: Arc<GoogleAccounts>,
    sync: Arc<GoogleSync>,
    changes: Arc<Mutex<Vec<CalendarChange>>>,
}

impl Rig {
    async fn new() -> Self {
        let google_state = Arc::new(Mutex::new(Google {
            list: (200, vec![mine("Mine", "#112233"), work()]),
            primary_gone: false,
        }));
        let hook: Arc<Mutex<Option<Hook>>> = Arc::default();
        let (state, hooks) = (google_state.clone(), hook.clone());
        let base = google(tokens("acc-1", Some("ref-1"), GRANTED));
        let fake = Fake::new(None, move |seen: &Seen| -> Reply {
            let path = url_of(seen).path().to_owned();
            let current = hooks.lock().unwrap().clone();
            if let Some(hook) = current {
                tokio::task::block_in_place(|| hook(&path));
            }
            let state = state.lock().unwrap();
            match path.as_str() {
                LIST => reply(state.list.0, json!({"items": state.list.1})),
                PRIMARY if state.primary_gone => reply(404, json!({})),
                PRIMARY => reply(
                    200,
                    json!({"nextSyncToken": "sync-2", "items": [event("e1"), event("e2")]}),
                ),
                p if p.starts_with("/calendar/v3/calendars/") => {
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
            fake,
            google: google_state,
            hook,
            session,
            accounts,
            sync,
            changes,
        }
    }

    /// A vault with the account connected (Mine selected, Work not).
    async fn connected(&self) -> OpenVault {
        let (session, vault) = (self.session.clone(), self._dir.path().join("vault"));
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

    fn set(&self, change: impl FnOnce(&mut Google)) {
        change(&mut self.google.lock().unwrap());
    }

    fn take_changes(&self) -> Vec<CalendarChange> {
        std::mem::take(&mut *self.changes.lock().unwrap())
    }
}

fn calendar(open: &OpenVault) -> Arc<VaultCalendar> {
    open.vault.calendar(with_device_key()).unwrap()
}

fn google_calendars(open: &OpenVault) -> Vec<CalendarSourceRecord> {
    calendar(open)
        .sources()
        .unwrap()
        .into_iter()
        .filter(|s| s.provider == "google" && s.kind == "calendar")
        .collect()
}

fn source(open: &OpenVault, remote: &str) -> CalendarSourceRecord {
    google_calendars(open)
        .into_iter()
        .find(|s| s.remote_id == remote)
        .unwrap_or_else(|| panic!("no live row for {remote}"))
}

fn query(seen: &Seen, key: &str) -> Option<String> {
    url_of(seen)
        .query_pairs()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.into_owned())
}

async fn select(open: &OpenVault, remote: &str, selected: bool) {
    let (writer, id) = (calendar(open), source(open, remote).id);
    tokio::task::spawn_blocking(move || writer.set_source_selected(id, selected))
        .await
        .unwrap()
        .unwrap();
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

/// A Memry event bound to Google's `e1` on the primary calendar.
async fn bound_event(open: &OpenVault) -> String {
    let writer = calendar(open);
    tokio::task::spawn_blocking(move || {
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
    .unwrap()
}

/// `discoverGoogleCalendarSources` :163-188: a calendar Google lists that has no row gets one,
/// selected only when it is the account's primary (`isSelected: existing ? ... :
/// remote.isPrimary`), and the pass names it (`emitCalendarChanged` :187). A row that did not
/// change is not written and not named.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_calendar_created_in_google_shows_up_unselected_on_the_next_pass() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    rig.set(|g| {
        g.list.1.push(
            json!({"id": TEAM_ID, "summary": "Team", "timeZone": "Europe/Berlin",
            "backgroundColor": "#00ff00"}),
        );
    });

    rig.sync.sync_now(&open).await.unwrap();
    let team = source(&open, TEAM_ID);
    assert_eq!(team.title, "Team");
    assert_eq!(team.timezone.as_deref(), Some("Europe/Berlin"));
    assert!(
        !team.is_selected,
        "a non-primary calendar starts unselected"
    );
    assert!(!team.is_primary);
    assert_eq!(team.account_id.as_deref(), Some(EMAIL));
    assert!(
        rig.fake.seen(TEAM).is_empty(),
        "an unselected calendar is not pulled"
    );
    let mine = source(&open, EMAIL);
    assert_eq!(
        rig.take_changes(),
        vec![
            CalendarChange::Source(team.id),
            CalendarChange::Source(mine.id)
        ],
        "the new row and the pulled primary are named; the unchanged Work row is not"
    );
}

/// :167-188: a renamed or recoloured calendar is the same row (`google-calendar:<id>`) with the
/// new title and colour; its selection, cursor and events stay (`...existing`).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_renamed_and_recoloured_calendar_updates_in_place_and_keeps_its_cursor() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    rig.sync.sync_now(&open).await.unwrap();
    let before = source(&open, EMAIL);
    assert_eq!(before.sync_cursor.as_deref(), Some("sync-2"));
    rig.take_changes();
    rig.set(|g| g.list.1[0] = mine("Personal", "#abcdef"));

    rig.sync.sync_now(&open).await.unwrap();
    let after = source(&open, EMAIL);
    assert_eq!(after.id, before.id);
    assert_eq!(after.title, "Personal");
    assert_eq!(after.color.as_deref(), Some("#abcdef"));
    assert!(after.is_selected);
    let calls = rig.fake.seen(PRIMARY);
    assert_eq!(
        query(&calls[1], "syncToken").as_deref(),
        Some("sync-2"),
        "the rename kept the cursor: the pull stays incremental"
    );
    assert_eq!(google_calendars(&open).len(), 2, "no second row");
    assert_eq!(rig.take_changes()[0], CalendarChange::Source(before.id));
}

/// :149-150 and :173: the user's choice stays. A primary turned off is not turned back on, a
/// calendar turned on stays on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_pass_keeps_the_users_selection() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    select(&open, EMAIL, false).await;
    select(&open, WORK_ID, true).await;

    rig.sync.sync_now(&open).await.unwrap();
    assert!(!source(&open, EMAIL).is_selected);
    assert!(source(&open, WORK_ID).is_selected);
    assert!(rig.fake.seen(PRIMARY).is_empty(), "the primary stays off");
}

/// Electron archives nothing a list leaves out (:163 walks the listed calendars only): the row,
/// its mirrors and its bound events stay, and only the pull's failure marks the row.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_calendar_google_no_longer_lists_keeps_its_row_events_and_bindings() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let bound = bound_event(&open).await;
    rig.sync.sync_now(&open).await.unwrap();
    let mirror = format!("calendar_external_event:{}:e2", source(&open, EMAIL).id);
    assert!(
        calendar(&open)
            .external_event(mirror.clone())
            .unwrap()
            .is_some()
    );
    rig.set(|g| {
        g.list.1.remove(0);
        g.primary_gone = true;
    });

    assert!(
        rig.sync.sync_now(&open).await.is_err(),
        "the pull's 404 is reported"
    );
    let mine = source(&open, EMAIL);
    assert!(mine.is_selected);
    assert_eq!(mine.title, "Mine");
    assert_eq!(mine.sync_status, "error");
    assert!(calendar(&open).external_event(mirror).unwrap().is_some());
    let event = calendar(&open).event(bound).unwrap().unwrap();
    assert!(event.binding.is_some(), "the binding stays");
}

/// :678-683: a refused list is logged and the event sync below still runs; no row changes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_calendar_list_changes_no_row_and_the_pull_goes_on() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let before = google_calendars(&open);
    rig.set(|g| g.list = (403, Vec::new()));

    rig.sync.sync_now(&open).await.unwrap();
    let after: Vec<_> = google_calendars(&open)
        .into_iter()
        .map(|mut s| {
            if s.remote_id == EMAIL {
                // The full listing's token is untried (`afterFullListing`).
                assert_eq!(
                    s.metadata_json.as_deref(),
                    Some(r#"{"cursorUnproven":true}"#)
                );
                s.metadata_json = None;
                s.sync_cursor = None;
                s.sync_status = "pending".into();
                s.last_synced_at = None;
            }
            s
        })
        .collect();
    let before: Vec<_> = before
        .into_iter()
        .map(|mut s| {
            s.last_synced_at = None;
            s
        })
        .collect();
    assert_eq!(after, before, "only the pull touched the primary's row");
    assert_eq!(rig.fake.seen(LIST).len(), 2, "connect and this pass listed");
    assert_eq!(rig.fake.seen(PRIMARY).len(), 1);
}

/// :175-179: a calendar the list revives pulls in full. A build before #4022 archived a
/// calendar with its events purged but its cursor kept (today's disconnect clears it in
/// `purge_mirrors`); an incremental pull from that cursor would leave the events missing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_calendar_the_list_revives_pulls_in_full() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    select(&open, WORK_ID, true).await;
    rig.sync.sync_now(&open).await.unwrap();
    let id = source(&open, WORK_ID).id;
    let kept: Option<String> = open
        .vault
        .db_handle()
        .call_blocking(move |conn| {
            let tx = conn.unchecked_transaction().unwrap();
            sync_items::apply_local_edit_in(
                &tx,
                SOURCE_TYPE,
                &id,
                &[("archivedAt", Change::Set(json!("2026-03-08T00:00:00.000Z")))],
                1_773_000_000_000,
            )?;
            tx.commit().unwrap();
            Ok(conn
                .query_row(
                    "SELECT sync_cursor FROM calendar_sources WHERE id = ?1",
                    [&id],
                    |row| row.get(0),
                )
                .unwrap())
        })
        .unwrap();
    assert_eq!(kept.as_deref(), Some("s"), "archived with its cursor");
    let pulled = rig.fake.seen(WORK).len();
    let cursor_at_pull: Arc<Mutex<Vec<Option<String>>>> = Arc::default();
    let (reader, cursors) = (calendar(&open), cursor_at_pull.clone());
    *rig.hook.lock().unwrap() = Some(Arc::new(move |path: &str| {
        if path == WORK {
            let work = reader
                .sources()
                .unwrap()
                .into_iter()
                .find(|s| s.remote_id == WORK_ID);
            cursors
                .lock()
                .unwrap()
                .push(work.and_then(|s| s.sync_cursor));
        }
    }));

    rig.sync.sync_now(&open).await.unwrap();
    let revived = source(&open, WORK_ID);
    assert!(
        revived.is_selected,
        "the revived row keeps the user's choice"
    );
    assert_eq!(
        cursor_at_pull.lock().unwrap().first(),
        Some(&None),
        "the revived row's cursor is cleared before its pull"
    );
    let calls = rig.fake.seen(WORK);
    assert_eq!(query(&calls[pulled], "syncToken"), None);
    assert!(
        query(&calls[pulled], "timeMin").is_some(),
        "the revived calendar pulls in full"
    );
}

/// Departure from :170 (`timezone: remote.timezone ?? deviceZone`): a calendar Google lists
/// with no zone keeps the zone its row has, and the row is not rewritten or named.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_calendar_listed_without_a_zone_keeps_its_stored_zone() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let team = json!({"id": TEAM_ID, "summary": "Team", "backgroundColor": "#00ff00"});
    let mut zoned = team.clone();
    zoned["timeZone"] = json!("Pacific/Chatham");
    rig.set(|g| g.list.1.push(zoned));
    rig.sync.sync_now(&open).await.unwrap();
    let before = source(&open, TEAM_ID);
    assert_eq!(before.timezone.as_deref(), Some("Pacific/Chatham"));
    rig.take_changes();
    rig.set(|g| g.list.1[2] = team);

    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(source(&open, TEAM_ID), before, "the row is not rewritten");
    assert!(
        !rig.take_changes()
            .contains(&CalendarChange::Source(before.id)),
        "the unchanged row is not named"
    );
}

/// :155-157 (#2516, #2555): a disconnect landing while the list is in flight revives no row.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_disconnect_during_the_calendar_list_revives_no_row() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let writer = calendar(&open);
    let once = AtomicBool::new(false);
    *rig.hook.lock().unwrap() = Some(Arc::new(move |path: &str| {
        if path == LIST && !once.swap(true, Ordering::SeqCst) {
            writer.google_disconnect(EMAIL.into()).unwrap();
        }
    }));

    rig.sync.sync_now(&open).await.unwrap();
    assert_eq!(
        rig.fake.seen(LIST).len(),
        2,
        "the pass listed the calendars"
    );
    assert!(
        google_calendars(&open).is_empty(),
        "every row stays archived"
    );
    assert!(rig.fake.seen(PRIMARY).is_empty());
    assert!(rig.take_changes().is_empty());
}
