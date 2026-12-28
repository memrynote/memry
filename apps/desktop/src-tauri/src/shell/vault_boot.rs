//! The vault session's place in the app: built at the `VaultOpen` stage before the window,
//! its events forwarded to the renderer, and the repair prompt for a damaged `data.db`.

use std::path::{Path, PathBuf};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use memry_desktop::ai::proxy::AiProxy;
use memry_desktop::ai::settings::InlineAiStore;
use memry_desktop::attachments::Uploads;
use memry_desktop::fold::agent::FoldAgents;
use memry_desktop::fold::service::FoldService;
use memry_desktop::large_file::LargeFiles;
use memry_desktop::launch_env::LaunchEnv;
use memry_desktop::launch_timeline::LaunchPhase;
use memry_desktop::locale::LocaleService;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::index::{IndexReport, NoteIndex};
use memry_desktop::notes::service::NotesService;
use memry_desktop::paths::AppPaths;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::session::OpenStage;
use memry_desktop::session::prompt::{self, Asker, RecoveryPrompt};
use memry_desktop::session::response::index_recovery_reason;
use memry_desktop::session::{OpenSource, Session, SessionEvent, StartupOutcome};
use memry_desktop::settings::SettingsService;
use memry_desktop::telemetry::service::Service;
use memry_desktop::vault::config::settings::presentation;
use memry_desktop::vault::consumer::VaultTier;
use memry_desktop::vault::notices::VaultNotices;
use memry_desktop::vault::writeback::{Failure, WriteBackFailed};
use tauri::{AppHandle, Manager, Runtime, Wry};
use tokio::sync::broadcast::error::RecvError;

use crate::commands::error::{CommandError, ErrorKind};
use crate::commands::vault_index::{send_indexing_status, send_status};
use crate::events::{
    CrdtWriteBackFailedEvent, NoteFoldUpdatedEvent, NoteTagsChangedEvent,
    VaultActivityChangedEvent, VaultConfigChangedEvent, VaultErrorEvent, VaultIndexProgressEvent,
    VaultIndexRecoveredEvent, VaultListChangedEvent, VaultNoticesChangedEvent,
    WriteBackFailureReason, announce_links, broadcast,
};
use crate::shell::{dialogs, editor_boot, services, telemetry_runtime};
use crate::shutdown::ShutdownService;
use crate::startup::{self, Stage};

pub use memry_desktop::registry::CONFIG_FILE;

/// The vault the window is created for, read by `create_main_window`.
#[derive(Default)]
pub struct StartupVault(Mutex<Option<String>>);

