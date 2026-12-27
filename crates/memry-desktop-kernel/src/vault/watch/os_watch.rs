//! The OS watch handle, stopped off-thread on drop so a slow backend (`fseventsd`, #3784) never
//! blocks vault close.

use std::path::PathBuf;
#[cfg(test)]
use std::sync::{Arc, Mutex};

use notify::{RecommendedWatcher, Watcher};

#[cfg(test)]
use super::runtime::HoldFn;
use super::runtime::error_kind;

/// The OS watch, held so the OS keeps delivering. Dropping it stops it on a thread of its own:
/// a backend's stop can wait on the OS for seconds (notify's FSEvents stop joins a run loop
/// blocked in fseventsd calls, #3784), and a vault close waits for the worker that holds the
/// watch, so it would keep every handle on the vault until then and the reopen would find the
/// vault held. The watch holds nothing of the vault: its callback only queues into the worker's
/// channel, which drops whatever arrives once the worker is gone.
pub(super) struct OsWatch {
    pub(super) watcher: Option<RecommendedWatcher>,
    pub(super) root: PathBuf,
    #[cfg(test)]
    pub(super) stop_hold: Arc<Mutex<Option<HoldFn>>>,
}

impl OsWatch {
    /// Stops the watch on this thread, for a backend whose stop is quick (inotify). The unwatch
    /// waits for notify's loop to remove every watch of the vault; a drop only asks the loop to
    /// shut down, and it removes them later, while the caller arms a new watch.
    pub(super) fn stop_here(mut self) {
        if let Some(watcher) = self.watcher.as_mut()
            && let Err(error) = watcher.unwatch(&self.root)
            && !matches!(error.kind, notify::ErrorKind::WatchNotFound)
        {
            tracing::warn!(
                scope = "vault_watch",
                kind = error_kind(&error.kind),
                "the old OS watch did not unwatch the vault"
            );
        }
        if let Some(stop) = self.take_stop() {
            stop();
        }
    }

    fn take_stop(&mut self) -> Option<impl FnOnce() + Send + 'static> {
        let watcher = self.watcher.take()?;
        #[cfg(test)]
        let hold = self
            .stop_hold
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        Some(move || {
            #[cfg(test)]
            if let Some(hold) = hold {
                hold();
            }
            drop(watcher);
        })
    }
}

impl Drop for OsWatch {
    fn drop(&mut self) {
        let Some(stop) = self.take_stop() else {
            return;
        };
        if let Err(error) = std::thread::Builder::new()
            .name("vault-watch-stop".into())
            .spawn(stop)
        {
            // The watch went down with the closure, on this thread.
            tracing::warn!(
                scope = "vault_watch",
                "the OS watch stopped on the closing thread: {error}"
            );
        }
    }
}
