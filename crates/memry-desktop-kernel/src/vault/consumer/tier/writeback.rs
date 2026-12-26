//! The write-back side of [`VaultTier`]: what reaches the open vault's write-back from outside
//! (schedules, flushes, the quit steps) and the reconcile that ends each walk.

use std::collections::{BTreeSet, HashSet};
use std::path::Path;
use std::sync::{Arc, PoisonError};
use std::time::Duration;

use tokio::sync::broadcast;

use memry_core::api::vault::Vault;

use super::{OwedFiles, Taken, VaultTier};
use crate::editor::versions::{WindowClose, close_step};
use crate::session::Session;
use crate::shell::shutdown::{StepFn, writeback_flush_timeout};
use crate::telemetry::Service as TelemetryService;
use crate::vault::consumer::AfterWalk;
use crate::vault::writeback::{Leftover, Pass, WriteBack, WriteBackFailed, reconcile};

impl VaultTier {
    /// Attaches the telemetry service used by write-back passes for `note_save_failed` and
    /// `note_save_recovered`. Takes effect immediately for open and future vault sessions.
    pub fn set_telemetry(&self, telemetry: Option<Arc<TelemetryService>>) {
        *self
            .telemetry
            .write()
            .unwrap_or_else(PoisonError::into_inner) = telemetry;
    }

    /// Writes the note's body to its vault file, on the write-back thread
    /// ([`crate::vault::writeback`]). The editor (Step 14) calls it once a body edit is durable,
    /// the sync driver (Step 17) once a page committed. Nothing happens while no vault is open.
    pub fn schedule(&self, note_id: &str) {
        match self.current() {
            Some(open) => open.writeback.schedule(note_id),
            // The next open's reconcile writes it: its body moved after its row was stamped.
            None => tracing::warn!(
                scope = "vault_writeback",
                note_id,
                "no vault is open: the file is written on the next open"
            ),
        }
    }

    /// Schedules task write-back for just the open vault the task landed in.
    pub(crate) fn schedule_for(&self, vault: &Arc<Vault>, note_id: &str) {
        if let Some(open) = self.current()
            && Arc::ptr_eq(&open.view.vault, vault)
        {
            open.writeback.schedule(note_id);
        }
    }

    /// A lock changed: reconsider only marked notes. Note unlocks name one id. A folder or
    /// pulled lock change can affect more than one pending note but never walks the vault.
    pub(crate) fn retry_task_status_after_unlock(&self, vault: &Arc<Vault>, note_id: Option<&str>) {
        let files = vault.note_files();
        let notes = match note_id {
            Some(id) => files
                .owes_task_status(id)
                .map(|owes| owes.then(|| id.to_owned()).into_iter().collect::<Vec<_>>()),
            None => files.owed_task_statuses(),
        };
        match notes {
            Ok(notes) => {
                for note in notes {
                    self.schedule_for(vault, &note);
                }
            }
            Err(error) => tracing::warn!(scope = "vault_writeback", "pending task status: {error}"),
        }
    }

    /// [`Self::schedule`] for an edit made in this app ([`WriteBack::schedule_edit`]): the editor
    /// calls it once a typed edit is durable.
    pub fn schedule_edit(&self, note_id: &str) {
        match self.current() {
            Some(open) => open.writeback.schedule_edit(note_id),
            None => tracing::warn!(
                scope = "vault_writeback",
                note_id,
                "no vault is open: the file is written on the next open"
            ),
        }
    }

    /// Takes the file `note_id` owes ([`super::owed`]) when `vault` is the open one, and schedules
    /// its write-back.
    pub fn take_owed_file(&self, vault: &Arc<Vault>, note_id: &str) -> Taken {
        match self.current() {
            Some(open) if Arc::ptr_eq(&open.view.vault, vault) => open.owed.take(note_id),
            _ => Taken::NotOwed,
        }
    }

    /// Records the row of the pulled file note `note_id` when `vault` is the open one and no row
    /// names it ([`Pass::place_file_note`]): the attachment sync asks right before it downloads
    /// the note's own file, which needs a row to land on (#6139).
    pub fn place_file_note(&self, vault: &Arc<Vault>, note_id: &str) {
        if let Some(open) = self.current()
            && Arc::ptr_eq(&open.view.vault, vault)
        {
            open.pass.place_file_note(note_id);
        }
    }

    /// Moves the files of the notes a pulled page deleted (`note_ids`) to the trash through
    /// `trash` and removes their rows, when `vault` is the open one ([`Pass::trash_pulled_deletes`]):
    /// the folder of each file that left the disk, for the caller to prune. With no open vault
    /// the next open's reconcile trashes them.
    pub fn trash_pulled_deletes(
        &self,
        vault: &Arc<Vault>,
        note_ids: &BTreeSet<String>,
        trash: &dyn Fn(&Path) -> Result<(), String>,
    ) -> BTreeSet<String> {
        let Some(open) = self
            .current()
            .filter(|open| Arc::ptr_eq(&open.view.vault, vault))
        else {
            return BTreeSet::new();
        };
        (open.pass.trash_pulled_deletes(note_ids, trash).into_iter())
            .filter(|(_, leftover)| matches!(leftover, Leftover::Trashed | Leftover::Gone))
            .filter_map(|(row, _)| {
                let (folder, _) = row.path.rsplit_once('/')?;
                Some(folder.to_owned())
            })
            .collect()
    }

