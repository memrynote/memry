//! The per-update cap of the incremental route, chapter 07 §7.4.2, at the
//! push coordinator: where the line sits, and what each side of it does.
//!
//! Real SQLite and `HttpClient`; the sealer passes the update through (so the
//! base64 length is exact) and the snapshot seam is the one the coordinator
//! defines. The end-to-end path through `sync_now` is in
//! `api_sync_oversized_update.rs`.

#[allow(unused_imports)]
use crate::http_fakes;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use http_fakes::{FakeTransport, body_json, response};
use memry_core::api::errors::{ApiError, StorageError};
use memry_core::crdt::snapshot_cadence::SnapshotRequests;
use memry_core::domain::notes::{self, NewNote};
use memry_core::protocol::crdt_envelope::MAX_UPDATE_PAYLOAD_CHARS;
use memry_core::protocol::envelope::EnvelopeError;
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::protocol::types::Declaration;
use memry_core::storage::{Db, open_data};
use memry_core::sync::admission::CrdtAdmission;
use memry_core::sync::body_pull::{
    BodyPull, CrdtCipher, PackEntrySeed, PackUpdateSeed, PackedUpdate,
};
use memry_core::sync::outbox::{self, Change};
use memry_core::sync::push::{
    PendingRecord, PushCoordinator, PushSealer, SnapshotFallback, SnapshotFallbackOutcome,
};
use serde_json::{Value as Json, json};
use yrs::{ReadTxn as _, StateVector, Text as _, Transact as _};

/// Seals nothing: the packed bytes are the update, so base64 length is exact.
struct Passthrough;

impl PushSealer for Passthrough {
    fn seal_record(&self, _item: &PendingRecord) -> Result<Json, EnvelopeError> {
        unreachable!("CRDT rows only")
    }

    fn seal_crdt_update(&self, _doc_id: &str, update: &[u8]) -> Result<Vec<u8>, EnvelopeError> {
        Ok(update.to_vec())
    }
}

/// A sealer whose update is past the cap the sealer itself enforces.
struct TooLarge;

impl PushSealer for TooLarge {
    fn seal_record(&self, _item: &PendingRecord) -> Result<Json, EnvelopeError> {
        unreachable!("CRDT rows only")
    }

    fn seal_crdt_update(&self, _doc_id: &str, _update: &[u8]) -> Result<Vec<u8>, EnvelopeError> {
        Err(EnvelopeError::ItemTooLarge {
            bytes: 11 * 1024 * 1024,
            max_bytes: 10 * 1024 * 1024,
        })
    }
}

/// A seam that fails the way a dead network or a policy block does.
struct Offline;

#[async_trait::async_trait]
impl SnapshotFallback for Offline {
    async fn push_snapshot(&self, _doc_id: &str) -> Result<SnapshotFallbackOutcome, ApiError> {
        Err(ApiError::WritesDisabled {
            message: "writes are off".to_owned(),
        })
    }
}

struct Spy {
    docs: Mutex<Vec<String>>,
    answer: SnapshotFallbackOutcome,
    /// How long the second call takes, so a short retry delay can run out
    /// while the wave is still going.
    second_call_takes: std::time::Duration,
}

#[async_trait::async_trait]
impl SnapshotFallback for Spy {
    async fn push_snapshot(&self, doc_id: &str) -> Result<SnapshotFallbackOutcome, ApiError> {
        let call = {
            let mut docs = self.docs.lock().unwrap();
            docs.push(doc_id.to_owned());
            docs.len()
        };
        if call == 2 {
            tokio::time::sleep(self.second_call_takes).await;
        }
        Ok(self.answer.clone())
    }
}

fn spy(answer: SnapshotFallbackOutcome) -> Arc<Spy> {
    Arc::new(Spy {
        docs: Mutex::new(Vec::new()),
        answer,
        second_call_takes: std::time::Duration::ZERO,
    })
}

fn scratch_db() -> Db {
    let dir: PathBuf = tempfile::Builder::new()
        .prefix("memry-update-cap-")
        .tempdir()
        .expect("the scratch directory")
        .keep();
    open_data(&dir.join("data.db")).expect("open data.db")
}

/// Queues one update of `bytes` bytes at timestamp `at`.
fn queue_at(db: &Db, doc_id: &str, bytes: usize, at: i64) {
    let doc_id = doc_id.to_owned();
    db.call_blocking(move |conn| {
        outbox::commit(
            conn,
            &Change::crdt_update("note", &doc_id, vec![7u8; bytes]),
            at,
            |_| Ok::<(), StorageError>(()),
        )?;
        Ok(())
    })
    .expect("queue");
}

/// Queues one update of `bytes` bytes, whose base64 is `4 * ceil(bytes / 3)`.
fn queue(db: &Db, doc_id: &str, bytes: usize) {
    queue_at(db, doc_id, bytes, 1);
}

fn left(db: &Db) -> Vec<(i64, Option<String>)> {
    db.call_blocking(|conn| {
        let mut statement = conn
            .prepare("SELECT attempt_count, last_error FROM outbox ORDER BY id")
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
        Ok(rows)
    })
    .expect("read the outbox")
}

fn coordinator(db: &Db, transport: Arc<FakeTransport>) -> PushCoordinator {
    coordinator_sealing(db, transport, Arc::new(Passthrough))
}

fn coordinator_sealing(
    db: &Db,
    transport: Arc<FakeTransport>,
    sealer: Arc<dyn PushSealer>,
) -> PushCoordinator {
    let http = HttpClient::new(
        transport,
        "https://sync.example",
        ClientIdentity::new("ios", "1.2.3").expect("a valid identity"),
    );
    PushCoordinator::new(
        Arc::new(http),
        db.clone(),
        Declaration::subscribed(),
        sealer,
        "device-a",
    )
}

