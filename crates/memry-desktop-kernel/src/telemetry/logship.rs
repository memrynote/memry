//! Log shipping (Path A) and the ring that feeds incident reports (Path B): a `tracing` layer
//! that takes info breadcrumbs alongside warn and error records, redacts problem records and
//! promoted breadcrumbs, keeps the last 200 lines or five minutes in a ring, and ships lines in
//! batches to `/telemetry/logs` (`log-ship.ts`).
//!
//! `INFO` records stay unredacted in a small in-memory ring and never touch disk or the network
//! unless an `ERROR` occurs or an incident report is built. A development build fills the ring
//! but never ships; a disabled telemetry setting ships nothing and keeps no queue.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::fmt::{self, Write as _};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tokio::sync::Notify;
use tracing::field::{Field, Visit};
use tracing::{Event, Level, Subscriber};
use tracing_subscriber::Layer;
use tracing_subscriber::layer::Context as LayerContext;

use super::events::to_safe_token;
use super::logship_breadcrumbs::{
    BREADCRUMB_MS, BREADCRUMB_SCOPES, MAX_FIELD_KEY_LEN, RawBreadcrumb, bump_repeat_count,
    normalize_fields_for_redaction, prune_breadcrumbs, redact_breadcrumb, to_field_map,
};
use super::service::{
    BearerProvider, Captured, Context, FlushReason, FlushResult, RUNTIME, Sender,
};
use super::ship_queue::{QueueKind, ShipQueue};
use super::time::{iso, now_ms};
use crate::redact::{RedactOptions, cap, is_safe_token, redact_log_line, salted_hash};

/// The scopes of the pipeline itself: shipping their own failures would loop.
const SKIP_SCOPES: [&str; 3] = ["LogShip", "Telemetry", "TelemetryQueueStore"];
const RING_LIMIT: usize = 200;
const RING_MS: u64 = 5 * 60 * 1000;
const MAX_FIELDS: usize = 32;
const THROTTLE_WINDOW_MS: u64 = 3000;
const THROTTLE_MAX_KEYS: usize = 500;
pub const LOG_QUEUE_FILE: &str = "telemetry-log-queue.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogOrigin {
    Main,
    Worker,
    Renderer,
}

impl LogOrigin {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Main => "main",
            Self::Worker => "worker",
            Self::Renderer => "renderer",
        }
    }

    pub fn from_str_lossy(value: &str) -> Self {
        match value.trim_matches('"') {
            "worker" => Self::Worker,
            "renderer" => Self::Renderer,
            _ => Self::Main,
        }
    }
}

/// A redacted field: the schema allows a string, a number or a boolean.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(untagged)]
pub enum FieldValue {
    Bool(bool),
    Number(f64),
    Text(String),
}

impl FieldValue {
    pub(super) fn from_json(value: Value) -> Self {
        match value {
            Value::Bool(b) => Self::Bool(b),
            Value::Number(n) => Self::Number(n.as_f64().unwrap_or_default()),
            Value::String(s) => Self::Text(s),
            other => Self::Text(other.to_string()),
        }
    }
}

/// One shipped line (`DiagnosticLogLineSchema`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticLine {
    pub ts: String,
    pub level: String,
    pub scope: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fields: Option<BTreeMap<String, FieldValue>>,
    pub origin: String,
    /// Identifies a throttled line to bump its repeat count and preserves chronological order.
    /// Not on the wire.
    #[serde(skip)]
    #[specta(skip)]
    seq: u64,
}

impl DiagnosticLine {
    pub(super) fn new(
        ts: String,
        level: String,
        scope: String,
        message: String,
        fields: Option<BTreeMap<String, FieldValue>>,
        origin: String,
        seq: u64,
    ) -> Self {
        Self {
            ts,
            level,
            scope,
            message,
            error_code: None,
            fields,
            origin,
            seq,
        }
    }
}

pub struct Deps {
    pub context: Context,
    pub sender: Sender,
    pub salt: String,
    /// `error` raises the floor to errors only; nothing can lower it below warn.
    pub level: Option<String>,
    /// Development builds never ship; the ring still fills.
    pub ships: bool,
    pub enabled: bool,
    pub queue_path: std::path::PathBuf,
}

struct Ring {
    lines: VecDeque<(u64, DiagnosticLine)>,
    breadcrumbs: VecDeque<RawBreadcrumb>,
    throttle: HashMap<String, (u64, u64)>,
    next_seq: u64,
    last_shipped_breadcrumb_seq: u64,
}

