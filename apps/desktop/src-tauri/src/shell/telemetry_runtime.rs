//! Shell runtime telemetry: launch-kind state and post-migration timer offset, hang detection
//! events, command failure suppressed-count reporting, and vault auto-open failure tracking.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, PoisonError, RwLock};

use memry_desktop::command_failure::{FailureDetails, FailureSink, MAX_TRACKED_KEYS};
use memry_desktop::launch_timeline::LaunchPhase;
use memry_desktop::telemetry::Service;
use memry_desktop::telemetry::diagnostics::Failure as TelemetryFailure;
use memry_desktop::telemetry::events::{Metrics, to_safe_token};
use memry_desktop::telemetry::lifecycle::{self, LaunchKind};
use memry_desktop::telemetry::main_warning::Level;

static LAUNCH_KIND: RwLock<LaunchKind> = RwLock::new(LaunchKind::Routine);
static MIGRATION_LAUNCH: AtomicBool = AtomicBool::new(false);
static MIGRATION_STARTED_MS: AtomicU64 = AtomicU64::new(0);
static MIGRATION_OFFSET_MS: AtomicU64 = AtomicU64::new(0);

/// Marks that this launch ran the interactive first-launch Electron migration UI, recording the
/// elapsed boot offset when migration started so routine post-migration phase durations can
/// subtract the interactive wait time.
pub fn mark_migration_started(elapsed_ms: u64) {
    MIGRATION_LAUNCH.store(true, Ordering::SeqCst);
    MIGRATION_STARTED_MS.store(elapsed_ms, Ordering::SeqCst);
}

/// Records when the interactive migration UI finished and boot resumed.
pub fn mark_migration_finished(elapsed_ms: u64) {
    if !MIGRATION_LAUNCH.load(Ordering::SeqCst) {
        return;
    }
    let started = MIGRATION_STARTED_MS.load(Ordering::SeqCst);
    let wait_ms = elapsed_ms.saturating_sub(started);
    MIGRATION_OFFSET_MS.store(wait_ms, Ordering::SeqCst);
}

pub fn is_migration_launch() -> bool {
    MIGRATION_LAUNCH.load(Ordering::SeqCst)
}

/// Resolves `LaunchKind` through `memry_desktop::telemetry::lifecycle::launch_kind`, treating
/// any launch that ran the first-launch Electron migration as `LaunchKind::Upgrade`.
pub fn resolve_launch_kind(
    service: &Service,
    current_version: &str,
    migrated_this_launch: bool,
) -> LaunchKind {
    if migrated_this_launch {
        LaunchKind::Upgrade
    } else {
        lifecycle::launch_kind(service, current_version)
    }
}

pub fn set_launch_kind(kind: LaunchKind) {
    *LAUNCH_KIND.write().unwrap_or_else(PoisonError::into_inner) = kind;
}

pub fn launch_kind() -> LaunchKind {
    *LAUNCH_KIND.read().unwrap_or_else(PoisonError::into_inner)
}

/// Subtracts the interactive migration wait duration from post-migration startup phases so
/// routine startup latency distributions are not inflated by the migration screen.
pub fn adjusted_phase_ms(phase: LaunchPhase, raw_ms: u64) -> u64 {
    let offset = MIGRATION_OFFSET_MS.load(Ordering::SeqCst);
    if offset == 0 || matches!(phase, LaunchPhase::AppReady) {
        return raw_ms;
    }
    raw_ms.saturating_sub(offset)
}

/// `app_launch_phase_completed` with `launch_kind` and migration-adjusted duration.
pub fn emit_launch_phase(service: &Service, phase: LaunchPhase, raw_ms: u64, kind: LaunchKind) {
    let adjusted = adjusted_phase_ms(phase, raw_ms);
    let mut event = Service::event(
        "app_launch_phase_completed",
        "app",
        &to_safe_token(phase.name(), "phase"),
    );
    event.source = Some("main_process".to_owned());
    event.result = Some("success".to_owned());
    event.dimensions = Some(BTreeMap::from([(
        "launch_kind".to_owned(),
        kind.as_str().to_owned(),
    )]));
    event.metrics = Some(Metrics {
        duration_ms: Some(adjusted as f64),
        ..Metrics::default()
    });
    service.track(event);
}