impl StartupVault {
    pub fn get(&self) -> Option<String> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

/// A vault whose `data.db` is damaged at launch: the user is asked once the window exists,
/// because a dialog cannot block the main thread that `setup` runs on.
#[derive(Default)]
struct PendingRepair(Mutex<Option<PathBuf>>);

/// The one prompt of this app session, shared by the launch, the picker commands and the
/// runtime signal.
pub struct RepairPrompt(pub RecoveryPrompt);

struct DialogAsker(AppHandle<Wry>);

impl Asker for DialogAsker {
    fn confirm_repair(&self, data_db: &Path) -> bool {
        let locale = self.0.state::<Arc<LocaleService>>().get();
        let text = prompt::text(locale);
        dialogs::confirm(
            &self.0,
            &text.title,
            &text.message,
            &prompt::detail(locale, data_db),
            &text.repair,
            &text.later,
        )
    }
}

pub fn asker(app: &AppHandle<Wry>) -> impl Asker + use<> {
    DialogAsker(app.clone())
}

/// Seeds a vault's settings from its `config.json` preferences when it opens. A failure is
/// logged and never blocks the open: the settings read as defaults. The inline AI key read for
/// the vault is dropped with its close, and every provider request of inline chat ends.
fn register_settings_hook(app: &AppHandle<Wry>, session: &Session) {
    let inline_ai = app.state::<Arc<InlineAiStore>>().inner().clone();
    session.on_close("ai-inline", Arc::new(move |_| inline_ai.forget()));
    app.state::<Arc<AiProxy>>().register(session);
    let settings = app.state::<SettingsService>().inner().clone();
    session.on_open(
        "settings",
        OpenStage::Settings,
        Arc::new(move |vault| {
            if let Err(error) = settings.on_open(vault) {
                tracing::warn!(
                    scope = "Settings",
                    "vault settings were not seeded: {error}"
                );
            }
            Ok(())
        }),
    );
}

/// Starts the vault watcher and its consumer with every open and stops them with every close, with
/// the notes identity (Step 13d) naming the note of each file. The tier is managed so the app's own
/// file operations reach its own-write record and its row lane, and the notes service (Step 13f)
/// over it, whose row facts become the note events. The note index follows the tier's facts in the
/// background of every open, broadcasts the progress of each open's pass, the vault status whenever
/// its indexing changes, and the links each pass committed, and is managed for `vault_reindex`. A
/// tag, field or option rename an earlier run did not finish is finished once each open's walk ends
/// (Step 13j-4, 13j-3d, #3517). The pre-sync template files import as the vault opens (Step 13l),
/// into its activity log. The note fold starts with every open and stops with every close (Step
/// 14h). The identity raises the vault's notices, the watch limit its consumer hits included (Step
/// 14l). The note embedding lane follows the tier's facts (Step 23).
fn register_vault_watcher(app: &AppHandle<Wry>, session: &Session) {
    // Managed by the `Handlers` stage, which runs before this one.
    let Some(store) = app.try_state::<Arc<DeviceIdentityStore>>() else {
        tracing::error!(
            scope = "vault_consumer",
            "no device identity store: vaults open without file watching"
        );
        return;
    };
    let tier = VaultTier::new(store.inner().clone());
    tier.set_telemetry(services::telemetry(app));
    let notices = VaultNotices::new();
    tier.set_identity(NotesIdentity::noticing(
        store.inner().clone(),
        notices.clone(),
    ));
    tier.register(session);
    forward_config_changes(app.clone(), session, &tier);
    notices.register(session);
    memry_desktop::electron_import::orchestrator::reimport::register_notice(&notices, session);
    forward_notice_changes(app.clone(), notices.subscribe());
    app.manage(notices);
    let reporter = app.clone();
    let announcer = app.clone();
    let lander = app.clone();
    let indexed = session.clone();
    let index = NoteIndex::new(
        tier.clone(),
        move |report| match report {
            IndexReport::Progress(step) => {
                broadcast(&reporter, VaultIndexProgressEvent::from(step));
            }
            IndexReport::Indexing => {
                send_indexing_status(&reporter);
                drain_deferred_embeddings(&reporter, &indexed);
            }
            IndexReport::TagsDefined => broadcast(&reporter, NoteTagsChangedEvent),
        },
        move |links| announce_links(&announcer, links),
        move |note_id| crate::shell::journal_events::landed(&lander, note_id),
    );
    index.register(session);
    crate::ml_worker::register_embedding_lane(app, session, &index, &tier);
    app.manage(index.clone());
    register_flushes(app, &tier, session);
    forward_writeback_failures(app.clone(), tier.subscribe_failures());
    forward_activity_changes(app.clone(), tier.activity().subscribe());
    memry_desktop::electron_import::templates_legacy::register(
        session,
        store.inner().clone(),
        tier.activity(),
    );
    app.manage(tier.activity());
    let notes = NotesService::new(tier.clone(), store.inner().clone());
    notes.register(session);
    register_fold(app, session, &notes, &tier);
    let schemas_changed = app.clone();
    memry_desktop::tags::schema::rename::register_resume(
        &notes,
        &index,
        session,
        Arc::new(move || broadcast(&schemas_changed, NoteTagsChangedEvent)),
    );
    crate::shell::option_renames::register(app, &notes, &index, session);
    crate::shell::note_events::forward(app.clone(), tier.subscribe());
    crate::shell::lock_events::forward(app.clone(), tier.subscribe());
    crate::shell::journal_events::forward(app.clone(), tier.subscribe());
    app.manage(notes);
    app.manage(tier);
}

/// The open's build or a `vault_reindex` ended: the notes it left marked are embedded now
/// ([`memry_desktop::embedding::projector::drain_deferred`]).
fn drain_deferred_embeddings(app: &AppHandle<Wry>, session: &Session) {
    if let Some(index) = app.try_state::<Arc<NoteIndex>>() {
        memry_desktop::embedding::projector::drain_deferred(session, &index);
    }
}

/// The note fold, its model runs on the agents `services` manages (the `Handlers` stage, before
/// this one), and the notes the vault tier writes for its regeneration.
fn register_fold(
    app: &AppHandle<Wry>,
    session: &Session,
    notes: &Arc<NotesService>,
    tier: &Arc<VaultTier>,
) {
    let (Some(settings), Some(agents)) = (
        app.try_state::<SettingsService>(),
        app.try_state::<Arc<FoldAgents>>(),
    ) else {
        tracing::error!(
            scope = "note_fold",
            "no settings or agents: notes do not fold"
        );
        return;
    };
    let updated = app.clone();
    let fold = FoldService::new(
        notes.clone(),
        tier.store(),
        settings.inner().clone(),
        agents.inner().clone(),
        tauri::async_runtime::handle().inner().clone(),
        Arc::new(move |note_id: &str| {
            broadcast(
                &updated,
                NoteFoldUpdatedEvent {
                    note_id: note_id.to_owned(),
                },
            );
        }),
    );
    fold.register(session);
    fold.watch(tier.subscribe());
    app.manage(fold);
}

/// The large-file viewer's sessions, every one closed with the vault (Step 14g).
fn register_large_files(app: &AppHandle<Wry>, session: &Session) {
    let files = LargeFiles::new();
    files.register(session);
    app.manage(files);
}

/// The Inbox seeded at every open, as Electron's `ensureDefaultTaskProject` (Step 21).
fn register_task_defaults(app: &AppHandle<Wry>, session: &Session) {
    // Managed by the `Handlers` stage, which runs before this one.
    let Some(store) = app.try_state::<Arc<DeviceIdentityStore>>() else {
        tracing::error!(
            scope = "tasks",
            "no device identity store: vaults open without an Inbox seed"
        );
        return;
    };
    memry_desktop::tasks::defaults::register(session, store.inner().clone());
}

/// The chunked attachment uploads, ended with the vault and swept at its next open (14f-2).
fn register_uploads(app: &AppHandle<Wry>, session: &Session) {
    let uploads = Uploads::new();
    uploads.register(session);
    app.manage(uploads);
}

/// The vault's quit steps (`VaultTier::quit_steps`): `flush-writebacks`, `flush-activity-log`
/// and `close-snapshots`.
fn register_flushes(app: &AppHandle<Wry>, tier: &Arc<VaultTier>, session: &Session) {
    // Managed by the `Handlers` stage, which runs before this one.
    let Some(shutdown) = app.try_state::<ShutdownService>() else {
        tracing::error!(
            scope = "vault_writeback",
            "no shutdown service: a quit does not wait for the write-back"
        );
        return;
    };
    for (step, run) in tier.quit_steps(session) {
        if let Err(error) = shutdown.register(step, run) {
            tracing::error!(scope = "vault_writeback", "{error}");
        }
    }
}

/// A settings write can stop and join the watcher. Never wait for its publication lock
/// on the watcher's thread. A lagged receiver still gets the latest reread request.
pub fn forward_config_changes<R: Runtime>(app: AppHandle<R>, session: &Session, tier: &VaultTier) {
    let mut changes = presentation::subscribe(session, tier);
    let session = session.clone();
    std::thread::spawn(move || {
        loop {
            match changes.blocking_recv() {
                Ok(hint) => hint.refresh(&session, |settings| {
                    broadcast(&app, VaultConfigChangedEvent(settings));
                }),
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => break,
            }
        }
    });
}

/// A missed notice is one refetch fewer: the next one refetches everything.
fn forward_activity_changes(
    app: AppHandle<Wry>,
    mut changes: tokio::sync::broadcast::Receiver<()>,
) {
    std::thread::spawn(move || {
        while let Ok(()) | Err(RecvError::Lagged(_)) = changes.blocking_recv() {
            broadcast(&app, VaultActivityChangedEvent);
        }
    });
}

fn forward_notice_changes(app: AppHandle<Wry>, mut changes: tokio::sync::broadcast::Receiver<()>) {
    std::thread::spawn(move || {
        while let Ok(()) | Err(RecvError::Lagged(_)) = changes.blocking_recv() {
            broadcast(&app, VaultNoticesChangedEvent);
        }
    });
}

fn forward_writeback_failures(
    app: AppHandle<Wry>,
    mut failures: tokio::sync::broadcast::Receiver<WriteBackFailed>,
) {
    std::thread::spawn(move || {
        loop {
            match failures.blocking_recv() {
                Ok(WriteBackFailed {
                    note_id,
                    title,
                    reason,
                }) => {
                    let reason = match reason {
                        Failure::Write => WriteBackFailureReason::Write,
                        Failure::Frontmatter => WriteBackFailureReason::Frontmatter,
                    };
                    broadcast(
                        &app,
                        CrdtWriteBackFailedEvent {
                            note_id,
                            title,
                            reason,
                        },
                    );
                }
                Err(RecvError::Lagged(missed)) => tracing::warn!(
                    scope = "vault_writeback",
                    missed,
                    "write-back failure notices were dropped"
                ),
                Err(RecvError::Closed) => break,
            }
        }
    });
}

pub fn register_stages() {
    startup::register(Stage::VaultOpen, "open the last vault", open_last_vault);
    startup::register(
        Stage::Schedulers,
        "offer vault repair",
        offer_startup_repair,
    );
}

fn open_last_vault(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let _ = APP.set(app.clone());
    let paths = app.state::<AppPaths>();
    std::fs::create_dir_all(&paths.data_dir).map_err(|error| {
        CommandError::new(ErrorKind::Storage, "app_data_dir", error.to_string())
    })?;
    // Loaded by the `I18n` stage, which needs it for the language.
    let config = app.state::<Arc<AppConfig>>().inner().clone();
    let session = Session::new(VaultRegistry::new(config));
    if app
        .try_state::<services::PreviousCrash>()
        .is_some_and(|c| c.0)
    {
        session.mark_previous_crash();
    }
    crate::migration::electron::install_vault_migrator(app, &session);
    session.use_device_identity(app.state::<Arc<DeviceIdentityStore>>().inner().clone());
    register_settings_hook(app, &session);
    if super::terminal_shim::this_launch_may_refresh() {
        super::terminal_shim::register(&session, memrynote_cli::shim::ShimOptions::current);
    }
    // Locked files read-only on disk at each open, before the watcher starts (Step 14e-2b).
    memry_desktop::locks::register(&session);
    register_vault_watcher(app, &session);
    editor_boot::register_editor_host(app, &session);
    register_large_files(app, &session);
    register_uploads(app, &session);
    register_task_defaults(app, &session);
    crate::commands::canvas::register_canvas_hooks(app, &session);
    let flush = crate::events::watch_canvas_updates(app, &session);
    if let Err(error) = app
        .state::<ShutdownService>()
        .register("stop-schedulers", flush)
    {
        tracing::error!(scope = "CanvasEvents", "{error}");
    }
    super::inbox_jobs::register(app, &session);
    crate::ml_worker::register(app, &session);
    crate::reminders::register(app, &session);
    crate::commands::calendar_ics::register(app, &session);
    crate::commands::calendar_eventkit::register(app, &session);
    super::calendar_push::register(app, &session);
    // Subscribed before the first open, so the launch's own events reach the renderer's
    // listeners; the renderer reads `status()` once after it subscribes.
    forward_events(app.clone(), session.subscribe());
    app.manage(session.clone());
    app.manage(RepairPrompt(RecoveryPrompt::default()));
    app.manage(PendingRepair::default());

    let env = app.state::<LaunchEnv>();
    let startup = StartupVault::default();
    services::mark_phase(app, LaunchPhase::VaultOpenStart);
    let outcome = session.open_startup(&env);
    match outcome {
        StartupOutcome::Opened(opened) => {
            services::mark_phase(app, LaunchPhase::VaultOpenReady);
            let root = opened.vault.path.to_string_lossy().into_owned();
            services::set_vault_root(app, Some(root.clone()));
            *startup.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(root);
        }
        StartupOutcome::Picker => {}
        StartupOutcome::Failed { path, error } => {
            if let Some(service) = services::telemetry(app) {
                telemetry_runtime::emit_auto_open_failed(&service, &error);
            }
            // The picker shows either way; a damaged database is offered repair below.
            if matches!(error, memry_desktop::session::SessionError::Corrupt { .. }) {
                let pending = app.state::<PendingRepair>();
                *pending.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(path);
            }
        }
    }
    app.manage(startup);
    Ok(())
}

fn offer_startup_repair(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let pending = app.state::<PendingRepair>();
    let Some(path) = pending
        .0
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take()
    else {
        return Ok(());
    };
    let app = app.clone();
    std::thread::spawn(move || {
        let session = app.state::<Session>().inner().clone();
        let prompt = &app.state::<RepairPrompt>().0;
        let outcome = prompt.open_with_offer(&session, &asker(&app), &path, || {
            session.open(&path, OpenSource::Startup)
        });
        if let Err(error) = outcome {
            tracing::warn!(code = %CommandError::from_core(&error).code, "the vault stays closed; the picker shows");
        }
    });
    Ok(())
}

static APP: OnceLock<AppHandle<Wry>> = OnceLock::new();

/// A query hit `SQLITE_CORRUPT` with the vault open (`log_failure` sees a `storage_corrupt`
/// failure). Offers the same repair once per app session, off the calling thread. Does
/// nothing before the session exists.
pub fn offer_runtime_repair_if_ready() {
    offer_runtime_repair_for(None);
}

fn offer_runtime_repair_for(expected_data_db: Option<PathBuf>) {
    let Some(app) = APP.get() else { return };
    let app = app.clone();
    std::thread::spawn(move || {
        let Some(session) = app.try_state::<Session>() else {
            return;
        };
        let Some(prompt) = app.try_state::<RepairPrompt>() else {
            return;
        };
        match prompt
            .0
            .offer_for_open_vault_if(&session, &asker(&app), expected_data_db.as_deref())
        {
            Some(Err(error)) => tracing::error!(%error, "the mid-session repair failed"),
            Some(Ok(_)) => tracing::info!("the vault was repaired and reopened"),
            None => {}
        }
    });
}

fn forward_events(app: AppHandle<Wry>, events: Receiver<SessionEvent>) {
    std::thread::spawn(move || {
        for event in events {
            match event {
                SessionEvent::StatusChanged(status) => {
                    let is_open = status.is_open;
                    send_status(&app, status);
                    crate::windows::main_window::on_vault_status(&app, is_open);
                    // The keyboard rebinds belong to the vault, so the menu follows it.
                    crate::menu::apply(&app, false);
                    if let Err(error) = crate::tray::apply_from_settings(&app) {
                        tracing::warn!(scope = "Tray", "could not apply the tray setting: {error}");
                    }
                    // After the tray: registering a shortcut and the login item are slower, and
                    // the tray must follow the vault as soon as the status changes.
                    crate::shortcuts::apply_from_settings(&app);
                    // The drafts and the tab's edge live in the vault.
                    crate::windows::edge_tab::refresh(&app);
                    if is_open {
                        crate::autostart::on_vault_opened(&app);
                    }
                }
                SessionEvent::Error { message, on_board } => {
                    if !on_board {
                        broadcast(&app, VaultErrorEvent { message });
                    }
                }
                SessionEvent::IndexRecovered { reason } => broadcast(
                    &app,
                    VaultIndexRecoveredEvent {
                        reason: index_recovery_reason(&reason).to_owned(),
                        detail: reason,
                    },
                ),
                SessionEvent::ListChanged => broadcast(&app, VaultListChangedEvent),
                SessionEvent::Opened {
                    source,
                    path,
                    newly_registered,
                } => {
                    let remote = source == OpenSource::Switch
                        && telemetry_runtime::take_remote_download(&path);
                    services::set_vault_root(&app, Some(path));
                    if let Some(open) = app.state::<Session>().current() {
                        crate::shell::lock_events::opened(&app, &open);
                    }
                    if source == OpenSource::Select && newly_registered {
                        track_vault(&app, "vault_created", "created", "select");
                    }
                    let source = if remote {
                        Some("download-remote")
                    } else {
                        source_name(source)
                    };
                    if let Some(source) = source {
                        track_vault(&app, "vault_opened", "opened", source);
                    }
                }
                SessionEvent::Created { .. } => {
                    track_vault(&app, "vault_created", "created", "create")
                }
                // The projection owners report these (Step 13).
                SessionEvent::ProjectionReconcileFailed { .. } => {}
                SessionEvent::DataCorruptionDetected { path } => {
                    tracing::error!(
                        scope = "Storage",
                        %path,
                        "background integrity check detected data.db corruption"
                    );
                    offer_runtime_repair_for(Some(PathBuf::from(path)));
                }
            }
        }
    });
}

pub fn source_name(source: OpenSource) -> Option<&'static str> {
    match source {
        OpenSource::Startup => Some("auto"),
        OpenSource::Select | OpenSource::Move => Some("select"),
        OpenSource::Switch => Some("switch"),
        OpenSource::Create => Some("create"),
    }
}

fn track_vault(app: &AppHandle<Wry>, name: &str, action: &str, source: &str) {
    let Some(telemetry) = services::telemetry(app) else {
        return;
    };
    let mut event = Service::event(name, "vault", action);
    event.source = Some(source.to_owned());
    event.result = Some("success".to_owned());
    telemetry.track(event);
}
