//! The open sequence, in the stage order of `vault/index.ts:613-968`.

use std::panic::AssertUnwindSafe;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use memry_core::api::auth::ensure_device_identity;
use memry_core::api::errors::{AuthError, SecureStoreError, StorageError};
use memry_core::api::vault::Vault;
use memry_core::domain::notes::identity::Origin;
use memry_core::storage::OpenOptions;
use memry_core::storage::recovery_prune::prune_settled;
use memry_core::sync::attachments::queue::VaultFiles;
use uuid::Uuid;

use super::projection::{CancelToken, DEFAULT_QUEUE_LIMIT, ProjectionRuntime};
use super::response::MovesRecovered;
use super::{
    Open, OpenSource, OpenStage, OpenVault, Session, SessionError, SessionEvent, SessionStatus,
    VaultMigrator, VaultOpened, lock,
};
use crate::registry::vaults::basename;
use crate::seams::secure_store::DeviceIdentityStore;
use crate::sync::attachments::vault_files::DesktopVaultFiles;
use crate::sync::first_sync_running::FirstSyncRunning;
use crate::vault::config::{applied_exclude_patterns, invalidate_vault_config_cache};
use crate::vault::init::{CountLimits, count_markdown_files, init_vault, is_vault_initialized};
use crate::vault::kept_copies::show_ownerless as show_kept_copies;
use crate::vault::move_journal::sweep as sweep_moves;
use crate::vault::notices::VaultNotice;

/// Settled `data.db.corrupt-*` quarantines kept. Core decides which are settled
/// ([`prune_settled`]); this only says how many of those to keep.
const KEEP_SETTLED_QUARANTINES: usize = 2;

