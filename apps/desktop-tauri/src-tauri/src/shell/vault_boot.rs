//! The vault session's place in the app: built at the `VaultOpen` stage before the window,
//! its events forwarded to the renderer, and the repair prompt for a damaged `data.db`.

use std::path::{Path, PathBuf};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use memry_desktop::ai::proxy::AiProxy;
use memry_desktop::ai::settings::InlineAiStore;
use memry_desktop::attachments::Uploads;
use memry_desktop::editor::{EditorHost, HostEvent};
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
use memry_desktop::vault::consumer::VaultTier;
use memry_desktop::vault::notices::VaultNotices;
use memry_desktop::vault::writeback::{Failure, WriteBackFailed};
use tauri::{AppHandle, Manager, Wry};
use tokio::sync::broadcast::error::RecvError;

use crate::commands::error::{CommandError, ErrorKind};
use crate::commands::vault_index::{send_indexing_status, send_status};
use crate::events::{
    CanvasDeletedEvent, CrdtProviderReadyEvent, CrdtProviderResetEvent, CrdtWriteBackFailedEvent,
    NoteFoldUpdatedEvent, NoteTagsChangedEvent, VaultActivityChangedEvent, VaultErrorEvent,
    VaultIndexProgressEvent, VaultIndexRecoveredEvent, VaultListChangedEvent,
    VaultNoticesChangedEvent, WriteBackFailureReason, announce_links, broadcast,
};
use crate::shell::{dialogs, services};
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
    let notices = VaultNotices::new();
    tier.set_identity(NotesIdentity::noticing(
        store.inner().clone(),
        notices.clone(),
    ));
    tier.register(session);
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
    memry_desktop::templates::legacy::register(session, store.inner().clone(), tier.activity());
    app.manage(tier.activity());
    let notes = NotesService::new(tier.clone(), store.inner().clone());
    notes.register_resume(session);
    register_fold(app, session, &notes, &tier);
    let schemas_changed = app.clone();
    memry_desktop::tags::schema::rename::register_resume(
        &notes,
        &index,
        session,
        Arc::new(move || broadcast(&schemas_changed, NoteTagsChangedEvent)),
    );
    memry_desktop::notes::option_rename::register_resume(&notes, &index, session);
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

