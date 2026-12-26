//! Regression tests for Epic #7981 Wave 2B shell telemetry:
//! - Vault startup auto-open & failure parity (`vault_opened`, `app_error_seen`, `download-remote`)
//! - 5-minute entity throttling and save fail -> recover tracking (`note_save_failed`/`recovered`)
//! - Migration modes (`first`/`retry`/`sign_in_retry`), post-`app_state` panic `MIGRATION_PANIC`,
//!   pre-`app_state` panic silence, and fail-closed Electron opt-out detection
//! - Launch kind & post-migration startup timer offset, crash dump correlation, hang detection,
//!   command failure `suppressedCount`, process memory sampling, and device pairing funnel.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use memry_core::api::errors::TransportError;
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_desktop::command_failure::{FailureDetails, FailureSink};
use memry_desktop::electron_import::orchestrator::{
    MigrationEvent, MigrationEventDetail, MigrationEventName, MigrationMode, MigrationValidation,
};
use memry_desktop::electron_import::progress::ProgressSink;
use memry_desktop::electron_import::secrets_import::SecretsMode;
use memry_desktop::launch_timeline::LaunchPhase;
use memry_desktop::seams::transport::NativeTransport;
use memry_desktop::services::file_text::{WorkerHandle, WorkerPaths};
use memry_desktop::session::OpenSource;
use memry_desktop::telemetry::crash::{CrashKind, CrashMarker, CrashReport};
use memry_desktop::telemetry::events::TelemetryEvent;
use memry_desktop::telemetry::lifecycle::{self, LaunchKind};
use memry_desktop::telemetry::service::{Context, Sender, Service};
use memry_desktop::telemetry::{record_memory_sample, sample_process_memory_rss_mb};
use memry_desktop::vault::consumer::VaultTier;
use memry_tauri::guards::crash_dump;
use memry_tauri::migration::electron::profile_telemetry_opted_out;
use memry_tauri::migration::status::{MigrationState, MigrationStatus};
use memry_tauri::migration::{Backend, Migration, MigrationFailure, TelemetrySink};
use memry_tauri::shell::telemetry_hooks::{
    ENTITY_THROTTLE_MS, SaveHealthTracker, Throttler, emit_note_save_failed,
    emit_note_save_recovered, track_pairing_completed, track_pairing_failed, track_pairing_started,
};
use memry_tauri::shell::telemetry_runtime::{
    ShellFailureSink, SuppressedTracker, adjusted_phase_ms, clear_remote_download,
    emit_auto_open_failed, emit_hang_detected, emit_launch_phase, mark_migration_finished,
    mark_migration_started, mark_remote_download, note_command_failure_attempt,
    resolve_launch_kind, take_remote_download,
};
use memry_tauri::shell::vault_boot;
use memry_tauri::shutdown::flush_telemetry_queues;
use tauri::Manager;
use tauri::test::{MockRuntime, mock_app};
use tauri_specta::{ErrorHandlingMode, collect_commands};

#[test]
fn a_journal_write_recovers_only_in_the_same_vault_and_day() {
    let dir = tempfile::tempdir().unwrap();
    let service = test_service(dir.path());
    let open = || {
        let commands = tauri_specta::Builder::<MockRuntime>::new()
            .error_handling(ErrorHandlingMode::Throw)
            .commands(collect_commands![
                memry_tauri::commands::journal::journal_update_entry::<MockRuntime>
            ]);
        let app = crate::support::Mocked::open(&[], commands);
        app.webview.manage(service.clone());
        app
    };
    let first = open();
    let second = open();
    let write = |app: &crate::support::Mocked, date: &str| {
        app.invoke(
            "journal_update_entry",
            serde_json::json!({"input":{"date":date,"content":"Synthetic"}}),
        )
    };
    let blocked = first.vault.join("journal/2025-03-10.md");
    std::fs::create_dir_all(&blocked).unwrap();
    write(&first, "2025-03-10").unwrap_err();
    std::fs::remove_dir(&blocked).unwrap();
    write(&first, "2025-03-11").unwrap();
    write(&second, "2025-03-10").unwrap();
    let count = |name: &str| service.queued().iter().filter(|e| e.name == name).count();
    assert_eq!(count("note_save_failed"), 1);
    assert_eq!(count("note_save_recovered"), 0);
    write(&first, "2025-03-10").unwrap();
    assert_eq!(count("note_save_recovered"), 1);
    assert!(
        !serde_json::to_string(&service.queued())
            .unwrap()
            .contains("2025-03-10")
    );
}

