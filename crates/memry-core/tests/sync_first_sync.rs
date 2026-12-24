//! The first-sync sub-sequence and the downward CRDT feed, against real
//! adapters.
//!
//! Real `HttpClient`, real SQLite, real `yrs`, real chapter 04 §4.11 crypto.
//! The only fakes are the `Transport` — a foreign trait by construction
//! (Constitution I) — and the record cipher, whose key directory is a later
//! task's. **Nothing here reaches a network.**
//!
//! | Test                                     | Rule                                |
//! | ---------------------------------------- | ----------------------------------- |
//! | bodies reach `yjs_updates`               | chapter 07 §7.8, §7.9; FR-028       |
//! | a kill mid-run resumes                   | data-model §C.3, chapter 05 §5.11   |
//! | an unopenable update stops the document  | §7.9's stop-at-gap                  |
//! | a baseline is taken only when §7.8 says  | §7.8, §7.5                          |
//! | a tombstoned document is not body-pulled | §7.15                               |
//! | refs progress counts items, not cursors  | §10.11; FR-028                      |
//! | elevated bodies run in parallel          | §10.7; the body pass's concurrency  |
//! | a 429 in the bodies pass is paused out   | §7.10 `retryOn429: false`           |
//! | a resumed bodies pass skips finished docs | §7.8 via the batch probe           |

#[allow(unused_imports)]
use crate::http_fakes;

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use http_fakes::{FakeTransport, error_response, response};
use memry_core::crdt::epoch::HeldBody;
use memry_core::crdt::registry::UpdateSink;
use memry_core::crdt::update_log::{self, Namespace};
use memry_core::crdt::{DocumentRegistry, extract_text};
use memry_core::protocol::crdt_envelope::{CrdtMaterial, CrdtRequest, pack, unpack};
use memry_core::protocol::envelope::{EnvelopeError, RecordEnvelope};
use memry_core::protocol::http::{BOOTSTRAP_TOKEN_HEADER, ClientIdentity, HttpClient};
use memry_core::protocol::types::Declaration;
use memry_core::seams::diagnostics::{
    BootstrapOutcome, CoreDiagnostic, DiagnosticItemType, DiagnosticPhase, DiagnosticsSink,
    RequestStats, UnopenedCause,
};
use memry_core::storage::repositories::{instants, sync_items};
use memry_core::storage::{Db, open_data};
use memry_core::sync::body_pull::{BodyPull, CrdtCipher, PackedUpdate, crdt_cursor_scope};
use memry_core::sync::bootstrap::BootstrapClient;
use memry_core::sync::diagnostics::RunDiagnostics;
use memry_core::sync::first_sync::{
    BODY_CONCURRENCY_ELEVATED, FirstSync, FirstSyncLimits, FirstSyncPhase, FirstSyncProgress,
    ProgressSink,
};
use memry_core::sync::first_sync_store::read_meta;
use memry_core::sync::note_body_feed::META_NOTE_BODY_LEGACY_PULL;
use memry_core::sync::pull::{PullLoop, RecordCipher};
use memry_core::sync::store::{self, RECORD_CURSOR_SCOPE};
use serde_json::{Value as Json, json};
use yrs::updates::decoder::Decode as _;
use yrs::{
    Doc, GetString as _, ReadTxn as _, StateVector, Transact as _, Update, XmlElementPrelim,
    XmlFragment as _, XmlTextPrelim,
};

// ---------------------------------------------------------------- fixtures

const NOTE: &str = "abc123def456";
const VAULT_KEY: [u8; 32] = [3u8; 32];
const MODIFIED_AT: &str = "2026-09-10T00:00:00.000Z";

fn scratch_db(label: &str) -> Db {
    let dir: PathBuf = tempfile::Builder::new()
        .prefix(&format!("memry-first-sync-{label}-"))
        .tempdir()
        .expect("the scratch directory")
        .keep();
    std::fs::create_dir_all(&dir).expect("create the scratch directory");
    open_data(&dir.join("data.db")).expect("open data.db")
}

/// A record cipher that hands back a scripted plaintext per id.
struct ScriptedCipher(Vec<(String, String)>);

impl ScriptedCipher {
    fn new(plaintexts: &[(&str, &str)]) -> Arc<Self> {
        Arc::new(Self(
            plaintexts
                .iter()
                .map(|(id, payload)| ((*id).to_owned(), (*payload).to_owned()))
                .collect(),
        ))
    }
}

impl RecordCipher for ScriptedCipher {
    fn open(&self, envelope: &RecordEnvelope) -> Result<Vec<u8>, EnvelopeError> {
        self.0
            .iter()
            .find(|(id, _)| id == &envelope.id)
            .map(|(_, payload)| payload.as_bytes().to_vec())
            .ok_or(EnvelopeError::SignatureInvalid)
    }
}

/// The real chapter 04 §4.12 open, over a key directory of one device.
///
/// A device id this directory does not know is an **unresolvable signer**,
/// which is §7.9's stop-at-gap condition, and that is the only way this cipher
/// is made to fail.
struct RealCrdtCipher {
    keys: Vec<(String, Vec<u8>)>,
    opened: Mutex<Vec<String>>,
}

impl RealCrdtCipher {
    fn with(device_id: &str, public_key: Vec<u8>) -> Arc<Self> {
        Arc::new(Self {
            keys: vec![(device_id.to_owned(), public_key)],
            opened: Mutex::new(Vec::new()),
        })
    }
}

impl CrdtCipher for RealCrdtCipher {
    fn open(&self, update: &PackedUpdate<'_>) -> Result<Vec<u8>, EnvelopeError> {
        self.opened
            .lock()
            .unwrap()
            .push(update.signer_device_id.unwrap_or("<none>").to_owned());
        let signer = update
            .signer_device_id
            .ok_or(EnvelopeError::SignatureInvalid)?;
        let public_key = self
            .keys
            .iter()
            .find(|(id, _)| id == signer)
            .map(|(_, key)| key.clone())
            .ok_or(EnvelopeError::SignatureInvalid)?;
        unpack(update.packed, update.doc_id, &VAULT_KEY, &public_key)
    }
}

/// A `blockContainer > paragraph > text` body, which is the smallest thing
/// `extract_text` reports a line for.
fn body_update(text: &str) -> Vec<u8> {
    let doc = Doc::with_client_id(99);
    let fragment = doc.get_or_insert_xml_fragment("prosemirror");
    {
        let mut txn = doc.transact_mut();
        let container = fragment.insert(&mut txn, 0, XmlElementPrelim::empty("blockContainer"));
        let paragraph = container.insert(&mut txn, 0, XmlElementPrelim::empty("paragraph"));
        paragraph.insert(&mut txn, 0, XmlTextPrelim::new(text));
    }
    doc.transact()
        .encode_state_as_update_v1(&StateVector::default())
}

/// Chapter 04 §4.11's packed envelope, base64, exactly as the wire carries it.
fn packed_base64(doc_id: &str, update: &[u8], secret_key: &[u8]) -> String {
    let packed = pack(
        &CrdtRequest {
            note_id: doc_id,
            update,
            vault_key: &VAULT_KEY,
            signing_secret_key: secret_key,
        },
        &CrdtMaterial::random(),
    )
    .expect("pack");
    BASE64.encode(packed)
}

fn note_payload() -> String {
    json!({"title": "A note", "modifiedAt": MODIFIED_AT}).to_string()
}

fn record_envelope(id: &str, item_type: &str) -> Json {
    json!({
        "id": id,
        "type": item_type,
        "operation": "update",
        "encryptedKey": "AAAA",
        "keyNonce": "AAAA",
        "encryptedData": "AAAA",
        "dataNonce": "AAAA",
        "signature": "AAAA",
        "signerDeviceId": "device-a",
    })
}

fn changes_page(
    ids: &[(&str, &str)],
    deleted: &[&str],
    next_cursor: i64,
    has_more: bool,
) -> String {
    let items: Vec<Json> = ids
        .iter()
        .map(|(id, item_type)| {
            json!({"id": id, "type": item_type, "version": 1, "modifiedAt": epoch(MODIFIED_AT), "size": 12})
        })
        .collect();
    json!({"items": items, "deleted": deleted, "hasMore": has_more, "nextCursor": next_cursor})
        .to_string()
}

fn epoch(iso: &str) -> i64 {
    instants::to_epoch_ms(iso).expect("a parseable instant")
}

fn http(transport: Arc<FakeTransport>) -> Arc<HttpClient> {
    Arc::new(HttpClient::new(
        transport,
        "https://sync.example",
        ClientIdentity::new("ios", "1.2.3").expect("a valid identity"),
    ))
}

/// Every progress report, in order.
#[derive(Default)]
struct RecordedProgress(Mutex<Vec<FirstSyncProgress>>);

impl RecordedProgress {
    fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }
    fn seen(&self) -> Vec<FirstSyncProgress> {
        self.0.lock().unwrap().clone()
    }
}

impl ProgressSink for RecordedProgress {
    fn progress(&self, progress: FirstSyncProgress) {
        self.0.lock().unwrap().push(progress);
    }
}

/// Replays both namespaces into a fresh document, which is the only door
/// chapter 12 §12.5.1 allows, and extracts its text.
fn text_of(db: &Db, doc_id: &str) -> String {
    let id = doc_id.to_owned();
    let blobs = db
        .call_blocking(move |conn| {
            update_log::load_plan(conn, &id)
                .map(|plan| plan.blobs().into_iter().map(<[u8]>::to_vec).collect())
                .map_err(|error| memry_core::api::errors::StorageError::Failed {
                    what: error.to_string(),
                })
        })
        .expect("load plan");
    let sink: UpdateSink = Arc::new(|_, _| {});
    let document = DocumentRegistry::new("device-reader", sink)
        .get_or_open(doc_id)
        .expect("open");
    let blobs: Vec<Vec<u8>> = blobs;
    for blob in &blobs {
        document.apply_durable_update(blob).expect("apply");
    }
    extract_text(&document).expect("extract")
}

// ----------------------------------------------------------------- the tests

#[tokio::test]
async fn a_first_sync_fills_yjs_updates_so_extract_text_returns_the_body() {
    let db = scratch_db("bodies");
    let (public_key, secret_key) =
        memry_core::crypto::sodium::sign_seed_keypair(&[7u8; 32]).expect("keypair");
    let update = body_update("Hello from the server");

    let transport = FakeTransport::new(vec![
        // Pass one: refs to the end.
        response(200, &changes_page(&[(NOTE, "note")], &[], 10, false)),
        // Pass two: metadata, newest first.
        response(
            200,
            &json!({"items": [record_envelope(NOTE, "note")]}).to_string(),
        ),
        // Pass three: one batch probe from cursor 0. No `snapshotMeta`
        // entry is no server snapshot (§7.11), so its page is the body.
        response(
            200,
            &json!({"notes": {NOTE: {"updates": [{
                "sequenceNum": 1,
                "data": packed_base64(NOTE, &update, &secret_key),
                "createdAt": 1_700_000_000_000i64,
                "signerDeviceId": "device-a"
            }], "hasMore": false, "floor": 0}}, "snapshotMeta": {}})
            .to_string(),
        ),
    ]);

    let progress = RecordedProgress::new();
    let report = first_sync(&db, transport, public_key, progress.clone())
        .run(epoch(MODIFIED_AT) + 1_000)
        .await
        .expect("the first sync");

    assert_eq!(report.refs_recorded, 1);
    assert_eq!(report.metadata_applied, 1);
    assert_eq!(report.bodies.documents, 1);
    assert_eq!(report.bodies.updates, 1, "the body reached yjs_updates");
    assert!(report.bodies.stopped.is_empty());

    // The point of the whole task: `notes text` can now answer.
    assert_eq!(text_of(&db, NOTE), "Hello from the server");

    // §7.9: the watermark is the sequence the server assigned.
    let cursor = db
        .call_blocking(|conn| store::read_cursor(conn, &crdt_cursor_scope(NOTE)))
        .expect("cursor");
    assert_eq!(cursor.as_deref(), Some("1"));

    // FR-028: determinate, and never above one.
    let seen = progress.seen();
    assert!(
        seen.iter()
            .all(|p| p.total.is_none_or(|total| p.completed <= total))
    );
    // #5233: counted in live notes, records before bodies, then done.
    let ticks: Vec<_> = seen
        .iter()
        .map(|p| (p.phase, p.completed, p.total))
        .collect();
    assert_eq!(
        ticks,
        vec![
            (FirstSyncPhase::Records, 0, Some(1)),
            (FirstSyncPhase::Records, 1, Some(1)),
            (FirstSyncPhase::Bodies, 1, Some(1)),
            (FirstSyncPhase::Done, 1, Some(1)),
        ]
    );
}

