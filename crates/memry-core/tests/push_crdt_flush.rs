//! The push wave with a body flush (`with_crdt_flush`, desktop's note-body outbox,
//! `note-body-outbox.ts`): real SQLite, the real `PushCoordinator` and `HttpClient`, a scripted
//! server, and a pacer the test drives.
//!
//! - One flush carries at most 500 rows and 512 KiB of raw update bytes; the rest wait for
//!   the pacer.
//! - Consecutive rows merge into updates of at most 256 KiB, each acked by its own sequence.
//! - A merge that fails sends at most 100 rows unmerged.
//! - A deferred flush tells the pacer when it comes due: 2 s, then twice as long, up to 60 s.
//! - A document with a queued delete is never held.
//! - A body flush (`drain_bodies`, no pull before it) sends CRDT rows alone and never a snapshot:
//!   a row too large for the update route stays queued for a pass that pulls first.

use crate::driver_fakes::Desktop;
#[allow(unused_imports)]
use crate::http_fakes;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use http_fakes::{FakeTransport, body_json, response};
use memry_core::api::errors::{ApiError, StorageError, TransportError};
use memry_core::protocol::crdt_envelope::MAX_UPDATE_PAYLOAD_CHARS;
use memry_core::protocol::envelope::EnvelopeError;
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::protocol::types::Declaration;
use memry_core::seams::transport::HttpResponse;
use memry_core::storage::{Db, open_data};
use memry_core::sync::outbox::{self, Change};
use memry_core::sync::push::{
    CrdtFlushPacing, MAX_FLUSH_PAYLOAD_BYTES, MAX_MERGED_UPDATE_BYTES, PendingRecord,
    PushCoordinator, PushSealer, SnapshotFallback, SnapshotFallbackOutcome,
};
use memry_core::sync::state::PassTrigger;
use serde_json::{Value as Json, json};
use yrs::updates::decoder::Decode;
use yrs::{Doc, GetString, ReadTxn, Text, Transact, Update};

struct Passthrough;

impl PushSealer for Passthrough {
    fn seal_record(&self, item: &PendingRecord) -> Result<Json, EnvelopeError> {
        Ok(json!({ "id": item.row.item_id, "type": item.row.item_type }))
    }

    fn seal_crdt_update(&self, _doc_id: &str, update: &[u8]) -> Result<Vec<u8>, EnvelopeError> {
        Ok(update.to_vec())
    }
}

/// Admits a document until its flush starts, then holds it until [`Pacer::release`].
#[derive(Debug, Default)]
struct Pacer {
    held: Mutex<Vec<String>>,
    asked: Mutex<Vec<String>>,
    started: Mutex<Vec<String>>,
    retries: Mutex<Vec<Duration>>,
    owes_pull: Mutex<Vec<String>>,
}

impl Pacer {
    fn release(&self) {
        self.held.lock().unwrap().clear();
    }

    fn hold(&self, doc_id: &str) {
        self.held.lock().unwrap().push(doc_id.to_owned());
    }
}

impl CrdtFlushPacing for Pacer {
    fn admit(&self, doc_id: &str) -> bool {
        self.asked.lock().unwrap().push(doc_id.to_owned());
        !self.held.lock().unwrap().iter().any(|held| held == doc_id)
    }

    fn started(&self, doc_id: &str) {
        self.started.lock().unwrap().push(doc_id.to_owned());
        self.hold(doc_id);
    }

    fn retry_in(&self, _doc_id: &str, delay: Duration) {
        self.retries.lock().unwrap().push(delay);
    }

    fn owes_pull(&self, doc_id: &str) {
        self.owes_pull.lock().unwrap().push(doc_id.to_owned());
    }
}

/// A snapshot fallback no body flush may reach (chapter 07 §7.13.2 wants this pass's pull).
struct Unreachable;

#[async_trait::async_trait]
impl SnapshotFallback for Unreachable {
    async fn push_snapshot(&self, doc_id: &str) -> Result<SnapshotFallbackOutcome, ApiError> {
        panic!("a body flush pushed a snapshot of {doc_id} with no pull before it");
    }
}

struct Deferring;

#[async_trait::async_trait]
impl SnapshotFallback for Deferring {
    async fn push_snapshot(&self, _doc_id: &str) -> Result<SnapshotFallbackOutcome, ApiError> {
        Ok(SnapshotFallbackOutcome::Transient(
            "the document owes a pull".to_owned(),
        ))
    }
}

