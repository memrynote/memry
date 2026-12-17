//! A project write's linked markdown notes (`writeNames` of `project-item-links.ts`,
//! `rewriteLinkedNotes` of `project-name-propagation.ts`). A markdown note names its projects in
//! its file's `project` property, so a link, unlink, rename or delete reaches the file through
//! the property writer ([`NotesService::merge_properties`]): the file first, then its record,
//! baseline and project links, as an edit in the panel does. Core answers the notes and the edit
//! ([`NoteNames`]) and leaves their records to that writer.
//!
//! - **Link and unlink**: the note's property is the membership, so the file write is the write,
//!   and its failure is the answer, with no event (`writeNames` answers `setEntityProperties`).
//! - **Rename and delete**: the project write has committed and its events go out first. Each
//!   note gets one try on the command; the command answers then. A note whose file did not take
//!   the names owes the edit ([`OWED`]) and is tried again on its own thread ([`RETRY_THREAD`]);
//!   one still refused after the last try is logged, then `propagate_failed` once with their
//!   count (Electron logs `propagate_failed` and succeeds). It never undoes or hides the project
//!   write. The command line, which ends with its command, runs those tries before it answers
//!   and is told the notes still refused ([`ProjectWrite::finish_waiting`]).
//!
//! A write the file does not take (an outside edit not fed yet, an I/O error) is tried again
//! after the write-back's [`DEBOUNCE`], [`NOTE_TRIES`] tries in all, as a pulled place is.
//!
//! **A note's edits land in order.** Every write of a note's names applies the edits it still
//! owes first, in the order their commands landed, under one lock, so a later rename never lands
//! before an earlier one: a rename Garden to Orchard the file refused, then Orchard to Grove,
//! writes Grove once the file takes it, never Orchard, whose write would unlink the note
//! (#6618). A rename or delete whose note already owes edits joins them and gets the tries
//! again; the note's owner, the retry thread of the command that owed it first, is the only
//! thread that tries it, until the file takes them all or the last try is refused. A later
//! write that takes the edits ends that ownership, so a note owed again gets one new owner.
//! A vault that closed ends the note's tries.

use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError, TryLockError};
use std::thread::{self, sleep};

use tracing::Dispatch;

use memry_core::api::task_store::NoteNames;
use memry_core::domain::projects::{NameEdit, PROJECT_PROPERTY_KEY, project_names};
use serde_json::{Map, json};

use super::project_contract::ProjectMutation;
use super::service::TaskWritten;
use crate::notes::error::NotesError;
use crate::notes::service::NotesService;
use crate::session::OpenVault;
use crate::vault::writeback::DEBOUNCE;

const SCOPE: &str = "project_notes";

/// The tries a note's names get, the first included.
pub const NOTE_TRIES: u32 = 3;

/// The thread a rename's or delete's later tries run on, off the command.
pub const RETRY_THREAD: &str = "project-notes-retry";

/// A project command's answer and events, and the notes its write leaves to the property writer.
#[derive(Debug)]
pub struct ProjectWrite {
    pub written: TaskWritten<ProjectMutation>,
    notes: NoteWrite,
}

/// What a project write leaves to the linked notes' files.
#[derive(Debug)]
enum NoteWrite {
    None,
    /// A link or unlink of a markdown note: the file write is the write.
    Membership(NoteNames),
    /// A rename or delete that committed: each note follows it.
    Propagation(NoteNames, ProjectTurn),
}

impl ProjectWrite {
    pub fn without_notes(written: TaskWritten<ProjectMutation>) -> Self {
        Self {
            written,
            notes: NoteWrite::None,
        }
    }

    pub(super) fn membership(
        written: TaskWritten<ProjectMutation>,
        names: Option<NoteNames>,
    ) -> Self {
        Self {
            written,
            notes: names.map_or(NoteWrite::None, NoteWrite::Membership),
        }
    }

    pub(super) fn propagation(
        written: TaskWritten<ProjectMutation>,
        names: Option<NoteNames>,
        turn: ProjectTurn,
    ) -> Self {
        Self {
            written,
            notes: names.map_or(NoteWrite::None, |names| NoteWrite::Propagation(names, turn)),
        }
    }

