//! Open and close hooks: how later steps hang their services (watcher, sync supervisor,
//! index build) on the vault lifecycle without the session knowing them.

use std::sync::Arc;
use std::sync::mpsc::channel;
use std::time::{Duration, Instant};

use memry_core::seams::secure_store::SecureStore;

use super::projection::CancelToken;
use super::{OpenVault, SessionError};
use crate::vault::notices::VaultNotices;

/// Where an open hook runs, in the order of `vault/index.ts:613-968`. Hooks of one stage run
/// in registration order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum OpenStage {
    /// Notices and disk protection run even while the device identity is locked.
    Local,
    /// Settings migrations (Step 09).
    Settings,
    /// Reconcilers and subscriptions that must precede the watcher.
    LockGuard,
    /// Watcher and activity log (Step 12).
    Watcher,
    /// Default task project and note fold start (Steps 14, 21).
    Defaults,
    /// After the status is `is_open`: the sync supervisor start (Step 17).
    SyncStart,
}

impl OpenStage {
    /// Runs before the status becomes `is_open`.
    pub fn before_open(self) -> bool {
        self < Self::SyncStart
    }
}

pub type OpenHook = Arc<dyn Fn(&OpenVault) -> Result<(), String> + Send + Sync>;
/// Runs on its own thread, never awaited by the open. It must watch the token and return
/// promptly once it is cancelled: close cancels it and joins the thread. When no thread can be
/// started it runs inline on the opener's thread with the token already cancelled, and must then
/// return at once, having let go of what its open hook set up.
pub type BackgroundHook = Arc<dyn Fn(&OpenVault, &CancelToken) -> Result<(), String> + Send + Sync>;
pub type CloseHook = Arc<dyn Fn(&OpenVault) + Send + Sync>;
/// Imports the vault at the path from the previous app before the open creates `.memry/core`
/// (Step 37's `migrate_vault`, installed by the Tauri shell). An error stops the open: a vault
/// whose previous data was not moved never opens empty: [`SessionError::NotMoved`] for a folder
/// the first-launch run never listed, else [`SessionError::NotMigrated`] with the run's message.
pub type VaultMigrator = Arc<dyn Fn(&std::path::Path) -> Result<(), SessionError> + Send + Sync>;

pub(super) struct Hooks {
    pub open: Vec<(String, OpenStage, OpenHook)>,
    pub close: Vec<(String, CloseHook)>,
    /// The background index build (Step 13), spawned after the vault is open.
    pub background: Vec<(String, BackgroundHook)>,
    pub migrate: Option<VaultMigrator>,
    pub notices: Option<Arc<VaultNotices>>,
    pub identity: Option<Arc<dyn SecureStore>>,
}

impl Hooks {
    pub fn new() -> Self {
        Self {
            open: Vec::new(),
            close: Vec::new(),
            background: Vec::new(),
            migrate: None,
            notices: None,
            identity: None,
        }
    }
}

/// Runs `work` on its own thread and waits at most `deadline`. `false` means it overran: the
/// thread keeps running (a blocked call cannot be cancelled), and whatever it holds stays
/// held. The caller decides what that means for reopening the same databases.
pub(super) fn run_with_deadline(
    name: &str,
    deadline: Duration,
    work: impl FnOnce() + Send + 'static,
) -> bool {
    let (done, finished) = channel();
    let spawned = std::thread::Builder::new()
        .name(format!("hook-{name}"))
        .spawn(move || {
            work();
            let _ = done.send(());
        });
    if spawned.is_err() {
        tracing::error!(hook = name, "could not start a hook thread");
        return false;
    }
    let started = Instant::now();
    let ok = finished.recv_timeout(deadline).is_ok();
    if !ok {
        tracing::warn!(hook = name, ?deadline, "close hook overran its deadline");
    } else {
        tracing::debug!(hook = name, elapsed = ?started.elapsed(), "close hook finished");
    }
    ok
}
