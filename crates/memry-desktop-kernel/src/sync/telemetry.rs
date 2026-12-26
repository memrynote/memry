//! What sync reports to telemetry: `sync_error` (`sync-error-telemetry.ts`), `conflict_resolved`
//! (`engine/conflict-report.ts:39`) and the fresh-device bootstrap milestones
//! (`bootstrap-metrics.ts`). Everything goes through [`Service`], which drops every event while
//! telemetry is off, so no consent check lives here.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use memry_core::api::errors::{ApiError, AuthError, StorageError, SyncError};
use memry_core::protocol::types::RECORD_SYNC_ITEM_TYPES;
use memry_core::sync::driver::{AppliedOutcome, AppliedRecord, ApplyObserver, CorruptItem};
use tokio::time::Instant;

use super::error_category::SyncErrorCategory;
use crate::session::lock;
use crate::telemetry::Service;
use crate::telemetry::events::{
    ErrorDetail, FailureDetail, Metrics, TelemetryEvent, to_safe_token,
};
use crate::telemetry::main_warning::Level;

/// `TelemetryErrorDetailSchema.message` caps at 512 UTF-16 units (`z.string().max(512)`), and
/// the server refuses a whole batch for one invalid event.
const MAX_MESSAGE_UNITS: usize = 512;

/// The HTTP status and the server's code a failure carries, when it came from a response.
fn response_facts(error: &SyncError) -> (Option<u16>, Option<String>) {
    let api = match error {
        SyncError::Api { source } => source,
        SyncError::Auth {
            source: AuthError::Api { source },
        } => source,
        _ => return (None, None),
    };
    match api {
        ApiError::Status { status, code, .. } => (Some(*status), code.clone()),
        ApiError::Unauthorized { code, .. } => (Some(401), Some(code.clone())),
        ApiError::DeviceRevoked { .. } => (Some(403), Some("AUTH_DEVICE_REVOKED".to_owned())),
        ApiError::PaymentRequired { code, .. } => (Some(402), code.clone()),
        ApiError::UpgradeRequired { .. } => (Some(426), None),
        ApiError::RateLimited { .. } => (Some(429), None),
        _ => (None, None),
    }
}

/// `classifyError`'s retryable verdict (`sync-errors.ts`): the network, a `429`, a `5xx` and
/// whatever it cannot name are worth retrying; the rest needs the user or a new build.
fn retryable(category: SyncErrorCategory, status: Option<u16>) -> bool {
    match category {
        SyncErrorCategory::RateLimited
        | SyncErrorCategory::NetworkOffline
        | SyncErrorCategory::NetworkTimeout
        | SyncErrorCategory::Unknown => true,
        SyncErrorCategory::ServerError => status.is_none_or(|status| status >= 500),
        _ => false,
    }
}

/// `sync_error` for a failed pass: the category, the facts that make it actionable, and the
/// message after `redact` (the service's salted redaction), cut to 512 UTF-16 units.
pub fn sync_error_event(error: &SyncError, redact: impl Fn(&str) -> String) -> TelemetryEvent {
    let category = SyncErrorCategory::of(error);
    let (http_status, server_code) = response_facts(error);
    let mut event = Service::event("sync_error", "sync", "full_failed");
    event.result = Some("failed".to_owned());
    event.source = Some("full".to_owned());
    event.error_code = Some(category.as_str().to_owned());
    event.dimensions = Some([("transport".to_owned(), "record".to_owned())].into());
    event.failure = Some(FailureDetail {
        http_status,
        server_code,
        retryable: Some(retryable(category, http_status)),
    });
    let message = crate::redact::cap(&redact(&error.to_string()), MAX_MESSAGE_UNITS);
    event.error = (!message.is_empty()).then(|| ErrorDetail {
        message: Some(message),
        ..ErrorDetail::default()
    });
    event
}

/// `sync_error` for a failure only the socket saw: `device_revoked`, `certificate_pin_failed`
/// or `ws_version_rejected` (`error-recovery-handler.ts:56`, `:86`, `websocket.ts:194`, `:231`).
pub fn ws_error_event(action: &str) -> TelemetryEvent {
    let mut event = Service::event("sync_error", "sync", action);
    event.result = Some("failed".to_owned());
    event.error_code = Some(action.to_owned());
    event.source = Some("ws".to_owned());
    event
}

/// Oldest pending outbox row's `enqueued_at` epoch ms, used to compute `syncQueueAgeMs`.
pub fn oldest_outbox_enqueued_at(conn: &rusqlite::Connection) -> Result<Option<i64>, StorageError> {
    conn.query_row("SELECT MIN(enqueued_at) FROM outbox", [], |row| {
        row.get::<_, Option<i64>>(0)
    })
    .map_err(|error| StorageError::Failed {
        what: error.to_string(),
    })
}