/// Emits `app_hang_detected` for main-thread stalls and renderer unresponsive/recovered transitions.
pub fn emit_hang_detected(
    service: &Service,
    action: &str,
    hang_kind: &str,
    duration_ms: u64,
    retry_count: Option<u32>,
) {
    let mut event = Service::event("app_hang_detected", "app", action);
    event.source = Some(if hang_kind == "renderer_unresponsive" {
        "renderer".to_owned()
    } else {
        "main_process".to_owned()
    });
    event.result = Some(if action == "recovered" {
        "success".to_owned()
    } else {
        "failed".to_owned()
    });
    event.dimensions = Some(BTreeMap::from([(
        "hang_kind".to_owned(),
        hang_kind.to_owned(),
    )]));
    event.metrics = Some(Metrics {
        duration_ms: Some(duration_ms as f64),
        retry_count: retry_count.map(f64::from),
        ..Metrics::default()
    });
    service.track_main_event(event);
}

/// Tracks command failures suppressed by `FailureReporter`'s 60-second throttle so the next
/// reported occurrence carries `metrics.suppressedCount`.
#[derive(Default)]
pub struct SuppressedTracker {
    /// `<command>:<code>` -> number of attempts observed since the last emitted report.
    attempts_since_report: HashMap<String, u32>,
}

impl SuppressedTracker {
    /// Called on every `log_failure` attempt before `FailureReporter::report`.
    pub fn note_attempt(&mut self, command: &str, code: &str) {
        let key = format!("{command}:{code}");
        if self.attempts_since_report.len() >= MAX_TRACKED_KEYS
            && !self.attempts_since_report.contains_key(&key)
        {
            self.attempts_since_report.clear();
        }
        let entry = self.attempts_since_report.entry(key).or_insert(0);
        *entry = entry.saturating_add(1);
    }

    /// Called by [`ShellFailureSink::report`] when the throttle allowed this occurrence through.
    /// Returns how many earlier occurrences were suppressed since the previous emitted report.
    pub fn take_suppressed(&mut self, command: &str, code: &str) -> u32 {
        let key = format!("{command}:{code}");
        let attempts = self.attempts_since_report.remove(&key).unwrap_or(1);
        attempts.saturating_sub(1)
    }
}

static SUPPRESSED: LazyLock<Mutex<SuppressedTracker>> = LazyLock::new(Mutex::default);

pub fn note_command_failure_attempt(command: &str, code: &str) {
    SUPPRESSED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .note_attempt(command, code);
}

/// Shell replacement for `TelemetryFailureSink`: emits the same `app_log_recorded` warn event,
/// attaching `metrics.suppressedCount` whenever suppressed repeats accumulated during the
/// 60-second throttle window.
pub struct ShellFailureSink(pub Arc<Service>);

impl FailureSink for ShellFailureSink {
    fn report(&self, command: &str, error: FailureDetails<'_>) {
        let suppressed = SUPPRESSED
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take_suppressed(command, error.code);
        tracing::warn!(
            command,
            kind = error.kind,
            code = error.code,
            suppressedCount = suppressed,
            "command failed"
        );
        let metrics = (suppressed > 0).then(|| Metrics {
            suppressed_count: Some(f64::from(suppressed)),
            ..Metrics::default()
        });
        self.0
            .track_main_log(Level::Warn, "ipc", command, Some(error.code), None, metrics);
    }
}

static REMOTE_DOWNLOAD_TARGET: Mutex<Option<PathBuf>> = Mutex::new(None);

/// Marks `folder` as opened via `vault_download_remote` so `vault_boot` emits `vault_opened`
/// with `source = "download-remote"` instead of `"switch"`.
pub fn mark_remote_download(folder: &Path) {
    *REMOTE_DOWNLOAD_TARGET
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = Some(folder.to_path_buf());
}

pub fn clear_remote_download() {
    *REMOTE_DOWNLOAD_TARGET
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = None;
}

pub fn take_remote_download(opened_path: &str) -> bool {
    let mut target = REMOTE_DOWNLOAD_TARGET
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let matches = target
        .as_ref()
        .is_some_and(|p| p.to_string_lossy() == opened_path);
    if matches {
        *target = None;
    }
    matches
}

/// Emits both `vault_opened` (`source = "auto"`, `result = "failed"`, `save_stage = "reopen"`)
/// and `app_error_seen` (`vault/auto_open`) when startup vault restore fails.
pub fn emit_auto_open_failed(service: &Service, error: &memry_desktop::session::SessionError) {
    let safe_code = crate::commands::error::CommandError::from_core(error).code;
    let mut event = Service::event("vault_opened", "vault", "opened");
    event.source = Some("auto".to_owned());
    event.result = Some("failed".to_owned());
    event.error_code = Some(safe_code.clone());
    event.dimensions = Some(BTreeMap::from([(
        "save_stage".to_owned(),
        "reopen".to_owned(),
    )]));
    service.track_main_event(event);
    service.track_main_error(
        "vault",
        "auto_open",
        &TelemetryFailure::new(Some(&safe_code), "Automatic vault open failed"),
    );
}
