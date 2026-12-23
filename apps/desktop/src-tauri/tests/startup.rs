use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::{OpenSource, Session};
use memry_tauri::commands::error::{CommandError, ErrorKind};
use memry_tauri::shell::services::launch_vault;
use memry_tauri::startup::{Stage, Stages, StartupState, script};
use tauri::AppHandle;
use tauri::test::{MockRuntime, mock_app};

static ORDER: Mutex<Vec<&'static str>> = Mutex::new(Vec::new());
// The tests share `ORDER`, so they take turns.
static TURN: Mutex<()> = Mutex::new(());

fn record(name: &'static str) {
    ORDER.lock().expect("lock").push(name);
}

fn a(_: &AppHandle<MockRuntime>) -> Result<(), CommandError> {
    record("window-a");
    Ok(())
}
fn b(_: &AppHandle<MockRuntime>) -> Result<(), CommandError> {
    record("paths");
    Ok(())
}
fn c(_: &AppHandle<MockRuntime>) -> Result<(), CommandError> {
    record("window-b");
    Ok(())
}
fn d(_: &AppHandle<MockRuntime>) -> Result<(), CommandError> {
    record("schedulers");
    Ok(())
}
fn failing(_: &AppHandle<MockRuntime>) -> Result<(), CommandError> {
    Err(CommandError::new(
        ErrorKind::Internal,
        "boom",
        "stage failed",
    ))
}

#[test]
fn startup_stages_run_in_enum_order_then_registration_order() {
    let _turn = TURN
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let app = mock_app();
    let mut stages = Stages::<MockRuntime>::default();
    stages.register(Stage::Window, "a", a);
    stages.register(Stage::Paths, "b", b);
    stages.register(Stage::Window, "c", c);
    stages.register(Stage::Schedulers, "d", d);
    ORDER.lock().expect("lock").clear();

    stages
        .run(app.handle(), || false, || false)
        .expect("all stages pass");

    assert_eq!(
        ORDER.lock().expect("lock").as_slice(),
        ["paths", "window-a", "window-b", "schedulers"]
    );
}

#[test]
fn startup_skips_schedulers_once_shutdown_started() {
    let _turn = TURN
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let app = mock_app();
    let mut stages = Stages::<MockRuntime>::default();
    stages.register(Stage::Paths, "b", b);
    stages.register(Stage::Schedulers, "d", d);
    ORDER.lock().expect("lock").clear();

    stages
        .run(app.handle(), || true, || false)
        .expect("stages pass");

    assert_eq!(ORDER.lock().expect("lock").as_slice(), ["paths"]);
}

#[test]
fn startup_failure_names_the_stage_and_stops_later_stages() {
    let _turn = TURN
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let app = mock_app();
    let mut stages = Stages::<MockRuntime>::default();
    stages.register(Stage::Logging, "failing stage", failing);
    stages.register(Stage::Window, "a", a);
    ORDER.lock().expect("lock").clear();

    let failure = stages
        .run(app.handle(), || false, || false)
        .expect_err("a stage fails");

    assert_eq!(failure.stage, Stage::Logging);
    assert_eq!(failure.name, "failing stage");
    assert_eq!(failure.error.code, "boom");
    assert!(ORDER.lock().expect("lock").is_empty());
}

fn halting(_: &AppHandle<MockRuntime>) -> Result<(), CommandError> {
    record("relaunch guard");
    HALTED.store(true, Ordering::SeqCst);
    Ok(())
}

static HALTED: AtomicBool = AtomicBool::new(false);

/// The macOS relaunch guard ends the boot in its stage: the crash monitor registered after it in
/// the same stage would start a child of the old bundle, and the window would boot the old build.
#[test]
fn nothing_runs_after_a_registration_halts_the_boot() {
    let _turn = TURN
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let app = mock_app();
    let mut stages = Stages::<MockRuntime>::default();
    stages.register(Stage::Window, "a", a);
    stages.register(Stage::Guards, "relaunch guard", halting);
    stages.register(Stage::Guards, "b", b);
    ORDER.lock().expect("lock").clear();

    stages
        .run(app.handle(), || false, || HALTED.load(Ordering::SeqCst))
        .expect("a halt is not a failure");

    assert_eq!(ORDER.lock().expect("lock").as_slice(), ["relaunch guard"]);
}