fn next_attempts(db: &Db) -> Vec<Option<i64>> {
    db.call_blocking(|conn| {
        let mut statement = conn
            .prepare("SELECT next_attempt_at FROM outbox ORDER BY id")
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
        let rows = statement
            .query_map([], |row| row.get(0))
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
        Ok(rows)
    })
    .expect("read the retry times")
}

fn age(db: &Db, attempts: i64) {
    db.call_blocking(move |conn| {
        conn.execute("UPDATE outbox SET attempt_count = ?1", [attempts])
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
        Ok(())
    })
    .expect("age the row");
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

/// 900,000 bytes is exactly 1,200,000 characters of base64.
const AT_THE_CAP: usize = MAX_UPDATE_PAYLOAD_CHARS / 4 * 3;

#[tokio::test]
async fn an_update_at_the_cap_rides_the_incremental_route() {
    let db = scratch_db();
    queue(&db, "n1", AT_THE_CAP);
    let transport = FakeTransport::new(vec![response(200, &json!({"sequences": [1]}).to_string())]);
    let snapshots = spy(SnapshotFallbackOutcome::Pushed);

    let report = coordinator(&db, transport.clone())
        .with_snapshot_fallback(snapshots.clone())
        .drain_wave()
        .await
        .expect("the wave");

    assert_eq!(report.crdt_updates, 1);
    assert!(
        snapshots.docs.lock().unwrap().is_empty(),
        "no snapshot at the cap"
    );
    assert_eq!(transport.calls_to("/sync/crdt/updates").len(), 1);
    assert!(left(&db).is_empty());
}

#[tokio::test]
async fn one_character_past_the_cap_goes_as_a_snapshot_and_acks_the_whole_batch() {
    let db = scratch_db();
    queue(&db, "n1", 100);
    queue(&db, "n1", AT_THE_CAP + 1);
    // No script: any request to the updates route would panic.
    let transport = FakeTransport::new(vec![]);
    let snapshots = spy(SnapshotFallbackOutcome::Pushed);

    let report = coordinator(&db, transport.clone())
        .with_snapshot_fallback(snapshots.clone())
        .drain_wave()
        .await
        .expect("the wave");

    assert_eq!(*snapshots.docs.lock().unwrap(), vec!["n1".to_owned()]);
    assert_eq!(
        report.crdt_updates, 2,
        "the small row rides the snapshot too"
    );
    assert_eq!(
        transport.call_count(),
        0,
        "nothing went to the updates route"
    );
    assert!(left(&db).is_empty());
}

#[tokio::test]
async fn a_refused_snapshot_defers_every_row_and_never_retires_one() {
    let db = scratch_db();
    queue(&db, "n1", 100);
    queue(&db, "n1", AT_THE_CAP + 1);
    let transport = FakeTransport::new(vec![]);
    let snapshots = spy(SnapshotFallbackOutcome::Transient(
        "the document owes a pull".to_owned(),
    ));

    let report = coordinator(&db, transport)
        .with_snapshot_fallback(snapshots)
        .drain_wave()
        .await
        .expect("the wave");

    assert_eq!((report.rejected, report.retired), (2, 0));
    let rows = left(&db);
    assert_eq!(rows.len(), 2, "both rows stay queued");
    assert!(rows.iter().all(|(attempts, reason)| *attempts == 1
        && reason.as_deref() == Some("the document owes a pull")));
}

#[tokio::test]
async fn without_a_snapshot_seam_an_oversized_row_is_deferred_and_the_queue_still_drains() {
    let db = scratch_db();
    queue(&db, "big", AT_THE_CAP + 1);
    queue(&db, "small", 100);
    let transport = FakeTransport::new(vec![response(200, &json!({"sequences": [1]}).to_string())]);

    let report = coordinator(&db, transport.clone())
        .drain_wave()
        .await
        .expect("the wave");

    assert_eq!(report.crdt_updates, 1, "the small document went");
    assert_eq!(report.retired, 0);
    assert_eq!(left(&db).len(), 1, "the large row waits");
}

#[tokio::test]
async fn a_row_the_sealer_calls_too_large_is_deferred_and_not_retired() {
    let db = scratch_db();
    queue(&db, "n1", 100);
    let snapshots = spy(SnapshotFallbackOutcome::Transient("owes a pull".to_owned()));

    let report = coordinator_sealing(&db, FakeTransport::new(vec![]), Arc::new(TooLarge))
        .with_snapshot_fallback(snapshots.clone())
        .drain_wave()
        .await
        .expect("the wave");

    assert_eq!(report.retired, 0, "an oversized edit is never dropped");
    assert_eq!(*snapshots.docs.lock().unwrap(), vec!["n1".to_owned()]);
    assert_eq!(left(&db).len(), 1);
}

#[tokio::test]
async fn a_network_or_policy_error_from_the_snapshot_seam_fails_the_wave_and_touches_no_row() {
    let db = scratch_db();
    queue(&db, "n1", AT_THE_CAP + 1);

    let outcome = coordinator(&db, FakeTransport::new(vec![]))
        .with_snapshot_fallback(Arc::new(Offline))
        .drain_wave()
        .await;

    assert!(outcome.is_err(), "the wave reports it like any request");
    assert_eq!(
        left(&db),
        vec![(0, None)],
        "no attempt counted, nothing deferred"
    );
}

#[tokio::test]
async fn a_deferred_batch_waits_at_most_a_minute_however_many_attempts_it_has() {
    let db = scratch_db();
    queue(&db, "n1", AT_THE_CAP + 1);
    db.call_blocking(|conn| {
        conn.execute("UPDATE outbox SET attempt_count = 12", [])
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
        Ok(())
    })
    .expect("age the row");
    let snapshots = spy(SnapshotFallbackOutcome::Transient("owes a pull".to_owned()));
    let before = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;

    coordinator(&db, FakeTransport::new(vec![]))
        .with_snapshot_fallback(snapshots)
        .drain_wave()
        .await
        .expect("the wave");

    let next: i64 = db
        .call_blocking(|conn| {
            conn.query_row("SELECT next_attempt_at FROM outbox", [], |row| row.get(0))
                .map_err(|e| StorageError::Failed {
                    what: e.to_string(),
                })
        })
        .expect("the retry time");
    assert!(
        next <= before + 60_000 + 5_000,
        "waits {} ms",
        next - before
    );
}

/// Each class waits as long as its kind of refusal does: a transient one at
/// most a minute, quota and per-document rejections on the full ladder, and a
/// parked one until the document changes.
#[tokio::test]
async fn each_class_waits_as_long_as_its_kind_of_refusal_does() {
    for (outcome, check) in [
        (
            SnapshotFallbackOutcome::Transient("pull owed".to_owned()),
            Box::new(|at: i64, now: i64| at <= now + 60_000 + 5_000)
                as Box<dyn Fn(i64, i64) -> bool>,
        ),
        (
            SnapshotFallbackOutcome::QuotaExceeded("quota".to_owned()),
            Box::new(|at, now| at > now + 3_600_000),
        ),
        (
            SnapshotFallbackOutcome::Rejected("refused".to_owned()),
            Box::new(|at, now| at > now + 3_600_000),
        ),
        (
            SnapshotFallbackOutcome::Parked("too large".to_owned()),
            Box::new(|at, _| at == outbox::PARKED_UNTIL_EDIT),
        ),
    ] {
        let db = scratch_db();
        queue(&db, "n1", AT_THE_CAP + 1);
        age(&db, 12);
        let before = now_ms();

        let report = coordinator(&db, FakeTransport::new(vec![]))
            .with_snapshot_fallback(spy(outcome.clone()))
            .drain_wave()
            .await
            .expect("the wave");

        assert_eq!((report.rejected, report.retired), (1, 0), "{outcome:?}");
        let at = next_attempts(&db)[0].expect("deferred");
        assert!(check(at, before), "{outcome:?} waits until {at}");
    }
}

#[tokio::test]
async fn a_parked_batch_is_released_by_the_next_edit_of_its_document() {
    let throttle_ms = outbox::DEFERRED_BACKOFF_MAX_MS;
    let db = scratch_db();
    queue(&db, "n1", AT_THE_CAP + 1);
    queue(&db, "other", 100);
    coordinator(
        &db,
        FakeTransport::new(vec![response(200, &json!({"sequences": [1]}).to_string())]),
    )
    .with_snapshot_fallback(spy(SnapshotFallbackOutcome::Parked("too large".to_owned())))
    .drain_wave()
    .await
    .expect("the wave");
    assert_eq!(left(&db).len(), 1, "only the parked row is left");
    assert_eq!(next_attempts(&db), vec![Some(outbox::PARKED_UNTIL_EDIT)]);

    // An edit of another document does not release it.
    let edit_at = now_ms();
    queue_at(&db, "other", 100, edit_at);
    let batch_at = |db: &Db, at: i64| {
        db.call_blocking(move |conn| outbox::next_batch(conn, at, 100, &[], &[]))
            .expect("a batch")
    };
    assert!(
        matches!(batch_at(&db, edit_at), Some(outbox::Batch::Crdt { doc_id, .. }) if doc_id == "other")
    );
    db.call_blocking(|conn| outbox::ack(conn, &[3]).map(|_| ()))
        .expect("ack");
    assert!(batch_at(&db, edit_at).is_none(), "still parked");

    // Rapid edits on the parked document release it with a 60 s throttle rather
    // than immediately triggering a snapshot replay on every keystroke.
    queue_at(&db, "n1", 100, edit_at);
    queue_at(&db, "n1", 120, edit_at + 100);
    assert_eq!(
        next_attempts(&db),
        vec![Some(edit_at + throttle_ms), None, None],
        "only the parked row carries the throttle timestamp; newer rows wait behind it"
    );
    assert!(
        batch_at(&db, edit_at).is_none(),
        "not claimable at the edit timestamp"
    );
    assert!(
        batch_at(&db, edit_at + throttle_ms - 1).is_none(),
        "still throttled 1 ms before the deadline"
    );

    let snapshots = spy(SnapshotFallbackOutcome::Parked("too large".to_owned()));
    let throttled = coordinator(&db, FakeTransport::new(vec![]))
        .with_snapshot_fallback(snapshots.clone())
        .drain_wave()
        .await
        .expect("throttled wave");
    assert_eq!(throttled.iterations, 0);
    assert!(
        snapshots.docs.lock().unwrap().is_empty(),
        "rapid edits before +60s trigger no snapshot push"
    );

    let Some(outbox::Batch::Crdt { doc_id, rows, .. }) = batch_at(&db, edit_at + throttle_ms)
    else {
        panic!("the throttled batch becomes claimable at +60s");
    };
    assert_eq!(
        (doc_id.as_str(), rows.len()),
        ("n1", 3),
        "all rows claimed together in order"
    );
    let ids: Vec<i64> = rows.iter().map(|r| r.id).collect();
    assert_eq!(ids, vec![1, 4, 5]);
}

#[tokio::test]
async fn a_document_with_a_deferred_row_does_not_send_its_later_rows() {
    let db = scratch_db();
    queue(&db, "n1", AT_THE_CAP + 1);
    let snapshots = spy(SnapshotFallbackOutcome::Transient("pull owed".to_owned()));
    let push = coordinator(&db, FakeTransport::new(vec![])).with_snapshot_fallback(snapshots);
    push.drain_wave().await.expect("the first wave defers");

    // The later small row would ride /sync/crdt/updates, which has no script.
    queue(&db, "n1", 100);
    push.drain_wave()
        .await
        .expect("the second wave sends nothing");

    assert_eq!(
        left(&db).len(),
        2,
        "the later row waits behind the deferred one"
    );
}

/// A document whose batch was deferred is not tried again in the same wave,
/// even when its retry delay (2 s at the first attempt) runs out while the wave
/// is still going: one failed full-document upload per document per wave.
#[tokio::test]
async fn a_document_deferred_in_a_wave_is_not_tried_again_in_it() {
    let db = scratch_db();
    queue(&db, "a", AT_THE_CAP + 1);
    queue(&db, "b", AT_THE_CAP + 1);
    let snapshots = Arc::new(Spy {
        docs: Mutex::new(Vec::new()),
        answer: SnapshotFallbackOutcome::QuotaExceeded("quota".to_owned()),
        second_call_takes: std::time::Duration::from_millis(2_300),
    });

    coordinator(&db, FakeTransport::new(vec![]))
        .with_snapshot_fallback(snapshots.clone())
        .drain_wave()
        .await
        .expect("the wave");

    assert_eq!(*snapshots.docs.lock().unwrap(), ["a", "b"]);
}

struct PassThroughBodyCipher;

impl CrdtCipher for PassThroughBodyCipher {
    fn open(&self, update: &PackedUpdate<'_>) -> Result<Vec<u8>, EnvelopeError> {
        Ok(update.packed.to_vec())
    }

    fn signer_candidates(&self) -> Vec<String> {
        vec!["device-b".to_owned()]
    }
}

fn body_pull(db: &Db, transport: Arc<FakeTransport>) -> BodyPull {
    let http = HttpClient::new(
        transport,
        "https://sync.example",
        ClientIdentity::new("ios", "1.2.3").expect("a valid identity"),
    );
    BodyPull::new(
        Arc::new(http),
        db.clone(),
        Declaration::subscribed(),
        Arc::new(PassThroughBodyCipher),
    )
}

fn yjs_update(text: &str) -> Vec<u8> {
    let doc = yrs::Doc::with_client_id(9);
    let body = doc.get_or_insert_text("t");
    body.insert(&mut doc.transact_mut(), 0, text);
    doc.transact()
        .encode_state_as_update_v1(&StateVector::default())
}

fn park_doc(db: &Db, doc_id: &str) {
    queue(db, doc_id, AT_THE_CAP + 1);
    let doc_id = doc_id.to_owned();
    db.call_blocking(move |conn| {
        conn.execute(
            "UPDATE outbox SET next_attempt_at = ?1 WHERE item_id = ?2",
            rusqlite::params![outbox::PARKED_UNTIL_EDIT, doc_id],
        )
        .map(drop)
        .map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })
    })
    .expect("park");
}

