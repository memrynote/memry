//! Integration tests for batched CRDT snapshot pulls (`POST /sync/crdt/snapshots/batch`),
//! pipelined `metadata_pass`, bounded streaming `body_pass`, drop-safe bootstrap
//! re-acquisition, and 100-doc batched SQLite body commits.
//!
//! All assertions count requests, concurrency, SQLite rows, and simulated clock
//! time (`start_paused = true`), never wall-clock upper bounds.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::Notify;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use memry_core::api::errors::{StorageError, TransportError};
use memry_core::crdt::update_log::{self, Namespace};
use memry_core::crypto::sodium;
use memry_core::protocol::crdt_envelope::{self, CrdtMaterial, CrdtRequest};
use memry_core::protocol::envelope::EnvelopeError;
use memry_core::protocol::http::{
    BOOTSTRAP_TOKEN_HEADER, ClientIdentity, HttpClient, TokenProvider,
};
use memry_core::protocol::types::Declaration;
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::storage::{Db, open_data};
use memry_core::sync::body_debt;
use memry_core::sync::body_pull::{BodyPull, CrdtCipher, PackedUpdate, crdt_cursor_scope};
use memry_core::sync::body_step;
use memry_core::sync::bootstrap::{BootstrapClient, MAX_REACQUIRES_ON_RESUME, SessionState};
use memry_core::sync::first_sync::{
    BODY_CONCURRENCY_ELEVATED, FirstSync, FirstSyncLimits, METADATA_CONCURRENCY_ELEVATED,
};
use memry_core::sync::pull::{PullLoop, RecordCipher};
use memry_core::sync::store;
use serde_json::{Value as Json, json};
use yrs::updates::decoder::Decode as _;
use yrs::{Doc, GetString, Transact, Update, WriteTxn, XmlFragment, XmlTextPrelim};

use crate::http_fakes::response;
use crate::support;

const VAULT_KEY: [u8; 32] = [7u8; 32];
const SIGNER: &str = "device-a";
const NOW_MS: i64 = 1_760_000_000_000;

struct FixedToken;

#[async_trait::async_trait]
impl TokenProvider for FixedToken {
    async fn access_token(&self) -> Option<String> {
        Some("test-token".to_owned())
    }
    async fn refresh(&self, _stale: &str) -> Result<String, memry_core::api::errors::ApiError> {
        Ok("test-token".to_owned())
    }
}

struct PlainRecordCipher(HashMap<String, String>);

impl RecordCipher for PlainRecordCipher {
    fn open(
        &self,
        envelope: &memry_core::protocol::envelope::RecordEnvelope,
    ) -> Result<Vec<u8>, EnvelopeError> {
        self.0
            .get(&envelope.id)
            .map(|s| s.as_bytes().to_vec())
            .ok_or(EnvelopeError::SignatureInvalid)
    }
}

struct RealCrdt {
    pub_key: Vec<u8>,
}

impl CrdtCipher for RealCrdt {
    fn open(&self, update: &PackedUpdate<'_>) -> Result<Vec<u8>, EnvelopeError> {
        if update.signer_device_id != Some(SIGNER) {
            return Err(EnvelopeError::SignatureInvalid);
        }
        crdt_envelope::unpack(update.packed, update.doc_id, &VAULT_KEY, &self.pub_key)
    }
}

fn body_update(text: &str) -> Vec<u8> {
    let doc = Doc::new();
    let mut txn = doc.transact_mut();
    let frag = txn.get_or_insert_xml_fragment("prosemirror");
    frag.push_back(&mut txn, XmlTextPrelim::new(text));
    txn.encode_update_v1()
}

fn packed_b64(doc_id: &str, update: &[u8], secret: &[u8]) -> String {
    let packed = crdt_envelope::pack(
        &CrdtRequest {
            note_id: doc_id,
            update,
            vault_key: &VAULT_KEY,
            signing_secret_key: secret,
        },
        &CrdtMaterial::random(),
    )
    .expect("pack");
    BASE64.encode(packed)
}

fn note_text(db: &Db, doc_id: &str) -> String {
    let id = doc_id.to_owned();
    let (snap, updates) = db
        .call_blocking(move |conn| {
            let snap = update_log::snapshot(conn, Namespace::Server, &id).map_err(sf)?;
            let updates = update_log::updates_after(conn, Namespace::Server, &id, 0).map_err(sf)?;
            Ok((snap, updates))
        })
        .expect("read body");
    let doc = Doc::new();
    let mut txn = doc.transact_mut();
    if let Some(s) = snap {
        txn.apply_update(Update::decode_v1(&s.snapshot).expect("snap decode"))
            .expect("snap apply");
    }
    for u in updates {
        txn.apply_update(Update::decode_v1(&u.update_blob).expect("upd decode"))
            .expect("upd apply");
    }
    drop(txn);
    let frag = doc.get_or_insert_xml_fragment("prosemirror");
    frag.get_string(&doc.transact())
}

