//! The app-wide services this step owns and their boot stages: the app config and the language
//! (`I18n`), telemetry with its crash marker and log shipping (`Telemetry`), and the settings and
//! account services (`Handlers`). Each is managed state that commands read; none is rebuilt per call.

use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use memry_desktop::account::otp_clipboard::OtpClipboardWatch;
use memry_desktop::account::{AccountService, device};
use memry_desktop::ai::catalog::ProbeClient;
use memry_desktop::ai::local_agent::LocalAgent;
use memry_desktop::ai::local_provider::LocalProviderStore;
use memry_desktop::ai::proxy::AiProxy;
use memry_desktop::ai::settings::InlineAiStore;
use memry_desktop::calendar::service::CalendarService;
use memry_desktop::config::{Compiled, MemryEnv, RuntimeConfig};
use memry_desktop::e2e::E2eGate;
use memry_desktop::fold::agent::FoldAgents;
use memry_desktop::launch_env::LaunchEnv;
use memry_desktop::launch_timeline::{self, LaunchPhase};
use memry_desktop::locale::{self, LocaleService};
use memry_desktop::logging::localtime;
use memry_desktop::paths::{AppPaths, DEVICE_VAR};
use memry_desktop::registry::AppConfig;
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore};
use memry_desktop::seams::tls::{PinFailure, PinFailureReason, PinFailureSink};
use memry_desktop::seams::transport::{NoRedirectTransport, SyncTransport, app_transports};
use memry_desktop::session::{OpenVault, Session};
use memry_desktop::settings::SettingsService;
use memry_desktop::startup_values;
use memry_desktop::telemetry::crash::{
    ALIVE_INTERVAL_MS, CrashMarker, FILE_NAME as CRASH_MARKER_FILE,
};
use memry_desktop::telemetry::flush_loop::{self, ERROR_FLUSH_COOLDOWN, ERROR_FLUSH_DEBOUNCE};
use memry_desktop::telemetry::lifecycle::{self, HEARTBEAT_SECONDS};
use memry_desktop::telemetry::logship::{self, LOG_QUEUE_FILE};
use memry_desktop::telemetry::service::{
    BearerFuture, BearerProvider, Context, FLUSH_INTERVAL, Sender, Service,
};
use memry_desktop::telemetry::time::parse_iso;
use memry_desktop::vault::config as vault_config;
use memry_desktop::vault::device::Device;
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime, Wry};

use crate::commands::error::{CommandError, ErrorKind, register_sink};
use crate::events::{SyncCertificatePinFailedEvent, broadcast};
use crate::shell::telemetry_runtime::{self, ShellFailureSink};
use crate::shell::vault_boot::CONFIG_FILE;
use crate::startup::{self, Stage, StageFailure, StartupState, node_platform};

/// `option_env!` of the `MEMRY_BUILD_<NAME>` value `build.rs` compiled in.
macro_rules! built {
    ($name:ident) => {
        option_env!(concat!("MEMRY_BUILD_", stringify!($name)))
    };
}

/// The `RuntimeConfig` values compiled into this binary by `build.rs`.
fn compiled() -> Compiled {
    Compiled {
        env: built!(ENV),
        update_feed_url: built!(MEMRY_UPDATE_FEED_URL),
        sync_server_url: built!(SYNC_SERVER_URL),
        google_calendar_client_id: built!(GOOGLE_CALENDAR_CLIENT_ID),
        google_calendar_client_secret: built!(GOOGLE_CALENDAR_CLIENT_SECRET),
        onenote_client_id: built!(ONENOTE_CLIENT_ID),
        unsplash_access_key: built!(UNSPLASH_ACCESS_KEY),
    }
}

/// Whether this launch reports telemetry, before the telemetry service exists: off under the
/// `MEMRY_TELEMETRY_ENABLED=false` launch switch, else the stored choice, else the build's default.
pub fn telemetry_enabled(app: &AppHandle<Wry>) -> bool {
    let env = app.state::<LaunchEnv>();
    let stored = memry_desktop::telemetry::TelemetryConfig::new(&app.state::<AppPaths>().data_dir);
    RuntimeConfig::resolve(&compiled(), &env).telemetry_enabled(stored.enabled(), &env)
}

/// Whether the main window has focus, for the heartbeat.
#[derive(Default)]
pub struct WindowFocus(pub AtomicBool);

/// Whether the previous app session ended uncleanly (`CrashMarker` or fresh crash dump).
pub struct PreviousCrash(pub bool);