fn next_attempt_of(db: &Db, doc_id: &str) -> Option<i64> {
    let doc_id = doc_id.to_owned();
    db.call_blocking(move |conn| {
        conn.query_row(
            "SELECT next_attempt_at FROM outbox WHERE item_id = ?1",
            [doc_id],
            |row| row.get(0),
        )
        .map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })
    })
    .expect("read next_attempt_at")
}

/// S5: landing remote updates or snapshots (per-note pull or pack seed)
/// releases a parked note immediately so it gets one retry; if still oversized,
/// it re-parks and does not loop when a later pull brings nothing new.
#[tokio::test]
async fn a_remote_body_pull_releases_a_parked_batch_and_reparks_without_looping() {
    let db = scratch_db();
    for id in ["n-upd", "n-base", "n-pack-base", "n-pack-upd", "n-other"] {
        db.call_blocking(move |conn| {
            notes::create(
                conn,
                &NewNote {
                    id,
                    title: id,
                    folder_path: None,
                    content: "",
                    tags: &[],
                    properties: None,
                    emoji: None,
                },
                "device-a",
                1,
            )?;
            conn.execute(
                "DELETE FROM outbox WHERE item_id = ?1 AND op <> ?2",
                rusqlite::params![id, outbox::OP_CRDT_UPDATE],
            )
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
            Ok(())
        })
        .expect("seed note");
        park_doc(&db, id);
    }

    let remote_blob = yjs_update("shrunk");
    let remote_b64 = BASE64.encode(&remote_blob);

    // 1. store_updates via BodyPull::pull_document.
    let pull_upd = body_pull(
        &db,
        FakeTransport::new(vec![
            http_fakes::probe_refused(),
            response(200, &json!({"snapshot": null}).to_string()),
            response(
                200,
                &json!({
                    "updates": [{"sequenceNum": 1, "data": remote_b64, "signerDeviceId": "device-b", "createdAt": 1}],
                    "hasMore": false
                })
                .to_string(),
            ),
        ]),
    );
    pull_upd.pull_document("n-upd").await.expect("pull update");
    assert_eq!(next_attempt_of(&db, "n-upd"), None, "released on update");
    assert_eq!(
        next_attempt_of(&db, "n-other"),
        Some(outbox::PARKED_UNTIL_EDIT),
        "other parked doc untouched"
    );

    // If still oversized after the remote update, one push attempt re-parks it,
    // and a follow-up pull with no new updates keeps it parked (no retry loop).
    let still_big = spy(SnapshotFallbackOutcome::Parked("too large".to_owned()));
    coordinator(&db, FakeTransport::new(vec![]))
        .with_snapshot_fallback(still_big.clone())
        .drain_wave()
        .await
        .expect("wave after shrink");
    assert_eq!(*still_big.docs.lock().unwrap(), vec!["n-upd"]);
    assert_eq!(
        next_attempt_of(&db, "n-upd"),
        Some(outbox::PARKED_UNTIL_EDIT),
        "re-parked after 1 try"
    );
    let empty_pull = body_pull(
        &db,
        FakeTransport::new(vec![
            http_fakes::probe_refused(),
            response(200, &json!({"updates": [], "hasMore": false}).to_string()),
        ]),
    );
    empty_pull
        .pull_document("n-upd")
        .await
        .expect("empty follow-up pull");
    assert_eq!(
        next_attempt_of(&db, "n-upd"),
        Some(outbox::PARKED_UNTIL_EDIT),
        "empty pull does not unpark"
    );

    // 2. store_baseline via BodyPull::pull_document.
    let pull_base = body_pull(
        &db,
        FakeTransport::new(vec![
            http_fakes::probe_refused(),
            response(
                200,
                &json!({
                    "snapshot": remote_b64,
                    "sequenceNum": 2,
                    "revision": "rev-2",
                    "signerDeviceId": "device-b"
                })
                .to_string(),
            ),
            response(200, &json!({"updates": [], "hasMore": false}).to_string()),
        ]),
    );
    pull_base
        .pull_document("n-base")
        .await
        .expect("pull baseline");
    assert_eq!(next_attempt_of(&db, "n-base"), None, "released on baseline");

    // 3. store_baselines (seed_pack_chunk) & store_pack_runs (seed_pack_updates).
    let pack_pull = body_pull(&db, FakeTransport::new(vec![]));
    let epochs = pack_pull.body_epochs().await.expect("epochs");
    pack_pull
        .seed_pack_chunk(
            &[PackEntrySeed {
                doc_id: "n-pack-base",
                packed: &remote_blob,
                sequence_num: 3,
                revision: "rev-3",
            }],
            &epochs,
        )
        .await
        .expect("seed pack baseline");
    assert_eq!(
        next_attempt_of(&db, "n-pack-base"),
        None,
        "released on packed baseline"
    );
    pack_pull
        .seed_pack_updates(
            &[PackUpdateSeed {
                doc_id: "n-pack-upd",
                sequence_num: 1,
                signer_device_id: "device-b",
                packed: &remote_blob,
            }],
            &epochs,
        )
        .await
        .expect("seed pack updates");
    assert_eq!(
        next_attempt_of(&db, "n-pack-upd"),
        None,
        "released on packed update run"
    );
}

