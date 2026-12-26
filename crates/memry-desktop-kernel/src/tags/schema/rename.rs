//! `rename-field` (`renameField` of `tags/schema/field-rename.ts`): a field renamed across the
//! vault. A field name is a property key, so the rename reaches every holder of the key, in this
//! order:
//! 1. refused while another rename runs or is recorded for another pair
//!    (`errors:tagFields.renameRunning`), and, unless it resumes, when any schema refuses it,
//!    before anything is written;
//! 2. recorded in `meta` (`memry_core::domain::tag_schema::rename`) before the first write, and
//!    cleared after the last;
//! 3. the property definition, through its owner ([`PropertyDefinitions::rename`]);
//! 4. every tag schema and saved tag view, one definition write each;
//! 5. each note and journal day the index lists as holding the key, through the property writer
//!    ([`NotesService::rename_field_in_note`]: its turn, the app-edit seam with `Held`, the
//!    record's properties and their baseline in the same lane);
//! 6. each live task holding a value under the key, in one task write ([`Tasks::rename_field`]);
//!    a task whose payload does not read refuses the run before step 2, and a recorded job it
//!    holds up names it to every rename refused meanwhile.
//!
//! Every step finds what an earlier run did and leaves it, so a run stopped anywhere (a quit, a
//! crash) is run again with `resuming` by the next open ([`register_resume`]) and comes to the
//! same end. A note the seam keeps for an edit its file or its document has not caught up with,
//! or whose write fails for now ([`passing`]: another program holds the vault's rows, the
//! database fails), is tried once more after the write-back ran; one still kept or failing is
//! answered in `kept` and holds the job for the next open. Electron logs such a note and clears
//! the job anyway (`field-rename.ts:126,173`), which leaves the field split across the vault. A
//! locked note is left as it is and counted in `skipped_locked`, and it holds the job too, until
//! an unlock ([`crate::locks`]) or the next open resumes it.
//! Step 5 finds its notes in the note index, so the open's resume waits for the open's index
//! build ([`NoteIndex::wait_built`]): a note the index has not read yet is not found, so it
//! neither takes the rename nor holds the job.
//!
//! [`Tasks::rename_field`]: memry_core::api::tasks::Tasks

#[cfg(feature = "test-hooks")]
use std::sync::PoisonError;
use std::sync::{Arc, Mutex, MutexGuard, TryLockError};
use std::time::{Duration, Instant};

use memry_core::api::errors::StorageError;
use memry_core::crdt::errors::CrdtError;
use memry_core::domain::property_values::PROJECT_PROPERTY_KEY;
pub use memry_core::domain::tag_schema::rename::FieldRenameJob;
use memry_core::domain::tag_schema::rename::RecordedRename;
use memry_core::domain::tasks::FieldRenamed;
use serde::Serialize;

use super::edit::field_name;
use super::{SchemaError, Schemas};
use crate::notes::error::{NotesError, kept_is_retryable};
use crate::notes::index::NoteIndex;
use crate::notes::properties::FieldInNote;
use crate::notes::service::NotesService;
use crate::notes::tag_rename::SETTLE;
use crate::session::{OpenStage, OpenVault, Session};
use crate::vault::app_edit::Kept;
use crate::vault::notices::VaultNotice;

#[cfg(doc)]
use crate::notes::property_definitions::PropertyDefinitions;

const SCOPE: &str = "FieldRename";
/// How often the progress is told, at most (`PROGRESS_INTERVAL_MS`).
const PROGRESS_EVERY: Duration = Duration::from_millis(100);

/// `FieldRenameResult`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FieldRenameView {
    pub notes: u32,
    pub tasks: u32,
    pub skipped_locked: u32,
    /// Notes and tasks that already had a value under the new name, left as they were.
    pub skipped_existing: u32,
    /// Notes that changed while the rename ran and keep the old name until the next open
    /// finishes them. Tauri only.
    pub kept: u32,
}

