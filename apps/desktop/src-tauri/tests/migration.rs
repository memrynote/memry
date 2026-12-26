//! The window gate of the first-launch migration commands (`registry::window_gate`), through
//! the IPC a page calls: the `preboot` window reaches the four commands of its migration view
//! and nothing else, the `startup-error` window reaches no command, and no other window reaches
//! the four.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use memry_desktop::electron_import::progress::ProgressSink;
use memry_desktop::electron_import::secrets_import::SecretsMode;
use memry_desktop::paths::AppPaths;
use memry_desktop::telemetry::events::TelemetryEvent;
use memry_tauri::instance::window_to_raise;
use memry_tauri::migration::status::{MigrationState, MigrationStatus};
use memry_tauri::migration::{Backend, Migration, MigrationFailure, TelemetrySink};
use memry_tauri::registry::{PREBOOT_COMMANDS, app_all_permission, window_allows, window_gate};
use serde_json::Value;
use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponseBody};
use tauri::test::{
    INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets,
};
use tauri::webview::InvokeRequest;
use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_specta::{ErrorHandlingMode, collect_commands};

#[cfg(windows)]
const LOCAL_ORIGIN: &str = "http://tauri.localhost";
#[cfg(not(windows))]
const LOCAL_ORIGIN: &str = "tauri://localhost";

const ALL_COMMANDS: [&str; 5] = [
    "migration_status",
    "migration_retry",
    "migration_sign_in_again",
    "migration_open_report",
    "migration_localstorage_applied",
];

/// Fails its first run with `check` and passes every later one, and keeps each run's mode.
struct FailOnce {
    check: &'static str,
    runs: AtomicU32,
    modes: Mutex<Vec<SecretsMode>>,
}

impl Backend for FailOnce {
    fn needed(&self) -> bool {
        true
    }

    fn run(
        &self,
        mode: SecretsMode,
        _progress: &dyn ProgressSink,
        _telemetry: &dyn TelemetrySink,
    ) -> Result<(), MigrationFailure> {
        self.modes.lock().unwrap().push(mode);
        if self.runs.fetch_add(1, Ordering::SeqCst) == 0 {
            return Err(MigrationFailure {
                check: self.check.to_owned(),
                details: "need 3 GB".to_owned(),
                day_files: Vec::new(),
            });
        }
        Ok(())
    }

    fn backup(&self) -> PathBuf {
        PathBuf::new()
    }

    fn take_change_notice(&self) -> Option<PathBuf> {
        None
    }
}

struct NoTelemetry;

impl TelemetrySink for NoTelemetry {
    fn record(&self, _event: TelemetryEvent) {}
}

struct Fixture {
    _dir: tempfile::TempDir,
    migration: Arc<Migration>,
    backend: Arc<FailOnce>,
    main: WebviewWindow<MockRuntime>,
    preboot: WebviewWindow<MockRuntime>,
    startup_error: WebviewWindow<MockRuntime>,
}

/// A mock app whose migration has failed once on `disk-space`, with the three windows.
fn fixture() -> Fixture {
    fixture_failing("disk-space")
}

fn fixture_failing(check: &'static str) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let typed = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::migration::migration_status::<MockRuntime>,
            memry_tauri::commands::migration::migration_retry::<MockRuntime>,
            memry_tauri::commands::migration::migration_sign_in_again::<MockRuntime>,
            memry_tauri::commands::migration::migration_open_report::<MockRuntime>,
            memry_tauri::commands::migration::migration_localstorage_applied::<MockRuntime>,
        ]);
    let app = mock_builder()
        .invoke_handler(window_gate(typed.invoke_handler()))
        .build(mock_context(noop_assets()))
        .unwrap();
    let backend = Arc::new(FailOnce {
        check,
        runs: AtomicU32::new(0),
        modes: Mutex::new(Vec::new()),
    });
    let migration = Arc::new(Migration::new(
        backend.clone(),
        "en",
        dir.path(),
        Arc::new(NoTelemetry),
        None,
        Box::new(|| {}),
    ));
    app.manage(migration.clone());
    app.manage(AppPaths {
        data_dir: dir.path().to_path_buf(),
        log_dir: dir.path().to_path_buf(),
    });
    assert!(migration.start());
    wait_for(&migration, MigrationState::Failed);
    let window = |label| {
        WebviewWindowBuilder::new(&app, label, WebviewUrl::default())
            .build()
            .unwrap()
    };
    let (main, preboot, startup_error) =
        (window("main"), window("preboot"), window("startup-error"));
    std::mem::forget(app);
    Fixture {
        _dir: dir,
        migration,
        backend,
        main,
        preboot,
        startup_error,
    }
}