/// Seals the first call, fails the second call with a non-size error.
struct FailOnSecondSealer {
    calls: Mutex<usize>,
}

impl PushSealer for FailOnSecondSealer {
    fn seal_record(&self, _item: &PendingRecord) -> Result<Json, EnvelopeError> {
        unreachable!("CRDT rows only")
    }

    fn seal_crdt_update(&self, _doc_id: &str, update: &[u8]) -> Result<Vec<u8>, EnvelopeError> {
        let mut n = self.calls.lock().unwrap();
        *n += 1;
        if *n == 2 {
            return Err(EnvelopeError::SignatureInvalid);
        }
        Ok(update.to_vec())
    }
}

/// N2: a seal failure on a small CRDT update (including mid-batch on a
/// multi-run batch) defers the entire batch with capped backoff, sends zero
/// partial runs, retires nothing, and converges on a fresh PushCoordinator
/// after restart with NO new edit.
#[tokio::test]
async fn a_small_update_seal_failure_defers_the_whole_batch_and_converges_after_restart_without_edit()
 {
    let db = scratch_db();
    db.call_blocking(|conn| {
        outbox::commit(
            conn,
            &Change::crdt_update("note", "n1", vec![1u8; 12]),
            10,
            |_| Ok::<(), StorageError>(()),
        )?;
        outbox::commit(
            conn,
            &Change::crdt_update("note", "n1", vec![2u8; 16]),
            11,
            |_| Ok::<(), StorageError>(()),
        )?;
        Ok(())
    })
    .expect("queue two updates");

    let before = now_ms();
    {
        let requests = Arc::new(SnapshotRequests::default());
        let transport = FakeTransport::new(vec![]);
        let report = coordinator_sealing(
            &db,
            transport.clone(),
            Arc::new(FailOnSecondSealer {
                calls: Mutex::new(0),
            }),
        )
        .with_crdt_pacing(Arc::new(CrdtAdmission::default()), Arc::clone(&requests))
        .drain_wave()
        .await
        .expect("wave 1 defers cleanly");

        assert_eq!(report.retired, 0, "seal failure never retires rows");
        assert_eq!(
            report.rejected, 2,
            "all rows in the batch deferred together"
        );
        assert_eq!(
            transport.call_count(),
            0,
            "run 1 was not sent partially when run 2 failed sealing"
        );
        assert!(requests.take_all().is_empty());
        // PushCoordinator and SnapshotRequests drop here to simulate restart.
    }

    let rows = left(&db);
    assert_eq!(rows.len(), 2, "both rows remain durable in outbox");
    assert!(
        rows.iter()
            .all(|(attempts, reason)| *attempts == 1 && reason.is_some())
    );
    let attempts = next_attempts(&db);
    assert_eq!(attempts.len(), 2);
    for at in attempts {
        let at = at.expect("deferred with next_attempt_at");
        assert!(
            at <= before + 60_000 + 5_000,
            "capped transient backoff, got {} ms",
            at - before
        );
        assert_ne!(at, outbox::PARKED_UNTIL_EDIT, "not parked until edit");
    }

    // Advance past backoff with NO new edit and construct a brand-new
    // PushCoordinator with a working sealer over the same SQLite DB.
    db.call_blocking(|conn| {
        conn.execute("UPDATE outbox SET next_attempt_at = 0", [])
            .map(drop)
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })
    })
    .expect("advance past backoff");

    let transport = FakeTransport::new(vec![response(
        200,
        &json!({"sequences": [1, 2]}).to_string(),
    )]);
    let report = coordinator(&db, transport.clone())
        .drain_wave()
        .await
        .expect("wave 2 converges after restart");
    assert_eq!(
        (report.accepted, report.crdt_updates, report.retired),
        (2, 2, 0)
    );
    let calls = transport.calls_to("/sync/crdt/updates");
    assert_eq!(calls.len(), 1);
    let sent: Vec<Vec<u8>> = body_json(&calls[0])["updates"]
        .as_array()
        .unwrap()
        .iter()
        .map(|u| BASE64.decode(u.as_str().unwrap()).unwrap())
        .collect();
    assert_eq!(sent, vec![vec![1u8; 12], vec![2u8; 16]], "pushed in order");
    let depth = db.call_blocking(|conn| outbox::depth(conn)).expect("depth");
    assert_eq!(depth, 0);
}

