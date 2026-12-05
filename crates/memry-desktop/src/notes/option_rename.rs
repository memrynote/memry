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
//!    (`Search::property_values`), and those an earlier job of this app run wrote under the
//!    property (the index reads a written note after the write, so a chain asked right after a
//!    job would miss them), each in its own write turn through the
//!    property writer ([`NotesService::rename_option_in_note`]): the app-edit seam with `Held`
//!    edits the frontmatter value in place, the body is not touched, and the note record takes
//!    the one changed key under the lane, so sync sends it and every other device's write-back
//!    gives its file the new value. A note that holds the old option no more is not written,
//!    so a run that is run again changes nothing it changed before.
//! 3. The job is cleared, and the count logged. A note the seam keeps (an edit its file or its
//!    document has not caught up with) or one a passing failure stopped (another program
//!    holding the rows, the database, the note's document) is tried once more after the
//!    write-back ran; one still not written, or a locked note, holds the job for the next run:
//!    the next rename, open or unlock ([`run_after_unlock`]). The jobs after it wait too, so a
//!    chain (`A` to `B`, then `B` to `C`) keeps its order. A locked note holds it until it is
//!    unlocked; any other note holds it for [`HOLDS`] runs, and then it counts as failed.
//! 4. A job cleared with notes that could not be written (a frontmatter that does not parse,
//!    or one held [`HOLDS`] times) tells the user how many still hold the old option
//!    ([`NotesService::on_option_rename_unfinished`]), beside the log.
//!
//! The run is off the command's path: the command returns once the definition is written,
//! and [`spawn`] runs the queue on a thread of its own after the open's index build. A run a
//! quit or a crash ended is run again by the next open ([`register_resume`]). Its cost is the
//! notes holding the old option, not the vault. It stops before its next job or note once the
//! vault it was started in is no longer the open one (a close or a switch), so it never reads
//! or writes the definitions, the queue or the notes of a vault that is not open.
//!
//! Not one undoable batch: each note is its own write and its own synced record edit, and the
//! app has no vault-wide undo for a definition edit. Renaming the option back queues the
//! inverse job, which takes the notes back the same way.

use std::collections::{HashMap, HashSet};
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
use crate::vault::watch::gone::{is_gone_from_disk, is_vault_reachable};

const SCOPE: &str = "OptionRename";

/// The runs a job is held for a note that is not locked before that note counts as failed.
pub const HOLDS: u32 = 5;

/// A job cleared while notes still hold its old option: what the user is told.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unfinished {
    pub job: OptionRenameJob,
    pub notes: u32,
}

/// Where [`Unfinished`] goes: the shell's notice.
pub type UnfinishedSink = Arc<dyn Fn(Unfinished) + Send + Sync>;

/// The notes the option renames of this app run wrote, by vault id and property: step 2 of
/// the module comment. Held under [`NotesService::option_renaming`], one run at a time.
#[derive(Default)]
pub struct Written(HashMap<(String, String), HashSet<String>>);

/// What one job did to its notes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Rewritten {
    pub notes: u32,
    /// Kept by an edit its file or its document had not caught up with, or by a passing
    /// failure: the job stays, for [`HOLDS`] runs.
    pub kept: u32,
    /// Locked (`isNoteLocked`): left as they are, and the job stays.
    pub locked: u32,
    /// Not written for good (a frontmatter that does not parse, a file gone, or kept
    /// [`HOLDS`] times): logged, and the user is told.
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
    /// The note's row is gone, or its file and its iCloud placeholder are (deleted since the
    /// index or an earlier job saw it): nothing to change, and an earlier job's note is no
    /// longer one to visit.
    Gone,
    Again,
    Locked,
    Failed,
}

/// Runs the queued option renames (see the module comment) until the queue is empty or a job
/// is held for later, one run at a time. Ended before a job or a note once `stop` says so or
/// `open` is no longer the open vault, as a quit or a crash ends it: the job stays queued. The
/// jobs it finished, with their counts.
pub fn run_queued(
    open: &OpenVault,
    notes: &NotesService,
    stop: &dyn Fn() -> bool,
) -> Result<Vec<(OptionRenameJob, Rewritten)>, OptionRenameError> {
    let mut written = notes
        .option_renaming
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    stopped(open, notes, stop)?;
    let definitions = PropertyDefinitions::open(open, notes.store.clone())?;
    let mut finished = Vec::new();
    loop {
        stopped(open, notes, stop)?;
        let Some(job) = definitions.option_renames()?.into_iter().next() else {
            break;
        };
        if definitions.holds_option(&job.property, &job.from)? {
            tracing::info!(
                scope = SCOPE,
                "dropping an option rename whose definition lists the old option"
            );
            definitions.finish_option_rename(&job)?;
            continue;
        }
        let key = (open.vault_id.clone(), job.property.clone());
        let mut rewritten = rewrite(open, notes, &job, written.0.entry(key).or_default(), stop)?;
        tracing::info!(
            scope = SCOPE,
            notes = rewritten.notes,
            kept = rewritten.kept,
            locked = rewritten.locked,
            failed = rewritten.failed,
            "an option rename rewrote the notes holding the old option"
        );
        if rewritten.locked > 0
            || (rewritten.kept > 0 && definitions.hold_option_rename(&job)? < HOLDS)
        {
            break;
        }
        rewritten.failed += std::mem::take(&mut rewritten.kept);
        definitions.finish_option_rename(&job)?;
        if rewritten.failed > 0 {
            tracing::warn!(
                scope = SCOPE,
                failed = rewritten.failed,
                "an option rename ended with notes that still hold the old option"
            );
            if let Some(tell) = notes.option_rename_unfinished.get() {
                tell(Unfinished {
                    job: job.clone(),
                    notes: rewritten.failed,
                });
            }
        }
        finished.push((job, rewritten));
    }
    Ok(finished)
}