/// Told `(run id, done, total)` as the notes and tasks go.
pub type Progress<'a> = &'a mut dyn FnMut(&str, usize, usize);

/// One note's rename.
enum InNote {
    Done(FieldInNote),
    /// Kept by an edit its file or its document has and the other has not yet, or its write
    /// failed for now ([`passing`]).
    Again,
    /// Locked (`isNoteLocked`): left as it is, and the job stays for the unlock.
    Locked,
    /// Not written for good (its frontmatter is broken, it is gone): logged.
    Failed,
}

impl Schemas {
    /// Renames `job.from` to `job.to` across the vault (see the module comment).
    pub(super) fn rename_field(
        &self,
        job: FieldRenameJob,
        progress: Progress<'_>,
    ) -> Result<FieldRenameView, SchemaError> {
        self.rename_field_until(job, progress, &|| false)
    }

    /// [`Self::rename_field`], ended before a step, a note or a task once `stop` says so, as a
    /// quit or a crash ends it: the job stays recorded for the next open.
    #[doc(hidden)]
    pub fn rename_field_until(
        &self,
        job: FieldRenameJob,
        progress: Progress<'_>,
        stop: &dyn Fn() -> bool,
    ) -> Result<FieldRenameView, SchemaError> {
        let job = checked(job)?;
        let Some(_running) = claim(&self.notes.field_renaming) else {
            let busy = match self.open.vault.field_rename_recorded()? {
                Some(RecordedRename::Job(active)) => active,
                _ => job,
            };
            return Err(self.running(&busy));
        };
        let recorded = self.recorded()?;
        let resuming = recorded
            .as_ref()
            .is_some_and(|r| r.from == job.from && r.to == job.to);
        if let Some(other) = recorded.filter(|_| !resuming) {
            // A job held up by a task that does not read says so, not that it is finishing.
            self.carriers(&other)?;
            return Err(self.running(&other));
        }
        if !resuming {
            self.schemas
                .plan_field_rename(&job.from, &job.to)
                .map_err(|error| self.saved(error))?;
        }
        let tasks = self.carriers(&job)?;
        self.schemas.begin_field_rename(&job)?;
        self.run_job(&job, &tasks, resuming, progress, stop)
    }

    /// Finishes the rename an earlier run recorded (`resumeFieldRename`); `None` when there is
    /// none or one runs now.
    pub fn resume_field_rename(
        &self,
        stop: &dyn Fn() -> bool,
    ) -> Result<Option<FieldRenameView>, SchemaError> {
        let Some(_running) = claim(&self.notes.field_renaming) else {
            return Ok(None);
        };
        let Some(job) = self.recorded()? else {
            return Ok(None);
        };
        tracing::info!(scope = SCOPE, "resuming a recorded field rename");
        let tasks = self.carriers(&job)?;
        self.run_job(&job, &tasks, true, &mut |_, _, _| {}, stop)
            .map(Some)
    }

    /// Only under the rename claim. An incompatible job must leave the active slot before a new run.
    fn recorded(&self) -> Result<Option<FieldRenameJob>, SchemaError> {
        match self.open.vault.field_rename_recorded()? {
            None => Ok(None),
            Some(RecordedRename::Job(job)) if touches_project(&job) => {
                self.open.vault.set_aside_field_rename(&job)?;
                tracing::warn!(
                    scope = SCOPE,
                    "saved an interrupted project rename for recovery"
                );
                if let Some(notices) = self.notes.tier.identity().notices() {
                    notices.raise(&self.open.path, stopped(job));
                }
                Ok(None)
            }
            Some(RecordedRename::Job(job)) => Ok(Some(job)),
            Some(RecordedRename::Unreadable(what)) => {
                tracing::warn!(scope = SCOPE, "dropping a field rename job: {what}");
                self.schemas.finish_field_rename()?;
                Ok(None)
            }
        }
    }