struct FullPassthrough;

impl PushSealer for FullPassthrough {
    fn seal_record(&self, item: &PendingRecord) -> Result<Json, EnvelopeError> {
        Ok(json!({
            "id": item.row.item_id,
            "type": item.row.item_type,
            "operation": item.operation.as_str(),
        }))
    }

    fn seal_crdt_update(&self, _doc_id: &str, update: &[u8]) -> Result<Vec<u8>, EnvelopeError> {
        Ok(update.to_vec())
    }
}

/// N3 (case 3): deleting a note with a parked or deferred CRDT row never leaves
/// orphaned CRDT rows in outbox after the delete pushes and acks, while a
/// post-revive CRDT row queued after the delete survives the older delete's ack.
#[tokio::test]
async fn a_local_delete_over_a_parked_or_deferred_crdt_row_leaves_no_orphaned_body_rows() {
    let db = scratch_db();
    for id in ["n-parked", "n-deferred", "n-revived"] {
        db.call_blocking(move |conn| {
            notes::create(
                conn,
                &NewNote {
                    id,
                    title: id,
                    folder_path: None,
                    content: "",
                    tags: &[],
                    properties: None,
                    emoji: None,
                },
                "device-a",
                1,
            )?;
            conn.execute("DELETE FROM outbox WHERE item_id = ?1", [id])
                .map_err(|e| StorageError::Failed {
                    what: e.to_string(),
                })?;
            Ok(())
        })
        .expect("create note");
    }

    // 1. Parked CRDT row + local delete.
    park_doc(&db, "n-parked");
    db.call_blocking(|conn| {
        notes::delete(conn, "n-parked", "device-a", 10)?.acknowledge();
        Ok(())
    })
    .expect("delete parked note");

    // 2. Transiently deferred CRDT row + local delete (delete overtakes it and acks).
    queue_at(&db, "n-deferred", 64, 10);
    let future = now_ms() + 600_000;
    db.call_blocking(move |conn| {
        conn.execute(
            "UPDATE outbox SET next_attempt_at = ?1 WHERE item_id = 'n-deferred'",
            [future],
        )
        .map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        notes::delete(conn, "n-deferred", "device-a", 11)?.acknowledge();
        Ok(())
    })
    .expect("delete deferred note");

    let transport = FakeTransport::new(vec![response(
        200,
        &json!({
            "accepted": ["n-parked", "n-deferred"],
            "rejected": [],
            "serverTime": 12,
            "maxCursor": 12,
        })
        .to_string(),
    )]);
    coordinator_sealing(&db, transport.clone(), Arc::new(FullPassthrough))
        .drain_wave()
        .await
        .expect("delete wave");
    assert_eq!(transport.calls_to("/sync/push").len(), 1);
    assert_eq!(transport.calls_to("/sync/crdt/updates").len(), 0);
    assert_eq!(
        db.call_blocking(|conn| outbox::depth(conn)).expect("depth"),
        0,
        "neither parked nor deferred CRDT rows outlive their own delete"
    );

    // 3. A post-revive CRDT row queued with a higher id than an acked OP_DELETE
    // must NOT be deleted when the older OP_DELETE is acked.
    let del_id = db
        .call_blocking(|conn| {
            let del = outbox::commit(conn, &Change::delete("journal", "j2026-06-09"), 20, |_| {
                Ok::<(), StorageError>(())
            })?
            .outbox_id()
            .expect("delete id");
            outbox::commit(
                conn,
                &Change::crdt_update("journal", "j2026-06-09", vec![9u8; 8]),
                21,
                |_| Ok::<(), StorageError>(()),
            )?;
            Ok(del)
        })
        .expect("queue delete then post-revive crdt");
    db.call_blocking(move |conn| {
        assert_eq!(outbox::ack(conn, &[del_id])?, 1);
        Ok(())
    })
    .expect("ack delete");
    assert_eq!(
        db.call_blocking(|conn| outbox::depth(conn)).expect("depth"),
        1,
        "post-revive CRDT update after delete id stays intact"
    );
}