    /// Writes the notes and sends the events (`announce`) in Electron's order; answers the
    /// command's envelope.
    pub fn finish(
        self,
        notes: &Arc<NotesService>,
        open: &OpenVault,
        announce: impl FnOnce(&TaskWritten<ProjectMutation>),
    ) -> ProjectMutation {
        match self.notes {
            NoteWrite::None => announce(&self.written),
            NoteWrite::Membership(names) => {
                for note_id in &names.note_ids {
                    if let Err(error) = write_names(notes, open, note_id, &names.edit) {
                        return ProjectMutation::refused(&error.to_string());
                    }
                }
                announce(&self.written);
            }
            NoteWrite::Propagation(names, turn) => {
                announce(&self.written);
                let (owner, taken) = first_tries(notes, open, &names, turn);
                if !taken.is_empty() {
                    retry_off_command(notes.clone(), open.clone(), owner, taken);
                }
            }
        }
        self.written.mutation
    }

    /// [`Self::finish`] for a process that ends with its command (the command line), with no
    /// events to send: a rename's or delete's later tries run here, before it answers, since a
    /// thread would die with the process and leave the edits owed in its memory only. Answers
    /// the envelope and, when a note's last try was refused, those notes and the edit their
    /// files still lack.
    pub fn finish_waiting(
        self,
        notes: &Arc<NotesService>,
        open: &OpenVault,
    ) -> (ProjectMutation, Option<NoteNames>) {
        let NoteWrite::Propagation(names, turn) = self.notes else {
            return (self.finish(notes, open, |_| {}), None);
        };
        let (owner, taken) = first_tries(notes, open, &names, turn);
        let failed = retry_owned(notes, open, owner, taken);
        let unwritten = (!failed.is_empty()).then_some(NoteNames {
            note_ids: failed,
            edit: names.edit,
        });
        (self.written.mutation, unwritten)
    }
}

/// Try 1 of a rename's or delete's names for each note, under a new owner; answers the owner
/// and the notes it owns, whose later tries are its to run.
fn first_tries(
    notes: &NotesService,
    open: &OpenVault,
    names: &NoteNames,
    ProjectTurn(mut owed): ProjectTurn,
) -> (Owner, Vec<String>) {
    let owner = NEXT_OWNER.fetch_add(1, Ordering::Relaxed);
    let mut failures = Vec::new();
    let taken = names
        .note_ids
        .iter()
        .filter(
            |note_id| match first_try(&mut owed, notes, open, note_id, &names.edit, owner) {
                Ok(()) => false,
                Err((taken, error)) => {
                    failures.push((*note_id, error));
                    taken
                }
            },
        )
        .cloned()
        .collect();
    drop(owed);
    for (note_id, error) in failures {
        refused(note_id, 1, &error);
    }
    (owner, taken)
}

/// A note of one vault.
type NoteKey = (String, String);

/// The edits a note owes: those a rename's or delete's try did not write, in the order their
/// commands landed, the tries the last of them had, and the retry thread that tries them.
#[derive(Debug)]
struct Owed {
    edits: Vec<NameEdit>,
    tries: u32,
    owner: Owner,
}

/// A rename's or delete's retry thread, the only one that tries the notes it owns.
type Owner = u64;

static NEXT_OWNER: AtomicU64 = AtomicU64::new(0);

/// Every note that owes edits. Also serializes a rename/delete from its project record write
/// through all the note first tries. A note write resolves names against the current project
/// records, so taking the lock only after the record changes can still unlink a note.
static OWED: LazyLock<Mutex<HashMap<NoteKey, Owed>>> = LazyLock::new(Mutex::default);

