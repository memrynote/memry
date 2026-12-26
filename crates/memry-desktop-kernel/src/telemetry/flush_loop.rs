//! Periodic and error-triggered telemetry + diagnostic log flush coordinator.
//!
//! Normal traffic flushes on the 30-second periodic timer. When an error event or error log line
//! is recorded, an urgent flush runs after a short debounce window so crashes or immediate quits
//! do not leave diagnostics stranded on disk, subject to a cooldown that prevents storms.

use std::sync::Arc;
use std::time::Duration;

use tokio::time::{Instant, MissedTickBehavior};

use super::logship::LogShip;
use super::service::{FlushReason, Service};

pub const ERROR_FLUSH_DEBOUNCE: Duration = Duration::from_secs(2);
pub const ERROR_FLUSH_COOLDOWN: Duration = Duration::from_secs(5);

pub async fn run_flush_loop(
    service: Arc<Service>,
    ship: Arc<LogShip>,
    interval: Duration,
    debounce: Duration,
    cooldown: Duration,
) {
    let mut tick = tokio::time::interval_at(Instant::now() + interval, interval);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);

    let mut last_error_flush: Option<Instant> = None;
    let mut pending_urgent: Option<Instant> = None;
    let urgent_sleep = tokio::time::sleep(Duration::ZERO);
    tokio::pin!(urgent_sleep);

    loop {
        tokio::select! {
            _ = tick.tick() => {
                pending_urgent = None;
                flush_both(&service, &ship, FlushReason::Interval).await;
            }
            _ = wait_urgent(&service, &ship) => {
                if pending_urgent.is_none() {
                    let now = Instant::now();
                    let earliest_by_debounce = now + debounce;
                    let earliest_by_cooldown = last_error_flush
                        .map_or(earliest_by_debounce, |last| last + cooldown);
                    let target = earliest_by_debounce.max(earliest_by_cooldown);
                    pending_urgent = Some(target);
                    urgent_sleep.as_mut().reset(target);
                }
            }
            _ = &mut urgent_sleep, if pending_urgent.is_some() => {
                pending_urgent = None;
                flush_both(&service, &ship, FlushReason::Error).await;
                last_error_flush = Some(Instant::now());
            }
        }
    }
}

async fn wait_urgent(service: &Service, ship: &LogShip) {
    tokio::select! {
        _ = service.wait_urgent_flush() => {}
        _ = ship.wait_urgent_flush() => {}
    }
}