/// N3 (case 4): pre-existing orphaned CRDT rows (claimable or parked) left by
/// an older build on an already-deleted `sync_items` row with no `OP_DELETE`
/// queued self-clean on the next wave without sending any CRDT request.
#[tokio::test]
async fn pre_existing_orphaned_crdt_rows_on_already_deleted_sync_items_self_clean() {
    let db = scratch_db();
    for (id, deleted_at) in [
        ("n-claimable-orphan", Some(50i64)),
        ("n-parked-orphan", Some(50i64)),
        ("n-live", None),
    ] {
        db.call_blocking(move |conn| {
            conn.execute(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
                 VALUES ('note', ?1, '{\"title\":\"x\"}', 'full', 1, ?2)",
                rusqlite::params![id, deleted_at],
            )
            .map(drop)
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })
        })
        .expect("seed sync_items");
    }
    queue(&db, "n-claimable-orphan", 32);
    park_doc(&db, "n-parked-orphan");
    queue(&db, "n-live", 32);

    let transport = FakeTransport::new(vec![response(200, &json!({"sequences": [1]}).to_string())]);
    let report = coordinator(&db, transport.clone())
        .drain_wave()
        .await
        .expect("wave");

    assert_eq!(
        (report.accepted, report.crdt_updates, report.retired),
        (1, 1, 0)
    );
    let calls = transport.calls_to("/sync/crdt/updates");
    assert_eq!(calls.len(), 1);
    assert_eq!(body_json(&calls[0])["noteId"], "n-live");
    assert_eq!(
        db.call_blocking(|conn| outbox::depth(conn)).expect("depth"),
        0,
        "both claimable and parked orphaned rows self-cleaned"
    );
}