#[derive(Debug)]
pub(super) struct ProjectTurn(MutexGuard<'static, HashMap<NoteKey, Owed>>);

impl ProjectTurn {
    pub(super) fn begin(project_id: &str) -> Self {
        let owed = match OWED.try_lock() {
            Ok(owed) => owed,
            Err(TryLockError::Poisoned(error)) => error.into_inner(),
            Err(TryLockError::WouldBlock) => {
                tracing::debug!(target: "memry_desktop_kernel::tasks::project_turn", project_id, "waiting to change the project name");
                OWED.lock().unwrap_or_else(PoisonError::into_inner)
            }
        };
        Self(owed)
    }
}

fn key(open: &OpenVault, note_id: &str) -> NoteKey {
    (open.vault_id.clone(), note_id.to_owned())
}

/// [`try_names`], tried again after [`DEBOUNCE`] while it fails, [`NOTE_TRIES`] tries in all.
fn write_names(
    notes: &NotesService,
    open: &OpenVault,
    note_id: &str,
    edit: &NameEdit,
) -> Result<(), NotesError> {
    let mut tries = 1;
    loop {
        match try_names(notes, open, note_id, edit, tries) {
            Err(_) if tries < NOTE_TRIES => {
                tries += 1;
                sleep(DEBOUNCE);
            }
            done => return done,
        }
    }
}

/// Try `tries` of a link's or unlink's `edit`, behind the edits the note owes, which its write
/// settles; a refusal leaves them owed and keeps nothing of `edit`.
fn try_names(
    notes: &NotesService,
    open: &OpenVault,
    note_id: &str,
    edit: &NameEdit,
    tries: u32,
) -> Result<(), NotesError> {
    let written = {
        let mut owed = OWED.lock().unwrap_or_else(PoisonError::into_inner);
        let key = key(open, note_id);
        let mut edits = owed.get(&key).map_or_else(Vec::new, |o| o.edits.clone());
        edits.push(edit.clone());
        let written = write_once(notes, open, note_id, &edits);
        if written.is_ok() {
            owed.remove(&key);
        }
        written
    };
    written.inspect_err(|error| refused(note_id, tries, error))
}

/// Try 1 of a rename's or delete's `edit`, behind the edits the note owes. A refused note owes
/// `edit` too; reports the failure and whether this command's retry takes the note.
fn first_try(
    owed: &mut HashMap<NoteKey, Owed>,
    notes: &NotesService,
    open: &OpenVault,
    note_id: &str,
    edit: &NameEdit,
    owner: Owner,
) -> Result<(), (bool, NotesError)> {
    let key = key(open, note_id);
    let mut edits = owed.get(&key).map_or_else(Vec::new, |o| o.edits.clone());
    edits.push(edit.clone());
    match write_once(notes, open, note_id, &edits) {
        Ok(()) => {
            owed.remove(&key);
            Ok(())
        }
        Err(error) => {
            let taken = match owed.entry(key) {
                Entry::Occupied(mut held) => {
                    let held = held.get_mut();
                    (held.edits, held.tries) = (edits, 1);
                    false
                }
                Entry::Vacant(free) => {
                    free.insert(Owed {
                        edits,
                        tries: 1,
                        owner,
                    });
                    true
                }
            };
            Err((taken, error))
        }
    }
}

/// What the next try of an owed note did.
enum Retried {
    /// The file took the edits, a later write took them, or the vault closed.
    Settled,
    Refused,
    /// The last try was refused: the edits are no longer owed.
    GaveUp,
}

/// `owner`'s next try of the edits `note_id` owes, with the lock held across it.
fn retry_owed(notes: &NotesService, open: &OpenVault, note_id: &str, owner: Owner) -> Retried {
    let (tries, error) = {
        let mut owed = OWED.lock().unwrap_or_else(PoisonError::into_inner);
        let key = key(open, note_id);
        let Some(entry) = owed.get_mut(&key).filter(|entry| entry.owner == owner) else {
            drop(owed);
            tracing::info!(
                scope = SCOPE,
                note_id,
                "a later write took a note's owed project names"
            );
            return Retried::Settled;
        };
        entry.tries += 1;
        let tries = entry.tries;
        match write_once(notes, open, note_id, &entry.edits) {
            Ok(()) => {
                owed.remove(&key);
                return Retried::Settled;
            }
            Err(error) => {
                let ended = tries >= NOTE_TRIES || matches!(error, NotesError::Closed);
                if ended {
                    owed.remove(&key);
                }
                (tries, error)
            }
        }
    };
    if matches!(error, NotesError::Closed) {
        tracing::info!(
            scope = SCOPE,
            note_id,
            "the vault closed before a note took its project names"
        );
        return Retried::Settled;
    }
    refused(note_id, tries, &error);
    match tries < NOTE_TRIES {
        true => Retried::Refused,
        false => Retried::GaveUp,
    }
}

/// Logs try `tries` of a note's names refused: a warning before the last try, an error at it.
fn refused(note_id: &str, tries: u32, error: &NotesError) {
    if tries < NOTE_TRIES {
        tracing::warn!(
            scope = SCOPE,
            note_id,
            tries,
            "a note's project names wait for another try: {error}"
        );
    } else {
        tracing::error!(
            scope = SCOPE,
            note_id,
            tries,
            "a project write did not reach the note's file: {error}"
        );
    }
}

/// The later tries of the notes this command's first tries left owed, on [`RETRY_THREAD`] with
/// the caller's subscriber, each [`DEBOUNCE`] after the last; `propagate_failed` once with the
/// notes whose last try was refused. A thread that does not start leaves the notes `owner`
/// owns owed no more.
fn retry_off_command(notes: Arc<NotesService>, open: OpenVault, owner: Owner, taken: Vec<String>) {
    let vault_id = open.vault_id.clone();
    let note_ids = taken.clone();
    let dispatch = tracing::dispatcher::get_default(Dispatch::clone);
    let spawned = thread::Builder::new()
        .name(RETRY_THREAD.to_owned())
        .spawn(move || {
            tracing::dispatcher::with_default(&dispatch, || {
                retry_owned(&notes, &open, owner, taken);
            });
        });
    if let Err(error) = spawned {
        let mut owed = OWED.lock().unwrap_or_else(PoisonError::into_inner);
        for note_id in &note_ids {
            let key = (vault_id.clone(), note_id.clone());
            if owed.get(&key).is_some_and(|entry| entry.owner == owner) {
                owed.remove(&key);
            }
        }
        drop(owed);
        tracing::error!(
            scope = SCOPE,
            vault_id = %vault_id,
            ?note_ids,
            failed = note_ids.len(),
            "propagate_failed: the later tries did not start: {error}"
        );
    }
}

/// `owner`'s later tries of the notes it owns, each [`DEBOUNCE`] after the last, until each is
/// settled or its last try was refused; `propagate_failed` once with the count of those, which
/// it answers.
fn retry_owned(
    notes: &NotesService,
    open: &OpenVault,
    owner: Owner,
    mut taken: Vec<String>,
) -> Vec<String> {
    let mut failed = Vec::new();
    while !taken.is_empty() {
        sleep(DEBOUNCE);
        taken.retain(|note_id| match retry_owed(notes, open, note_id, owner) {
            Retried::Refused => true,
            Retried::Settled => false,
            Retried::GaveUp => {
                failed.push(note_id.clone());
                false
            }
        });
    }
    if !failed.is_empty() {
        tracing::error!(scope = SCOPE, failed = failed.len(), "propagate_failed");
    }
    failed
}

/// The note's `project` names after `edits` in order, into its file; nothing when they do not
/// change or the note is gone (`getEntityPropertiesRecord` reading none).
fn write_once(
    notes: &NotesService,
    open: &OpenVault,
    note_id: &str,
    edits: &[NameEdit],
) -> Result<(), NotesError> {
    let Some(listed) = open.vault.note_files().listed_by_id(note_id)? else {
        return Ok(());
    };
    let names = project_names(listed.properties.get(PROJECT_PROPERTY_KEY));
    let next = edits
        .iter()
        .fold(names.clone(), |names, edit| edit.apply(names));
    if next == names {
        return Ok(());
    }
    let values = Map::from_iter([(PROJECT_PROPERTY_KEY.to_owned(), json!(next))]);
    notes.merge_properties(open, note_id, values)?;
    Ok(())
}