fn scratch_db() -> Db {
    let dir = tempfile::Builder::new()
        .prefix("memry-crdt-flush-")
        .tempdir()
        .expect("the scratch directory")
        .keep();
    open_data(&dir.join("data.db")).expect("open data.db")
}

fn coordinator(db: &Db, transport: Arc<FakeTransport>, pacer: &Arc<Pacer>) -> PushCoordinator {
    let http = HttpClient::new(
        transport,
        "https://sync.example",
        ClientIdentity::new("desktop", "1.2.3").expect("a valid identity"),
    );
    PushCoordinator::new(
        Arc::new(http),
        db.clone(),
        Declaration::subscribed(),
        Arc::new(Passthrough),
        "device-a",
    )
    .with_crdt_flush(Some(Arc::clone(pacer) as Arc<dyn CrdtFlushPacing>))
}

fn queue(db: &Db, change: Change) {
    db.call_blocking(move |conn| {
        outbox::commit(conn, &change, 1, |_| Ok::<(), StorageError>(()))?;
        Ok(())
    })
    .expect("queue");
}

/// `count` Yjs updates of one document, each appending `chunk` characters; the text they make.
fn edits(count: usize, chunk: usize) -> (Vec<Vec<u8>>, String) {
    let doc = Doc::new();
    let text = doc.get_or_insert_text("body");
    let mut updates = Vec::with_capacity(count);
    for i in 0..count {
        let before = doc.transact().state_vector();
        let mut txn = doc.transact_mut();
        let len = text.len(&txn);
        let letter = char::from(b'a' + (i % 26) as u8);
        text.insert(&mut txn, len, &letter.to_string().repeat(chunk));
        drop(txn);
        updates.push(doc.transact().encode_state_as_update_v1(&before));
    }
    let content = text.get_string(&doc.transact());
    (updates, content)
}

fn queue_edits(db: &Db, doc_id: &str, updates: &[Vec<u8>]) {
    for update in updates {
        queue(db, Change::crdt_update("note", doc_id, update.clone()));
    }
}

fn queued(db: &Db) -> usize {
    db.call_blocking(|conn| outbox::depth(conn))
        .expect("the depth")
}

fn sequences(count: usize) -> Result<HttpResponse, TransportError> {
    let sequences: Vec<usize> = (1..=count).collect();
    response(200, &json!({ "sequences": sequences }).to_string())
}

/// The updates of each `/sync/crdt/updates` call, decoded.
fn sent_updates(transport: &FakeTransport) -> Vec<Vec<Vec<u8>>> {
    transport
        .calls_to("/sync/crdt/updates")
        .iter()
        .map(|call| {
            body_json(call)["updates"]
                .as_array()
                .expect("updates")
                .iter()
                .map(|update| {
                    BASE64
                        .decode(update.as_str().expect("base64"))
                        .expect("base64")
                })
                .collect()
        })
        .collect()
}

fn applied(updates: &[Vec<u8>]) -> String {
    let doc = Doc::new();
    let text = doc.get_or_insert_text("body");
    let mut txn = doc.transact_mut();
    for update in updates {
        txn.apply_update(Update::decode_v1(update).expect("a v1 update"))
            .expect("applies");
    }
    text.get_string(&txn)
}

#[tokio::test]
async fn six_hundred_rows_flush_as_five_hundred_then_one_hundred_once_the_pacer_admits() {
    let db = scratch_db();
    let (updates, content) = edits(600, 8);
    queue_edits(&db, "n1", &updates);
    let transport = FakeTransport::new(vec![sequences(1), sequences(1)]);
    let pacer = Arc::new(Pacer::default());
    let push = coordinator(&db, transport.clone(), &pacer);

    let first = push.drain_wave().await.expect("the first wave");

    assert_eq!(first.accepted, 500, "one flush carries 500 rows");
    assert_eq!(queued(&db), 100, "the rest wait for the pacer");
    assert_eq!(
        transport.call_count(),
        1,
        "the held document is not flushed again"
    );
    assert_eq!(
        sent_updates(&transport)[0].len(),
        1,
        "500 small rows merge into one update"
    );

    push.drain_wave().await.expect("a wave while held");
    assert_eq!(transport.call_count(), 1, "still held");

    pacer.release();
    let second = push.drain_wave().await.expect("the second wave");

    assert_eq!(second.accepted, 100);
    assert_eq!(queued(&db), 0);
    assert_eq!(*pacer.started.lock().unwrap(), vec!["n1", "n1"]);
    let all: Vec<Vec<u8>> = sent_updates(&transport).concat();
    assert_eq!(
        applied(&all),
        content,
        "the merged updates carry every edit"
    );
}

