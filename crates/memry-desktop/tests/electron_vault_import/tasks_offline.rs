//! FIX-6416: an Electron vault with no sync device queues its edits with `_offline` ticks, both
//! a vault never signed in and one signed out (`session-teardown.ts:120` clears
//! `sync.deviceId`). The import keeps them as Electron wrote them; the first push under the
//! registered device moves them onto it, tick counts kept, in the row and on the wire
//! (`offline-queue-rebind.ts:82-89`). Over the installed vault, the core's `PullLoop`, and
//! `PushCoordinator` with the production `AccountSealer` against a scripted server.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

use memry_core::api::errors::TransportError;
use memry_core::crypto::sodium;
use memry_core::protocol::account::{AccountSealer, DeviceSigner};
use memry_core::protocol::envelope::{self, EnvelopeError, RecordEnvelope};
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::protocol::types::Declaration;
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::storage::import::DATA_FILE;
use memry_core::storage::open_data;
use memry_core::sync::clock::{VectorClock, clock_of};
use memry_core::sync::field_merge::{TASK_SYNCABLE_FIELDS, merge_fields};
use memry_core::sync::pull::{PullLoop, RecordCipher};
use memry_core::sync::push::PushCoordinator;
use serde_json::{Value, json};

use super::{
    S, SYNCED, Sync, core, int, one, outbox, owned, payload, seed_project, seed_task, text,
};
use crate::inbox_calendar::{inbox_item, seed_never_signed_in};
use crate::{Vault, import};

/// The device the user signs in as after the import.
const NEW_DEVICE: &str = "device-new";
const VAULT_KEY: [u8; 32] = [3; 32];

/// The server: the records the pull serves, and the items each push sent.
#[derive(Default)]
struct Server {
    serve: Mutex<Vec<Value>>,
    plain: Mutex<HashMap<String, Vec<u8>>>,
    pushed: Mutex<Vec<Value>>,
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
            let items: Vec<Value> = self
                .serve
                .lock()
                .unwrap()
                .iter()
                .map(|payload| json!({"id": payload["id"], "type": "task"}))
                .collect();
            return reply(&json!({
                "items": items, "deleted": [], "nextCursor": "9", "hasMore": false,
            }));
        }
        if request.url.contains("/sync/pull") {
            let served = std::mem::take(&mut *self.serve.lock().unwrap());
            let mut plain = self.plain.lock().unwrap();
            let items: Vec<Value> = served
                .into_iter()
                .map(|payload| {
                    let id = payload["id"].as_str().unwrap().to_owned();
                    plain.insert(id.clone(), payload.to_string().into_bytes());
                    json!({
                        "id": id, "type": "task", "operation": "update",
                        "encryptedKey": "AAAA", "keyNonce": "AAAA", "encryptedData": "AAAA",
                        "dataNonce": "AAAA", "signature": "AAAA", "signerDeviceId": "dev-A",
                        "clock": payload["clock"], "serverCursor": 7,
                    })
                })
                .collect();
            return reply(&json!({ "items": items }));
        }
        if request.url.contains("/sync/push") {
            let body: Value = serde_json::from_slice(request.body.as_deref().unwrap()).unwrap();
            let items = body["items"].as_array().unwrap().clone();
            let accepted: Vec<Value> = items.iter().map(|item| item["id"].clone()).collect();
            self.pushed.lock().unwrap().extend(items);
            return reply(&json!({
                "accepted": accepted, "rejected": [], "serverTime": 1, "maxCursor": 1,
            }));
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

/// Signs in as [`NEW_DEVICE`] over the installed vault, pulls `remote` (task payloads another
/// device pushed), then pushes. Returns each pushed task as its plaintext payload.
fn sign_in_pull_and_push(vault: &Vault, remote: Vec<Value>) -> Vec<Value> {
    sign_in_and_push_all(vault, remote)
        .into_iter()
        .filter(|(item, _)| item["type"] == "task")
        .map(|(_, plain)| plain)
        .collect()
}

/// [`sign_in_pull_and_push`] for every type: each pushed item as it went on the wire, with its
/// plaintext payload opened with the signer's public key.
fn sign_in_and_push_all(vault: &Vault, remote: Vec<Value>) -> Vec<(Value, Value)> {
    let db = open_data(&vault.core().join(DATA_FILE)).unwrap();
    let server = Arc::new(Server::default());
    *server.serve.lock().unwrap() = remote;
    let http = Arc::new(HttpClient::new(
        server.clone(),
        "https://sync.example",
        ClientIdentity::new("desktop", "1.2.3").unwrap(),
    ));
    let (public, secret) = sodium::sign_seed_keypair(&[9u8; 32]).unwrap();
    let signer = DeviceSigner::new(NEW_DEVICE, secret.to_vec()).unwrap();
    let pull = PullLoop::new(
        http.clone(),
        db.clone(),
        Declaration::subscribed(),
        Arc::new(Cipher(server.clone())),
    )
    .with_clock_device(NEW_DEVICE);
    let push = PushCoordinator::new(
        http,
        db,
        Declaration::subscribed(),
        Arc::new(AccountSealer::new(VAULT_KEY.to_vec(), signer)),
        NEW_DEVICE,
    );
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        pull.run(1).await.unwrap();
        push.drain_wave().await.unwrap();
    });
    let pushed = std::mem::take(&mut *server.pushed.lock().unwrap());
    pushed
        .into_iter()
        .map(|item| {
            let envelope = envelope::from_json(&item).unwrap();
            let plain = envelope::decrypt(&envelope, &VAULT_KEY, &public).unwrap();
            (item, serde_json::from_slice(&plain).unwrap())
        })
        .collect()
}

