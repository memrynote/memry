//! The first launch after the Electron app (Step 37, #3554): the `Migration` startup stage runs
//! the import of `memry_desktop::electron_import` before telemetry starts and before any vault
//! opens, while the preboot window shows its progress and, on a failure, the failing check with
//! Try again and Show details. The boot waits in the meantime (`startup::suspend_boot`) and
//! resumes once the import succeeds.
//!
//! [`Backend`] is the seam to the import. The app's is [`electron::ElectronBackend`], which runs
//! `run_first_launch`; an e2e build can script one with `MEMRY_E2E_MIGRATION`
//! (`crate::e2e::migration`).

mod completion;
pub mod electron;
pub mod local_storage;
pub mod status;

use std::collections::BTreeMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use memry_desktop::electron_import::orchestrator::{
    MigrationEvent, MigrationEventDetail, MigrationEventName, MigrationMode, MigrationValidation,
    RunError, classify_validation,
};
use memry_desktop::electron_import::progress::{ProgressSink, ProgressUpdate};
use memry_desktop::electron_import::report::{REPORT_FILE, VerificationReport};
use memry_desktop::electron_import::secrets_import::SecretsMode;
use memry_desktop::i18n::{self, Arg, Args};
use memry_desktop::locale::LocaleService;
use memry_desktop::paths::AppPaths;
use memry_desktop::registry::AppConfig;
use memry_desktop::telemetry::events::TelemetryEvent;
use memry_desktop::telemetry::logship;
use memry_desktop::telemetry::service::{FlushReason, Service};
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::commands::error::{CommandError, ErrorKind};
use crate::shell::telemetry_runtime;
use crate::startup::{self, Stage};
use crate::windows::preboot;
use crate::windows::registry::WindowKind;
use status::{MigrationState, MigrationStatus};

/// A run that did not finish: the failing check and the message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigrationFailure {
    pub check: String,
    pub details: String,
    /// The journal day files the check's advice names (`RunError::day_files`), else empty.
    pub day_files: Vec<String>,
}

impl From<&RunError> for MigrationFailure {
    fn from(error: &RunError) -> Self {
        Self {
            check: error.check(),
            details: error.to_string(),
            day_files: error.day_files(),
        }
    }
}

/// The import of the Electron install.
pub trait Backend: Send + Sync {
    /// Whether this launch migrates: no import marker yet, and an Electron profile with a config
    /// or a secret store.
    fn needed(&self) -> bool;
    /// Runs the import. Called again by Try again (`Full`) or Sign in again (`SignInAgain`)
    /// after a failure, so it repeats cleanly.
    fn run(
        &self,
        mode: SecretsMode,
        progress: &dyn ProgressSink,
        telemetry: &dyn TelemetrySink,
    ) -> Result<(), MigrationFailure>;
    /// The Electron profile directory, which the import leaves untouched as the backup.
    fn backup(&self) -> PathBuf;
    /// The backup the import read, once for each change the Electron app made to an imported
    /// vault after the import (the downgrade fingerprint of the import marker), so the user
    /// hears of it once. Hashes the vaults' Electron databases: called off the boot path.
    fn take_change_notice(&self) -> Option<PathBuf>;
}

/// Where a run sends Step 37e2's `migration_started`, `migration_completed` and
/// `migration_failed`. The run sends the first only after its app-state phase carried Electron's
/// telemetry choice and install id over; each holds counts, a duration and a check name, never a
/// path.
pub trait TelemetrySink: Send + Sync {
    fn record(&self, event: TelemetryEvent);
}

/// Starts the app's telemetry at the first event and not before: started earlier, it would read
/// the telemetry choice before the import carried Electron's opt-out. `Stage::Telemetry` then
/// finds it running. Each event is flushed at once, since a failed run never resumes the boot.
/// `enabled` is read again at every event: Try again can carry an opt-out the service, started
/// by the failed run, has not seen.
pub struct LazyTelemetry {
    start: Box<dyn Fn() -> Option<Arc<Service>> + Send + Sync>,
    enabled: Box<dyn Fn() -> bool + Send + Sync>,
    service: OnceLock<Option<Arc<Service>>>,
}