#[tokio::test]
async fn a_kill_mid_first_sync_resumes_without_re_pulling_or_skipping() {
    let db = scratch_db("resume");
    let (public_key, secret_key) =
        memry_core::crypto::sodium::sign_seed_keypair(&[9u8; 32]).expect("keypair");
    let other = "def456abc789";

    // The first run dies inside the metadata pass: the refs page landed, the
    // `/sync/pull` chunk never answered.
    let dying = FakeTransport::new(vec![
        response(
            200,
            &changes_page(&[(NOTE, "note"), (other, "note")], &[], 10, false),
        ),
        Err(memry_core::api::errors::TransportError::Cancelled),
    ]);
    let killed = first_sync(
        &db,
        dying.clone(),
        public_key.clone(),
        RecordedProgress::new(),
    )
    .run(epoch(MODIFIED_AT) + 1_000)
    .await;
    assert!(killed.is_err(), "the run died mid-metadata");

    // Both refs are durable and the record cursor advanced with them, so the
    // resumed run does not re-walk the feed for work it already recorded.
    let cursor = db
        .call_blocking(|conn| store::read_cursor(conn, RECORD_CURSOR_SCOPE))
        .expect("cursor");
    assert_eq!(cursor.as_deref(), Some("10"));

    let update = body_update("Recovered");
    let resumed_transport = FakeTransport::new(vec![
        // Refs resume from the committed cursor: one page, nothing new.
        response(200, &changes_page(&[], &[], 10, false)),
        // Metadata: the two rows still carrying `metadata-only`, and no others.
        response(
            200,
            &json!({"items": [record_envelope(NOTE, "note"), record_envelope(other, "note")]})
                .to_string(),
        ),
        // Bodies, both documents: one batch probe, whose pages are the bodies.
        response(
            200,
            &json!({"notes": {
                NOTE: {"updates": [{
                    "sequenceNum": 1,
                    "data": packed_base64(NOTE, &update, &secret_key),
                    "signerDeviceId": "device-a"
                }], "hasMore": false, "floor": 0},
                other: {"updates": [], "hasMore": false, "floor": 0}
            }, "snapshotMeta": {}})
            .to_string(),
        ),
    ]);
    let report = first_sync(
        &db,
        resumed_transport.clone(),
        public_key,
        RecordedProgress::new(),
    )
    .run(epoch(MODIFIED_AT) + 2_000)
    .await
    .expect("the resumed run");

    assert_eq!(report.metadata_applied, 2, "neither row was skipped");
    assert_eq!(report.bodies.updates, 1);
    assert_eq!(text_of(&db, NOTE), "Recovered");

    // Exactly one `/sync/pull` call: the resumed metadata pass asked for the
    // two outstanding ids and for nothing it had already applied.
    assert_eq!(resumed_transport.calls_to("/sync/pull").len(), 1);
    let asked = http_fakes::body_json(&resumed_transport.calls_to("/sync/pull")[0]);
    // `itemIds` is the field the server actually reads; staging answered
    // `400 expected array, received undefined` to `ids` (spec defect 50).
    let mut ids: Vec<String> = asked["itemIds"]
        .as_array()
        .expect("itemIds")
        .iter()
        .map(|id| id.as_str().expect("a string id").to_owned())
        .collect();
    ids.sort();
    assert_eq!(ids, vec![NOTE.to_owned(), other.to_owned()]);
}

/// #5840: a first sync claims the feed before its first page. One whose
/// first refs page fails holds no cursor yet, so the rerun reads the whole
/// feed from the start and finishes with the repair `done`.
#[tokio::test]
async fn a_first_sync_whose_first_refs_page_fails_re_reads_from_no_cursor() {
    const REPAIR: &str = "sync.cursor_skip_repair";
    let db = scratch_db("claim-then-fail");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[43u8; 32]).expect("keypair");

    let failing = FakeTransport::new(vec![Err(
        memry_core::api::errors::TransportError::Cancelled,
    )]);
    let failed = first_sync(&db, failing, public_key.clone(), RecordedProgress::new())
        .run(epoch(MODIFIED_AT) + 1_000)
        .await;
    assert!(failed.is_err(), "the first refs page failed");
    let (repair, cursor) = db
        .call_blocking(|conn| {
            Ok((
                read_meta(conn, REPAIR)?,
                store::read_cursor(conn, RECORD_CURSOR_SCOPE)?,
            ))
        })
        .expect("the state");
    assert_eq!(repair.as_deref(), Some("done"), "claimed before the page");
    assert_eq!(cursor, None);

    let rerun = FakeTransport::new(vec![
        response(200, &changes_page(&[(NOTE, "note")], &[], 10, false)),
        response(
            200,
            &json!({"items": [record_envelope(NOTE, "note")]}).to_string(),
        ),
        response(
            200,
            &json!({"notes": {NOTE: {"updates": [], "hasMore": false, "floor": 0}},
                "snapshotMeta": {}})
            .to_string(),
        ),
    ]);
    let report = first_sync(&db, rerun.clone(), public_key, RecordedProgress::new())
        .run(epoch(MODIFIED_AT) + 2_000)
        .await
        .expect("the rerun");

    assert_eq!(report.refs_recorded, 1);
    assert_eq!(report.metadata_applied, 1);
    let changes = rerun.calls_to("/sync/changes?limit=500");
    assert_eq!(
        changes.len(),
        1,
        "the rerun reads the feed from the start, with no cursor"
    );
    let (repair, cursor) = db
        .call_blocking(|conn| {
            Ok((
                read_meta(conn, REPAIR)?,
                store::read_cursor(conn, RECORD_CURSOR_SCOPE)?,
            ))
        })
        .expect("the state");
    assert_eq!(repair.as_deref(), Some("done"));
    assert_eq!(cursor.as_deref(), Some("10"));
}

#[tokio::test]
async fn an_update_this_client_cannot_open_stops_the_document_at_that_update() {
    let db = scratch_db("stop-at-gap");
    let (public_key, secret_key) =
        memry_core::crypto::sodium::sign_seed_keypair(&[11u8; 32]).expect("keypair");

    let transport = FakeTransport::new(vec![
        // The batch probe: no snapshot, and the first page.
        response(
            200,
            &json!({"notes": {NOTE: {"updates": [
                {"sequenceNum": 1, "data": packed_base64(NOTE, &body_update("first"), &secret_key), "signerDeviceId": "device-a"},
                // §7.9: an unresolvable signer. Everything after it must stay
                // unpulled, or the cursor would step over update 2 forever.
                {"sequenceNum": 2, "data": packed_base64(NOTE, &body_update("second"), &secret_key), "signerDeviceId": "device-unknown"},
                {"sequenceNum": 3, "data": packed_base64(NOTE, &body_update("third"), &secret_key), "signerDeviceId": "device-a"}
            ], "hasMore": true, "floor": 0}}, "snapshotMeta": {}})
            .to_string(),
        ),
    ]);
    let cipher = RealCrdtCipher::with("device-a", public_key);
    let bodies = BodyPull::new(
        http(transport.clone()),
        db.clone(),
        Declaration::subscribed(),
        cipher,
    );

    let report = bodies.pull_document(NOTE).await.expect("the pull");
    assert_eq!(report.updates, 1, "only the update before the gap");
    assert_eq!(report.stopped, vec![NOTE.to_owned()]);
    // An update landed in the durable log, so a resident `Document` for this
    // id is now behind it. The storage tier holds no registry and cannot fix
    // that; naming the id is how a caller that owns one finds out. A document
    // that stopped at its first update would not appear here.
    assert_eq!(
        report.advanced_documents,
        vec![NOTE.to_owned()],
        "a document whose log gained an update must be named for the registry holder"
    );

    let cursor = db
        .call_blocking(|conn| store::read_cursor(conn, &crdt_cursor_scope(NOTE)))
        .expect("cursor");
    assert_eq!(
        cursor.as_deref(),
        Some("1"),
        "the watermark did not advance past the gap, so a later pass retries it"
    );
    // `hasMore` was true and the page had more entries: the stop wins over
    // both.
    assert_eq!(transport.call_count(), 1);
}

#[tokio::test]
async fn a_pulled_update_is_stamped_with_this_devices_clock_not_the_servers() {
    // The search index reindexes a body whose `yjs_updates.created_at` is at
    // or above its epoch-ms watermark. A server `createdAt` (here seconds,
    // as the staging server sends) sat below it forever, so a body edited on
    // another device never re-indexed and its links never became backlinks.
    let db = scratch_db("apply-stamp");
    let (public_key, secret_key) =
        memry_core::crypto::sodium::sign_seed_keypair(&[12u8; 32]).expect("keypair");
    let transport = FakeTransport::new(vec![response(
        200,
        &json!({"notes": {NOTE: {"updates": [
            {"sequenceNum": 1, "data": packed_base64(NOTE, &body_update("first"), &secret_key), "createdAt": 1_700_000_000i64, "signerDeviceId": "device-a"}
        ], "hasMore": false, "floor": 0}}, "snapshotMeta": {}})
        .to_string(),
    )]);
    let bodies = BodyPull::new(
        http(transport),
        db.clone(),
        Declaration::subscribed(),
        RealCrdtCipher::with("device-a", public_key),
    );
    let before = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("clock")
        .as_millis() as i64;

    let report = bodies.pull_document(NOTE).await.expect("the pull");
    assert_eq!(report.updates, 1);
    let stamp: i64 = db
        .call_blocking(|conn| {
            conn.query_row(
                "SELECT created_at FROM yjs_updates WHERE doc_id = ?1",
                [NOTE],
                |row| row.get(0),
            )
            .map_err(|e| memry_core::api::errors::StorageError::Failed {
                what: e.to_string(),
            })
        })
        .expect("the stored row");
    assert!(
        stamp >= before,
        "stamped at apply time in epoch ms, got {stamp}"
    );
}

