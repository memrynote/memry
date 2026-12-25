//! Shell runtime telemetry: launch-kind classification and post-migration timer offset,
//! confirmed crash-dump correlation, hang detection events, command failure suppressed-count
//! reporting, and periodic process RSS sampling.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, PoisonError, RwLock};

use memry_desktop::command_failure::{FailureDetails, FailureSink, MAX_TRACKED_KEYS};
use memry_desktop::launch_timeline::LaunchPhase;
use memry_desktop::telemetry::Service;
use memry_desktop::telemetry::crash::CrashReport;
use memry_desktop::telemetry::diagnostics::Failure as TelemetryFailure;
use memry_desktop::telemetry::events::{ErrorDetail, Metrics, to_safe_token};
use memry_desktop::telemetry::main_warning::Level;

static LAUNCH_KIND: RwLock<&'static str> = RwLock::new("routine");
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

/// Determines `launch_kind` (`fresh_install` | `upgrade` | `routine`) from whether migration
/// ran on this launch and the previously stored `lastRunVersion`.
pub fn classify_launch_kind(
    migrated_this_launch: bool,
    last_run_version: Option<&str>,
    current_version: &str,
) -> &'static str {
    if migrated_this_launch {
        return "upgrade";
    }
    match last_run_version {
        None => "fresh_install",
        Some(prev) if prev != current_version => "upgrade",
        Some(_) => "routine",
    }
}

pub fn set_launch_kind(kind: &'static str) {
    *LAUNCH_KIND.write().unwrap_or_else(PoisonError::into_inner) = kind;
}

pub fn launch_kind() -> &'static str {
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

/// `app_started` with the `launch_kind` dimension (`fresh_install` | `upgrade` | `routine`).
pub fn emit_app_started(service: &Service, kind: &str) {
    let mut event = Service::event("app_started", "app", "started");
    event.result = Some("success".to_owned());
    event.dimensions = Some(BTreeMap::from([(
        "launch_kind".to_owned(),
        kind.to_owned(),
    )]));
    service.track(event);
}

/// `app_launch_phase_completed` with `launch_kind` and migration-adjusted duration.
pub fn emit_launch_phase(service: &Service, phase: LaunchPhase, raw_ms: u64, kind: &str) {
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
        kind.to_owned(),
    )]));
    event.metrics = Some(Metrics {
        duration_ms: Some(adjusted as f64),
        ..Metrics::default()
    });
    service.track(event);
}

/// Maps a crash report + native minidump correlation to the `crash_kind` dimension enum.
pub fn crash_kind_for(report: &CrashReport, confirmed_dump: bool) -> &'static str {
    if confirmed_dump {
        "confirmed_dump"
    } else if report.error_code.starts_with("SHUTDOWN_TIMEOUT") {
        "shutdown_timeout"
    } else if report.error_code == "SHUTDOWN_CLEANUP_FAILED" {
        "shutdown_cleanup_failed"
    } else {
        "unclean_shutdown"
    }
}

/// `app_crashed` with both `crash_kind` and `prior_app_version` (supported under max-4 dims).
pub fn emit_app_crashed(service: &Service, report: &CrashReport, confirmed_dump: bool) {
    let mut event = Service::event("app_crashed", "app", "unclean_shutdown");
    event.source = Some("main_process".to_owned());
    event.result = Some("failed".to_owned());
    event.error_code = Some(report.error_code.clone());
    event.error = Some(ErrorDetail {
        message: Some(report.message.clone()),
        ..Default::default()
    });
    event.metrics = report.duration_ms.map(|ms| Metrics {
        duration_ms: Some(ms as f64),
        ..Metrics::default()
    });
    let mut dims = BTreeMap::from([(
        "crash_kind".to_owned(),
        crash_kind_for(report, confirmed_dump).to_owned(),
    )]);
    if let Some(version) = &report.prior_app_version {
        dims.insert("prior_app_version".to_owned(), version.clone());
    }
    event.dimensions = Some(dims);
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
            "command failed: {}",
            error.message
        );
        let metrics = (suppressed > 0).then(|| Metrics {
            suppressed_count: Some(f64::from(suppressed)),
            ..Metrics::default()
        });
        self.0
            .track_main_log(Level::Warn, "ipc", command, Some(error.code), None, metrics);
    }
}