fn test_service(dir: &Path) -> Arc<Service> {
    let context = Context {
        install_id: "00000000-0000-4000-8000-000000000001".to_owned(),
        session_id: "00000000-0000-4000-8000-000000000002".to_owned(),
        app_version: "2.0.0".to_owned(),
        build_channel: "development".to_owned(),
        platform: "darwin".to_owned(),
        arch: "aarch64".to_owned(),
        locale: "en".to_owned(),
        timezone_offset_minutes: 0,
    };
    let sender = Sender::new(
        "http://127.0.0.1:9/v1/telemetry",
        NativeTransport::loopback(),
    );
    Arc::new(Service::start(dir, context, sender, true))
}

#[derive(Default)]
struct RecordingSink {
    events: Mutex<Vec<TelemetryEvent>>,
}

impl TelemetrySink for RecordingSink {
    fn record(&self, event: TelemetryEvent) {
        self.events.lock().unwrap().push(event);
    }
}

fn wait_for_state(migration: &Migration, want: MigrationState) -> MigrationStatus {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let status = migration.status();
        if status.state == want {
            return status;
        }
        assert!(
            Instant::now() < deadline,
            "timed out waiting for {want:?}, got {:?}",
            status.state
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn vault_boot_auto_open_and_failure_telemetry() {
    assert_eq!(vault_boot::source_name(OpenSource::Startup), Some("auto"));
    assert_eq!(vault_boot::source_name(OpenSource::Switch), Some("switch"));
    assert_eq!(vault_boot::source_name(OpenSource::Create), Some("create"));

    let dir = tempfile::tempdir().unwrap();
    let service = test_service(dir.path());
    emit_auto_open_failed(
        &service,
        &memry_desktop::session::SessionError::Corrupt {
            path: "/Volumes/CanaryVault7981/data.db".into(),
        },
    );
    let queued = service.queued();
    assert_eq!(queued.len(), 2);
    assert_eq!(queued[0].name, "vault_opened");
    assert_eq!(queued[0].source.as_deref(), Some("auto"));
    assert_eq!(queued[0].result.as_deref(), Some("failed"));
    assert_eq!(queued[0].error_code.as_deref(), Some("storage_corrupt"));
    assert_eq!(
        queued[0]
            .dimensions
            .as_ref()
            .and_then(|d| d.get("save_stage"))
            .map(String::as_str),
        Some("reopen")
    );
    assert_eq!(queued[1].name, "app_error_seen");
    assert_eq!(queued[1].surface, "app");
    assert_eq!(queued[1].source.as_deref(), Some("vault"));
    assert_eq!(queued[1].action, "auto_open");
    assert!(
        !serde_json::to_string(&queued)
            .unwrap()
            .contains("CanaryVault7981")
    );
    assert_eq!(
        queued[1].error.as_ref().unwrap().message.as_deref(),
        Some("Automatic vault open failed")
    );

    let target = PathBuf::from("/tmp/memry-remote-vault");
    mark_remote_download(&target);
    assert!(!take_remote_download("/tmp/other-vault"));
    assert!(take_remote_download("/tmp/memry-remote-vault"));
    assert!(!take_remote_download("/tmp/memry-remote-vault"));
    mark_remote_download(&target);
    clear_remote_download();
    assert!(!take_remote_download("/tmp/memry-remote-vault"));
}

#[test]
fn throttler_and_save_health_tracker() {
    let mut throttler = Throttler::default();
    assert!(throttler.should_emit("note_updated:n1", 1_000, ENTITY_THROTTLE_MS));
    assert!(!throttler.should_emit("note_updated:n1", 1_000 + 60_000, ENTITY_THROTTLE_MS));
    assert!(throttler.should_emit("note_updated:n2", 1_000 + 60_000, ENTITY_THROTTLE_MS));
    assert!(throttler.should_emit(
        "note_updated:n1",
        1_000 + ENTITY_THROTTLE_MS,
        ENTITY_THROTTLE_MS
    ));

    let mut health = SaveHealthTracker::default();
    assert_eq!(health.mark_succeeded("n1", "ipc_update"), None);
    let episode = health.mark_failed("n1", "ipc_update");
    assert_eq!(health.mark_succeeded("n1", "ipc_update"), Some(episode));
    assert_eq!(health.mark_succeeded("n1", "ipc_update"), None);

    let dir = tempfile::tempdir().unwrap();
    let service = test_service(dir.path());
    emit_note_save_failed(
        &service,
        "notes",
        "ipc_update",
        "pending_local",
        "note_write_failed",
        episode,
    );
    emit_note_save_recovered(&service, "notes", "ipc_update", 14.5, episode);
    let queued = service.queued();
    assert_eq!(queued.len(), 2);
    assert_eq!(queued[0].name, "note_save_failed");
    assert_eq!(queued[0].error_code.as_deref(), Some("note_write_failed"));
    assert_eq!(
        queued[0]
            .dimensions
            .as_ref()
            .and_then(|d| d.get("recovery_state"))
            .map(String::as_str),
        Some("pending_local")
    );
    assert_eq!(queued[1].name, "note_save_recovered");
    assert_eq!(
        queued[1]
            .dimensions
            .as_ref()
            .and_then(|d| d.get("recovery_state"))
            .map(String::as_str),
        Some("recovered_after_retry")
    );
    assert_eq!(
        queued[1].metrics.as_ref().and_then(|m| m.duration_ms),
        Some(14.5)
    );
}

struct PanicBackend {
    emit_started_before_panic: bool,
}

impl Backend for PanicBackend {
    fn needed(&self) -> bool {
        true
    }

    fn run(
        &self,
        _mode: SecretsMode,
        _progress: &dyn ProgressSink,
        telemetry: &dyn TelemetrySink,
    ) -> Result<(), MigrationFailure> {
        if self.emit_started_before_panic {
            telemetry.record(Service::event("migration_started", "app", "started"));
        }
        panic!("simulated migration crash");
    }

    fn backup(&self) -> PathBuf {
        PathBuf::new()
    }

    fn take_change_notice(&self) -> Option<PathBuf> {
        None
    }
}

#[test]
fn migration_panic_emits_failed_only_after_app_state_started() {
    // Post-app_state panic: `migration_started` already fired -> must emit `migration_failed`
    // with `MIGRATION_PANIC` and `migration_mode = "first"`.
    let dir = tempfile::tempdir().unwrap();
    let sink = Arc::new(RecordingSink::default());
    let migration = Arc::new(Migration::new(
        Arc::new(PanicBackend {
            emit_started_before_panic: true,
        }),
        "en",
        dir.path(),
        sink.clone(),
        None,
        Box::new(|| {}),
    ));
    migration.start();
    wait_for_state(&migration, MigrationState::Failed);
    let events = sink.events.lock().unwrap().clone();
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].name, "migration_started");
    assert_eq!(
        events[0]
            .dimensions
            .as_ref()
            .and_then(|d| d.get("migration_mode"))
            .map(String::as_str),
        Some("first")
    );
    assert_eq!(events[1].name, "migration_failed");
    assert_eq!(events[1].error_code.as_deref(), Some("MIGRATION_PANIC"));
    assert_eq!(
        events[1]
            .dimensions
            .as_ref()
            .and_then(|d| d.get("migration_mode"))
            .map(String::as_str),
        Some("first")
    );

    // Pre-app_state panic: `migration_started` has NOT fired -> must emit NOTHING.
    let dir_pre = tempfile::tempdir().unwrap();
    let sink_pre = Arc::new(RecordingSink::default());
    let migration_pre = Arc::new(Migration::new(
        Arc::new(PanicBackend {
            emit_started_before_panic: false,
        }),
        "en",
        dir_pre.path(),
        sink_pre.clone(),
        None,
        Box::new(|| {}),
    ));
    migration_pre.start();
    wait_for_state(&migration_pre, MigrationState::Failed);
    assert!(sink_pre.events.lock().unwrap().is_empty());
}