#[tokio::test]
async fn a_baseline_is_taken_when_the_advertised_revision_differs_and_not_otherwise() {
    let db = scratch_db("baseline");
    let (public_key, secret_key) =
        memry_core::crypto::sodium::sign_seed_keypair(&[13u8; 32]).expect("keypair");

    // This device is already at sequence 5 with a snapshot at revision
    // `rev-1`, which is what the server is about to advertise.
    db.call_blocking(|conn| {
        HeldBody::never_purged(conn, NOTE)
            .and_then(|held| held.put_server_snapshot(b"unused", 4, Some("rev-1"), 1))
            .map_err(|error| memry_core::api::errors::StorageError::Failed {
                what: error.to_string(),
            })?;
        store::write_cursor(conn, &crdt_cursor_scope(NOTE), Some("5"), 1)
    })
    .expect("seed");

    let transport = FakeTransport::new(vec![
        // The batch probe: §7.8, ahead of the cursor (8 > 5), but the revision
        // is the one already stored, so no baseline, and its page is applied.
        response(
            200,
            &json!({
                "notes": {NOTE: {
                    "updates": [{"sequenceNum": 6, "data": packed_base64(NOTE, &body_update("six"), &secret_key), "signerDeviceId": "device-a"}],
                    "hasMore": false, "floor": 0
                }},
                "snapshotMeta": {NOTE: {"sequenceNum": 8, "revision": "rev-1"}}
            })
            .to_string(),
        ),
    ]);
    let bodies = BodyPull::new(
        http(transport.clone()),
        db.clone(),
        Declaration::subscribed(),
        RealCrdtCipher::with("device-a", public_key),
    );
    let report = bodies.pull_document(NOTE).await.expect("the pull");
    assert_eq!(report.baselines, 0, "§7.5: equality, and nothing else");
    assert_eq!(report.updates, 1);
    assert_eq!(
        transport
            .calls_to(&format!("/sync/crdt/snapshot/{NOTE}"))
            .len(),
        0
    );
}

#[tokio::test]
async fn a_document_with_no_snapshot_meta_takes_no_baseline_above_cursor_zero() {
    let db = scratch_db("no-meta");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[17u8; 32]).expect("keypair");
    db.call_blocking(|conn| store::write_cursor(conn, &crdt_cursor_scope(NOTE), Some("3"), 1))
        .expect("seed");

    // §7.8's `: false` branch: an old server has no batch route to probe and
    // advertises nothing, and the reference does not fetch. A failed probe
    // is not a failed pull.
    let transport = FakeTransport::new(vec![
        response(404, &json!({"error": "not found"}).to_string()),
        response(200, &json!({"updates": [], "hasMore": false}).to_string()),
    ]);
    let bodies = BodyPull::new(
        http(transport.clone()),
        db.clone(),
        Declaration::subscribed(),
        RealCrdtCipher::with("device-a", public_key),
    );
    let report = bodies.pull_document(NOTE).await.expect("the pull");
    assert_eq!(report.baselines, 0);
    assert_eq!(transport.call_count(), 2);
}

#[tokio::test]
async fn a_snapshot_that_pruned_past_the_cursor_is_taken_from_the_probe() {
    // A peer's snapshot at 24 pruned the log at and below it. This device is
    // at 1: the single-document route answers nothing and carries no meta,
    // so only the batch probe can say a baseline is due (spec 005-journal
    // JP082: a desktop edit never reached the phone).
    let db = scratch_db("probe-baseline");
    let (public_key, secret_key) =
        memry_core::crypto::sodium::sign_seed_keypair(&[19u8; 32]).expect("keypair");
    db.call_blocking(|conn| store::write_cursor(conn, &crdt_cursor_scope(NOTE), Some("1"), 1))
        .expect("seed");
    let transport = FakeTransport::new(vec![
        response(
            200,
            &json!({
                "notes": {NOTE: {"updates": [], "hasMore": false, "floor": 0}},
                "snapshotMeta": {NOTE: {"sequenceNum": 24, "revision": "rev-2"}}
            })
            .to_string(),
        ),
        response(
            200,
            &json!({
                "snapshot": packed_base64(NOTE, &body_update("from the snapshot"), &secret_key),
                "sequenceNum": 24,
                "revision": "rev-2",
                "signerDeviceId": "device-a"
            })
            .to_string(),
        ),
        response(200, &json!({"updates": [], "hasMore": false}).to_string()),
    ]);
    let bodies = BodyPull::new(
        http(transport.clone()),
        db.clone(),
        Declaration::subscribed(),
        RealCrdtCipher::with("device-a", public_key),
    );

    let report = bodies.pull_document(NOTE).await.expect("the pull");
    assert_eq!(report.baselines, 1);
    assert_eq!(transport.calls_to("/sync/crdt/updates/batch").len(), 1);
    let cursor = db
        .call_blocking(|conn| store::read_cursor(conn, &crdt_cursor_scope(NOTE)))
        .expect("cursor");
    assert_eq!(cursor.as_deref(), Some("24"));
    assert!(text_of(&db, NOTE).contains("from the snapshot"));
}

/// #2299 review round 2 (A-4, B-L1): a snapshot row whose object is missing
/// answers a retryable 503, never `snapshot: null`. The pull fails; it does
/// not page on from 0 as if the document had no snapshot.
#[tokio::test(start_paused = true)]
async fn a_snapshot_answered_503_fails_the_pull_and_moves_no_cursor() {
    let db = scratch_db("baseline-503");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[23u8; 32]).expect("keypair");
    let unavailable = || error_response(503, "STORAGE_BLOB_NOT_FOUND", "retry");
    let transport = FakeTransport::new(vec![
        // The batch probe, refused: the snapshot GET decides alone.
        unavailable(),
        unavailable(),
        unavailable(),
        unavailable(),
        unavailable(),
    ]);
    let bodies = BodyPull::new(
        http(transport.clone()),
        db.clone(),
        Declaration::subscribed(),
        RealCrdtCipher::with("device-a", public_key),
    );

    assert!(bodies.pull_document(NOTE).await.is_err());

    let cursor = db
        .call_blocking(|conn| store::read_cursor(conn, &crdt_cursor_scope(NOTE)))
        .expect("cursor");
    assert_eq!(cursor, None);
    assert!(
        transport.calls_to("/sync/crdt/updates").is_empty(),
        "no incrementals were paged as if there were no snapshot"
    );
}

#[tokio::test]
async fn a_tombstoned_document_is_never_body_pulled() {
    let db = scratch_db("tombstone");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[19u8; 32]).expect("keypair");

    let transport = FakeTransport::new(vec![
        // The refs page carries the note **and** its tombstone.
        response(200, &changes_page(&[(NOTE, "note")], &[NOTE], 10, false)),
        // §5.12.1: the deleted id is pulled, and its signed delete applies.
        response(200, &json!({"items": [signed_delete(NOTE)]}).to_string()),
        // Nothing is outstanding for the metadata pass: the row is deleted.
        // The bodies pass finds no live note. So the script ends here, and
        // running past it would panic.
    ]);
    let report = first_sync(&db, transport.clone(), public_key, RecordedProgress::new())
        .run(epoch(MODIFIED_AT) + 1_000)
        .await
        .expect("the first sync");

    assert_eq!(report.tombstones, 1);
    assert_eq!(report.bodies.documents, 0, "§7.15: not one body request");
    assert_eq!(transport.call_count(), 2);
}

/// A signed delete of a note, as the server answers a deleted id.
fn signed_delete(id: &str) -> Json {
    json!({
        "id": id,
        "type": "note",
        "operation": "delete",
        "deletedAt": epoch(MODIFIED_AT) + 500,
        "signature": "AAAA",
        "signerDeviceId": "device-a",
        "blob": {"encryptedKey": "AAAA", "keyNonce": "AAAA", "encryptedData": "AAAA", "dataNonce": "AAAA"},
    })
}

/// `(sync_items.deleted_at, notes.deleted_at)` for one note.
fn deleted_marks(db: &Db, id: &str) -> (Option<i64>, Option<i64>) {
    let id = id.to_owned();
    db.call_blocking(move |conn| {
        conn.query_row(
            "SELECT s.deleted_at, n.deleted_at FROM sync_items s
               JOIN notes n ON n.id = s.item_id
              WHERE s.item_type = 'note' AND s.item_id = ?1",
            [&id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|error| memry_core::api::errors::StorageError::Failed {
            what: error.to_string(),
        })
    })
    .expect("the note's rows")
}

/// §5.12.1 (#5340): an id in `deleted` is not a delete. The refs pass pulls it,
/// and only a verified typed delete deletes. A bare id the pull answers with
/// nothing leaves the live note, its row and its body, as Electron does
/// (`changes-page.ts:38`).
#[tokio::test]
async fn a_bare_deleted_id_keeps_the_note_and_a_signed_delete_still_deletes() {
    const OTHER: &str = "def456abc789";
    let db = scratch_db("bare-delete");
    let (public_key, secret_key) =
        memry_core::crypto::sodium::sign_seed_keypair(&[23u8; 32]).expect("keypair");
    let update = body_update("Keep me");

    // Two live notes with bodies.
    let seeded = FakeTransport::new(vec![
        response(
            200,
            &changes_page(&[(NOTE, "note"), (OTHER, "note")], &[], 10, false),
        ),
        response(
            200,
            &json!({"items": [record_envelope(NOTE, "note"), record_envelope(OTHER, "note")]})
                .to_string(),
        ),
        response(
            200,
            &json!({"notes": {
                NOTE: {"updates": [{
                    "sequenceNum": 1,
                    "data": packed_base64(NOTE, &update, &secret_key),
                    "createdAt": 1_700_000_000_000i64,
                    "signerDeviceId": "device-a"
                }], "hasMore": false, "floor": 0},
                OTHER: {"updates": [{
                    "sequenceNum": 1,
                    "data": packed_base64(OTHER, &body_update("Delete me"), &secret_key),
                    "createdAt": 1_700_000_000_000i64,
                    "signerDeviceId": "device-a"
                }], "hasMore": false, "floor": 0}
            }, "snapshotMeta": {}})
            .to_string(),
        ),
    ]);
    first_sync(&db, seeded, public_key.clone(), RecordedProgress::new())
        .run(epoch(MODIFIED_AT) + 1_000)
        .await
        .expect("the seeding first sync");
    assert_eq!(text_of(&db, NOTE), "Keep me");

    // A hostile or stale page lists both ids. The pull serves a signed delete
    // for OTHER only; NOTE is a bare id. One answer serves both the pull and
    // the body probe, so a build that skips the pull fails on the rows, not
    // on the script.
    let answer = json!({
        "items": [signed_delete(OTHER)],
        "notes": {
            NOTE: {"updates": [], "hasMore": false, "floor": 1},
            OTHER: {"updates": [], "hasMore": false, "floor": 1}
        },
        "snapshotMeta": {}
    })
    .to_string();
    let transport = FakeTransport::new(vec![
        response(200, &changes_page(&[], &[NOTE, OTHER], 20, false)),
        response(200, &answer),
        response(200, &answer),
    ]);
    let sink = Arc::new(CapturedDiagnostics::default());
    let report = first_sync(&db, transport.clone(), public_key, RecordedProgress::new())
        .with_diagnostics(RunDiagnostics::new(sink.clone()))
        .run(epoch(MODIFIED_AT) + 2_000)
        .await
        .expect("the first sync");

    assert_eq!(report.tombstones, 2);
    // #5247: the unverified id reaches the shell's log, with the page cursor.
    assert!(
        sink.0
            .lock()
            .unwrap()
            .contains(&CoreDiagnostic::RefsDeletes {
                unverified: 1,
                non_envelope: 0,
                cursor: Some(10),
            }),
        "{:?}",
        sink.0.lock().unwrap()
    );
    assert_eq!(
        deleted_marks(&db, NOTE),
        (None, None),
        "a bare id deletes neither the sync row nor the note"
    );
    assert_eq!(text_of(&db, NOTE), "Keep me", "the body survives");
    let (record, note) = deleted_marks(&db, OTHER);
    assert!(
        record.is_some() && note.is_some(),
        "the signed delete still deletes: {record:?} {note:?}"
    );
    let pulled = transport.calls_to("/sync/pull");
    assert_eq!(pulled.len(), 1, "the deleted ids were pulled once");
}

/// §5.12.1: the refs pass deletes a `deleted` id only through the typed
/// delete its pull returns, and that delete never crosses types: a tag named
/// like the deleted note keeps its row (§5.15's collision).
#[tokio::test]
async fn a_refs_pass_delete_never_crosses_types() {
    let db = scratch_db("typed-only");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[37u8; 32]).expect("keypair");
    db.call_blocking(|conn| {
        sync_items::upsert_metadata_only(conn, "tag_definition", NOTE, 1, None)
    })
    .expect("the tag row");

    // One answer serves every pull: the note's signed delete.
    let answer = json!({"items": [signed_delete(NOTE)]}).to_string();
    let transport = FakeTransport::new(vec![
        response(200, &changes_page(&[], &[NOTE], 10, false)),
        response(200, &answer),
        response(200, &answer),
    ]);
    first_sync(&db, transport, public_key, RecordedProgress::new())
        .run(epoch(MODIFIED_AT) + 1_000)
        .await
        .expect("the first sync");

    let (note, tag) = db
        .call_blocking(|conn| {
            Ok((
                sync_items::load(conn, "note", NOTE)?.and_then(|row| row.deleted_at),
                sync_items::load(conn, "tag_definition", NOTE)?.and_then(|row| row.deleted_at),
            ))
        })
        .expect("the rows");
    assert!(note.is_some(), "the signed note delete applies");
    assert_eq!(tag, None, "the tag under the same id is not deleted");
}

