//! `Session`: the one owner of the open vault.
//!
//! A vault is opened, switched and closed here and nowhere else. The session holds the vault's
//! core databases (`<vault>/.memry/core/data.db` and `index.db`), the projection runtime, and
//! the hooks later steps register; the registry in `memry-config.json` is told what was
//! opened. Every operation runs through one lifecycle queue, a port of
//! `runVaultLifecycleOperation`: an operation starts only after the previous one finished, and
//! a failed one does not poison the queue.
//!
//! **The recovery invariant lives in core.** `data.db` is opened with `verify_integrity`. A
//! damaged file comes back as [`SessionError::Corrupt`] with the file untouched; the session
//! never quarantines on its own. Only [`Session::repair`], which the shell calls after the
//! user agreed, does, and it re-checks first (the file may be fine by then) and refuses while
//! any handle to the old vault could still be alive. A transient error (busy, I/O) is an
//! error, never a reason to move a database aside.
//!
//! The session is synchronous: its methods block and the Tauri adapters call them from
//! `spawn_blocking`.

pub mod at_rest_key;
mod error;
mod headless;
mod headless_writer;
mod hooks;
mod move_electron;
mod open;
pub mod projection;
pub mod prompt;
mod provision;
mod reimport;
mod repair;
pub mod response;
mod startup;
mod sync;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use memry_core::api::errors::StorageError;
use memry_core::api::search::Search;
use memry_core::api::vault::Vault;

pub use error::SessionError;
pub use headless::unimported_electron;
pub use headless::{
    HeadlessDomain, HeadlessDomainOpen, HeadlessOpen, open_headless, open_headless_domain,
};
pub use headless_writer::{
    HeadlessWriter, HeadlessWriterError, HeadlessWriterOpen, ROWS_WAIT, open_headless_writer,
    open_headless_writer_with_trash,
};
pub use hooks::{BackgroundHook, CloseHook, OpenHook, OpenStage, VaultMigrator};
use hooks::{Hooks, run_with_deadline};
pub(crate) use open::prepare_core_dir;
use projection::{ProjectionRuntime, Projector};
pub use repair::{CreateOrOpenError, RepairOutcome};
use response::MovesRecovered;
pub use startup::{FORCE_VAULT_PICKER_VAR, StartupVault, resolve_startup_vault};
pub use sync::SupervisorFactory;

use crate::registry::create::create_vault_folder;
use crate::registry::vault_icon::{self, IconError};
use crate::registry::{GetVaultsResponse, SandboxInfo, StoredVault, VaultRegistry};
use crate::sync::first_sync_running::FirstSyncRunning;
use crate::vault::notices::VaultNotices;

/// The Electron projection drain default, per hook.
pub const HOOK_DEADLINE: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionStatus {
    pub is_open: bool,
    pub path: Option<String>,
    pub error: Option<String>,
    /// The folder the last open refused as [`SessionError::NotMoved`], while no other failure
    /// or open came after it: "Move this vault now" ([`Session::move_electron`]) is offered for it.
    pub not_moved: Option<String>,
    /// What the open's sweep of interrupted folder moves did, while that vault is open.
    pub moves_recovered: Option<MovesRecovered>,
}

/// Why a vault was opened. Step 09 turns `Select`/`Create` into `vault_opened` and
/// `vault_created`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenSource {
    Startup,
    Select,
    Switch,
    Create,
    /// "Move this vault now" ([`Session::move_electron`]): the previous app's vault, opened
    /// after its import. Reported as a selection, never as a creation.
    Move,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionEvent {
    StatusChanged(SessionStatus),
    Error {
        message: String,
        /// The renderer reads this warning from the open vault’s notice board instead.
        on_board: bool,
    },
    /// `index.db` was missing, damaged or newer than this build and was rebuilt empty: the
    /// index content is owed a rebuild from the vault files (Step 12).
    IndexRecovered {
        reason: String,
    },
    ListChanged,
    Opened {
        path: String,
        source: OpenSource,
        newly_registered: bool,
    },
    Created {
        path: String,
    },
    /// A projector's reconcile pass failed (`track_main_warning("projection", "reconcile")`).
    ProjectionReconcileFailed {
        projector: String,
        error: String,
    },
}