async fn flush_both(service: &Service, ship: &LogShip, reason: FlushReason) {
    let (service_result, _ship_result) =
        tokio::join!(service.flush(reason), ship.flush_with_reason(reason));
    if !service_result.success {
        tracing::warn!(
            scope = "Telemetry",
            "scheduled flush failed: {:?}",
            service_result.error
        );
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicU16, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use async_trait::async_trait;
    use memry_core::api::errors::TransportError;
    use memry_core::seams::transport::{
        HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
    };
    use serde_json::Map;
    use tracing::Level;

    use super::{ERROR_FLUSH_COOLDOWN, ERROR_FLUSH_DEBOUNCE, run_flush_loop};
    use crate::telemetry::logship::{Deps, LOG_QUEUE_FILE, LogOrigin, LogShip};
    use crate::telemetry::service::{Context, FLUSH_INTERVAL, Sender, Service};

    struct RecordingTransport {
        urls: Mutex<Vec<String>>,
        status: AtomicU16,
    }

    impl RecordingTransport {
        fn count_path(&self, suffix: &str) -> usize {
            self.urls
                .lock()
                .unwrap()
                .iter()
                .filter(|url| url.ends_with(suffix))
                .count()
        }

        fn total(&self) -> usize {
            self.urls.lock().unwrap().len()
        }
    }

    #[async_trait]
    impl Transport for RecordingTransport {
        async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
            self.urls.lock().unwrap().push(request.url);
            Ok(HttpResponse {
                status: self.status.load(Ordering::Relaxed),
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

    fn setup(dir: &tempfile::TempDir) -> (Arc<Service>, Arc<LogShip>, Arc<RecordingTransport>) {
        let context = Context {
            install_id: "11111111-1111-4111-8111-111111111111".into(),
            session_id: "22222222-2222-4222-8222-222222222222".into(),
            app_version: "1.0.0".into(),
            build_channel: "staging".into(),
            platform: "darwin".into(),
            arch: "arm64".into(),
            locale: "en".into(),
            timezone_offset_minutes: 0,
        };
        let transport = Arc::new(RecordingTransport {
            urls: Mutex::default(),
            status: AtomicU16::new(202),
        });
        let service = Arc::new(Service::start(
            dir.path(),
            context.clone(),
            Sender::new("http://127.0.0.1/telemetry/batch", transport.clone()),
            true,
        ));
        let ship = Arc::new(LogShip::new(Deps {
            context,
            sender: Sender::new("http://127.0.0.1/telemetry/logs", transport.clone()),
            salt: "0123456789abcdef0123456789abcdef".into(),
            level: None,
            ships: true,
            enabled: true,
            queue_path: dir.path().join(LOG_QUEUE_FILE),
        }));
        (service, ship, transport)
    }

    fn error_event() -> crate::telemetry::TelemetryEvent {
        let mut event = Service::event("app_error_seen", "app", "render");
        event.result = Some("failed".into());
        event.error_code = Some("TypeError".into());
        event
    }

    async fn settle() {
        for _ in 0..8 {
            tokio::task::yield_now().await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn error_notification_triggers_flush_after_debounce_without_waiting_for_interval() {
        let dir = tempfile::tempdir().expect("tmp");
        let (service, ship, transport) = setup(&dir);
        let handle = tokio::spawn(run_flush_loop(
            service.clone(),
            ship.clone(),
            FLUSH_INTERVAL,
            ERROR_FLUSH_DEBOUNCE,
            ERROR_FLUSH_COOLDOWN,
        ));
        settle().await;

        service.track(error_event());
        ship.handle(&Level::ERROR, "Sync", LogOrigin::Main, "boom", &Map::new());
        settle().await;

        tokio::time::advance(Duration::from_millis(1900)).await;
        settle().await;
        assert_eq!(transport.total(), 0, "must wait for full debounce");

        tokio::time::advance(Duration::from_millis(150)).await;
        settle().await;
        assert_eq!(transport.count_path("/telemetry/batch"), 1);
        assert_eq!(transport.count_path("/telemetry/logs"), 1);

        handle.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn burst_of_errors_within_debounce_collapses_into_one_flush() {
        let dir = tempfile::tempdir().expect("tmp");
        let (service, ship, transport) = setup(&dir);
        let handle = tokio::spawn(run_flush_loop(
            service.clone(),
            ship.clone(),
            FLUSH_INTERVAL,
            ERROR_FLUSH_DEBOUNCE,
            ERROR_FLUSH_COOLDOWN,
        ));
        settle().await;

        service.track(error_event());
        settle().await;
        tokio::time::advance(Duration::from_millis(500)).await;
        service.track(error_event());
        settle().await;
        tokio::time::advance(Duration::from_millis(500)).await;
        service.track(error_event());
        settle().await;

        assert_eq!(transport.total(), 0);
        tokio::time::advance(Duration::from_millis(1100)).await;
        settle().await;
        assert_eq!(transport.count_path("/telemetry/batch"), 1);
        assert_eq!(service.queue_depth(), 0);

        handle.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn second_error_after_urgent_flush_respects_cooldown() {
        let dir = tempfile::tempdir().expect("tmp");
        let (service, ship, transport) = setup(&dir);
        let handle = tokio::spawn(run_flush_loop(
            service.clone(),
            ship.clone(),
            FLUSH_INTERVAL,
            ERROR_FLUSH_DEBOUNCE,
            ERROR_FLUSH_COOLDOWN,
        ));
        settle().await;

        service.track(error_event());
        settle().await;
        tokio::time::advance(ERROR_FLUSH_DEBOUNCE).await;
        settle().await;
        assert_eq!(transport.count_path("/telemetry/batch"), 1);

        tokio::time::advance(Duration::from_millis(100)).await;
        service.track(error_event());
        settle().await;

        tokio::time::advance(Duration::from_millis(4800)).await;
        settle().await;
        assert_eq!(transport.count_path("/telemetry/batch"), 1);

        tokio::time::advance(Duration::from_millis(200)).await;
        settle().await;
        assert_eq!(transport.count_path("/telemetry/batch"), 2);

        handle.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn repeated_failures_are_summarized_until_delivery_recovers() {
        let dir = tempfile::tempdir().unwrap();
        let (service, ship, transport) = setup(&dir);
        let file = tempfile::NamedTempFile::new().unwrap();
        let _guard = tracing::subscriber::set_default(
            tracing_subscriber::fmt()
                .with_ansi(false)
                .with_writer(file.reopen().unwrap())
                .finish(),
        );
        let handle = tokio::spawn(run_flush_loop(
            service.clone(),
            ship,
            FLUSH_INTERVAL,
            ERROR_FLUSH_DEBOUNCE,
            ERROR_FLUSH_COOLDOWN,
        ));
        settle().await;
        let tick = async |status| {
            transport.status.store(status, Ordering::Relaxed);
            tokio::time::advance(FLUSH_INTERVAL).await;
            settle().await;
        };
        let logs = || std::fs::read_to_string(file.path()).unwrap();
        service.track(Service::event("app_started", "app", "start"));
        tick(503).await;
        assert_eq!(logs().matches("WARN").count(), 1, "{}", logs());
        for _ in 0..9 {
            tick(503).await;
        }
        assert_eq!(logs().matches("WARN").count(), 1);
        tick(503).await;
        assert!(logs().contains("repeats=10"), "{}", logs());
        tick(429).await;
        assert_eq!(logs().matches("WARN").count(), 3);
        assert!(logs().contains("429"));
        assert_eq!(transport.total(), 12);
        assert_eq!(service.queue_depth(), 1);
        tick(202).await;
        assert_eq!(service.queue_depth(), 0);
        tick(202).await;
        assert_eq!(logs().matches("recovered").count(), 1);
        service.track(Service::event("app_started", "app", "start"));
        tick(429).await;
        assert_eq!(logs().matches("WARN").count(), 4);
        handle.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn periodic_interval_still_fires_without_errors() {
        let dir = tempfile::tempdir().expect("tmp");
        let (service, ship, transport) = setup(&dir);
        let handle = tokio::spawn(run_flush_loop(
            service.clone(),
            ship.clone(),
            FLUSH_INTERVAL,
            ERROR_FLUSH_DEBOUNCE,
            ERROR_FLUSH_COOLDOWN,
        ));
        settle().await;

        service.track(Service::event("app_started", "app", "start"));
        ship.handle(&Level::WARN, "Sync", LogOrigin::Main, "slow", &Map::new());
        settle().await;

        tokio::time::advance(Duration::from_secs(29)).await;
        settle().await;
        assert_eq!(transport.total(), 0);

        tokio::time::advance(Duration::from_secs(2)).await;
        settle().await;
        assert_eq!(transport.count_path("/telemetry/batch"), 1);
        assert_eq!(transport.count_path("/telemetry/logs"), 1);

        handle.abort();
    }
}