fn clocks(payload: &Value) -> BTreeMap<String, VectorClock> {
    serde_json::from_value(payload["fieldClocks"].clone()).unwrap()
}

/// VERIFY-6416 item 1: a task synced as "old" at `{A:3}`, renamed "new" and reprioritised after
/// a sign-out. Device A meanwhile edits only its due date. Pull, merge, push: the rename and the
/// priority survive here and on device A, because their `_offline` ticks reached the push as
/// this device's.
#[test]
fn a_signed_out_edit_is_pushed_under_the_new_device_and_survives_a_concurrent_remote_edit() {
    let mut vault = Vault::new();
    vault.device_id = None;
    let conn = vault.data_conn();
    seed_project(&conn, "p-1", &[], &SYNCED);
    seed_task(
        &conn,
        "t-1",
        &[
            ("title", text("new")),
            ("priority", int(2)),
            ("due_date", text("2026-02-01")),
        ],
        &Sync {
            clock: Some(r#"{"dev-A":3,"_offline":2}"#),
            field_clocks: Some(
                r#"{"title":{"dev-A":3,"_offline":1},"priority":{"_offline":1},"dueDate":{"dev-A":3},"description":{"dev-A":1,"_offline":0}}"#,
            ),
            synced_at: Some(S),
            modified_at: "2026-01-05T00:00:00.000Z",
        },
    );
    drop(conn);
    import(&vault);
    let staged: Value = serde_json::from_str(&payload(&core(&vault), "task", "t-1")).unwrap();

    // What device A pushed meanwhile: the old title and priority, a new due date.
    let mut remote = staged.clone();
    remote["title"] = json!("old");
    remote["priority"] = json!(0);
    remote["dueDate"] = json!("2026-03-01");
    remote["clock"] = json!({"dev-A": 4});
    remote["fieldClocks"] = json!({"title": {"dev-A": 3}, "dueDate": {"dev-A": 4}});
    let pushed = sign_in_pull_and_push(&vault, vec![remote.clone()]);

    let [sent] = pushed.as_slice() else {
        panic!("one task push, got {pushed:?}")
    };
    assert_eq!(
        (&sent["title"], &sent["priority"], &sent["dueDate"]),
        (&json!("new"), &json!(2), &json!("2026-03-01"))
    );
    assert_eq!(sent["clock"], json!({"dev-A": 4, NEW_DEVICE: 2}));
    let sent_clocks = clocks(sent);
    assert_eq!(
        sent_clocks["title"],
        clock_of([("dev-A", 3), (NEW_DEVICE, 1)])
    );
    assert_eq!(sent_clocks["priority"], clock_of([(NEW_DEVICE, 1)]));
    assert_eq!(sent_clocks["dueDate"], clock_of([("dev-A", 4)]));
    assert_eq!(sent_clocks["description"], clock_of([("dev-A", 1)]));
    assert!(!sent.to_string().contains("_offline"), "{sent}");
    // The row holds what was pushed (§6.6), so the pulled echo is no concurrent edit.
    let core = core(&vault);
    let stored: Value = serde_json::from_str(&payload(&core, "task", "t-1")).unwrap();
    assert_eq!(&stored, sent);
    assert_eq!(
        one::<String>(&core, "SELECT clock FROM tasks WHERE id = 't-1'"),
        format!(r#"{{"dev-A":4,"{NEW_DEVICE}":2}}"#)
    );

    // The import wrote the task as Electron wrote it.
    assert_eq!(
        staged["fieldClocks"]["title"],
        json!({"dev-A": 3, "_offline": 1})
    );

    // Device A merges the push: its title and priority, ticked lower, lose.
    let on_a = merge_fields(
        remote.as_object().unwrap(),
        sent.as_object().unwrap(),
        &clocks(&remote),
        &sent_clocks,
        &TASK_SYNCABLE_FIELDS,
    );
    assert_eq!(
        (
            &on_a.merged["title"],
            &on_a.merged["priority"],
            &on_a.merged["dueDate"]
        ),
        (&json!("new"), &json!(2), &json!("2026-03-01"))
    );
}

/// A vault never signed in: its never-synced task goes out as a create under the new device,
/// every `_offline` tick moved onto it with its count, and a real device's entry kept.
#[test]
fn a_never_synced_task_is_created_under_the_new_device_with_its_offline_counts() {
    let mut vault = Vault::new();
    vault.device_id = None;
    let conn = vault.data_conn();
    seed_project(&conn, "p-1", &[], &SYNCED);
    seed_task(
        &conn,
        "t-off",
        &[],
        &Sync {
            clock: Some(r#"{"_offline":2}"#),
            field_clocks: Some(r#"{"title":{"_offline":2},"dueDate":{"dev-A":1,"_offline":1}}"#),
            synced_at: None,
            ..SYNCED
        },
    );
    drop(conn);
    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(outbox(&core(&vault)), owned(&[("task", "t-off", "create")]));
    assert_eq!(
        one::<String>(
            &core(&vault),
            "SELECT field_clocks FROM sync_items WHERE item_id = 't-off'"
        ),
        r#"{"title":{"_offline":2},"dueDate":{"dev-A":1,"_offline":1}}"#
    );

    let pushed = sign_in_pull_and_push(&vault, Vec::new());
    let [sent] = pushed.as_slice() else {
        panic!("one task push, got {pushed:?}")
    };
    assert_eq!(sent["clock"], json!({NEW_DEVICE: 2}));
    assert_eq!(
        clocks(sent),
        BTreeMap::from([
            ("title".to_owned(), clock_of([(NEW_DEVICE, 2)])),
            (
                "dueDate".to_owned(),
                clock_of([("dev-A", 1), (NEW_DEVICE, 1)])
            ),
        ])
    );
    let core = core(&vault);
    assert_eq!(
        one::<String>(&core, "SELECT field_clocks FROM tasks WHERE id = 't-off'"),
        format!(r#"{{"title":{{"{NEW_DEVICE}":2}},"dueDate":{{"dev-A":1,"{NEW_DEVICE}":1}}}}"#)
    );
}

/// #7249 (REVIEW-7251 M2): the rows of a profile that never signed in reach the server through
/// the first push under the new device: each once, as a create, its `_offline` ticks moved onto
/// the device in the row and on the wire, the event's field clocks with them.
#[test]
fn a_never_signed_in_vaults_rows_are_created_once_under_the_new_device() {
    let mut vault = Vault::new();
    vault.device_id = None;
    seed_never_signed_in(&vault.data_conn());
    import(&vault);

    let pushed = sign_in_and_push_all(&vault, Vec::new());
    let mut sent: Vec<String> = pushed
        .iter()
        .map(|(item, _)| {
            format!(
                "{}:{}:{}",
                item["type"].as_str().unwrap(),
                item["id"].as_str().unwrap(),
                item["operation"].as_str().unwrap()
            )
        })
        .collect();
    sent.sort();
    assert_eq!(
        sent,
        [
            "bookmark:bm:create",
            "calendar_binding:bd:create",
            "calendar_event:ev:create",
            "calendar_external_event:x:create",
            "calendar_source:src:create",
            "inbox:edited:create",
            "inbox:page:create",
        ]
    );
    let core = core(&vault);
    for (item, plain) in &pushed {
        let (item_type, id) = (item["type"].as_str().unwrap(), item["id"].as_str().unwrap());
        // `edited` carried one `_offline` tick before the create's own.
        let expected = json!({NEW_DEVICE: if id == "edited" { 2 } else { 1 }});
        assert_eq!(item["clock"], expected, "wire clock of {item_type}:{id}");
        assert_eq!(
            plain["clock"], expected,
            "payload clock of {item_type}:{id}"
        );
        let stored: Value = serde_json::from_str(&payload(&core, item_type, id)).unwrap();
        assert_eq!(stored["clock"], expected, "row clock of {item_type}:{id}");
        assert!(!item.to_string().contains("_offline"), "{item}");
        assert!(!plain.to_string().contains("_offline"), "{plain}");
    }
    let (_, event) = pushed
        .iter()
        .find(|(item, _)| item["type"] == "calendar_event")
        .unwrap();
    let field_clocks = clocks(event);
    assert!(field_clocks.contains_key("title"), "{field_clocks:?}");
    for (field, clock) in &field_clocks {
        assert_eq!(
            clock,
            &clock_of([(NEW_DEVICE, 1)]),
            "field clock of {field}"
        );
    }
    assert!(outbox(&core).is_empty());
}

/// #7249 (REVIEW-7251 M2): an Inbox capture a signed-out profile pushed and then edited goes out
/// as an update whose clock dominates the one the server last saw.
#[test]
fn a_device_less_inbox_capture_edited_after_its_push_goes_out_as_an_update_past_its_clock() {
    let mut vault = Vault::new();
    vault.device_id = None;
    inbox_item(
        &vault.data_conn(),
        "pushed",
        &[
            ("clock", text(r#"{"dev-A":3}"#)),
            ("synced_at", text(S)),
            ("modified_at", text("2026-01-05T00:00:00.000Z")),
        ],
    );
    import(&vault);
    assert_eq!(
        outbox(&core(&vault)),
        owned(&[("inbox", "pushed", "upsert")])
    );

    let pushed = sign_in_and_push_all(&vault, Vec::new());
    let [(item, plain)] = pushed.as_slice() else {
        panic!("one inbox push, got {pushed:?}")
    };
    assert_eq!(
        (&item["type"], &item["id"], &item["operation"]),
        (&json!("inbox"), &json!("pushed"), &json!("update"))
    );
    let expected = json!({"dev-A": 3, NEW_DEVICE: 1});
    assert_eq!(item["clock"], expected);
    assert_eq!(plain["clock"], expected);
    let stored: Value = serde_json::from_str(&payload(&core(&vault), "inbox", "pushed")).unwrap();
    assert_eq!(stored["clock"], expected);
}
