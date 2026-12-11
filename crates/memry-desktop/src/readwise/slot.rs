//! The open vault's Readwise run service (`scheduler::ReadwiseRuns`), Electron's per-vault
//! start and stop in `runtime-effects.ts`: built with every vault open, stopped with every close,
//! so a vault switch runs over the new vault's token and run state. The quit's `stop-schedulers`
//! step shuts it, so no run starts again in the quit (Electron's `stopReadwiseScheduler`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use super::scheduler::ReadwiseRuns;
use crate::session::{OpenStage, OpenVault, Session};
use crate::shell::shutdown::StepFn;

/// Builds the run service of a vault, `None` when it cannot run there (the builder logs why).
pub type BuildRuns = Arc<dyn Fn(&OpenVault) -> Option<Arc<ReadwiseRuns>> + Send + Sync>;

/// The open vault's run service, `None` while no vault is open or once the quit shut it.
#[derive(Default)]
pub struct ReadwiseSlot {
    runs: Mutex<Option<Arc<ReadwiseRuns>>>,
    shut: AtomicBool,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl ReadwiseSlot {
    pub fn current(&self) -> Option<Arc<ReadwiseRuns>> {
        lock(&self.runs).clone()
    }

    /// Builds the runs of every vault the session opens from here on and stops them on its
    /// close. A vault already open is the caller's: build it and pass it to [`Self::settle`].
    pub fn attach(self: &Arc<Self>, session: &Session, build: BuildRuns) {
        let slot = Arc::clone(self);
        // The open hooks run under the session's lifecycle lock after `open` is set, so `open`
        // is the open vault until they return.
        session.on_open(
            "readwise",
            OpenStage::SyncStart,
            Arc::new(move |open| {
                let old = slot.hold(build(open));
                stop(old);
                Ok(())
            }),
        );
        let slot = Arc::clone(self);
        session.on_close("readwise", Arc::new(move |_| slot.clear()));
    }

    /// Stops whatever it held, so a run never outlives its vault.
    pub fn clear(&self) {
        let old = lock(&self.runs).take();
        stop(old);
    }

    /// The quit's `stop-schedulers` step (Electron `index.ts:2243-2244`): cancels what it holds,
    /// the run and the book commands, without waiting, and stops every build that reaches it later (the launch build, an open
    /// in the quit) instead of starting it. A book write is not cancellable (an image download
    /// takes up to 90 s), so the wait stays in the vault close, behind sync's final push. The
    /// cursor stays where the last completed run left it.
    pub fn quit_step(self: &Arc<Self>) -> StepFn {
        let slot = Arc::clone(self);
        Arc::new(move |_, _| {
            slot.shut.store(true, Ordering::SeqCst);
            if let Some(runs) = slot.current() {
                runs.begin_stop();
            }
            Box::pin(async { Ok(()) })
        })
    }

    /// Takes the build for `open`: holds and starts `built`, or stops what it held when the
    /// build failed. A result for a vault handle that is no longer the open one changes
    /// nothing: the launch build can finish after a switch, or after a close and reopen of the
    /// same vault. The handle, not the id, tells them apart.
    pub fn settle(&self, session: &Session, open: &OpenVault, built: Option<Arc<ReadwiseRuns>>) {
        // The check and the swap share the slot lock, so a close's `clear` after the check
        // stops what this holds.
        let old = {
            let slot = lock(&self.runs);
            if session
                .current()
                .is_none_or(|current| !Arc::ptr_eq(&current.vault, &open.vault))
            {
                return;
            }
            self.swap(slot, built)
        };
        stop(old);
    }

    fn hold(&self, built: Option<Arc<ReadwiseRuns>>) -> Option<Arc<ReadwiseRuns>> {
        self.swap(lock(&self.runs), built)
    }

    /// Answers what to stop. Checked under the slot lock, so a build either lands before the
    /// quit step cancels it or is stopped here.
    fn swap(
        &self,
        mut slot: MutexGuard<'_, Option<Arc<ReadwiseRuns>>>,
        built: Option<Arc<ReadwiseRuns>>,
    ) -> Option<Arc<ReadwiseRuns>> {
        if self.shut.load(Ordering::SeqCst) {
            return built;
        }
        match built {
            Some(runs) => {
                runs.start();
                slot.replace(runs)
            }
            None => slot.take(),
        }
    }
}

/// Outside the slot lock: `stop` waits for the run in flight.
fn stop(old: Option<Arc<ReadwiseRuns>>) {
    if let Some(old) = old {
        old.stop();
    }
}