/// `sync_enabled` when the sync start gate enters `Start`.
pub fn sync_enabled_event() -> TelemetryEvent {
    let mut event = Service::event("sync_enabled", "sync", "enabled");
    event.source = Some("supervisor".to_owned());
    event.result = Some("success".to_owned());
    event
}

/// Structured facts emitted on `sync_run_completed`.
pub struct SyncRunFacts<'a> {
    pub body_flush: bool,
    pub duration_ms: u64,
    pub item_count: usize,
    pub queue_count: Option<u32>,
    pub queue_age_ms: Option<u64>,
    pub error_code: Option<&'a str>,
    pub recovery_state: Option<&'a str>,
}

/// Timing and outbox snapshot captured at the end of a pass.
#[derive(Clone, Copy)]
pub struct PassTelemetryMeta {
    pub started: Instant,
    pub pending: Option<u32>,
    pub queue_age_ms: Option<u64>,
}

/// Counts items processed in one sync pass.
pub fn pass_item_count(report: &memry_core::sync::engine::PassReport) -> usize {
    report.pushed_items + report.pull.applied + report.pull.deleted
}

/// Derives `recovery_state` for a failed sync pass from latch and pending queue depth.
pub fn failure_recovery_state(latched: bool, pending: Option<u32>) -> Option<&'static str> {
    if latched {
        Some("unresolved")
    } else if pending.is_some_and(|count| count > 0) {
        Some("pending_local")
    } else {
        None
    }
}

/// Records `sync_run_completed` on `telemetry` if present.
pub fn record_run_completed(
    telemetry: Option<&Arc<Service>>,
    meta: PassTelemetryMeta,
    body_flush: bool,
    item_count: usize,
    error_code: Option<&str>,
    recovery_state: Option<&str>,
) {
    if let Some(telemetry) = telemetry {
        let duration_ms = u64::try_from(meta.started.elapsed().as_millis()).unwrap_or(u64::MAX);
        telemetry.track_main_event(sync_run_completed_event(SyncRunFacts {
            body_flush,
            duration_ms,
            item_count,
            queue_count: meta.pending,
            queue_age_ms: meta.queue_age_ms,
            error_code,
            recovery_state,
        }));
    }
}

/// `sync_run_completed` summarizing one sync pass's latency, throughput, queue age, and recovery.
pub fn sync_run_completed_event(facts: SyncRunFacts<'_>) -> TelemetryEvent {
    let (action, source) = if facts.body_flush {
        ("body_flush_completed", "body_flush")
    } else {
        ("full_completed", "full")
    };
    let mut event = Service::event("sync_run_completed", "sync", action);
    event.source = Some(source.to_owned());
    event.result = Some(if facts.error_code.is_some() {
        "failed".to_owned()
    } else {
        "success".to_owned()
    });
    event.error_code = facts.error_code.map(str::to_owned);
    event.dimensions = facts
        .recovery_state
        .map(|state| BTreeMap::from([("recovery_state".to_owned(), state.to_owned())]));
    event.metrics = Some(Metrics {
        duration_ms: Some(facts.duration_ms as f64),
        item_count: Some(facts.item_count as f64),
        queue_count: facts.queue_count.map(f64::from),
        sync_queue_age_ms: facts.queue_age_ms.map(|ms| ms as f64),
        ..Metrics::default()
    });
    event
}

/// `sync_skipped_unknown_type` when pull encounters an unrecognized item type or schema refusal.
pub fn sync_skipped_unknown_type_event(
    action: &str,
    result: &str,
    item_type: &str,
) -> TelemetryEvent {
    let mut event = Service::event("sync_skipped_unknown_type", "sync", action);
    event.object_type = Some("sync_item".to_owned());
    event.source = Some("pull".to_owned());
    event.result = Some(result.to_owned());
    event.dimensions = Some(BTreeMap::from([(
        "itemType".to_owned(),
        to_safe_token(item_type, "unknown"),
    )]));
    event
}

/// One `conflict_resolved` log per record a concurrent merge decided, plus
/// `sync_skipped_unknown_type` when pull skips an unrecognized item type or schema refusal.
pub struct ConflictTelemetry(pub Arc<Service>);

impl ApplyObserver for ConflictTelemetry {
    fn name(&self) -> &str {
        "conflict-telemetry"
    }