/// The scripted cipher, except that it refuses every envelope one signer
/// claims, as a signature that does not verify under §5.14.
struct RefusingSigner(Arc<ScriptedCipher>, &'static str);

impl RecordCipher for RefusingSigner {
    fn open(&self, envelope: &RecordEnvelope) -> Result<Vec<u8>, EnvelopeError> {
        if envelope.signer_device_id == self.1 {
            return Err(EnvelopeError::SignatureInvalid);
        }
        self.0.open(envelope)
    }
}

/// §5.12.1, §5.14 (#5340 review probe A): the pull of a `deleted` id answered
/// with a delete whose signature does not verify is refused, and a refused
/// item never falls through to a delete by id: the note stays live.
#[tokio::test]
async fn a_forged_delete_for_a_deleted_id_leaves_the_note_live() {
    let db = scratch_db("forged-delete");
    let (public_key, secret_key) =
        memry_core::crypto::sodium::sign_seed_keypair(&[31u8; 32]).expect("keypair");
    let seeded = FakeTransport::new(vec![
        response(200, &changes_page(&[(NOTE, "note")], &[], 10, false)),
        response(
            200,
            &json!({"items": [record_envelope(NOTE, "note")]}).to_string(),
        ),
        response(
            200,
            &json!({"notes": {NOTE: {"updates": [{
                "sequenceNum": 1,
                "data": packed_base64(NOTE, &body_update("Still here"), &secret_key),
                "createdAt": 1_700_000_000_000i64,
                "signerDeviceId": "device-a"
            }], "hasMore": false, "floor": 0}}, "snapshotMeta": {}})
            .to_string(),
        ),
    ]);
    first_sync(&db, seeded, public_key.clone(), RecordedProgress::new())
        .run(epoch(MODIFIED_AT) + 1_000)
        .await
        .expect("the seeding first sync");

    let mut forged = signed_delete(NOTE);
    forged["signerDeviceId"] = json!("device-evil");
    // One answer serves the pull and the body probe, as above.
    let answer = json!({
        "items": [forged],
        "notes": {NOTE: {"updates": [], "hasMore": false, "floor": 1}},
        "snapshotMeta": {}
    })
    .to_string();
    let transport = FakeTransport::new(vec![
        response(200, &changes_page(&[], &[NOTE], 20, false)),
        response(200, &answer),
        response(200, &answer),
    ]);
    let cipher = Arc::new(RefusingSigner(
        ScriptedCipher::new(&[(NOTE, &note_payload())]),
        "device-evil",
    ));
    first_sync_with(
        &db,
        transport.clone(),
        public_key,
        RecordedProgress::new(),
        cipher,
    )
    .run(epoch(MODIFIED_AT) + 2_000)
    .await
    .expect("the first sync");

    assert_eq!(
        transport.calls_to("/sync/pull").len(),
        1,
        "the id was pulled"
    );
    assert_eq!(
        deleted_marks(&db, NOTE),
        (None, None),
        "a refused delete deletes neither the sync row nor the note"
    );
    assert_eq!(text_of(&db, NOTE), "Still here");
}

/// §10.11: the records phase counts this device's own note and journal rows,
/// with no total until the feed has been read to its end. The server cursor is
/// a per-user sequence over every vault and every edit, so it is never a count.
#[tokio::test]
async fn the_refs_pass_reports_items_listed_not_server_cursors() {
    let db = scratch_db("refs-progress");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[23u8; 32]).expect("keypair");

    let transport = FakeTransport::new(vec![
        response(
            200,
            &changes_page(
                &[(NOTE, "note"), ("def456abc789", "note")],
                &["aaa111bbb222"],
                50_000,
                true,
            ),
        ),
        response(
            200,
            &changes_page(
                &[("ccc333ddd444", "note")],
                &["eee555fff666"],
                50_002,
                false,
            ),
        ),
        // The pages' deleted ids are pulled together (§5.12.1, C62.1); none
        // is served.
        response(200, r#"{"items": []}"#),
        // The metadata pass never answers: only the refs pass is under test.
        Err(memry_core::api::errors::TransportError::Cancelled),
    ]);
    let progress = RecordedProgress::new();
    let run = first_sync(&db, transport, public_key, progress.clone())
        .run(epoch(MODIFIED_AT) + 1_000)
        .await;
    assert!(run.is_err(), "the run stops in the metadata pass");

    // Page one has more: three rows are not yet known to be the vault. The
    // feed's end makes the total known; no body is held yet.
    let records: Vec<(u64, Option<u64>)> = progress
        .seen()
        .iter()
        .filter(|p| p.phase == FirstSyncPhase::Records)
        .map(|p| (p.completed, p.total))
        .collect();
    assert_eq!(records, vec![(0, None), (0, Some(3))]);
    assert!(
        progress
            .seen()
            .iter()
            .all(|p| p.completed < 50_000 && p.total.is_none_or(|total| total < 50_000)),
        "{:?}",
        progress.seen()
    );
}

/// The `itemIds` of every `/sync/pull` a transport saw, in order.
fn pulled_ids(transport: &FakeTransport) -> Vec<Vec<String>> {
    transport
        .calls_to("/sync/pull")
        .iter()
        .map(|call| {
            let body: Json =
                serde_json::from_slice(call.body.as_deref().expect("a pull body")).expect("json");
            serde_json::from_value(body["itemIds"].clone()).expect("itemIds")
        })
        .collect()
}

/// §5.12.1, §10.6.1 (C62.1): the refs pass queues each page's `deleted` ids
/// and pulls them together, not once per page. The queue is durable, so a
/// run killed between pages still pulls the ids of the pages it read.
#[tokio::test]
async fn deleted_ids_are_pulled_together_across_pages_and_survive_a_kill() {
    let db = scratch_db("deleted-batch");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[23u8; 32]).expect("keypair");

    let killed = FakeTransport::new(vec![
        response(200, &changes_page(&[], &["aaa111bbb222"], 10, true)),
        response(200, &changes_page(&[], &["bbb222ccc333"], 11, true)),
        Err(memry_core::api::errors::TransportError::Cancelled),
    ]);
    let run = first_sync(
        &db,
        killed.clone(),
        public_key.clone(),
        RecordedProgress::new(),
    )
    .run(epoch(MODIFIED_AT) + 1_000)
    .await;
    assert!(run.is_err(), "the run is killed in the refs pass");
    assert!(
        pulled_ids(&killed).is_empty(),
        "under a full chunk, nothing is pulled yet"
    );

    let resumed = FakeTransport::new(vec![
        response(200, &changes_page(&[], &["ccc333ddd444"], 12, false)),
        response(200, r#"{"items": []}"#),
        // Whatever follows the refs pass is not under test.
        Err(memry_core::api::errors::TransportError::Cancelled),
    ]);
    let _ = first_sync(&db, resumed.clone(), public_key, RecordedProgress::new())
        .run(epoch(MODIFIED_AT) + 2_000)
        .await;
    assert_eq!(
        pulled_ids(&resumed),
        vec![vec![
            "aaa111bbb222".to_owned(),
            "bbb222ccc333".to_owned(),
            "ccc333ddd444".to_owned()
        ]],
        "one pull carries the ids of every page, the killed run's too"
    );
}

/// C62.1: the queue never holds a full chunk past its page. A page with 150
/// deleted ids pulls 100 at once and the other 50 with the last page.
#[tokio::test]
async fn a_full_chunk_of_deleted_ids_is_pulled_before_the_feed_ends() {
    let db = scratch_db("deleted-chunks");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[23u8; 32]).expect("keypair");
    let ids: Vec<String> = (0..150).map(|n| format!("{n:012}")).collect();
    let listed: Vec<&str> = ids.iter().map(String::as_str).collect();

    let transport = FakeTransport::new(vec![
        response(200, &changes_page(&[], &listed, 10, true)),
        response(200, r#"{"items": []}"#),
        response(200, &changes_page(&[], &[], 11, false)),
        response(200, r#"{"items": []}"#),
        Err(memry_core::api::errors::TransportError::Cancelled),
    ]);
    let _ = first_sync(&db, transport.clone(), public_key, RecordedProgress::new())
        .run(epoch(MODIFIED_AT) + 1_000)
        .await;
    let pulls = pulled_ids(&transport);
    assert_eq!(
        pulls.iter().map(Vec::len).collect::<Vec<_>>(),
        vec![100, 50]
    );
    assert_eq!(
        pulls.concat(),
        ids,
        "every id is pulled once, in feed order"
    );
    assert!(
        transport.calls()[1].url.contains("/sync/pull"),
        "the full chunk is pulled before the next page is read"
    );
}

/// §5.14 (#5411 review): the pull of a refs page's `deleted` ids answered with
/// no pull envelope reopens the cursor-skip repair, so the next pull re-reads
/// the feed and retries those deletes. The page's refs are still recorded and
/// pulled, and the bootstrap makes no extra request for the fault.
#[tokio::test]
async fn a_refs_pass_delete_pull_without_an_envelope_reopens_the_feed_re_read() {
    const OTHER: &str = "def456abc789";
    const REPAIR: &str = "sync.cursor_skip_repair";
    let db = scratch_db("delete-non-envelope");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[41u8; 32]).expect("keypair");
    db.call_blocking(|conn| {
        conn.execute(
            "INSERT INTO meta (key, value) VALUES (?1, 'done')",
            [REPAIR],
        )
        .map(|_| ())
        .map_err(|error| memry_core::api::errors::StorageError::Failed {
            what: error.to_string(),
        })
    })
    .expect("the finished repair");

    let transport = FakeTransport::new(vec![
        response(200, &changes_page(&[(OTHER, "note")], &[NOTE], 10, false)),
        response(200, &json!({"error": "upstream"}).to_string()),
        response(
            200,
            &json!({"items": [record_envelope(OTHER, "note")]}).to_string(),
        ),
        response(
            200,
            &json!({"notes": {OTHER: {"updates": [], "hasMore": false, "floor": 0}},
                "snapshotMeta": {}})
            .to_string(),
        ),
    ]);
    let sink = Arc::new(CapturedDiagnostics::default());
    let report = first_sync(&db, transport.clone(), public_key, RecordedProgress::new())
        .with_diagnostics(RunDiagnostics::new(sink.clone()))
        .run(epoch(MODIFIED_AT) + 1_000)
        .await
        .expect("the first sync");

    assert_eq!(report.refs_recorded, 1);
    assert_eq!(report.metadata_applied, 1, "the page's ref is not skipped");
    // #5247: the fault reaches the shell's log as a non-envelope pull, not as
    // an unverified id; a fresh device has no cursor yet.
    let refs_deletes = CoreDiagnostic::RefsDeletes {
        unverified: 0,
        non_envelope: 1,
        cursor: None,
    };
    assert!(sink.0.lock().unwrap().contains(&refs_deletes));
    assert_eq!(
        transport.calls_to("/sync/pull").len(),
        2,
        "one pull for the deleted id and one for the ref, no retry"
    );
    let (repair, other) = db
        .call_blocking(|conn| {
            Ok((
                read_meta(conn, REPAIR)?,
                sync_items::load(conn, "note", OTHER)?.map(|row| row.deleted_at),
            ))
        })
        .expect("the state");
    assert_eq!(repair, None, "the feed re-read is reopened");
    assert_eq!(other, Some(None), "the pulled ref is live");
}

/// §5.12.1, §5.14 (#5411 review): an id whose pull got no envelope is a server
/// fault, counted in `dropped_pages`, and never as an id the server answered
/// without a verified delete.
#[tokio::test]
async fn ids_in_a_pull_without_an_envelope_are_dropped_and_not_uncovered() {
    let db = scratch_db("fetch-non-envelope");
    let transport = FakeTransport::new(vec![response(
        200,
        &json!({"error": "upstream"}).to_string(),
    )]);
    let pull = PullLoop::new(
        http(transport),
        db,
        Declaration::subscribed(),
        ScriptedCipher::new(&[(NOTE, &note_payload())]),
    );
    let report = pull.fetch_ids(&[NOTE.to_owned()]).await.expect("the pull");
    assert_eq!(report.dropped_pages, 1);
    assert_eq!(report.uncovered, 0);
}

/// #2299 review A-5: a coversThrough push moves the server's watermark, so a
/// per-document cursor can sit between the old and the new one; the single
/// update route now advertises the snapshot, and a revision this device does
/// not hold is taken even when its sequence is not ahead of the cursor.
#[tokio::test]
async fn a_snapshot_whose_revision_is_not_held_is_taken_even_below_the_cursor() {
    let db = scratch_db("baseline-unheld");
    let (public_key, secret_key) =
        memry_core::crypto::sodium::sign_seed_keypair(&[23u8; 32]).expect("keypair");
    db.call_blocking(|conn| {
        HeldBody::never_purged(conn, NOTE)
            .and_then(|held| held.put_server_snapshot(b"unused", 4, Some("rev-1"), 1))
            .map_err(|error| memry_core::api::errors::StorageError::Failed {
                what: error.to_string(),
            })?;
        store::write_cursor(conn, &crdt_cursor_scope(NOTE), Some("10"), 1)
    })
    .expect("seed");

    let transport = FakeTransport::new(vec![
        // The probe advertises nothing; the page's own meta is what is due.
        response(200, &json!({"notes": {}}).to_string()),
        response(
            200,
            &json!({
                "updates": [],
                "hasMore": false,
                "snapshotMeta": {"sequenceNum": 8, "revision": "rev-2", "signerDeviceId": "device-a"}
            })
            .to_string(),
        ),
        response(
            200,
            &json!({
                "snapshot": packed_base64(NOTE, &body_update("covered"), &secret_key),
                "sequenceNum": 8,
                "signerDeviceId": "device-a",
                "revision": "rev-2"
            })
            .to_string(),
        ),
    ]);
    let bodies = BodyPull::new(
        http(transport.clone()),
        db.clone(),
        Declaration::subscribed(),
        RealCrdtCipher::with("device-a", public_key),
    );
    let report = bodies.pull_document(NOTE).await.expect("the pull");

    assert_eq!(report.baselines, 1);
    let stored = db
        .call_blocking(|conn| {
            update_log::snapshot(conn, Namespace::Server, NOTE).map_err(|error| {
                memry_core::api::errors::StorageError::Failed {
                    what: error.to_string(),
                }
            })
        })
        .expect("read")
        .expect("a snapshot");
    assert_eq!(stored.server_revision.as_deref(), Some("rev-2"));
    let cursor = db
        .call_blocking(|conn| store::read_cursor(conn, &crdt_cursor_scope(NOTE)))
        .expect("cursor");
    assert_eq!(
        cursor.as_deref(),
        Some("10"),
        "a baseline never moves the cursor back"
    );
}

/// #2299 review A-5/B-7: the refs pass moves the record cursor past body rows
/// it never serves, so it re-arms the legacy pull and no push claims that
/// cursor until a page that serves bodies has owed every held document. A
/// first sync that stops after it leaves the pull armed; only a completed one
/// stands in for it.
#[tokio::test]
async fn the_refs_pass_re_arms_the_legacy_body_pull() {
    let db = scratch_db("refs-rearm");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[29u8; 32]).expect("keypair");
    db.call_blocking(|conn| {
        conn.execute(
            "INSERT INTO meta (key, value) VALUES (?1, 'done')",
            [META_NOTE_BODY_LEGACY_PULL],
        )
        .map_err(|error| memry_core::api::errors::StorageError::Failed {
            what: error.to_string(),
        })
    })
    .expect("seed");

    let transport = FakeTransport::new(vec![
        response(200, &changes_page(&[(NOTE, "note")], &[NOTE], 10, true)),
        response(200, r#"{"items": []}"#),
        error_response(403, "SYNC_VAULT_FORBIDDEN", "not your vault"),
    ]);
    first_sync(&db, transport, public_key, RecordedProgress::new())
        .run(epoch(MODIFIED_AT) + 1_000)
        .await
        .expect_err("the second refs page was refused");

    let legacy = db
        .call_blocking(|conn| read_meta(conn, META_NOTE_BODY_LEGACY_PULL))
        .expect("read meta");
    assert_eq!(legacy, None);
}

/// The whole first sync wired to one scripted transport.
fn first_sync(
    db: &Db,
    transport: Arc<FakeTransport>,
    signer_public_key: Vec<u8>,
    progress: Arc<RecordedProgress>,
) -> FirstSync {
    let cipher = ScriptedCipher::new(&[(NOTE, &note_payload()), ("def456abc789", &note_payload())]);
    first_sync_with(db, transport, signer_public_key, progress, cipher)
}

fn first_sync_with(
    db: &Db,
    transport: Arc<FakeTransport>,
    signer_public_key: Vec<u8>,
    progress: Arc<RecordedProgress>,
    cipher: Arc<dyn RecordCipher>,
) -> FirstSync {
    let http = http(transport);
    let pull = Arc::new(PullLoop::new(
        Arc::clone(&http),
        db.clone(),
        Declaration::subscribed(),
        cipher,
    ));
    let bodies = Arc::new(BodyPull::new(
        http,
        db.clone(),
        Declaration::subscribed(),
        RealCrdtCipher::with("device-a", signer_public_key),
    ));
    FirstSync::new(pull, bodies, db.clone()).with_progress(progress)
}

fn bootstrap_opened()
-> Result<memry_core::seams::transport::HttpResponse, memry_core::api::errors::TransportError> {
    response(
        200,
        &json!({"session": {"token": "boot-token", "expiresAt": 4_000_000_000i64}, "tailCursor": 10})
            .to_string(),
    )
}

fn closed_with_token(transport: &FakeTransport) -> Vec<Option<String>> {
    transport
        .calls_to("/sync/bootstrap/close")
        .iter()
        .map(|call| call.headers.get(BOOTSTRAP_TOKEN_HEADER).cloned())
        .collect()
}

#[tokio::test]
async fn a_first_sync_that_fails_mid_run_still_closes_its_bootstrap_session() {
    // #5281: an early error return used to skip the close, so the session
    // held one of the user's two slots until it expired.
    let db = scratch_db("close-on-error");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[37u8; 32]).expect("keypair");
    let transport = FakeTransport::new(vec![
        bootstrap_opened(),
        error_response(400, "VALIDATION_ERROR", "the change feed refused"),
        response(200, &json!({"success": true}).to_string()),
    ]);
    let bootstrap = Arc::new(BootstrapClient::new(http(transport.clone())));

    let failed = first_sync(&db, transport.clone(), public_key, RecordedProgress::new())
        .with_bootstrap(bootstrap)
        .run(epoch(MODIFIED_AT) + 1_000)
        .await;

    assert!(failed.is_err(), "the change feed failure fails the run");
    assert_eq!(
        closed_with_token(&transport),
        [Some("boot-token".to_string())]
    );
}

