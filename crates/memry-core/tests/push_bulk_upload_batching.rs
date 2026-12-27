//! Regression integration tests for bulk CRDT upload batching, concurrent
//! conflict preservation, 503 halving, 429 cooldown, and self-authored re-pull
//! elimination. Counts HTTP requests and asserts exact state/convergence (no
//! wall-clock timing bounds).

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD as BASE64, URL_SAFE_NO_PAD as B64URL};
use memry_core::api::auth::{AuthSession, DeviceDescriptor};
use memry_core::api::errors::{SecureStoreError, StorageError, TransportError};
use memry_core::api::vault::Vault;
use memry_core::crdt::body_edit::BlockEdit;
use memry_core::crdt::registry::UpdateSink;
use memry_core::crdt::{DocumentRegistry, extract_text, update_log};
use memry_core::crypto::keys::derive_vault_key;
use memry_core::crypto::sodium;
use memry_core::domain::{body_write, notes};
use memry_core::protocol::account::{AccountSealer, DeviceSigner};
use memry_core::protocol::auth::DevicePlatform;
use memry_core::protocol::envelope::SyncOperation;
use memry_core::protocol::types::Declaration;
use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::storage::repositories::sync_items::SyncItemRow;
use memry_core::sync::body_debt;
use memry_core::sync::driver::{DriverConfig, PrePushHooks, SyncDriver};
use memry_core::sync::engine::MAX_PAGES_PER_PASS;
use memry_core::sync::first_sync::FirstSyncLimits;
use memry_core::sync::push::{CrdtFlushPacing, PendingRecord, PushSealer};
use memry_core::sync::state::PassTrigger;
use serde_json::{Value, json};
use zeroize::Zeroizing;

const MASTER_KEY: [u8; 32] = [9u8; 32];
const VAULT_ID: &str = "test-bulk-vault";
const NOW_MS: i64 = 1_760_000_000_000;
const BASE_URL: &str = "http://127.0.0.1:19998";

fn vault_key() -> Vec<u8> {
    derive_vault_key(&MASTER_KEY).expect("vault key").to_vec()
}

fn keypair(seed: u8) -> (Vec<u8>, Vec<u8>) {
    let (pk, sk) = sodium::sign_seed_keypair(&[seed; 32]).unwrap();
    (pk.to_vec(), sk.to_vec())
}

fn jwt(device_id: &str) -> String {
    let h = B64URL.encode(br#"{"alg":"EdDSA","typ":"JWT"}"#);
    let p = B64URL.encode(
        serde_json::to_vec(&json!({
            "sub": "user-1",
            "device_id": device_id,
            "exp": 4_102_444_800u64,
            "type": "access",
        }))
        .unwrap(),
    );
    format!("{h}.{p}.sig")
}

#[derive(Default)]
struct MemStore(Mutex<HashMap<SecureStoreKey, Vec<u8>>>);

impl SecureStore for MemStore {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        Ok(self.0.lock().unwrap().get(&key).cloned())
    }
    fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
        self.0.lock().unwrap().insert(key, value);
        Ok(())
    }
    fn delete(&self, key: SecureStoreKey) -> Result<(), SecureStoreError> {
        self.0.lock().unwrap().remove(&key);
        Ok(())
    }
    fn clear(&self) -> Result<(), SecureStoreError> {
        self.0.lock().unwrap().clear();
        Ok(())
    }
}

struct Online;
impl Reachability for Online {
    fn current(&self) -> Reachable {
        Reachable::Wifi
    }
    fn observe(&self, _observer: Arc<dyn ReachabilityObserver>) {}
}

#[derive(Default, Clone)]
struct ServerCfg {
    rtt_ms: u64,
    fail_snapshot_batch_503_above: Option<usize>,
    inject_429_snapshot_batch: usize,
    retry_after_s: u64,
    not_covered_note: Option<String>,
    /// Extra cursor bump injected on a record push to simulate an interleaved foreign write.
    interleave_foreign_after_push_n: Option<usize>,
    /// Drop the connection on the Nth HTTP request (1-indexed).
    drop_on_request_n: Option<usize>,
    /// Return 404 for `POST /sync/crdt/snapshot/batch` (older server).
    snapshot_batch_404: bool,
    /// Return an HTTP status (e.g. 413 or 400) whenever a snapshot batch contains this note id.
    fail_snapshot_batch_status_for_note: Option<(String, u16)>,
}

#[derive(Default)]
struct DocState {
    updates: Vec<(i64, String, String, i64)>,
    snapshot: Option<(i64, String, String, String, i64)>,
}

#[derive(Clone)]
struct RecState {
    id: String,
    item_type: String,
    cursor: i64,
    envelope: Value,
}

#[derive(Default)]
struct State {
    cfg: ServerCfg,
    devices: BTreeMap<String, String>,
    cursor: i64,
    records: Vec<RecState>,
    record_by_id: HashMap<String, usize>,
    crdt: HashMap<String, DocState>,
    note_body_feed: Vec<(i64, Value)>,
    route_counts: BTreeMap<String, usize>,
    in_flight: usize,
    max_in_flight: usize,
    total_requests: usize,
    push_calls: usize,
    foreign_record_to_inject: Option<Value>,
}

struct MockServer {
    state: Arc<Mutex<State>>,
}

impl MockServer {
    fn new(cfg: ServerCfg) -> Arc<Self> {
        Arc::new(Self {
            state: Arc::new(Mutex::new(State {
                cfg,
                ..State::default()
            })),
        })
    }

    fn register(&self, device_id: &str, pk: &[u8]) {
        self.state
            .lock()
            .unwrap()
            .devices
            .insert(device_id.to_owned(), BASE64.encode(pk));
    }

    fn route_count(&self, route: &str) -> usize {
        *self
            .state
            .lock()
            .unwrap()
            .route_counts
            .get(route)
            .unwrap_or(&0)
    }

    fn reset_counts(&self) {
        let mut s = self.state.lock().unwrap();
        s.route_counts.clear();
        s.max_in_flight = 0;
    }