    /// The live tasks holding a value under `job.from`. A task whose payload does not read
    /// refuses the run before it writes anything, by its id: whether it holds the field cannot
    /// be told.
    fn carriers(&self, job: &FieldRenameJob) -> Result<Vec<String>, SchemaError> {
        // Both new and resumed jobs reach this check before changing any field.
        if touches_project(job) {
            return Err(self.refused(
                "tag_field_reserved_name",
                "errors:tagFields.reservedName",
                &[("name", PROJECT_PROPERTY_KEY)],
            ));
        }
        let read = self.tasks.field_holders()?;
        if !read.unreadable.is_empty() {
            tracing::warn!(scope = SCOPE, tasks = ?read.unreadable, "tasks that do not read");
            return Err(self.refused(
                "tag_field_rename_task_unreadable",
                "errors:tagFields.renameTaskUnreadable",
                &[
                    ("from", &job.from),
                    ("to", &job.to),
                    ("tasks", &read.unreadable.join(", ")),
                ],
            ));
        }
        Ok(read
            .holders
            .into_iter()
            .filter(|task| task.fields.contains(&job.from))
            .map(|task| task.id)
            .collect())
    }

    fn running(&self, job: &FieldRenameJob) -> SchemaError {
        self.refused(
            "tag_field_rename_running",
            "errors:tagFields.renameRunning",
            &[("from", &job.from), ("to", &job.to)],
        )
    }

    /// `runJob`: steps 3 to 6, then the job cleared unless a note is still kept.
    fn run_job(
        &self,
        job: &FieldRenameJob,
        tasks: &[String],
        resuming: bool,
        progress: Progress<'_>,
        stop: &dyn Fn() -> bool,
    ) -> Result<FieldRenameView, SchemaError> {
        let (from, to) = (job.from.as_str(), job.to.as_str());
        let stopped = || match stop() {
            true => Err(SchemaError::Stopped),
            false => Ok(()),
        };
        stopped()?;
        self.definitions.rename(from, to)?;
        stopped()?;
        self.schemas
            .rename_field(from, to, resuming)
            .map_err(|error| self.saved(error))?;
        let notes = self
            .open
            .search
            .notes_holding_properties(vec![from.to_owned()])?;
        let total = notes.len() + tasks.len();
        let (mut done, mut told) = (0, None::<Instant>);
        let mut tick = |progress: &mut dyn FnMut(&str, usize, usize)| {
            done += 1;
            if done == total || told.is_none_or(|told| told.elapsed() >= PROGRESS_EVERY) {
                told = Some(Instant::now());
                progress(&job.run_id, done, total);
            }
        };
        let mut view = FieldRenameView::default();
        let mut again = Vec::new();
        for id in &notes {
            stopped()?;
            match self.rename_in_note(id, from, to)? {
                InNote::Done(done) => count(&mut view, done),
                InNote::Again => again.push(id),
                InNote::Locked => view.skipped_locked += 1,
                InNote::Failed => {}
            }
            tick(progress);
        }
        if !again.is_empty() {
            // One more try is safe: a refused edit wrote nothing. A failed one may have written
            // the file but not the record's property row (`mirror_properties`); the retry reads
            // the file as renamed, so that row stays on `from`. The flush writes a document that
            // is ahead of its file out first.
            stopped()?;
            self.notes.tier.flush(SETTLE);
        }
        for id in again {
            stopped()?;
            match self.rename_in_note(id, from, to)? {
                InNote::Done(done) => count(&mut view, done),
                InNote::Again => view.kept += 1,
                InNote::Locked => view.skipped_locked += 1,
                InNote::Failed => {}
            }
        }
        for id in tasks {
            stopped()?;
            match self.tasks.rename_field(id, from, to)? {
                FieldRenamed::Renamed { .. } => view.tasks += 1,
                FieldRenamed::Existing => view.skipped_existing += 1,
                FieldRenamed::Unchanged => {}
            }
            tick(progress);
        }
        if total == 0 {
            progress(&job.run_id, 0, 0);
        }
        if view.kept == 0 && view.skipped_locked == 0 {
            self.schemas.finish_field_rename()?;
        }
        Ok(view)
    }

