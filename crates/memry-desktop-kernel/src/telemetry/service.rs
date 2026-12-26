//! The telemetry client: one queue, one crash-durable journal, one sender.
//!
//! Behavior of `client.ts` and `runtime.ts`: events queue only while telemetry is enabled, at
//! most 500 are kept (oldest dropped), a flush ships 50 in one batch, a 4xx other than 429
//! drops the batch and anything else keeps it, and turning telemetry off empties the queue and
//! removes the mirror.

use std::collections::HashMap;
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError, RwLock};
use std::time::Duration;

use memry_core::seams::transport::{HttpRequest, HttpResponse, Transport};
use serde::{Deserialize, Serialize};
use tokio::sync::Notify;

use super::config::TelemetryConfig;
use super::events::TelemetryEvent;
use super::journal::Journal;
use super::journeys::Journeys;
use super::ship_queue::{QUEUE_LIMIT, QueueKind, ShipQueue};
use super::time::{iso, now_ms};

pub const FLUSH_INTERVAL: Duration = Duration::from_secs(30);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
pub const BEARER_TIMEOUT: Duration = Duration::from_secs(2);
const SHUTDOWN_BEARER_TIMEOUT: Duration = Duration::from_millis(200);
pub const EVENT_QUEUE_FILE: &str = "telemetry-event-queue.json";
pub const RUNTIME: &str = "tauri";

pub type BearerFuture = Pin<Box<dyn Future<Output = Option<String>> + Send>>;

pub trait BearerProvider: Send + Sync {
    fn bearer(&self) -> BearerFuture;
}

/// What is true of this launch, sent with every batch.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Context {
    pub install_id: String,
    pub session_id: String,
    pub app_version: String,
    /// `development`, `staging` or `production`.
    pub build_channel: String,
    /// `darwin`, `win32` or `linux`.
    pub platform: String,
    pub arch: String,
    pub locale: String,
    pub timezone_offset_minutes: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlushResult {
    pub success: bool,
    pub attempted: usize,
    pub accepted: usize,
    pub error: Option<String>,
}

impl FlushResult {
    pub(super) fn failed(attempted: usize, error: String) -> Self {
        Self {
            success: false,
            attempted,
            accepted: 0,
            error: Some(error),
        }
    }