/// The open vault, as hooks and commands see it. Cheap to clone.
#[derive(Clone)]
pub struct OpenVault {
    pub path: PathBuf,
    pub vault_id: String,
    pub name: String,
    pub vault: Arc<Vault>,
    pub search: Arc<Search>,
    /// Whether this vault's first sync runs: sync holds it, the note index defers its search
    /// reindex while it does (#5409).
    pub first_sync: FirstSyncRunning,
}

/// What [`Session::open_startup`] did. `Failed` carries the error so the shell can offer
/// recovery for [`SessionError::Corrupt`]; the picker shows either way.
pub enum StartupOutcome {
    Opened(Box<VaultOpened>),
    Picker,
    Failed { path: PathBuf, error: SessionError },
}

pub struct VaultOpened {
    pub vault: OpenVault,
    /// The registry entry after the open, when it could be written.
    pub stored: Option<StoredVault>,
    pub index_recovered: Option<String>,
}

struct Open {
    view: OpenVault,
    runtime: Arc<ProjectionRuntime>,
    background: Vec<(String, JoinHandle<()>)>,
    waiting_for_identity: bool,
    /// What this open's sweep of interrupted folder moves did, for the status.
    moves_recovered: Option<MovesRecovered>,
}

#[derive(Default)]
struct State {
    open: Option<Open>,
    error: Option<String>,
    not_moved: Option<String>,
}

impl State {
    fn status(&self) -> SessionStatus {
        SessionStatus {
            is_open: self.open.is_some(),
            path: (self.open.as_ref()).map(|o| o.view.path.to_string_lossy().into_owned()),
            error: self.error.clone(),
            not_moved: self.not_moved.clone(),
            moves_recovered: self.open.as_ref().and_then(|o| o.moves_recovered.clone()),
        }
    }
}

/// A vault that was open: weak handles to what a stuck thread could still be holding.
type Held = (Weak<Vault>, Weak<Search>);

struct Inner {
    registry: VaultRegistry,
    lifecycle: Mutex<()>,
    switching: AtomicBool,
    shutdown: AtomicBool,
    state: Mutex<State>,
    hooks: Mutex<Hooks>,
    projectors: Mutex<Vec<Arc<dyn Projector>>>,
    subscribers: Mutex<Vec<Sender<SessionEvent>>>,
    /// Every vault that was open, by canonical path, to tell whether a stuck thread still
    /// holds one (invariant: no two live handles for one vault path).
    held: Mutex<HashMap<PathBuf, Held>>,
    hook_deadline: Duration,
    sync: Mutex<sync::SyncSlot>,
}

#[derive(Clone)]
pub struct Session {
    inner: Arc<Inner>,
}

pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    // A panic in a hook or a closure must not wedge the lifecycle for good.
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Clears the switching flag however the switch ends.
struct SwitchGuard<'a>(&'a AtomicBool);

impl Drop for SwitchGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

impl Session {
    pub fn new(registry: VaultRegistry) -> Self {
        Self::with_hook_deadline(registry, HOOK_DEADLINE)
    }

    pub fn with_hook_deadline(registry: VaultRegistry, hook_deadline: Duration) -> Self {
        Self {
            inner: Arc::new(Inner {
                registry,
                lifecycle: Mutex::new(()),
                switching: AtomicBool::new(false),
                shutdown: AtomicBool::new(false),
                state: Mutex::new(State::default()),
                hooks: Mutex::new(Hooks::new()),
                projectors: Mutex::new(Vec::new()),
                subscribers: Mutex::new(Vec::new()),
                held: Mutex::new(HashMap::new()),
                hook_deadline,
                sync: Mutex::new(sync::SyncSlot::default()),
            }),
        }
    }

    pub fn registry(&self) -> &VaultRegistry {
        &self.inner.registry
    }

    /// Events from now on. A receiver that is dropped is forgotten at the next event.
    pub fn subscribe(&self) -> Receiver<SessionEvent> {
        let (tx, rx) = channel();
        lock(&self.inner.subscribers).push(tx);
        rx
    }

