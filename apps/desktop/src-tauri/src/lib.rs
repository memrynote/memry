//! MemryNote desktop shell. `run()` owns the boot sequence; domain steps register startup work
//! with `startup::register` in their own `register_stages`, chained here, and commands in
//! `registry/<area>.rs`.

// `registry::areas!` expands two macro levels per area (`registry.rs`), past the default 128.
#![recursion_limit = "256"]

pub mod autostart;
pub mod badge;
pub mod binary;
pub mod commands;
pub mod deep_link;
#[cfg(feature = "e2e")]
pub mod e2e;
pub mod events;
pub mod flush;
pub mod fonts;
pub mod guards;
pub mod instance;
pub mod menu;
pub mod migration;
pub mod ml_worker;
pub mod notifications;
pub mod post_reveal;
pub mod power;
pub mod protocols;
pub mod registry;
pub mod reminders;
pub mod shell;
pub mod shortcuts;
pub mod shutdown;
pub mod spell;
pub mod startup;
pub mod tray;
pub mod updater;
pub mod windows;

use memry_desktop::launch_env::LaunchEnv;
use memry_desktop::logging::{self, LogGuard};
use memry_desktop::paths::AppPaths;
use tauri::{AppHandle, Manager, Wry};

use crate::commands::app::BuildKind;
use crate::commands::error::{CommandError, ErrorKind};
use crate::startup::Stage;

/// Installs the `ring` rustls provider as the process default. The shared HTTP client and every
/// tungstenite client of later steps take it from there. Idempotent.
pub fn install_crypto_provider() {
    // `Err` means a provider is already installed, which is the state this call wants.
    let _already_installed = rustls::crypto::ring::default_provider().install_default();
}

/// A non-Velopack Windows layout names the process `com.memrynote.memry`, the id the shortcut and
/// the toast carry. A Velopack install keeps the one its bootstrap set, or Windows would show a
/// second taskbar icon (`electron-final:src/main/windows-install-layout.ts`).
#[cfg(windows)]
pub fn set_app_user_model_id() {
    use memry_desktop::shell::install_layout::app_user_model_id_override;
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let exists = |path: &str| std::path::Path::new(path).exists();
    let Some(id) = app_user_model_id_override(&exe.to_string_lossy(), exists) else {
        return;
    };
    // SAFETY: a plain call with a valid, null-terminated string that lives for the call.
    let result = unsafe {
        ::windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID(
            &::windows::core::HSTRING::from(id),
        )
    };
    if let Err(error) = result {
        eprintln!("could not set the AppUserModelID: {error}");
    }
}

/// Registers the boot work of the shell: paths, logging, events, the vault session and the
/// window. Public for the boot-order test in `tests/startup.rs`: it links every stage, so it
/// cannot run as a lib unit test on Windows (`build.rs`, Common Controls v6).
pub fn register_stages() {
    startup::register(Stage::Paths, "resolve app paths", resolve_paths);
    startup::register(Stage::Logging, "init logging", init_logging);
    guards::register_stages();
    shell::services::register_stages();
    shell::loopback::register_stages();
    migration::register_stages();
    commands::unsplash::register_stages();
    commands::attachment_sources::register_stages();
    startup::register(Stage::Handlers, "mount events", mount_events);
    shell::drop_stage::register_stages();
    commands::import::register_stages();
    commands::notes_import::register_stages();
    commands::project_capture::register_stages();
    shell::vault_boot::register_stages();
    shell::account_sync::register_stages();
    shell::inbox_review::register_stages();
    shell::readwise::register_stages();
    // After account sync: the agent's close hook must run before the at-rest key's.
    shell::agent::register_stages();
    shutdown::register_stages();
    ml_worker::register_stages();
    commands::voice::register_stages();
    tray::register_stages();
    windows::close::register_stages();
    deep_link::register_stages();
    shell::capture::register_stages();
    notifications::register_stages();
    shortcuts::register_stages();
    windows::sticky::register_stages();
    spell::register_stages();
    updater::register_stages();
    commands::ocr_languages::register_stages();
    windows::pdf_print::register_stages();
    startup::register(Stage::Window, "create main window", create_main_window);
    // After the window exists: Windows subclasses its handle.
    power::register_stages();
}

fn path_error(error: impl std::fmt::Display) -> CommandError {
    CommandError::new(ErrorKind::Internal, "app_paths", error.to_string())
}