/// N3 (case 1): `SnapshotFallbackOutcome::Purged` drops every CRDT outbox row
/// of a document whose SQLite state confirms it is purged (e.g., a tombstone
/// arrived during push), without counting it as accepted or rejected, while
/// other documents push normally.
#[tokio::test]
async fn a_purged_snapshot_outcome_drops_all_crdt_rows_of_the_document() {
    struct PurgeDuringPush {
        db: Db,
        docs: Mutex<Vec<String>>,
    }

    #[async_trait::async_trait]
    impl SnapshotFallback for PurgeDuringPush {
        async fn push_snapshot(&self, doc_id: &str) -> Result<SnapshotFallbackOutcome, ApiError> {
            self.docs.lock().unwrap().push(doc_id.to_owned());
            let id = doc_id.to_owned();
            self.db
                .call(move |conn| {
                    conn.execute(
                        "UPDATE sync_items SET deleted_at = 99 WHERE item_type = 'note' AND item_id = ?1",
                        [id],
                    )
                    .map(drop)
                    .map_err(|e| StorageError::Failed {
                        what: e.to_string(),
                    })
                })
                .await
                .expect("mark purged");
            Ok(SnapshotFallbackOutcome::Purged)
        }
    }

    let db = scratch_db();
    db.call_blocking(|conn| {
        notes::create(
            conn,
            &NewNote {
                id: "n1",
                title: "Purged mid-wave",
                folder_path: None,
                content: "",
                tags: &[],
                properties: None,
                emoji: None,
            },
            "device-a",
            1,
        )?;
        conn.execute("DELETE FROM outbox", [])
            .map(drop)
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })
    })
    .expect("seed note");
    queue(&db, "n1", 100);
    queue(&db, "n1", AT_THE_CAP + 1);
    queue(&db, "other", 100);
    let transport = FakeTransport::new(vec![response(200, &json!({"sequences": [1]}).to_string())]);
    let snapshots = Arc::new(PurgeDuringPush {
        db: db.clone(),
        docs: Mutex::new(Vec::new()),
    });

    let report = coordinator(&db, transport.clone())
        .with_snapshot_fallback(snapshots.clone())
        .drain_wave()
        .await
        .expect("wave");

    assert_eq!(*snapshots.docs.lock().unwrap(), vec!["n1".to_owned()]);
    assert_eq!(
        (
            report.accepted,
            report.crdt_updates,
            report.rejected,
            report.retired
        ),
        (1, 1, 0, 0),
        "purged rows are dropped, not counted accepted or deferred"
    );
    assert_eq!(
        db.call_blocking(|conn| outbox::depth(conn)).expect("depth"),
        0,
        "no CRDT row of the purged document remains in outbox"
    );
}

/// Finding 1 defense-in-depth: if `SnapshotFallbackOutcome::Purged` arrives at
/// `push_as_snapshot` while SQLite shows the document is live, `push_crdt`
/// must defer transiently and keep every CRDT outbox row intact.
#[tokio::test]
async fn stale_purged_outcome_for_a_live_document_defers_instead_of_dropping_crdt_rows() {
    let db = scratch_db();
    db.call_blocking(|conn| {
        notes::create(
            conn,
            &NewNote {
                id: "n1",
                title: "Live",
                folder_path: None,
                content: "",
                tags: &[],
                properties: None,
                emoji: None,
            },
            "device-a",
            1,
        )?;
        conn.execute("DELETE FROM outbox", [])
            .map(drop)
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })
    })
    .expect("seed live note");
    queue(&db, "n1", 100);
    queue(&db, "n1", AT_THE_CAP + 1);
    let before = now_ms();

    let report = coordinator(&db, FakeTransport::new(vec![]))
        .with_snapshot_fallback(spy(SnapshotFallbackOutcome::Purged))
        .drain_wave()
        .await
        .expect("wave");

    assert_eq!(
        (report.accepted, report.rejected, report.retired),
        (0, 2, 0)
    );
    assert_eq!(
        db.call_blocking(|conn| outbox::depth(conn)).expect("depth"),
        2,
        "live document rows must never be dropped on a stale Purged outcome"
    );
    for at in next_attempts(&db) {
        let at = at.expect("deferred");
        assert!(at <= before + 60_000 + 5_000, "capped transient backoff");
        assert_ne!(at, outbox::PARKED_UNTIL_EDIT);
    }
    let pushed = db
        .call_blocking(|conn| memry_core::sync::hardening::body_state::pushes_of(conn, "n1"))
        .expect("read body_state")
        .expect("body_state row");
    assert!(pushed.failed.is_some());
}