fn suspending(_: &AppHandle<MockRuntime>) -> Result<(), CommandError> {
    record("migration");
    SUSPENDED.store(true, Ordering::SeqCst);
    Ok(())
}

static SUSPENDED: AtomicBool = AtomicBool::new(false);

/// The first-launch migration suspends the boot in its stage; once the import succeeds the
/// boot resumes at the next registration and runs each later one exactly once.
#[test]
fn a_suspended_boot_resumes_after_the_suspending_registration() {
    let _turn = TURN
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let app = mock_app();
    let mut stages = Stages::<MockRuntime>::default();
    stages.register(Stage::Paths, "b", b);
    stages.register(Stage::Migration, "migration", suspending);
    stages.register(Stage::Window, "a", a);
    stages.register(Stage::Schedulers, "d", d);
    ORDER.lock().expect("lock").clear();
    SUSPENDED.store(false, Ordering::SeqCst);

    let resume_at = stages
        .run_from(
            app.handle(),
            0,
            || false,
            || SUSPENDED.load(Ordering::SeqCst),
        )
        .expect("a suspension is not a failure");
    assert_eq!(
        ORDER.lock().expect("lock").as_slice(),
        ["paths", "migration"]
    );

    SUSPENDED.store(false, Ordering::SeqCst);
    let end = stages
        .run_from(app.handle(), resume_at, || false, || false)
        .expect("the rest passes");

    assert_eq!(end, 4);
    assert_eq!(
        ORDER.lock().expect("lock").as_slice(),
        ["paths", "migration", "window-a", "schedulers"]
    );
}