    pub(super) fn idle() -> Self {
        Self {
            success: true,
            attempted: 0,
            accepted: 0,
            error: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FlushReason {
    Manual,
    Interval,
    Shutdown,
    Background,
    Error,
}

/// Where a batch goes: the sync server, through the pinned transport (`seams::transport`), with a
/// ten second request timeout.
#[derive(Clone)]
pub struct Sender {
    endpoint: String,
    transport: Arc<dyn Transport>,
    bearer: Arc<RwLock<Option<Arc<dyn BearerProvider>>>>,
}

impl Sender {
    pub fn new(endpoint: impl Into<String>, transport: Arc<dyn Transport>) -> Self {
        Self {
            endpoint: endpoint.into(),
            transport,
            bearer: Arc::new(RwLock::new(None)),
        }
    }

    pub fn endpoint(&self) -> &str {
        &self.endpoint
    }

    pub fn set_bearer_provider(&self, provider: Arc<dyn BearerProvider>) {
        *self.bearer.write().unwrap_or_else(PoisonError::into_inner) = Some(provider);
    }

    /// POSTs `body` as JSON and returns the status code.
    pub async fn post(&self, body: String) -> Result<u16, String> {
        self.post_with_reason(body, FlushReason::Manual)
            .await
            .map(|response| response.status)
    }

    /// POSTs `body` as JSON with an optional bearer token bounded by `reason`, returning the
    /// receipt. A slow or unavailable bearer falls back to anonymous delivery.
    pub(super) async fn post_with_reason(
        &self,
        body: String,
        reason: FlushReason,
    ) -> Result<HttpResponse, String> {
        let mut headers =
            HashMap::from([("content-type".to_owned(), "application/json".to_owned())]);
        let provider = self
            .bearer
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        if let Some(provider) = provider {
            let budget = if reason == FlushReason::Shutdown {
                SHUTDOWN_BEARER_TIMEOUT
            } else {
                BEARER_TIMEOUT
            };
            if let Ok(Some(token)) = tokio::time::timeout(budget, provider.bearer()).await
                && !token.is_empty()
            {
                headers.insert("authorization".to_owned(), format!("Bearer {token}"));
            }
        }
        let request = HttpRequest {
            method: "POST".to_owned(),
            url: self.endpoint.clone(),
            headers,
            body: Some(body.into_bytes()),
            timeout_ms: u64::try_from(REQUEST_TIMEOUT.as_millis()).unwrap_or(u64::MAX),
        };
        self.transport
            .send(request)
            .await
            .map_err(|error| error.to_string())
    }
}

/// Mutable context of a batch: it changes while the app runs.
struct Live {
    auth_state: &'static str,
    sync_state: &'static str,
    locale: String,
}

// Flatten the item so previous journal readers can still restore it. Legacy entries and
// pre-service WebView2 failures have no capture context and use the sending launch.
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Captured<T> {
    pub item_context: Option<Context>,
    auth: Option<String>,
    sync: Option<String>,
    #[serde(flatten)]
    pub item: T,
}

impl<T> Captured<T> {
    pub fn new(item: T, context: Option<Context>) -> Self {
        Self {
            item_context: context,
            auth: None,
            sync: None,
            item,
        }
    }

    pub fn same_batch(&self, other: &Self) -> bool {
        self.item_context == other.item_context
            && self.auth == other.auth
            && self.sync == other.sync
    }
}

pub struct Service {
    pub(super) salt: String,
    pub(super) journeys: Mutex<Journeys>,
    pub(super) vault_root: Mutex<Option<String>>,
    config: TelemetryConfig,
    context: Context,
    queue: ShipQueue<Captured<TelemetryEvent>>,
    live: Mutex<Live>,
    urgent_flush: Arc<Notify>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Batch<'a> {
    schema_version: u8,
    runtime: &'a str,
    install_id: &'a str,
    session_id: &'a str,
    app_version: &'a str,
    build_channel: &'a str,
    platform: &'a str,
    arch: &'a str,
    locale: &'a str,
    timezone_offset_minutes: i32,
    auth_state: &'a str,
    sync_state: &'a str,
    client_queue_depth: usize,
    events: Vec<&'a TelemetryEvent>,
}

impl Service {
    /// A process-local failure number, never derived from a vault, date or note identifier.
    /// Save events carry it as metrics.value, scoped to the captured session and save stage.
    pub fn next_save_episode() -> u32 {
        use std::sync::atomic::{AtomicU32, Ordering};
        static NEXT: AtomicU32 = AtomicU32::new(1);
        NEXT.fetch_add(1, Ordering::Relaxed)
    }

    /// Restores what the previous process left in the journal (only when enabled; a disabled
    /// install removes it).
    pub fn start(data_dir: &Path, context: Context, sender: Sender, enabled: bool) -> Self {
        let config = TelemetryConfig::new(data_dir);
        let locale = context.locale.clone();
        Self {
            salt: config.diagnostics_salt(),
            journeys: Mutex::new(Journeys::restore(data_dir, enabled)),
            vault_root: Mutex::new(None),
            config,
            context,
            queue: ShipQueue::restore(
                data_dir.join(EVENT_QUEUE_FILE),
                sender,
                enabled,
                QueueKind::Events,
            )
            .group_by(Captured::same_batch),
            live: Mutex::new(Live {
                auth_state: "anonymous",
                sync_state: "unknown",
                locale,
            }),
            urgent_flush: Arc::new(Notify::new()),
        }
    }

    fn live(&self) -> std::sync::MutexGuard<'_, Live> {
        self.live.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn config(&self) -> &TelemetryConfig {
        &self.config
    }

    pub fn context(&self) -> &Context {
        &self.context
    }

    pub fn enabled(&self) -> bool {
        self.queue.is_enabled()
    }

    /// A copy of the queue, oldest first.
    pub fn queued(&self) -> Vec<TelemetryEvent> {
        self.queue
            .items()
            .into_iter()
            .map(|entry| entry.item)
            .collect()
    }

    /// The open vault's root, collapsed to `<vault>` in reported text.
    pub fn set_vault_root(&self, root: Option<String>) {
        *self
            .vault_root
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = root;
    }

    pub fn vault_root(&self) -> Option<String> {
        self.vault_root
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub fn set_bearer_provider(&self, provider: Arc<dyn BearerProvider>) {
        self.queue.sender().set_bearer_provider(provider);
    }

    pub async fn wait_urgent_flush(&self) {
        self.urgent_flush.notified().await;
    }

    pub fn queue_depth(&self) -> usize {
        self.queue.depth()
    }

    pub fn locale(&self) -> String {
        self.live().locale.clone()
    }

    pub fn set_locale(&self, locale: &str) {
        self.live().locale = locale.to_owned();
    }

    pub fn auth_state(&self) -> &'static str {
        self.live().auth_state
    }

    pub fn set_auth_state(&self, state: &'static str) {
        self.live().auth_state = state;
    }

    pub fn sync_state(&self) -> &'static str {
        self.live().sync_state
    }

    pub fn set_sync_state(&self, state: &'static str) {
        self.live().sync_state = state;
    }

    /// Queues `event` when telemetry is on and the event is a known one.
    pub fn track(&self, event: TelemetryEvent) {
        if let Some(event) = admit(event) {
            let urgent = self.queue.is_enabled() && is_urgent_event(&event);
            let live = self.live();
            let mut context = self.context.clone();
            context.locale.clone_from(&live.locale);
            let entry = Captured {
                item: event,
                item_context: Some(context),
                auth: Some(live.auth_state.into()),
                sync: Some(live.sync_state.into()),
            };
            drop(live);
            self.queue.push(entry);
            if urgent {
                self.urgent_flush.notify_one();
            }
        }
    }

    /// Switches telemetry on or off and stores the choice. Off empties the queue and the mirror.
    pub fn set_enabled(&self, enabled: bool) {
        let mut journeys = self.journeys.lock().unwrap_or_else(PoisonError::into_inner);
        if !enabled {
            journeys.clear();
        }
        self.config.set_enabled(enabled);
        self.queue.set_enabled(enabled);
    }

    /// An event with a fresh id and timestamp, the common shape of every main-process event.
    pub fn event(name: &str, surface: &str, action: &str) -> TelemetryEvent {
        TelemetryEvent {
            id: uuid::Uuid::new_v4().to_string(),
            name: name.to_owned(),
            occurred_at: iso(now_ms()),
            surface: surface.to_owned(),
            action: action.to_owned(),
            object_type: None,
            source: None,
            result: None,
            error_code: None,
            dimensions: None,
            metrics: None,
            error: None,
            failure: None,
        }
    }

    /// Adds `event` to the journal the next [`Service::start`] restores, for a launch that ends
    /// before the service starts (the WebView2 check). The caller asks only when telemetry is
    /// enabled. The journal's own load and save keep the file in the shape `start` reads.
    pub fn queue_for_next_launch(data_dir: &Path, event: TelemetryEvent) {
        let Some(event) = admit(event) else {
            return;
        };
        // The first launch of a new install may end here, before anything made the directory.
        if let Err(error) = std::fs::create_dir_all(data_dir) {
            tracing::warn!(
                scope = "TelemetryQueueStore",
                "no data directory for the telemetry queue: {error}"
            );
            return;
        }
        let mut journal = Journal::new(data_dir.join(EVENT_QUEUE_FILE));
        let mut items: Vec<Captured<TelemetryEvent>> = journal.load();
        items.push(Captured::new(event, None));
        items.drain(..items.len().saturating_sub(QUEUE_LIMIT));
        journal.save(&items);
    }

    fn batch_body(
        &self,
        events: &[Captured<TelemetryEvent>],
        depth: usize,
    ) -> Result<String, serde_json::Error> {
        let first = &events[0];
        let context = first.item_context.as_ref().unwrap_or(&self.context);
        serde_json::to_string(&Batch {
            schema_version: 1,
            runtime: RUNTIME,
            install_id: &context.install_id,
            session_id: &context.session_id,
            app_version: &context.app_version,
            build_channel: &context.build_channel,
            platform: &context.platform,
            arch: &context.arch,
            locale: &context.locale,
            timezone_offset_minutes: context.timezone_offset_minutes,
            auth_state: first.auth.as_deref().unwrap_or("anonymous"),
            sync_state: first.sync.as_deref().unwrap_or("unknown"),
            client_queue_depth: depth,
            events: events.iter().map(|entry| &entry.item).collect(),
        })
    }

    /// Ships one batch.
    pub async fn flush(&self, reason: FlushReason) -> FlushResult {
        self.queue
            .flush(reason, |events, depth| self.batch_body(events, depth))
            .await
    }

    /// Drains up to `max_batches` within `deadline` (for clean shutdown).
    pub async fn flush_bounded(
        &self,
        reason: FlushReason,
        max_batches: usize,
        deadline: Duration,
    ) -> FlushResult {
        self.queue
            .flush_bounded(reason, max_batches, deadline, |events, depth| {
                self.batch_body(events, depth)
            })
            .await
    }
}

fn is_urgent_event(event: &TelemetryEvent) -> bool {
    event.name == "app_error_seen"
        || (event.result.as_deref() == Some("failed")
            && (event.error.is_some() || event.error_code.is_some()))
}

/// `event` as it may queue, or `None` when the server would reject it. Optional fields are
/// sanitized here so one malformed field never costs the event or poisons a batch.
fn admit(mut event: TelemetryEvent) -> Option<TelemetryEvent> {
    if !event.is_known() {
        tracing::warn!(
            scope = "Telemetry",
            "dropping a telemetry event that fails contract invariants"
        );
        return None;
    }
    event.sanitize();
    Some(event)
}