    /// Schedules again, when `vault` is the open one, every note whose write-back kept its file
    /// for a server body not pulled yet and no longer owes it ([`WriteBack::schedule_body_waits`]).
    pub fn schedule_body_waits(&self, vault: &Arc<Vault>) {
        if let Some(open) = self.current()
            && Arc::ptr_eq(&open.view.vault, vault)
        {
            open.writeback.schedule_body_waits(|waits| {
                // Unread, every note runs: its pass reads the debt again and keeps the file.
                vault
                    .note_files()
                    .server_bodies_owed(waits)
                    .unwrap_or_else(|error| {
                        tracing::error!(
                            scope = "vault_writeback",
                            "the owed bodies were not read, every waiting note runs: {error}"
                        );
                        HashSet::new()
                    })
            });
        }
    }

    /// What the open vault's write-back did for the note (e2e build), `None` before any schedule.
    #[cfg(feature = "e2e")]
    pub fn writeback_debug(&self, id: &str) -> Option<crate::vault::writeback::WriteBackDebug> {
        self.current()?.writeback.debug(id)
    }

    /// Every note whose file could not be updated from its body, once per run of failures.
    pub fn subscribe_failures(&self) -> broadcast::Receiver<WriteBackFailed> {
        self.failures.subscribe()
    }

    /// Runs every scheduled write-back of the open vault now and waits, at most `timeout`, for
    /// them. True when none is left; also when no vault is open.
    pub fn flush(&self, timeout: Duration) -> bool {
        self.current()
            .is_none_or(|open| open.writeback.flush(timeout))
    }

    /// The notes whose write-back is scheduled or running ([`WriteBack::pending`]); none while no
    /// vault is open.
    pub fn pending_writebacks(&self) -> HashSet<String> {
        self.current()
            .map(|open| open.writeback.pending())
            .unwrap_or_default()
    }

    /// Take both handles from one slot read, before the renderer can switch vaults.
    pub fn window_close(&self) -> Option<WindowClose> {
        let open = self.current()?;
        Some(WindowClose::new(open.view.clone(), open.writeback.clone()))
    }

    /// Pins the write-back for a snapshot's vault, never the worker from a later open.
    pub(crate) fn writeback_for(&self, vault: &Arc<Vault>) -> Option<Arc<WriteBack>> {
        self.current()
            .filter(|open| Arc::ptr_eq(&open.view.vault, vault))
            .map(|open| open.writeback.clone())
    }

    /// The quit steps of the vault the shell registers, by step name: `flush-writebacks`
    /// ([`Self::flush_step`]), `flush-activity-log` and `close-snapshots`
    /// (`editor::versions::close_step`).
    pub fn quit_steps(self: &Arc<Self>, session: &Session) -> [(&'static str, StepFn); 3] {
        [
            ("flush-writebacks", self.flush_step()),
            ("flush-activity-log", self.activity().flush_step()),
            ("close-snapshots", close_step(session.clone(), self.clone())),
        ]
    }

    /// The `flush-writebacks` shutdown step: the scheduled write-backs run within
    /// [`writeback_flush_timeout`] of what is left, so the steps behind keep their share. Passes
    /// still left then run in the vault close (`close-vault`), bounded only by the sequence
    /// budget; the step itself succeeds, since a failed step would end the sequence before
    /// that close.
    pub fn flush_step(self: &Arc<Self>) -> StepFn {
        let tier = self.clone();
        Arc::new(move |_, deadline| {
            let tier = tier.clone();
            Box::pin(async move {
                let timeout = writeback_flush_timeout(deadline.remaining());
                tokio::task::spawn_blocking(move || tier.flush(timeout))
                    .await
                    .map(drop)
                    .map_err(|error| error.to_string())
            })
        })
    }
}

/// The write-back's reconcile once a walk ended, then the take of every owed file whose body was
/// pulled meanwhile: the walk read every file first, so a take reads the row it recorded.
pub(super) fn after_walk(
    pass: &Arc<Pass>,
    writeback: &Arc<WriteBack>,
    owed: &Arc<OwedFiles>,
) -> AfterWalk {
    let (pass, writeback, owed) = (pass.clone(), writeback.clone(), owed.clone());
    Box::new(move |theirs, stopped| {
        reconcile(&pass, &writeback, theirs, stopped);
        if !stopped() {
            owed.sweep();
        }
    })
}