    pub fn status(&self) -> SessionStatus {
        lock(&self.inner.state).status()
    }

    pub fn current(&self) -> Option<OpenVault> {
        lock(&self.inner.state)
            .open
            .as_ref()
            .map(|o| o.view.clone())
    }

    /// Late attachments join a deferred open through their registered hook, not twice.
    fn initialized(&self) -> Option<OpenVault> {
        lock(&self.inner.state)
            .open
            .as_ref()
            .filter(|open| !open.waiting_for_identity)
            .map(|open| open.view.clone())
    }

    /// The projection runtime of the open vault, for publishers.
    pub fn projections(&self) -> Option<Arc<ProjectionRuntime>> {
        lock(&self.inner.state)
            .open
            .as_ref()
            .map(|o| o.runtime.clone())
    }

    pub fn is_switching(&self) -> bool {
        self.inner.switching.load(Ordering::SeqCst)
    }

    /// From here on no status or list event reaches a subscriber (the app is quitting).
    pub fn begin_shutdown(&self) {
        self.inner.shutdown.store(true, Ordering::SeqCst);
    }

    /// A hook that runs after the core stages of every open, in `stage` order.
    pub fn on_open(&self, name: &str, stage: OpenStage, hook: OpenHook) {
        lock(&self.inner.hooks)
            .open
            .push((name.to_owned(), stage, hook));
    }

    /// A background task of the open vault (the index build). Spawned after the open and never
    /// awaited; close cancels its token and joins it. See [`BackgroundHook`]: it may run inline.
    pub fn on_background(&self, name: &str, hook: BackgroundHook) {
        lock(&self.inner.hooks)
            .background
            .push((name.to_owned(), hook));
    }

    /// A hook that runs on every close, in reverse registration order, each with a deadline.
    /// The `Vault` is dropped only after all of them returned or overran.
    pub fn on_close(&self, name: &str, hook: CloseHook) {
        lock(&self.inner.hooks).close.push((name.to_owned(), hook));
    }

    /// Runs before every open creates `.memry/core` ([`VaultMigrator`]).
    pub fn set_vault_migrator(&self, migrate: VaultMigrator) {
        lock(&self.inner.hooks).migrate = Some(migrate);
    }

    pub(crate) fn set_notice_board(&self, board: Arc<VaultNotices>) {
        lock(&self.inner.hooks).notices = Some(board);
    }

    fn vault_migrator(&self) -> Option<VaultMigrator> {
        lock(&self.inner.hooks).migrate.clone()
    }

    /// [`Self::on_open`] and [`Self::on_close`] for a service that starts after the vault may
    /// already be open: `open` also runs for the vault open now. Queued behind a running open,
    /// close or switch, so no vault opens or closes in between; never call it from a hook.
    pub fn attach_lifecycle(&self, name: &str, stage: OpenStage, open: OpenHook, close: CloseHook) {
        let _queue = lock(&self.inner.lifecycle);
        self.on_open(name, stage, Arc::clone(&open));
        self.on_close(name, close);
        if let Some(current) = self.initialized()
            && let Err(error) = open(&current)
        {
            tracing::warn!(hook = name, %error, "a lifecycle hook failed on the open vault");
        }
    }

    /// Runs `f` on the open vault, queued behind a running open, close or switch, so the vault
    /// stays open until `f` returns. `None` when no vault is open; never call it from a hook.
    pub fn with_current<T>(&self, f: impl FnOnce(&OpenVault) -> T) -> Option<T> {
        let _queue = lock(&self.inner.lifecycle);
        self.current().map(|open| f(&open))
    }

    /// Runs an operation queued for this exact open, not for a replacement or reopen of the
    /// same vault. As with [`Self::with_current`], the operation must not run from a hook.
    pub fn with_open<T>(&self, expected: &OpenVault, f: impl FnOnce() -> T) -> Option<T> {
        self.with_current(|current| Arc::ptr_eq(&current.vault, &expected.vault).then(f))
            .flatten()
    }

    /// Runs `f` with the open vault's path, if any, queued behind a running open, close or
    /// switch like they are (`runVaultLifecycleOperation`); never call it from a hook.
    pub fn exclusive<T>(&self, f: impl FnOnce(Option<&Path>) -> T) -> T {
        let _queue = lock(&self.inner.lifecycle);
        f(self.current().as_ref().map(|open| open.path.as_path()))
    }