/// `stop` said so, or `open` closed or another vault took its place.
fn stopped(
    open: &OpenVault,
    notes: &NotesService,
    stop: &dyn Fn() -> bool,
) -> Result<(), OptionRenameError> {
    match stop() || notes.tier.rows().session_for(&open.vault).is_err() {
        true => Err(OptionRenameError::Stopped),
        false => Ok(()),
    }
}

/// Step 2 of the module comment.
fn rewrite(
    open: &OpenVault,
    notes: &NotesService,
    job: &OptionRenameJob,
    written: &mut HashSet<String>,
    stop: &dyn Fn() -> bool,
) -> Result<Rewritten, OptionRenameError> {
    let indexed = open.search.property_values(&job.property)?;
    let mut seen = HashSet::new();
    let holders: Vec<String> = indexed
        .into_iter()
        .filter(|(_, value)| indexed_holds(value, &job.from))
        .map(|(id, _)| id)
        .chain(written.iter().cloned())
        .filter(|id| seen.insert(id.clone()))
        .collect();
    let mut out = Rewritten::default();
    let mut again = Vec::new();
    for id in holders {
        stopped(open, notes, stop)?;
        match in_note(open, notes, &id, job)? {
            InNote::Again => again.push(id),
            done => count(&mut out, written, id, done),
        }
    }
    if !again.is_empty() {
        // A refused edit wrote nothing, so one more try is safe; the flush writes a document
        // that is ahead of its file out first.
        stopped(open, notes, stop)?;
        notes.tier.flush(SETTLE);
    }
    for id in again {
        stopped(open, notes, stop)?;
        match in_note(open, notes, &id, job)? {
            InNote::Again => out.kept += 1,
            done => count(&mut out, written, id, done),
        }
    }
    Ok(out)
}

fn count(out: &mut Rewritten, written: &mut HashSet<String>, id: String, done: InNote) {
    match done {
        InNote::Done(true) => {
            out.notes += 1;
            written.insert(id);
        }
        InNote::Gone => {
            written.remove(&id);
        }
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
    #[cfg(feature = "test-hooks")]
    let failure = notes
        .option_rename_fails
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .as_ref()
        .filter(|(note, _)| note == id)
        .map(|(_, error)| error());
    #[cfg(not(feature = "test-hooks"))]
    let failure = None;
    let outcome = match failure {
        Some(error) => Err(error),
        None => notes.rename_option_in_note(open, id, names),
    };
    match outcome {
        Ok(wrote) => Ok(InNote::Done(wrote)),
        Err(NotesError::EditKept(kept)) if kept_is_retryable(&kept) => Ok(InNote::Again),
        Err(NotesError::EditKept(Kept::Locked)) => Ok(InNote::Locked),
        Err(NotesError::NotFound(_)) if gone_from_disk(open, id) => Ok(InNote::Gone),
        Err(NotesError::Closed) => Err(OptionRenameError::Stopped),
        Err(error) if passing(&error) => {
            tracing::info!(
                scope = SCOPE,
                note_id = id,
                "an option rename will try a note again: {error}"
            );
            Ok(InNote::Again)
        }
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

/// Whether a note the edit did not find (`Kept::NoRow`, `NoFile` or `NoBody`, all
/// [`NotesError::NotFound`]) is gone: its row is, or its file and the file's iCloud placeholder
/// are, in a vault that is mounted (`vault::watch::gone`, as the reconcile asks it). An evicted
/// file keeps its row and a `.<name>.icloud` placeholder (#3004): that note is tried again.
fn gone_from_disk(open: &OpenVault, id: &str) -> bool {
    match open.vault.note_files().by_id(id) {
        Ok(None) => true,
        Ok(Some(row)) => {
            is_vault_reachable(&open.path) && is_gone_from_disk(&open.path.join(&row.path))
        }
        Err(error) => {
            tracing::warn!(
                scope = SCOPE,
                note_id = id,
                "a note's row did not read: {error}"
            );
            false
        }
    }
}

/// A failure a later try can pass: another program holding the rows, a day being saved, the
/// database or the note's document failing for now. `Unlockable` passes once the vault is on a
/// drive that locks files. A note not found that is not gone ([`gone_from_disk`]): an evicted
/// iCloud file that may come back.
fn passing(error: &NotesError) -> bool {
    matches!(
        error,
        NotesError::NotFound(_)
            | NotesError::Busy
            | NotesError::DayBusy
            | NotesError::Unlockable
            | NotesError::Storage(_)
            | NotesError::Crdt(_)
    )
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
