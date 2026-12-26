// Hide the console window of release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use memry_desktop::launch_env::LaunchEnv;
use memry_desktop::paths::profile_identifier;

fn main() {
    // Must stay the first statement: on a Velopack install/update/uninstall hook it handles the
    // hook argument and exits; outside a Velopack install it logs and returns. Never installs a
    // downloaded update at launch: this may be a second instance (a deep link, a file open, the
    // Start menu) or the crash monitor, and the install would kill the running instance before it
    // saved. Only the running instance's quit installs (`UpdaterService::adopt_downloaded`).
    // A launch the updater itself started is never the old build relaunched mid-install.
    velopack::VelopackApp::build()
        .set_auto_apply_on_startup(false)
        .on_restarted(|_| memry_tauri::updater::relaunch_guard::note_launched_by_updater())
        .run();
    // Next: the installed version before an update's swap can change it under this launch.
    memry_tauri::updater::relaunch_guard::note_installed_at_start();

    // Include environment and context setup, but publish the clock only for GUI launches.
    let started = std::time::Instant::now();
    // Before the command line, so an e2e build's `--cli` reads its control file's app data
    // folder and device, never the real profile.
    let env = launch_env();
    // Builds no runtime and opens nothing; read here for the command line's `--version`.
    let mut context = tauri::generate_context!();
    // The `memrynote` terminal command runs `<app> [tokens] --cli <args>` (`memrynote_cli::shim`),
    // as Electron's shims did: run the command line and exit before any window, tray,
    // single-instance lock, plugin or updater starts.
    let argv: Vec<std::ffi::OsString> = std::env::args_os().collect();
    if let Some(args) = memrynote_cli::headless_args(&argv) {
        memrynote_cli::console::attach_parent_console();
        let version = context.package_info().version.to_string();
        std::process::exit(memrynote_cli::run_headless(
            args,
            &env,
            !tauri::is_dev(),
            &version,
        ));
    }
    // The Antigravity CLI runs `<app> --mcp-bridge` as its stdio MCP server (the entry
    // `agy_config` writes into `~/.gemini/config/mcp_config.json`): relay stdio to the vault MCP
    // server and exit, before any window. It reads and writes the pipes agy passes, with no
    // console attached.
    if argv
        .get(1)
        .is_some_and(|arg| arg == memry_desktop::agent::backends::MCP_BRIDGE_ARG)
    {
        std::process::exit(memry_desktop::agent::backends::run_mcp_bridge());
    }
    if let Some(code) = memry_tauri::guards::crash_dump::monitor_entry() {
        std::process::exit(code);
    }

    memry_desktop::launch_timeline::start_global(started);
    memry_tauri::install_crypto_provider();
    #[cfg(windows)]
    memry_tauri::set_app_user_model_id();
    // Before `memry_tauri::run` builds the Tauri runtime, which decides once whether WebView2 is
    // there (#3915): a runtime the bootstrapper installs later opens no window in this process.
    #[cfg(windows)]
    memry_tauri::updater::webview2::check_before_runtime();

    let base = context.config().identifier.clone();
    context.config_mut().identifier =
        profile_identifier(&base, &env, !tauri::is_dev(), env!("MEMRY_CHECKOUT_DIR"));
    memry_tauri::run(env, context);
}

/// The launch switches of this run. The e2e build overlays its control file before the profile
/// identifier, paths and logging read them.
fn launch_env() -> LaunchEnv {
    #[cfg(feature = "e2e")]
    {
        let mut env = LaunchEnv::from_process();
        if let Err(error) = memry_tauri::e2e::prepare_launch_env(&mut env) {
            eprintln!("ERROR e2e control file: {error}");
            std::process::exit(2);
        }
        // Only a development E2E build advertises this capability to the offline runner.
        // Check the effective control-file overlay before any shell service can start.
        if env.get("MEMRY_TELEMETRY_REHEARSAL").is_some() {
            if option_env!("MEMRY_BUILD_ENV") != Some("development") {
                std::process::exit(2);
            }
            let base = env.get("SYNC_SERVER_URL").unwrap_or_default();
            if !memry_desktop::e2e::E2eGate::from_env(&env).is_open()
                || env.get("MEMRY_TELEMETRY_REHEARSAL") != Some("memry-isolated-e2e-telemetry-v1")
                || env.get("MEMRY_APP_DATA_DIR")
                    != std::env::var("MEMRY_APP_DATA_DIR").ok().as_deref()
                || !base.starts_with("http://127.0.0.1:")
                || base
                    .trim_start_matches("http://127.0.0.1:")
                    .parse::<u16>()
                    .is_err()
                || env.get("TELEMETRY_ENDPOINT") != Some(format!("{base}/telemetry/batch").as_str())
            {
                std::process::exit(2);
            }
        }
        env
    }
    #[cfg(not(feature = "e2e"))]
    LaunchEnv::from_process()
}