#[tokio::test(start_paused = true)]
async fn a_first_sync_cancelled_mid_run_still_closes_its_bootstrap_session() {
    // A shell cancels by dropping the run (a foreign future, an aborted
    // task), which no `.await` after the passes survives.
    let db = scratch_db("close-on-cancel");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[38u8; 32]).expect("keypair");
    let transport = FakeTransport::slow(
        vec![
            bootstrap_opened(),
            response(200, &changes_page(&[(NOTE, "note")], &[], 10, false)),
            response(200, &json!({"success": true}).to_string()),
        ],
        50,
    );
    let bootstrap = Arc::new(BootstrapClient::new(http(transport.clone())));
    let run = first_sync(&db, transport.clone(), public_key, RecordedProgress::new())
        .with_bootstrap(Arc::clone(&bootstrap));

    // The open answers at 50 ms; at 75 ms the change feed is still in flight.
    let cancelled = tokio::time::timeout(
        std::time::Duration::from_millis(75),
        run.run(epoch(MODIFIED_AT) + 1_000),
    )
    .await;
    assert!(cancelled.is_err(), "the run was dropped mid-feed");
    assert_eq!(transport.call_count(), 2, "the open and the change feed");

    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert_eq!(
        closed_with_token(&transport),
        [Some("boot-token".to_string())]
    );
    assert_eq!(bootstrap.header(0), None);
}

#[tokio::test]
async fn a_dropped_guard_closes_the_open_session() {
    // A run dropped before its own close (the shell's task cancelled, a
    // panic) must not hold the server's bootstrap slot for an hour.
    let transport = FakeTransport::new(vec![
        response(
            200,
            &json!({"session": {"token": "boot-token", "expiresAt": 4_000_000_000i64}, "tailCursor": 10})
                .to_string(),
        ),
        response(200, &json!({"success": true}).to_string()),
    ]);
    let bootstrap = Arc::new(BootstrapClient::new(http(transport.clone())));
    assert!(bootstrap.open(1_000).await.elevated());

    drop(bootstrap.close_on_drop());

    for _ in 0..100 {
        if !transport.calls_to("/sync/bootstrap/close").is_empty() {
            break;
        }
        tokio::task::yield_now().await;
    }
    assert_eq!(transport.calls_to("/sync/bootstrap/close").len(), 1);
}