impl LazyTelemetry {
    pub fn new(
        start: Box<dyn Fn() -> Option<Arc<Service>> + Send + Sync>,
        enabled: Box<dyn Fn() -> bool + Send + Sync>,
    ) -> Self {
        Self {
            start,
            enabled,
            service: OnceLock::new(),
        }
    }
}

impl TelemetrySink for LazyTelemetry {
    fn record(&self, event: TelemetryEvent) {
        let Some(service) = self.service.get_or_init(|| (self.start)()).clone() else {
            return;
        };
        if !(self.enabled)() {
            if service.enabled() {
                service.set_enabled(false);
                if let Some(ship) = logship::global() {
                    ship.set_enabled(false);
                }
            }
            return;
        }
        service.track_main_event(event);
        tauri::async_runtime::spawn(async move {
            let result = service.flush(FlushReason::Manual).await;
            if !result.success {
                tracing::warn!(
                    scope = "Migration",
                    "migration telemetry not sent: {:?}",
                    result.error
                );
            }
        });
    }
}

fn backend(app: &AppHandle<Wry>) -> Arc<dyn Backend> {
    #[cfg(feature = "e2e")]
    if let Some(scripted) = crate::e2e::migration::scripted(app) {
        return scripted;
    }
    Arc::new(electron::ElectronBackend::new(app))
}

/// Shows a status on the migration page.
pub type ShowStatus = Box<dyn Fn(&MigrationStatus) + Send + Sync>;

/// The migration of this launch, managed while it runs and after.
pub struct Migration {
    backend: Arc<dyn Backend>,
    locale: &'static str,
    report: PathBuf,
    status: Mutex<MigrationStatus>,
    attempts: AtomicU32,
    telemetry: Arc<dyn TelemetrySink>,
    /// Shows a status on the page. `None` in tests, which read [`Self::status`].
    show: Option<ShowStatus>,
    /// Runs after a run succeeded: resumes the boot.
    finished: Box<dyn Fn() + Send + Sync>,
}

impl Migration {
    pub fn new(
        backend: Arc<dyn Backend>,
        locale: &'static str,
        data_dir: &Path,
        telemetry: Arc<dyn TelemetrySink>,
        show: Option<ShowStatus>,
        finished: Box<dyn Fn() + Send + Sync>,
    ) -> Self {
        Self {
            backend,
            locale,
            report: data_dir.join(REPORT_FILE),
            status: Mutex::new(status::idle()),
            attempts: AtomicU32::new(0),
            telemetry,
            show,
            finished,
        }
    }