pub struct LogShip {
    context: Context,
    salt: String,
    errors_only: bool,
    ships: bool,
    queue: ShipQueue<Captured<DiagnosticLine>>,
    ring: Mutex<Ring>,
    vault_root: Mutex<Option<String>>,
    urgent_flush: Arc<Notify>,
}

static INSTANCE: OnceLock<Arc<LogShip>> = OnceLock::new();

/// Installs the destination once. A second call returns the first.
pub fn install(deps: Deps) -> Arc<LogShip> {
    INSTANCE
        .get_or_init(|| Arc::new(LogShip::new(deps)))
        .clone()
}

pub fn global() -> Option<Arc<LogShip>> {
    INSTANCE.get().cloned()
}

thread_local! {
    static REENTRANT: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

struct ReentrantGuard;

impl Drop for ReentrantGuard {
    fn drop(&mut self) {
        REENTRANT.set(false);
    }
}

impl LogShip {
    pub(super) fn new(deps: Deps) -> Self {
        let queue_enabled = deps.ships && deps.enabled;
        Self {
            context: deps.context,
            salt: deps.salt,
            errors_only: deps.level.as_deref() == Some("error"),
            ships: deps.ships,
            queue: ShipQueue::restore(deps.queue_path, deps.sender, queue_enabled, QueueKind::Logs)
                .group_by(Captured::same_batch),
            ring: Mutex::new(Ring {
                lines: VecDeque::new(),
                breadcrumbs: VecDeque::new(),
                throttle: HashMap::new(),
                next_seq: 1,
                last_shipped_breadcrumb_seq: 0,
            }),
            vault_root: Mutex::new(None),
            urgent_flush: Arc::new(Notify::new()),
        }
    }

    /// The telemetry setting changed. Off purges the queue and its mirror.
    pub fn set_enabled(&self, enabled: bool) {
        self.queue.set_enabled(self.ships && enabled);
    }

    pub fn set_vault_root(&self, root: Option<String>) {
        *self
            .vault_root
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = root;
    }

    pub fn set_bearer_provider(&self, provider: Arc<dyn BearerProvider>) {
        self.queue.sender().set_bearer_provider(provider);
    }

    pub async fn wait_urgent_flush(&self) {
        self.urgent_flush.notified().await;
    }

    /// The redacted warn/error lines of the last five minutes interleaved chronologically with
    /// redacted info breadcrumbs from the last two minutes, oldest first, capped at 200 lines.
    pub fn recent_lines(&self) -> Vec<DiagnosticLine> {
        let now = now_ms();
        let line_cutoff = now.saturating_sub(RING_MS);
        let breadcrumb_cutoff = now.saturating_sub(BREADCRUMB_MS);
        let (lines, breadcrumbs) = {
            let ring = self.ring.lock().unwrap_or_else(PoisonError::into_inner);
            let lines: Vec<(u64, DiagnosticLine)> = ring
                .lines
                .iter()
                .filter(|(_, line)| {
                    super::time::parse_iso(&line.ts).is_none_or(|ts| ts >= line_cutoff)
                })
                .cloned()
                .collect();
            let breadcrumbs: Vec<RawBreadcrumb> = ring
                .breadcrumbs
                .iter()
                .filter(|b| b.ts_ms >= breadcrumb_cutoff)
                .cloned()
                .collect();
            (lines, breadcrumbs)
        };

        let vault_root = self
            .vault_root
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        let hasher = |value: &str| salted_hash(&self.salt, value);
        let opts = RedactOptions {
            vault_root: vault_root.as_deref(),
            hash: Some(&hasher),
        };

        let mut merged = Vec::with_capacity(lines.len() + breadcrumbs.len());
        merged.extend(lines);
        for breadcrumb in &breadcrumbs {
            merged.push((breadcrumb.seq, redact_breadcrumb(breadcrumb, &opts)));
        }
        merged.sort_by_key(|(seq, _)| *seq);
        if merged.len() > RING_LIMIT {
            merged.drain(..merged.len() - RING_LIMIT);
        }
        merged.into_iter().map(|(_, line)| line).collect()
    }

    pub fn queue_depth(&self) -> usize {
        self.queue.depth()
    }

    fn batch_payload(
        &self,
        lines: &[Captured<DiagnosticLine>],
    ) -> Result<String, serde_json::Error> {
        let context = lines[0].item_context.as_ref().unwrap_or(&self.context);
        serde_json::to_string(&serde_json::json!({
            "schemaVersion": 1,
            "runtime": RUNTIME,
            "installId": context.install_id,
            "sessionId": context.session_id,
            "appVersion": context.app_version,
            "buildChannel": context.build_channel,
            "platform": context.platform,
            "arch": context.arch,
            "lines": lines.iter().map(|entry| &entry.item).collect::<Vec<_>>(),
        }))
    }

    pub async fn flush(&self) -> FlushResult {
        self.flush_with_reason(FlushReason::Interval).await
    }

    pub async fn flush_with_reason(&self, reason: FlushReason) -> FlushResult {
        self.queue
            .flush(reason, |lines, _| self.batch_payload(lines))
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
            .flush_bounded(reason, max_batches, deadline, |lines, _| {
                self.batch_payload(lines)
            })
            .await
    }

    pub(super) fn handle(
        &self,
        level: &Level,
        scope: &str,
        origin: LogOrigin,
        message: &str,
        fields: &Map<String, Value>,
    ) {
        let safe_scope = if is_safe_token(scope) {
            scope.to_owned()
        } else {
            to_safe_token(scope, "app")
        };
        if *level == Level::INFO {
            if !BREADCRUMB_SCOPES.contains(&safe_scope.as_str()) {
                return;
            }
            let now = now_ms();
            let mut ring = self.ring.lock().unwrap_or_else(PoisonError::into_inner);
            let seq = ring.next_seq;
            ring.next_seq += 1;
            ring.breadcrumbs.push_back(RawBreadcrumb {
                seq,
                ts_ms: now,
                scope: safe_scope,
                origin,
                message: message.to_owned(),
                fields: fields.clone(),
            });
            prune_breadcrumbs(&mut ring.breadcrumbs, now);
            return;
        }
        if self.errors_only && *level != Level::ERROR {
            return;
        }

        let wire_level = if *level == Level::ERROR {
            "error"
        } else {
            "warn"
        };
        let vault_root = self
            .vault_root
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        let hasher = |value: &str| salted_hash(&self.salt, value);
        let opts = RedactOptions {
            vault_root: vault_root.as_deref(),
            hash: Some(&hasher),
        };
        let normalized_fields = normalize_fields_for_redaction(fields, &opts);
        let redacted = redact_log_line(message, &normalized_fields, &opts);

        let now = now_ms();
        let key = format!(
            "{wire_level}|{}|{safe_scope}|{}",
            origin.as_str(),
            redacted.message
        );
        let mut ring = self.ring.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(&(seq, started)) = ring.throttle.get(&key)
            && now.saturating_sub(started) < THROTTLE_WINDOW_MS
        {
            // A repeat inside the window bumps both Path B (ring) and Path A (ship queue).
            if let Some((_, line)) = ring.lines.iter_mut().find(|(s, _)| *s == seq) {
                bump_repeat_count(line);
            }
            drop(ring);
            self.queue.update_queued(|queued| {
                if queued.item.seq == seq {
                    bump_repeat_count(&mut queued.item);
                    true
                } else {
                    false
                }
            });
            return;
        }

        let seq = ring.next_seq;
        ring.next_seq += 1;
        let line = DiagnosticLine {
            ts: iso(now),
            level: wire_level.to_owned(),
            scope: safe_scope,
            message: redacted.message,
            error_code: None,
            fields: to_field_map(redacted.fields),
            origin: origin.as_str().to_owned(),
            seq,
        };
        ring.throttle.insert(key, (seq, now));
        if ring.throttle.len() > THROTTLE_MAX_KEYS {
            ring.throttle
                .retain(|_, (_, started)| now.saturating_sub(*started) < THROTTLE_WINDOW_MS);
        }
        ring.lines.push_back((seq, line.clone()));
        while ring.lines.len() > RING_LIMIT {
            ring.lines.pop_front();
        }
        let cutoff = now.saturating_sub(RING_MS);
        while ring
            .lines
            .front()
            .is_some_and(|(_, l)| super::time::parse_iso(&l.ts).is_some_and(|t| t < cutoff))
        {
            ring.lines.pop_front();
        }

        let ship_breadcrumbs =
            *level == Level::ERROR && self.queue.is_enabled() && !self.errors_only;
        let promoted = if ship_breadcrumbs {
            prune_breadcrumbs(&mut ring.breadcrumbs, now);
            let snap: Vec<RawBreadcrumb> = ring
                .breadcrumbs
                .iter()
                .filter(|b| b.seq > ring.last_shipped_breadcrumb_seq)
                .cloned()
                .collect();
            if let Some(last) = snap.last() {
                ring.last_shipped_breadcrumb_seq = last.seq;
            }
            snap
        } else {
            Vec::new()
        };
        drop(ring);

        if *level == Level::ERROR {
            for breadcrumb in &promoted {
                self.queue.push(Captured::new(
                    redact_breadcrumb(breadcrumb, &opts),
                    Some(self.context.clone()),
                ));
            }
        }
        self.queue
            .push(Captured::new(line, Some(self.context.clone())));
        if *level == Level::ERROR && self.queue.is_enabled() {
            self.urgent_flush.notify_one();
        }
    }
}

/// The layer logging installs. It reads [`global`] per event, so installing it before the
/// destination exists costs one atomic load per event.
pub struct ShipLayer;

#[derive(Default)]
struct Collected {
    message: String,
    scope: Option<String>,
    origin: Option<LogOrigin>,
    fields: Map<String, Value>,
}

impl Visit for Collected {
    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        let mut text = String::new();
        let _ = write!(text, "{value:?}");
        self.record_text(field.name(), text);
    }

    fn record_str(&mut self, field: &Field, value: &str) {
        self.record_text(field.name(), value.to_owned());
    }

    fn record_u64(&mut self, field: &Field, value: u64) {
        self.insert_field(field.name(), Value::from(value));
    }

    fn record_i64(&mut self, field: &Field, value: i64) {
        self.insert_field(field.name(), Value::from(value));
    }

    fn record_f64(&mut self, field: &Field, value: f64) {
        if let Some(number) = serde_json::Number::from_f64(value) {
            self.insert_field(field.name(), Value::Number(number));
        }
    }

    fn record_bool(&mut self, field: &Field, value: bool) {
        self.insert_field(field.name(), Value::from(value));
    }
}