fn sf(e: impl std::fmt::Display) -> StorageError {
    StorageError::Failed {
        what: e.to_string(),
    }
}

#[derive(Clone)]
struct ServerSnapshot {
    b64: String,
    seq: i64,
    rev: String,
    signer: String,
}

#[derive(Default)]
struct BatchServerState {
    notes: Vec<String>,
    snapshots: HashMap<String, ServerSnapshot>,
    updates: HashMap<String, Vec<(i64, String, String)>>,
    note_body_feed: Vec<Json>,
    routes: BTreeMap<String, usize>,
    pull_tokens: Vec<Option<String>>,
    snapshot_batch_404: bool,
    bootstrap_status: u16,
    /// Cap how many snapshots `POST /sync/crdt/snapshots/batch` serves per call.
    max_snapshots_per_batch: Option<usize>,
    /// Note IDs omitted by `POST /sync/crdt/snapshots/batch` (simulates > 8 MiB single snapshot).
    oversized_in_batch: HashSet<String>,
    /// Inject a transport drop after this many total requests (1-indexed).
    drop_after_requests: Option<usize>,
    /// Remaining 429s to inject on `POST /sync/crdt/snapshots/batch`.
    snapshot_batch_429s: usize,
    bootstrap_issued: usize,
    close_tokens: Vec<Option<String>>,
    /// When set, `POST /sync/pull` parks on this notify until released or aborted.
    pull_hold: Option<(usize, Arc<Notify>, Arc<Notify>)>,
    total_requests: usize,
    pull_in_flight: usize,
    max_pull_in_flight: usize,
    body_in_flight: usize,
    max_body_in_flight: usize,
}

struct ActivePullGuard(Arc<AtomicUsize>);

impl Drop for ActivePullGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

struct BatchServer {
    state: Mutex<BatchServerState>,
    active_pulls: Arc<AtomicUsize>,
    delay_ms: u64,
}

impl BatchServer {
    fn new(delay_ms: u64) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(BatchServerState {
                bootstrap_status: 200,
                ..BatchServerState::default()
            }),
            active_pulls: Arc::new(AtomicUsize::new(0)),
            delay_ms,
        })
    }

    fn seed_snapshots(&self, count: usize, secret: &[u8]) -> HashMap<String, String> {
        let mut s = self.state.lock().unwrap();
        let mut payloads = HashMap::with_capacity(count);
        for i in 0..count {
            let id = format!("note{i:06}");
            s.notes.push(id.clone());
            let upd = body_update(&format!("Body for {id}"));
            s.snapshots.insert(
                id.clone(),
                ServerSnapshot {
                    b64: packed_b64(&id, &upd, secret),
                    seq: 1,
                    rev: format!("rev-{i:06}"),
                    signer: SIGNER.to_owned(),
                },
            );
            payloads.insert(
                id.clone(),
                json!({
                    "title": format!("Title {i}"),
                    "modifiedAt": "2026-09-10T00:00:00.000Z"
                })
                .to_string(),
            );
        }
        payloads
    }

    fn count(&self, route: &str) -> usize {
        *self.state.lock().unwrap().routes.get(route).unwrap_or(&0)
    }

    fn http(self: &Arc<Self>) -> Arc<HttpClient> {
        Arc::new(
            HttpClient::new(
                Arc::clone(self) as Arc<dyn Transport>,
                "https://sync.example",
                ClientIdentity::new("desktop", "1.0.0").expect("id"),
            )
            .with_tokens(Arc::new(FixedToken)),
        )
    }
}

