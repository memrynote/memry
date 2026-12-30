//! The event schema of `packages/contracts/src/telemetry-api.ts`: the closed name list, the
//! dimension allowlist and the sanitizers, pinned by `telemetry-events.json`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::redact::is_safe_dimension_value;

pub const EVENT_NAMES: &[&str] = &[
    "app_started",
    "app_backgrounded",
    "app_active_heartbeat",
    "app_launch_phase_completed",
    "app_log_recorded",
    "onboarding_started",
    "onboarding_completed",
    "github_star",
    "vault_created",
    "vault_opened",
    "page_viewed",
    "note_created",
    "note_opened",
    "note_updated",
    "note_deleted",
    "journal_opened",
    "journal_updated",
    "task_created",
    "task_completed",
    "task_reopened",
    "project_created",
    "inbox_captured",
    "inbox_filed",
    "inbox_archived",
    "inbox_snoozed",
    "search_opened",
    "search_performed",
    "search_result_opened",
    "calendar_event_created",
    "calendar_event_updated",
    "calendar_google_connected",
    "calendar_google_sync_completed",
    "readwise_connected",
    "readwise_sync_completed",
    "graph_opened",
    "setting_changed",
    "sync_enabled",
    "sync_run_completed",
    "sync_error",
    "voice_recording_completed",
    "transcription_completed",
    "ai_action_completed",
    "agent_chat_started",
    "agent_chat_message_sent",
    "command_palette_opened",
    "app_update_installed",
    "app_error_seen",
    "app_crashed",
    "canvas_sync_conflict_copy",
    "canvas_too_large",
    "sync_skipped_unknown_type",
    "canvas_asset_uploaded",
    "canvas_asset_dedup_hit",
    "canvas_asset_gc_reaped",
    "canvas_created",
    "canvas_opened",
    "canvas_deleted",
    "canvas_card_added",
    "project_opened",
    "project_updated",
    "project_archived",
    "project_deleted",
    "project_item_linked",
    "tag_created",
    "tag_renamed",
    "tag_deleted",
    "tag_merged",
    "tag_category_created",
    "task_updated",
    "task_deleted",
    "calendar_event_deleted",
    "calendar_google_disconnected",
    "readwise_disconnected",
    "note_imported",
    "note_exported",
    "import_completed",
    "deep_link_opened",
    "home_board_customized",
    "reminder_created",
    "reminder_deleted",
    "sync_bootstrap",
    "migration_started",
    "migration_completed",
    "migration_failed",
    "lens_scan_completed",
    "lens_ocr_completed",
    "note_save_outcome",
    "note_save_failed",
    "note_save_recovered",
    "app_hang_detected",
    "device_pairing_started",
    "device_pairing_completed",
    "device_pairing_failed",
    "app_memory_sampled",
];

pub const SURFACES: &[&str] = &[
    "app",
    "home",
    "onboarding",
    "vault",
    "notes",
    "journal",
    "tasks",
    "inbox",
    "calendar",
    "search",
    "graph",
    "settings",
    "sync",
    "ai",
    "voice",
    "updater",
    "canvas",
    "projects",
    "tags",
];

pub const RESULTS: &[&str] = &["success", "failed", "canceled", "skipped"];

pub const MAX_DIMENSIONS: usize = 4;