    /// The field rename run by these schemas fails on `note_id` with `error` on every try.
    #[cfg(feature = "test-hooks")]
    #[doc(hidden)]
    pub fn fail_in_field_rename(&self, note_id: &str, error: fn() -> NotesError) {
        *self
            .field_rename_fails
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some((note_id.to_owned(), error));
    }

    fn rename_in_note(&self, id: &str, from: &str, to: &str) -> Result<InNote, SchemaError> {
        #[cfg(feature = "test-hooks")]
        if self
            .notes
            .field_rename_keeps
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_deref()
            == Some(id)
        {
            return Ok(InNote::Again);
        }
        #[cfg(feature = "test-hooks")]
        let failing = self
            .field_rename_fails
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
            .filter(|(note, _)| note == id)
            .map(|(_, error)| error());
        #[cfg(not(feature = "test-hooks"))]
        let failing = None::<NotesError>;
        let written = match failing {
            Some(error) => Err(error),
            None => self.notes.rename_field_in_note(&self.open, id, from, to),
        };
        match written {
            Ok(done) => Ok(InNote::Done(done)),
            Err(NotesError::EditKept(kept)) if kept_is_retryable(&kept) => Ok(InNote::Again),
            Err(
                NotesError::EditKept(Kept::Locked) | NotesError::Crdt(CrdtError::Locked { .. }),
            ) => Ok(InNote::Locked),
            Err(NotesError::Closed) => Err(SchemaError::Stopped),
            Err(error) if passing(&error) => {
                tracing::warn!(
                    scope = SCOPE,
                    note_id = id,
                    "a field rename could not write a note for now; it is tried again: {error}"
                );
                Ok(InNote::Again)
            }
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    note_id = id,
                    "a field rename could not write a note: {error}"
                );
                Ok(InNote::Failed)
            }
        }
    }
}

/// A note write a later try can pass: another program holding the vault's rows, a day being
/// saved, a vault on a drive that does not lock files yet, a note's document in another
/// transaction, or the database failing for now ([`storage_passing`]). Nothing else is: a broken
/// frontmatter, a gone file, a refused write or undecodable bytes fail the same way every time,
/// and holding the job for them would refuse every other field rename for good.
fn passing(error: &NotesError) -> bool {
    match error {
        NotesError::Busy | NotesError::DayBusy | NotesError::Unlockable => true,
        NotesError::Crdt(CrdtError::DocumentBusy { .. }) => true,
        NotesError::Storage(error) | NotesError::Crdt(CrdtError::Storage { source: error }) => {
            storage_passing(error)
        }
        _ => false,
    }
}

/// A database failure a later try can pass: closed for now, out of space, or `Failed`, which is
/// what SQLite's busy, locked and I/O errors become.
fn storage_passing(error: &StorageError) -> bool {
    matches!(
        error,
        StorageError::Failed { .. } | StorageError::NotOpen | StorageError::OutOfSpace { .. }
    )
}

fn count(view: &mut FieldRenameView, done: FieldInNote) {
    match done {
        FieldInNote::Renamed => view.notes += 1,
        FieldInNote::Existing => view.skipped_existing += 1,
        FieldInNote::Unchanged => {}
    }
}

/// The command's input as zod checks it (`FieldName` twice, `runId` 1 to 100). The same name
/// twice is refused: Electron would delete the field's definition.
fn checked(job: FieldRenameJob) -> Result<FieldRenameJob, SchemaError> {
    let (from, to) = (field_name(&job.from)?, field_name(&job.to)?);
    let run_id = job.run_id.encode_utf16().count();
    if from == to || !(1..=100).contains(&run_id) {
        return Err(StorageError::Invalid {
            what: "a field rename takes two different names and a run id of 1 to 100 characters"
                .to_owned(),
        }
        .into());
    }
    Ok(FieldRenameJob { from, to, ..job })
}

fn touches_project(job: &FieldRenameJob) -> bool {
    job.from == PROJECT_PROPERTY_KEY || job.to == PROJECT_PROPERTY_KEY
}