/// Samples current main-process resident memory in MiB (rounded to 0.1 MiB) using OS APIs with
/// zero extra crate dependencies. Returns `None` on unsupported platforms or OS errors.
pub fn sample_process_memory_rss_mb() -> Option<f64> {
    let bytes = sample_rss_bytes()?;
    let mb = (bytes as f64) / (1024.0 * 1024.0);
    Some((mb * 10.0).round() / 10.0)
}

#[cfg(target_os = "macos")]
fn sample_rss_bytes() -> Option<u64> {
    #[repr(C)]
    #[derive(Default)]
    struct RusageInfoV0 {
        ri_uuid: [u8; 16],
        ri_user_time: u64,
        ri_system_time: u64,
        ri_pkg_idle_wkups: u64,
        ri_interrupt_wkups: u64,
        ri_pageins: u64,
        ri_wired_size: u64,
        ri_resident_size: u64,
        ri_phys_footprint: u64,
        ri_proc_start_abstime: u64,
        ri_proc_exit_abstime: u64,
    }
    unsafe extern "C" {
        fn proc_pid_rusage(pid: i32, flavor: i32, buffer: *mut std::ffi::c_void) -> i32;
    }
    let mut info = RusageInfoV0::default();
    let pid = i32::try_from(std::process::id()).ok()?;
    // SAFETY: `info` matches macOS `<sys/resource.h>` `rusage_info_v0` (flavor 0).
    let rc = unsafe { proc_pid_rusage(pid, 0, (&raw mut info).cast()) };
    if rc != 0 {
        return None;
    }
    let bytes = if info.ri_phys_footprint > 0 {
        info.ri_phys_footprint
    } else {
        info.ri_resident_size
    };
    (bytes > 0).then_some(bytes)
}

#[cfg(target_os = "linux")]
fn sample_rss_bytes() -> Option<u64> {
    let statm = std::fs::read_to_string("/proc/self/statm").ok()?;
    let resident_pages: u64 = statm.split_whitespace().nth(1)?.parse().ok()?;
    // SAFETY: plain POSIX sysconf query.
    let page_size = unsafe { libc::sysconf(libc::_SC_PAGESIZE) };
    let page_size = u64::try_from(page_size).ok()?;
    let bytes = resident_pages.saturating_mul(page_size);
    (bytes > 0).then_some(bytes)
}

#[cfg(windows)]
fn sample_rss_bytes() -> Option<u64> {
    #[repr(C)]
    #[derive(Default)]
    struct ProcessMemoryCounters {
        cb: u32,
        page_fault_count: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
    }
    unsafe extern "system" {
        fn GetCurrentProcess() -> *mut std::ffi::c_void;
        fn K32GetProcessMemoryInfo(
            process: *mut std::ffi::c_void,
            counters: *mut ProcessMemoryCounters,
            cb: u32,
        ) -> i32;
    }
    let mut counters = ProcessMemoryCounters {
        cb: u32::try_from(std::mem::size_of::<ProcessMemoryCounters>()).ok()?,
        ..Default::default()
    };
    // SAFETY: valid struct size and current-process pseudo-handle.
    let ok =
        unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &raw mut counters, counters.cb) };
    (ok != 0 && counters.working_set_size > 0).then_some(counters.working_set_size as u64)
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn sample_rss_bytes() -> Option<u64> {
    None
}

/// Emits `app_memory_sampled` with the current main-process RSS in MiB.
pub fn emit_memory_sampled(service: &Service) {
    let Some(mb) = sample_process_memory_rss_mb() else {
        return;
    };
    let mut event = Service::event("app_memory_sampled", "app", "sampled");
    event.source = Some("main_process".to_owned());
    event.result = Some("success".to_owned());
    event.metrics = Some(Metrics {
        memory_rss_mb: Some(mb),
        ..Metrics::default()
    });
    service.track_main_event(event);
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
pub fn emit_auto_open_failed(service: &Service, error_code: &str, message: &str) {
    let safe_code = to_safe_token(error_code, "vault_open_failed");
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
        &TelemetryFailure::new(Some(&safe_code), message),
    );
}