fn resolve_paths(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let env = app.state::<LaunchEnv>();
    let defaults = app.path();
    let paths = AppPaths::resolve(
        &env,
        defaults.app_data_dir().map_err(path_error)?,
        defaults.app_log_dir().map_err(path_error)?,
    );
    app.manage(paths);
    Ok(())
}

fn init_logging(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let guard: LogGuard = logging::init(&app.state::<AppPaths>());
    // Taken and dropped at `RunEvent::Exit` (`shutdown::flush_log`): the process ends without
    // dropping managed state, which would lose the lines still queued for the writer thread.
    app.manage(std::sync::Mutex::new(Some(guard)));
    logging::log_startup(
        &app.package_info().version.to_string(),
        BuildKind::current().into(),
    );
    Ok(())
}

fn mount_events(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    registry::builder().mount_events(app);
    windows::events::manage(app);
    app.manage(menu::MenuService::default());
    app.manage(menu::popup::ContextMenuBroker::default());
    Ok(())
}

fn create_main_window(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let state = shell::services::startup_state(app);
    windows::create_main(app, &state)
        .map(|_| ())
        .map_err(|error| {
            CommandError::new(ErrorKind::Internal, "create_window", error.to_string())
        })?;
    shell::services::mark_phase(
        app,
        memry_desktop::launch_timeline::LaunchPhase::WindowCreated,
    );
    menu::apply(app, false);
    Ok(())
}

/// Builds and runs the app. `context` carries the profile identifier `main.rs` set.
pub fn run(env: LaunchEnv, context: tauri::Context<Wry>) {
    register_stages();
    #[cfg(feature = "e2e")]
    e2e::register_stages();
    let builder = registry::builder();
    #[cfg(feature = "e2e")]
    let gate = memry_desktop::e2e::E2eGate::from_env(&env);
    #[cfg(feature = "e2e")]
    let handler = e2e::dispatcher(
        gate,
        e2e::commands::handler(),
        registry::invoke_handler(&builder),
    );
    #[cfg(not(feature = "e2e"))]
    let handler = registry::invoke_handler(&builder);
    // Single instance first: a second launch must hand off before anything else starts.
    #[cfg(feature = "e2e")]
    let single_instance_off = gate.is_open();
    #[cfg(not(feature = "e2e"))]
    let single_instance_off = false;
    let app = protocols::register(instance::install(
        tauri::Builder::default(),
        single_instance_off,
    ))
    .plugin(tauri_plugin_deep_link::init())
    .plugin(tauri_plugin_global_shortcut::Builder::new().build())
    .plugin(tauri_plugin_dialog::init())
    // Its init script would take ctrl, shift and target=_blank link clicks for an `open_url` the
    // capabilities deny; `external-link-guard.ts` owns every link click (#3647).
    .plugin(
        tauri_plugin_opener::Builder::new()
            .open_js_links_on_click(false)
            .build(),
    )
    .plugin(tauri_plugin_clipboard_manager::init())
    .plugin(guards::process_gone::plugin());
    // macOS and Windows post their own notifications (`notifications/mac.rs`,
    // `notifications/win.rs`).
    #[cfg(all(unix, not(target_os = "macos")))]
    let app = app.plugin(tauri_plugin_notification::init());
    // macOS and Windows write their own login item (`autostart/`).
    #[cfg(target_os = "linux")]
    let app = app.plugin(
        tauri_plugin_autostart::Builder::new()
            .app_name(memry_desktop::shell::autostart::APP_NAME)
            .build(),
    );
    #[cfg(feature = "e2e")]
    let app = e2e::install(app, gate);
    let app = app
        .manage(env)
        .manage(badge::BadgeService::default())
        .invoke_handler(handler)
        .on_window_event(windows::events::dispatch)
        .on_menu_event(menu::on_menu_event);
    // WKWebView reports a dead web content process through the builder; Windows and Linux
    // subscribe per webview in the page-watch plugin (`guards::process_gone::plugin`).
    #[cfg(target_os = "macos")]
    let app = app
        .on_web_content_process_terminate(guards::process_gone::on_web_content_process_terminate);
    let result = app
        .setup(|app| {
            if let Err(failure) = startup::run_registered(app.handle()) {
                windows::startup_error::on_startup_failure(app.handle(), &failure);
            }
            Ok(())
        })
        .build(context)
        .map(|app| {
            app.run(|handle, event| shutdown::on_run_event(handle, &event));
        });
    if let Err(error) = result {
        tracing::error!("tauri runtime failed: {error}");
        eprintln!("tauri runtime failed: {error}");
        std::process::exit(1);
    }
}
