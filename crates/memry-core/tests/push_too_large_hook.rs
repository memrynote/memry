//! The push wave names each item it parks or retires as too large to sync
//! ([`TooLargeToPush`]), and the naming changes nothing the wave does: the
//! report and the outbox are the same with observers as without.
//!
//! Real SQLite and `HttpClient`; the transports are scripted empty, so a
//! request would fail the wave.

#[allow(unused_imports)]
use crate::http_fakes;

use std::sync::{Arc, Mutex};

use http_fakes::FakeTransport;
use memry_core::api::errors::{ApiError, StorageError};
use memry_core::crdt::Refusal;
use memry_core::protocol::crdt_envelope::MAX_UPDATE_PAYLOAD_CHARS;
use memry_core::protocol::envelope::EnvelopeError;
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::protocol::types::Declaration;
use memry_core::storage::{Db, open_data};
use memry_core::sync::driver::{ApplyObserver, Observers, TooLargeToPush};
use memry_core::sync::outbox::{self, Change};
use memry_core::sync::push::{
    PendingRecord, PushCoordinator, PushReport, PushSealer, SnapshotFallback,
    SnapshotFallbackOutcome,
};
use serde_json::Value as Json;

/// Seals CRDT updates as themselves and fails every record with `record`.
struct Sealer {
    record: fn() -> EnvelopeError,
}

impl PushSealer for Sealer {
    fn seal_record(&self, _item: &PendingRecord) -> Result<Json, EnvelopeError> {
        Err((self.record)())
    }

    fn seal_crdt_update(&self, _doc_id: &str, update: &[u8]) -> Result<Vec<u8>, EnvelopeError> {
        Ok(update.to_vec())
    }
}

fn too_large() -> EnvelopeError {
    EnvelopeError::ItemTooLarge {
        bytes: 9_000_000,
        max_bytes: 3_826_919,
    }
}

fn malformed() -> EnvelopeError {
    EnvelopeError::Malformed {
        what: "not json".to_owned(),
    }
}

struct Answer(SnapshotFallbackOutcome);

#[async_trait::async_trait]
impl SnapshotFallback for Answer {
    async fn push_snapshot(&self, _doc_id: &str) -> Result<SnapshotFallbackOutcome, ApiError> {
        Ok(self.0.clone())
    }
}

#[derive(Default)]
struct Told(Mutex<Vec<TooLargeToPush>>);

impl ApplyObserver for Told {
    fn name(&self) -> &str {
        "told"
    }

    fn too_large_to_push(&self, item: &TooLargeToPush) {
        self.0.lock().unwrap().push(item.clone());
    }
}

fn scratch_db() -> Db {
    let dir = tempfile::Builder::new()
        .prefix("memry-too-large-hook-")
        .tempdir()
        .expect("the scratch directory")
        .keep();
    open_data(&dir.join("data.db")).expect("open data.db")
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

/// One body update one character past the incremental route's cap.
fn queue_oversized_body(db: &Db) {
    let bytes = MAX_UPDATE_PAYLOAD_CHARS / 4 * 3 + 1;
    db.call_blocking(move |conn| {
        let change = Change::crdt_update("note", "n1", vec![7u8; bytes]);
        outbox::commit(conn, &change, 1, |_| Ok::<(), StorageError>(()))
    })
    .expect("queue the update");
}

fn queue_record(db: &Db) {
    db.call_blocking(|conn| {
        conn.execute(
            "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
             VALUES ('note', 'n1', '{\"title\":\"Big\"}', 'full', 1)",
            [],
        )
        .map_err(failed)?;
        outbox::commit(conn, &Change::upsert("note", "n1"), 1, |_| Ok(()))
    })
    .expect("queue the record");
}

/// Every outbox column the wave writes, attempt times aside.
fn outbox_state(db: &Db) -> Vec<(String, String, i64, Option<String>, bool)> {
    db.call_blocking(|conn| {
        let mut statement = conn
            .prepare(
                "SELECT item_type, item_id, attempt_count, last_error, next_attempt_at IS NULL
                 FROM outbox ORDER BY id",
            )
            .map_err(failed)?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            })
            .and_then(Iterator::collect)
            .map_err(failed)?;
        Ok(rows)
    })
    .expect("read the outbox")
}

/// One wave over a fresh database `seed` filled, with or without an observer.
async fn wave(
    seed: fn(&Db),
    sealer: Sealer,
    snapshot: SnapshotFallbackOutcome,
    observed: bool,
) -> (
    PushReport,
    Vec<(String, String, i64, Option<String>, bool)>,
    Vec<TooLargeToPush>,
) {
    let db = scratch_db();
    seed(&db);
    let http = HttpClient::new(
        FakeTransport::new(vec![]),
        "https://sync.example",
        ClientIdentity::new("desktop", "1.2.3").expect("a valid identity"),
    );
    let mut push = PushCoordinator::new(
        Arc::new(http),
        db.clone(),
        Declaration::subscribed(),
        Arc::new(sealer),
        "device-a",
    )
    .with_snapshot_fallback(Arc::new(Answer(snapshot)));
    let told = Arc::new(Told::default());
    if observed {
        let observers = Arc::new(Observers::default());
        observers.register(told.clone());
        push = push.with_observers(observers);
    }
    let report = push.drain_wave().await.expect("the wave");
    let told = told.0.lock().unwrap().clone();
    (report, outbox_state(&db), told)
}

fn note_n1() -> Vec<TooLargeToPush> {
    vec![TooLargeToPush {
        item_type: "note".to_owned(),
        item_id: "n1".to_owned(),
    }]
}

#[tokio::test(flavor = "multi_thread")]
async fn a_body_parked_as_too_large_is_named_and_parked_the_same() {
    let parked = || SnapshotFallbackOutcome::Parked(Refusal::TooLarge.reason().to_owned());
    let sealer = || Sealer { record: too_large };
    let (report, rows, told) = wave(queue_oversized_body, sealer(), parked(), true).await;
    assert_eq!(told, note_n1());
    let (bare_report, bare_rows, _) = wave(queue_oversized_body, sealer(), parked(), false).await;
    assert_eq!((report, rows), (bare_report, bare_rows));

    // Parked for any other reason, the body is not too large.
    let local_only = SnapshotFallbackOutcome::Parked(Refusal::LocalOnly.reason().to_owned());
    let (_, _, told) = wave(queue_oversized_body, sealer(), local_only, true).await;
    assert!(told.is_empty(), "{told:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_record_retired_as_too_large_is_named_and_retired_the_same() {
    let pushed = || SnapshotFallbackOutcome::Pushed;
    let (report, rows, told) =
        wave(queue_record, Sealer { record: too_large }, pushed(), true).await;
    assert_eq!(told, note_n1());
    assert_eq!(report.retired, 1);
    let (bare_report, bare_rows, _) =
        wave(queue_record, Sealer { record: too_large }, pushed(), false).await;
    assert_eq!((report, rows), (bare_report, bare_rows));

    // A record that does not seal for another reason retires unnamed.
    let (report, _, told) = wave(queue_record, Sealer { record: malformed }, pushed(), true).await;
    assert_eq!(report.retired, 1);
    assert!(told.is_empty(), "{told:?}");
}
