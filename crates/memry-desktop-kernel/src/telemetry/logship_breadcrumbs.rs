//! Allowlisted in-memory `INFO` breadcrumbs and field normalization for `LogShip`.

use std::collections::{BTreeMap, VecDeque};

use serde_json::{Map, Value};

use super::logship::{DiagnosticLine, FieldValue, LogOrigin};
use super::time::iso;
use crate::redact::{RedactOptions, cap, redact_log_line};

/// Operational scopes vetted as safe to retain as in-memory `INFO` breadcrumbs for errors and
/// incident reports. Every other `INFO` log stays local to `main.log` so vault-relative paths,
/// folder names, property names, and third-party crate logs cannot leak user vault metadata.
pub(super) const BREADCRUMB_SCOPES: [&str; 14] = [
    "Startup",
    "Shutdown",
    "Config",
    "Migration",
    "Reachability",
    "Power",
    "Sync",
    "sync",
    "SyncSupervisor",
    "Account",
    "Updater",
    "UpdaterGuard",
    "CrashDump",
    "AutoDiagnostics",
];
pub(super) const BREADCRUMB_LIMIT: usize = 30;
pub(super) const BREADCRUMB_MS: u64 = 2 * 60 * 1000;
pub(super) const MAX_FIELD_KEY_LEN: usize = 64;

#[derive(Clone)]
pub(super) struct RawBreadcrumb {
    pub seq: u64,
    pub ts_ms: u64,
    pub scope: String,
    pub origin: LogOrigin,
    pub message: String,
    pub fields: Map<String, Value>,
}

pub(super) fn prune_breadcrumbs(breadcrumbs: &mut VecDeque<RawBreadcrumb>, now: u64) {
    while breadcrumbs.len() > BREADCRUMB_LIMIT {
        breadcrumbs.pop_front();
    }
    let cutoff = now.saturating_sub(BREADCRUMB_MS);
    while breadcrumbs.front().is_some_and(|b| b.ts_ms < cutoff) {
        breadcrumbs.pop_front();
    }
}

pub(super) fn to_field_map(fields: Map<String, Value>) -> Option<BTreeMap<String, FieldValue>> {
    (!fields.is_empty()).then(|| {
        fields
            .into_iter()
            .map(|(k, v)| (k, FieldValue::from_json(v)))
            .collect()
    })
}

fn canonical_id_key(key: &str) -> Option<&'static str> {
    match key {
        "note_id" => Some("noteId"),
        "journal_id" => Some("journalId"),
        "task_id" => Some("taskId"),
        "project_id" => Some("projectId"),
        "attachment_id" => Some("attachmentId"),
        "device_id" => Some("deviceId"),
        "vault_id" => Some("vaultId"),
        "signer_device_id" => Some("signerDeviceId"),
        "install_id" => Some("installId"),
        "session_id" => Some("sessionId"),
        "block_id" => Some("blockId"),
        "item_id" => Some("itemId"),
        _ => None,
    }
}

fn is_account_id_key(key: &str) -> bool {
    matches!(key, "user_id" | "userId" | "account_id" | "accountId")
}

/// Normalizes snake_case entity IDs so `redact_log_line`'s ID allowlist hashes them, directly
/// hashes account/user IDs, and flattens nested objects/arrays to strings so `VERBATIM` keys
/// cannot pass non-primitives through unredacted.
pub(super) fn normalize_fields_for_redaction(
    fields: &Map<String, Value>,
    opts: &RedactOptions,
) -> Map<String, Value> {
    let mut normalized = Map::with_capacity(fields.len());
    for (key, value) in fields {
        let key = cap(key, MAX_FIELD_KEY_LEN);
        if key.is_empty() || value.is_null() {
            continue;
        }
        if is_account_id_key(&key) {
            let text = match value {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            };
            let hashed = if text.is_empty() {
                String::new()
            } else {
                match opts.hash {
                    Some(hash) => cap(&hash(&text), 10),
                    None => "<id>".to_owned(),
                }
            };
            normalized.insert(key, Value::String(hashed));
            continue;
        }
        let target_key = canonical_id_key(&key).map_or(key, str::to_owned);
        let flat = match value {
            Value::Object(_) | Value::Array(_) => Value::String(value.to_string()),
            other => other.clone(),
        };
        normalized.insert(target_key, flat);
    }
    normalized
}

pub(super) fn bump_repeat_count(line: &mut DiagnosticLine) {
    let fields = line.fields.get_or_insert_with(BTreeMap::new);
    let prior = match fields.get("repeatCount") {
        Some(FieldValue::Number(n)) => *n,
        _ => 1.0,
    };
    fields.insert("repeatCount".to_owned(), FieldValue::Number(prior + 1.0));
}

pub(super) fn redact_breadcrumb(
    breadcrumb: &RawBreadcrumb,
    opts: &RedactOptions,
) -> DiagnosticLine {
    let normalized = normalize_fields_for_redaction(&breadcrumb.fields, opts);
    let redacted = redact_log_line(&breadcrumb.message, &normalized, opts);
    DiagnosticLine::new(
        iso(breadcrumb.ts_ms),
        "info".to_owned(),
        breadcrumb.scope.clone(),
        redacted.message,
        to_field_map(redacted.fields),
        breadcrumb.origin.as_str().to_owned(),
        breadcrumb.seq,
    )
}