    pub fn status(&self) -> MigrationStatus {
        self.status
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub fn report(&self) -> &Path {
        &self.report
    }

    /// Moves to `next` when `from` accepts the current status, under one lock with the page
    /// update, so updates reach the page in order and two Try again clicks start one run.
    fn transition(&self, from: impl Fn(&MigrationStatus) -> bool, next: MigrationStatus) -> bool {
        let mut current = self.status.lock().unwrap_or_else(PoisonError::into_inner);
        if !from(&current) {
            return false;
        }
        let seq = current.seq + 1;
        *current = MigrationStatus { seq, ..next };
        if let Some(show) = &self.show {
            show(&current);
        }
        true
    }

    /// Starts a run from the idle state (the stage) or after a failure (Try again). False when
    /// a run is going or done.
    pub fn start(self: &Arc<Self>) -> bool {
        self.launch(SecretsMode::Full, |current| {
            matches!(current.state, MigrationState::Idle | MigrationState::Failed)
        })
    }

    /// Sign in again (Secrets rule 1): runs again without the sync secrets, after a failure
    /// that offers it. False otherwise.
    pub fn sign_in_again(self: &Arc<Self>) -> bool {
        self.launch(SecretsMode::SignInAgain, |current| {
            current.state == MigrationState::Failed && current.sign_in_again
        })
    }

    fn launch(
        self: &Arc<Self>,
        mode: SecretsMode,
        from: impl Fn(&MigrationStatus) -> bool,
    ) -> bool {
        let first = status::running(self.locale, &first_update());
        if !self.transition(from, first) {
            return false;
        }
        let this = self.clone();
        std::thread::spawn(move || {
            if this.run_once(mode) {
                (this.finished)();
            }
        });
        true
    }

    /// One run of the backend; true when it succeeded.
    fn run_once(&self, mode: SecretsMode) -> bool {
        let attempt = self.attempts.fetch_add(1, Ordering::SeqCst);
        let prior_failure = attempt > 0 || report_had_prior_failure(&self.report);
        let migration_mode = migration_mode_for(mode, prior_failure);
        let progress = Progress(self);
        let run_telemetry = RunTelemetry {
            inner: &*self.telemetry,
            report: &self.report,
            mode: migration_mode,
            sign_in_again: mode == SecretsMode::SignInAgain,
            started_seen: AtomicBool::new(false),
        };
        let outcome = catch_unwind(AssertUnwindSafe(|| {
            self.backend.run(mode, &progress, &run_telemetry)
        }))
        .unwrap_or_else(|_| {
            // Only emit if `app_state` already transferred Electron's telemetry preference
            // (`migration_started` ran), so a pre-`app_state` panic never leaks before opt-out.
            if run_telemetry.started_seen.load(Ordering::SeqCst) {
                let detail = MigrationEventDetail {
                    event: MigrationEvent {
                        name: MigrationEventName::Failed,
                        duration_ms: 0,
                        item_count: 0,
                        queue_count: 0,
                        error_code: Some("MIGRATION_PANIC".to_owned()),
                    },
                    mode: migration_mode,
                    validation: None,
                    retry_count: u32::from(prior_failure),
                };
                self.telemetry.record(detail.to_telemetry_event());
            }
            Err(MigrationFailure {
                check: "panic".to_owned(),
                details: "the import stopped unexpectedly".to_owned(),
                day_files: Vec::new(),
            })
        });
        match outcome {
            Ok(()) => {
                tracing::info!(scope = "Migration", "first-launch migration done");
                self.transition(running, status::done(self.locale))
            }
            Err(failure) => {
                // The check only: the message can name a vault path.
                tracing::warn!(
                    scope = "Migration",
                    check = failure.check,
                    "first-launch migration failed"
                );
                self.transition(running, status::failed(self.locale, &failure));
                false
            }
        }
    }
}

pub(crate) fn migration_mode_for(mode: SecretsMode, prior_failure: bool) -> MigrationMode {
    if mode == SecretsMode::SignInAgain {
        MigrationMode::SignInRetry
    } else if prior_failure {
        MigrationMode::Retry
    } else {
        MigrationMode::First
    }
}

fn read_verification_report(path: &Path) -> Option<VerificationReport> {
    std::fs::read(path)
        .ok()
        .and_then(|bytes| VerificationReport::parse(&bytes).ok())
}

fn report_had_prior_failure(path: &Path) -> bool {
    read_verification_report(path).is_some_and(|report| report.failure.is_some())
}

struct RunTelemetry<'a> {
    inner: &'a dyn TelemetrySink,
    report: &'a Path,
    mode: MigrationMode,
    sign_in_again: bool,
    started_seen: AtomicBool,
}

impl TelemetrySink for RunTelemetry<'_> {
    fn record(&self, mut event: TelemetryEvent) {
        if event.name == "migration_started" {
            self.started_seen.store(true, Ordering::SeqCst);
        }
        // Production runs arrive via `MigrationEventDetail::to_telemetry_event()` with kernel
        // `migration_mode` and `migration_validation` already populated; preserve those as the
        // single source of truth and only backfill when a test/scripted backend omitted them.
        let dims = event.dimensions.get_or_insert_with(BTreeMap::new);
        dims.entry("migration_mode".to_owned())
            .or_insert_with(|| self.mode.as_str().to_owned());
        if event.name == "migration_completed" && !dims.contains_key("migration_validation") {
            let secrets_mode = self.sign_in_again.then_some(SecretsMode::SignInAgain);
            let validation = if self.sign_in_again {
                MigrationValidation::SignInAgain
            } else {
                read_verification_report(self.report)
                    .map(|report| classify_validation(&report, secrets_mode))
                    .unwrap_or(MigrationValidation::Clean)
            };
            dims.insert(
                "migration_validation".to_owned(),
                validation.as_str().to_owned(),
            );
        }
        self.inner.record(event);
    }
}