#[tokio::test]
async fn a_flush_stops_at_512_kib_and_merges_runs_of_at_most_256_kib() {
    let db = scratch_db();
    // Seven rows of a little over 100 KiB each: five fit one flush.
    let (updates, content) = edits(7, 100 * 1024);
    queue_edits(&db, "n1", &updates);
    let transport = FakeTransport::new(vec![sequences(3), sequences(1)]);
    let pacer = Arc::new(Pacer::default());
    let push = coordinator(&db, transport.clone(), &pacer);

    push.drain_wave().await.expect("the first wave");

    let first = &sent_updates(&transport)[0];
    let raw: usize = updates.iter().take(5).map(Vec::len).sum();
    assert!(raw <= MAX_FLUSH_PAYLOAD_BYTES, "five rows fit: {raw}");
    assert_eq!(first.len(), 3, "rows 1-2, 3-4 and 5 are one update each");
    assert!(
        first
            .iter()
            .all(|update| update.len() <= MAX_MERGED_UPDATE_BYTES)
    );
    assert_eq!(queued(&db), 2);

    pacer.release();
    push.drain_wave().await.expect("the second wave");
    assert_eq!(queued(&db), 0);
    assert_eq!(applied(&sent_updates(&transport).concat()), content);
}

#[tokio::test]
async fn a_short_answer_acks_only_the_rows_of_the_updates_it_covers() {
    let db = scratch_db();
    let (updates, _) = edits(5, 100 * 1024);
    queue_edits(&db, "n1", &updates);
    // Three updates go; the server assigns two sequences.
    let transport = FakeTransport::new(vec![sequences(2)]);
    let pacer = Arc::new(Pacer::default());

    let report = coordinator(&db, transport, &pacer)
        .drain_wave()
        .await
        .expect("the wave");

    assert_eq!(report.accepted, 4, "the rows of the two merged updates");
    assert_eq!(queued(&db), 1);
}

#[tokio::test]
async fn a_merge_that_fails_sends_at_most_one_hundred_rows_unmerged() {
    let db = scratch_db();
    for _ in 0..150 {
        queue(&db, Change::crdt_update("note", "n1", vec![7u8; 10]));
    }
    let transport = FakeTransport::new(vec![sequences(100)]);
    let pacer = Arc::new(Pacer::default());

    let report = coordinator(&db, transport.clone(), &pacer)
        .drain_wave()
        .await
        .expect("the wave");

    assert_eq!(sent_updates(&transport)[0].len(), 100);
    assert_eq!(report.accepted, 100);
    assert_eq!(queued(&db), 50);
}

#[tokio::test]
async fn a_deferred_flush_comes_due_after_2_then_4_seconds_up_to_a_minute() {
    let db = scratch_db();
    queue(
        &db,
        Change::crdt_update(
            "note",
            "n1",
            vec![7u8; MAX_UPDATE_PAYLOAD_CHARS / 4 * 3 + 1],
        ),
    );
    let transport = FakeTransport::new(vec![]);
    let pacer = Arc::new(Pacer::default());
    let push = coordinator(&db, transport, &pacer).with_snapshot_fallback(Arc::new(Deferring));
    let due_now = |db: &Db| {
        db.call_blocking(|conn| {
            conn.execute("UPDATE outbox SET next_attempt_at = 0", [])
                .map_err(|e| StorageError::Failed {
                    what: e.to_string(),
                })?;
            Ok(())
        })
        .expect("due now")
    };

    for _ in 0..7 {
        pacer.release();
        push.drain_wave().await.expect("a wave");
        due_now(&db);
    }

    let seconds: Vec<u64> = pacer
        .retries
        .lock()
        .unwrap()
        .iter()
        .map(|delay| (delay.as_millis() as u64).div_ceil(1000))
        .collect();
    assert_eq!(seconds, [2, 4, 8, 16, 32, 60, 60]);
    assert_eq!(queued(&db), 1, "a deferred row is never dropped");
}

