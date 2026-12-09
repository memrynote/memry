//! Pulled calendar changes queue their provider push (#3546, #7340,
//! `calendar_providers::pulled_push`). Pages through the core's real `PullLoop`, apply and SQLite,
//! against a scripted server: one creates events and bindings, the next edits them plainly or
//! merges with concurrent clocks. Only an item with a live binding reaches `calendar_push_queue`,
//! so a pulled change only ever updates a provider event, and the runner is told once per page
//! that queued. The push each device then plans is the drain's own (`google_push_plan`).

#[allow(unused_imports)]
use crate::device_key;

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use device_key::with_device_key;
use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_provider_sync::CalendarPushPlan;
use memry_core::api::calendar_providers::CalendarFeedZones;
use memry_core::api::calendar_records::CalendarZone;
use memry_core::api::errors::TransportError;
use memry_core::api::vault::Vault;
use memry_core::protocol::envelope::{EnvelopeError, RecordEnvelope};
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::protocol::types::Declaration;
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::sync::driver::Observers;
use memry_core::sync::pull::{PullLoop, RecordCipher};
use memry_desktop::calendar_providers::pulled_push::PulledMergePush;
use serde_json::{Value, json};

/// One page: `(item_type, id, payload)` per record.
type Page = Vec<(&'static str, &'static str, Value)>;

/// Serves each page once, as `/sync/changes` then `/sync/pull`.
#[derive(Default)]
struct Server {
    pages: Mutex<VecDeque<Page>>,
    serving: Mutex<Page>,
    plain: Mutex<HashMap<String, Vec<u8>>>,
    cursor: AtomicUsize,
}

fn reply(body: &Value) -> Result<HttpResponse, TransportError> {
    Ok(HttpResponse {
        status: 200,
        headers: HashMap::new(),
        body: body.to_string().into_bytes(),
    })
}

#[async_trait::async_trait]
impl Transport for Server {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        if request.url.contains("/sync/changes") {
            let page = self.pages.lock().unwrap().pop_front().unwrap_or_default();
            let items: Vec<Value> = page
                .iter()
                .map(|(item_type, id, _)| json!({"id": id, "type": item_type}))
                .collect();
            *self.serving.lock().unwrap() = page;
            let cursor = self.cursor.fetch_add(1, Ordering::SeqCst) + 1;
            return reply(&json!({
                "items": items, "deleted": [], "hasMore": false, "nextCursor": cursor.to_string(),
            }));
        }
        if request.url.contains("/sync/pull") {
            let page = std::mem::take(&mut *self.serving.lock().unwrap());
            let mut plain = self.plain.lock().unwrap();
            let items: Vec<Value> = page
                .into_iter()
                .map(|(item_type, id, payload)| {
                    plain.insert(id.to_owned(), payload.to_string().into_bytes());
                    json!({
                        "id": id, "type": item_type, "operation": "update",
                        "encryptedKey": "AAAA", "keyNonce": "AAAA", "encryptedData": "AAAA",
                        "dataNonce": "AAAA", "signature": "AAAA", "signerDeviceId": "device-b",
                    })
                })
                .collect();
            return reply(&json!({ "items": items }));
        }
        panic!("unscripted request to {}", request.url)
    }

    fn open_socket(
        &self,
        _request: SocketRequest,
        _listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        Err(TransportError::Failed {
            what: "no sockets".into(),
        })
    }
}

struct Cipher(Arc<Server>);

impl RecordCipher for Cipher {
    fn open(&self, envelope: &RecordEnvelope) -> Result<Vec<u8>, EnvelopeError> {
        Ok(self.0.plain.lock().unwrap()[&envelope.id].clone())
    }
}

fn event(id: &str, title: &str, clock: Value, field_clocks: Value) -> Value {
    json!({
        "id": id, "title": title, "description": null, "location": null,
        "startAt": "2026-09-24T10:00:00.000Z", "endAt": "2026-09-24T11:00:00.000Z",
        "timezone": "Europe/Istanbul", "isAllDay": false, "recurrenceRule": null,
        "recurrenceExceptions": null, "attendees": null, "reminders": null, "visibility": null,
        "colorId": null, "conferenceData": null, "parentEventId": null,
        "originalStartTime": null, "targetCalendarId": "work@group.calendar.google.com",
        "archivedAt": null, "clock": clock, "fieldClocks": field_clocks, "syncedAt": null,
        "createdAt": "2026-09-20T08:00:00.000Z", "modifiedAt": "2026-09-20T08:00:00.000Z",
    })
}