struct ModeBackend {
    runs: AtomicU32,
}

impl Backend for ModeBackend {
    fn needed(&self) -> bool {
        true
    }

    fn run(
        &self,
        mode: SecretsMode,
        _progress: &dyn ProgressSink,
        telemetry: &dyn TelemetrySink,
    ) -> Result<(), MigrationFailure> {
        let run = self.runs.fetch_add(1, Ordering::SeqCst);
        telemetry.record(Service::event("migration_started", "app", "started"));
        if run < 2 {
            let mut failed = Service::event("migration_failed", "app", "failed");
            failed.result = Some("failed".to_owned());
            failed.error_code = Some("secrets:unreadable".to_owned());
            telemetry.record(failed);
            return Err(MigrationFailure {
                check: "secrets:unreadable".to_owned(),
                details: "denied".to_owned(),
                day_files: Vec::new(),
            });
        }
        assert_eq!(mode, SecretsMode::SignInAgain);
        let mut completed = Service::event("migration_completed", "app", "completed");
        completed.result = Some("success".to_owned());
        telemetry.record(completed);
        Ok(())
    }

    fn backup(&self) -> PathBuf {
        PathBuf::new()
    }

    fn take_change_notice(&self) -> Option<PathBuf> {
        None
    }
}

#[test]
fn migration_modes_track_first_retry_and_sign_in_retry() {
    let dir = tempfile::tempdir().unwrap();
    let sink = Arc::new(RecordingSink::default());
    let migration = Arc::new(Migration::new(
        Arc::new(ModeBackend {
            runs: AtomicU32::new(0),
        }),
        "en",
        dir.path(),
        sink.clone(),
        None,
        Box::new(|| {}),
    ));
    migration.start();
    wait_for_state(&migration, MigrationState::Failed);
    assert!(migration.start());
    wait_for_state(&migration, MigrationState::Failed);
    assert!(migration.sign_in_again());
    wait_for_state(&migration, MigrationState::Done);

    let events = sink.events.lock().unwrap().clone();
    let modes: Vec<(&str, Option<&str>)> = events
        .iter()
        .map(|e| {
            (
                e.name.as_str(),
                e.dimensions
                    .as_ref()
                    .and_then(|d| d.get("migration_mode"))
                    .map(String::as_str),
            )
        })
        .collect();
    assert_eq!(
        modes,
        vec![
            ("migration_started", Some("first")),
            ("migration_failed", Some("first")),
            ("migration_started", Some("retry")),
            ("migration_failed", Some("retry")),
            ("migration_started", Some("sign_in_retry")),
            ("migration_completed", Some("sign_in_retry")),
        ]
    );
    let last = events.last().unwrap();
    assert_eq!(
        last.dimensions
            .as_ref()
            .and_then(|d| d.get("migration_validation"))
            .map(String::as_str),
        Some("sign_in_again")
    );
}