#[test]
fn startup_script_freezes_the_state_and_never_closes_a_script_tag() {
    let state = StartupState {
        theme: "dark".to_owned(),
        startup_vault: Some("</script><b>".to_owned()),
        ..StartupState::default()
    };

    let js = script(&state);

    assert!(js.starts_with("window.__MEMRY_STARTUP__ = Object.freeze({"));
    assert!(js.ends_with("});"));
    assert!(!js.contains("</script"), "script was: {js}");
    assert!(js.contains(r#""theme":"dark""#));
    assert!(js.contains(r#""startupVault":"\u003c/script>\u003cb>""#));
}

#[test]
fn startup_defaults_are_the_electron_fallbacks() {
    let state = StartupState::default();
    assert_eq!(state.theme, "system");
    assert_eq!(state.locale, "en");
    assert_eq!(state.zoom, 1.0);
    assert!(["darwin", "win32", "linux"].contains(&state.platform.as_str()));
    assert!(state.color_theme.is_none() && state.startup_vault.is_none());
}

#[test]
fn the_launch_checks_webview2_after_the_relaunch_guard_and_before_any_other_guard() {
    let names: Vec<_> = memry_tauri::guards::guards()
        .into_iter()
        .map(|(name, _)| name)
        .collect();
    let expected: &[&str] = if cfg!(windows) {
        &["updater relaunch guard", "check webview2 runtime"]
    } else {
        &["updater relaunch guard"]
    };
    assert_eq!(&names[..expected.len()], expected);
    assert_eq!(
        names
            .iter()
            .filter(|name| **name == "check webview2 runtime")
            .count(),
        usize::from(cfg!(windows))
    );
}

/// #3773: a guarded launch opens its bundle again in the run callback's `Exit`
/// (`relaunch_guard::hand_off_on_exit`), which must come after the single-instance plugin's
/// `Exit` removed the socket. In the other order the new launch would hand itself to the
/// exiting process and exit, and nothing would run.
#[test]
fn plugins_see_the_exit_before_the_run_callback() {
    let seen = std::sync::Arc::new(Mutex::new(Vec::new()));
    let plugin = {
        let seen = seen.clone();
        tauri::plugin::Builder::<MockRuntime>::new("exit-order")
            .on_event(move |_, event| {
                if let tauri::RunEvent::Exit = event {
                    seen.lock().expect("lock").push("plugin");
                }
            })
            .build()
    };
    let app = tauri::test::mock_builder()
        .plugin(plugin)
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .expect("mock app");
    tauri::WebviewWindowBuilder::new(&app, "main", tauri::WebviewUrl::default())
        .build()
        .expect("mock window");
    let in_callback = seen.clone();
    app.run(move |handle, event| match event {
        tauri::RunEvent::Ready => {
            use tauri::Manager;
            handle
                .get_webview_window("main")
                .expect("the window")
                .close()
                .expect("close");
        }
        tauri::RunEvent::Exit => in_callback.lock().expect("lock").push("run callback"),
        _ => {}
    });
    assert_eq!(
        seen.lock().expect("lock").as_slice(),
        ["plugin", "run callback"]
    );
}

/// `tauri-runtime-wry` asks for WebView2 once, when `memry_tauri::run` builds the runtime, and
/// refuses every webview of a process whose answer was no. A runtime the bootstrapper installs
/// after that opens no window until the next launch (#3915), so `main` checks before `run`, on
/// Windows only. Velopack's hooks and the crash monitor child exit before it, so neither runs the
/// bootstrapper. No CI runner lacks WebView2, so the order is read from `main` itself.
#[test]
fn main_installs_webview2_before_it_builds_the_tauri_runtime() {
    let main = include_str!("../src/main.rs");
    let position = |needle: &str| {
        let found: Vec<_> = main.match_indices(needle).collect();
        assert_eq!(found.len(), 1, "{needle} in main.rs: {found:?}");
        found[0].0
    };
    let check = "memry_tauri::updater::webview2::check_before_runtime();";
    let order = [
        position("velopack::VelopackApp::build()"),
        position("memry_tauri::guards::crash_dump::monitor_entry()"),
        position(check),
        position("memry_tauri::run(env, context);"),
    ];
    assert!(order.is_sorted(), "{order:?}");
    let before_check = main[..position(check)].trim_end();
    assert!(before_check.ends_with("#[cfg(windows)]"), "{before_check}");
}

/// #3554: no sign-in, token refresh, vault open, sync or telemetry runs before the first-launch
/// migration has carried the Electron install over (and its telemetry opt-out with it). Here,
/// not in a lib unit test: registering every stage links the whole runtime (`build.rs`).
#[test]
fn the_first_launch_migration_runs_before_telemetry_account_vault_and_sync() {
    memry_tauri::register_stages();
    let names: Vec<_> = memry_tauri::startup::registered()
        .into_iter()
        .map(|(_, name)| name)
        .collect();
    let at = |name: &str| {
        names
            .iter()
            .position(|registered| *registered == name)
            .unwrap_or_else(|| panic!("{name} is not registered: {names:?}"))
    };
    let migration = at("first-launch migration");
    for later in [
        "start telemetry",
        "manage account",
        "open the last vault",
        "start account sync",
    ] {
        assert!(migration < at(later), "{later} runs before the migration");
    }
    for later in [
        Stage::Menu,
        Stage::Telemetry,
        Stage::Handlers,
        Stage::VaultOpen,
        Stage::Window,
        Stage::Schedulers,
    ] {
        assert!(
            Stage::Migration < later,
            "{later:?} runs before the migration"
        );
    }
}

/// A macOS Dock reopen builds the main window for the vault open now: a user who launched into
/// the picker and then opened a vault gets the app window, and closing it brings the picker back.
#[test]
fn a_rebuilt_main_window_shows_the_vault_open_now_not_the_launch_one() {
    let root = tempfile::tempdir().expect("temp dir");
    let vault = root.path().join("vault");
    std::fs::create_dir_all(&vault).expect("vault dir");
    std::fs::create_dir_all(root.path().join("app")).expect("app dir");
    let config = AppConfig::load(root.path().join("app/memry-config.json"));
    let session = Session::new(VaultRegistry::new(Arc::new(config)));

    assert_eq!(launch_vault(session.current().as_ref()), None, "picker");

    session
        .open(&vault, OpenSource::Select)
        .expect("vault opens");
    let shown = launch_vault(session.current().as_ref()).expect("app window");
    assert_eq!(
        std::fs::canonicalize(shown).expect("shown path"),
        std::fs::canonicalize(&vault).expect("vault path")
    );

    session.close();
    assert_eq!(launch_vault(session.current().as_ref()), None, "picker");
}