fn binding(source_type: &str, source_id: &str, version: &str, clock: Value) -> Value {
    json!({
        "sourceType": source_type, "sourceId": source_id, "provider": "google",
        "remoteCalendarId": "work@group.calendar.google.com", "remoteEventId": "g-1",
        "ownershipMode": "provider_managed", "writebackMode": "time_and_text",
        "remoteVersion": version, "lastLocalSnapshot": null, "archivedAt": null,
        "clock": clock, "createdAt": "2026-09-24T08:00:00.000Z",
        "modifiedAt": "2026-09-24T08:00:00.000Z"
    })
}

fn queued(vault: &Vault) -> Vec<(String, String)> {
    vault
        .db_handle()
        .read_blocking(|conn| {
            let mut statement = conn
                .prepare(
                    "SELECT source_type, source_id FROM calendar_push_queue
                      ORDER BY source_type, source_id",
                )
                .unwrap();
            Ok(statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap())
        })
        .unwrap()
}

/// A vault whose pulls the observer hears, the count of push kicks, and the scripted server.
struct Pulled {
    _dir: tempfile::TempDir,
    vault: Vault,
    server: Arc<Server>,
    told: Arc<AtomicUsize>,
    pull: PullLoop,
    runtime: tokio::runtime::Runtime,
}

impl Pulled {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let vault =
            Vault::open("vault-1".into(), dir.path().to_string_lossy().into_owned()).unwrap();
        let server = Arc::new(Server::default());
        let told = Arc::new(AtomicUsize::new(0));
        let observers = Arc::new(Observers::default());
        let counter = told.clone();
        observers.register(Arc::new(PulledMergePush::new(
            vault.calendar(with_device_key()).unwrap(),
            Arc::new(move || {
                counter.fetch_add(1, Ordering::SeqCst);
            }),
        )));
        let http = HttpClient::new(
            server.clone(),
            "https://sync.example",
            ClientIdentity::new("desktop", "1.2.3").unwrap(),
        );
        let pull = PullLoop::new(
            Arc::new(http),
            vault.db_handle(),
            Declaration::subscribed(),
            Arc::new(Cipher(server.clone())),
        )
        .with_observers(observers);
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        Self {
            _dir: dir,
            vault,
            server,
            told,
            pull,
            runtime,
        }
    }

    /// Pulls `page` as one page; what the queue holds then and the kicks so far.
    fn pull(&self, page: Page) -> (Vec<(String, String)>, usize) {
        self.server.pages.lock().unwrap().push_back(page);
        self.runtime.block_on(self.pull.run(1)).unwrap();
        (queued(&self.vault), self.told.load(Ordering::SeqCst))
    }
}

/// `evt-1` as one device saw it, then as a second device that edited concurrently saw it.
fn phone_edit() -> Value {
    let phone_fc = json!({"title": {"phone": 2}, "startAt": {"phone": 1}});
    event("evt-1", "Phone", json!({"phone": 2}), phone_fc)
}

fn laptop_edit() -> Value {
    event(
        "evt-1",
        "Laptop",
        json!({"phone": 1, "laptop": 1}),
        json!({"title": {"phone": 1}, "startAt": {"phone": 1, "laptop": 1}}),
    )
}

#[test]
fn pulled_merges_and_plain_updates_of_bound_items_queue_their_update() {
    let p = Pulled::new();
    let none = Vec::<(String, String)>::new();
    assert_eq!(
        p.pull(vec![
            ("calendar_event", "evt-1", phone_edit()),
            (
                "calendar_event",
                "evt-2",
                event("evt-2", "Lunch", json!({"phone": 1}), Value::Null),
            ),
            (
                "calendar_binding",
                "bind-e1",
                binding("event", "evt-1", "\"etag-1\"", json!({"phone": 1})),
            ),
            (
                "calendar_binding",
                "bind-e2",
                binding("event", "evt-2", "\"etag-1\"", json!({"phone": 1})),
            ),
            (
                "calendar_binding",
                "bind-t1",
                binding("task", "task-1", "\"etag-1\"", json!({"phone": 1})),
            ),
        ]),
        (none, 0),
        "pulled creates"
    );

    assert_eq!(
        p.pull(vec![
            ("calendar_event", "evt-1", laptop_edit()),
            (
                "calendar_event",
                "evt-2",
                event("evt-2", "Dinner", json!({"phone": 2}), Value::Null),
            ),
            (
                "calendar_binding",
                "bind-t1",
                binding("task", "task-1", "\"etag-2\"", json!({"laptop": 1})),
            ),
        ]),
        (
            vec![
                ("event".to_owned(), "evt-1".to_owned()),
                ("event".to_owned(), "evt-2".to_owned()),
                ("task".to_owned(), "task-1".to_owned()),
            ],
            1
        ),
        "the merged bound event, the plain update of a bound event and the merged binding's \
         item, one kick"
    );
}