fn wait_for(migration: &Migration, state: MigrationState) {
    let deadline = Instant::now() + Duration::from_secs(25);
    while migration.status().state != state {
        assert!(Instant::now() < deadline, "no {state:?} status");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn invoke(window: &WebviewWindow<MockRuntime>, cmd: &str) -> Result<InvokeResponseBody, Value> {
    get_ipc_response(
        window,
        InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: LOCAL_ORIGIN.parse().unwrap(),
            body: InvokeBody::default(),
            headers: tauri::http::HeaderMap::new(),
            invoke_key: INVOKE_KEY.to_string(),
        },
    )
}

fn refused(window: &WebviewWindow<MockRuntime>, cmd: &str) -> bool {
    matches!(invoke(window, cmd), Err(error) if error["code"] == "window_not_allowed")
}

#[test]
fn the_preboot_window_reaches_its_four_commands_and_nothing_else() {
    let fixture = fixture();

    let status: MigrationStatus = invoke(&fixture.preboot, "migration_status")
        .unwrap()
        .deserialize()
        .unwrap();
    assert_eq!(status.check.as_deref(), Some("disk-space"));
    let missing = invoke(&fixture.preboot, "migration_open_report").unwrap_err();
    assert_eq!(missing["code"], "migration_report_missing");
    assert!(refused(&fixture.preboot, "migration_localstorage_applied"));
    let not_offered = invoke(&fixture.preboot, "migration_sign_in_again").unwrap_err();
    assert_eq!(not_offered["code"], "migration_sign_in_again_not_offered");
    assert_eq!(fixture.migration.status().state, MigrationState::Failed);

    invoke(&fixture.preboot, "migration_retry").unwrap();
    wait_for(&fixture.migration, MigrationState::Done);
    assert_eq!(
        *fixture.backend.modes.lock().unwrap(),
        [SecretsMode::Full, SecretsMode::Full]
    );
}

/// Secrets rule 1: an unreadable Electron secret offers Sign in again, which runs the import
/// again without the sync secrets and lets the boot go on.
#[test]
fn sign_in_again_after_an_unreadable_secret_runs_without_the_sync_secrets() {
    let fixture = fixture_failing("secrets:unreadable");
    let status: MigrationStatus = invoke(&fixture.preboot, "migration_status")
        .unwrap()
        .deserialize()
        .unwrap();
    assert!(status.sign_in_again);
    assert!(refused(&fixture.main, "migration_sign_in_again"));

    invoke(&fixture.preboot, "migration_sign_in_again").unwrap();
    wait_for(&fixture.migration, MigrationState::Done);
    assert_eq!(
        *fixture.backend.modes.lock().unwrap(),
        [SecretsMode::Full, SecretsMode::SignInAgain]
    );
    let again = invoke(&fixture.preboot, "migration_sign_in_again").unwrap_err();
    assert_eq!(again["code"], "migration_sign_in_again_not_offered");
}

#[test]
fn no_other_window_reaches_the_preboot_commands() {
    let fixture = fixture();

    for command in PREBOOT_COMMANDS {
        assert!(refused(&fixture.main, command), "main: {command}");
    }
    assert_eq!(
        fixture.migration.status().state,
        MigrationState::Failed,
        "a refused Try again starts no run"
    );
    assert!(!refused(&fixture.main, "migration_localstorage_applied"));
}

#[test]
fn the_startup_error_window_reaches_no_command() {
    let fixture = fixture();

    for command in ALL_COMMANDS {
        assert!(refused(&fixture.startup_error, command), "{command}");
    }
    assert_eq!(fixture.migration.status().state, MigrationState::Failed);
}

/// The boot waits in the migration stage, before any vault opens and before the main window
/// exists, so no sign-in, token refresh or vault open may run before the import marker does
/// (#5140). Every command the app registers is refused to the preboot window but the four of
/// its view.
#[test]
fn the_preboot_window_reaches_no_sign_in_token_or_vault_command() {
    // Every registered command: the generated `app-all` list (the bindings and the binary
    // commands), since the registrations live in `registry.rs` and the modules it chains.
    let app_all: Value = serde_json::from_str(
        &app_all_permission(include_str!("../../src/generated/bindings.ts")).unwrap(),
    )
    .unwrap();
    let commands: Vec<&str> = app_all["permission"][0]["commands"]["allow"]
        .as_array()
        .unwrap()
        .iter()
        .map(|command| command.as_str().unwrap())
        .collect();
    for command in [
        "auth_refresh_token",
        "auth_request_otp",
        "auth_verify_otp",
        "auth_init_oauth",
        "sync_link_via_recovery",
        "vault_select",
        "vault_switch",
        "vault_create",
    ] {
        assert!(commands.contains(&command), "{command} is registered");
    }
    assert!(commands.len() > 300, "{} commands read", commands.len());

    let reachable: Vec<&str> = commands
        .iter()
        .copied()
        .filter(|command| window_allows("preboot", command))
        .collect();
    let mut expected = PREBOOT_COMMANDS.to_vec();
    expected.sort_unstable();
    assert_eq!(reachable, expected);
    assert!(
        commands
            .iter()
            .all(|command| !window_allows("startup-error", command))
    );
}

/// A second launch while the boot waits for the migration brings the migration window forward:
/// the main window does not exist yet. A startup-error window still comes first.
#[test]
fn a_second_launch_brings_the_migration_window_forward() {
    let app = mock_builder().build(mock_context(noop_assets())).unwrap();
    let raised = || window_to_raise(app.handle()).map(|window| window.label().to_owned());
    let window = |label| {
        WebviewWindowBuilder::new(&app, label, WebviewUrl::default())
            .build()
            .unwrap()
    };
    assert_eq!(raised(), None, "the main window path");
    let _preboot = window("preboot");
    assert_eq!(raised().as_deref(), Some("preboot"));
    let _startup_error = window("startup-error");
    assert_eq!(raised().as_deref(), Some("startup-error"));
    std::mem::forget(app);
}