#[test]
fn a_replayed_update_is_skipped_rather_than_re_applied() {
    // §7.9's replay rule, at the storage layer: the same sequence twice is a
    // duplicate delivery, not new data, and the second one changes nothing.
    let db = scratch_db("replay");
    let update = body_update("once");
    db.call_blocking(|conn| {
        HeldBody::never_purged(conn, NOTE)
            .and_then(|held| held.append_server_update(1, &update, 1))
            .expect("first");
        HeldBody::never_purged(conn, NOTE)
            .and_then(|held| held.append_server_update(1, b"different", 2))
            .expect("second");
        Ok(())
    })
    .expect("append");

    let rows = db
        .call_blocking(|conn| {
            update_log::updates_after(conn, Namespace::Server, NOTE, 0).map_err(|error| {
                memry_core::api::errors::StorageError::Failed {
                    what: error.to_string(),
                }
            })
        })
        .expect("rows");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].update_blob, update);

    // And the bytes really are a note body, not an opaque blob this test
    // never proved anything about.
    let reader = Doc::new();
    reader
        .transact_mut()
        .apply_update(Update::decode_v1(&update).expect("decode"))
        .expect("apply");
    let fragment = reader.get_or_insert_xml_fragment("prosemirror");
    assert!(fragment.get_string(&reader.transact()).contains("once"));
}

// ------------------------------------------------- the parallel bodies pass

/// Answers by route rather than by order, because the elevated bodies pass
/// pulls several documents at once and their requests interleave. Every
/// document has no snapshot and an empty log; what the tests assert is how
/// the pass drove the server, not what the bodies said.
struct RoutedTransport {
    notes: Vec<String>,
    calls: Mutex<Vec<memry_core::seams::transport::HttpRequest>>,
    in_flight: AtomicU64,
    max_in_flight: AtomicU64,
}

impl RoutedTransport {
    fn new(notes: &[String]) -> Arc<Self> {
        Arc::new(Self {
            notes: notes.to_vec(),
            calls: Mutex::new(Vec::new()),
            in_flight: AtomicU64::new(0),
            max_in_flight: AtomicU64::new(0),
        })
    }

    fn crdt_calls(&self) -> Vec<memry_core::seams::transport::HttpRequest> {
        self.calls
            .lock()
            .unwrap()
            .iter()
            .filter(|call| call.url.contains("/sync/crdt/"))
            .cloned()
            .collect()
    }

    fn answer(&self, request: &memry_core::seams::transport::HttpRequest) -> String {
        let url = request.url.as_str();
        if url.ends_with("/sync/bootstrap") {
            json!({"session": {"token": "boot-token", "expiresAt": 4_000_000_000i64}, "tailCursor": 10})
                .to_string()
        } else if url.ends_with("/sync/bootstrap/close") {
            json!({}).to_string()
        } else if url.contains("/sync/changes") {
            let ids: Vec<(&str, &str)> =
                self.notes.iter().map(|id| (id.as_str(), "note")).collect();
            changes_page(&ids, &[], 10, false)
        } else if url.ends_with("/sync/pull") {
            let items: Vec<Json> = self
                .notes
                .iter()
                .map(|id| record_envelope(id, "note"))
                .collect();
            json!({"items": items}).to_string()
        } else if url.contains("/sync/crdt/snapshot/") {
            json!({"snapshot": Json::Null}).to_string()
        } else if url.contains("/sync/crdt/updates") {
            json!({"updates": [], "hasMore": false}).to_string()
        } else {
            panic!("unrouted request to {url}")
        }
    }
}

#[async_trait::async_trait]
impl memry_core::seams::transport::Transport for RoutedTransport {
    async fn send(
        &self,
        request: memry_core::seams::transport::HttpRequest,
    ) -> Result<memry_core::seams::transport::HttpResponse, memry_core::api::errors::TransportError>
    {
        self.calls.lock().unwrap().push(request.clone());
        let now = self.in_flight.fetch_add(1, Ordering::SeqCst) + 1;
        self.max_in_flight.fetch_max(now, Ordering::SeqCst);
        // Held long enough that concurrent pulls genuinely overlap. The clock
        // is paused, so this costs no real time.
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        self.in_flight.fetch_sub(1, Ordering::SeqCst);
        let body = self.answer(&request);
        Ok(memry_core::seams::transport::HttpResponse {
            status: 200,
            headers: std::collections::HashMap::new(),
            body: body.into_bytes(),
        })
    }

    fn open_socket(
        &self,
        _request: memry_core::seams::transport::SocketRequest,
        _listener: Arc<dyn memry_core::seams::transport::SocketListener>,
    ) -> Result<
        Arc<dyn memry_core::seams::transport::SocketHandle>,
        memry_core::api::errors::TransportError,
    > {
        Err(memry_core::api::errors::TransportError::Failed {
            what: "no sockets".to_string(),
        })
    }
}

#[tokio::test(start_paused = true)]
async fn an_elevated_first_sync_pulls_bodies_in_parallel_with_the_session_token() {
    let db = scratch_db("parallel");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[31u8; 32]).expect("keypair");
    let notes: Vec<String> = (0..10).map(|n| format!("note{n:08}")).collect();
    let transport = RoutedTransport::new(&notes);
    let http = Arc::new(HttpClient::new(
        transport.clone(),
        "https://sync.example",
        ClientIdentity::new("ios", "1.2.3").expect("a valid identity"),
    ));
    let payloads: Vec<(String, String)> = notes
        .iter()
        .map(|id| (id.clone(), note_payload()))
        .collect();
    let payload_refs: Vec<(&str, &str)> = payloads
        .iter()
        .map(|(id, payload)| (id.as_str(), payload.as_str()))
        .collect();
    let bootstrap = Arc::new(BootstrapClient::new(Arc::clone(&http)));
    let pull = Arc::new(PullLoop::new(
        Arc::clone(&http),
        db.clone(),
        Declaration::subscribed(),
        ScriptedCipher::new(&payload_refs),
    ));
    let bodies = Arc::new(
        BodyPull::new(
            http,
            db.clone(),
            Declaration::subscribed(),
            RealCrdtCipher::with("device-a", public_key),
        )
        .with_bootstrap(Arc::clone(&bootstrap)),
    );
    let progress = RecordedProgress::new();
    let report = FirstSync::new(pull, bodies, db.clone())
        .with_bootstrap(bootstrap)
        .with_progress(progress.clone())
        .run(epoch(MODIFIED_AT) + 1_000)
        .await
        .expect("the first sync");

    assert!(report.elevated);
    assert_eq!(report.bodies.documents, notes.len());

    // A batch answer without `notes` serves no document, so each still
    // costs its snapshot and its updates page...
    let crdt = transport.crdt_calls();
    assert_eq!(crdt.len(), 1 + notes.len() * 2);
    // ...and each of them carries the token, so `crdt_pull` runs at the
    // elevated ceiling rather than at 600/min.
    assert!(crdt.iter().all(|call| {
        call.headers.get(BOOTSTRAP_TOKEN_HEADER).map(String::as_str) == Some("boot-token")
    }));
    // The close names its session, or the server answers 401 and the user's
    // concurrent-session slot stays held until the token expires (§10.2).
    let closes: Vec<_> = transport
        .calls
        .lock()
        .unwrap()
        .iter()
        .filter(|call| call.url.ends_with("/sync/bootstrap/close"))
        .cloned()
        .collect();
    assert_eq!(closes.len(), 1);
    assert_eq!(
        closes[0]
            .headers
            .get(BOOTSTRAP_TOKEN_HEADER)
            .map(String::as_str),
        Some("boot-token")
    );

    // Overlapping, and never wider than the elevated cap.
    let widest = transport.max_in_flight.load(Ordering::SeqCst) as usize;
    assert!(widest > 1, "the bodies pass ran one document at a time");
    assert!(widest <= BODY_CONCURRENCY_ELEVATED);

    // FR-028: the bar only moves forwards, and ends full.
    let bodies_progress: Vec<u64> = progress
        .seen()
        .iter()
        .filter(|p| p.phase == FirstSyncPhase::Bodies)
        .map(|p| p.completed)
        .collect();
    assert_eq!(
        bodies_progress,
        (1..=notes.len() as u64).collect::<Vec<_>>()
    );
}

#[tokio::test(start_paused = true)]
async fn a_rate_limited_document_is_paused_out_and_retried_rather_than_failing_the_run() {
    let db = scratch_db("rate-limited");
    let (public_key, secret_key) =
        memry_core::crypto::sodium::sign_seed_keypair(&[37u8; 32]).expect("keypair");
    let update = body_update("After the pause");

    let transport = FakeTransport::new(vec![
        response(200, &changes_page(&[(NOTE, "note")], &[], 10, false)),
        response(
            200,
            &json!({"items": [record_envelope(NOTE, "note")]}).to_string(),
        ),
        http_fakes::probe_refused(),
        // `crdt_pull` is `retryOn429: false`: before, this one answer failed
        // the whole first sync.
        http_fakes::response_with_header(
            429,
            r#"{"error":{"code":"RATE_LIMITED","message":"Too many requests"}}"#,
            ("retry-after", "7"),
        ),
        response(200, &json!({"snapshot": Json::Null}).to_string()),
        response(
            200,
            &json!({"updates": [{
                "sequenceNum": 1,
                "data": packed_base64(NOTE, &update, &secret_key),
                "signerDeviceId": "device-a"
            }], "hasMore": false})
            .to_string(),
        ),
    ]);

    let started = tokio::time::Instant::now();
    let report = first_sync(&db, transport.clone(), public_key, RecordedProgress::new())
        .run(epoch(MODIFIED_AT) + 1_000)
        .await
        .expect("the first sync survives a 429");

    assert!(
        started.elapsed() >= std::time::Duration::from_secs(7),
        "the Retry-After was waited out"
    );
    assert_eq!(report.bodies.updates, 1);
    assert_eq!(text_of(&db, NOTE), "After the pause");
    assert_eq!(
        transport
            .calls_to(&format!("/sync/crdt/snapshot/{NOTE}"))
            .len(),
        2,
        "the refused request was sent again"
    );
}

#[derive(Default)]
struct CapturedDiagnostics(Mutex<Vec<CoreDiagnostic>>);

impl DiagnosticsSink for CapturedDiagnostics {
    fn record(&self, event: CoreDiagnostic) {
        self.0.lock().unwrap().push(event);
    }
}

#[tokio::test]
async fn a_completed_first_sync_reports_a_stopped_body_without_advancing_its_cursor() {
    let db = scratch_db("stopped-body-diagnostic");
    let (public_key, _) =
        memry_core::crypto::sodium::sign_seed_keypair(&[44u8; 32]).expect("keypair");
    let transport = FakeTransport::new(vec![
        response(200, &changes_page(&[(NOTE, "note")], &[], 10, false)),
        response(200, &json!({"items": [record_envelope(NOTE, "note")]}).to_string()),
        response(200, &json!({"notes": {
            NOTE: {"updates": [{"sequenceNum": 1, "data": "!", "signerDeviceId": "device-a"}], "hasMore": false, "floor": 0}
        }, "snapshotMeta": {}}).to_string()),
    ]);
    let sink = Arc::new(CapturedDiagnostics::default());
    let fill = first_sync(&db, transport, public_key, RecordedProgress::new())
        .with_diagnostics(RunDiagnostics::new(sink.clone()));
    let report = fill
        .run(epoch(MODIFIED_AT) + 1_000)
        .await
        .expect("partial first sync is interactive");

    assert!(fill.is_complete().await.expect("durable completion"));
    assert_eq!(report.metadata_applied, 1);
    assert_eq!(report.metadata_corrupt, 0);
    assert_eq!(report.bodies.stopped, [NOTE]);
    assert_eq!(report.bodies_owed, 1);
    let cursor = db
        .call_blocking(|conn| store::read_cursor(conn, &crdt_cursor_scope(NOTE)))
        .expect("body cursor");
    assert!(
        cursor.is_none(),
        "the next pass must still see the stopped update"
    );
    let events: Vec<_> = sink
        .0
        .lock()
        .unwrap()
        .iter()
        .copied()
        .filter(|event| {
            matches!(
                event,
                CoreDiagnostic::UnopenedItems { .. } | CoreDiagnostic::UnopenedInventoryFailed
            )
        })
        .collect();
    assert_eq!(
        events,
        [CoreDiagnostic::UnopenedItems {
            cause: UnopenedCause::InvalidBase64,
            item_type: DiagnosticItemType::BodyUpdate,
            count: 1
        },]
    );
}

