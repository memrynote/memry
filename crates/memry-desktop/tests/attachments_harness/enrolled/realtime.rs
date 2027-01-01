use std::time::Duration;

use futures_util::FutureExt;
use memry_core::api::auth::ConnectionError;
use memry_core::api::sync::RealtimeListener;
use memry_core::sync::socket::{Hint, HintSink};
use memry_desktop::seams::transport::NativeTransport;
use memry_desktop::sync::backend::SyncPasses;
use memry_desktop::sync::realtime::SocketEnd;
use tokio::net::TcpStream;
use tokio::sync::{Notify, mpsc};
use tokio::time::timeout;

use super::*;

#[path = "../../support/mod.rs"]
mod support;

const DEADLINE: Duration = Duration::from_secs(15);

async fn tls_wire(server: &Server) -> (Arc<Wire>, Arc<Notify>) {
    let host = "127.0.0.1";
    let chain = support::Chain::new(host);
    let setup = support::setup(&[chain.root.der()], host, &[], false);
    let upstream = server.url.strip_prefix("http://").unwrap().to_owned();
    let interrupt = Arc::new(Notify::new());
    let cut = interrupt.clone();
    let tls = support::serve(chain.presented(), chain.leaf_key, move |mut stream| {
        let upstream = upstream.clone();
        let cut = cut.clone();
        async move {
            let mut server = TcpStream::connect(upstream).await.unwrap();
            tokio::select! {
                () = cut.notified() => {}
                _ = tokio::io::copy_bidirectional(&mut stream, &mut server) => {}
            }
        }
    })
    .await;
    let mut wire = Wire::new(server);
    let route = Arc::get_mut(&mut wire).unwrap();
    route.origin = format!("https://{host}:{}/", tls.port);
    route.inner =
        Arc::new(NativeTransport::with_setup(setup, Arc::new(crate::NoPins), &[host]).unwrap());
    (wire, interrupt)
}

#[derive(Default)]
struct Wake(Notify);

impl RealtimeListener for Wake {
    fn changes_available(&self) {
        self.0.notify_one();
    }
}

struct Changes(mpsc::UnboundedSender<Option<i64>>);

impl HintSink for Changes {
    fn hint(&self, hint: Hint) {
        if let Hint::ChangesAvailable { cursor, .. } = hint {
            self.0.send(cursor).unwrap();
        }
    }
}

fn read_back(vault: &Vault, id: &'static str) {
    let title = vault
        .db_handle()
        .call_blocking(move |db| {
            Ok(db
                .query_row("SELECT title FROM notes WHERE id=?1", [id], |r| {
                    r.get::<_, String>(0)
                })
                .unwrap())
        })
        .unwrap();
    assert_eq!(title, id);
}

#[tokio::test(flavor = "multi_thread")]
async fn enrolled_peers_wake_both_consumers_over_wss() {
    let root = tempfile::tempdir().unwrap();
    let mut server = Server::launch_with(SCRIPT, &[root.path().to_str().unwrap(), "0"]);
    let (wire, interrupt) = tls_wire(&server).await;
    let phrase = generate_recovery_phrase();
    let (connection, auth, _) = enroll(&mut server, wire.clone(), root.path(), &phrase, true).await;
    let (_peer, peer, _) = enroll(&mut server, wire.clone(), root.path(), &phrase, false).await;
    let writer = create(&root.path().join("writer"), &peer);
    let reader = create(&root.path().join("reader"), &auth);
    attach(&writer, &peer).await.unwrap();
    attach(&reader, &auth).await.unwrap();
    let sender = writer.sync(peer.clone());
    let sync = reader.sync(auth.clone());
    sync.first_sync(None).await.unwrap();

    let wake = Arc::new(Wake::default());
    let mobile = sync.realtime(wake.clone());
    let run = mobile.clone();
    let running = tokio::spawn(async move { run.run().await });
    let opened = timeout(DEADLINE, wake.0.notified()).await;
    note(&writer, &peer, "mobile");
    assert!(sender.sync_now().await.unwrap().pushed > 0);
    opened.expect("the enrolled mobile socket did not open");
    timeout(DEADLINE, wake.0.notified())
        .await
        .expect("peer change");
    sync.sync_now().await.unwrap();
    read_back(&reader, "mobile");
    mobile.stop();
    assert!(!timeout(DEADLINE, running).await.unwrap().unwrap());

    let driver = driver(&reader, &auth).await.unwrap();
    let (tx, mut changes) = mpsc::unbounded_channel();
    let connected = Arc::new(Notify::new());
    let opened = connected.clone();
    let desktop = driver.realtime(
        Arc::new(Changes(tx)),
        Arc::default(),
        Arc::new(move || opened.notify_one()),
    );
    let run = desktop.clone();
    let running = tokio::spawn(async move { run.run().await });
    timeout(DEADLINE, connected.notified())
        .await
        .expect("desktop open");
    note(&writer, &peer, "desktop");
    assert!(sender.sync_now().await.unwrap().pushed > 0);
    let cursor = timeout(DEADLINE, changes.recv())
        .await
        .unwrap()
        .expect("peer change");
    driver.wake(cursor).await.unwrap();
    read_back(&reader, "desktop");
    let verify = wire.hold(|request| request.url.ends_with("/auth/instance"));
    interrupt.notify_waiters();
    timeout(DEADLINE, verify.reached())
        .await
        .expect("reconnect must discover again");
    note(&writer, &peer, "missed");
    assert!(sender.sync_now().await.unwrap().pushed > 0);
    verify.release();
    timeout(DEADLINE, connected.notified())
        .await
        .expect("desktop reconnect");
    driver.wake(None).await.unwrap();
    read_back(&reader, "missed");
    let logout = wire.hold(|request| request.url.ends_with("/auth/logout"));
    let (result, ()) = tokio::join!(connection.disconnect(), async {
        timeout(DEADLINE, logout.reached()).await.expect("logout");
        assert_eq!(
            timeout(DEADLINE, running).await.unwrap().unwrap(),
            SocketEnd::Stopped
        );
        logout.release();
    });
    result.unwrap();
}

