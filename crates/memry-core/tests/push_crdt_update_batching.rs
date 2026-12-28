//! End-to-end integration tests for `POST /sync/crdt/updates/push-batch` in
//! `PushCoordinator` (notes + journals, 404/405 fallback, partial rejection,
//! dropped-connection idempotent retry, 429 cooldown, 503 halving, 413 quota,
//! #5730 dual-carrier journal delete ordering, and SQLite query-plan guard).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use memry_core::api::errors::{ApiError, StorageError, TransportError};
use memry_core::crdt::snapshot_cadence::SnapshotRequests;
use memry_core::protocol::crdt_envelope::MAX_UPDATE_PAYLOAD_CHARS;
use memry_core::protocol::envelope::EnvelopeError;
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::protocol::types::Declaration;
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::storage::{Db, open_data};
use memry_core::sync::admission::CrdtAdmission;
use memry_core::sync::hardening::body_state::pushes_of;
use memry_core::sync::outbox::{self, Change};
use memry_core::sync::push::{
    CrdtFlushPacing, PendingRecord, PushCoordinator, PushSealer, SnapshotFallback,
    SnapshotFallbackOutcome,
};
use serde_json::{Value as Json, json};
use yrs::{Doc, ReadTxn, Text, Transact};

struct PassthroughSealer;

impl PushSealer for PassthroughSealer {
    fn seal_record(&self, item: &PendingRecord) -> Result<Json, EnvelopeError> {
        Ok(json!({
            "id": item.row.item_id,
            "type": item.row.item_type,
            "operation": match item.operation {
                memry_core::protocol::envelope::SyncOperation::Create => "create",
                memry_core::protocol::envelope::SyncOperation::Update => "update",
                memry_core::protocol::envelope::SyncOperation::Delete => "delete",
            }
        }))
    }

    fn seal_crdt_update(&self, _doc_id: &str, update: &[u8]) -> Result<Vec<u8>, EnvelopeError> {
        Ok(update.to_vec())
    }
}

struct AcceptingSnapshot(Mutex<Vec<String>>);

#[async_trait]
impl SnapshotFallback for AcceptingSnapshot {
    async fn push_snapshot(&self, doc_id: &str) -> Result<SnapshotFallbackOutcome, ApiError> {
        self.0.lock().unwrap().push(doc_id.to_owned());
        Ok(SnapshotFallbackOutcome::Pushed)
    }
}

#[derive(Debug, Default)]
struct TestPacer {
    held: Mutex<HashSet<String>>,
    started: Mutex<Vec<String>>,
    retries: Mutex<Vec<(String, Duration)>>,
}

impl TestPacer {
    fn hold(&self, doc_id: &str) {
        self.held.lock().unwrap().insert(doc_id.to_owned());
    }
}

impl CrdtFlushPacing for TestPacer {
    fn admit(&self, doc_id: &str) -> bool {
        !self.held.lock().unwrap().contains(doc_id)
    }
    fn started(&self, doc_id: &str) {
        self.started.lock().unwrap().push(doc_id.to_owned());
    }
    fn retry_in(&self, doc_id: &str, delay: Duration) {
        self.retries
            .lock()
            .unwrap()
            .push((doc_id.to_owned(), delay));
    }
    fn owes_pull(&self, _doc_id: &str) {}
}

#[derive(Default)]
struct ServerConfig {
    batch_status_override: Option<u16>,
    reject_note_ids: HashSet<String>,
    drop_after_store_remaining: usize,
    inject_429_once: Option<u64>,
    fail_503_above: Option<usize>,
    quota_413_on_batch: bool,
    rtt_ms: u64,
}

struct BatchFakeState {
    config: ServerConfig,
    /// `(note_id) -> Vec<(seq, raw_payload_b64)>` with `#2296` dedup by exact payload string.
    stored_updates: HashMap<String, Vec<(i64, String)>>,
    /// Order in which routes & items arrived (e.g. `"crdt:j2026-05-01"`, `"delete:j2026-05-01"`).
    events: Vec<String>,
    /// Batch sizes received on `POST /sync/crdt/updates/push-batch`, in order.
    batch_sizes: Vec<usize>,
    by_route: BTreeMap<String, usize>,
    in_flight: usize,
    max_in_flight: usize,
}

struct BatchFakeServer {
    state: Arc<Mutex<BatchFakeState>>,
}

impl BatchFakeServer {
    fn new(config: ServerConfig) -> Arc<Self> {
        Arc::new(Self {
            state: Arc::new(Mutex::new(BatchFakeState {
                config,
                stored_updates: HashMap::new(),
                events: Vec::new(),
                batch_sizes: Vec::new(),
                by_route: BTreeMap::new(),
                in_flight: 0,
                max_in_flight: 0,
            })),
        })
    }