/// `<vault>/.memry/core`: where the core databases live. The Electron `.memry/data.db` and
/// `index.db` beside it are never opened.
pub(super) fn core_dir(vault: &Path) -> PathBuf {
    vault.join(".memry").join("core")
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// `initVault` for a folder with no `.memry` yet, then `.memry/core/` (mode 0700 on Unix),
/// which proves the folder is writable. The init comes first: afterwards `.memry` exists and
/// the folder would read as initialised.
pub(crate) fn prepare_core_dir(
    path: &Path,
    migrate: Option<&VaultMigrator>,
) -> Result<PathBuf, SessionError> {
    if !path.is_dir() {
        return Err(SessionError::Invalid(
            "Selected path is not a valid directory".into(),
        ));
    }
    // The previous app's data moves in before anything creates a core over it (Step 37).
    if let Some(migrate) = migrate {
        migrate(path)?;
    }
    if !is_vault_initialized(path) {
        init_vault(path).map_err(|err| match err.kind() {
            std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ReadOnlyFilesystem => {
                SessionError::Invalid(format!("No write permission for selected directory: {err}"))
            }
            _ => SessionError::Storage(StorageError::Failed {
                what: format!("could not initialise the vault: {err}"),
            }),
        })?;
    }
    let core = core_dir(path);
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(&core).map_err(|err| match err.kind() {
        std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::ReadOnlyFilesystem => {
            SessionError::Invalid(format!("No write permission for selected directory: {err}"))
        }
        // Anything else (a share that went away, an I/O error) may pass; not the vault's fault.
        _ => SessionError::Storage(StorageError::Failed {
            what: format!("could not create {}: {err}", core.display()),
        }),
    })?;
    Ok(core)
}

/// What the core was created over, for the note identity: a core created over Electron's
/// `data.db` is never imported (Step 36 answers `NativeFirst`), so no file of it gets a new note
/// id. Every open records it unless it is there, so a core whose first open stopped before this
/// gets it at the next one. A core with Electron's database beside it when this first runs
/// counts as created over it. The row is also the fact that this app opened the core, which
/// keeps a rerun of the Electron import from replacing it (`electron_import::orchestrator`), so a
/// core that cannot record it does not open.
pub(super) fn record_origin(path: &Path, vault: &Vault) -> Result<(), StorageError> {
    let origin = if path.join(".memry").join("data.db").is_file() {
        Origin::OverElectron
    } else {
        Origin::Native
    };
    vault.record_origin(origin)
}

impl Session {
    /// Subscribe before the first open. Recovery queues behind the open or switch, so even
    /// an answer arriving just after the deadline sees the pending work of the current vault.
    pub fn use_device_identity(&self, store: Arc<DeviceIdentityStore>) {
        let weak = Arc::downgrade(&self.inner);
        store.subscribe_recovered(move || {
            if let Some(inner) = weak.upgrade() {
                Session { inner }.resume_open();
            }
        });
        lock(&self.inner.hooks).identity = Some(store);
    }

    fn identity_locked(&self) -> bool {
        let store = lock(&self.inner.hooks).identity.clone();
        let Some(store) = store else { return false };
        // Only a transient lock defers the hooks. Other failures keep their usual reporting.
        matches!(
            ensure_device_identity(store),
            Err(AuthError::SecureStore {
                source: SecureStoreError::Locked
            })
        )
    }

    fn resume_open(&self) {
        let _queue = lock(&self.inner.lifecycle);
        let (view, runtime) = {
            let state = lock(&self.inner.state);
            let Some(open) = state.open.as_ref().filter(|open| open.waiting_for_identity) else {
                return;
            };
            (open.view.clone(), open.runtime.clone())
        };
        if self
            .inner
            .shutdown
            .load(std::sync::atomic::Ordering::SeqCst)
            || self.identity_locked()
        {
            return;
        }
        self.run_open_hooks(&view, |stage| {
            stage != OpenStage::Local && stage.before_open()
        });
        let status = {
            let mut state = lock(&self.inner.state);
            state
                .open
                .as_mut()
                .expect("lifecycle held")
                .waiting_for_identity = false;
            state.status()
        };
        self.emit(SessionEvent::StatusChanged(status));
        self.start_services(&view, &runtime);
    }

    pub(super) fn open_locked(
        &self,
        path: &Path,
        source: OpenSource,
    ) -> Result<VaultOpened, SessionError> {
        if lock(&self.inner.state).open.is_some() {
            return Err(SessionError::AlreadyOpen);
        }
        self.ensure_not_held(path)?;
        let started = Instant::now();
        // Start from disk, never from what the previously open vault left in the cache.
        invalidate_vault_config_cache();
        let core = prepare_core_dir(path, self.vault_migrator().as_ref())?;
        let path_text = path.to_string_lossy().into_owned();

        let data_db = core.join("data.db");
        let force_sync_check = self.should_force_sync_integrity_check();
        let mut missing = None;
        let vault = Vault::open_reporting(
            core.to_string_lossy().into_owned(),
            OpenOptions {
                verify_integrity: true,
                trust_clean_close: !force_sync_check,
                ..Default::default()
            },
            |warning| missing = Some(warning),
        )
        .map_err(|error| match error {
            StorageError::Corrupt { .. } => {
                if force_sync_check {
                    self.clear_previous_crash();
                }
                SessionError::Corrupt {
                    path: data_db.to_string_lossy().into_owned(),
                }
            }
            other => SessionError::Storage(other),
        })?;
        if force_sync_check {
            self.clear_previous_crash();
        }
        let data_integrity_deferred = vault.integrity_deferred();
        record_origin(path, &vault)?;
        let files: Arc<dyn VaultFiles> = Arc::new(DesktopVaultFiles::new(path.to_path_buf()));
        let (search, index_reason, index_integrity_deferred) =
            vault.search_reporting_with(Some(files), !force_sync_check)?;
        if let Some(reason) = &index_reason {
            self.emit(SessionEvent::IndexRecovered {
                reason: reason.clone(),
            });
        }
        tracing::info!(elapsed = ?started.elapsed(), "vault core stages done");

        match prune_settled(&data_db, KEEP_SETTLED_QUARANTINES) {
            Ok(0) => {}
            Ok(removed) => tracing::info!(removed, "pruned settled data.db quarantines"),
            Err(error) => tracing::warn!(%error, "could not prune data.db quarantines"),
        }

        let exclude = applied_exclude_patterns(path, &vault);
        let counted = count_markdown_files(path, &exclude, CountLimits::DEFAULT);
        // Before any open hook, so before the watcher: a folder move a crash interrupted is put
        // back or shown, and its notes are never reported removed.
        let swept = sweep_moves(path, &counted.staging);
        let moves_recovered = swept.changed().then(|| {
            tracing::warn!(
                undone = swept.undone,
                conflict_copies = swept.conflict_copies.len(),
                kept = swept.kept.len(),
                shown = swept.shown.len(),
                "swept interrupted folder moves"
            );
            let count = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);
            MovesRecovered {
                id: Uuid::new_v4().simple().to_string(),
                undone: count(swept.undone),
                conflict_copies: count(swept.conflict_copies.len()),
                kept_folders: count(swept.kept.len()),
                shown_folders: count(swept.shown.len()),
            }
        });
        // Before the watcher too: a kept note's copy no kept note owns is shown
        // (`vault::kept_copies`); a store that cannot tell keeps it hidden.
        let shown_kept = show_kept_copies(path, &counted.kept, &mut |note| {
            vault.note_files().by_path(note).map_or(true, |row| {
                row.is_some_and(|row| row.content_hash.is_none())
            })
        });
        let note_count = if moves_recovered.is_some() || !shown_kept.is_empty() {
            count_markdown_files(path, &exclude, CountLimits::DEFAULT).count
        } else {
            counted.count
        };
        // The sandbox stays out of the vault list and out of "last vault", so a relaunch lands
        // back on the user's own vault (`vault/index.ts:1013`).
        let recorded = if self.inner.registry.is_sandbox(path) {
            Ok((None, false))
        } else {
            self.inner
                .registry
                .record_open(&path_text, now_ms(), note_count)
                .map(|(stored, newly_registered)| (Some(stored), newly_registered))
        };
        let (stored, newly_registered) = match recorded {
            Ok(result) => result,
            Err(error) => {
                tracing::error!(%error, "the vault registry was not updated");
                self.emit(SessionEvent::Error {
                    message: format!("The vault list could not be saved: {error}"),
                    on_board: false,
                });
                (None, false)
            }
        };
        if stored.is_some() {
            let server_id = vault.server_vault_id().unwrap_or_else(|error| {
                tracing::warn!(%error, "the vault's server id could not be read");
                None
            });
            if let Err(error) =
                self.inner
                    .registry
                    .stamp_vault_uuid(&path_text, server_id.as_deref(), &vault.id())
            {
                tracing::warn!(%error, "the vault id was not stamped on the registry entry");
            }
        }

        let view = OpenVault {
            path: path.to_path_buf(),
            vault_id: vault.id(),
            name: stored
                .as_ref()
                .map_or_else(|| basename(&path_text), |s| s.name.clone()),
            vault: Arc::new(vault),
            search,
            first_sync: FirstSyncRunning::default(),
        };
        let projectors = lock(&self.inner.projectors).clone();
        let runtime = Arc::new(
            ProjectionRuntime::start(projectors, DEFAULT_QUEUE_LIMIT).map_err(|err| {
                SessionError::Storage(StorageError::Failed {
                    what: format!("could not start the projection lanes: {err}"),
                })
            })?,
        );

        let waiting_for_identity = self.identity_locked();
        self.run_open_hooks(&view, |stage| {
            stage == OpenStage::Local || (!waiting_for_identity && stage.before_open())
        });
        if let Some(warning) = missing {
            let board = lock(&self.inner.hooks).notices.clone();
            let on_board = board.is_some_and(|board| {
                board.raise(
                    path,
                    VaultNotice::MissingQuarantine {
                        name: warning.name().to_owned(),
                    },
                )
            });
            self.emit(SessionEvent::Error {
                message: warning.to_string(),
                on_board,
            });
            warning.acknowledge();
        }
        let integrity = Arc::new(super::integrity::IntegrityState::new(
            data_integrity_deferred,
            index_integrity_deferred,
        ));
        let mut background = Vec::new();
        if (data_integrity_deferred || index_integrity_deferred)
            && let Some(handle) = self.spawn_background_integrity_check(
                core,
                data_integrity_deferred,
                index_integrity_deferred,
                runtime.cancel_token(),
                Arc::clone(&integrity),
            )
        {
            background.push(handle);
        }
        {
            let mut state = lock(&self.inner.state);
            state.error = None;
            state.not_moved = None;
            state.open = Some(Open {
                view: view.clone(),
                runtime: runtime.clone(),
                background,
                waiting_for_identity,
                moves_recovered: moves_recovered.clone(),
                integrity,
            });
        }
        self.emit(SessionEvent::StatusChanged(SessionStatus {
            is_open: true,
            path: Some(path_text.clone()),
            error: None,
            not_moved: None,
            moves_recovered,
        }));
        self.emit(SessionEvent::Opened {
            path: path_text,
            source,
            newly_registered,
        });
        self.emit(SessionEvent::ListChanged);

        if waiting_for_identity {
            tracing::warn!("vault writers are waiting for the device identity");
        } else {
            self.start_services(&view, &runtime);
        }
        tracing::info!(elapsed = ?started.elapsed(), "vault open");
        Ok(VaultOpened {
            vault: view,
            stored,
            index_recovered: index_reason,
        })
    }

    fn start_services(&self, view: &OpenVault, runtime: &ProjectionRuntime) {
        self.run_open_hooks(view, |stage| !stage.before_open());
        let session = self.clone();
        let chained = runtime.start_reconcile(Arc::new(move |projector, error| {
            session.emit(SessionEvent::ProjectionReconcileFailed {
                projector: projector.to_owned(),
                error: error.to_owned(),
            });
        }));
        if let Err(error) = chained {
            tracing::error!(%error, "could not start the reconcile chain");
        }
        self.spawn_background_hooks(view, runtime);
    }

    /// Runs the hooks of the stages `select` accepts, in stage order then registration
    /// order. A failing hook is logged by name and never closes the vault.
    fn run_open_hooks(&self, view: &OpenVault, select: impl Fn(OpenStage) -> bool) {
        let mut hooks: Vec<_> = lock(&self.inner.hooks)
            .open
            .iter()
            .filter(|(_, stage, _)| select(*stage))
            .cloned()
            .collect();
        hooks.sort_by_key(|(_, stage, _)| *stage);
        for (name, stage, hook) in hooks {
            let started = Instant::now();
            if let Err(error) = hook(view) {
                tracing::error!(hook = %name, ?stage, %error, "open hook failed");
            }
            tracing::info!(hook = %name, ?stage, elapsed = ?started.elapsed(), "open hook done");
        }
    }

    /// The background tasks: spawned, never awaited, cancelled and joined by close. A task
    /// that cannot be spawned is logged and runs here once with a cancelled token, so it lets go
    /// of what its open hook set up (the note index's build); the vault stays open without it.
    fn spawn_background_hooks(&self, view: &OpenVault, runtime: &ProjectionRuntime) {
        let hooks = lock(&self.inner.hooks).background.clone();
        let mut handles = Vec::new();
        for (name, hook) in hooks {
            let (task_view, cancel, task) = (view.clone(), runtime.cancel_token(), name.clone());
            let task_hook = hook.clone();
            let spawned = std::thread::Builder::new()
                .name(format!("open-{name}"))
                .spawn(move || {
                    if let Err(error) = task_hook(&task_view, &cancel) {
                        tracing::error!(task = %task, %error, "background open hook failed");
                    }
                });
            match spawned {
                Ok(handle) => handles.push((name, handle)),
                Err(error) => {
                    tracing::error!(task = %name, %error, "could not start a background task");
                    let stopped = CancelToken::default();
                    stopped.cancel();
                    // On the opener's thread: a panic in the hook must not take the open with it.
                    match std::panic::catch_unwind(AssertUnwindSafe(|| hook(view, &stopped))) {
                        Ok(Ok(())) => {}
                        Ok(Err(error)) => {
                            tracing::error!(task = %name, %error, "background open hook failed");
                        }
                        Err(_) => tracing::error!(task = %name, "background open hook panicked"),
                    }
                }
            }
        }
        if let Some(open) = lock(&self.inner.state).open.as_mut() {
            open.background.extend(handles);
        }
    }
}