#[async_trait::async_trait]
impl Transport for BatchServer {
    async fn send(&self, req: HttpRequest) -> Result<HttpResponse, TransportError> {
        let path = req
            .url
            .strip_prefix("https://sync.example")
            .unwrap_or(&req.url);
        let clean = path.split('?').next().unwrap_or(path);
        let route = if clean.starts_with("/sync/crdt/snapshot/") {
            format!("{} /sync/crdt/snapshot/:id", req.method)
        } else {
            format!("{} {clean}", req.method)
        };

        let is_pull = route == "POST /sync/pull";
        let is_body = route.contains("/sync/crdt/");
        let _active_pull = is_pull.then(|| {
            self.active_pulls.fetch_add(1, Ordering::SeqCst);
            ActivePullGuard(Arc::clone(&self.active_pulls))
        });

        let pull_hold = {
            let mut s = self.state.lock().unwrap();
            s.total_requests += 1;
            *s.routes.entry(route.clone()).or_insert(0) += 1;
            if let Some(drop_at) = s.drop_after_requests
                && s.total_requests >= drop_at
            {
                return Err(TransportError::Failed {
                    what: "injected drop".to_owned(),
                });
            }
            if is_pull {
                s.pull_tokens
                    .push(req.headers.get(BOOTSTRAP_TOKEN_HEADER).cloned());
                s.pull_in_flight += 1;
                s.max_pull_in_flight = s.max_pull_in_flight.max(s.pull_in_flight);
            }
            if is_body {
                s.body_in_flight += 1;
                s.max_body_in_flight = s.max_body_in_flight.max(s.body_in_flight);
            }
            if is_pull { s.pull_hold.clone() } else { None }
        };

        if let Some((target, ready, release)) = pull_hold {
            if self.active_pulls.load(Ordering::SeqCst) >= target {
                ready.notify_waiters();
            }
            release.notified().await;
        }

        if self.delay_ms > 0 {
            tokio::time::sleep(Duration::from_millis(self.delay_ms)).await;
        }

        let mut s = self.state.lock().unwrap();
        if is_pull {
            s.pull_in_flight -= 1;
        }
        if is_body {
            s.body_in_flight -= 1;
        }

        match (req.method.as_str(), clean) {
            ("POST", "/sync/bootstrap") => match s.bootstrap_status {
                200 => {
                    s.bootstrap_issued += 1;
                    let token = if s.bootstrap_issued == 1 {
                        "boot-tok".to_owned()
                    } else {
                        format!("boot-tok-{}", s.bootstrap_issued)
                    };
                    response(
                        200,
                        &json!({"session": {"token": token, "expiresAt": 4_000_000_000i64}, "tailCursor": 100})
                            .to_string(),
                    )
                }
                status => response(
                    status,
                    &json!({"error": {"code": "BOOTSTRAP_UNAVAILABLE", "message": "unavailable"}})
                        .to_string(),
                ),
            },
            ("POST", "/sync/bootstrap/close") => {
                s.close_tokens
                    .push(req.headers.get(BOOTSTRAP_TOKEN_HEADER).cloned());
                response(200, r#"{"success":true}"#)
            }
            ("GET", "/sync/changes") => {
                let items: Vec<Json> = s
                    .notes
                    .iter()
                    .enumerate()
                    .map(|(i, id)| {
                        json!({"id": id, "type": "note", "version": 1, "modifiedAt": NOW_MS - i as i64})
                    })
                    .collect();
                let mut body = json!({
                    "items": items,
                    "deleted": [],
                    "hasMore": false,
                    "nextCursor": (s.notes.len().max(1)).to_string()
                });
                if !s.note_body_feed.is_empty() {
                    body["noteBodies"] = Json::Array(s.note_body_feed.clone());
                }
                response(200, &body.to_string())
            }
            ("POST", "/sync/pull") => {
                let parsed: Json =
                    serde_json::from_slice(req.body.as_deref().unwrap_or(b"{}")).unwrap();
                let items: Vec<Json> = parsed["itemIds"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(Json::as_str)
                    .map(|id| {
                        json!({
                            "id": id,
                            "type": "note",
                            "operation": "create",
                            "signature": "sig",
                            "signerDeviceId": SIGNER,
                            "blob": {"encryptedKey": "k", "keyNonce": "n", "encryptedData": "d", "dataNonce": "dn"}
                        })
                    })
                    .collect();
                response(200, &json!({"items": items}).to_string())
            }
            ("POST", "/sync/crdt/updates/batch") => {
                let parsed: Json =
                    serde_json::from_slice(req.body.as_deref().unwrap_or(b"{}")).unwrap();
                let mut notes_out = serde_json::Map::new();
                let mut meta_out = serde_json::Map::new();
                for entry in parsed["notes"].as_array().unwrap() {
                    let id = entry["noteId"].as_str().unwrap();
                    let since = entry["since"].as_i64().unwrap_or(0);
                    let upds: Vec<Json> = s
                        .updates
                        .get(id)
                        .into_iter()
                        .flatten()
                        .filter(|(seq, _, _)| *seq > since)
                        .map(|(seq, data, signer)| {
                            json!({"sequenceNum": seq, "data": data, "signerDeviceId": signer})
                        })
                        .collect();
                    let floor = s.snapshots.get(id).map_or(0, |sn| sn.seq);
                    notes_out.insert(
                        id.to_owned(),
                        json!({"updates": upds, "hasMore": false, "floor": floor}),
                    );
                    if let Some(sn) = s.snapshots.get(id) {
                        meta_out.insert(
                            id.to_owned(),
                            json!({"sequenceNum": sn.seq, "revision": sn.rev}),
                        );
                    }
                }
                response(
                    200,
                    &json!({"notes": notes_out, "snapshotMeta": meta_out}).to_string(),
                )
            }
            ("POST", "/sync/crdt/snapshots/batch") => {
                if s.snapshot_batch_429s > 0 {
                    s.snapshot_batch_429s -= 1;
                    return Ok(HttpResponse {
                        status: 429,
                        headers: HashMap::from([("retry-after".to_owned(), "5".to_owned())]),
                        body: br#"{"error":{"code":"RATE_LIMITED","message":"slow"}}"#.to_vec(),
                    });
                }
                if s.snapshot_batch_404 {
                    response(
                        404,
                        r#"{"error":{"code":"NOT_FOUND","message":"no route"}}"#,
                    )
                } else {
                    let parsed: Json =
                        serde_json::from_slice(req.body.as_deref().unwrap_or(b"{}")).unwrap();
                    let ids: Vec<String> = parsed["noteIds"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .filter_map(Json::as_str)
                        .map(str::to_owned)
                        .collect();
                    let mut out = serde_json::Map::new();
                    let mut served = 0usize;
                    let mut truncated = false;
                    for id in ids {
                        if s.oversized_in_batch.contains(&id) {
                            truncated = true;
                            continue;
                        }
                        if s.max_snapshots_per_batch.is_some_and(|cap| served >= cap) {
                            truncated = true;
                            break;
                        }
                        match s.snapshots.get(&id) {
                            Some(sn) => {
                                served += 1;
                                out.insert(
                                    id,
                                    json!({
                                        "snapshot": sn.b64,
                                        "sequenceNum": sn.seq,
                                        "revision": sn.rev,
                                        "signerDeviceId": sn.signer,
                                    }),
                                );
                            }
                            None => {
                                out.insert(id, Json::Null);
                            }
                        }
                    }
                    let body = if truncated {
                        json!({"snapshots": out, "truncated": true})
                    } else {
                        json!({"snapshots": out})
                    };
                    response(200, &body.to_string())
                }
            }
            ("GET", p) if p.starts_with("/sync/crdt/snapshot/") => {
                let id = p.trim_start_matches("/sync/crdt/snapshot/");
                match s.snapshots.get(id) {
                    Some(sn) => response(
                        200,
                        &json!({
                            "snapshot": sn.b64,
                            "sequenceNum": sn.seq,
                            "revision": sn.rev,
                            "signerDeviceId": sn.signer,
                        })
                        .to_string(),
                    ),
                    None => response(200, r#"{"snapshot":null}"#),
                }
            }
            _ => panic!("unhandled test route {route}"),
        }
    }

    fn open_socket(
        &self,
        _request: SocketRequest,
        _listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        Err(TransportError::Failed {
            what: "no sockets".to_owned(),
        })
    }
}

fn build_first_sync(
    db: &Db,
    server: &Arc<BatchServer>,
    payloads: HashMap<String, String>,
    pub_key: Vec<u8>,
    bootstrap: Arc<BootstrapClient>,
) -> FirstSync {
    let http = server.http();
    let pull = Arc::new(
        PullLoop::new(
            Arc::clone(&http),
            db.clone(),
            Declaration::subscribed(),
            Arc::new(PlainRecordCipher(payloads)),
        )
        .with_bootstrap(Arc::clone(&bootstrap)),
    );
    let bodies = Arc::new(
        BodyPull::new(
            http,
            db.clone(),
            Declaration::subscribed(),
            Arc::new(RealCrdt { pub_key }),
        )
        .with_bootstrap(Arc::clone(&bootstrap)),
    );
    FirstSync::new(pull, bodies, db.clone())
        .with_bootstrap(bootstrap)
        .with_limits(FirstSyncLimits::ALL)
}

#[tokio::test(start_paused = true)]
async fn elevated_first_sync_batches_snapshots_pipelines_metadata_and_bounds_concurrency() {
    let dir = support::scratch_dir("batched-first-sync");
    let db = open_data(&dir.path().join("data.db")).expect("db");
    let (pub_key, secret) = sodium::sign_seed_keypair(&[11u8; 32]).expect("kp");
    let server = BatchServer::new(50);
    let payloads = server.seed_snapshots(250, &secret);
    let bootstrap = Arc::new(BootstrapClient::new(server.http()));

    let report = build_first_sync(&db, &server, payloads, pub_key, bootstrap)
        .run(NOW_MS)
        .await
        .expect("first sync");

    assert!(report.elevated);
    assert_eq!(report.metadata_applied, 250);
    assert_eq!(report.bodies.baselines, 250);
    assert_eq!(report.bodies_owed, 0);
    // Regression guard: 250 snapshots -> 5 batch POSTs (50/req), 0 single GETs.
    assert_eq!(server.count("POST /sync/crdt/snapshots/batch"), 5);
    assert_eq!(server.count("GET /sync/crdt/snapshot/:id"), 0);
    assert_eq!(server.count("POST /sync/crdt/updates/batch"), 3);
    assert_eq!(server.count("POST /sync/pull"), 3);

    let st = server.state.lock().unwrap();
    assert!(
        st.max_pull_in_flight > 1 && st.max_pull_in_flight <= METADATA_CONCURRENCY_ELEVATED,
        "metadata_pass pipelined: {}",
        st.max_pull_in_flight
    );
    assert!(
        st.pull_tokens
            .iter()
            .all(|tok| tok.as_deref() == Some("boot-tok")),
        "POST /sync/pull carries bootstrap token"
    );
    assert!(
        st.max_body_in_flight > 1 && st.max_body_in_flight <= BODY_CONCURRENCY_ELEVATED,
        "body_pass bounded streaming: {}",
        st.max_body_in_flight
    );
    drop(st);

    for i in [0, 77, 149, 249] {
        let id = format!("note{i:06}");
        assert_eq!(note_text(&db, &id), format!("Body for {id}"));
    }
}

#[tokio::test]
async fn body_step_and_note_body_feed_batch_50_snapshots_into_one_request() {
    let dir = support::scratch_dir("s3b-50-batch");
    let db = open_data(&dir.path().join("data.db")).expect("db");
    let (pub_key, secret) = sodium::sign_seed_keypair(&[12u8; 32]).expect("kp");
    let server = BatchServer::new(0);
    server.seed_snapshots(50, &secret);

    // 1) body_step with 50 owed snapshot docs -> 1 probe + 1 batch POST, 0 single GETs.
    db.call_blocking(|conn| {
        for i in 0..50 {
            body_debt::owe(conn, &format!("note{i:06}"))?;
        }
        Ok(())
    })
    .expect("owe");
    let bodies = BodyPull::new(
        server.http(),
        db.clone(),
        Declaration::subscribed(),
        Arc::new(RealCrdt {
            pub_key: pub_key.clone(),
        }),
    );
    let step = body_step::run(&db, &bodies).await.expect("body_step");
    assert!(!step.more_due);
    assert_eq!(step.pulled.baselines, 50);
    assert_eq!(server.count("POST /sync/crdt/snapshots/batch"), 1);
    assert_eq!(server.count("GET /sync/crdt/snapshot/:id"), 0);
    assert!(db.call_blocking(|c| body_debt::owed(c)).unwrap().is_empty());

    // 2) note_body_feed delivering 50 updated snapshot refs -> 1 batch POST, 0 single GETs.
    {
        let mut s = server.state.lock().unwrap();
        s.routes.clear();
        for i in 0..50 {
            let id = format!("note{i:06}");
            let upd = body_update(&format!("Updated {id}"));
            let rev = format!("rev-v2-{i:06}");
            s.snapshots.insert(
                id.clone(),
                ServerSnapshot {
                    b64: packed_b64(&id, &upd, &secret),
                    seq: 2,
                    rev: rev.clone(),
                    signer: SIGNER.to_owned(),
                },
            );
            s.note_body_feed.push(json!({
                "noteId": id,
                "op": "snapshot",
                "sequenceNum": 2,
                "revision": rev,
            }));
        }
        s.notes.clear();
    }
    db.call_blocking(|conn| {
        store::write_cursor(conn, store::RECORD_CURSOR_SCOPE, Some("1"), 1)?;
        conn.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, 'done')",
            [memry_core::sync::note_body_feed::META_NOTE_BODY_LEGACY_PULL],
        )
        .map_err(sf)?;
        Ok(())
    })
    .unwrap();
    let pull = PullLoop::new(
        server.http(),
        db.clone(),
        Declaration::subscribed(),
        Arc::new(PlainRecordCipher(HashMap::new())),
    )
    .with_note_bodies(Arc::new(RealCrdt { pub_key }));
    let rep = pull.pull_page().await.expect("feed pull");
    assert_eq!(rep.advanced_documents.len(), 50);
    assert_eq!(server.count("POST /sync/crdt/snapshots/batch"), 1);
    assert_eq!(server.count("GET /sync/crdt/snapshot/:id"), 0);
    assert!(db.call_blocking(|c| body_debt::owed(c)).unwrap().is_empty());
    assert_eq!(note_text(&db, "note000049"), "Updated note000049");
}

#[tokio::test]
async fn older_server_404_latches_fallback_to_single_snapshot_gets() {
    let dir = support::scratch_dir("fallback-404");
    let db = open_data(&dir.path().join("data.db")).expect("db");
    let (pub_key, secret) = sodium::sign_seed_keypair(&[13u8; 32]).expect("kp");
    let server = BatchServer::new(0);
    let payloads = server.seed_snapshots(120, &secret);
    server.state.lock().unwrap().snapshot_batch_404 = true;
    server.state.lock().unwrap().bootstrap_status = 501;
    let bootstrap = Arc::new(BootstrapClient::new(server.http()));

    let report = build_first_sync(&db, &server, payloads, pub_key, bootstrap)
        .run(NOW_MS)
        .await
        .expect("404 fallback");

    assert_eq!(report.bodies.baselines, 120);
    assert_eq!(report.bodies_owed, 0);
    // Latched on chunk 1's first 404: chunk 2 never calls /snapshots/batch again!
    assert_eq!(server.count("POST /sync/crdt/snapshots/batch"), 1);
    assert_eq!(server.count("GET /sync/crdt/snapshot/:id"), 120);
    assert_eq!(note_text(&db, "note000119"), "Body for note000119");
}

#[tokio::test]
async fn truncation_requeues_and_oversized_single_snapshot_falls_back_to_get() {
    let dir = support::scratch_dir("truncation-oversized");
    let db = open_data(&dir.path().join("data.db")).expect("db");
    let (pub_key, secret) = sodium::sign_seed_keypair(&[14u8; 32]).expect("kp");
    let server = BatchServer::new(0);
    let payloads = server.seed_snapshots(50, &secret);
    {
        let mut s = server.state.lock().unwrap();
        s.max_snapshots_per_batch = Some(20);
        s.oversized_in_batch.insert("note000007".to_owned());
        s.oversized_in_batch.insert("note000042".to_owned());
    }
    let bootstrap = Arc::new(BootstrapClient::new(server.http()));

    let report = build_first_sync(&db, &server, payloads, pub_key, bootstrap)
        .run(NOW_MS)
        .await
        .expect("truncation ok");

    assert_eq!(report.bodies.baselines, 50);
    assert_eq!(report.bodies_owed, 0);
    // 48 normal notes served in 3 batch calls (20 + 20 + 8), 4th batch gets 0 progress -> 2 single GETs.
    assert_eq!(server.count("POST /sync/crdt/snapshots/batch"), 4);
    assert_eq!(server.count("GET /sync/crdt/snapshot/:id"), 2);
    assert_eq!(note_text(&db, "note000007"), "Body for note000007");
    assert_eq!(note_text(&db, "note000042"), "Body for note000042");
}

#[tokio::test(start_paused = true)]
async fn mid_sync_drop_reacquires_bootstrap_while_permanent_refusal_never_does() {
    let dir = support::scratch_dir("s5a-drop-reacquire");
    let db = open_data(&dir.path().join("data.db")).expect("db");
    let (pub_key, secret) = sodium::sign_seed_keypair(&[15u8; 32]).expect("kp");
    let server = BatchServer::new(50);
    let payloads = server.seed_snapshots(220, &secret);
    server.state.lock().unwrap().drop_after_requests = Some(3);
    let bootstrap = Arc::new(BootstrapClient::new(server.http()));

    let failed = build_first_sync(
        &db,
        &server,
        payloads.clone(),
        pub_key.clone(),
        Arc::clone(&bootstrap),
    )
    .run(NOW_MS)
    .await;
    assert!(failed.is_err(), "transient mid-sync drop");

    // Heal link and resume on the SAME BootstrapClient (matching SyncDriver!).
    server.state.lock().unwrap().drop_after_requests = None;
    let resumed = build_first_sync(&db, &server, payloads, pub_key, Arc::clone(&bootstrap))
        .run(NOW_MS + 1_000)
        .await
        .expect("resumed ok");

    assert!(
        resumed.elevated,
        "resumed run stays elevated after transient drop"
    );
    assert_eq!(server.count("POST /sync/bootstrap"), 2);
    assert_eq!(resumed.bodies.baselines, 220);

    // Verify 501 permanent refusal never re-arms even across prepare_for_resume().
    let srv501 = BatchServer::new(0);
    srv501.state.lock().unwrap().bootstrap_status = 501;
    let b501 = BootstrapClient::new(srv501.http());
    assert!(!b501.open(1_000).await.elevated());
    assert!(!b501.prepare_for_resume());
    assert_eq!(b501.state(), SessionState::SteadyState);
    assert_eq!(srv501.count("POST /sync/bootstrap"), 1);

    // Verify bounded MAX_REACQUIRES_ON_RESUME cap.
    let srv_ok = BatchServer::new(0);
    let b_cap = BootstrapClient::new(srv_ok.http());
    for _ in 0..MAX_REACQUIRES_ON_RESUME {
        assert!(b_cap.open(1_000).await.elevated());
        b_cap.close().await;
        assert!(b_cap.prepare_for_resume());
    }
    assert!(b_cap.open(1_000).await.elevated());
    b_cap.close().await;
    assert!(!b_cap.prepare_for_resume(), "cap reached");
}

#[tokio::test(start_paused = true)]
async fn shared_429_cooldown_pauses_elevated_snapshot_batch_workers() {
    let dir = support::scratch_dir("shared-429");
    let db = open_data(&dir.path().join("data.db")).expect("db");
    let (pub_key, secret) = sodium::sign_seed_keypair(&[16u8; 32]).expect("kp");
    let server = BatchServer::new(20);
    let payloads = server.seed_snapshots(250, &secret);
    server.state.lock().unwrap().snapshot_batch_429s = 2;
    let bootstrap = Arc::new(BootstrapClient::new(server.http()));

    let start = tokio::time::Instant::now();
    let report = build_first_sync(&db, &server, payloads, pub_key, bootstrap)
        .run(NOW_MS)
        .await
        .expect("429 survived");

    assert!(start.elapsed() >= Duration::from_secs(5));
    assert_eq!(report.bodies.baselines, 250);
    assert_eq!(report.bodies_owed, 0);
}

#[tokio::test]
async fn corrupt_snapshot_is_isolated_and_batch_commit_preserves_stop_at_gap_and_atomicity() {
    let dir = support::scratch_dir("corrupt-and-gap");
    let db = open_data(&dir.path().join("data.db")).expect("db");
    let (pub_key, secret) = sodium::sign_seed_keypair(&[17u8; 32]).expect("kp");
    let server = BatchServer::new(0);
    let payloads = server.seed_snapshots(10, &secret);
    // Corrupt note000005's snapshot signature/base64.
    server
        .state
        .lock()
        .unwrap()
        .snapshots
        .get_mut("note000005")
        .unwrap()
        .b64 = "!!!not-base64!!!".to_owned();
    // Replace note000003 with 3 updates where #2 has an unknown signer (§7.9 stop-at-gap).
    {
        let mut s = server.state.lock().unwrap();
        s.snapshots.remove("note000003");
        s.updates.insert(
            "note000003".to_owned(),
            vec![
                (
                    1,
                    packed_b64("note000003", &body_update("good1"), &secret),
                    SIGNER.to_owned(),
                ),
                (
                    2,
                    packed_b64("note000003", &body_update("bad2"), &secret),
                    "unknown-dev".to_owned(),
                ),
                (
                    3,
                    packed_b64("note000003", &body_update("good3"), &secret),
                    SIGNER.to_owned(),
                ),
            ],
        );
    }
    let bootstrap = Arc::new(BootstrapClient::new(server.http()));

    // First verify atomic rollback on mid-commit failure (temp trigger aborts 5th snapshot insert).
    let trigger_armed = AtomicBool::new(true);
    db.call_blocking(|conn| {
        conn.execute_batch(
            "CREATE TEMP TRIGGER abort_fifth_snap BEFORE INSERT ON yjs_snapshots
             WHEN (SELECT COUNT(*) FROM yjs_snapshots) >= 4
             BEGIN SELECT RAISE(ABORT, 'injected crash'); END;",
        )
        .map_err(sf)
    })
    .unwrap();
    let aborted = build_first_sync(
        &db,
        &server,
        payloads.clone(),
        pub_key.clone(),
        Arc::clone(&bootstrap),
    )
    .run(NOW_MS)
    .await;
    assert!(aborted.is_err(), "chunk commit aborted");
    let snaps_after_abort: i64 = db
        .call_blocking(|conn| {
            conn.query_row("SELECT COUNT(*) FROM yjs_snapshots", [], |r| r.get(0))
                .map_err(sf)
        })
        .unwrap();
    assert_eq!(
        snaps_after_abort, 0,
        "entire 10-doc chunk rolled back atomically"
    );

    // Drop trigger and re-run: all 8 healthy snapshots + note3's pre-gap update land atomically.
    if trigger_armed.swap(false, Ordering::SeqCst) {
        db.call_blocking(|conn| {
            conn.execute_batch("DROP TRIGGER abort_fifth_snap")
                .map_err(sf)
        })
        .unwrap();
    }
    let report = build_first_sync(&db, &server, payloads, pub_key, bootstrap)
        .run(NOW_MS + 1_000)
        .await
        .expect("re-run succeeds");

    assert_eq!(report.bodies.baselines, 8);
    assert_eq!(report.bodies.updates, 1);
    assert!(report.bodies.stopped.contains(&"note000005".to_owned()));
    assert!(report.bodies.stopped.contains(&"note000003".to_owned()));
    assert_eq!(report.bodies_owed, 2);

    // §7.9: note000003 committed update 1 and stopped at cursor 1 (never stepped to 3).
    let cur3 = db
        .call_blocking(|conn| store::read_cursor(conn, &crdt_cursor_scope("note000003")))
        .unwrap();
    assert_eq!(cur3.as_deref(), Some("1"));
    assert_eq!(note_text(&db, "note000003"), "good1");

    // note000005 stayed unadvanced and owed; healthy sibling note000009 landed and settled.
    let cur5 = db
        .call_blocking(|conn| store::read_cursor(conn, &crdt_cursor_scope("note000005")))
        .unwrap();
    assert_eq!(cur5, None);
    assert_eq!(note_text(&db, "note000009"), "Body for note000009");
    assert!(
        !db.call_blocking(|c| body_debt::is_owed(c, "note000009"))
            .unwrap()
    );
}

#[tokio::test]
async fn dropping_pipelined_metadata_pass_aborts_in_flight_tasks_and_allows_immediate_resume() {
    let dir = support::scratch_dir("cancel-metadata-pass-and-resume");
    let db = open_data(&dir.path().join("data.db")).expect("db");
    let (pub_key, secret) = sodium::sign_seed_keypair(&[18u8; 32]).expect("kp");
    let server = BatchServer::new(0);
    let payloads = server.seed_snapshots(400, &secret);
    let ready = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    server.state.lock().unwrap().pull_hold = Some((
        METADATA_CONCURRENCY_ELEVATED,
        Arc::clone(&ready),
        Arc::clone(&release),
    ));
    let bootstrap = Arc::new(BootstrapClient::new(server.http()));

    // Poll the first sync until all 4 pipelined metadata chunks are in flight, then drop it.
    let first = build_first_sync(
        &db,
        &server,
        payloads.clone(),
        pub_key.clone(),
        Arc::clone(&bootstrap),
    );
    {
        let mut run = Box::pin(first.run(NOW_MS));
        tokio::select! {
            _ = &mut run => panic!("run should stay parked on pull_hold"),
            _ = ready.notified() => {}
        }
        assert_eq!(
            server.active_pulls.load(Ordering::SeqCst),
            METADATA_CONCURRENCY_ELEVATED
        );
        // Drop the in-flight first sync future: AbortOnDrop aborts all 4 spawned tasks,
        // and OpenSession::drop synchronously detaches the session before spawning close.
        drop(run);
    }

    // Immediate resume BEFORE any yield must re-arm bootstrap instead of racing spawned close.
    assert!(
        bootstrap.prepare_for_resume(),
        "OpenSession::drop detached session synchronously"
    );

    // Yield to let Tokio drop the aborted fetch_id_chunk tasks and run the spawned close.
    for _ in 0..32 {
        if server.active_pulls.load(Ordering::SeqCst) == 0 {
            break;
        }
        tokio::task::yield_now().await;
    }
    assert_eq!(
        server.active_pulls.load(Ordering::SeqCst),
        0,
        "all 4 spawned metadata_pass tasks aborted on drop"
    );

    // Unblock pulls and run the resumed first sync on the same BootstrapClient.
    server.state.lock().unwrap().pull_hold = None;
    let resumed = build_first_sync(&db, &server, payloads, pub_key, Arc::clone(&bootstrap))
        .run(NOW_MS + 1_000)
        .await
        .expect("resumed ok");
    assert!(
        resumed.elevated,
        "resumed run re-acquired elevation cleanly"
    );
    assert_eq!(resumed.metadata_applied, 400);
    assert_eq!(resumed.bodies.baselines, 400);
    assert_eq!(server.count("POST /sync/bootstrap"), 2);

    let close_tokens = server.state.lock().unwrap().close_tokens.clone();
    assert!(
        close_tokens
            .iter()
            .any(|t| t.as_deref() == Some("boot-tok")),
        "spawned close sent the detached first token: {close_tokens:?}"
    );
    assert!(
        close_tokens
            .iter()
            .any(|t| t.as_deref() == Some("boot-tok-2")),
        "resumed run closed the second token cleanly: {close_tokens:?}"
    );
}

#[tokio::test]
async fn close_on_drop_detaches_session_synchronously_for_immediate_prepare_for_resume() {
    let server = BatchServer::new(0);
    let bootstrap = Arc::new(BootstrapClient::new(server.http()));
    let first = bootstrap.open(1_000).await;
    assert_eq!(
        first.session.as_ref().map(|s| s.token.as_str()),
        Some("boot-tok")
    );

    let guard = bootstrap.close_on_drop();
    drop(guard);

    // Zero yields between drop(guard) and prepare_for_resume() + open():
    assert!(bootstrap.session().is_none());
    assert!(bootstrap.prepare_for_resume());
    let second = bootstrap.open(1_001).await;
    assert_eq!(
        second.session.as_ref().map(|s| s.token.as_str()),
        Some("boot-tok-2")
    );

    // Let the background close_session from the dropped guard execute and prove it
    // sends the first token without clearing the active second session.
    for _ in 0..32 {
        if server.count("POST /sync/bootstrap/close") >= 1 {
            break;
        }
        tokio::task::yield_now().await;
    }
    assert_eq!(
        bootstrap.session().as_ref().map(|s| s.token.as_str()),
        Some("boot-tok-2")
    );
    assert_eq!(
        server.state.lock().unwrap().close_tokens,
        vec![Some("boot-tok".to_owned())]
    );
}