fn stopped(job: FieldRenameJob) -> VaultNotice {
    VaultNotice::FieldRenameStopped {
        from: job.from,
        to: job.to,
    }
}

/// The rename lock, `None` while a rename runs. A run that panicked left its job in the
/// database, not in the lock.
fn claim(lock: &Mutex<()>) -> Option<MutexGuard<'_, ()>> {
    match lock.try_lock() {
        Ok(running) => Some(running),
        Err(TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
        Err(TryLockError::WouldBlock) => None,
    }
}

/// Finishes a recorded field rename in the background of every open, once the open's index
/// build ended, so the rename finds every note holding the field (Electron resumes after
/// `indexVault`). `finished` runs after a resume that ran (the shell tells the renderer the
/// schemas changed).
pub fn register_resume(
    notes: &Arc<NotesService>,
    index: &Arc<NoteIndex>,
    session: &Session,
    finished: Arc<dyn Fn() + Send + Sync>,
) {
    if let Some(notices) = notes.tier.identity().notices() {
        session.on_open(
            "field-rename-recovery",
            OpenStage::Settings,
            Arc::new(move |open| {
                match open.vault.field_rename_recovery() {
                    Ok(Some(job)) => {
                        notices.raise(&open.path, stopped(job));
                    }
                    Ok(None) => {}
                    Err(error) => {
                        tracing::warn!(scope = SCOPE, %error, "reading field rename recovery")
                    }
                }
                Ok(())
            }),
        );
    }
    let (notes, index) = (notes.clone(), index.clone());
    session.on_background(
        "field-rename-resume",
        Arc::new(move |open, cancel| {
            if cancel.is_cancelled() {
                return Ok(());
            }
            // Most opens have nothing to finish: nothing is opened under the device identity.
            if matches!(open.vault.field_rename_recorded(), Ok(None)) {
                return Ok(());
            }
            if !index.wait_built(&|| cancel.is_cancelled()) {
                return Ok(());
            }
            if resume_recorded(open, &notes, &|| cancel.is_cancelled())? {
                finished();
            }
            Ok(())
        }),
    );
}

/// `resumeFieldRenameAfterUnlock`: once a lock is lifted, a rename the lock held finishes on its
/// own thread, and `finished` runs after a resume that ran. A failure is logged.
pub fn resume_after_unlock(
    open: OpenVault,
    notes: Arc<NotesService>,
    finished: impl FnOnce() + Send + 'static,
) {
    let spawned = std::thread::Builder::new()
        .name("field-rename-resume".into())
        .spawn(move || match resume_recorded(&open, &notes, &|| false) {
            Ok(true) => finished(),
            Ok(false) => {}
            Err(error) => tracing::warn!(scope = SCOPE, "after an unlock: {error}"),
        });
    if let Err(error) = spawned {
        tracing::warn!(scope = SCOPE, "no thread to resume a field rename: {error}");
    }
}

/// The recorded rename run to its end; `true` when one ran.
fn resume_recorded(
    open: &OpenVault,
    notes: &Arc<NotesService>,
    stop: &dyn Fn() -> bool,
) -> Result<bool, String> {
    // Most calls have nothing to finish: nothing is opened under the device identity.
    if matches!(open.vault.field_rename_recorded(), Ok(None)) {
        return Ok(false);
    }
    let resumed =
        Schemas::open(open, notes, "en").and_then(|schemas| schemas.resume_field_rename(stop));
    match resumed {
        Ok(Some(view)) => {
            if view.kept > 0 || view.skipped_locked > 0 {
                tracing::warn!(
                    scope = SCOPE,
                    kept = view.kept,
                    locked = view.skipped_locked,
                    "a resumed field rename left notes for later"
                );
            }
            Ok(true)
        }
        Ok(None) | Err(SchemaError::Stopped) => Ok(false),
        Err(error) => Err(format!("resuming a field rename failed: {error}")),
    }
}