/// Two other devices edit an event concurrently and neither has put it on Google yet: this
/// device merging their edits must not create it, or two connected desktops make two events.
#[test]
fn a_pulled_merge_of_an_unbound_event_queues_nothing() {
    let p = Pulled::new();
    let none = Vec::<(String, String)>::new();
    assert_eq!(
        p.pull(vec![("calendar_event", "evt-1", phone_edit())]),
        (none.clone(), 0)
    );
    assert_eq!(
        p.pull(vec![("calendar_event", "evt-1", laptop_edit())]),
        (none, 0),
        "no binding: no create"
    );
}

/// A device zone with one fixed offset.
fn zone(identifier: &str, offset_hours: i64) -> CalendarFeedZones {
    CalendarFeedZones {
        named: vec![],
        local: CalendarZone {
            identifier: identifier.into(),
            base_offset_ms: offset_hours * 3_600_000,
            transitions: vec![],
        },
    }
}

fn utc() -> CalendarFeedZones {
    zone("UTC", 0)
}

impl Pulled {
    fn calendar(&self) -> Arc<VaultCalendar> {
        self.vault.calendar(with_device_key()).unwrap()
    }

    /// What this device's Google drain, in `zones`, would send for `(source_type, source_id)`.
    fn plan_in(&self, source: (&str, &str), zones: CalendarFeedZones) -> CalendarPushPlan {
        self.calendar()
            .google_push_plan(source.0.into(), source.1.into(), zones, true)
            .unwrap()
    }

    fn plan(&self) -> CalendarPushPlan {
        self.plan_in(("event", "evt-1"), utc())
    }

    /// This device's Google drain, in `zones`, sent `source` and Google answered `etag`: the
    /// binding `binding_id` the push wrote, as the next device pulls it.
    fn push_lands_in(
        &self,
        source: (&str, &str),
        binding_id: &'static str,
        zones: CalendarFeedZones,
        etag: &str,
    ) -> Value {
        let calendar = self.calendar();
        let queued_at = calendar
            .push_queue()
            .unwrap()
            .into_iter()
            .find(|q| (q.source_type.as_str(), q.source_id.as_str()) == source)
            .map_or(0, |q| q.queued_at);
        calendar
            .push_done(
                source.0.into(),
                source.1.into(),
                queued_at,
                "google".into(),
                "work@group.calendar.google.com".into(),
                "g-1".into(),
                Some(etag.into()),
                None,
                zones,
            )
            .unwrap();
        assert!(
            queued(&self.vault).is_empty(),
            "the landed push left the queue"
        );
        self.vault
            .db_handle()
            .read_blocking(move |conn| {
                let payload: String = conn
                    .query_row(
                        "SELECT payload FROM sync_items
                          WHERE item_type = 'calendar_binding' AND item_id = ?1",
                        [binding_id],
                        |row| row.get(0),
                    )
                    .unwrap();
                Ok(serde_json::from_str(&payload).unwrap())
            })
            .unwrap()
    }

    fn push_lands(&self, etag: &str) -> Value {
        self.push_lands_in(("event", "evt-1"), "bind-e1", utc(), etag)
    }
}

/// `evt-1` on Google as `g-1` (ETag `etag-1`), then edited plainly on a device with no Google
/// account (the phone): the edit dominates every clock this device holds.
fn bound_then_phone_edit(p: &Pulled) -> (Vec<(String, String)>, usize) {
    p.pull(vec![
        (
            "calendar_event",
            "evt-1",
            event("evt-1", "Standup", json!({"phone": 1}), Value::Null),
        ),
        (
            "calendar_binding",
            "bind-e1",
            binding("event", "evt-1", "\"etag-1\"", json!({"phone": 1})),
        ),
    ]);
    p.pull(vec![(
        "calendar_event",
        "evt-1",
        event("evt-1", "Standup moved", json!({"phone": 2}), Value::Null),
    )])
}