impl Collected {
    fn insert_field(&mut self, key: &str, value: Value) {
        if self.fields.len() >= MAX_FIELDS || value.is_null() {
            return;
        }
        let key = cap(key, MAX_FIELD_KEY_LEN);
        if !key.is_empty() {
            self.fields.insert(key, value);
        }
    }

    fn record_text(&mut self, name: &str, text: String) {
        match name {
            "message" => self.message = text,
            "scope" => self.scope = Some(text.trim_matches('"').to_owned()),
            "origin" => self.origin = Some(LogOrigin::from_str_lossy(&text)),
            "fields_json" => {
                if let Ok(map) = serde_json::from_str::<Map<String, Value>>(&text) {
                    for (key, value) in map {
                        if self.fields.len() >= MAX_FIELDS {
                            break;
                        }
                        if value.is_null() {
                            continue;
                        }
                        let key = cap(&key, MAX_FIELD_KEY_LEN);
                        if !key.is_empty() {
                            self.fields.insert(key, value);
                        }
                    }
                }
            }
            other => self.insert_field(other, Value::from(text)),
        }
    }
}

impl<S: Subscriber> Layer<S> for ShipLayer {
    fn on_event(&self, event: &Event<'_>, _ctx: LayerContext<'_, S>) {
        let level = *event.metadata().level();
        if !matches!(level, Level::INFO | Level::WARN | Level::ERROR) {
            return;
        }
        let Some(ship) = INSTANCE.get() else { return };
        if ship.errors_only && level == Level::WARN {
            return;
        }
        let mut collected = Collected::default();
        event.record(&mut collected);
        let target = event.metadata().target();
        let explicit_scope = collected.scope.is_some();
        let scope = collected
            .scope
            .clone()
            .unwrap_or_else(|| target.rsplit("::").next().unwrap_or("app").to_owned());
        if SKIP_SCOPES.contains(&scope.as_str()) {
            return;
        }
        if level == Level::INFO && !explicit_scope && !target.starts_with("memry_") {
            return;
        }
        if REENTRANT.replace(true) {
            return;
        }
        let _guard = ReentrantGuard;
        let origin = collected.origin.unwrap_or(LogOrigin::Main);
        ship.handle(
            &level,
            &scope,
            origin,
            &collected.message,
            &collected.fields,
        );
    }
}