pub fn register_stages() {
    // `AppReady` is the first mark of the launch timeline.
    startup::register(Stage::Guards, "mark app ready", mark_app_ready);
    startup::register(
        Stage::I18n,
        "load app config and locale",
        load_config_and_locale,
    );
    startup::register(Stage::Telemetry, "start telemetry", start_telemetry);
    startup::register(Stage::Handlers, "manage settings", manage_settings);
    startup::register(Stage::Handlers, ACCOUNT_STAGE, restore_account);
}

fn failed(code: &str, error: impl std::fmt::Display) -> CommandError {
    CommandError::new(ErrorKind::Internal, code, error.to_string())
}

fn mark_app_ready(_app: &AppHandle<Wry>) -> Result<(), CommandError> {
    launch_timeline::global().mark(LaunchPhase::AppReady);
    Ok(())
}

fn load_config_and_locale(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let data_dir = app.state::<AppPaths>().data_dir.clone();
    std::fs::create_dir_all(&data_dir).map_err(|e| failed("app_data_dir", e))?;
    let config = Arc::new(AppConfig::load(data_dir.join(CONFIG_FILE)));
    app.manage(config.clone());
    let initial = boot_locale(&config, sys_locale::get_locale);
    app.manage(Arc::new(LocaleService::new(initial)));
    Ok(())
}

/// The locale to boot with: the app config's, overridden by the current vault's language
/// preference. The first-launch migration asks again once Electron's config is merged in.
pub fn boot_locale(
    config: &Arc<AppConfig>,
    os_locale: impl FnOnce() -> Option<String>,
) -> &'static str {
    let current = memry_desktop::registry::VaultRegistry::new(config.clone()).current();
    let has_vaults = config.read(|map| {
        map.get("vaults")
            .and_then(Value::as_array)
            .is_some_and(|vaults| !vaults.is_empty())
    });
    let vault_language = current
        .as_deref()
        .and_then(|path| vault_config::preferences_language(Path::new(path)));
    locale::resolve_startup(
        config,
        has_vaults,
        current.is_some(),
        vault_language.as_deref(),
        os_locale,
    )
}

/// Node's `process.arch` vocabulary, which the server's `arch` field has always held.
fn node_arch() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        "x86" => "ia32",
        other => other,
    }
}

/// Logs a pin failure; a mismatch also reaches the renderer as `sync:certificate-pin-failed`
/// (`error-recovery-handler.ts`), once per host and presented key for the process: every
/// request to a mismatched host fails the same way, and the renderer needs to hear it once. An
/// unverified chain is not a pin mismatch, so it is only logged.
pub struct PinFailures<R: Runtime> {
    app: AppHandle<R>,
    told: Mutex<HashSet<(String, String)>>,
}

impl<R: Runtime> PinFailures<R> {
    pub fn new(app: AppHandle<R>) -> Self {
        Self {
            app,
            told: Mutex::default(),
        }
    }
}

impl<R: Runtime> PinFailureSink for PinFailures<R> {
    fn pin_failed(&self, failure: PinFailure) {
        match failure.reason {
            PinFailureReason::Mismatch => {
                tracing::error!(
                    scope = "Pinning",
                    host = failure.hostname,
                    actual = failure.actual_hash,
                    "the sync host presented a certificate none of its pins match"
                );
                let first = self
                    .told
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .insert((failure.hostname.clone(), failure.actual_hash.clone()));
                if !first {
                    return;
                }
                broadcast(
                    &self.app,
                    SyncCertificatePinFailedEvent {
                        hostname: failure.hostname,
                        actual_hash: failure.actual_hash,
                        expected_hashes: failure.expected_hashes,
                    },
                );
            }
            PinFailureReason::Unverified { what } => tracing::error!(
                scope = "Pinning",
                host = failure.hostname,
                "the pin check found no path to an OS root for the sync host's chain: {what}"
            ),
        }
    }
}

/// Held while telemetry starts: the first-launch migration can start it from its own thread.
static TELEMETRY_START: Mutex<()> = Mutex::new(());

/// The telemetry service, started now if its stage has not run yet. The first-launch migration
/// sends its events before `Stage::Telemetry`, once the import carried Electron's opt-out.
pub fn telemetry_started(app: &AppHandle<Wry>) -> Option<Arc<Service>> {
    if let Err(error) = start_telemetry(app) {
        tracing::warn!(scope = "Telemetry", "telemetry not started: {error}");
    }
    telemetry(app)
}