    /// Registered before a vault opens; each open starts a lane for it.
    pub fn register_projector(&self, projector: Arc<dyn Projector>) {
        lock(&self.inner.projectors).push(projector);
    }

    pub fn open(&self, path: &Path, source: OpenSource) -> Result<VaultOpened, SessionError> {
        let _queue = lock(&self.inner.lifecycle);
        let outcome = self.open_locked(path, source);
        self.report_failure(&outcome);
        outcome
    }

    pub fn close(&self) {
        let _queue = lock(&self.inner.lifecycle);
        self.close_locked(true);
    }

    /// Closes the open vault (if any) and opens `path`. Waits behind a running operation.
    pub fn replace(&self, path: &Path, source: OpenSource) -> Result<VaultOpened, SessionError> {
        let _queue = lock(&self.inner.lifecycle);
        self.replace_locked(path, source)
    }

    /// [`Session::replace`] that is refused, not queued, while another switch runs
    /// (`vault/index.ts:1310`). No transient `is_open: false` is emitted; one status with the
    /// error is emitted when the switch leaves no vault open.
    pub fn switch(&self, path: &Path) -> Result<VaultOpened, SessionError> {
        if self
            .inner
            .switching
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err(SessionError::SwitchInProgress);
        }
        let _flag = SwitchGuard(&self.inner.switching);
        let _queue = lock(&self.inner.lifecycle);
        self.replace_locked(path, OpenSource::Switch)
    }

    /// Creates `<parent>/<name>` and opens it.
    pub fn create(&self, parent: &Path, name: &str) -> Result<VaultOpened, CreateOrOpenError> {
        let target = create_vault_folder(parent, name)?;
        let opened = self.replace(&target, OpenSource::Create)?;
        self.emit(SessionEvent::Created {
            path: target.to_string_lossy().into_owned(),
        });
        Ok(opened)
    }

    /// Forgets the vault in the registry, closing it first when it is the open one. Never
    /// touches the folder.
    pub fn remove(&self, path: &str) -> Result<(), SessionError> {
        let _queue = lock(&self.inner.lifecycle);
        if self.status().path.as_deref() == Some(path) {
            self.close_locked(true);
        }
        self.inner.registry.remove(path)?;
        self.emit(SessionEvent::ListChanged);
        Ok(())
    }

    pub fn set_default(&self, path: &str) -> Result<(), SessionError> {
        self.inner.registry.set_default(path)?;
        self.emit(SessionEvent::ListChanged);
        Ok(())
    }

    pub fn list(&self, sandbox: SandboxInfo) -> GetVaultsResponse {
        self.inner.registry.list(sandbox)
    }

    /// Sets or resets a vault's icon and tells subscribers the list changed.
    pub fn set_icon(&self, path: &str, icon: Option<&str>, now_ms: i64) -> Result<(), IconError> {
        vault_icon::set(&self.inner.registry, path, icon, now_ms)?;
        self.emit(SessionEvent::ListChanged);
        Ok(())
    }

    /// Opens the vault the registry names for launch, as [`resolve_startup_vault`] decides.
    /// A vault that fails to open leaves the app on the picker: the failure is logged and in
    /// the status, and `currentVault` is cleared unless the database is damaged (then the
    /// next launch offers recovery again).
    pub fn open_startup(&self, env: &crate::launch_env::LaunchEnv) -> StartupOutcome {
        let StartupVault::Open(path) = resolve_startup_vault(self.inner.registry.config(), env)
        else {
            return StartupOutcome::Picker;
        };
        match self.open(&path, OpenSource::Startup) {
            Ok(opened) => StartupOutcome::Opened(Box::new(opened)),
            Err(error) => {
                tracing::error!(path = %path.display(), %error, "the last vault did not open");
                // Only a vault that cannot be opened at all stops being the current one. A
                // damaged database (recovery is offered again), a busy or unreadable one, or
                // a stuck holder is not the vault's fault, and forgetting it would hide it.
                let permanent = matches!(
                    error,
                    SessionError::Invalid(_)
                        | SessionError::Storage(StorageError::ForeignSchema { .. })
                );
                if permanent && let Err(error) = self.inner.registry.clear_current() {
                    tracing::error!(%error, "could not clear currentVault");
                }
                StartupOutcome::Failed { path, error }
            }
        }
    }

    fn replace_locked(&self, path: &Path, source: OpenSource) -> Result<VaultOpened, SessionError> {
        // `validateVaultPath` runs before the close in Electron too: a folder that is gone (a
        // typo, an unmounted drive) must not take the vault the user is working in with it.
        if !path.is_dir() {
            let outcome = Err(SessionError::Invalid(
                "Selected path is not a valid directory".into(),
            ));
            self.report_failure(&outcome);
            return outcome;
        }
        self.close_locked(false);
        let outcome = self.open_locked(path, source);
        self.report_failure(&outcome);
        outcome
    }

    /// A failed open leaves no vault open. Subscribers hear it once, in a status with the
    /// reason.
    fn report_failure<T>(&self, outcome: &Result<T, SessionError>) {
        if let Err(error) = outcome
            && !matches!(error, SessionError::AlreadyOpen)
        {
            let status = {
                let mut state = lock(&self.inner.state);
                state.error = Some(error.to_string());
                state.not_moved = match error {
                    SessionError::NotMoved(path) => Some(path.clone()),
                    _ => None,
                };
                state.status()
            };
            self.emit(SessionEvent::StatusChanged(status));
        }
    }

    fn emit(&self, event: SessionEvent) {
        let quiet = matches!(
            event,
            SessionEvent::StatusChanged(_) | SessionEvent::ListChanged
        );
        if quiet && self.inner.shutdown.load(Ordering::SeqCst) {
            return;
        }
        lock(&self.inner.subscribers).retain(|tx| tx.send(event.clone()).is_ok());
    }

    fn close_locked(&self, emit_status: bool) {
        let Some(open) = lock(&self.inner.state).open.take() else {
            return;
        };
        // A reconcile pass reads the vault, so it stops before anything else closes.
        open.runtime.cancel_token().cancel();
        let hooks: Vec<_> = lock(&self.inner.hooks)
            .close
            .iter()
            .rev()
            .cloned()
            .collect();
        for (name, hook) in hooks {
            let view = open.view.clone();
            run_with_deadline(&name, self.inner.hook_deadline, move || hook(&view));
        }
        let report = open.runtime.stop(true);
        if !report.stuck.is_empty() {
            tracing::warn!(stuck = ?report.stuck, "the vault stays held by projection threads");
        }
        // Background tasks were told to stop with the runtime's token; give them the same
        // deadline as a close hook. One that overruns keeps its clone of the vault, which
        // `ensure_not_held` sees.
        let end = Instant::now() + self.inner.hook_deadline;
        for (name, handle) in open.background {
            while !handle.is_finished() && Instant::now() < end {
                std::thread::sleep(Duration::from_millis(5));
            }
            if handle.is_finished() {
                let _ = handle.join();
            } else {
                tracing::warn!(task = %name, "a background task did not stop before the deadline");
            }
        }
        lock(&self.inner.held).insert(
            canonical(&open.view.path),
            (
                Arc::downgrade(&open.view.vault),
                Arc::downgrade(&open.view.search),
            ),
        );
        drop(open.view);
        drop(open.runtime);
        {
            let mut state = lock(&self.inner.state);
            state.error = None;
            state.not_moved = None;
        }
        if emit_status {
            self.emit(SessionEvent::StatusChanged(SessionStatus {
                is_open: false,
                path: None,
                error: None,
                not_moved: None,
                moves_recovered: None,
            }));
        }
    }
}

/// The path as the file system names it, so two spellings of one folder (a symlink, a
/// different case on a case-insensitive volume) are one key.
pub(crate) fn canonical(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

#[cfg(test)]
mod fixture;
#[cfg(test)]
mod headless_tests;
#[cfg(test)]
mod identity;
#[cfg(test)]
mod lifecycle;
#[cfg(test)]
mod recovery;
#[cfg(test)]
mod switch;