/// #5215: the incident's first sync. The bootstrap open is refused 409, so the
/// run is unelevated, and the one document's pull meets a 5xx probe and a 429.
/// The sink gets what a support reader needs to see why it was slow, from
/// numbers alone.
#[tokio::test(start_paused = true)]
async fn a_first_sync_tells_the_sink_its_bootstrap_result_concurrency_and_per_phase_requests() {
    let db = scratch_db("diagnostics");
    let (public_key, secret_key) =
        memry_core::crypto::sodium::sign_seed_keypair(&[37u8; 32]).expect("keypair");
    let update = body_update("After the pause");
    let transport = FakeTransport::new(vec![
        error_response(409, "BOOTSTRAP_NOT_ELIGIBLE", "this device already pulled"),
        response(200, &changes_page(&[(NOTE, "note")], &[], 10, false)),
        response(
            200,
            &json!({"items": [record_envelope(NOTE, "note")]}).to_string(),
        ),
        http_fakes::probe_refused(),
        http_fakes::response_with_header(
            429,
            r#"{"error":{"code":"RATE_LIMITED","message":"Too many requests"}}"#,
            ("retry-after", "7"),
        ),
        response(200, &json!({"snapshot": Json::Null}).to_string()),
        response(
            200,
            &json!({"updates": [{
                "sequenceNum": 1,
                "data": packed_base64(NOTE, &update, &secret_key),
                "signerDeviceId": "device-a"
            }], "hasMore": false})
            .to_string(),
        ),
    ]);
    let sink = Arc::new(CapturedDiagnostics::default());
    let diagnostics = RunDiagnostics::new(sink.clone());
    let plain = http(transport.clone());
    let counted = diagnostics.observe(&plain);
    let pull = Arc::new(PullLoop::new(
        Arc::clone(&counted),
        db.clone(),
        Declaration::subscribed(),
        ScriptedCipher::new(&[(NOTE, &note_payload())]),
    ));
    let bootstrap =
        Arc::new(BootstrapClient::new(plain).with_diagnostics(Arc::clone(&diagnostics)));
    let bodies = Arc::new(
        BodyPull::new(
            counted,
            db.clone(),
            Declaration::subscribed(),
            RealCrdtCipher::with("device-a", public_key),
        )
        .with_bootstrap(Arc::clone(&bootstrap)),
    );

    FirstSync::new(pull, bodies, db.clone())
        .with_bootstrap(bootstrap)
        .with_diagnostics(diagnostics)
        .run(epoch(MODIFIED_AT) + 1_000)
        .await
        .expect("the first sync survives a 429");

    // The counts are the contract; elapsed time is the run's own clock.
    let events: Vec<CoreDiagnostic> = sink
        .0
        .lock()
        .unwrap()
        .iter()
        .map(|event| match *event {
            CoreDiagnostic::PhaseStats {
                phase,
                finished,
                requests,
                ..
            } => CoreDiagnostic::PhaseStats {
                phase,
                finished,
                elapsed_ms: 0,
                requests,
            },
            other => other,
        })
        .collect();
    let finished = |phase, requests| CoreDiagnostic::PhaseStats {
        phase,
        finished: true,
        elapsed_ms: 0,
        requests,
    };
    let one_request = RequestStats {
        requests: 1,
        ..RequestStats::default()
    };
    assert_eq!(
        events,
        vec![
            CoreDiagnostic::BootstrapOpened {
                outcome: BootstrapOutcome::NotEligible,
                status: 409,
            },
            finished(DiagnosticPhase::Refs, one_request),
            finished(DiagnosticPhase::Metadata, one_request),
            CoreDiagnostic::BodyPassStarted {
                elevated: false,
                concurrency: 1,
                documents: 1,
                up_to_date: Some(0),
            },
            // The refused probe, the 429, the snapshot and the updates: the
            // document went back on the queue and waited out the Retry-After.
            finished(
                DiagnosticPhase::Bodies,
                RequestStats {
                    requests: 4,
                    retries: 1,
                    rate_limited: 1,
                    rate_limit_wait_ms: 7_000,
                    server_errors: 1,
                    ..RequestStats::default()
                }
            ),
        ]
    );
}

/// #3253: a note the window left behind is owed a body pull, so the pass's
/// body step sweeps it in later, as desktop's paced catch-up does.
#[tokio::test]
async fn a_note_outside_the_window_is_owed_a_body_pull() {
    let db = scratch_db("out-of-window");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[23u8; 32]).expect("keypair");
    let transport = FakeTransport::new(vec![
        response(200, &changes_page(&[(NOTE, "note")], &[], 10, false)),
        response(
            200,
            &json!({"items": [record_envelope(NOTE, "note")]}).to_string(),
        ),
        // Nothing for the bodies pass: the note is sixty days old.
    ]);
    let sixty_days_ms = 60 * 24 * 60 * 60 * 1_000;
    let report = first_sync(&db, transport.clone(), public_key, RecordedProgress::new())
        .run(epoch(MODIFIED_AT) + sixty_days_ms)
        .await
        .expect("the first sync");

    assert_eq!(report.bodies.documents, 0, "outside the window");
    assert_eq!(transport.call_count(), 2);
    let owed = db
        .call_blocking(|conn| memry_core::sync::body_debt::owed(conn))
        .expect("debts");
    assert_eq!(owed, vec![NOTE.to_owned()]);
}

/// Desktop's first sync ([`FirstSyncLimits::ALL`]) has no window: a sixty-day-old note's body
/// is pulled with the rest, as Electron's is.
#[tokio::test]
async fn an_unwindowed_first_sync_pulls_a_note_older_than_the_window() {
    let db = scratch_db("unwindowed");
    let (public_key, secret_key) =
        memry_core::crypto::sodium::sign_seed_keypair(&[29u8; 32]).expect("keypair");
    let transport = FakeTransport::new(vec![
        response(200, &changes_page(&[(NOTE, "note")], &[], 10, false)),
        response(
            200,
            &json!({"items": [record_envelope(NOTE, "note")]}).to_string(),
        ),
        http_fakes::probe_refused(),
        response(200, &json!({"snapshot": Json::Null}).to_string()),
        response(
            200,
            &json!({"updates": [{
                "sequenceNum": 1,
                "data": packed_base64(NOTE, &body_update("Old words"), &secret_key),
                "createdAt": 1_700_000_000_000i64,
                "signerDeviceId": "device-a"
            }], "hasMore": false})
            .to_string(),
        ),
    ]);
    let sixty_days_ms = 60 * 24 * 60 * 60 * 1_000;
    let report = first_sync(&db, transport, public_key, RecordedProgress::new())
        .with_limits(FirstSyncLimits::ALL)
        .run(epoch(MODIFIED_AT) + sixty_days_ms)
        .await
        .expect("the first sync");

    assert_eq!(report.bodies.documents, 1, "no window");
    assert_eq!(text_of(&db, NOTE), "Old words");
}

// ------------------------------------------- "owed" means "awaits its body"
//
// `body_debt`'s invariant: a live note or journal whose record came from the
// server and whose server body this device's log does not wholly hold is owed.
// The external feed and the snapshot push trust it, so every door the first
// sync opens has a test: the metadata pass's apply, a run that dies before its
// bodies, and a body pull that stopped in a run that still completed.

fn is_owed(db: &Db, doc_id: &str) -> bool {
    let id = doc_id.to_owned();
    db.call_blocking(move |conn| memry_core::sync::body_debt::is_owed(conn, &id))
        .expect("the debt")
}

const OTHER: &str = "def456abc789";
const OLDER: &str = "2026-09-09T00:00:00.000Z";

#[tokio::test]
async fn a_document_record_the_metadata_pass_applies_is_owed_in_the_same_step() {
    let db = scratch_db("metadata-owes");
    let transport = FakeTransport::new(vec![response(
        200,
        &json!({"items": [record_envelope(NOTE, "note")]}).to_string(),
    )]);
    let pull = PullLoop::new(
        http(transport),
        db.clone(),
        Declaration::subscribed(),
        ScriptedCipher::new(&[(NOTE, &note_payload())]),
    );
    let report = pull.fetch_ids(&[NOTE.to_owned()]).await.expect("the fetch");
    assert_eq!(report.applied, 1);
    assert!(
        is_owed(&db, NOTE),
        "the record is here and its body is not: nothing may build on the empty document"
    );
}

#[tokio::test]
async fn a_first_sync_that_dies_before_a_body_arrives_leaves_its_document_owed() {
    let db = scratch_db("dies-before-body");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[29u8; 32]).expect("keypair");
    let transport = FakeTransport::new(vec![
        response(200, &changes_page(&[(NOTE, "note")], &[], 10, false)),
        response(
            200,
            &json!({"items": [record_envelope(NOTE, "note")]}).to_string(),
        ),
        // The bodies pass: the network is gone.
        Err(memry_core::api::errors::TransportError::Cancelled),
        Err(memry_core::api::errors::TransportError::Cancelled),
    ]);
    let run = first_sync(&db, transport, public_key, RecordedProgress::new())
        .run(epoch(MODIFIED_AT) + 1_000)
        .await;
    assert!(run.is_err(), "the run died in its bodies pass");
    assert!(is_owed(&db, NOTE), "inside the window, and not merged");
}

/// A run an older build began applied its records without debts. The resumed
/// run's bodies pass owes them before it pulls, so one that dies there still
/// leaves the document owed.
#[tokio::test]
async fn a_record_applied_without_a_debt_is_owed_by_the_bodies_pass_before_it_pulls() {
    let db = scratch_db("older-build-resume");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[41u8; 32]).expect("keypair");
    let older_build = FakeTransport::new(vec![
        response(200, &changes_page(&[(NOTE, "note")], &[], 10, false)),
        response(
            200,
            &json!({"items": [record_envelope(NOTE, "note")]}).to_string(),
        ),
        Err(memry_core::api::errors::TransportError::Cancelled),
        Err(memry_core::api::errors::TransportError::Cancelled),
    ]);
    let run = first_sync(
        &db,
        older_build,
        public_key.clone(),
        RecordedProgress::new(),
    )
    .run(epoch(MODIFIED_AT) + 1_000)
    .await;
    assert!(run.is_err());
    // What a build before this invariant left behind: the record, no debt.
    db.call_blocking(|conn| memry_core::sync::body_debt::settle(conn, NOTE))
        .expect("settle");

    let resumed = FakeTransport::new(vec![
        response(200, &changes_page(&[], &[], 10, false)),
        Err(memry_core::api::errors::TransportError::Cancelled),
        Err(memry_core::api::errors::TransportError::Cancelled),
    ]);
    let run = first_sync(&db, resumed, public_key, RecordedProgress::new())
        .run(epoch(MODIFIED_AT) + 2_000)
        .await;
    assert!(run.is_err(), "the resumed run died in its bodies pass");
    assert!(is_owed(&db, NOTE));
}