    fn records_applied(&self, batch: &[AppliedRecord]) {
        for record in batch {
            if !record.conflicts.is_empty() {
                self.0.track_main_log(
                    Level::Info,
                    "PullCoordinator",
                    "conflict_resolved",
                    Some(&record.item_type),
                    None,
                    None,
                );
            }
            if record.outcome == AppliedOutcome::Skipped
                && !RECORD_SYNC_ITEM_TYPES.contains(&record.item_type.as_str())
            {
                self.0.track_main_event(sync_skipped_unknown_type_event(
                    "apply_skipped",
                    "skipped",
                    &record.item_type,
                ));
            }
        }
    }

    fn item_corrupt(&self, item: &CorruptItem) {
        if !RECORD_SYNC_ITEM_TYPES.contains(&item.item_type.as_str()) {
            self.0.track_main_event(sync_skipped_unknown_type_event(
                "apply_skipped",
                "skipped",
                &item.item_type,
            ));
        } else {
            let reason = item.reason.to_ascii_lowercase();
            if reason.contains("schema") || reason.contains("unknown") {
                self.0.track_main_event(sync_skipped_unknown_type_event(
                    "schema_validation_failed",
                    "failed",
                    &item.item_type,
                ));
            }
        }
    }
}

/// What armed a bootstrap window: a vault downloaded from the account (the only source with a
/// time-to-interactive mark), or a first full sync with no cursor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BootstrapSource {
    VaultDownload,
    FirstFullSync,
}

impl BootstrapSource {
    fn as_str(self) -> &'static str {
        match self {
            Self::VaultDownload => "vault_download",
            Self::FirstFullSync => "first_full_sync",
        }
    }
}

/// Each action leaves at most once a minute, behind the once-per-window flags.
const EMIT_WINDOW: Duration = Duration::from_secs(60);

struct Window {
    source: BootstrapSource,
    started: Instant,
    interactive_sent: bool,
}

/// The bootstrap window of one vault (`bootstrap-metrics.ts`). Never carries a note's content,
/// title, path or id.
pub struct BootstrapMetrics {
    service: Option<Arc<Service>>,
    window: Mutex<Option<Window>>,
    sent: Mutex<HashMap<&'static str, Instant>>,
}

impl BootstrapMetrics {
    pub fn new(service: Option<Arc<Service>>) -> Self {
        Self {
            service,
            window: Mutex::default(),
            sent: Mutex::default(),
        }
    }

    /// Opens the window; a window already open keeps its earlier, truer start.
    pub fn begin(&self, source: BootstrapSource) {
        self.begin_since(source, Instant::now());
    }

    /// [`Self::begin`] for a window that started before this supervisor existed: a vault
    /// download starts before its folder does (`beginBootstrap` runs ahead of provisioning).
    pub fn begin_since(&self, source: BootstrapSource, started: Instant) {
        let mut window = lock(&self.window);
        if window.is_none() {
            tracing::info!(source = source.as_str(), "bootstrap window opened");
            *window = Some(Window {
                source,
                started,
                interactive_sent: false,
            });
        }
    }

    /// The vault open resolved: `time_to_interactive`, once per window.
    pub fn mark_interactive(&self) {
        let (source, elapsed) = {
            let mut window = lock(&self.window);
            let Some(window) = window.as_mut().filter(|w| !w.interactive_sent) else {
                return;
            };
            // Spent even when the throttle drops it, so the window never wedges on it.
            window.interactive_sent = true;
            (window.source, window.started.elapsed())
        };
        let Some(service) = self.service.as_ref().filter(|_| self.admit("interactive")) else {
            return;
        };
        let mut event = Service::event("sync_bootstrap", "sync", "interactive");
        event.source = Some(source.as_str().to_owned());
        event.result = Some("success".to_owned());
        event.metrics = Some(Metrics {
            duration_ms: Some(elapsed.as_millis() as f64),
            ..Metrics::default()
        });
        service.track_main_event(event);
    }

    /// Drops the window without a word: it no longer describes one vault's bootstrap.
    pub fn abandon(&self) {
        if let Some(window) = lock(&self.window).take() {
            tracing::info!(
                source = window.source.as_str(),
                "bootstrap window abandoned"
            );
        }
    }

    pub fn is_active(&self) -> bool {
        lock(&self.window).is_some()
    }

    fn admit(&self, action: &'static str) -> bool {
        let mut sent = lock(&self.sent);
        let now = Instant::now();
        if sent
            .get(action)
            .is_some_and(|at| now.duration_since(*at) < EMIT_WINDOW)
        {
            return false;
        }
        sent.insert(action, now);
        true
    }
}

#[cfg(test)]
#[path = "telemetry_tests.rs"]
mod tests;