#[test]
fn electron_profile_opt_out_is_fail_closed() {
    let dir = tempfile::tempdir().unwrap();
    assert!(!profile_telemetry_opted_out(dir.path()));

    let path = dir.path().join(memry_desktop::telemetry::config::FILE_NAME);
    fs::write(&path, r#"{"enabled": true}"#).unwrap();
    assert!(!profile_telemetry_opted_out(dir.path()));

    fs::write(&path, r#"{"enabled": false}"#).unwrap();
    assert!(profile_telemetry_opted_out(dir.path()));

    fs::write(&path, r#"{"enabled": "false"}"#).unwrap();
    assert!(profile_telemetry_opted_out(dir.path()));

    fs::write(&path, r#"{"enabled": 0}"#).unwrap();
    assert!(profile_telemetry_opted_out(dir.path()));

    fs::write(&path, "{not valid json").unwrap();
    assert!(profile_telemetry_opted_out(dir.path()));
}

#[test]
fn launch_crash_hang_suppressed_and_memory_runtime_telemetry() {
    let kind_dir = tempfile::tempdir().unwrap();
    let kind_service = test_service(kind_dir.path());
    assert_eq!(
        resolve_launch_kind(&kind_service, "2.0.0", false),
        LaunchKind::FreshInstall
    );
    kind_service.config().set_last_run_version("1.9.0");
    assert_eq!(
        resolve_launch_kind(&kind_service, "2.0.0", false),
        LaunchKind::Upgrade
    );
    kind_service.config().set_last_run_version("2.0.0");
    assert_eq!(
        resolve_launch_kind(&kind_service, "2.0.0", true),
        LaunchKind::Upgrade
    );
    assert_eq!(
        resolve_launch_kind(&kind_service, "2.0.0", false),
        LaunchKind::Routine
    );

    mark_migration_started(100);
    mark_migration_finished(5_100);
    assert_eq!(adjusted_phase_ms(LaunchPhase::AppReady, 50), 50);
    assert_eq!(adjusted_phase_ms(LaunchPhase::VaultOpenReady, 5_350), 350);

    let dir = tempfile::tempdir().unwrap();
    let service = test_service(dir.path());
    lifecycle::app_started_with_kind(&service, LaunchKind::Upgrade);
    emit_launch_phase(
        &service,
        LaunchPhase::VaultOpenReady,
        5_350,
        LaunchKind::Upgrade,
    );
    // Reset migration offset so sibling tests in the integration binary see zero offset.
    mark_migration_started(0);
    mark_migration_finished(0);
    lifecycle::crashed(
        &service,
        &CrashReport {
            error_code: "CONFIRMED_CRASH_DUMP".to_owned(),
            message: "previous run did not exit [dump=present]".to_owned(),
            duration_ms: None,
            prior_app_version: Some("1.9.0".to_owned()),
            crash_kind: CrashKind::ConfirmedDump,
        },
    );
    emit_hang_detected(&service, "stalled", "main_thread_stall", 3_500, Some(2));
    emit_hang_detected(&service, "recovered", "renderer_unresponsive", 11_000, None);
    let sampled = record_memory_sample(&service);

    let queued = service.queued();
    assert_eq!(queued[0].name, "app_started");
    assert_eq!(
        queued[0]
            .dimensions
            .as_ref()
            .and_then(|d| d.get("launch_kind"))
            .map(String::as_str),
        Some("upgrade")
    );
    assert_eq!(queued[1].name, "app_launch_phase_completed");
    assert_eq!(
        queued[1].metrics.as_ref().and_then(|m| m.duration_ms),
        Some(350.0)
    );
    assert_eq!(queued[2].name, "app_crashed");
    assert_eq!(
        queued[2]
            .dimensions
            .as_ref()
            .and_then(|d| d.get("crash_kind"))
            .map(String::as_str),
        Some("confirmed_dump")
    );
    assert_eq!(
        queued[2]
            .dimensions
            .as_ref()
            .and_then(|d| d.get("prior_app_version"))
            .map(String::as_str),
        Some("1.9.0")
    );
    assert_eq!(queued[3].name, "app_hang_detected");
    assert_eq!(queued[3].action, "stalled");
    assert_eq!(queued[3].result.as_deref(), Some("failed"));
    assert_eq!(queued[4].name, "app_hang_detected");
    assert_eq!(queued[4].action, "recovered");
    assert_eq!(queued[4].result.as_deref(), Some("success"));

    if let Some(mb) = sample_process_memory_rss_mb() {
        assert!(mb > 0.0);
        assert!(sampled.is_some());
        assert_eq!(queued[5].name, "app_memory_sampled");
        assert!(
            queued[5]
                .metrics
                .as_ref()
                .and_then(|m| m.memory_rss_mb)
                .is_some_and(|v| v > 0.0)
        );
    }

    // Fresh minidump detection + CrashMarker correlation
    let dumps_dir = dir.path().join("crash-dumps");
    assert!(!crash_dump::has_fresh_dump(dir.path(), Some(0)));
    fs::create_dir_all(&dumps_dir).unwrap();
    fs::write(dumps_dir.join("incomplete.dmp.part"), b"partial").unwrap();
    assert!(!crash_dump::has_fresh_dump(dir.path(), Some(0)));
    let before_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    fs::write(dumps_dir.join("real.dmp"), b"MDMP").unwrap();
    let fresh = crash_dump::has_fresh_dump(dir.path(), Some(before_ms.saturating_sub(2_000)));
    assert!(fresh);
    assert!(!crash_dump::has_fresh_dump(
        dir.path(),
        Some(before_ms.saturating_add(60_000))
    ));
    let mut prior = CrashMarker::new(dir.path(), "prior-session", "1.9.0");
    prior.install();
    drop(prior);
    let detected = CrashMarker::new(dir.path(), "next-session", "2.0.0")
        .check_previous_crash_with_dump(fresh)
        .expect("crash report with correlated dump");
    assert_eq!(detected.crash_kind, CrashKind::ConfirmedDump);
    assert_eq!(detected.error_code, "CONFIRMED_CRASH_DUMP");
    assert_eq!(detected.prior_app_version.as_deref(), Some("1.9.0"));

    // Suppressed count tracking & ShellFailureSink
    let mut tracker = SuppressedTracker::default();
    tracker.note_attempt("sync_trigger", "sync_failed");
    assert_eq!(tracker.take_suppressed("sync_trigger", "sync_failed"), 0);
    for _ in 0..4 {
        tracker.note_attempt("sync_trigger", "sync_failed");
    }
    assert_eq!(tracker.take_suppressed("sync_trigger", "sync_failed"), 3);

    let sink_dir = tempfile::tempdir().unwrap();
    let sink_service = test_service(sink_dir.path());
    let sink = ShellFailureSink(sink_service.clone());
    for _ in 0..3 {
        note_command_failure_attempt("vault_select", "vault_corrupt");
    }
    sink.report(
        "vault_select",
        FailureDetails {
            kind: "storage",
            code: "vault_corrupt",
            message: "bad vault",
        },
    );
    let logged = sink_service.queued();
    assert_eq!(logged.len(), 1);
    assert_eq!(logged[0].name, "app_log_recorded");
    assert_eq!(
        logged[0].metrics.as_ref().and_then(|m| m.suppressed_count),
        Some(2.0)
    );
}

#[test]
fn device_pairing_funnel_emits_started_completed_and_failed() {
    let dir = tempfile::tempdir().unwrap();
    let service = test_service(dir.path());
    let app = mock_app();
    app.manage(service.clone());

    track_pairing_started(app.handle(), "sess-1", "initiate");
    track_pairing_completed(app.handle(), "sess-1", "complete");
    track_pairing_failed(app.handle(), Some("sess-2"), "approve", "pairing_rejected");

    let queued = service.queued();
    assert_eq!(queued.len(), 3);
    assert_eq!(queued[0].name, "device_pairing_started");
    assert_eq!(
        queued[0]
            .dimensions
            .as_ref()
            .and_then(|d| d.get("pairing_step"))
            .map(String::as_str),
        Some("initiate")
    );
    assert_eq!(queued[1].name, "device_pairing_completed");
    assert_eq!(queued[1].result.as_deref(), Some("success"));
    assert!(
        queued[1]
            .metrics
            .as_ref()
            .and_then(|m| m.duration_ms)
            .is_some()
    );
    assert_eq!(queued[2].name, "device_pairing_failed");
    assert_eq!(queued[2].error_code.as_deref(), Some("pairing_rejected"));
    assert_eq!(
        queued[2]
            .dimensions
            .as_ref()
            .and_then(|d| d.get("pairing_step"))
            .map(String::as_str),
        Some("approve")
    );
}

#[derive(Default)]
struct CountingTransport {
    batches: Mutex<Vec<serde_json::Value>>,
}

#[async_trait]
impl Transport for CountingTransport {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let body: serde_json::Value =
            serde_json::from_slice(request.body.as_deref().unwrap_or_default())
                .expect("valid json batch");
        self.batches.lock().unwrap().push(body);
        Ok(HttpResponse {
            status: 202,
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

#[test]
fn shutdown_flush_drains_multiple_batches_with_tauri_runtime() {
    let dir = tempfile::tempdir().unwrap();
    let transport = Arc::new(CountingTransport::default());
    let context = Context {
        install_id: "00000000-0000-4000-8000-000000000001".to_owned(),
        session_id: "00000000-0000-4000-8000-000000000002".to_owned(),
        app_version: "2.0.0".to_owned(),
        build_channel: "production".to_owned(),
        platform: "darwin".to_owned(),
        arch: "arm64".to_owned(),
        locale: "en".to_owned(),
        timezone_offset_minutes: 0,
    };
    let service = Service::start(
        dir.path(),
        context,
        Sender::new("http://127.0.0.1:9/telemetry/batch", transport.clone()),
        true,
    );
    for _ in 0..115 {
        service.track(Service::event("app_backgrounded", "app", "backgrounded"));
    }
    assert_eq!(service.queue_depth(), 115);

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap();
    let drained = rt.block_on(flush_telemetry_queues(
        &service,
        None,
        Duration::from_secs(5),
    ));
    assert!(drained);
    assert_eq!(service.queue_depth(), 0);
    let batches = transport.batches.lock().unwrap();
    assert_eq!(batches.len(), 3, "115 events drain in 3 bounded batches");
    for batch in batches.iter() {
        assert_eq!(batch["runtime"], "tauri");
    }
}

struct DetailedKernelBackend;

impl Backend for DetailedKernelBackend {
    fn needed(&self) -> bool {
        true
    }

    fn run(
        &self,
        _mode: SecretsMode,
        _progress: &dyn ProgressSink,
        telemetry: &dyn TelemetrySink,
    ) -> Result<(), MigrationFailure> {
        let started = MigrationEventDetail {
            event: MigrationEvent {
                name: MigrationEventName::Started,
                duration_ms: 0,
                item_count: 2,
                queue_count: 1,
                error_code: None,
            },
            mode: MigrationMode::Retry,
            validation: None,
            retry_count: 1,
        };
        telemetry.record(started.to_telemetry_event());
        let completed = MigrationEventDetail {
            event: MigrationEvent {
                name: MigrationEventName::Completed,
                duration_ms: 420,
                item_count: 2,
                queue_count: 1,
                error_code: None,
            },
            mode: MigrationMode::Retry,
            validation: Some(MigrationValidation::KeptVaults),
            retry_count: 1,
        };
        telemetry.record(completed.to_telemetry_event());
        Ok(())
    }

    fn backup(&self) -> PathBuf {
        PathBuf::new()
    }

    fn take_change_notice(&self) -> Option<PathBuf> {
        None
    }
}

#[test]
fn kernel_migration_detail_and_tier_worker_telemetry_hooks_wire_cleanly() {
    let dir = tempfile::tempdir().unwrap();
    let sink = Arc::new(RecordingSink::default());
    let migration = Arc::new(Migration::new(
        Arc::new(DetailedKernelBackend),
        "en",
        dir.path(),
        sink.clone(),
        None,
        Box::new(|| {}),
    ));
    migration.start();
    wait_for_state(&migration, MigrationState::Done);
    let events = sink.events.lock().unwrap().clone();
    assert_eq!(events.len(), 2);
    // Kernel detail dimensions (`retry`, `kept_vaults`) must not be overwritten by RunTelemetry.
    let completed_dims = events[1].dimensions.as_ref().expect("dims");
    assert_eq!(completed_dims["migration_mode"], "retry");
    assert_eq!(completed_dims["migration_validation"], "kept_vaults");
    assert_eq!(
        events[1].metrics.as_ref().and_then(|m| m.retry_count),
        Some(1.0)
    );

    // VaultTier::set_telemetry and WorkerHandle::with_telemetry accept live telemetry handles.
    let service = test_service(dir.path());
    let store: Arc<dyn memry_core::seams::secure_store::SecureStore> =
        Arc::new(crate::support::MemoryStore::default());
    let tier = VaultTier::new(store);
    tier.set_telemetry(Some(service.clone()));
    tier.set_telemetry(None);

    let worker =
        WorkerHandle::with_telemetry(WorkerPaths::new(dir.path(), dir.path()), move || {
            Some(service.clone())
        });
    worker.stop();
}
