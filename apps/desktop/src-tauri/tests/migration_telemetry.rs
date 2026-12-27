use std::collections::HashMap;
use std::io;
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use memry_core::api::errors::TransportError;
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_desktop::telemetry::service::{self, Context, Service};
use memry_tauri::migration::{LazyTelemetry, TelemetrySink};
use tokio::sync::Notify;

struct ScriptedTransport {
    status: AtomicU16,
    requests: AtomicUsize,
    delivered: Notify,
}

impl ScriptedTransport {
    fn new(status: u16) -> Arc<Self> {
        Arc::new(Self {
            status: AtomicU16::new(status),
            requests: AtomicUsize::new(0),
            delivered: Notify::new(),
        })
    }
}

#[async_trait]
impl Transport for ScriptedTransport {
    async fn send(&self, _request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let status = self.status.load(Ordering::SeqCst);
        self.requests.fetch_add(1, Ordering::SeqCst);
        self.delivered.notify_one();
        Ok(HttpResponse {
            status,
            headers: HashMap::new(),
            body: Vec::new(),
        })
    }

    fn open_socket(
        &self,
        _request: SocketRequest,
        _listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        Err(TransportError::Offline)
    }
}

#[derive(Clone, Default)]
struct CapturedLogs {
    buf: Arc<Mutex<Vec<u8>>>,
    written: Arc<Notify>,
}

impl CapturedLogs {
    fn text(&self) -> String {
        String::from_utf8(self.buf.lock().unwrap().clone()).unwrap()
    }

    async fn wait_for(&self, needle: &str) {
        let wait = async {
            loop {
                let notified = self.written.notified();
                if self.text().contains(needle) {
                    return;
                }
                notified.await;
            }
        };
        tokio::time::timeout(Duration::from_secs(10), wait)
            .await
            .unwrap_or_else(|_| {
                panic!(
                    "timed out waiting for log {needle:?}; captured:\n{}",
                    self.text()
                )
            });
    }

    fn flush_warn_count(&self) -> usize {
        self.text()
            .lines()
            .filter(|line| {
                line.contains("WARN")
                    && (line.contains("memry_desktop_kernel::telemetry::ship_queue")
                        || line.contains("migration telemetry"))
            })
            .count()
    }
}

impl io::Write for CapturedLogs {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.buf.lock().unwrap().extend_from_slice(bytes);
        self.written.notify_waiters();
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Regression for #8029: manual migration flush must not duplicate the queue's own failure
/// warning while preserving first-failure, distinct-error, recovery, and opt-out behavior.
#[tokio::test]
async fn manual_migration_flush_reports_each_failure_once_through_the_queue() {
    let logs = CapturedLogs::default();
    let subscriber = tracing_subscriber::fmt()
        .with_ansi(false)
        .with_writer({
            let logs = logs.clone();
            move || logs.clone()
        })
        .finish();
    tracing::subscriber::set_global_default(subscriber).expect("global subscriber");

    let dir = tempfile::tempdir().unwrap();
    let context = Context {
        install_id: "11111111-1111-4111-8111-111111111111".into(),
        session_id: "s".into(),
        app_version: "1.0.0".into(),
        build_channel: "production".into(),
        platform: "macos".into(),
        arch: "arm64".into(),
        locale: "en".into(),
        timezone_offset_minutes: 0,
    };
    let transport = ScriptedTransport::new(503);
    let service = Arc::new(Service::start(
        dir.path(),
        context,
        service::Sender::new("http://127.0.0.1/telemetry/batch", transport.clone()),
        true,
    ));
    let opted_in = Arc::new(AtomicBool::new(true));
    let sink = LazyTelemetry::new(
        Box::new({
            let service = service.clone();
            move || Some(service.clone())
        }),
        Box::new({
            let opted_in = opted_in.clone();
            move || opted_in.load(Ordering::SeqCst)
        }),
    );

    // 1. First failure (503): queue logs once, no duplicate Migration warning.
    sink.record(Service::event("migration_started", "app", "started"));
    transport.delivered.notified().await;
    logs.wait_for("flush failed").await;

    // 2. Identical failure (503): queue suppresses repeat; manual flush must not warn again.
    sink.record(Service::event("migration_failed", "app", "failed"));
    transport.delivered.notified().await;

    // 3. Distinct failure (429): queue logs the new error immediately.
    transport.status.store(429, Ordering::SeqCst);
    sink.record(Service::event("migration_started", "app", "started"));
    transport.delivered.notified().await;
    logs.wait_for("429").await;

    // 4. Recovery (202): queue drains and logs recovery once.
    transport.status.store(202, Ordering::SeqCst);
    sink.record(Service::event("migration_completed", "app", "completed"));
    transport.delivered.notified().await;
    logs.wait_for("flush recovered").await;

    let text = logs.text();
    assert_eq!(
        logs.flush_warn_count(),
        2,
        "expected exactly 2 warnings (initial 503 + distinct 429), got:\n{text}"
    );
    assert!(
        !text.contains("migration telemetry not sent"),
        "duplicate migration warning must not be logged:\n{text}"
    );
    assert_eq!(text.matches("flush recovered").count(), 1, "{text}");
    assert_eq!(service.queue_depth(), 0);

    // 5. Opt-out stops future requests and warnings.
    let requests_before_opt_out = transport.requests.load(Ordering::SeqCst);
    opted_in.store(false, Ordering::SeqCst);
    transport.status.store(503, Ordering::SeqCst);
    sink.record(Service::event("migration_started", "app", "started"));
    assert!(!service.enabled());
    assert_eq!(
        transport.requests.load(Ordering::SeqCst),
        requests_before_opt_out
    );
    assert_eq!(logs.flush_warn_count(), 2);
}
