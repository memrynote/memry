//! Pulled calendar merges queue their provider push (#3546, `calendar_providers::pulled_push`).
//! Pages through the core's real `PullLoop`, apply and SQLite, against a scripted server: one
//! creates events and bindings, the next merges with concurrent clocks. Only a merged item with a
//! live binding reaches `calendar_push_queue`, so a pulled merge only ever updates a provider
//! event, and the runner is told once per page that queued.

#[allow(unused_imports)]
use crate::device_key;

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use device_key::with_device_key;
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
fn a_pulled_merge_of_a_bound_item_queues_its_update_and_a_plain_pull_does_not() {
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
                ("task".to_owned(), "task-1".to_owned()),
            ],
            1
        ),
        "the merged bound event and the merged binding's item, one kick; not the plain update"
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