/// The phase a run starts in, shown before the backend's first update.
fn first_update() -> ProgressUpdate {
    ProgressUpdate {
        phase: memry_desktop::electron_import::progress::Phase::AppState,
        current: 0,
        total: 1,
        label: String::new(),
    }
}

struct Progress<'a>(&'a Migration);

impl ProgressSink for Progress<'_> {
    fn update(&self, update: ProgressUpdate) {
        let next = status::running(self.0.locale, &update);
        self.0.transition(running, next);
    }
}

fn running(current: &MigrationStatus) -> bool {
    current.state == MigrationState::Running
}

pub fn register_stages() {
    startup::register(
        Stage::Migration,
        "first-launch migration",
        first_launch_migration,
    );
}

fn first_launch_migration(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let backend = backend(app);
    let locale = preboot::locale(app);
    // After the main window shows: a message asked for while the boot runs, before the event
    // loop does, never appears. The check hashes the vaults' Electron databases, so it runs on
    // its own thread. A launch that migrates compares against fingerprints it just took.
    let shown = app.clone();
    let noticed = backend.clone();
    crate::post_reveal::once_window_shown("tell of changes in the previous app", move || {
        std::thread::spawn(move || {
            if let Some(backup) = noticed.take_change_notice() {
                let body = i18n::t(locale, "system:migration.notice.body", &path_args(&backup));
                tell(&shown, locale, "system:migration.notice.title", &body);
            }
        });
    });
    if !backend.needed() {
        return Ok(());
    }
    let data_dir = app.state::<AppPaths>().data_dir.clone();
    let page = app.clone();
    let show = move |status: &MigrationStatus| show_on_page(&page, status);
    let finished = resume_on_main_thread(app.clone(), backend.backup());
    let telemetry_app = app.clone();
    let enabled_app = app.clone();
    let telemetry = LazyTelemetry::new(
        Box::new(move || crate::shell::services::telemetry_started(&telemetry_app)),
        Box::new(move || crate::shell::services::telemetry_enabled(&enabled_app)),
    );
    let migration = Arc::new(Migration::new(
        backend,
        locale,
        &data_dir,
        Arc::new(telemetry),
        Some(Box::new(show)),
        Box::new(finished),
    ));
    app.manage(migration.clone());
    preboot::show_migration(app, status::page_slots(locale)).map_err(|error| {
        CommandError::new(ErrorKind::Internal, "migration_window", error.to_string())
    })?;
    let now_ms = (memry_desktop::launch_timeline::global().uptime_seconds() * 1000.0) as u64;
    telemetry_runtime::mark_migration_started(now_ms);
    startup::suspend_boot();
    migration.start();
    Ok(())
}

fn resume_on_main_thread(app: AppHandle<Wry>, backup: PathBuf) -> impl Fn() + Send + Sync {
    move || {
        let main = app.clone();
        let backup = backup.clone();
        if let Err(error) = app.run_on_main_thread(move || resume(&main, &backup)) {
            tracing::error!(scope = "Migration", "boot not resumed: {error}");
        }
    }
}