/// Serves each open vault's documents to the editor windows (`commands::editor`), tells the
/// windows when a vault's editor goes and when the next one serves, has the vault tier write
/// the file of each note a window edited, has it ask the windows for their typing before an
/// outside edit of their note applies, and asks sync for a pass when a note opens waiting for
/// its server body.
fn register_editor_host(app: &AppHandle<Wry>, session: &Session) {
    // Managed by the `Handlers` stage, which runs before this one.
    let Some(store) = app.try_state::<Arc<DeviceIdentityStore>>() else {
        tracing::error!(
            scope = "editor",
            "no device identity store: vaults open without their editor"
        );
        return;
    };
    let notifier = app.clone();
    // Managed by `register_vault_watcher`, which runs before this one.
    let tier = app
        .try_state::<Arc<VaultTier>>()
        .map(|tier| tier.inner().clone());
    let synced = session.clone();
    let host = EditorHost::new(store.inner().clone(), move |event| match event {
        HostEvent::Reset => broadcast(&notifier, CrdtProviderResetEvent),
        HostEvent::Ready { vault_path } => {
            broadcast(&notifier, CrdtProviderReadyEvent { vault_path });
        }
        HostEvent::Edited { note_id } => match &tier {
            Some(tier) => tier.schedule(&note_id),
            None => tracing::error!(
                scope = "editor",
                note_id,
                "no vault tier: the edit reaches the file on the next open"
            ),
        },
        // A pass's body step pulls the owed bodies. The push request starts one at once, or
        // after its debounce, and waits out a failure's backoff.
        HostEvent::BodyOwed { note_id } => match synced.sync_supervisor() {
            Some(supervisor) => supervisor.request_push(),
            None => tracing::info!(
                scope = "editor",
                note_id,
                "a note waits for its server body until sync runs"
            ),
        },
    });
    host.register(session);
    if let Some(tier) = app.try_state::<Arc<VaultTier>>() {
        tier.set_editor_host(&host);
    }
    app.manage(host);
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

/// The canvas reconcile in the background of every open, as Electron's `reconcileCanvasFiles`,
/// and the canvas delete of a document removed outside the app (Step 30e2).
fn register_canvas_reconcile(app: &AppHandle<Wry>, session: &Session) {
    // Managed by the `Handlers` stage, which runs before this one.
    let Some(store) = app.try_state::<Arc<DeviceIdentityStore>>() else {
        tracing::error!(
            scope = "CanvasReconcile",
            "no device identity store: vaults open without a canvas reconcile"
        );
        return;
    };
    memry_desktop::canvas::reconcile::register(session, store.inner().clone());
    // A canvas document removed outside the app deletes its canvas (`trackExternalCanvasRemoval`).
    // Managed by `register_vault_watcher`, which runs before this one.
    let Some(tier) = app.try_state::<Arc<VaultTier>>() else {
        tracing::error!(
            scope = "CanvasWatch",
            "no vault tier: a canvas document removed outside the app deletes nothing"
        );
        return;
    };
    let events = app.clone();
    tier.set_canvas_gone(memry_desktop::canvas::watch::gone_hook(
        store.inner().clone(),
        Arc::new(move |id| broadcast(&events, CanvasDeletedEvent { id })),
    ));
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
    crate::migration::electron::install_vault_migrator(app, &session);
    register_settings_hook(app, &session);
    if super::terminal_shim::this_launch_may_refresh() {
        super::terminal_shim::register(&session, memrynote_cli::shim::ShimOptions::current);
    }
    // Locked files read-only on disk at each open, before the watcher starts (Step 14e-2b).
    memry_desktop::locks::register(&session);
    register_vault_watcher(app, &session);
    register_editor_host(app, &session);
    register_large_files(app, &session);
    register_uploads(app, &session);
    register_task_defaults(app, &session);
    register_canvas_reconcile(app, &session);
    super::inbox_jobs::register(app, &session);
    crate::ml_worker::register(app, &session);
    crate::reminders::register(app, &session);
    crate::commands::calendar_ics::register(app, &session);
    crate::commands::calendar_google::register(app, &session);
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
    services::mark_phase(app, LaunchPhase::VaultOpenReady);
    match outcome {
        StartupOutcome::Opened(opened) => {
            let root = opened.vault.path.to_string_lossy().into_owned();
            services::set_vault_root(app, Some(root.clone()));
            *startup.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(root);
        }
        StartupOutcome::Picker => {}
        StartupOutcome::Failed { path, error } => {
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
            tracing::warn!(path = %path.display(), %error, "the vault stays closed; the picker shows");
        }
    });
    Ok(())
}

static APP: OnceLock<AppHandle<Wry>> = OnceLock::new();

/// A query hit `SQLITE_CORRUPT` with the vault open (`log_failure` sees a `storage_corrupt`
/// failure). Offers the same repair once per app session, off the calling thread. Does
/// nothing before the session exists.
pub fn offer_runtime_repair_if_ready() {
    let Some(app) = APP.get() else { return };
    let app = app.clone();
    std::thread::spawn(move || {
        let Some(session) = app.try_state::<Session>() else {
            return;
        };
        let Some(prompt) = app.try_state::<RepairPrompt>() else {
            return;
        };
        match prompt.0.offer_for_open_vault(&session, &asker(&app)) {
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
                SessionEvent::Error { message } => broadcast(&app, VaultErrorEvent { message }),
                SessionEvent::IndexRecovered { reason } => broadcast(
                    &app,
                    VaultIndexRecoveredEvent {
                        reason: index_recovery_reason(&reason).to_owned(),
                        detail: reason,
                    },
                ),
                SessionEvent::ListChanged => broadcast(&app, VaultListChangedEvent),
                SessionEvent::Opened { source, path } => {
                    services::set_vault_root(&app, Some(path));
                    if let Some(open) = app.state::<Session>().current() {
                        crate::shell::lock_events::opened(&app, &open);
                    }
                    // The launch's own open is not a user action.
                    if let Some(source) = source_name(source) {
                        track_vault(&app, "vault_opened", "opened", source);
                    }
                }
                SessionEvent::Created { .. } => {
                    track_vault(&app, "vault_created", "created", "create")
                }
                // The projection owners report these (Step 13).
                SessionEvent::ProjectionReconcileFailed { .. } => {}
            }
        }
    });
}

fn source_name(source: OpenSource) -> Option<&'static str> {
    match source {
        OpenSource::Startup => None,
        OpenSource::Select => Some("select"),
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