    fn batch_sizes(&self) -> Vec<usize> {
        self.state.lock().unwrap().batch_sizes.clone()
    }

    fn clear_503_cap(&self) {
        self.state.lock().unwrap().config.fail_503_above = None;
    }

    fn route_count(&self, route: &str) -> usize {
        *self.state.lock().unwrap().by_route.get(route).unwrap_or(&0)
    }

    fn max_in_flight(&self) -> usize {
        self.state.lock().unwrap().max_in_flight
    }

    fn stored_count(&self, note_id: &str) -> usize {
        self.state
            .lock()
            .unwrap()
            .stored_updates
            .get(note_id)
            .map_or(0, Vec::len)
    }

    fn total_stored_updates(&self) -> usize {
        self.state
            .lock()
            .unwrap()
            .stored_updates
            .values()
            .map(Vec::len)
            .sum()
    }

    fn events(&self) -> Vec<String> {
        self.state.lock().unwrap().events.clone()
    }
}

fn store_dedup(state: &mut BatchFakeState, note_id: &str, updates: &[String]) -> Vec<i64> {
    let entry = state.stored_updates.entry(note_id.to_owned()).or_default();
    let mut seqs = Vec::with_capacity(updates.len());
    for payload in updates {
        if let Some((existing_seq, _)) = entry.iter().find(|(_, p)| p == payload) {
            seqs.push(*existing_seq);
        } else {
            let next_seq = (entry.len() as i64) + 1;
            entry.push((next_seq, payload.clone()));
            seqs.push(next_seq);
        }
    }
    state.events.push(format!("crdt:{note_id}"));
    seqs
}

fn json_resp(status: u16, body: Json, headers: HashMap<String, String>) -> HttpResponse {
    HttpResponse {
        status,
        headers,
        body: serde_json::to_vec(&body).unwrap(),
    }
}

#[async_trait]
impl Transport for BatchFakeServer {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let rtt = {
            let mut s = self.state.lock().unwrap();
            s.in_flight += 1;
            if s.in_flight > s.max_in_flight {
                s.max_in_flight = s.in_flight;
            }
            s.config.rtt_ms
        };
        if rtt > 0 {
            tokio::time::sleep(Duration::from_millis(rtt)).await;
        }

        let path = request
            .url
            .split_once("://")
            .map_or(request.url.as_str(), |(_, rest)| {
                &rest[rest.find('/').unwrap_or(rest.len())..]
            })
            .split('?')
            .next()
            .unwrap_or("/");
        let route_key = format!("{} {path}", request.method);
        let parsed: Json = serde_json::from_slice(request.body.as_deref().unwrap_or(b"{}"))
            .unwrap_or_else(|_| json!({}));