    fn handle(&self, req: &HttpRequest) -> HttpResponse {
        let path = req
            .url
            .split_once("://")
            .map_or(req.url.as_str(), |(_, r)| r);
        let path = path.find('/').map_or("/", |i| &path[i..]);
        let (clean, query) = path.split_once('?').unwrap_or((path, ""));
        let route =
            if clean.starts_with("/sync/crdt/snapshot/") && clean != "/sync/crdt/snapshot/batch" {
                format!("{} /sync/crdt/snapshot/:id", req.method)
            } else {
                format!("{} {clean}", req.method)
            };
        let caller = req
            .headers
            .get("authorization")
            .and_then(|v| v.strip_prefix("Bearer "))
            .and_then(|t| memry_core::protocol::auth::TokenClaims::parse(t).ok())
            .and_then(|c| c.device_id)
            .unwrap_or_else(|| "unknown".to_owned());

        let mut s = self.state.lock().unwrap();
        *s.route_counts.entry(route).or_insert(0) += 1;

        match (req.method.as_str(), clean) {
            ("GET", "/auth/devices") => {
                let devices: Vec<Value> = s
                    .devices
                    .iter()
                    .map(|(id, pk)| json!({ "id": id, "signingPublicKey": pk, "revokedAt": null }))
                    .collect();
                ok_json(&json!({ "devices": devices }))
            }
            ("GET", "/sync/status") => ok_json(&json!({
                "serverTime": NOW_MS / 1000,
                "clientPolicy": { "platform": "desktop", "writesEnabled": true, "minWriteVersion": null }
            })),
            ("GET", "/sync/changes") => {
                let params: HashMap<&str, &str> =
                    query.split('&').filter_map(|p| p.split_once('=')).collect();
                let since: i64 = params
                    .get("cursor")
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(0);
                let limit: usize = params
                    .get("limit")
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(500)
                    .min(500);
                let mut matching: Vec<&RecState> =
                    s.records.iter().filter(|r| r.cursor > since).collect();
                matching.sort_by_key(|r| r.cursor);
                let has_more = matching.len() > limit;
                let slice = &matching[..matching.len().min(limit)];
                let next_cursor = slice
                    .last()
                    .map(|r| r.cursor)
                    .unwrap_or(s.cursor.max(since));
                let items: Vec<Value> = slice
                    .iter()
                    .map(|r| {
                        json!({
                            "id": r.id,
                            "type": r.item_type,
                            "version": 1,
                            "modifiedAt": NOW_MS,
                            "serverCursor": r.cursor,
                        })
                    })
                    .collect();
                let bodies: Vec<Value> = s
                    .note_body_feed
                    .iter()
                    .filter(|(c, _)| *c > since && *c <= next_cursor)
                    .map(|(_, e)| e.clone())
                    .collect();
                ok_json(&json!({
                    "items": items,
                    "deleted": [],
                    "hasMore": has_more,
                    "nextCursor": next_cursor.to_string(),
                    "noteBodies": bodies,
                }))
            }
            ("POST", "/sync/pull") => {
                let body: Value =
                    serde_json::from_slice(req.body.as_deref().unwrap_or(b"{}")).unwrap();
                let ids: Vec<String> = body["itemIds"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect();
                let items: Vec<Value> = ids
                    .iter()
                    .filter_map(|id| {
                        s.record_by_id
                            .get(id)
                            .map(|&i| s.records[i].envelope.clone())
                    })
                    .collect();
                ok_json(&json!({ "items": items }))
            }
            ("POST", "/sync/push") => {
                s.push_calls += 1;
                if s.cfg.interleave_foreign_after_push_n == Some(s.push_calls)
                    && let Some(mut foreign) = s.foreign_record_to_inject.take()
                {
                    s.cursor += 1;
                    let cur = s.cursor;
                    let fid = foreign["id"].as_str().unwrap().to_owned();
                    let ftype = foreign["type"].as_str().unwrap().to_owned();
                    foreign
                        .as_object_mut()
                        .unwrap()
                        .insert("serverCursor".into(), json!(cur));
                    let rec = RecState {
                        id: fid.clone(),
                        item_type: ftype,
                        cursor: cur,
                        envelope: foreign,
                    };
                    if let Some(&idx) = s.record_by_id.get(&fid) {
                        s.records[idx] = rec;
                    } else {
                        let idx = s.records.len();
                        s.records.push(rec);
                        s.record_by_id.insert(fid, idx);
                    }
                }
                let body: Value =
                    serde_json::from_slice(req.body.as_deref().unwrap_or(b"{}")).unwrap();
                let items = body["items"].as_array().cloned().unwrap_or_default();
                let mut accepted = Vec::with_capacity(items.len());
                for mut item in items {
                    let id = item["id"].as_str().unwrap().to_owned();
                    let item_type = item["type"].as_str().unwrap().to_owned();
                    s.cursor += 1;
                    let cur = s.cursor;
                    item.as_object_mut()
                        .unwrap()
                        .insert("serverCursor".into(), json!(cur));
                    let rec = RecState {
                        id: id.clone(),
                        item_type,
                        cursor: cur,
                        envelope: item,
                    };
                    if let Some(&idx) = s.record_by_id.get(&id) {
                        s.records[idx] = rec;
                    } else {
                        let idx = s.records.len();
                        s.records.push(rec);
                        s.record_by_id.insert(id.clone(), idx);
                    }
                    accepted.push(id);
                }
                let max_cursor = s.cursor;
                ok_json(&json!({
                    "accepted": accepted,
                    "rejected": [],
                    "serverTime": NOW_MS / 1000,
                    "maxCursor": max_cursor,
                }))
            }
            ("POST", "/sync/crdt/updates") => {
                let body: Value =
                    serde_json::from_slice(req.body.as_deref().unwrap_or(b"{}")).unwrap();
                let note_id = body["noteId"].as_str().unwrap().to_owned();
                let updates = body["updates"].as_array().cloned().unwrap_or_default();
                let mut seqs = Vec::with_capacity(updates.len());
                let mut feed = Vec::new();
                for upd in updates {
                    let data = upd.as_str().unwrap().to_owned();
                    s.cursor += 1;
                    let cur = s.cursor;
                    let doc = s.crdt.entry(note_id.clone()).or_default();
                    let next_seq = doc
                        .updates
                        .last()
                        .map(|(q, _, _, _)| *q)
                        .into_iter()
                        .chain(doc.snapshot.as_ref().map(|(q, _, _, _, _)| *q))
                        .max()
                        .unwrap_or(0)
                        + 1;
                    doc.updates
                        .push((next_seq, data.clone(), caller.clone(), cur));
                    seqs.push(next_seq);
                    feed.push((
                        cur,
                        json!({
                            "noteId": note_id,
                            "op": "update",
                            "sequenceNum": next_seq,
                            "data": data,
                            "signerDeviceId": caller,
                        }),
                    ));
                }
                s.note_body_feed.extend(feed);
                ok_json(&json!({ "sequences": seqs }))
            }
            ("POST", "/sync/crdt/snapshot/batch") => {
                if s.cfg.snapshot_batch_404 {
                    return HttpResponse {
                        status: 404,
                        headers: HashMap::from([(
                            "content-type".into(),
                            "application/json".into(),
                        )]),
                        body: serde_json::to_vec(&json!({ "code": "NOT_FOUND" })).unwrap(),
                    };
                }
                if s.cfg.inject_429_snapshot_batch > 0 {
                    s.cfg.inject_429_snapshot_batch -= 1;
                    return HttpResponse {
                        status: 429,
                        headers: HashMap::from([
                            ("content-type".into(), "application/json".into()),
                            ("retry-after".into(), s.cfg.retry_after_s.to_string()),
                        ]),
                        body: serde_json::to_vec(
                            &json!({ "code": "RATE_LIMITED", "message": "slow down" }),
                        )
                        .unwrap(),
                    };
                }
                let body: Value =
                    serde_json::from_slice(req.body.as_deref().unwrap_or(b"{}")).unwrap();
                let snaps = body["snapshots"].as_array().cloned().unwrap_or_default();
                if let Some(cap) = s.cfg.fail_snapshot_batch_503_above
                    && snaps.len() > cap
                {
                    return HttpResponse {
                        status: 503,
                        headers: HashMap::from([(
                            "content-type".into(),
                            "application/json".into(),
                        )]),
                        body: serde_json::to_vec(
                            &json!({ "code": "INTERNAL_ERROR", "message": "too big" }),
                        )
                        .unwrap(),
                    };
                }
                if let Some((ref bad_id, status)) = s.cfg.fail_snapshot_batch_status_for_note
                    && snaps
                        .iter()
                        .any(|snap| snap["noteId"].as_str() == Some(bad_id.as_str()))
                {
                    return HttpResponse {
                        status,
                        headers: HashMap::from([(
                            "content-type".into(),
                            "application/json".into(),
                        )]),
                        body: serde_json::to_vec(
                            &json!({ "code": "VALIDATION_ERROR", "message": "bad snapshot" }),
                        )
                        .unwrap(),
                    };
                }
                let not_covered = s.cfg.not_covered_note.clone();
                let mut results = Vec::with_capacity(snaps.len());
                for snap in snaps {
                    let note_id = snap["noteId"].as_str().unwrap().to_owned();
                    if not_covered.as_deref() == Some(note_id.as_str()) {
                        results.push(json!({
                            "noteId": note_id,
                            "accepted": false,
                            "reason": "CRDT_SNAPSHOT_NOT_COVERED",
                            "blockingCursor": s.cursor,
                        }));
                        continue;
                    }
                    let data = snap["snapshot"].as_str().unwrap().to_owned();
                    s.cursor += 1;
                    let cur = s.cursor;
                    let rev = format!("rev-{note_id}-{cur}");
                    let doc = s.crdt.entry(note_id.clone()).or_default();
                    let seq = doc
                        .snapshot
                        .as_ref()
                        .map(|(q, _, _, _, _)| *q)
                        .unwrap_or_else(|| doc.updates.last().map(|(q, _, _, _)| *q).unwrap_or(0));
                    doc.snapshot = Some((seq, rev.clone(), data, caller.clone(), cur));
                    doc.updates.retain(|(q, _, _, _)| *q > seq);
                    s.note_body_feed.push((
                        cur,
                        json!({ "noteId": note_id, "op": "snapshot", "sequenceNum": seq, "revision": rev }),
                    ));
                    results.push(json!({ "noteId": note_id, "accepted": true, "sequenceNum": seq, "revision": rev }));
                }
                ok_json(&json!({ "results": results }))
            }
            ("POST", "/sync/crdt/updates/batch") => {
                let body: Value =
                    serde_json::from_slice(req.body.as_deref().unwrap_or(b"{}")).unwrap();
                let mut notes_out = serde_json::Map::new();
                let mut meta_out = serde_json::Map::new();
                for entry in body["notes"].as_array().cloned().unwrap_or_default() {
                    let note_id = entry["noteId"].as_str().unwrap().to_owned();
                    let since = entry["since"].as_i64().unwrap_or(0);
                    let mut updates = Vec::new();
                    let mut floor = 0i64;
                    if let Some(doc) = s.crdt.get(&note_id) {
                        for (seq, data, signer, _) in &doc.updates {
                            if *seq > since {
                                updates.push(json!({
                                    "sequenceNum": seq,
                                    "data": data,
                                    "createdAt": NOW_MS,
                                    "signerDeviceId": signer,
                                }));
                            }
                        }
                        if let Some((seq, rev, _, _, _)) = &doc.snapshot {
                            floor = *seq;
                            meta_out.insert(
                                note_id.clone(),
                                json!({ "sequenceNum": seq, "revision": rev }),
                            );
                        }
                    }
                    notes_out.insert(
                        note_id,
                        json!({ "updates": updates, "hasMore": false, "floor": floor }),
                    );
                }
                ok_json(&json!({ "notes": notes_out, "snapshotMeta": meta_out }))
            }
            ("GET", p) if p.starts_with("/sync/crdt/snapshot/") => {
                let note_id = p.trim_start_matches("/sync/crdt/snapshot/");
                if let Some(doc) = s.crdt.get(note_id)
                    && let Some((seq, rev, data, signer, _)) = &doc.snapshot
                {
                    ok_json(
                        &json!({ "snapshot": data, "sequenceNum": seq, "revision": rev, "signerDeviceId": signer }),
                    )
                } else {
                    ok_json(&json!({ "snapshot": null }))
                }
            }
            ("GET", "/sync/manifest") => {
                let items: Vec<Value> = s
                    .records
                    .iter()
                    .map(|r| json!({ "id": r.id, "type": r.item_type, "version": 1, "modifiedAt": NOW_MS, "serverCursor": r.cursor }))
                    .collect();
                ok_json(&json!({ "items": items, "hasMore": false, "maxCursor": s.cursor }))
            }
            _ => HttpResponse {
                status: 404,
                headers: HashMap::new(),
                body: b"{}".to_vec(),
            },
        }
    }
}

#[async_trait]
impl Transport for MockServer {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let (rtt, drop_now) = {
            let mut s = self.state.lock().unwrap();
            s.in_flight += 1;
            s.max_in_flight = s.max_in_flight.max(s.in_flight);
            s.total_requests += 1;
            let drop_now = s
                .cfg
                .drop_on_request_n
                .is_some_and(|n| s.total_requests >= n);
            (s.cfg.rtt_ms, drop_now)
        };
        if rtt > 0 {
            tokio::time::sleep(Duration::from_millis(rtt)).await;
        }
        if drop_now {
            self.state.lock().unwrap().in_flight -= 1;
            return Err(TransportError::Failed {
                what: "injected mid-upload drop".into(),
            });
        }
        let resp = self.handle(&request);
        self.state.lock().unwrap().in_flight -= 1;
        Ok(resp)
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

fn ok_json(v: &Value) -> HttpResponse {
    HttpResponse {
        status: 200,
        headers: HashMap::from([("content-type".into(), "application/json".into())]),
        body: serde_json::to_vec(v).unwrap(),
    }
}

fn sf(e: impl std::fmt::Display) -> StorageError {
    StorageError::Failed {
        what: e.to_string(),
    }
}

struct Dev {
    _dir: tempfile::TempDir,
    core: Arc<Vault>,
    session: Arc<AuthSession>,
    device_id: String,
    secret: Vec<u8>,
}

impl Dev {
    fn new(server: &Arc<MockServer>, device_id: &str, seed: u8) -> Self {
        let (pk, sk) = keypair(seed);
        server.register(device_id, &pk);
        let store = Arc::new(MemStore::default());
        store
            .set(SecureStoreKey::DeviceSigningKey, sk.clone())
            .unwrap();
        store
            .set(SecureStoreKey::AccessToken, jwt(device_id).into_bytes())
            .unwrap();
        store
            .set(SecureStoreKey::MasterKey, MASTER_KEY.to_vec())
            .unwrap();
        let dir = tempfile::Builder::new()
            .prefix("bulk-test-")
            .tempdir()
            .unwrap();
        let data = dir.path().join("core");
        std::fs::create_dir_all(&data).unwrap();
        let core = Vault::open("test".into(), data.to_string_lossy().into_owned()).unwrap();
        let vk: [u8; 32] = vault_key().try_into().unwrap();
        core.set_at_rest_key(Some(Zeroizing::new(vk))).unwrap();
        core.bind_server_vault(VAULT_ID).unwrap();
        core.db_handle()
            .call_blocking(|conn| {
                conn.execute(
                    "INSERT OR REPLACE INTO meta (key, value) VALUES ('first_sync.completed', '1')",
                    [],
                )
                .map_err(sf)?;
                Ok(())
            })
            .unwrap();
        let session = Arc::new(
            AuthSession::new(
                Arc::clone(server) as Arc<dyn Transport>,
                store,
                BASE_URL.into(),
                "desktop".into(),
                DeviceDescriptor {
                    name: device_id.into(),
                    platform: DevicePlatform::Macos,
                    form_factor: None,
                    os_version: None,
                    app_version: "1.0.0".into(),
                    vault_id: None,
                },
                None,
            )
            .unwrap(),
        );
        Self {
            _dir: dir,
            core: Arc::new(core),
            session,
            device_id: device_id.into(),
            secret: sk,
        }
    }