fn start_telemetry(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let _one_start = TELEMETRY_START
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    if app.try_state::<Arc<Service>>().is_some() {
        // The first-launch migration started it.
        return Ok(());
    }
    let paths = app.state::<AppPaths>();
    let env = app.state::<LaunchEnv>();
    let runtime = RuntimeConfig::resolve(&compiled(), &env);
    tracing::info!(
        scope = "Config",
        "runtime config: env {}, sync server {}",
        runtime.build_channel(),
        runtime.sync_server_url
    );
    let stored = memry_desktop::telemetry::TelemetryConfig::new(&paths.data_dir);
    let enabled = runtime.telemetry_enabled(stored.enabled(), &env);
    let version = app.package_info().version.to_string();
    let session_id = uuid::Uuid::new_v4().to_string();
    let context = Context {
        install_id: stored.install_id(),
        session_id: session_id.clone(),
        app_version: version.clone(),
        build_channel: runtime.build_channel().to_owned(),
        platform: node_platform().to_owned(),
        arch: node_arch().to_owned(),
        locale: app.state::<Arc<LocaleService>>().get().to_owned(),
        timezone_offset_minutes: -localtime::timezone_offset_minutes(),
    };

    let (transport, no_redirect): (SyncTransport, NoRedirectTransport) = app_transports(
        &runtime.loopback_hosts(),
        Arc::new(PinFailures::new(app.clone())),
    );
    let service = Arc::new(Service::start(
        &paths.data_dir,
        context.clone(),
        Sender::new(runtime.telemetry_batch_endpoint(), transport.clone()),
        enabled,
    ));
    let launch_kind = telemetry_runtime::resolve_launch_kind(
        &service,
        &version,
        telemetry_runtime::is_migration_launch(),
    );
    telemetry_runtime::set_launch_kind(launch_kind);
    if enabled {
        lifecycle::app_started_with_kind(&service, launch_kind);
    }
    lifecycle::version_check(&service, &version);

    let marker_path = paths.data_dir.join(CRASH_MARKER_FILE);
    let confirmed_dump = marker_path.exists()
        && crate::guards::crash_dump::has_fresh_dump(
            &paths.data_dir,
            prior_marker_started_ms(&paths.data_dir),
        );
    let mut marker = CrashMarker::new(&paths.data_dir, &session_id, &version);
    let previous_crash = marker.check_previous_crash_with_dump(confirmed_dump);
    if let Some(report) = &previous_crash {
        lifecycle::crashed(&service, report);
    }
    marker.install();

    let ship = logship::install(logship::Deps {
        context,
        sender: Sender::new(runtime.server_url("/telemetry/logs"), transport.clone()),
        salt: service.config().diagnostics_salt(),
        level: env.get("MEMRY_DIAG_LOG_LEVEL").map(str::to_owned),
        ships: runtime.env != MemryEnv::Development,
        enabled,
        queue_path: paths.data_dir.join(LOG_QUEUE_FILE),
    });

    register_sink(Arc::new(ShellFailureSink(service.clone())));
    // The phases already marked before the service existed.
    for (phase, elapsed) in launch_timeline::global().marks() {
        telemetry_runtime::emit_launch_phase(&service, phase, elapsed, launch_kind);
    }

    app.manage(runtime);
    app.manage(transport);
    app.manage(no_redirect);
    app.manage(service.clone());
    app.manage(ship.clone());
    app.manage(Mutex::new(marker));
    app.manage(PreviousCrash(previous_crash.is_some()));
    app.manage(WindowFocus::default());
    spawn_timers(app.clone(), service, ship);
    Ok(())
}

/// Broadcast channel wired to `DesktopReachability` once `Stage::Schedulers` starts so the
/// telemetry flush loop resets outage backoff immediately on reconnect.
pub struct TelemetryOnline(pub tokio::sync::broadcast::Sender<()>);

/// Flush every 30 seconds or shortly after an error, refresh the crash marker every minute,
/// heartbeat every five minutes while the window is focused.
fn spawn_timers(app: AppHandle<Wry>, service: Arc<Service>, ship: Arc<logship::LogShip>) {
    let (online_tx, online_rx) = tokio::sync::broadcast::channel(4);
    app.manage(TelemetryOnline(online_tx));
    let flush_service = service.clone();
    tauri::async_runtime::spawn(async move {
        flush_loop::run_flush_loop(
            flush_service,
            ship,
            FLUSH_INTERVAL,
            ERROR_FLUSH_DEBOUNCE,
            ERROR_FLUSH_COOLDOWN,
            Some(online_rx),
        )
        .await;
    });
    let marker_app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio_interval(Duration::from_millis(ALIVE_INTERVAL_MS));
        loop {
            tick.tick().await;
            if let Some(marker) = marker_app.try_state::<Mutex<CrashMarker>>() {
                marker
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .refresh();
            }
        }
    });
    let mem_service = service.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(15)).await;
        if mem_service.enabled() {
            memry_desktop::telemetry::record_memory_sample(&mem_service);
        }
    });
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio_interval(Duration::from_secs(HEARTBEAT_SECONDS));
        let mut ticks: u32 = 0;
        loop {
            tick.tick().await;
            ticks = ticks.wrapping_add(1);
            if app.state::<WindowFocus>().0.load(Ordering::Relaxed) {
                lifecycle::heartbeat(&service);
            }
            if ticks.is_multiple_of(6) && service.enabled() {
                memry_desktop::telemetry::record_memory_sample(&service);
            }
        }
    });
}

