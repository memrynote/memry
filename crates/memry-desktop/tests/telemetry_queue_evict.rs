//! A flush removes only the items it sent. A push at the 500-item cap while the request is in
//! flight evicts the head, so the accepted batch is already partly gone when the reply lands.

use std::sync::Arc;

use memry_desktop::telemetry::service::{FlushReason, Sender};
use memry_desktop::telemetry::ship_queue::{BATCH_LIMIT, QUEUE_LIMIT, QueueKind, ShipQueue};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;

/// One request: reports when its body has arrived, then replies `status` once `release` fires.
async fn held_server(status: &'static str) -> (String, oneshot::Receiver<()>, oneshot::Sender<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let url = format!(
        "http://{}/telemetry/batch",
        listener.local_addr().expect("addr")
    );
    let (arrived_tx, arrived_rx) = oneshot::channel();
    let (release_tx, release_rx) = oneshot::channel::<()>();
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.expect("accept");
        let mut buf = vec![0u8; 1 << 20];
        let mut total = 0;
        loop {
            let n = socket.read(&mut buf[total..]).await.unwrap_or(0);
            total += n;
            let text = String::from_utf8_lossy(&buf[..total]).to_string();
            if let Some((head, body)) = text.split_once("\r\n\r\n") {
                let want = head
                    .to_lowercase()
                    .split("content-length: ")
                    .nth(1)
                    .and_then(|r| r.split("\r\n").next()?.trim().parse::<usize>().ok())
                    .unwrap_or(0);
                if body.len() >= want || n == 0 {
                    break;
                }
            } else if n == 0 {
                break;
            }
        }
        let _ = arrived_tx.send(());
        let _ = release_rx.await;
        let _ = socket
            .write_all(
                format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                    .as_bytes(),
            )
            .await;
    });
    (url, arrived_rx, release_tx)
}

async fn push_during_flight(status: &'static str) -> Vec<u32> {
    let _ = tokio_rustls::rustls::crypto::ring::default_provider().install_default();
    let dir = tempfile::tempdir().expect("tmp");
    let (url, arrived, release) = held_server(status).await;
    let sender = Sender::new(
        url,
        memry_desktop::seams::transport::NativeTransport::loopback(),
    );
    let queue = Arc::new(ShipQueue::<u32>::restore(
        dir.path().join("queue.json"),
        sender,
        true,
        QueueKind::Events,
    ));
    for item in 0..QUEUE_LIMIT as u32 {
        queue.push(item);
    }
    let flushing = tokio::spawn({
        let queue = Arc::clone(&queue);
        async move {
            queue
                .flush(FlushReason::Manual, |items, _| serde_json::to_string(items))
                .await
        }
    });
    arrived.await.expect("request reached the server");
    queue.push(QUEUE_LIMIT as u32);
    release.send(()).expect("server waiting");
    flushing.await.expect("flush task");
    queue.items()
}

#[tokio::test]
async fn an_accepted_flush_keeps_the_unsent_head_after_a_push_evicted_at_the_cap() {
    let items = push_during_flight("200 OK").await;
    // The push evicted item 0; the reply then removes items 1..50, the rest of the batch.
    assert_eq!(items.len(), QUEUE_LIMIT - BATCH_LIMIT + 1);
    assert_eq!(items.first(), Some(&(BATCH_LIMIT as u32)));
    assert_eq!(items.last(), Some(&(QUEUE_LIMIT as u32)));
}

#[tokio::test]
async fn a_rejected_flush_keeps_the_unsent_head_after_a_push_evicted_at_the_cap() {
    let items = push_during_flight("400 Bad Request").await;
    assert_eq!(items.len(), QUEUE_LIMIT - BATCH_LIMIT + 1);
    assert_eq!(items.first(), Some(&(BATCH_LIMIT as u32)));
}
