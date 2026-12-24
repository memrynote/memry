//! The flush pacing on tokio's paused clock: the push requests it makes, and when; and the real
//! push wave paced by it.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use memry_core::api::errors::{StorageError, TransportError};
use memry_core::protocol::envelope::EnvelopeError;
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::protocol::types::Declaration;
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::storage::{Db, open_data};
use memry_core::sync::outbox::{self, Change};
use memry_core::sync::push::{CrdtFlushPacing, PendingRecord, PushCoordinator, PushSealer};
use serde_json::{Value as Json, json};
use tokio::runtime::Handle;
use tokio::time::Instant;
use yrs::{ReadTxn, Text, Transact};

use super::{Ask, FLUSH_INTERVAL, NoteBodyFlush};

/// The flush, and how many body pushes and passes it asked for.
fn flush() -> (Arc<NoteBodyFlush>, Arc<[AtomicUsize; 2]>) {
    let flush = NoteBodyFlush::new(Handle::current());
    let asks = Arc::new([AtomicUsize::new(0), AtomicUsize::new(0)]);
    let counted = Arc::clone(&asks);
    flush.bind(move |ask| {
        counted[usize::from(ask == Ask::Pass)].fetch_add(1, Ordering::SeqCst);
    });
    (flush, asks)
}

fn bodies(asks: &[AtomicUsize; 2]) -> usize {
    asks[0].load(Ordering::SeqCst)
}

/// Lets every timer due by now fire and its task run.
async fn settle() {
    for _ in 0..5 {
        tokio::task::yield_now().await;
    }
}

async fn advance(by: Duration) {
    tokio::time::advance(by).await;
    settle().await;
}

#[tokio::test(start_paused = true)]
async fn an_edit_after_a_quiet_interval_pushes_at_once() {
    let (flush, asks) = flush();

    flush.edited("n1");

    assert_eq!(bodies(&asks), 1, "the leading edge");
    assert!(flush.admit("n1"), "nothing holds the note yet");
}

#[tokio::test(start_paused = true)]
async fn a_burst_after_a_flush_is_one_push_when_the_interval_ends() {
    let (flush, asks) = flush();
    flush.started("n1");

    for _ in 0..10 {
        flush.edited("n1");
        advance(Duration::from_millis(50)).await;
    }
    assert_eq!(bodies(&asks), 0, "held for the interval");
    assert!(!flush.admit("n1"), "the wave leaves the note's rows queued");

    advance(FLUSH_INTERVAL - Duration::from_millis(500)).await;
    assert_eq!(bodies(&asks), 1, "one trailing push");
    assert!(flush.admit("n1"));

    advance(FLUSH_INTERVAL * 3).await;
    assert_eq!(bodies(&asks), 1, "nothing is pushed twice");
}

#[tokio::test(start_paused = true)]
async fn each_note_has_its_own_interval() {
    let (flush, asks) = flush();
    flush.started("n1");

    flush.edited("n2");

    assert_eq!(bodies(&asks), 1, "n2 is not held by n1's flush");
    assert!(!flush.admit("n1"));
    assert!(flush.admit("n2"));
}

#[tokio::test(start_paused = true)]
async fn a_held_note_the_wave_skipped_is_pushed_when_its_interval_ends() {
    let (flush, asks) = flush();
    flush.started("n1");
    advance(Duration::from_millis(400)).await;

    assert!(!flush.admit("n1"));
    advance(Duration::from_millis(599)).await;
    assert_eq!(bodies(&asks), 0);
    advance(Duration::from_millis(1)).await;
    assert_eq!(bodies(&asks), 1);
}

#[tokio::test(start_paused = true)]
async fn a_deferred_flush_is_pushed_when_its_backoff_ends() {
    let (flush, asks) = flush();

    flush.retry_in("n1", Duration::from_secs(4));
    advance(Duration::from_millis(3999)).await;
    assert_eq!(bodies(&asks), 0);
    advance(Duration::from_millis(1)).await;
    assert_eq!(bodies(&asks), 1);
}

/// REVIEW-7106 M2: a deferral behind an earlier armed wake still comes due.
#[tokio::test(start_paused = true)]
async fn a_deferral_after_an_earlier_wake_is_still_pushed_when_its_backoff_ends() {
    let (flush, asks) = flush();
    flush.started("n2");
    flush.edited("n2");

    flush.retry_in("n1", Duration::from_secs(4));
    advance(FLUSH_INTERVAL).await;
    assert_eq!(bodies(&asks), 1, "n2's interval end");

    advance(Duration::from_secs(3)).await;
    assert_eq!(bodies(&asks), 2, "n1's backoff end");
}