fn prior_marker_started_ms(data_dir: &Path) -> Option<u64> {
    let raw = std::fs::read_to_string(data_dir.join(CRASH_MARKER_FILE)).ok()?;
    let json: Value = serde_json::from_str(&raw).ok()?;
    json.get("startedAt")
        .and_then(Value::as_str)
        .and_then(parse_iso)
}

fn tokio_interval(period: Duration) -> tokio::time::Interval {
    let mut interval = tokio::time::interval_at(tokio::time::Instant::now() + period, period);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    interval
}

/// The app's one keychain worker, and the core's `SecureStore` over it: the device identity
/// store, which also moves a device key the builds before Step 15 kept in `<profile>/device-key`.
/// Later steps take both from managed state instead of opening a second keychain. The raw
/// `KeyringStore` refuses the device key, so every device-key operation goes through the identity
/// store and its cache.
fn manage_settings(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let data_dir = app.state::<AppPaths>().data_dir.clone();
    let config = app.state::<Arc<AppConfig>>().inner().clone();
    let (device, gate) = {
        let env = app.state::<LaunchEnv>();
        (
            env.get(DEVICE_VAR).map(str::to_owned),
            E2eGate::from_env(&env),
        )
    };
    let keychain = Arc::new(KeyringStore::new(device.clone(), gate, &data_dir));
    let identity = Arc::new(DeviceIdentityStore::new(keychain.clone(), &data_dir));
    let settings = SettingsService::new(identity.clone(), config.clone());
    let local_provider = Arc::new(LocalProviderStore::new(
        config.clone(),
        keychain.clone(),
        device.as_deref(),
    ));
    // One engine for the fold and the chat's local backend, so they share its probe caches.
    let local_agent = LocalAgent::new(
        local_provider.clone(),
        ProbeClient::new(memry_desktop::http::builder()),
    );
    app.manage(Arc::new(FoldAgents::new(local_agent.clone())));
    app.manage(local_agent);
    app.manage(local_provider);
    app.manage(Arc::new(InlineAiStore::new(
        identity.clone(),
        keychain.clone(),
        device,
    )));
    app.manage(AiProxy::new(memry_desktop::http::builder()));
    app.manage(Arc::new(CalendarService::new(
        Device::Store(identity.clone()),
        settings.clone(),
    )));
    app.manage(keychain);
    app.manage(identity);
    app.manage(settings);
    Ok(())
}

struct AccountBearerProvider(Arc<AccountService>);

impl BearerProvider for AccountBearerProvider {
    fn bearer(&self) -> BearerFuture {
        let account = Arc::clone(&self.0);
        Box::pin(async move { account.telemetry_bearer_token().await })
    }
}

const ACCOUNT_STAGE: &str = "manage account";

/// The keychain can wait for a prompt. Keep the event loop running, but do not
/// let the vault open or sync start until the account has been restored.
fn restore_account(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    startup::suspend_boot();
    let worker = app.clone();
    let task = tauri::async_runtime::spawn_blocking(move || manage_account(&worker));
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let outcome = task
            .await
            .unwrap_or_else(|error| Err(failed("account_service", error)))
            .map_err(|error| StageFailure {
                stage: Stage::Handlers,
                name: ACCOUNT_STAGE,
                error,
            });
        let main = app.clone();
        if let Err(error) = app.run_on_main_thread(move || {
            if let Err(failure) = startup::resume_boot(&main, outcome) {
                crate::windows::startup_error::on_startup_failure(&main, &failure);
            }
        }) {
            tracing::error!(
                scope = "Startup",
                "could not resume after account restore: {error}"
            );
        }
    });
    Ok(())
}