    async fn driver(&self) -> SyncDriver {
        self.driver_with_flush(None).await
    }

    async fn driver_with_flush(&self, crdt_flush: Option<Arc<dyn CrdtFlushPacing>>) -> SyncDriver {
        let cfg = DriverConfig {
            declaration: Declaration::subscribed(),
            first_sync: FirstSyncLimits::ALL,
            max_pages_per_pass: MAX_PAGES_PER_PASS,
            vault_root: None,
            own_writes: None,
            crdt_flush,
            pre_push_hooks: PrePushHooks::default(),
        };
        self.core
            .sync_driver(
                Arc::clone(&self.session),
                Arc::new(Online),
                cfg,
                Vec::new(),
                Vec::new(),
            )
            .await
            .unwrap()
    }

    fn seed_fresh_notes(&self, count: usize, with_bodies: bool) {
        let device_id = self.device_id.clone();
        self.core
            .db_handle()
            .call_blocking(move |conn| {
                for i in 0..count {
                    let id = format!("fresh_{i:05}");
                    let title = format!("Note {i}");
                    notes::create(
                        conn,
                        &notes::NewNote {
                            id: &id,
                            title: &title,
                            folder_path: None,
                            content: "",
                            tags: &[],
                            properties: None,
                            emoji: None,
                        },
                        &device_id,
                        NOW_MS,
                    )?
                    .acknowledge();
                    if with_bodies {
                        body_write::edit_block(
                            conn,
                            &id,
                            &BlockEdit::InsertParagraph {
                                after_block_id: None,
                                text: "Fresh body content.".to_owned(),
                                new_block_id: format!("blk_{i:05}"),
                            },
                            &device_id,
                            NOW_MS,
                        )
                        .map_err(sf)?;
                    }
                }
                Ok(())
            })
            .unwrap();
    }