/// (a) #7340: the phone's edit reaches Google through this device as one update of the bound
/// event, never a create.
#[test]
fn a_pulled_plain_update_of_a_bound_event_queues_one_update() {
    let p = Pulled::new();
    assert_eq!(
        bound_then_phone_edit(&p),
        (vec![("event".to_owned(), "evt-1".to_owned())], 1)
    );
    let plan = p.plan();
    assert_eq!(
        (plan.action.as_str(), plan.remote_event_id.as_deref()),
        ("upsert", Some("g-1")),
        "an update of the bound event"
    );
    assert_eq!(plan.if_match.as_deref(), Some("\"etag-1\""));
    let body: Value = serde_json::from_str(plan.body.as_deref().unwrap()).unwrap();
    assert_eq!(body["summary"], "Standup moved");
}

/// (b) An event no provider holds yet: its create belongs to the device that made it.
#[test]
fn a_pulled_plain_update_of_an_unbound_event_queues_nothing() {
    let p = Pulled::new();
    let none = Vec::<(String, String)>::new();
    let created = event("evt-1", "Standup", json!({"phone": 1}), Value::Null);
    assert_eq!(
        p.pull(vec![("calendar_event", "evt-1", created)]),
        (none.clone(), 0)
    );
    let edited = event("evt-1", "Standup moved", json!({"phone": 2}), Value::Null);
    assert_eq!(
        p.pull(vec![("calendar_event", "evt-1", edited)]),
        (none, 0),
        "no binding: no create"
    );
}

/// (c) Two desktops hold the binding and pull the same phone edit: both plan the same update of
/// the same event. The first push lands (`etag-2`); the second desktop, once it pulls that push's
/// binding, sends nothing. Had it sent first, Google's 412 merges an equal copy and the resend
/// carries the same body (`calendar_google_push.rs`).
#[test]
fn two_bound_devices_pulling_one_update_push_it_once() {
    let (laptop, desk) = (Pulled::new(), Pulled::new());
    bound_then_phone_edit(&laptop);
    bound_then_phone_edit(&desk);
    let (first, second) = (laptop.plan(), desk.plan());
    assert_eq!(
        (
            &first.action,
            &first.remote_event_id,
            &first.if_match,
            &first.body
        ),
        (
            &second.action,
            &second.remote_event_id,
            &second.if_match,
            &second.body
        ),
        "one update, one remote state"
    );
    let pushed = laptop.push_lands("\"etag-2\"");
    assert_eq!(
        desk.pull(vec![("calendar_binding", "bind-e1", pushed)]),
        (vec![("event".to_owned(), "evt-1".to_owned())], 1),
        "the laptop's binding queues nothing more"
    );
    assert_eq!(desk.plan().action, "none", "Google already holds the edit");
}

/// (d) A landed push rewrites its binding; the device that pulls it must not push again, or two
/// bound devices would answer each other's pushes for ever.
#[test]
fn a_pulled_binding_a_push_wrote_queues_nothing() {
    let (laptop, desk) = (Pulled::new(), Pulled::new());
    bound_then_phone_edit(&laptop);
    let pushed = laptop.push_lands("\"etag-2\"");
    desk.pull(vec![
        (
            "calendar_event",
            "evt-1",
            event("evt-1", "Standup moved", json!({"phone": 2}), Value::Null),
        ),
        (
            "calendar_binding",
            "bind-e1",
            binding("event", "evt-1", "\"etag-1\"", json!({"phone": 1})),
        ),
    ]);
    assert_eq!(
        desk.pull(vec![("calendar_binding", "bind-e1", pushed.clone())]),
        (Vec::new(), 0),
        "a push's binding queues no answering push"
    );
    assert_eq!(
        laptop.pull(vec![("calendar_binding", "bind-e1", pushed)]),
        (Vec::new(), 1),
        "nor does its own binding coming back"
    );
}

fn task(due_time: &str, clock: Value) -> Value {
    json!({
        "id": "task-1", "title": "Ship", "description": null, "projectId": null,
        "dueDate": "2026-09-24", "dueTime": due_time, "completedAt": null, "archivedAt": null,
        "clock": clock, "createdAt": "2026-09-20T08:00:00.000Z",
        "modifiedAt": "2026-09-20T08:00:00.000Z",
    })
}