/// Finding 2 (Direction A): a journal day with pictures has BOTH
/// `sync_items('journal', id)` and `sync_items('note', id)` and queues CRDT
/// updates under `item_type = 'note'`. Deleting the journal day leaves
/// `sync_items('note', id).deleted_at IS NULL`, yet parked, deferred, and
/// pre-existing orphaned `'note'`-typed CRDT rows must all be cleaned.
#[tokio::test]
async fn deleting_a_journal_day_with_pictures_cleans_note_typed_parked_deferred_and_orphaned_crdt_rows()
 {
    use memry_core::domain::journal;

    let db = scratch_db();
    let seed_day_with_picture = |date: &'static str, id: &'static str| {
        db.call_blocking(move |conn| {
            journal::open_day(conn, date, "device-a", 1)?;
            notes::add_attachment_reference(conn, id, "att-pic-1", "device-a", 2)?;
            conn.execute("DELETE FROM outbox", [])
                .map(drop)
                .map_err(|e| StorageError::Failed {
                    what: e.to_string(),
                })
        })
        .expect("seed day with picture");
    };

    // A1: parked 'note'-typed CRDT row + journal::delete_day.
    seed_day_with_picture("2026-06-09", "j2026-06-09");
    park_doc(&db, "j2026-06-09");
    db.call_blocking(|conn| {
        assert!(journal::delete_day(conn, "2026-06-09", "device-a", 10)?);
        Ok(())
    })
    .expect("delete day A1");

    // A2: deferred 'note'-typed CRDT row + journal::delete_day ack.
    seed_day_with_picture("2026-06-10", "j2026-06-10");
    queue_at(&db, "j2026-06-10", 64, 10);
    let future = now_ms() + 600_000;
    db.call_blocking(move |conn| {
        conn.execute(
            "UPDATE outbox SET next_attempt_at = ?1 WHERE item_id = 'j2026-06-10'",
            [future],
        )
        .map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        assert!(journal::delete_day(conn, "2026-06-10", "device-a", 11)?);
        Ok(())
    })
    .expect("delete day A2");

    // A3: pre-existing orphaned claimable + parked 'note'-typed CRDT rows on a
    // deleted journal day whose 'note' picture carrier still has deleted_at NULL.
    seed_day_with_picture("2026-06-11", "j2026-06-11");
    db.call_blocking(|conn| {
        assert!(journal::delete_day(conn, "2026-06-11", "device-a", 12)?);
        conn.execute("DELETE FROM outbox WHERE item_id = 'j2026-06-11'", [])
            .map(drop)
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })
    })
    .expect("delete day A3 without queued delete");
    queue(&db, "j2026-06-11", 32);
    park_doc(&db, "j2026-06-11");

    let transport = FakeTransport::new(vec![response(
        200,
        &json!({
            "accepted": ["j2026-06-09", "j2026-06-10"],
            "rejected": [],
            "serverTime": 20,
            "maxCursor": 20,
        })
        .to_string(),
    )]);
    coordinator_sealing(&db, transport.clone(), Arc::new(FullPassthrough))
        .drain_wave()
        .await
        .expect("wave");

    assert_eq!(transport.calls_to("/sync/crdt/updates").len(), 0);
    assert_eq!(
        db.call_blocking(|conn| outbox::depth(conn)).expect("depth"),
        0,
        "all note-typed CRDT rows of deleted journal days with pictures must be cleaned"
    );
}

/// Finding 2 (Direction B): a live journal day (`sync_items('journal', id)`
/// with `deleted_at IS NULL`) alongside a tombstoned `sync_items('note', id)`
/// must preserve its `'note'`-typed CRDT rows, and deleting a non-document
/// item sharing a note's id must never drop the note's parked CRDT row.
#[tokio::test]
async fn live_journal_day_with_tombstoned_note_carrier_preserves_note_typed_crdt_rows() {
    use memry_core::domain::journal;

    let db = scratch_db();
    db.call_blocking(|conn| {
        journal::open_day(conn, "2026-06-12", "device-a", 1)?;
        conn.execute(
            "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
             VALUES ('note', 'j2026-06-12', '{\"title\":\"pic\"}', 'full', 1, 50)",
            [],
        )
        .map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        conn.execute("DELETE FROM outbox", [])
            .map(drop)
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })
    })
    .expect("seed live journal + tombstoned note carrier");

    // 1. Live journal day + tombstoned note carrier + 'note'-typed CRDT row:
    // must NOT be dropped by orphan self-heal or push_crdt; must push cleanly.
    queue(&db, "j2026-06-12", 48);
    let transport = FakeTransport::new(vec![response(200, &json!({"sequences": [1]}).to_string())]);
    let report = coordinator(&db, transport.clone())
        .drain_wave()
        .await
        .expect("wave");
    assert_eq!(
        (report.accepted, report.crdt_updates, report.retired),
        (1, 1, 0),
        "live journal's note-typed CRDT row must push, never be dropped"
    );
    let calls = transport.calls_to("/sync/crdt/updates");
    assert_eq!(calls.len(), 1);
    assert_eq!(body_json(&calls[0])["noteId"], "j2026-06-12");

    // 2. Deleting a non-document type (tag_definition) with the same id as a
    // parked note must NOT drop the note's parked CRDT row.
    park_doc(&db, "shared-id-1");
    db.call_blocking(|conn| {
        outbox::commit(
            conn,
            &Change::delete("tag_definition", "shared-id-1"),
            10,
            |_| Ok::<(), StorageError>(()),
        )?;
        Ok(())
    })
    .expect("delete colliding tag");
    let parked_left: i64 = db
        .call_blocking(|conn| {
            conn.query_row(
                "SELECT count(*) FROM outbox WHERE item_id = 'shared-id-1' AND op = ?1",
                [outbox::OP_CRDT_UPDATE],
                |row| row.get(0),
            )
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })
        })
        .expect("count parked");
    assert_eq!(
        parked_left, 1,
        "tag delete must not drop note's parked CRDT row"
    );
}
