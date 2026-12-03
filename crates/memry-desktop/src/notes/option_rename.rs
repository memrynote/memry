//! The notes of a renamed option follow it (#3517, Kaan, 2 Dec). Electron renamed a select,
//! multi-select or status option in the definition only, and every note holding it stopped
//! matching it (`vault/property-definitions.ts:309-314`, `:646-669`).
//!
//! [`PropertyDefinitions::rename_option`] queues the rename in `meta` before it writes the
//! definition (`memry_core::domain::property_admin::option_renames`), and [`run_queued`] runs
//! the queue, oldest first:
//! 1. A job whose definition lists the old option again is dropped: the rename never landed,
//!    or a later rename took it back, and the notes keep their value.
//! 2. The notes and journal days the index lists with the old option under the property
//!    (`Search::property_values`), and only those, each in its own write turn through the
//!    property writer ([`NotesService::rename_option_in_note`]): the app-edit seam with `Held`
//!    edits the frontmatter value in place, the body is not touched, and the note record takes
//!    the one changed key under the lane, so sync sends it and every other device's write-back
//!    gives its file the new value. A note that holds the old option no more is not written,
//!    so a run that is run again changes nothing it changed before.
//! 3. The job is cleared, and the count logged. A note the seam keeps (an edit its file or its
//!    document has not caught up with) is tried once more after the write-back ran; one still
//!    kept, or a locked note, holds the job for the next open or the next unlock
//!    ([`run_after_unlock`]), and the jobs after it wait too, so a chain (`A` to `B`, then `B`
//!    to `C`) keeps its order.
//!
//! The run is off the command's path: the command returns once the definition is written,
//! and [`spawn`] runs the queue on a thread of its own after the open's index build. A run a
//! quit or a crash ended is run again by the next open ([`register_resume`]). Its cost is the
//! notes holding the old option, not the vault.
//!
//! Not one undoable batch: each note is its own write and its own synced record edit, and the
//! app has no vault-wide undo for a definition edit. Renaming the option back queues the
//! inverse job, which takes the notes back the same way.

use std::sync::{Arc, PoisonError};
use std::thread::JoinHandle;

use memry_core::api::errors::{AuthError, StorageError};
use memry_core::domain::property_admin::option_renames::OptionRenameJob;
use serde_json::Value;

use super::error::{NotesError, kept_is_retryable};
use super::index::NoteIndex;
use super::property_definitions::{DefinitionsError, PropertyDefinitions};
use super::service::NotesService;
use super::tag_rename::SETTLE;
use crate::session::{OpenVault, Session};
use crate::vault::app_edit::Kept;

const SCOPE: &str = "OptionRename";

/// What one job did to its notes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Rewritten {
    pub notes: u32,
    /// Kept by an edit its file or its document had not caught up with: the job stays.
    pub kept: u32,
    /// Locked (`isNoteLocked`): left as they are, and the job stays.
    pub locked: u32,
    /// Not written for good (a frontmatter that does not parse, a file gone): logged.
    pub failed: u32,
}