/// REVIEW-7344 finding 1. Two Google-linked desktops in different zones (Istanbul, New York)
/// pull the phone's plain edits. The event's provider input reads its own zone, so once the
/// laptop's push lands the desk plans nothing. A task's input carries the device's zone: the desk
/// would plan a PATCH even after the laptop's push of the same edit, and each Google write-back
/// moves the due time, so a pulled task update must queue nothing.
#[test]
fn bound_devices_in_different_zones_push_an_event_once_and_a_task_never() {
    let (istanbul, new_york) = (
        || zone("Europe/Istanbul", 3),
        || zone("America/New_York", -5),
    );
    let (laptop, desk) = (Pulled::new(), Pulled::new());
    for device in [&laptop, &desk] {
        bound_then_phone_edit(device);
        device.pull(vec![
            ("task", "task-1", task("09:00", json!({"phone": 1}))),
            (
                "calendar_binding",
                "bind-t1",
                binding("task", "task-1", "\"etag-1\"", json!({"phone": 1})),
            ),
        ]);
        assert_eq!(
            device.pull(vec![("task", "task-1", task("10:00", json!({"phone": 2})))]),
            (vec![("event".to_owned(), "evt-1".to_owned())], 1),
            "the pulled task edit queues nothing"
        );
    }

    let pushed = laptop.push_lands_in(("event", "evt-1"), "bind-e1", istanbul(), "\"etag-2\"");
    desk.pull(vec![("calendar_binding", "bind-e1", pushed)]);
    assert_eq!(
        desk.plan_in(("event", "evt-1"), new_york()).action,
        "none",
        "the event converges across zones"
    );

    let pushed = laptop.push_lands_in(("task", "task-1"), "bind-t1", istanbul(), "\"etag-2\"");
    desk.pull(vec![("calendar_binding", "bind-t1", pushed)]);
    assert_eq!(
        desk.plan_in(("task", "task-1"), new_york()).action,
        "upsert",
        "a queued task would answer the laptop's push with its own (the loop the guard prevents)"
    );
}

/// An all-day `id` from `start` to `end`, as the phone last saved it.
fn all_day(id: &str, title: &str, start: &str, end: &str, clock: Value) -> Value {
    let mut event = event(id, title, clock, Value::Null);
    event["isAllDay"] = json!(true);
    event["startAt"] = json!(start);
    event["endAt"] = json!(end);
    event
}

/// REVIEW-7344-R2. An all-day event made in Istanbul on 24 Sep is stored at Istanbul midnight
/// (`2026-09-23T21:00Z`), and its Google `date` is read in the pushing device's zone: a desk in
/// New York would send 23 Sep and move it on every device, so its pulled edit queues nothing. A
/// UTC-midnight all-day event reads the same day everywhere and still queues.
#[test]
fn a_pulled_edit_of_a_local_midnight_all_day_event_queues_nothing() {
    let desk = Pulled::new();
    let (local, utc_day) = (
        ("2026-09-23T21:00:00.000Z", "2026-09-24T21:00:00.000Z"),
        ("2026-09-24T00:00:00.000Z", "2026-09-25T00:00:00.000Z"),
    );
    let page = |title: &str, clock: u32| -> Page {
        vec![
            (
                "calendar_event",
                "evt-1",
                all_day("evt-1", title, local.0, local.1, json!({"phone": clock})),
            ),
            (
                "calendar_event",
                "evt-3",
                all_day(
                    "evt-3",
                    title,
                    utc_day.0,
                    utc_day.1,
                    json!({"phone": clock}),
                ),
            ),
        ]
    };
    desk.pull(page("Offsite", 1));
    desk.pull(vec![
        (
            "calendar_binding",
            "bind-e1",
            binding("event", "evt-1", "\"etag-1\"", json!({"phone": 1})),
        ),
        ("calendar_binding", "bind-e3", {
            let mut bound = binding("event", "evt-3", "\"etag-1\"", json!({"phone": 1}));
            bound["remoteEventId"] = json!("g-3");
            bound
        }),
    ]);
    assert_eq!(
        desk.pull(page("Offsite (moved room)", 2)),
        (vec![("event".to_owned(), "evt-3".to_owned())], 1),
        "only the zone-independent all-day event"
    );
    let date = |zones| -> Value {
        let body = desk.plan_in(("event", "evt-1"), zones).body.unwrap();
        serde_json::from_str::<Value>(&body).unwrap()["start"]["date"].clone()
    };
    assert_eq!(
        (
            date(zone("Europe/Istanbul", 3)),
            date(zone("America/New_York", -5))
        ),
        (json!("2026-09-24"), json!("2026-09-23")),
        "the shift a New York push would make"
    );
}