/// Runs the rest of the boot in the language of the merged config, then closes the migration
/// window once the main window shows and tells the user where the untouched Electron data is.
fn resume(app: &AppHandle<Wry>, backup: &Path) {
    let locale = relocalize(app);
    let now_ms = (memry_desktop::launch_timeline::global().uptime_seconds() * 1000.0) as u64;
    telemetry_runtime::mark_migration_finished(now_ms);
    let report = app.state::<AppPaths>().data_dir.join(REPORT_FILE);
    let completion::Completion { body, show_report } = completion::message(locale, &report, backup);
    let result = startup::resume_boot(app, Ok(()));
    let preboot = app.get_webview_window(&WindowKind::Preboot.label(0));
    if let Err(failure) = result {
        crate::windows::startup_error::on_startup_failure(app, &failure);
        if let Some(window) = preboot {
            let _ = window.close();
        }
        return;
    }
    let shown = app.clone();
    crate::post_reveal::once_window_shown("close the migration window", move || {
        if let Some(window) = preboot {
            let _ = window.close();
        }
        let title = "system:migration.completed.title";
        if show_report {
            let details = i18n::t(locale, "system:migration.showDetails", &Args::new());
            let close = i18n::t(locale, "menu:window.close", &Args::new());
            let dialog = migration_dialog(&shown, locale, title, &body, MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(details, close));
            dialog.show(move |open_report| {
                if open_report
                    && let Err(error) = crate::commands::migration::migration_open_report(shown)
                {
                    tracing::warn!(
                        scope = "Migration",
                        code = error.code,
                        "report not revealed"
                    );
                }
            });
        } else {
            tell(&shown, locale, title, &body);
        }
    });
}

fn path_args(backup: &Path) -> Args {
    let path = backup.display().to_string();
    Args::from([("path".to_owned(), Arg::from(path.as_str()))])
}

/// The `I18n` stage resolved the locale from an empty config (the OS language); the import
/// merged Electron's `locale` in since. Resolves it again, as that stage does, so the menu, the
/// tray, the main window and telemetry use the user's language from this session on.
fn relocalize(app: &AppHandle<Wry>) -> &'static str {
    let locale = locale_after_import(
        app.state::<Arc<AppConfig>>().inner(),
        &app.state::<Arc<LocaleService>>(),
        sys_locale::get_locale,
    );
    if let Some(service) = app.try_state::<Arc<Service>>() {
        service.set_locale(locale);
    }
    tracing::info!(scope = "Migration", "locale after the migration: {locale}");
    locale
}

/// Switches `live` to the locale `config` now resolves to. The import must merge into this
/// `config` (the managed one), whose cache [`AppConfig::read`] answers from.
fn locale_after_import(
    config: &Arc<AppConfig>,
    live: &LocaleService,
    os_locale: impl FnOnce() -> Option<String>,
) -> &'static str {
    let locale = crate::shell::services::boot_locale(config, os_locale);
    live.switch(locale);
    locale
}

/// A native message naming the Electron data, which never waits for an answer.
/// On macOS it is a sheet of the main window: without a parent, rfd picks the app's first
/// window, which can be a hidden one, and nobody sees the message.
fn tell(app: &AppHandle<Wry>, locale: &str, title: &str, body: &str) {
    migration_dialog(app, locale, title, body, MessageDialogKind::Info)
        .show(|_| tracing::info!(scope = "Migration", "message closed"));
    tracing::info!(scope = "Migration", title, "message shown");
}

fn migration_dialog(
    app: &AppHandle<Wry>,
    locale: &str,
    title: &str,
    body: &str,
    kind: MessageDialogKind,
) -> tauri_plugin_dialog::MessageDialogBuilder<Wry> {
    let mut dialog = app
        .dialog()
        .message(body)
        .title(i18n::t(locale, title, &Args::new()))
        .kind(kind);
    if let Some(main) = app.get_webview_window(&WindowKind::Main.label(0)) {
        dialog = dialog.parent(&main);
    }
    dialog
}

/// `memryMigration.update(status)` on the migration page. `<` is escaped, so no string closes
/// a script; the page writes every string into `textContent`.
pub fn update_script(status: &MigrationStatus) -> String {
    let json = serde_json::to_string(status)
        .unwrap_or_else(|_| "null".to_owned())
        .replace('<', "\\u003c");
    format!("window.memryMigration&&window.memryMigration.update({json})")
}

fn show_on_page(app: &AppHandle<Wry>, status: &MigrationStatus) {
    // Before the page has loaded the script finds no `memryMigration`; the page asks for the
    // status itself once it is filled.
    if let Some(window) = app.get_webview_window(&WindowKind::Preboot.label(0))
        && let Err(error) = window.eval(update_script(status))
    {
        tracing::warn!(scope = "Migration", "migration page not updated: {error}");
    }
}

#[cfg(test)]
mod completion_notice_tests;
#[cfg(test)]
mod tests;