#[tokio::test]
async fn a_document_with_a_queued_delete_is_never_held() {
    let db = scratch_db();
    let (updates, _) = edits(2, 8);
    queue_edits(&db, "n1", &updates);
    queue_edits(&db, "n2", &updates);
    queue(&db, Change::delete("note", "n1"));
    let transport = FakeTransport::new(vec![
        sequences(1),
        response(
            200,
            &json!({"accepted": ["n1"], "rejected": [], "serverTime": 1, "maxCursor": 1})
                .to_string(),
        ),
    ]);
    let pacer = Arc::new(Pacer::default());
    pacer.hold("n1");
    pacer.hold("n2");

    let push = coordinator(&db, transport.clone(), &pacer);
    let _ = push.drain_wave().await;

    let calls = transport.calls_to("/sync/crdt/updates");
    assert_eq!(calls.len(), 1);
    assert_eq!(
        body_json(&calls[0])["noteId"],
        "n1",
        "the body goes before its delete"
    );
    assert!(
        !pacer.asked.lock().unwrap().iter().any(|doc| doc == "n1"),
        "a document with a delete queued is not the pacer's to hold"
    );
    let n2_left = db
        .call_blocking(|conn| outbox::queued_for(conn, "n2"))
        .expect("n2's rows");
    assert!(n2_left > 0, "the held document waits");
}

#[tokio::test]
async fn a_body_flush_sends_body_rows_alone_and_leaves_record_rows_queued() {
    let db = scratch_db();
    let (updates, _) = edits(2, 8);
    queue_edits(&db, "n1", &updates);
    queue(&db, Change::delete("task", "t1"));
    let transport = FakeTransport::new(vec![sequences(1)]);
    let pacer = Arc::new(Pacer::default());
    let push = coordinator(&db, transport.clone(), &pacer);

    let report = push.drain_bodies().await.expect("a body flush");

    assert_eq!(report.accepted, 2);
    assert_eq!(transport.calls_to("/sync/crdt/updates").len(), 1);
    assert_eq!(transport.calls_to("/sync/push").len(), 0, "records wait");
    assert_eq!(queued(&db), 1, "the record row waits for a pass");
}

#[tokio::test]
async fn a_body_flush_leaves_an_oversized_row_untouched_for_a_pass_that_pulls() {
    let db = scratch_db();
    queue(
        &db,
        Change::crdt_update(
            "note",
            "n1",
            vec![7u8; MAX_UPDATE_PAYLOAD_CHARS / 4 * 3 + 1],
        ),
    );
    let transport = FakeTransport::new(vec![]);
    let pacer = Arc::new(Pacer::default());
    let push =
        coordinator(&db, transport.clone(), &pacer).with_snapshot_fallback(Arc::new(Unreachable));

    let report = push.drain_bodies().await.expect("a body flush");

    assert_eq!(report.accepted, 0);
    assert!(transport.calls_to("/sync/crdt/updates").is_empty());
    assert_eq!(*pacer.owes_pull.lock().unwrap(), ["n1"]);
    assert!(pacer.retries.lock().unwrap().is_empty(), "no backoff");
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    let due_now = db
        .call_blocking(move |conn| outbox::pending(conn, now))
        .expect("the claimable rows");
    assert_eq!(due_now, 1, "claimable now, not deferred");
}

/// The requests the driver's server got on `route`.
fn calls(desktop: &Desktop, route: &str) -> usize {
    let urls = desktop.server.urls();
    urls.iter()
        .filter(|url| {
            url.split('?')
                .next()
                .is_some_and(|path| path.ends_with(route))
        })
        .count()
}

/// REVIEW-7106 M1 through the real driver: a body flush pass sends no `GET /sync/changes`.
#[tokio::test]
async fn body_flush_passes_pull_nothing() {
    let desktop = Desktop::open(&["note"], |_| Ok(())).await;
    desktop.pass().await;
    let pulls = calls(&desktop, "/sync/changes");
    assert!(pulls >= 1, "the counter counts the pull");

    for round in 0..5 {
        let (updates, _) = edits(1, 4 + round);
        queue_edits(&desktop.db, "doc000000001", &updates);
        let flush = desktop
            .driver
            .run_pass(PassTrigger::BodyFlush)
            .await
            .expect("not paused");
        assert!(flush.error().is_none(), "{:?}", flush.error());
        assert_eq!(flush.pushed_items, 1);
    }

    assert_eq!(calls(&desktop, "/sync/changes"), pulls, "no pull");
    assert_eq!(calls(&desktop, "/sync/crdt/updates"), 5);
}