#[tokio::test(start_paused = true)]
async fn an_earlier_wake_goes_first_and_the_later_one_still_comes() {
    let (flush, asks) = flush();
    flush.retry_in("n1", Duration::from_secs(60));
    flush.started("n2");

    flush.edited("n2");
    advance(FLUSH_INTERVAL).await;
    assert_eq!(bodies(&asks), 1, "n2's interval end, not n1's minute");

    advance(Duration::from_secs(59)).await;
    assert_eq!(bodies(&asks), 2, "n1's minute");
}

#[tokio::test(start_paused = true)]
async fn a_flush_that_owes_a_snapshot_asks_for_a_pass() {
    let (flush, asks) = flush();

    flush.owes_pull("n1");

    assert_eq!(asks[1].load(Ordering::SeqCst), 1);
    assert_eq!(bodies(&asks), 0);
}

/// Answers every `/sync/crdt/updates` with one sequence per update, and records when each came.
#[derive(Default)]
struct Server(Mutex<Vec<Instant>>);

#[async_trait::async_trait]
impl Transport for Server {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        assert!(
            request.url.ends_with("/sync/crdt/updates"),
            "{}",
            request.url
        );
        self.0.lock().unwrap().push(Instant::now());
        let body: Json = serde_json::from_slice(&request.body.unwrap_or_default()).unwrap();
        let sent = body["updates"].as_array().map_or(0, Vec::len);
        let answer = json!({ "sequences": (1..=sent).collect::<Vec<_>>() });
        Ok(HttpResponse {
            status: 200,
            headers: HashMap::new(),
            body: answer.to_string().into_bytes(),
        })
    }

    fn open_socket(
        &self,
        _request: SocketRequest,
        _listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        Err(TransportError::Failed {
            what: "no sockets here".to_owned(),
        })
    }
}

struct Passthrough;

impl PushSealer for Passthrough {
    fn seal_record(&self, item: &PendingRecord) -> Result<Json, EnvelopeError> {
        Ok(json!({ "id": item.row.item_id }))
    }

    fn seal_crdt_update(&self, _doc_id: &str, update: &[u8]) -> Result<Vec<u8>, EnvelopeError> {
        Ok(update.to_vec())
    }
}

fn depth(db: &Db) -> usize {
    db.call_blocking(|conn| outbox::depth(conn)).unwrap()
}

/// REVIEW-7106 L3, `note-body-outbox.ts:27,233-238`: 600 queued rows of one note leave as 500,
/// then the last 100 at least a second later, through the real wave and this pacer.
#[tokio::test(start_paused = true)]
async fn six_hundred_rows_flush_as_500_then_100_a_second_apart() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_data(&dir.path().join("data.db")).unwrap();
    let doc = yrs::Doc::new();
    let text = doc.get_or_insert_text("body");
    for _ in 0..600 {
        let before = doc.transact().state_vector();
        text.push(&mut doc.transact_mut(), "a");
        let update = doc.transact().encode_state_as_update_v1(&before);
        db.call_blocking(move |conn| {
            let change = Change::crdt_update("note", "n1", update);
            outbox::commit(conn, &change, 1, |_| Ok::<(), StorageError>(()))?;
            Ok(())
        })
        .unwrap();
    }
    let server = Arc::new(Server::default());
    let http = HttpClient::new(
        Arc::clone(&server) as Arc<dyn Transport>,
        "https://sync.example",
        ClientIdentity::new("desktop", "1.2.3").unwrap(),
    );
    let (flush, asks) = flush();
    let push = PushCoordinator::new(
        Arc::new(http),
        db.clone(),
        Declaration::subscribed(),
        Arc::new(Passthrough),
        "device-a",
    )
    .with_crdt_flush(Some(Arc::clone(&flush) as Arc<dyn CrdtFlushPacing>));

    flush.edited("n1");
    assert_eq!(bodies(&asks), 1, "the leading edge");
    assert_eq!(push.drain_bodies().await.unwrap().accepted, 500);
    assert_eq!(depth(&db), 100, "the rest wait for the note's next flush");

    while bodies(&asks) < 2 {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(push.drain_bodies().await.unwrap().accepted, 100);
    assert_eq!(depth(&db), 0);

    let posts = server.0.lock().unwrap().clone();
    assert_eq!(posts.len(), 2, "one request per flush");
    assert!(
        posts[1].duration_since(posts[0]) >= FLUSH_INTERVAL,
        "a second apart: {:?}",
        posts[1].duration_since(posts[0])
    );
}