        {
            let mut s = self.state.lock().unwrap();
            s.in_flight = s.in_flight.saturating_sub(1);
            *s.by_route.entry(route_key).or_insert(0) += 1;

            match (request.method.as_str(), path) {
                ("POST", "/sync/crdt/updates/push-batch") => {
                    if let Some(status) = s.config.batch_status_override {
                        Ok(json_resp(
                            status,
                            json!({"error": {"code": "NOT_FOUND", "message": "unsupported"}}),
                            HashMap::new(),
                        ))
                    } else if let Some(retry_s) = s.config.inject_429_once.take() {
                        Ok(json_resp(
                            429,
                            json!({"error": {"code": "RATE_LIMITED", "message": "slow down"}}),
                            HashMap::from([("retry-after".to_owned(), retry_s.to_string())]),
                        ))
                    } else if s.config.quota_413_on_batch {
                        Ok(json_resp(
                            413,
                            json!({"error": {"code": "STORAGE_QUOTA_EXCEEDED", "message": "full"}}),
                            HashMap::new(),
                        ))
                    } else {
                        let items = parsed["items"].as_array().cloned().unwrap_or_default();
                        s.batch_sizes.push(items.len());
                        if s.config.fail_503_above.is_some_and(|cap| items.len() > cap) {
                            Ok(json_resp(
                                503,
                                json!({"error": {"code": "INTERNAL_ERROR", "message": "too big"}}),
                                HashMap::new(),
                            ))
                        } else {
                            let mut results = Vec::with_capacity(items.len());
                            for item in items {
                                let note_id = item["noteId"].as_str().unwrap_or_default();
                                if s.config.reject_note_ids.contains(note_id) {
                                    results.push(json!({
                                        "noteId": note_id,
                                        "accepted": false,
                                        "reason": "VALIDATION_ERROR"
                                    }));
                                    continue;
                                }
                                let updates: Vec<String> = item["updates"]
                                    .as_array()
                                    .into_iter()
                                    .flatten()
                                    .filter_map(Json::as_str)
                                    .map(str::to_owned)
                                    .collect();
                                let seqs = store_dedup(&mut s, note_id, &updates);
                                results.push(json!({
                                    "noteId": note_id,
                                    "accepted": true,
                                    "sequences": seqs
                                }));
                            }
                            if s.config.drop_after_store_remaining > 0 {
                                s.config.drop_after_store_remaining -= 1;
                                Err(TransportError::Failed {
                                    what: "connection dropped after server commit".to_owned(),
                                })
                            } else {
                                Ok(json_resp(
                                    200,
                                    json!({ "results": results }),
                                    HashMap::new(),
                                ))
                            }
                        }
                    }
                }
                ("POST", "/sync/crdt/updates") => {
                    let note_id = parsed["noteId"].as_str().unwrap_or_default();
                    let updates: Vec<String> = parsed["updates"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Json::as_str)
                        .map(str::to_owned)
                        .collect();
                    let seqs = store_dedup(&mut s, note_id, &updates);
                    Ok(json_resp(200, json!({ "sequences": seqs }), HashMap::new()))
                }
                ("POST", "/sync/push") => {
                    let items = parsed["items"].as_array().cloned().unwrap_or_default();
                    let mut accepted = Vec::with_capacity(items.len());
                    for item in items {
                        let id = item["id"].as_str().unwrap_or_default().to_owned();
                        let op = item["operation"].as_str().unwrap_or("update");
                        s.events.push(format!("{op}:{id}"));
                        accepted.push(id);
                    }
                    Ok(json_resp(
                        200,
                        json!({
                            "accepted": accepted,
                            "rejected": [],
                            "serverTime": 1,
                            "maxCursor": 1
                        }),
                        HashMap::new(),
                    ))
                }
                _ => Ok(json_resp(404, json!({}), HashMap::new())),
            }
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

fn scratch_db() -> Db {
    let dir = tempfile::Builder::new()
        .prefix("memry-crdt-upd-batch-")
        .tempdir()
        .expect("tempdir")
        .keep();
    open_data(&dir.join("data.db")).expect("open data.db")
}

fn sample_yjs_update(label: &str) -> Vec<u8> {
    let doc = Doc::new();
    let text = doc.get_or_insert_text("body");
    let mut txn = doc.transact_mut();
    text.insert(&mut txn, 0, label);
    drop(txn);
    doc.transact()
        .encode_state_as_update_v1(&yrs::StateVector::default())
}

fn queue_existing_doc(db: &Db, item_type: &str, doc_id: &str, update: Vec<u8>) {
    let item_type = item_type.to_owned();
    let doc_id = doc_id.to_owned();
    db.call_blocking(move |conn| {
        let tx = conn.unchecked_transaction().map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        tx.execute(
            "INSERT OR REPLACE INTO sync_items (item_type, item_id, payload, payload_state, clock, server_cursor, updated_at)
             VALUES (?1, ?2, '{}', 'full', '{\"device-a\":2}', 1, 1)",
            rusqlite::params![item_type, doc_id],
        )
        .map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        outbox::enqueue(&tx, &Change::upsert(&item_type, &doc_id), 1)?;
        outbox::enqueue(&tx, &Change::crdt_update(&item_type, &doc_id, update), 1)?;
        tx.commit().map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        Ok(())
    })
    .expect("queue existing doc");
}

fn outbox_depth(db: &Db) -> usize {
    db.call_blocking(|conn| outbox::depth(conn))
        .expect("outbox depth")
}

fn make_coordinator(
    db: &Db,
    server: Arc<BatchFakeServer>,
    admission: Option<Arc<CrdtAdmission>>,
    requests: Option<Arc<SnapshotRequests>>,
) -> PushCoordinator {
    let http = HttpClient::new(
        server,
        "https://sync.example",
        ClientIdentity::new("desktop", "1.2.3").expect("identity"),
    );
    let mut push = PushCoordinator::new(
        Arc::new(http),
        db.clone(),
        Declaration::subscribed(),
        Arc::new(PassthroughSealer),
        "device-a",
    );
    if let (Some(a), Some(r)) = (admission, requests) {
        push = push.with_crdt_pacing(a, r);
    }
    push
}

#[tokio::test]
async fn single_document_stays_on_single_note_route() {
    let db = scratch_db();
    let server = BatchFakeServer::new(ServerConfig::default());
    let admission = Arc::new(CrdtAdmission::default());
    let requests = Arc::new(SnapshotRequests::default());
    queue_existing_doc(&db, "note", "note_solo", sample_yjs_update("solo edit"));

    let push = make_coordinator(
        &db,
        Arc::clone(&server),
        Some(admission),
        Some(Arc::clone(&requests)),
    );
    let report = push.drain_wave().await.expect("wave");

    assert_eq!(report.crdt_updates, 1);
    assert_eq!(outbox_depth(&db), 0);
    assert_eq!(server.route_count("POST /sync/crdt/updates"), 1);
    assert_eq!(server.route_count("POST /sync/crdt/updates/push-batch"), 0);
    assert_eq!(requests.take_all(), vec!["note_solo".to_owned()]);
}

#[tokio::test(start_paused = true)]
async fn mixed_existing_notes_and_journals_batch_concurrently_in_one_pass() {
    let db = scratch_db();
    let server = BatchFakeServer::new(ServerConfig {
        rtt_ms: 400,
        ..Default::default()
    });
    let admission = Arc::new(CrdtAdmission::default());
    let requests = Arc::new(SnapshotRequests::default());

    for i in 0..100 {
        queue_existing_doc(
            &db,
            "note",
            &format!("note_{i:03}"),
            sample_yjs_update(&format!("note body {i}")),
        );
    }
    for i in 0..25 {
        queue_existing_doc(
            &db,
            "journal",
            &format!("j2026-01-{:02}", (i % 28) + 1),
            sample_yjs_update(&format!("journal body {i}")),
        );
    }

    let push = make_coordinator(
        &db,
        Arc::clone(&server),
        Some(admission),
        Some(Arc::clone(&requests)),
    );
    let report = push.drain_wave().await.expect("single wave");

    assert_eq!(report.crdt_updates, 125);
    assert_eq!(
        outbox_depth(&db),
        0,
        "all 125 notes+journals + records drained in 1 pass"
    );
    assert_eq!(server.route_count("POST /sync/crdt/updates/push-batch"), 3);
    assert_eq!(server.route_count("POST /sync/crdt/updates"), 0);
    assert_eq!(server.route_count("POST /sync/push"), 2);
    assert_eq!(
        server.max_in_flight(),
        2,
        "up to MAX_ACTIVE=2 concurrent batches"
    );
    assert_eq!(server.total_stored_updates(), 125);
    assert_eq!(requests.take_all().len(), 125);
}

#[tokio::test]
async fn legacy_server_404_and_405_latch_fallback_to_single_note_route() {
    for status in [404u16, 405] {
        let db = scratch_db();
        let server = BatchFakeServer::new(ServerConfig {
            batch_status_override: Some(status),
            ..Default::default()
        });
        for i in 0..4 {
            queue_existing_doc(
                &db,
                "note",
                &format!("note_{i}"),
                sample_yjs_update(&format!("v1-{i}")),
            );
        }

        let push = make_coordinator(&db, Arc::clone(&server), None, None);
        let first = push.drain_wave().await.expect("wave 1 fallback");
        assert_eq!(first.crdt_updates, 4);
        assert_eq!(outbox_depth(&db), 0);
        assert_eq!(server.route_count("POST /sync/crdt/updates/push-batch"), 1);
        assert_eq!(server.route_count("POST /sync/crdt/updates"), 4);

        // Second wave must NOT probe push-batch again once latched.
        for i in 0..3 {
            queue_existing_doc(
                &db,
                "note",
                &format!("note_next_{i}"),
                sample_yjs_update(&format!("v2-{i}")),
            );
        }
        let second = push.drain_wave().await.expect("wave 2 latched");
        assert_eq!(second.crdt_updates, 3);
        assert_eq!(server.route_count("POST /sync/crdt/updates/push-batch"), 1);
        assert_eq!(server.route_count("POST /sync/crdt/updates"), 7);
    }
}

#[tokio::test]
async fn partial_rejection_acks_49_good_notes_and_defers_only_the_bad_note() {
    let db = scratch_db();
    let mut reject = HashSet::new();
    reject.insert("note_025".to_owned());
    let server = BatchFakeServer::new(ServerConfig {
        reject_note_ids: reject,
        ..Default::default()
    });
    let pacer = Arc::new(TestPacer::default());
    let requests = Arc::new(SnapshotRequests::default());
    for i in 0..50 {
        let id = format!("note_{i:03}");
        db.call_blocking(move |conn| {
            outbox::commit(
                conn,
                &Change::crdt_update("note", &id, sample_yjs_update(&id)),
                1,
                |_| Ok::<(), StorageError>(()),
            )?;
            Ok(())
        })
        .unwrap();
    }

    let push = make_coordinator(
        &db,
        Arc::clone(&server),
        Some(Arc::new(CrdtAdmission::default())),
        Some(Arc::clone(&requests)),
    )
    .with_crdt_flush(Some(Arc::clone(&pacer) as Arc<dyn CrdtFlushPacing>));

    let report = push.drain_wave().await.expect("partial batch wave");
    assert_eq!(report.crdt_updates, 49);
    assert_eq!(report.rejected, 1);
    assert_eq!(outbox_depth(&db), 1, "only note_025 remains queued");
    assert_eq!(requests.take_all().len(), 49);

    let bad_state = db
        .call_blocking(|conn| pushes_of(conn, "note_025"))
        .unwrap()
        .expect("note_body_sync row");
    assert!(bad_state.failed.is_some());
    assert!(bad_state.confirmed.is_none());

    let retries = pacer.retries.lock().unwrap();
    assert_eq!(retries.len(), 1);
    assert_eq!(retries[0].0, "note_025");
}

#[tokio::test(start_paused = true)]
async fn dropped_connection_after_server_commit_retries_idempotently_with_zero_duplicates() {
    // Part A: single drop after server commit -> HttpClient retries transparently, 0 duplicates.
    {
        let db = scratch_db();
        let server = BatchFakeServer::new(ServerConfig {
            drop_after_store_remaining: 1,
            ..Default::default()
        });
        for i in 0..50 {
            let id = format!("note_{i:03}");
            db.call_blocking(move |conn| {
                outbox::commit(
                    conn,
                    &Change::crdt_update("note", &id, sample_yjs_update(&id)),
                    1,
                    |_| Ok::<(), StorageError>(()),
                )?;
                Ok(())
            })
            .unwrap();
        }
        let push = make_coordinator(&db, Arc::clone(&server), None, None);
        let report = push.drain_wave().await.expect("auto-retry recovers");
        assert_eq!(report.crdt_updates, 50);
        assert_eq!(outbox_depth(&db), 0);
        assert_eq!(server.route_count("POST /sync/crdt/updates/push-batch"), 2);
        assert_eq!(server.total_stored_updates(), 50, "zero duplicate updates");
    }

    // Part B: drop exhausts HttpClient retry budget (4 attempts) -> wave fails with outbox intact,
    // then next wave retries idempotently with 0 duplicate updates on server.
    {
        let db = scratch_db();
        let server = BatchFakeServer::new(ServerConfig {
            drop_after_store_remaining: 4,
            ..Default::default()
        });
        for i in 0..50 {
            let id = format!("note_{i:03}");
            db.call_blocking(move |conn| {
                outbox::commit(
                    conn,
                    &Change::crdt_update("note", &id, sample_yjs_update(&id)),
                    1,
                    |_| Ok::<(), StorageError>(()),
                )?;
                Ok(())
            })
            .unwrap();
        }
        let push = make_coordinator(&db, Arc::clone(&server), None, None);
        let err = push
            .drain_wave()
            .await
            .expect_err("exhausted retries fail wave");
        assert!(err.to_string().contains("connection dropped"));
        assert_eq!(outbox_depth(&db), 50, "all 50 remain in outbox after drop");
        assert_eq!(
            server.total_stored_updates(),
            50,
            "server already committed"
        );

        let retry = push.drain_wave().await.expect("next wave retry succeeds");
        assert_eq!(retry.crdt_updates, 50);
        assert_eq!(outbox_depth(&db), 0);
        assert_eq!(server.total_stored_updates(), 50, "zero duplicate updates");
        for i in 0..50 {
            assert_eq!(server.stored_count(&format!("note_{i:03}")), 1);
        }
    }
}

#[tokio::test(start_paused = true)]
async fn rate_limit_429_holds_remaining_batches_until_retry_after() {
    let db = scratch_db();
    let server = BatchFakeServer::new(ServerConfig {
        inject_429_once: Some(7),
        ..Default::default()
    });
    let admission = Arc::new(CrdtAdmission::default());
    let requests = Arc::new(SnapshotRequests::default());
    for i in 0..60 {
        let id = format!("note_{i:03}");
        db.call_blocking(move |conn| {
            outbox::commit(
                conn,
                &Change::crdt_update("note", &id, sample_yjs_update(&id)),
                1,
                |_| Ok::<(), StorageError>(()),
            )?;
            Ok(())
        })
        .unwrap();
    }

    let push = make_coordinator(
        &db,
        Arc::clone(&server),
        Some(Arc::clone(&admission)),
        Some(Arc::clone(&requests)),
    );
    let err = push.drain_wave().await;
    assert!(err.is_err(), "429 fails the wave");
    assert_eq!(outbox_depth(&db), 60, "no rows acked or deferred on 429");
    let calls_after_429 = server.route_count("POST /sync/crdt/updates/push-batch");
    assert_eq!(calls_after_429, 1);

    // During cooldown: zero new CRDT calls.
    push.drain_wave().await.expect("cooldown skips cleanly");
    assert_eq!(
        server.route_count("POST /sync/crdt/updates/push-batch"),
        calls_after_429
    );

    tokio::time::sleep(Duration::from_secs(7)).await;
    assert!(admission.take_resume());
    let ok = push.drain_wave().await.expect("resumes after retry-after");
    assert_eq!(ok.crdt_updates, 60);
    assert_eq!(outbox_depth(&db), 0);
    assert_eq!(requests.take_all().len(), 60);
}

#[tokio::test]
async fn server_503_halves_batch_ceiling_and_413_quota_defers_batch() {
    // Part A: 503 above 25 halves 50 -> 25 and drains cleanly.
    let db = scratch_db();
    let server = BatchFakeServer::new(ServerConfig {
        fail_503_above: Some(25),
        ..Default::default()
    });
    for i in 0..50 {
        let id = format!("note_{i:03}");
        db.call_blocking(move |conn| {
            outbox::commit(
                conn,
                &Change::crdt_update("note", &id, sample_yjs_update(&id)),
                1,
                |_| Ok::<(), StorageError>(()),
            )?;
            Ok(())
        })
        .unwrap();
    }
    let push = make_coordinator(&db, Arc::clone(&server), None, None);
    let report = push.drain_wave().await.expect("halving drains");
    assert_eq!(report.crdt_updates, 50);
    assert_eq!(outbox_depth(&db), 0);
    assert_eq!(server.route_count("POST /sync/crdt/updates/push-batch"), 3);

    // Part B: 413 STORAGE_QUOTA_EXCEEDED defers docs with backoff.
    let db2 = scratch_db();
    let server2 = BatchFakeServer::new(ServerConfig {
        quota_413_on_batch: true,
        ..Default::default()
    });
    for i in 0..3 {
        let id = format!("q_{i}");
        db2.call_blocking(move |conn| {
            outbox::commit(
                conn,
                &Change::crdt_update("note", &id, sample_yjs_update(&id)),
                1,
                |_| Ok::<(), StorageError>(()),
            )?;
            Ok(())
        })
        .unwrap();
    }
    let push2 = make_coordinator(&db2, server2, None, None);
    let q_report = push2.drain_wave().await.expect("quota defers cleanly");
    assert_eq!(q_report.rejected, 3);
    assert_eq!(outbox_depth(&db2), 3);
}

#[tokio::test]
async fn dual_carrier_journal_delete_never_overtakes_body_update_under_pacer() {
    let db = scratch_db();
    let server = BatchFakeServer::new(ServerConfig::default());
    let pacer = Arc::new(TestPacer::default());
    let day = "j2026-05-01";
    pacer.hold(day);
    pacer.hold("note_held");

    // #5730 dual-carrier: body update stored as item_type='note', delete stored as item_type='journal'.
    db.call_blocking(move |conn| {
        let tx = conn.unchecked_transaction().map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        tx.execute(
            "INSERT INTO sync_items (item_type, item_id, payload, payload_state, clock, server_cursor, updated_at, deleted_at)
             VALUES ('journal', ?1, '{}', 'full', '{\"device-a\":2}', 1, 1, 1)",
            rusqlite::params![day],
        )
        .map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        outbox::enqueue(
            &tx,
            &Change::crdt_update("note", day, sample_yjs_update("day body")),
            1,
        )?;
        outbox::enqueue(&tx, &Change::delete("journal", day), 2)?;
        outbox::enqueue(
            &tx,
            &Change::crdt_update("note", "note_free", sample_yjs_update("free")),
            1,
        )?;
        outbox::enqueue(
            &tx,
            &Change::crdt_update("note", "note_held", sample_yjs_update("held")),
            1,
        )?;
        tx.commit().map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        Ok(())
    })
    .unwrap();

    let push = make_coordinator(&db, Arc::clone(&server), None, None)
        .with_crdt_flush(Some(Arc::clone(&pacer) as Arc<dyn CrdtFlushPacing>));
    push.drain_wave().await.expect("wave");

    let events = server.events();
    let body_pos = events
        .iter()
        .position(|e| e == &format!("crdt:{day}"))
        .expect("journal body pushed");
    let del_pos = events
        .iter()
        .position(|e| e == &format!("delete:{day}"))
        .expect("journal delete pushed");
    assert!(
        body_pos < del_pos,
        "CRDT body must land before dual-carrier journal delete: {events:?}"
    );
    assert_eq!(server.stored_count("note_held"), 0, "held note waits");
    assert_eq!(server.stored_count("note_free"), 1, "free note rode batch");
}

#[tokio::test]
async fn oversized_and_null_payload_docs_fall_back_while_siblings_batch() {
    let db = scratch_db();
    let server = BatchFakeServer::new(ServerConfig::default());
    let snap = Arc::new(AcceptingSnapshot(Mutex::new(Vec::new())));

    for i in 0..3 {
        let id = format!("ok_{i}");
        db.call_blocking(move |conn| {
            outbox::commit(
                conn,
                &Change::crdt_update("note", &id, sample_yjs_update(&id)),
                1,
                |_| Ok::<(), StorageError>(()),
            )?;
            Ok(())
        })
        .unwrap();
    }
    let big = vec![7u8; MAX_UPDATE_PAYLOAD_CHARS / 4 * 3 + 3];
    db.call_blocking(move |conn| {
        outbox::commit(
            conn,
            &Change::crdt_update("note", "big_doc", big),
            1,
            |_| Ok::<(), StorageError>(()),
        )?;
        conn.execute(
            "INSERT INTO outbox (item_type, item_id, op, payload, enqueued_at)
             VALUES ('note', 'null_doc', 'crdt-update', NULL, 1)",
            [],
        )
        .map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        Ok(())
    })
    .unwrap();

    let push = make_coordinator(&db, Arc::clone(&server), None, None)
        .with_snapshot_fallback(Arc::clone(&snap) as Arc<dyn SnapshotFallback>);
    let report = push.drain_wave().await.expect("mixed fallback wave");

    assert_eq!(outbox_depth(&db), 0);
    assert_eq!(
        report.retired, 1,
        "null_doc retired via single-doc fallback"
    );
    assert_eq!(server.route_count("POST /sync/crdt/updates/push-batch"), 1);
    assert_eq!(server.total_stored_updates(), 3);
    assert_eq!(*snap.0.lock().unwrap(), vec!["big_doc".to_owned()]);
}

#[tokio::test]
async fn halved_ceiling_at_one_recovers_across_wave_boundary() {
    let db = scratch_db();
    // Wave 1: 2 docs queued; server returns 503 on >1 items so ceiling halves 50 -> 1,
    // then answers 2 clean 1-doc probes (clean = 2 < 3, ceiling remains 1 at wave end).
    let server = BatchFakeServer::new(ServerConfig {
        fail_503_above: Some(1),
        ..Default::default()
    });
    for i in 0..2 {
        let id = format!("w1_{i}");
        db.call_blocking(move |conn| {
            outbox::commit(
                conn,
                &Change::crdt_update("note", &id, sample_yjs_update(&id)),
                1,
                |_| Ok::<(), StorageError>(()),
            )?;
            Ok(())
        })
        .unwrap();
    }

    let push = make_coordinator(&db, Arc::clone(&server), None, None);
    let r1 = push.drain_wave().await.expect("wave 1 drains at size 1");
    assert_eq!(r1.crdt_updates, 2);
    assert_eq!(outbox_depth(&db), 0);
    assert_eq!(server.batch_sizes(), vec![2, 1, 1]);
    assert_eq!(server.route_count("POST /sync/crdt/updates"), 0);

    // Wave 2: server healthy again; queue 8 more docs. Must NOT deadlock on single-note
    // fallback: 1-doc probe hits clean=3, raises ceiling 1 -> 2, then batches >= 2 docs.
    server.clear_503_cap();
    for i in 0..8 {
        let id = format!("w2_{i}");
        db.call_blocking(move |conn| {
            outbox::commit(
                conn,
                &Change::crdt_update("note", &id, sample_yjs_update(&id)),
                2,
                |_| Ok::<(), StorageError>(()),
            )?;
            Ok(())
        })
        .unwrap();
    }

    let r2 = push.drain_wave().await.expect("wave 2 recovers batching");
    assert_eq!(r2.crdt_updates, 8);
    assert_eq!(outbox_depth(&db), 0);
    assert_eq!(
        server.route_count("POST /sync/crdt/updates"),
        0,
        "must stay on push-batch and recover ceiling instead of permanently falling back"
    );
    let wave2_sizes = &server.batch_sizes()[3..];
    assert!(
        wave2_sizes.iter().any(|&sz| sz >= 2),
        "ceiling must recover above 1 across wave boundary: {wave2_sizes:?}"
    );
}

#[test]
fn claim_crdt_update_docs_uses_indexed_plans() {
    let db = scratch_db();
    db.call_blocking(|conn| {
        let tx = conn
            .unchecked_transaction()
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
        // Mix 2,000 non-CRDT task rows with 200 note + 50 journal CRDT rows so
        // ANALYZE exercises realistic outbox selectivity.
        for i in 0..2000 {
            let id = format!("task_{i:04}");
            tx.execute(
                "INSERT INTO outbox (item_type, item_id, op, payload, enqueued_at)
                 VALUES ('task', ?1, 'upsert', NULL, 1)",
                rusqlite::params![id],
            )
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
        }
        for i in 0..200 {
            let id = format!("note_{i:04}");
            tx.execute(
                "INSERT INTO outbox (item_type, item_id, op, payload, enqueued_at)
                 VALUES ('note', ?1, 'crdt-update', X'0102', 1)",
                rusqlite::params![id],
            )
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
        }
        for i in 0..50 {
            let id = format!("j2026-01-{:02}_{i:02}", (i % 28) + 1);
            tx.execute(
                "INSERT INTO outbox (item_type, item_id, op, payload, enqueued_at)
                 VALUES ('journal', ?1, 'crdt-update', X'0102', 1)",
                rusqlite::params![id],
            )
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
        }
        tx.commit().map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;

        let check_plans = |phase: &str| {
            let plan1: Vec<String> = conn
                .prepare(
                    "EXPLAIN QUERY PLAN
                     SELECT DISTINCT o.item_id
                       FROM outbox o
                      WHERE o.item_type IN ('note', 'journal')
                        AND o.op = 'crdt-update'
                        AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= 1000)
                        AND o.item_id NOT IN (SELECT value FROM json_each('[]'))
                        AND NOT EXISTS (
                            SELECT 1 FROM outbox held
                             WHERE held.op = 'crdt-update'
                               AND held.item_id = o.item_id
                               AND +held.id < o.id
                               AND held.next_attempt_at IS NOT NULL
                               AND held.next_attempt_at > 1000
                        )
                      ORDER BY o.item_id
                      LIMIT 50",
                )
                .unwrap()
                .query_map([], |r| r.get::<_, String>(3))
                .unwrap()
                .map(Result::unwrap)
                .collect();
            assert!(
                !plan1
                    .iter()
                    .any(|l| l.contains("SCAN o") || l.contains("SCAN outbox")),
                "{phase}: Query 1 must not full-scan outbox: {plan1:?}"
            );
            assert!(
                plan1
                    .iter()
                    .any(|l| l.contains("idx_outbox_crdt_item") || l.contains("outbox_item")),
                "{phase}: Query 1 must use idx_outbox_crdt_item or outbox_item: {plan1:?}"
            );
            assert!(
                plan1.iter().any(|l| l.contains("idx_outbox_crdt_held")),
                "{phase}: Query 1 must use idx_outbox_crdt_held: {plan1:?}"
            );

            let plan2: Vec<String> = conn
                .prepare(
                    "EXPLAIN QUERY PLAN
                     SELECT id, item_type, item_id, op, payload, enqueued_at,
                            attempt_count, last_error, next_attempt_at
                       FROM outbox
                      WHERE item_type IN ('note', 'journal')
                        AND item_id IN (SELECT value FROM json_each('[\"note_0001\"]'))
                        AND op = 'crdt-update'
                        AND (next_attempt_at IS NULL OR next_attempt_at <= 1000)
                        AND NOT EXISTS (
                            SELECT 1 FROM outbox held
                             WHERE held.op = 'crdt-update'
                               AND held.item_id = outbox.item_id
                               AND +held.id < outbox.id
                               AND held.next_attempt_at IS NOT NULL
                               AND held.next_attempt_at > 1000
                        )
                      ORDER BY item_id, id",
                )
                .unwrap()
                .query_map([], |r| r.get::<_, String>(3))
                .unwrap()
                .map(Result::unwrap)
                .collect();
            assert!(
                !plan2.iter().any(|l| l.contains("SCAN outbox")),
                "{phase}: Query 2 must not full-scan outbox: {plan2:?}"
            );
            assert!(
                plan2.iter().any(|l| l.contains("SEARCH outbox USING INDEX idx_outbox_crdt_item")
                    || l.contains("SEARCH outbox USING INDEX outbox_item")),
                "{phase}: Query 2 must seek idx_outbox_crdt_item or outbox_item: {plan2:?}"
            );
            if plan2.iter().any(|l| l.contains("idx_outbox_crdt_item")) {
                assert!(
                    !plan2.iter().any(|l| l.contains("USE TEMP B-TREE")),
                    "{phase}: Query 2 with idx_outbox_crdt_item must not build a temp B-tree: {plan2:?}"
                );
            }
            assert!(
                plan2.iter().any(|l| l.contains("idx_outbox_crdt_held")),
                "{phase}: Query 2 must use idx_outbox_crdt_held: {plan2:?}"
            );
        };

        check_plans("pre-ANALYZE");
        conn.execute_batch("ANALYZE")
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
        check_plans("post-ANALYZE");
        Ok(())
    })
    .unwrap();
}