struct Refusals {
    wire: Arc<Wire>,
    pending: Mutex<Vec<u16>>,
}

#[async_trait]
impl Transport for Refusals {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        if request.url.ends_with("/auth/instance")
            && let Some(status) = self.pending.lock().unwrap().pop()
        {
            return Ok(HttpResponse {
                status,
                headers: [("retry-after".into(), "1".into())].into(),
                body: Vec::new(),
            });
        }
        self.wire.send(request).await
    }

    fn open_socket(
        &self,
        request: SocketRequest,
        listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        self.wire.open_socket(request, listener)
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn desktop_reconnect_requires_fresh_discovery_after_transient_refusals() {
    let root = tempfile::tempdir().unwrap();
    let mut server = Server::launch_with(SCRIPT, &[root.path().to_str().unwrap(), "0"]);
    let (tls, interrupt) = tls_wire(&server).await;
    let refusals = Arc::new(Refusals {
        wire: tls.clone(),
        pending: Mutex::default(),
    });
    let mut wire = Wire::new(&server);
    let route = Arc::get_mut(&mut wire).unwrap();
    route.origin = tls.origin.clone();
    route.inner = refusals.clone();
    route.discovery_limited = Some(AtomicBool::new(false));
    let phrase = generate_recovery_phrase();
    let (_connection, auth, _) = enroll(&mut server, wire, root.path(), &phrase, true).await;
    let reader = create(&root.path().join("reader"), &auth);
    attach(&reader, &auth).await.unwrap();
    reader.sync(auth.clone()).first_sync(None).await.unwrap();
    let driver = driver(&reader, &auth).await.unwrap();
    let (tx, _changes) = mpsc::unbounded_channel();
    let connected = Arc::new(Notify::new());
    let opened = connected.clone();
    let desktop = driver.realtime(
        Arc::new(Changes(tx)),
        Arc::default(),
        Arc::new(move || opened.notify_one()),
    );
    let run = desktop.clone();
    let mut running = tokio::spawn(async move { run.run().await });
    timeout(DEADLINE, connected.notified()).await.unwrap();
    for status in [503, 408, 425, 500, 502, 504, 429] {
        *refusals.pending.lock().unwrap() = vec![status; if status == 429 { 2 } else { 1 }];
        let valid = tls.hold(|request| request.url.ends_with("/auth/instance"));
        interrupt.notify_waiters();
        tokio::select! {
            end = &mut running => panic!("{status} ended desktop realtime: {end:?}"),
            () = connected.notified() => panic!("opened without rediscovery after {status}"),
            reached = timeout(DEADLINE, valid.reached()) => reached.expect("retry discovery"),
        }
        valid.release();
        timeout(DEADLINE, connected.notified()).await.unwrap();
    }
    desktop.stop();
    assert_eq!(running.await.unwrap(), SocketEnd::Stopped);
}

// Keep enrollment and discovery real. Only the socket is under the test's control.
struct Callbacks {
    server: Mutex<Arc<Wire>>,
    opens: mpsc::UnboundedSender<(Arc<dyn SocketListener>, Arc<Closed>)>,
}

#[derive(Default)]
struct Closed(Notify);

impl SocketHandle for Closed {
    fn close(&self) {
        self.0.notify_one();
    }

    fn send(&self, _: Vec<u8>) -> Result<(), TransportError> {
        Ok(())
    }
}

#[async_trait]
impl Transport for Callbacks {
    async fn send(&self, mut request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let server = self.server.lock().unwrap().clone();
        request.url = request
            .url
            .replacen(&format!("{ORIGIN}/"), &server.origin, 1);
        server.send(request).await
    }

    fn open_socket(
        &self,
        _: SocketRequest,
        listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        let closed = Arc::new(Closed::default());
        self.opens.send((listener, closed.clone())).unwrap();
        Ok(closed)
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn stop_and_restore_fence_pending_opens_and_late_callbacks() {
    let root = tempfile::tempdir().unwrap();
    let mut server = Server::launch_with(SCRIPT, &[root.path().to_str().unwrap(), "0"]);
    let (opens, mut attempts) = mpsc::unbounded_channel();
    let callbacks = Arc::new(Callbacks {
        server: Mutex::new(Wire::new(&server)),
        opens,
    });
    let mut wire = Wire::new(&server);
    let route = Arc::get_mut(&mut wire).unwrap();
    route.origin = format!("{ORIGIN}/");
    route.inner = callbacks.clone();
    let phrase = generate_recovery_phrase();
    let (connection, auth, store) =
        enroll(&mut server, wire.clone(), root.path(), &phrase, true).await;
    let reader = create(&root.path().join("reader"), &auth);
    attach(&reader, &auth).await.unwrap();
    let sync = reader.sync(auth.clone());
    let wake = Arc::new(Wake::default());
    let start = || {
        let socket = sync.realtime(wake.clone());
        let run = socket.clone();
        (socket, tokio::spawn(async move { run.run().await }))
    };
    let verify = wire.hold(|request| request.url.ends_with("/auth/instance"));
    let (socket, running) = start();
    timeout(DEADLINE, verify.reached())
        .await
        .expect("identity preflight");
    socket.stop();
    assert!(!timeout(DEADLINE, running).await.unwrap().unwrap());
    verify.release();

    let (socket, running) = start();
    let (old, closed) = timeout(DEADLINE, attempts.recv()).await.unwrap().unwrap();
    socket.stop();
    assert!(!timeout(DEADLINE, running).await.unwrap().unwrap());
    timeout(DEADLINE, closed.0.notified())
        .await
        .expect("pending native open closed");

    let (socket, running) = start();
    let (abandoned, closed) = timeout(DEADLINE, attempts.recv()).await.unwrap().unwrap();
    running.abort();
    assert!(running.await.unwrap_err().is_cancelled());
    timeout(DEADLINE, closed.0.notified())
        .await
        .expect("dropped run closed");
    drop(socket);

    let (_socket, running) = start();
    let (active, _closed) = timeout(DEADLINE, attempts.recv()).await.unwrap().unwrap();
    abandoned.on_open();
    abandoned.on_message(br#"{"type":"changes_available","payload":{"cursor":1}}"#.to_vec());
    old.on_open();
    old.on_message(br#"{"type":"changes_available","payload":{"cursor":1}}"#.to_vec());
    old.on_closed(4004, String::new());
    assert!(wake.0.notified().now_or_never().is_none());
    active.on_open();
    timeout(DEADLINE, wake.0.notified())
        .await
        .expect("current open");

    server.crash();
    let restored = restore::restart(root.path());
    *callbacks.server.lock().unwrap() = Wire::new(&restored);
    active.on_error(TransportError::Offline);
    assert!(!timeout(DEADLINE, running).await.unwrap().unwrap());
    assert!(matches!(
        connection.selected_server(),
        Err(ConnectionError::Restored)
    ));
    assert!(matches!(
        connect(&restored, wire, store).selected_server(),
        Err(ConnectionError::Restored)
    ));
    active.on_message(br#"{"type":"changes_available","payload":{"cursor":2}}"#.to_vec());
    assert!(wake.0.notified().now_or_never().is_none());
    assert!(attempts.try_recv().is_err());
}