    fn outbox_count(&self) -> i64 {
        self.core
            .db_handle()
            .call_blocking(|conn| {
                conn.query_row("SELECT COUNT(*) FROM outbox", [], |r| r.get(0))
                    .map_err(sf)
            })
            .unwrap()
    }

    fn read_note_text(&self, doc_id: &str) -> String {
        let doc_id = doc_id.to_owned();
        let device_id = self.device_id.clone();
        self.core
            .db_handle()
            .call_blocking(move |conn| {
                let sink: UpdateSink = Arc::new(|_, _| {});
                let doc = DocumentRegistry::new(&device_id, sink)
                    .get_or_open(&doc_id)
                    .map_err(sf)?;
                for blob in update_log::load_plan(conn, &doc_id).map_err(sf)?.blobs() {
                    doc.apply_durable_update(blob).map_err(sf)?;
                }
                extract_text(&doc).map_err(sf)
            })
            .unwrap()
    }
}

#[tokio::test(start_paused = true)]
async fn bulk_fresh_notes_batch_50_per_request_with_max_active_concurrency() {
    let server = MockServer::new(ServerCfg {
        rtt_ms: 600,
        ..ServerCfg::default()
    });
    let dev = Dev::new(&server, "dev-a", 11);
    dev.seed_fresh_notes(100, true);
    let drv = dev.driver().await;
    server.reset_counts();

    let rep = drv.run_pass(PassTrigger::Explicit).await.unwrap();
    assert_eq!(rep.error(), None);
    assert_eq!(dev.outbox_count(), 0);
    assert_eq!(
        server.route_count("POST /sync/crdt/snapshot/batch"),
        2,
        "100 fresh notes -> 2 batches of 50"
    );
    assert_eq!(
        server.route_count("POST /sync/crdt/updates"),
        0,
        "no single-note update POSTs"
    );
    assert_eq!(
        server.state.lock().unwrap().max_in_flight,
        2,
        "MAX_ACTIVE=2 batches run concurrently"
    );
    assert_eq!(server.state.lock().unwrap().crdt.len(), 100);
    assert_eq!(server.state.lock().unwrap().records.len(), 100);
}

#[tokio::test(start_paused = true)]
async fn single_note_edit_stays_on_incremental_updates_route() {
    let server = MockServer::new(ServerCfg::default());
    let dev = Dev::new(&server, "dev-a", 12);
    dev.seed_fresh_notes(1, true);
    let drv = dev.driver().await;
    server.reset_counts();

    let rep = drv.run_pass(PassTrigger::Explicit).await.unwrap();
    assert_eq!(rep.error(), None);
    assert_eq!(server.route_count("POST /sync/crdt/snapshot/batch"), 0);
    assert_eq!(server.route_count("POST /sync/crdt/updates"), 1);
}

#[tokio::test(start_paused = true)]
async fn snapshot_batch_503_halves_and_delivers_all_notes() {
    let server = MockServer::new(ServerCfg {
        fail_snapshot_batch_503_above: Some(10),
        ..ServerCfg::default()
    });
    let dev = Dev::new(&server, "dev-a", 13);
    dev.seed_fresh_notes(50, true);
    let drv = dev.driver().await;
    server.reset_counts();

    let rep = drv.run_pass(PassTrigger::Explicit).await.unwrap();
    assert_eq!(rep.error(), None);
    assert_eq!(dev.outbox_count(), 0);
    assert_eq!(server.state.lock().unwrap().crdt.len(), 50);
    assert!(server.route_count("POST /sync/crdt/snapshot/batch") >= 6);
}

#[tokio::test(start_paused = true)]
async fn snapshot_batch_429_enforces_shared_cooldown_without_retry_storm() {
    let server = MockServer::new(ServerCfg {
        inject_429_snapshot_batch: 1,
        retry_after_s: 5,
        ..ServerCfg::default()
    });
    let dev = Dev::new(&server, "dev-a", 14);
    dev.seed_fresh_notes(100, true);
    let drv = dev.driver().await;
    server.reset_counts();

    let rep1 = drv.run_pass(PassTrigger::Explicit).await.unwrap();
    assert!(rep1.error().is_some(), "429 stops pass");
    let calls_after_429 = server.route_count("POST /sync/crdt/snapshot/batch");

    // Immediate pass during cooldown sends ZERO CRDT requests (records may still go).
    let _ = drv.run_pass(PassTrigger::Explicit).await.unwrap();
    assert_eq!(
        server.route_count("POST /sync/crdt/snapshot/batch"),
        calls_after_429,
        "no retry storm during 429 cooldown"
    );
    assert_eq!(server.route_count("POST /sync/crdt/updates"), 0);

    tokio::time::sleep(Duration::from_secs(5)).await;
    // Cooldown expired: drain all remaining notes cleanly (may take 2 passes
    // because record rows went through during cooldown, so those notes are now
    // server-visible and fall back safely from snapshot-batch to /updates).
    for _ in 0..3 {
        if dev.outbox_count() == 0 {
            break;
        }
        let rep = drv.run_pass(PassTrigger::Explicit).await.unwrap();
        assert_eq!(rep.error(), None);
    }
    assert_eq!(dev.outbox_count(), 0);
    assert_eq!(server.state.lock().unwrap().crdt.len(), 100);
}

#[tokio::test(start_paused = true)]
async fn concurrent_peer_edit_and_not_covered_never_clobber_peer_state() {
    // Part A: 1 already-synced note with a concurrent peer edit + 49 fresh notes.
    let server = MockServer::new(ServerCfg::default());
    let dev_a = Dev::new(&server, "dev-a", 15);
    let dev_b = Dev::new(&server, "dev-b", 16);
    let drv_a = dev_a.driver().await;
    let drv_b = dev_b.driver().await;

    // Seed 1 shared note on A, sync to B so both hold server_cursor + body.
    dev_a.seed_fresh_notes(1, true);
    drv_a.run_pass(PassTrigger::Explicit).await.unwrap();
    drv_b.run_pass(PassTrigger::Explicit).await.unwrap();

    // Both A and B edit `fresh_00000` concurrently via real `body_write::edit_block`!
    dev_a
        .core
        .db_handle()
        .call_blocking(|conn| {
            body_write::edit_block(
                conn,
                "fresh_00000",
                &BlockEdit::InsertParagraph {
                    after_block_id: None,
                    text: "EditA.".to_owned(),
                    new_block_id: "blk_edit_a".to_owned(),
                },
                "dev-a",
                NOW_MS + 1,
            )
            .map_err(sf)?;
            Ok(())
        })
        .unwrap();
    dev_b
        .core
        .db_handle()
        .call_blocking(|conn| {
            body_write::edit_block(
                conn,
                "fresh_00000",
                &BlockEdit::InsertParagraph {
                    after_block_id: None,
                    text: "EditB.".to_owned(),
                    new_block_id: "blk_edit_b".to_owned(),
                },
                "dev-b",
                NOW_MS + 2,
            )
            .map_err(sf)?;
            Ok(())
        })
        .unwrap();
    // B pushes first; A also queues 20 brand-new fresh notes via real `notes::create` + `edit_block`.
    drv_b.run_pass(PassTrigger::Explicit).await.unwrap();
    dev_a
        .core
        .db_handle()
        .call_blocking(|conn| {
            for i in 1..=20 {
                let id = format!("batch_{i:05}");
                notes::create(
                    conn,
                    &notes::NewNote {
                        id: &id,
                        title: &format!("B {i}"),
                        folder_path: None,
                        content: "",
                        tags: &[],
                        properties: None,
                        emoji: None,
                    },
                    "dev-a",
                    NOW_MS,
                )?
                .acknowledge();
                body_write::edit_block(
                    conn,
                    &id,
                    &BlockEdit::InsertParagraph {
                        after_block_id: None,
                        text: "FreshPeerNote.".to_owned(),
                        new_block_id: format!("blk_batch_{i:05}"),
                    },
                    "dev-a",
                    NOW_MS,
                )
                .map_err(sf)?;
            }
            Ok(())
        })
        .unwrap();

    server.reset_counts();
    drv_a.run_pass(PassTrigger::Explicit).await.unwrap();
    assert_eq!(
        server.route_count("POST /sync/crdt/snapshot/batch"),
        1,
        "20 fresh notes batched"
    );
    assert_eq!(
        server.route_count("POST /sync/crdt/updates"),
        1,
        "shared note used additive /updates"
    );

    // Sync both sides and verify exact Yjs convergence!
    drv_b.run_pass(PassTrigger::Explicit).await.unwrap();
    drv_a.run_pass(PassTrigger::Explicit).await.unwrap();
    let text_a = dev_a.read_note_text("fresh_00000");
    let text_b = dev_b.read_note_text("fresh_00000");
    assert!(text_a.contains("EditA."), "A missing EditA: {text_a}");
    assert!(text_a.contains("EditB."), "A missing EditB: {text_a}");
    assert_eq!(text_a, text_b, "both devices converge identically");

    // Part B: per-note CRDT_SNAPSHOT_NOT_COVERED inside /snapshot/batch owes body_debt and falls back to /updates.
    let server2 = MockServer::new(ServerCfg {
        not_covered_note: Some("fresh_00002".into()),
        ..ServerCfg::default()
    });
    let dev2 = Dev::new(&server2, "dev-c", 17);
    dev2.seed_fresh_notes(5, true);
    let drv2 = dev2.driver().await;
    server2.reset_counts();
    drv2.run_pass(PassTrigger::Explicit).await.unwrap();
    assert_eq!(dev2.outbox_count(), 0);
    assert_eq!(server2.route_count("POST /sync/crdt/snapshot/batch"), 1);
    assert_eq!(
        server2.route_count("POST /sync/crdt/updates"),
        1,
        "not-covered note fell back to /updates"
    );
    let owed = dev2
        .core
        .db_handle()
        .call_blocking(|conn| body_debt::is_owed(conn, "fresh_00002"))
        .unwrap();
    assert!(!owed, "pass body_step settled the owed pull");
}

#[tokio::test(start_paused = true)]
async fn self_authored_repull_eliminated_while_foreign_edits_are_still_pulled() {
    let server = MockServer::new(ServerCfg {
        interleave_foreign_after_push_n: Some(52),
        ..ServerCfg::default()
    });
    let dev_a = Dev::new(&server, "dev-a", 18);
    let dev_b = Dev::new(&server, "dev-b", 19);

    // Prepare a valid foreign edit from dev-b targeting `fresh_00000` to inject mid-Pass-2!
    let sealer_b = AccountSealer::new(
        vault_key(),
        DeviceSigner::new("dev-b", dev_b.secret.clone()).unwrap(),
    );
    let foreign_payload = json!({
        "title": "Edited By Foreign Device B",
        "fileType": "markdown",
        "folderPath": "",
        "tags": [],
        "clock": { "dev-a": 1, "dev-b": 2 },
        "createdAt": "2026-01-01T00:00:00.000Z",
        "modifiedAt": "2026-01-02T00:00:00.000Z",
    });
    let foreign_env = sealer_b
        .seal_record(&PendingRecord {
            operation: SyncOperation::Update,
            row: SyncItemRow {
                item_type: "note".into(),
                item_id: "fresh_00000".into(),
                payload: Some(foreign_payload.to_string()),
                payload_state: "full".into(),
                clock: Some(r#"{"dev-a":1,"dev-b":2}"#.into()),
                field_clocks: None,
                server_cursor: None,
                signer_device_id: Some("dev-b".into()),
                updated_at: NOW_MS + 5000,
                deleted_at: None,
                corrupt_reason: None,
                corrupt_at: None,
            },
        })
        .unwrap();
    server.state.lock().unwrap().foreign_record_to_inject = Some(foreign_env);

    // 5,200 records -> Pass 1 pushes 5,000 (50 batches), Pass 2 pulls Pass 1 + pushes remaining 200 (batch 51, 52 where foreign edit interleaves!).
    dev_a.seed_fresh_notes(5_200, false);
    let drv_a = dev_a.driver().await;
    server.reset_counts();

    // Pass 1: pushes 5,000 records contiguously.
    drv_a.run_pass(PassTrigger::Explicit).await.unwrap();
    assert_eq!(server.route_count("POST /sync/push"), 50);
    assert_eq!(server.route_count("POST /sync/pull"), 0);

    // Pass 2: reads Pass 1's 5,000 self-authored refs via GET /changes -> ZERO POST /sync/pull!
    // Then pushes remaining 200 records (push #52 has foreign edit interleaved!).
    drv_a.run_pass(PassTrigger::Explicit).await.unwrap();
    assert_eq!(
        server.route_count("POST /sync/pull"),
        0,
        "Pass 2 must NOT re-pull Pass 1's 5,000 self-authored records"
    );
    assert_eq!(dev_a.outbox_count(), 0);

    // Pass 3: reads Pass 2's changes including the interleaved foreign edit on `fresh_00000` -> MUST pull & apply it!
    drv_a.run_pass(PassTrigger::Explicit).await.unwrap();
    assert!(
        server.route_count("POST /sync/pull") >= 1,
        "interleaved foreign edit must be pulled via POST /sync/pull"
    );
    let title: String = dev_a
        .core
        .db_handle()
        .call_blocking(|conn| {
            conn.query_row(
                "SELECT title FROM notes WHERE id = 'fresh_00000'",
                [],
                |r| r.get(0),
            )
            .map_err(sf)
        })
        .unwrap();
    assert_eq!(title, "Edited By Foreign Device B");
}

#[tokio::test(start_paused = true)]
async fn mid_upload_connection_drop_resumes_cleanly_with_zero_lost_or_duplicate_notes() {
    // 150 fresh notes = 3 snapshot batches (50 each) + 2 record batches.
    // Drop on request #3 (right after GET /changes + 1st snapshot batch -> mid-upload!).
    let server = MockServer::new(ServerCfg {
        rtt_ms: 50,
        drop_on_request_n: Some(3),
        ..ServerCfg::default()
    });
    let dev = Dev::new(&server, "dev-drop", 20);
    dev.seed_fresh_notes(150, true);
    let drv = dev.driver().await;
    server.reset_counts();
    server.state.lock().unwrap().total_requests = 0;

    let rep1 = drv.run_pass(PassTrigger::Explicit).await.unwrap();
    assert!(rep1.error().is_some(), "mid-upload drop surfaces an error");
    assert!(
        dev.outbox_count() > 0,
        "unsent notes remain safely queued in outbox"
    );

    // Reconnect (clear fault) and resume upload.
    server.state.lock().unwrap().cfg.drop_on_request_n = None;
    let rep2 = drv.run_pass(PassTrigger::Explicit).await.unwrap();
    assert_eq!(rep2.error(), None);
    assert_eq!(
        dev.outbox_count(),
        0,
        "all remaining notes drained on resume"
    );
    let st = server.state.lock().unwrap();
    assert_eq!(st.crdt.len(), 150, "all 150 bodies present with zero loss");
    assert_eq!(
        st.records.len(),
        150,
        "all 150 records present with zero duplicates"
    );
}

/// Regression for Finding #1: an already-synced note created empty on Device A
/// (record pushed and acked, `sync_items.server_cursor` still NULL, no
/// `crdt:*` or `note_body_sync` row) MUST NOT be classified as fresh when A
/// later edits it concurrently with B alongside fresh notes.
#[tokio::test(start_paused = true)]
async fn already_synced_empty_note_with_null_server_cursor_never_clobbers_peer_edit() {
    let server = MockServer::new(ServerCfg::default());
    let dev_a = Dev::new(&server, "dev-a", 21);
    let dev_b = Dev::new(&server, "dev-b", 22);
    let drv_a = dev_a.driver().await;
    let drv_b = dev_b.driver().await;

    // A creates 1 empty note via real `notes::create` and pushes its record (Pass 1).
    dev_a.seed_fresh_notes(1, false);
    drv_a.run_pass(PassTrigger::Explicit).await.unwrap();
    // Confirm `server_cursor` on A is still NULL (push_records never stamps it)
    // and `note_body_sync` has no row (no body was ever pushed yet).
    let a_cursor: Option<i64> = dev_a
        .core
        .db_handle()
        .call_blocking(|conn| {
            conn.query_row(
                "SELECT server_cursor FROM sync_items WHERE item_type = 'note' AND item_id = 'fresh_00000'",
                [],
                |r| r.get(0),
            )
            .map_err(sf)
        })
        .unwrap();
    assert_eq!(a_cursor, None);

    // B pulls the empty note, writes "FromPeerB." via real `body_write::edit_block` and pushes it.
    drv_b.run_pass(PassTrigger::Explicit).await.unwrap();
    dev_b
        .core
        .db_handle()
        .call_blocking(|conn| {
            body_write::edit_block(
                conn,
                "fresh_00000",
                &BlockEdit::InsertParagraph {
                    after_block_id: None,
                    text: "FromPeerB.".to_owned(),
                    new_block_id: "blk_peer_b".to_owned(),
                },
                "dev-b",
                NOW_MS + 1,
            )
            .map_err(sf)?;
            Ok(())
        })
        .unwrap();
    drv_b.run_pass(PassTrigger::Explicit).await.unwrap();

    // Concurrently, A edits `fresh_00000` AND creates 49 brand-new notes with bodies.
    dev_a
        .core
        .db_handle()
        .call_blocking(|conn| {
            body_write::edit_block(
                conn,
                "fresh_00000",
                &BlockEdit::InsertParagraph {
                    after_block_id: None,
                    text: "FromDeviceA.".to_owned(),
                    new_block_id: "blk_dev_a".to_owned(),
                },
                "dev-a",
                NOW_MS + 2,
            )
            .map_err(sf)?;
            for i in 1..50 {
                let id = format!("fresh_{i:05}");
                notes::create(
                    conn,
                    &notes::NewNote {
                        id: &id,
                        title: &format!("Note {i}"),
                        folder_path: None,
                        content: "",
                        tags: &[],
                        properties: None,
                        emoji: None,
                    },
                    "dev-a",
                    NOW_MS + 2,
                )?
                .acknowledge();
                body_write::edit_block(
                    conn,
                    &id,
                    &BlockEdit::InsertParagraph {
                        after_block_id: None,
                        text: "Fresh sibling.".to_owned(),
                        new_block_id: format!("blk_sib_{i:05}"),
                    },
                    "dev-a",
                    NOW_MS + 2,
                )
                .map_err(sf)?;
            }
            Ok(())
        })
        .unwrap();

    server.reset_counts();
    let rep = drv_a.run_pass(PassTrigger::Explicit).await.unwrap();
    assert_eq!(rep.error(), None);
    assert_eq!(
        server.route_count("POST /sync/crdt/snapshot/batch"),
        1,
        "49 genuinely fresh notes batch together"
    );
    assert_eq!(
        server.route_count("POST /sync/crdt/updates"),
        1,
        "already-synced `fresh_00000` MUST go through /sync/crdt/updates, never unclaimed snapshot"
    );

    // Server must still hold B's update AND A's update for `fresh_00000` (not pruned!).
    {
        let st = server.state.lock().unwrap();
        let doc = st.crdt.get("fresh_00000").expect("fresh_00000 on server");
        assert!(
            doc.snapshot.is_none(),
            "fresh_00000 must not have been overwritten by an unclaimed snapshot"
        );
        assert_eq!(
            doc.updates.len(),
            2,
            "both peer B's and device A's CRDT updates survived intact"
        );
    }

    // Converge both devices and verify BOTH edits are present on BOTH A and B.
    drv_a.run_pass(PassTrigger::Explicit).await.unwrap();
    drv_b.run_pass(PassTrigger::Explicit).await.unwrap();
    let text_a = dev_a.read_note_text("fresh_00000");
    let text_b = dev_b.read_note_text("fresh_00000");
    assert!(
        text_a.contains("FromPeerB.") && text_a.contains("FromDeviceA."),
        "{text_a:?}"
    );
    assert!(
        text_b.contains("FromPeerB.") && text_b.contains("FromDeviceA."),
        "{text_b:?}"
    );
    assert_eq!(text_a, text_b);
}

#[cfg(feature = "markdown")]
#[tokio::test(start_paused = true)]
async fn adopt_new_creates_batch_eligible_fresh_notes() {
    use memry_core::domain::external_feed::{FeedInput, first_body};
    use memry_core::domain::notes::identity::FileNote;
    use memry_core::domain::notes::new_files::{NewFileNote, adopt_new};
    use memry_core::markdown::convert::api::Converter;
    use memry_core::markdown::schema::callout_types::CalloutTypes;

    let server = MockServer::new(ServerCfg::default());
    let dev = Dev::new(&server, "dev-adopt", 23);
    let converter = Converter::new(CalloutTypes::new(Vec::new()));
    let ids: Vec<String> = (0..50).map(|i| format!("adopted_{i:03}")).collect();
    let paths: Vec<String> = (0..50).map(|i| format!("Adopted {i}.md")).collect();
    let titles: Vec<String> = (0..50).map(|i| format!("Adopted {i}")).collect();
    let contents: Vec<String> = (0..50).map(|i| format!("Adopted body {i}\n")).collect();
    let bodies: Vec<_> = (0..50)
        .map(|i| {
            first_body(
                &converter,
                FeedInput {
                    note_id: &ids[i],
                    markdown: &contents[i],
                    note_path: Some(&paths[i]),
                    writing: None,
                    frontmatter: None,
                    embeds: None,
                },
                "dev-adopt",
            )
            .expect("first_body")
        })
        .collect();
    dev.core
        .db_handle()
        .call_blocking(move |conn| {
            let files: Vec<NewFileNote<'_>> = (0..50)
                .map(|i| NewFileNote {
                    file: FileNote {
                        path: &paths[i],
                        title: &titles[i],
                        folder_path: None,
                        body: &contents[i],
                        aliases: None,
                        properties: None,
                        created_ms: NOW_MS,
                        modified_ms: NOW_MS,
                        electron_db_beside: false,
                    },
                    id: &ids[i],
                    body: &bodies[i],
                })
                .collect();
            let created = adopt_new(conn, &files, "dev-adopt", NOW_MS).map_err(sf)?;
            assert!(created.iter().all(|ok| *ok));
            Ok(())
        })
        .unwrap();

    let drv = dev.driver().await;
    server.reset_counts();
    let rep = drv.run_pass(PassTrigger::Explicit).await.unwrap();
    assert_eq!(rep.error(), None);
    assert_eq!(dev.outbox_count(), 0);
    assert_eq!(server.route_count("POST /sync/crdt/snapshot/batch"), 1);
    assert_eq!(server.route_count("POST /sync/crdt/updates"), 0);
    assert_eq!(server.route_count("POST /sync/crdt/updates/batch"), 0);
    assert_eq!(server.state.lock().unwrap().crdt.len(), 50);
}

#[derive(Debug, Default)]
struct HoldAfterStartPacer {
    held_until: Mutex<HashMap<String, tokio::time::Instant>>,
}

impl CrdtFlushPacing for HoldAfterStartPacer {
    fn admit(&self, doc_id: &str) -> bool {
        let now = tokio::time::Instant::now();
        self.held_until
            .lock()
            .unwrap()
            .get(doc_id)
            .is_none_or(|until| now >= *until)
    }

    fn started(&self, doc_id: &str) {
        self.held_until.lock().unwrap().insert(
            doc_id.to_owned(),
            tokio::time::Instant::now() + Duration::from_secs(1),
        );
    }

    fn retry_in(&self, doc_id: &str, delay: Duration) {
        self.held_until
            .lock()
            .unwrap()
            .insert(doc_id.to_owned(), tokio::time::Instant::now() + delay);
    }

    fn owes_pull(&self, _doc_id: &str) {}
}

/// Regression for Finding #3: with Desktop's `NoteBodyFlush` (1 s hold on
/// `started`), 503 halving, 404 fallback, and per-note
/// `CRDT_SNAPSHOT_NOT_COVERED` fallback must all complete in the SAME wave
/// without stalling on the 1 s flush hold.
#[tokio::test(start_paused = true)]
async fn note_body_flush_pacing_does_not_stall_503_halving_404_or_not_covered_fallback() {
    // Case A: 503 halving with NoteBodyFlush wired.
    {
        let server = MockServer::new(ServerCfg {
            fail_snapshot_batch_503_above: Some(10),
            ..ServerCfg::default()
        });
        let dev = Dev::new(&server, "dev-pacer-503", 24);
        dev.seed_fresh_notes(50, true);
        let pacer = Arc::new(HoldAfterStartPacer::default());
        let drv = dev.driver_with_flush(Some(pacer)).await;
        server.reset_counts();

        let rep = drv.run_pass(PassTrigger::Explicit).await.unwrap();
        assert_eq!(rep.error(), None);
        assert_eq!(
            dev.outbox_count(),
            0,
            "all 50 halved notes drain in one pass"
        );
        assert_eq!(server.state.lock().unwrap().crdt.len(), 50);
    }

    // Case B: 404 (older server) fallback with NoteBodyFlush wired.
    {
        let server = MockServer::new(ServerCfg {
            snapshot_batch_404: true,
            ..ServerCfg::default()
        });
        let dev = Dev::new(&server, "dev-pacer-404", 25);
        dev.seed_fresh_notes(10, true);
        let pacer = Arc::new(HoldAfterStartPacer::default());
        let drv = dev.driver_with_flush(Some(pacer)).await;
        server.reset_counts();

        let rep = drv.run_pass(PassTrigger::Explicit).await.unwrap();
        assert_eq!(rep.error(), None);
        assert_eq!(dev.outbox_count(), 0, "all 10 notes fall back in one pass");
        assert_eq!(server.route_count("POST /sync/crdt/snapshot/batch"), 1);
        assert_eq!(server.route_count("POST /sync/crdt/updates"), 10);
    }

    // Case C: per-note CRDT_SNAPSHOT_NOT_COVERED fallback with NoteBodyFlush wired.
    {
        let server = MockServer::new(ServerCfg {
            not_covered_note: Some("fresh_00000".into()),
            ..ServerCfg::default()
        });
        let dev = Dev::new(&server, "dev-pacer-nc", 26);
        dev.seed_fresh_notes(10, true);
        let pacer = Arc::new(HoldAfterStartPacer::default());
        let drv = dev.driver_with_flush(Some(pacer)).await;
        server.reset_counts();

        let rep = drv.run_pass(PassTrigger::Explicit).await.unwrap();
        assert_eq!(rep.error(), None);
        assert_eq!(
            dev.outbox_count(),
            0,
            "not-covered note falls back in same pass"
        );
        assert_eq!(server.route_count("POST /sync/crdt/updates"), 1);
    }
}

/// Regression for Finding #4: non-quota 413 or 400 on a 1-doc snapshot batch
/// defers that document's outbox row with backoff without failing or wedging
/// the sync pass for healthy notes.
#[tokio::test(start_paused = true)]
async fn single_doc_413_and_400_defer_without_wedging_pass() {
    for status in [413u16, 400u16] {
        let server = MockServer::new(ServerCfg {
            fail_snapshot_batch_status_for_note: Some(("fresh_00002".into(), status)),
            ..ServerCfg::default()
        });
        let dev = Dev::new(&server, &format!("dev-err-{status}"), (status % 200) as u8);
        dev.seed_fresh_notes(5, true);
        let drv = dev.driver().await;
        server.reset_counts();

        let rep = drv.run_pass(PassTrigger::Explicit).await.unwrap();
        assert_eq!(rep.error(), None, "status {status} must not fail the pass");
        // 4 healthy notes landed on server; 1 bad doc's CRDT row is deferred in backoff.
        assert_eq!(
            server.state.lock().unwrap().crdt.len(),
            4,
            "all 4 healthy notes landed despite 1-doc {status}"
        );
        let (bad_attempts, bad_next): (i64, Option<i64>) = dev
            .core
            .db_handle()
            .call_blocking(|conn| {
                conn.query_row(
                    "SELECT attempt_count, next_attempt_at FROM outbox
                      WHERE item_id = 'fresh_00002' AND op = 'crdt-update'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(sf)
            })
            .unwrap();
        assert!(bad_attempts >= 1, "bad doc recorded attempt for {status}");
        assert!(
            bad_next.is_some(),
            "bad doc deferred with backoff for {status}"
        );
    }
}