#[tokio::test]
async fn a_window_document_whose_pull_stopped_stays_owed_and_a_merged_one_is_settled() {
    let db = scratch_db("window-settle");
    let (public_key, secret_key) =
        memry_core::crypto::sodium::sign_seed_keypair(&[31u8; 32]).expect("keypair");
    let older = json!({"title": "Other", "modifiedAt": OLDER}).to_string();
    let transport = FakeTransport::new(vec![
        response(
            200,
            &changes_page(&[(NOTE, "note"), (OTHER, "note")], &[], 10, false),
        ),
        response(
            200,
            &json!({"items": [record_envelope(NOTE, "note"), record_envelope(OTHER, "note")]})
                .to_string(),
        ),
        // Newest first: NOTE merges to the server's head.
        http_fakes::probe_refused(),
        response(200, &json!({"snapshot": Json::Null}).to_string()),
        response(
            200,
            &json!({"updates": [{
                "sequenceNum": 1,
                "data": packed_base64(NOTE, &body_update("merged"), &secret_key),
                "signerDeviceId": "device-a"
            }], "hasMore": false})
            .to_string(),
        ),
        // OTHER stops at an update whose signer this device cannot resolve.
        response(200, &json!({"snapshot": Json::Null}).to_string()),
        response(
            200,
            &json!({"updates": [
                {"sequenceNum": 1, "data": packed_base64(OTHER, &body_update("first"), &secret_key), "signerDeviceId": "device-a"},
                {"sequenceNum": 2, "data": packed_base64(OTHER, &body_update("second"), &secret_key), "signerDeviceId": "device-unknown"}
            ], "hasMore": false})
            .to_string(),
        ),
    ]);
    let http = http(transport);
    let pull = Arc::new(PullLoop::new(
        Arc::clone(&http),
        db.clone(),
        Declaration::subscribed(),
        ScriptedCipher::new(&[(NOTE, &note_payload()), (OTHER, &older)]),
    ));
    let bodies = Arc::new(BodyPull::new(
        http,
        db.clone(),
        Declaration::subscribed(),
        RealCrdtCipher::with("device-a", public_key),
    ));
    let report = FirstSync::new(pull, bodies, db.clone())
        .run(epoch(MODIFIED_AT) + 1_000)
        .await
        .expect("a stop does not fail the run");
    assert_eq!(report.bodies.stopped, vec![OTHER.to_owned()]);
    assert!(
        !is_owed(&db, NOTE),
        "its pull reached the head and stored it all"
    );
    assert!(
        is_owed(&db, OTHER),
        "its log holds update 1 and not update 2: a partial body is still owed"
    );
}

/// The end of the chain the invariant protects: an outside edit of a note the
/// first sync has typed but not given its body yet is held, and once the body
/// has merged the same edit lands on top of it, so the text appears once.
#[cfg(feature = "markdown")]
#[tokio::test]
async fn an_outside_edit_waits_for_the_body_the_first_sync_has_not_pulled_yet() {
    use memry_core::domain::external_feed::{
        FeedInput, FeedOutcome, feed_external_edit, seed_body_if_empty,
    };
    use memry_core::markdown::convert::api::Converter;
    use memry_core::markdown::schema::callout_types::CalloutTypes;

    let db = scratch_db("feed-waits");
    let (public_key, secret_key) =
        memry_core::crypto::sodium::sign_seed_keypair(&[37u8; 32]).expect("keypair");
    let dying = FakeTransport::new(vec![
        response(200, &changes_page(&[(NOTE, "note")], &[], 10, false)),
        response(
            200,
            &json!({"items": [record_envelope(NOTE, "note")]}).to_string(),
        ),
        Err(memry_core::api::errors::TransportError::Cancelled),
        Err(memry_core::api::errors::TransportError::Cancelled),
    ]);
    let run = first_sync(&db, dying, public_key.clone(), RecordedProgress::new())
        .run(epoch(MODIFIED_AT) + 1_000)
        .await;
    assert!(run.is_err());

    let converter = Converter::new(CalloutTypes::new(Vec::new()));
    let file = "Hello from the server\n\nA line typed in another editor";
    let write = |seed: bool| {
        db.call_blocking(|conn| {
            let input = FeedInput {
                note_id: NOTE,
                markdown: file,
                note_path: Some("A note.md"),
                writing: None,
                frontmatter: None,
                embeds: None,
            };
            Ok(if seed {
                seed_body_if_empty(conn, &converter, input, "device-local", 5)
            } else {
                feed_external_edit(conn, &converter, input, "device-local", 5)
            })
        })
        .expect("storage")
        .expect("the feed itself does not fail")
    };
    let local_updates = || {
        db.call_blocking(|conn| {
            Ok(conn
                .query_row(
                    "SELECT COUNT(*) FROM outbox WHERE item_id = ?1",
                    [NOTE],
                    |row| row.get::<_, i64>(0),
                )
                .expect("count"))
        })
        .expect("count")
    };
    assert_eq!(
        write(true),
        FeedOutcome::Owed,
        "the seed of an adopted file"
    );
    assert_eq!(
        write(false),
        FeedOutcome::Owed,
        "the feed of a changed file"
    );
    assert_eq!(local_updates(), 0, "no second copy of the body to push");

    // The server body as a peer's editor wrote it (the converter's layout).
    let authored: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
    let sink: UpdateSink = {
        let authored = Arc::clone(&authored);
        Arc::new(move |_, bytes: &[u8]| authored.lock().unwrap().push(bytes.to_vec()))
    };
    let peer = DocumentRegistry::new("device-a", sink)
        .get_or_open(NOTE)
        .expect("open");
    assert!(converter.seed_body(
        &peer,
        "Hello from the server",
        None,
        None,
        &memry_core::markdown::convert::NoEmbeds
    ));
    let seeded = authored.lock().unwrap().remove(0);
    let resumed = FakeTransport::new(vec![
        response(200, &changes_page(&[], &[], 10, false)),
        http_fakes::probe_refused(),
        response(200, &json!({"snapshot": Json::Null}).to_string()),
        response(
            200,
            &json!({"updates": [{
                "sequenceNum": 1,
                "data": packed_base64(NOTE, &seeded, &secret_key),
                "signerDeviceId": "device-a"
            }], "hasMore": false})
            .to_string(),
        ),
    ]);
    first_sync(&db, resumed, public_key, RecordedProgress::new())
        .run(epoch(MODIFIED_AT) + 2_000)
        .await
        .expect("the resumed run");
    assert!(!is_owed(&db, NOTE));

    assert_eq!(write(false), FeedOutcome::Fed);
    let text = text_of(&db, NOTE);
    assert_eq!(
        text.matches("Hello from the server").count(),
        1,
        "the edit landed on the server body, not beside it: {text:?}"
    );
    assert!(text.contains("A line typed in another editor"), "{text:?}");
}

/// A first sync iOS killed in the bodies pass resumes without pulling the
/// documents it finished. Before, the relaunch restarted the bar at 0 and sent
/// every finished document a probe and an updates page again.
#[tokio::test]
async fn a_resumed_bodies_pass_counts_finished_documents_and_pulls_them_no_more() {
    let db = scratch_db("resume-bodies");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[41u8; 32]).expect("keypair");
    let other = "def456abc789";

    // The first run finishes one empty document, then dies on the second.
    let dying = FakeTransport::new(vec![
        response(
            200,
            &changes_page(&[(NOTE, "note"), (other, "note")], &[], 10, false),
        ),
        response(
            200,
            &json!({"items": [record_envelope(NOTE, "note"), record_envelope(other, "note")]})
                .to_string(),
        ),
        http_fakes::probe_refused(),
        response(200, &json!({"snapshot": Json::Null}).to_string()),
        response(200, &json!({"updates": [], "hasMore": false}).to_string()),
        Err(memry_core::api::errors::TransportError::Cancelled),
    ]);
    let killed = first_sync(&db, dying, public_key.clone(), RecordedProgress::new())
        .run(epoch(MODIFIED_AT) + 1_000)
        .await;
    assert!(killed.is_err(), "the run died mid-bodies");
    let held = |doc: &str| {
        let scope = crdt_cursor_scope(doc);
        db.call_blocking(move |conn| store::read_cursor(conn, &scope))
            .expect("cursor")
    };
    let (done, left) = if held(NOTE).is_some() {
        (NOTE, other)
    } else {
        (other, NOTE)
    };
    assert_eq!(held(done).as_deref(), Some("0"));
    assert_eq!(held(left), None);

    let resumed = FakeTransport::new(vec![
        response(200, &changes_page(&[], &[], 10, false)),
        // One probe for both: still empty, and no snapshot (the key is
        // present, so the server advertises snapshots). Its page serves the
        // unfinished document too.
        response(
            200,
            &json!({"notes": {
                done: {"updates": [], "hasMore": false, "floor": 0},
                left: {"updates": [], "hasMore": false, "floor": 0}
            }, "snapshotMeta": {}})
            .to_string(),
        ),
    ]);
    let progress = RecordedProgress::new();
    let report = first_sync(&db, resumed.clone(), public_key, progress.clone())
        .run(epoch(MODIFIED_AT) + 2_000)
        .await
        .expect("the resumed run");

    assert_eq!(report.bodies.documents, 2);
    assert!(
        resumed.calls().iter().all(|call| !call
            .url
            .contains(&format!("/sync/crdt/snapshot/{done}"))
            && !call.url.contains(&format!("note_id={done}"))),
        "the finished document was pulled again"
    );
    assert_eq!(resumed.calls_to("/sync/crdt/updates/batch").len(), 1);
    let bodies_progress: Vec<(u64, Option<u64>)> = progress
        .seen()
        .iter()
        .filter(|p| p.phase == FirstSyncPhase::Bodies)
        .map(|p| (p.completed, p.total))
        .collect();
    assert_eq!(bodies_progress, vec![(1, Some(2)), (2, Some(2))]);
}

#[tokio::test]
async fn a_probe_showing_nothing_new_and_the_held_snapshot_sends_no_pull() {
    let db = scratch_db("probe-current");
    let (public_key, _secret) =
        memry_core::crypto::sodium::sign_seed_keypair(&[43u8; 32]).expect("keypair");
    db.call_blocking(|conn| {
        HeldBody::never_purged(conn, NOTE)
            .and_then(|held| held.put_server_snapshot(b"unused", 4, Some("rev-1"), 1))
            .map_err(|error| memry_core::api::errors::StorageError::Failed {
                what: error.to_string(),
            })?;
        store::write_cursor(conn, &crdt_cursor_scope(NOTE), Some("5"), 1)
    })
    .expect("seed");
    let transport = FakeTransport::new(vec![response(
        200,
        &json!({
            "notes": {NOTE: {"updates": [], "hasMore": false, "floor": 0}},
            "snapshotMeta": {NOTE: {"sequenceNum": 4, "revision": "rev-1"}}
        })
        .to_string(),
    )]);
    let bodies = BodyPull::new(
        http(transport.clone()),
        db.clone(),
        Declaration::subscribed(),
        RealCrdtCipher::with("device-a", public_key),
    );

    let report = bodies.pull_document(NOTE).await.expect("the pull");
    assert!(report.merged());
    assert_eq!(report.requests, 1);
    assert_eq!(transport.call_count(), 1);
}