#[derive(Debug, thiserror::Error)]
pub enum OptionRenameError {
    #[error(transparent)]
    Definitions(#[from] DefinitionsError),
    #[error(transparent)]
    Storage(#[from] StorageError),
    #[error(transparent)]
    Auth(#[from] AuthError),
    #[error("the vault closed while an option rename ran")]
    Stopped,
}

/// One note's rename.
enum InNote {
    Done(bool),
    Again,
    Locked,
    Failed,
}

/// Runs the queued option renames (see the module comment) until the queue is empty or a job
/// is held for later, one run at a time. Ended before a job or a note once `stop` says so, as
/// a quit or a crash ends it: the job stays queued. The jobs it finished, with their counts.
pub fn run_queued(
    open: &OpenVault,
    notes: &NotesService,
    stop: &dyn Fn() -> bool,
) -> Result<Vec<(OptionRenameJob, Rewritten)>, OptionRenameError> {
    let _run = notes
        .option_renaming
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let definitions = PropertyDefinitions::open(open, notes.store.clone())?;
    let mut finished = Vec::new();
    while let Some(job) = definitions.option_renames()?.into_iter().next() {
        stopped(stop)?;
        if definitions.holds_option(&job.property, &job.from)? {
            tracing::info!(
                scope = SCOPE,
                "dropping an option rename whose definition lists the old option"
            );
            definitions.finish_option_rename(&job)?;
            continue;
        }
        let rewritten = rewrite(open, notes, &job, stop)?;
        tracing::info!(
            scope = SCOPE,
            notes = rewritten.notes,
            kept = rewritten.kept,
            locked = rewritten.locked,
            failed = rewritten.failed,
            "an option rename rewrote the notes holding the old option"
        );
        if rewritten.kept > 0 || rewritten.locked > 0 {
            break;
        }
        definitions.finish_option_rename(&job)?;
        finished.push((job, rewritten));
    }
    Ok(finished)
}

fn stopped(stop: &dyn Fn() -> bool) -> Result<(), OptionRenameError> {
    match stop() {
        true => Err(OptionRenameError::Stopped),
        false => Ok(()),
    }
}

/// Step 2 of the module comment.
fn rewrite(
    open: &OpenVault,
    notes: &NotesService,
    job: &OptionRenameJob,
    stop: &dyn Fn() -> bool,
) -> Result<Rewritten, OptionRenameError> {
    let mut holders: Vec<String> = open
        .search
        .property_values(&job.property)?
        .into_iter()
        .filter(|(_, value)| indexed_holds(value, &job.from))
        .map(|(id, _)| id)
        .collect();
    holders.dedup();
    let mut out = Rewritten::default();
    let mut again = Vec::new();
    for id in holders {
        stopped(stop)?;
        match in_note(open, notes, &id, job)? {
            InNote::Again => again.push(id),
            done => count(&mut out, done),
        }
    }
    if !again.is_empty() {
        // A refused edit wrote nothing, so one more try is safe; the flush writes a document
        // that is ahead of its file out first.
        stopped(stop)?;
        notes.tier.flush(SETTLE);
    }
    for id in again {
        stopped(stop)?;
        match in_note(open, notes, &id, job)? {
            InNote::Again => out.kept += 1,
            done => count(&mut out, done),
        }
    }
    Ok(out)
}

fn count(out: &mut Rewritten, done: InNote) {
    match done {
        InNote::Done(true) => out.notes += 1,
        InNote::Done(false) | InNote::Again => {}
        InNote::Locked => out.locked += 1,
        InNote::Failed => out.failed += 1,
    }
}

fn in_note(
    open: &OpenVault,
    notes: &NotesService,
    id: &str,
    job: &OptionRenameJob,
) -> Result<InNote, OptionRenameError> {
    let names = (job.property.as_str(), job.from.as_str(), job.to.as_str());
    match notes.rename_option_in_note(open, id, names) {
        Ok(wrote) => Ok(InNote::Done(wrote)),
        Err(NotesError::EditKept(kept)) if kept_is_retryable(&kept) => Ok(InNote::Again),
        Err(NotesError::EditKept(Kept::Locked)) => Ok(InNote::Locked),
        Err(NotesError::Closed) => Err(OptionRenameError::Stopped),
        Err(error) => {
            tracing::warn!(
                scope = SCOPE,
                note_id = id,
                "an option rename could not write a note: {error}"
            );
            Ok(InNote::Failed)
        }
    }
}

/// Whether the index's text of a value holds the option: the text itself, or an entry of the
/// JSON list a multi-select is indexed as.
fn indexed_holds(value: &str, option: &str) -> bool {
    if value == option {
        return true;
    }
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(value) else {
        return false;
    };
    items.iter().any(|item| match item {
        Value::String(text) => text == option,
        Value::Number(number) => number.to_string() == option,
        _ => false,
    })
}

/// Runs the queue on a thread of its own once the open's index build ended, off the command
/// that queued the job. A failure is logged; the job stays for the next open.
pub fn spawn(
    open: OpenVault,
    notes: Arc<NotesService>,
    index: Arc<NoteIndex>,
) -> Option<JoinHandle<()>> {
    let spawned = std::thread::Builder::new()
        .name("option-rename".into())
        .spawn(move || {
            if !index.wait_built(&|| false) {
                return;
            }
            match run_queued(&open, &notes, &|| false) {
                Ok(_) | Err(OptionRenameError::Stopped) => {}
                Err(error) => tracing::warn!(scope = SCOPE, "an option rename failed: {error}"),
            }
        });
    match spawned {
        Ok(handle) => Some(handle),
        Err(error) => {
            tracing::warn!(scope = SCOPE, "no thread to run an option rename: {error}");
            None
        }
    }
}

/// Runs the queue on a thread of its own once a lock is lifted: a locked note held its job.
pub fn run_after_unlock(open: OpenVault, notes: Arc<NotesService>) {
    let spawned = std::thread::Builder::new()
        .name("option-rename-unlock".into())
        .spawn(move || match run_queued(&open, &notes, &|| false) {
            Ok(_) | Err(OptionRenameError::Stopped) => {}
            Err(error) => tracing::warn!(scope = SCOPE, "after an unlock: {error}"),
        });
    if let Err(error) = spawned {
        tracing::warn!(scope = SCOPE, "no thread to run an option rename: {error}");
    }
}

/// Finishes the queued renames in the background of every open, once the open's index build
/// ended, so every note holding an old option is found.
pub fn register_resume(notes: &Arc<NotesService>, index: &Arc<NoteIndex>, session: &Session) {
    let (notes, index) = (notes.clone(), index.clone());
    session.on_background(
        "option-rename-resume",
        Arc::new(move |open, cancel| {
            if cancel.is_cancelled() {
                return Ok(());
            }
            // Most opens have nothing to finish. With no device identity nothing was queued; a
            // queue that cannot be read is read again by the run, which says why.
            let nothing = match open.vault.property_definition_records(notes.store.clone()) {
                Err(_) => true,
                Ok(records) => records
                    .option_renames()
                    .is_ok_and(|queue| queue.jobs.is_empty()),
            };
            if nothing {
                return Ok(());
            }
            if !index.wait_built(&|| cancel.is_cancelled()) {
                return Ok(());
            }
            match run_queued(open, &notes, &|| cancel.is_cancelled()) {
                Ok(_) | Err(OptionRenameError::Stopped) => Ok(()),
                Err(error) => Err(format!("resuming an option rename failed: {error}")),
            }
        }),
    );
}
