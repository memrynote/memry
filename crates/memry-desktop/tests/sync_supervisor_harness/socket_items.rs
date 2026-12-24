//! Socket items (chapter 09 §9.13, #3534 SI1) against the real Worker: B's supervisor opts its
//! socket in, and a change A pushes reaches B from the `changes_available` frame alone while
//! every pull of B's fails. Electron's `sync-socket-items.e2e.ts` at the driver's seams.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use memry_core::api::errors::TransportError;
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_desktop::sync::gate::{SyncStartGate, VaultBinding};

use super::harness_server::Server;
use super::{Device, pass, until};

/// B's transport: once `cut`, every `GET /sync/changes` and `POST /sync/pull` fails before a
/// byte arrives, as the e2e proxy severs them. Records the socket handshake and its open.
struct CutPulls {
    inner: Arc<dyn Transport>,
    cut: Arc<AtomicBool>,
    pulls: Arc<AtomicUsize>,
    handshake: Arc<Mutex<Option<SocketRequest>>>,
    opened: Arc<AtomicBool>,
}

#[async_trait::async_trait]
impl Transport for CutPulls {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let path = request.url.split('?').next().unwrap_or_default();
        let pull = (request.method == "GET" && path.ends_with("/sync/changes"))
            || (request.method == "POST" && path.ends_with("/sync/pull"));
        if pull && self.cut.load(Ordering::SeqCst) {
            self.pulls.fetch_add(1, Ordering::SeqCst);
            return Err(TransportError::Failed {
                what: "severed by the test".to_owned(),
            });
        }
        self.inner.send(request).await
    }

    fn open_socket(
        &self,
        request: SocketRequest,
        listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        *self.handshake.lock().unwrap() = Some(request.clone());
        let listener = Arc::new(Opened {
            inner: listener,
            opened: Arc::clone(&self.opened),
        });
        self.inner.open_socket(request, listener)
    }
}

struct Opened {
    inner: Arc<dyn SocketListener>,
    opened: Arc<AtomicBool>,
}

impl SocketListener for Opened {
    fn on_open(&self) {
        self.inner.on_open();
        self.opened.store(true, Ordering::SeqCst);
    }
    fn on_message(&self, payload: Vec<u8>) {
        self.inner.on_message(payload);
    }
    fn on_closed(&self, code: u16, reason: String) {
        self.inner.on_closed(code, reason);
    }
    fn on_error(&self, error: TransportError) {
        self.inner.on_error(error);
    }
}

/// B, its pulls cut once `cut` is set, under a started supervisor with its socket open.
struct CutB {
    device: Device,
    supervisor: memry_desktop::sync::supervisor::SyncSupervisor,
    cut: Arc<AtomicBool>,
    pulls: Arc<AtomicUsize>,
    handshake: Arc<Mutex<Option<SocketRequest>>>,
}

async fn cut_b(server: &Server) -> CutB {
    let cut = Arc::new(AtomicBool::new(false));
    let pulls = Arc::new(AtomicUsize::new(0));
    let handshake = Arc::new(Mutex::new(None));
    let opened = Arc::new(AtomicBool::new(false));
    let device = Device::over(server, 1, |inner| {
        Arc::new(CutPulls {
            inner,
            cut: Arc::clone(&cut),
            pulls: Arc::clone(&pulls),
            handshake: Arc::clone(&handshake),
            opened: Arc::clone(&opened),
        })
    });
    let gate = Arc::new(SyncStartGate::default());
    let supervisor = device.supervisor(&gate);
    gate.set_binding(VaultBinding::Bound);
    until("B's start pass", || {
        supervisor.status().last_sync_at.is_some()
    })
    .await;
    until("B's socket", || opened.load(Ordering::SeqCst)).await;
    CutB {
        device,
        supervisor,
        cut,
        pulls,
        handshake,
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_peer_write_applies_from_the_socket_frame_with_no_pull_delivering_it() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let driver_a = a.driver().await;
    let b = cut_b(&server).await;
    let headers = b
        .handshake
        .lock()
        .unwrap()
        .clone()
        .expect("a handshake")
        .headers;
    assert_eq!(
        headers.get("x-memry-socket-items").map(String::as_str),
        Some("1"),
        "§9.13: the socket opts in"
    );
    assert!(
        headers
            .get("x-memry-sync-types")
            .is_some_and(|types| types.split(',').any(|t| t == "note")),
        "§9.13: with the types HTTP declares: {headers:?}"
    );

    // From here no pull of B's can deliver anything.
    b.cut.store(true, Ordering::SeqCst);
    a.write_note("From A");
    assert!(pass(&driver_a).await.pushed);

    until("A's note on B from the frame", || b.device.notes() == 1).await;
    until("the wake pull after the frame", || {
        b.pulls.load(Ordering::SeqCst) > 0
    })
    .await;
    assert_eq!(b.device.outbox(), 0, "applying the frame queued nothing");
    b.supervisor.stop().await;
}

/// The pass gate is held through a failing pull's retry ladder (2 + 4 + 8 s): a frame that
/// arrives meanwhile waits it out and applies, rather than being dropped as busy.
#[tokio::test(flavor = "multi_thread")]
async fn a_frame_waits_out_a_pass_whose_pull_is_retrying() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let driver_a = a.driver().await;
    let b = cut_b(&server).await;

    b.cut.store(true, Ordering::SeqCst);
    b.supervisor.request_push();
    until("B's pass in its pull's retry ladder", || {
        b.pulls.load(Ordering::SeqCst) > 0
    })
    .await;
    a.write_note("From A");
    assert!(pass(&driver_a).await.pushed);

    until("A's note on B from the frame", || b.device.notes() == 1).await;
    b.supervisor.stop().await;
}
