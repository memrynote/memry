//! `ensureSandboxVault` and `prepareSandboxVault` (Electron: `apps/desktop/src/main/vault/sandbox.ts:62-87`,
//! `apps/desktop/src/main/vault/index.ts:1346-1356`): the app's one sandbox generator.
//!
//! The sandbox is `<userData>/Sandbox` and nothing else: the replay replaces only a folder that
//! holds an earlier sandbox ([`super::replay`]), so a generation never writes into a user's vault.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError, TryLockError};
use std::time::Instant;

use chrono::Utc;
use memry_core::seams::secure_store::SecureStore;

use super::{ReplayOptions, SandboxError, Template, marker, replay};
use crate::session::Session;

/// Generates `<user_data>/Sandbox` from the bundled template, one generation at a time.
pub struct SandboxGenerator {
    user_data: PathBuf,
    app_version: String,
    /// The exported template (`seed.json`, `vault/`) and the generator's assets folder.
    template: PathBuf,
    assets: PathBuf,
    store: Arc<dyn SecureStore>,
    generating: Mutex<()>,
}

impl SandboxGenerator {
    pub fn new(
        user_data: PathBuf,
        app_version: String,
        template: PathBuf,
        assets: PathBuf,
        store: Arc<dyn SecureStore>,
    ) -> Self {
        Self {
            user_data,
            app_version,
            template,
            assets,
            store,
            generating: Mutex::new(()),
        }
    }

    pub fn path(&self) -> PathBuf {
        marker::sandbox_path(&self.user_data)
    }

    /// `ensureSandboxVault`: generates the sandbox when it is missing, left over from another
    /// app version, or `reset`. The caller must not have the sandbox open: generation replaces
    /// the folder. A caller that arrives while a generation runs waits for it and shares it, as
    /// Electron's callers share the `generating` promise; it regenerates only when that one
    /// left no sandbox behind.
    pub fn ensure(&self, reset: bool) -> Result<(), SandboxError> {
        let (_generating, waited) = match self.generating.try_lock() {
            Ok(guard) => (guard, false),
            Err(TryLockError::Poisoned(poisoned)) => (poisoned.into_inner(), false),
            Err(TryLockError::WouldBlock) => (
                self.generating
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner),
                true,
            ),
        };
        let reset = reset && !waited;
        if !marker::needs_generation(&self.user_data, &self.app_version, reset) {
            return Ok(());
        }
        let started = Instant::now();
        let template = Template::load(&self.template, &self.assets)?;
        let options = ReplayOptions {
            rebase_dates: true,
            now: Utc::now(),
            replace: true,
        };
        let counts = replay(&template, &self.path(), &options, Arc::clone(&self.store))?;
        // Written last: a crash mid-generation leaves no marker, so the next open regenerates.
        marker::write(&self.user_data, &self.app_version).map_err(|error| SandboxError::Io {
            path: marker::marker_path(&self.user_data).display().to_string(),
            message: error.to_string(),
        })?;
        tracing::info!(
            ms = started.elapsed().as_millis(),
            notes = counts.notes,
            "Sandbox vault generated"
        );
        Ok(())
    }

    /// `prepareSandboxVault`: generates the sandbox when needed, behind any open, close or
    /// switch, and returns its path. Switching into it stays the renderer's `vault_switch`.
    /// While the sandbox is open, a reset or a regeneration is refused.
    pub fn prepare(&self, session: &Session, reset: bool) -> Result<PathBuf, SandboxError> {
        session.exclusive(|open| {
            if open.is_some_and(|open| marker::is_sandbox(&self.user_data, open)) {
                let stale = marker::needs_generation(&self.user_data, &self.app_version, false);
                if !reset && !stale {
                    return Ok(self.path());
                }
                return Err(SandboxError::SandboxOpen);
            }
            self.ensure(reset).map(|()| self.path())
        })
    }
}