/// The only dimension keys allowed to leave the device.
pub const DIMENSION_KEYS: &[&str] = &[
    "capture_type",
    "changed_fields",
    "crash_kind",
    "decision",
    "filed_action",
    "format",
    "from_version",
    "hang_kind",
    "itemType",
    "launch_kind",
    "log_action",
    "migration_mode",
    "migration_validation",
    "note_bucket",
    "pairing_step",
    "prior_app_version",
    "recovery_state",
    "result_bucket",
    "save_stage",
    "setting",
    "size_bucket",
    "skip_reason",
    "target",
    "target_app_version",
    "tool",
    "transport",
    "value",
];

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_count: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub byte_count: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queue_count: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result_count: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_count: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_seconds: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory_rss_mb: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sync_queue_age_ms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suppressed_count: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ErrorDetail {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stack: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub component_stack: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FailureDetail {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub http_status: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retryable: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TelemetryEvent {
    pub id: String,
    pub name: String,
    pub occurred_at: String,
    pub surface: String,
    pub action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub object_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dimensions: Option<BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metrics: Option<Metrics>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<ErrorDetail>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure: Option<FailureDetail>,
}

const ERROR_MESSAGE_CAP: usize = 512;
const ERROR_STACK_CAP: usize = 4000;
const ERROR_COMPONENT_STACK_CAP: usize = 2000;

impl TelemetryEvent {
    /// Whether the required event fields satisfy the server contract (`TelemetryEventSchema`).
    pub fn is_known(&self) -> bool {
        EVENT_NAMES.contains(&self.name.as_str())
            && SURFACES.contains(&self.surface.as_str())
            && self.result.as_deref().is_none_or(|r| RESULTS.contains(&r))
            && is_safe_dimension_value(&self.action)
            && uuid::Uuid::parse_str(&self.id).is_ok()
            && super::time::parse_iso(&self.occurred_at).is_some()
    }

    /// Drops or caps optional fields that would fail `TelemetryEventSchema`, so a malformed
    /// optional field never costs the event or poisons a batch on older servers.
    pub fn sanitize(&mut self) {
        self.object_type = self
            .object_type
            .take()
            .filter(|v| is_safe_dimension_value(v));
        self.source = self.source.take().filter(|v| is_safe_dimension_value(v));
        self.error_code = self
            .error_code
            .take()
            .filter(|v| is_safe_dimension_value(v));
        self.dimensions = sanitize_dimensions(self.dimensions.as_ref());
        self.failure = sanitize_failure(self.failure.as_ref());
        self.metrics = sanitize_metrics(self.metrics.as_ref());
        self.error = sanitize_error(self.error.as_ref());
    }
}

/// `sanitizeTelemetryDimensions`: up to `MAX_DIMENSIONS` entries in sorted key order, each with
/// an allowlisted key and a safe value.
pub fn sanitize_dimensions(
    dimensions: Option<&BTreeMap<String, String>>,
) -> Option<BTreeMap<String, String>> {
    let dimensions = dimensions?;
    let mut safe = BTreeMap::new();
    for (key, value) in dimensions {
        if DIMENSION_KEYS.contains(&key.as_str()) && is_safe_dimension_value(value) {
            safe.insert(key.clone(), value.clone());
            if safe.len() >= MAX_DIMENSIONS {
                break;
            }
        }
    }
    (!safe.is_empty()).then_some(safe)
}

fn nonneg(v: Option<f64>) -> Option<f64> {
    v.filter(|n| n.is_finite() && *n >= 0.0)
}

pub fn sanitize_metrics(metrics: Option<&Metrics>) -> Option<Metrics> {
    let m = metrics?;
    let safe = Metrics {
        duration_ms: nonneg(m.duration_ms),
        item_count: nonneg(m.item_count),
        byte_count: nonneg(m.byte_count),
        queue_count: nonneg(m.queue_count),
        result_count: nonneg(m.result_count),
        retry_count: nonneg(m.retry_count),
        active_seconds: nonneg(m.active_seconds),
        value: m.value.filter(|n| n.is_finite()),
        memory_rss_mb: nonneg(m.memory_rss_mb),
        sync_queue_age_ms: nonneg(m.sync_queue_age_ms),
        suppressed_count: nonneg(m.suppressed_count),
    };
    (safe != Metrics::default()).then_some(safe)
}

pub fn sanitize_error(error: Option<&ErrorDetail>) -> Option<ErrorDetail> {
    let e = error?;
    let cap_opt = |value: Option<&String>, limit: usize| {
        value
            .map(|s| crate::redact::cap(s, limit))
            .filter(|s| !s.is_empty())
    };
    let safe = ErrorDetail {
        message: cap_opt(e.message.as_ref(), ERROR_MESSAGE_CAP),
        stack: cap_opt(e.stack.as_ref(), ERROR_STACK_CAP),
        component_stack: cap_opt(e.component_stack.as_ref(), ERROR_COMPONENT_STACK_CAP),
    };
    (safe != ErrorDetail::default()).then_some(safe)
}

fn is_server_code(code: &str) -> bool {
    let bytes = code.as_bytes();
    (1..=64).contains(&bytes.len())
        && bytes[0].is_ascii_uppercase()
        && bytes
            .iter()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || *b == b'_')
}

/// `sanitizeTelemetryFailure`: each field survives only when it satisfies the schema.
pub fn sanitize_failure(failure: Option<&FailureDetail>) -> Option<FailureDetail> {
    let failure = failure?;
    let safe = FailureDetail {
        http_status: failure.http_status.filter(|s| (100..=599).contains(s)),
        server_code: failure.server_code.clone().filter(|c| is_server_code(c)),
        retryable: failure.retryable,
    };
    // A failure that already satisfies the schema passes through whole, even when empty.
    if safe == *failure {
        return Some(safe);
    }
    (safe != FailureDetail::default()).then_some(safe)
}

/// `toSafeToken` for a string: every character outside `[A-Za-z0-9_.:-]` becomes `_`, then
/// 64 UTF-16 units are kept, and the result must pass the safe-token shape.
pub fn to_safe_token(value: &str, fallback: &str) -> String {
    let mut units = 0;
    let mut token = String::new();
    for ch in value.chars() {
        let mapped = if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '.' | ':' | '-') {
            ch
        } else {
            '_'
        };
        // `replace(/[^...]/g, '_')` runs per UTF-16 unit: a surrogate pair becomes two `_`.
        let width = if mapped == '_' && !ch.is_ascii() {
            ch.len_utf16()
        } else {
            1
        };
        for _ in 0..width {
            if units == 64 {
                break;
            }
            token.push(mapped);
            units += 1;
        }
    }
    if crate::redact::is_safe_token(&token) {
        token
    } else {
        fallback.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid_event() -> TelemetryEvent {
        TelemetryEvent {
            id: "550e8400-e29b-41d4-a716-446655440000".into(),
            name: "note_save_failed".into(),
            occurred_at: "2026-12-25T12:00:00.000Z".into(),
            surface: "notes".into(),
            action: "writeback_failed".into(),
            object_type: Some("note".into()),
            source: Some("writeback".into()),
            result: Some("failed".into()),
            error_code: Some("NOTE_WRITE_FAILED".into()),
            dimensions: None,
            metrics: None,
            error: None,
            failure: None,
        }
    }

    #[test]
    fn is_known_rejects_invalid_id_and_occurred_at() {
        assert!(valid_event().is_known());

        let mut bad_id = valid_event();
        bad_id.id = "not-a-uuid".into();
        assert!(!bad_id.is_known());

        let mut bad_ts = valid_event();
        bad_ts.occurred_at = "yesterday".into();
        assert!(!bad_ts.is_known());
    }

    #[test]
    fn sanitize_strips_unsafe_optional_fields_negative_metrics_and_overlong_error() {
        let mut event = valid_event();
        event.object_type = Some("bad/path".into());
        event.source = Some("550e8400-e29b-41d4-a716-446655440000".into());
        event.error_code = Some("bad@email".into());
        event.dimensions = Some(BTreeMap::from([
            ("crash_kind".into(), "confirmed_dump".into()),
            ("hang_kind".into(), "main_thread_stall".into()),
            ("launch_kind".into(), "upgrade".into()),
            ("recovery_state".into(), "pending_local".into()),
            ("save_stage".into(), "writeback".into()),
            ("unknown_key".into(), "dropped".into()),
        ]));
        event.metrics = Some(Metrics {
            duration_ms: Some(-5.0),
            memory_rss_mb: Some(128.5),
            sync_queue_age_ms: Some(f64::NAN),
            suppressed_count: Some(3.0),
            value: Some(-1.0),
            ..Metrics::default()
        });
        event.error = Some(ErrorDetail {
            message: Some("m".repeat(700)),
            stack: Some("s".repeat(5000)),
            component_stack: Some("c".repeat(2500)),
        });

        event.sanitize();

        assert!(event.object_type.is_none());
        assert!(event.source.is_none());
        assert!(event.error_code.is_none());
        let dims = event.dimensions.expect("dimensions");
        assert_eq!(dims.len(), 4);
        assert!(!dims.contains_key("unknown_key"));
        assert!(!dims.contains_key("save_stage"));

        let metrics = event.metrics.expect("metrics");
        assert!(metrics.duration_ms.is_none());
        assert!(metrics.sync_queue_age_ms.is_none());
        assert_eq!(metrics.memory_rss_mb, Some(128.5));
        assert_eq!(metrics.suppressed_count, Some(3.0));
        assert_eq!(metrics.value, Some(-1.0));

        let err = event.error.expect("error");
        assert_eq!(err.message.as_deref().map(str::len), Some(512));
        assert_eq!(err.stack.as_deref().map(str::len), Some(4000));
        assert_eq!(err.component_stack.as_deref().map(str::len), Some(2000));
    }
}
