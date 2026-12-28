use super::*;

#[test]
fn the_watermark_never_walks_forward_once_a_snapshot_exists() {
    // §7.6: the server reuses the existing sequence number, so the two
    // agree and nothing moves.
    assert_eq!(stable_watermark(Some(12), Some(12)), 12);
    // A server that answered higher is not believed: believing it would
    // hide updates 13..=30 from `load_plan` forever.
    assert_eq!(stable_watermark(Some(12), Some(30)), 12);
    // The first snapshot for a document takes whatever the server gave it.
    assert_eq!(stable_watermark(None, Some(7)), 7);
    // A server that answered nothing, on a fresh document, keeps every
    // update pullable.
    assert_eq!(stable_watermark(None, None), 0);
    assert_eq!(stable_watermark(Some(4), None), 4);
}

#[test]
fn claimed_watermark_advances_only_within_proven_coverage() {
    // Legacy push (covered_seq = None) retains §7.6 stable_watermark.
    assert_eq!(claimed_watermark(Some(10), Some(10010), None), 10);
    // Claimed coversThrough push advances to answered when proven covered.
    assert_eq!(claimed_watermark(Some(10), Some(10010), Some(10010)), 10010);
    // Server answered lower than proven coverage: stop at server's watermark.
    assert_eq!(claimed_watermark(Some(10), Some(5000), Some(10010)), 5000);
    // Server answered higher than proven coverage (e.g. concurrent update):
    // never prune past proven coverage.
    assert_eq!(claimed_watermark(Some(10), Some(10015), Some(10010)), 10010);
    // No new server updates (covered <= existing): stays at existing.
    assert_eq!(claimed_watermark(Some(10), Some(10), Some(0)), 10);
    assert_eq!(claimed_watermark(Some(10), Some(15), Some(0)), 10);
    // Missing server sequenceNum keeps existing.
    assert_eq!(claimed_watermark(Some(10), None, Some(10010)), 10);
    // First snapshot takes answered directly.
    assert_eq!(claimed_watermark(None, Some(12), Some(10)), 12);
}

#[tokio::test]
async fn push_at_mark_refuses_when_concurrent_update_lands_after_replay() {
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use crate::api::errors::TransportError;
    use crate::crdt::epoch::{self, HeldBody};
    use crate::crdt::resident::LogMark;
    use crate::protocol::http::{ClientIdentity, HttpClient};
    use crate::protocol::types::Declaration;
    use crate::seams::transport::{
        HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
    };
    use crate::storage::{nested_tx, open_data, test_support::temp_dir};
    use yrs::{StateVector, Transact as _, XmlFragment as _, XmlTextPrelim};

    struct CountingTransport(AtomicUsize);

    #[async_trait::async_trait]
    impl Transport for CountingTransport {
        async fn send(&self, _req: HttpRequest) -> Result<HttpResponse, TransportError> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Ok(HttpResponse {
                status: 200,
                headers: HashMap::new(),
                body: br#"{"sequenceNum":1,"revision":"rev-1"}"#.to_vec(),
            })
        }

        fn open_socket(
            &self,
            _req: SocketRequest,
            _listener: Arc<dyn SocketListener>,
        ) -> Result<Arc<dyn SocketHandle>, TransportError> {
            Err(TransportError::Failed {
                what: "no sockets".to_owned(),
            })
        }
    }

    struct RawSealer;
    impl SnapshotSealer for RawSealer {
        fn seal_snapshot(&self, _doc_id: &str, state: &[u8]) -> Result<Vec<u8>, EnvelopeError> {
            Ok(state.to_vec())
        }
    }

    let make_upd = |client: u64, text: &str| {
        let d = yrs::Doc::with_client_id(client);
        let f = d.get_or_insert_xml_fragment("prosemirror");
        f.push_back(&mut d.transact_mut(), XmlTextPrelim::new(text));
        d.transact()
            .encode_state_as_update_v1(&StateVector::default())
    };

    let dir = temp_dir("push-at-mark");
    let db = open_data(&dir.path().join("data.db")).unwrap();
    let doc_id = "markdoc00001";
    let u1 = make_upd(1, "initial");
    let u2 = make_upd(2, "concurrent");

    let (doc, ep, mark) = db
        .call_blocking({
            let u1 = u1.clone();
            move |conn| {
                let tx = nested_tx::begin(conn).unwrap();
                HeldBody::never_purged(&tx, doc_id)
                    .unwrap()
                    .append_server_update(1, &u1, 100)
                    .unwrap();
                let mark = LogMark::read(&tx, doc_id).unwrap();
                let ep = mark.epoch();
                let sink: UpdateSink = Arc::new(|_, _| {});
                let doc = epoch::open_for_write(&tx, "dev-a", doc_id, sink).unwrap();
                tx.commit().unwrap();
                Ok((doc, ep, mark))
            }
        })
        .unwrap();

    // Concurrent server update lands AFTER replay and BEFORE push_at_mark.
    db.call_blocking({
        let u2 = u2.clone();
        move |conn| {
            let tx = nested_tx::begin(conn).unwrap();
            HeldBody::never_purged(&tx, doc_id)
                .unwrap()
                .append_server_update(2, &u2, 200)
                .unwrap();
            tx.commit().unwrap();
            Ok(())
        }
    })
    .unwrap();

    let transport = Arc::new(CountingTransport(AtomicUsize::new(0)));
    let http = Arc::new(HttpClient::new(
        transport.clone(),
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").unwrap(),
    ));
    let pusher = SnapshotPusher::new(
        http,
        db.clone(),
        Arc::new(RawSealer),
        Declaration::subscribed(),
    );

    let refused = pusher
        .push_at_mark(&doc, ep, &mark, SnapshotGate::clean())
        .await
        .unwrap();
    assert_eq!(
        refused,
        SnapshotOutcome::Refused(Refusal::UnmergedRemoteState)
    );
    assert_eq!(
        transport.0.load(Ordering::SeqCst),
        0,
        "stale LogMark must refuse before any HTTP request"
    );

    // After reloading with the fresh LogMark, push_at_mark succeeds cleanly.
    let (doc2, ep2, mark2) = db
        .call_blocking(move |conn| {
            let tx = nested_tx::begin(conn).unwrap();
            let mark = LogMark::read(&tx, doc_id).unwrap();
            let ep = mark.epoch();
            let sink: UpdateSink = Arc::new(|_, _| {});
            let doc = epoch::open_for_write(&tx, "dev-a", doc_id, sink).unwrap();
            tx.commit().unwrap();
            Ok((doc, ep, mark))
        })
        .unwrap();
    let pushed = pusher
        .push_at_mark(&doc2, ep2, &mark2, SnapshotGate::clean())
        .await
        .unwrap();
    assert!(
        matches!(pushed, SnapshotOutcome::Pushed { .. }),
        "{pushed:?}"
    );
    assert_eq!(transport.0.load(Ordering::SeqCst), 1);
}

#[test]
fn every_refusal_carries_its_own_reason() {
    let reasons: Vec<&str> = [
        Refusal::UnmergedRemoteState,
        Refusal::LocalOnly,
        Refusal::Purged,
        Refusal::EmptyState,
        Refusal::PurgedSinceLoad,
    ]
    .iter()
    .map(Refusal::reason)
    .collect();
    // Each refusal clears its own way; a shared message names the wrong one.
    let mut unique = reasons.clone();
    unique.sort_unstable();
    unique.dedup();
    assert_eq!(unique.len(), reasons.len());
}