/// The app's one `AuthSession`, over the keychain `manage_settings` opened and the pinned
/// transport, and the clipboard watch of the email code screen.
fn manage_account(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let identity = app.state::<Arc<DeviceIdentityStore>>().inner().clone();
    let account = Arc::new(
        AccountService::new(
            app.state::<SyncTransport>().inner().clone(),
            identity,
            app.state::<RuntimeConfig>().sync_server_url.clone(),
            device::descriptor(&app.package_info().version.to_string()),
            app.state::<Arc<AppConfig>>().inner().clone(),
        )
        .map_err(|e| failed("account_service", e))?,
    );
    let provider: Arc<dyn BearerProvider> = Arc::new(AccountBearerProvider(Arc::clone(&account)));
    if let Some(service) = telemetry(app) {
        service.set_bearer_provider(Arc::clone(&provider));
        service.set_auth_state(if account.is_signed_in() {
            "signed_in"
        } else {
            "anonymous"
        });
    }
    if let Some(ship) = app.try_state::<Arc<logship::LogShip>>() {
        ship.set_bearer_provider(provider);
    }
    app.manage(account);
    app.manage(OtpClipboardWatch::default());
    Ok(())
}

/// The telemetry service, once its stage has run.
pub fn telemetry<R: Runtime>(app: &AppHandle<R>) -> Option<Arc<Service>> {
    app.try_state::<Arc<Service>>()
        .map(|state| state.inner().clone())
}

/// Stamps a launch phase and reports it to telemetry.
pub fn mark_phase(app: &AppHandle<Wry>, phase: LaunchPhase) {
    let first = !launch_timeline::global()
        .marks()
        .iter()
        .any(|(seen, _)| *seen == phase);
    let elapsed = launch_timeline::global().mark(phase);
    if first && let Some(service) = telemetry(app) {
        telemetry_runtime::emit_launch_phase(
            &service,
            phase,
            elapsed,
            telemetry_runtime::launch_kind(),
        );
    }
}

/// The open vault's root, collapsed to `<vault>` in reported text.
pub fn set_vault_root(app: &AppHandle<Wry>, root: Option<String>) {
    if let Some(service) = telemetry(app) {
        service.set_vault_root(root.clone());
    }
    if let Some(ship) = app.try_state::<Arc<logship::LogShip>>() {
        ship.set_vault_root(root);
    }
}

/// What the renderer needs before first paint, computed from the open vault's settings (or the
/// config cache when none is open) and the live locale.
pub fn startup_state(app: &AppHandle<Wry>) -> StartupState {
    let config = app.state::<Arc<AppConfig>>().inner().clone();
    let vault = app.state::<Session>().current();
    let general = app.try_state::<SettingsService>().and_then(|settings| {
        match settings.read_group(Some(vault.as_ref()?), "general") {
            Ok(read) => Some(read.value),
            // The first paint uses the cached startup values; the error reaches the renderer on
            // its own settings read, with its code (`device_identity_missing` and the others).
            Err(error) => {
                tracing::warn!(
                    scope = "Settings",
                    "the vault's settings could not be read for the first paint: {error}"
                );
                None
            }
        }
    });
    let values = startup_values::read(&config, general.as_ref());
    let locale = app.state::<Arc<LocaleService>>().get();
    StartupState {
        theme: values.theme,
        locale: locale.to_owned(),
        zoom: values.zoom,
        color_theme: values.color_theme,
        accent_color: general
            .as_ref()
            .and_then(|g| g.get("accentColor"))
            .and_then(Value::as_str)
            .map(str::to_owned),
        direction: locale::direction(locale).to_owned(),
        startup_vault: launch_vault(vault.as_ref()),
        suppress_onboarding: cfg!(feature = "e2e")
            && app
                .state::<LaunchEnv>()
                .get("TEST_VAULT_PATH")
                .is_some_and(|v| !v.is_empty()),
        ..StartupState::default()
    }
}

/// The vault a main window built now shows: the open one, so a macOS Dock reopen after the user
/// left the launch picker for a vault gets the app window, not the picker
/// (`electron-final:src/main/vault/index.ts:1430-1435`, `index.ts:777`). `None` builds the picker.
pub fn launch_vault(open: Option<&OpenVault>) -> Option<String> {
    open.map(|vault| vault.path.to_string_lossy().into_owned())
}

/// Tracks focus for the heartbeat and reports `app_backgrounded` when focus leaves. Called by
/// the window event dispatcher for the main window.
pub fn on_focus(app: &AppHandle<Wry>, focused: bool) {
    app.state::<WindowFocus>()
        .0
        .store(focused, Ordering::Relaxed);
    if !focused && let Some(service) = telemetry(app) {
        lifecycle::backgrounded(&service);
    }
}
