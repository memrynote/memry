//! The header status a task write gave a note: core refreshes it in the note's record
//! (`note_status::refresh`, desktop's `syncHeaderStatusForTask` after each task write of
//! `tasks/publisher.ts:45,58,70,85,97`), and the note's file, which the property panel reads and
//! the record mirrors, takes it here through the property writer.
//!
//! Every task write reaches it, whoever made it: the vault's task store and external feed hand
//! the notes to the follower [`NotesService::register_task_status`] installs on each open
//! ([`memry_core::api::vault::Vault::follow_task_status`]), as Electron's publisher rides every
//! `createDesktopTasksDomain` (the task commands, `agent/mcp/tools/handles-adapter.ts:107`, the
//! imports' `import/_shared/imported-note.ts:128,207` and the outside edits'
//! `tasks/reconcile-markdown-tasks.ts:44`). The follower runs on the vault's writer, so it only
//! queues the notes; one thread at a time takes them, each note once per batch.
//!
//! The value is the record's, read in the note's turn. A pick the user made after the task write
//! has landed in the file and the record by then, so it is the value and the file is left.
//! Electron reads the stored value before its queued merge and writes the derived one over such a
//! pick (`notes/header-status.ts:63-85`). Only a string value of a property core follows (named
//! `status`, declared as a status) goes in.
//!
//! Core writes a completion's checkbox flip and a deleted task's line removal into the note's
//! document only, so each note is scheduled for the write-back first, which brings its file up
//! to the document. Until it has, the seam keeps the file
//! ([`crate::vault::app_edit::Kept::BodyAhead`]). A file the seam keeps for now is tried again
//! after the write-back's [`DEBOUNCE`], [`TRIES`] tries in all: enough to outlast a big note's
//! pass, which the write-back holds up to [`MAX_COOLDOWN`] after its last one, then debounces.
//! A note whose file still does not take it is logged; the task write stands, as Electron's does.
//!
//! The command line (#3552) has no write-back and no thread that outlives the command. It
//! collects the notes from the same follower and gives each file, in one edit after the write,
//! what the write-back and this follow would give it: the document's body and the record's
//! header status ([`NotesService::follow_task_status_in_file`]). The edit goes to the file alone
//! (`BodySink::File`), so the app takes it as an outside edit, as Electron's command line wrote
//! the status through its notes service (`apps/cli/src/app-core/memry-app.ts:270`).
//!
//! The app feeds such a file by replacing the note's document with it, and follows the checkbox
//! lines that changed back to their tasks (`ExternalFeed::follow_task_checkboxes`). A file the
//! command line left with a change the app has not taken would so undo the task write, so the
//! command line asks [`NotesService::task_file_held`] of every note a write can reach before it
//! writes, and refuses when one is not held.

use std::collections::BTreeSet;
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::thread::{self, sleep};

use memry_core::api::vault::Vault;
use memry_core::domain::app_settings::AppSettings;
use memry_core::domain::note_status::is_header_status_property;
use memry_core::markdown::frontmatter::{
    YamlMap, YamlValue, deep_strict_equal, parse_markdown_note, serialize_updated_note,
};
use serde_json::Map;

use super::edit::{PropertyEdit, edited};
use crate::notes::error::{NotesError, SCOPE, kept_is_retryable};
use crate::notes::service::NotesService;
use crate::session::{OpenStage, OpenVault, Session};
use crate::vault::app_edit::{AppEdit, Edited, Kept, Precondition, file_is_whole_note};
use crate::vault::consumer::ChangeSource;
use crate::vault::note_file::read_note;
use crate::vault::writeback::{DEBOUNCE, Keep, MAX_COOLDOWN, Outcome, Over, output_over};

/// The type a header status property declares (`note_status`'s rule).
const STATUS_TYPE: &str = "status";

/// The tries a note's file gets, the first included, one [`DEBOUNCE`] apart: they span the
/// longest wait for the write-back's pass of the checkbox line, a note held for [`MAX_COOLDOWN`]
/// after its last pass and then debounced, with two tries to spare for a slow pass under load.
const TRIES: u32 =
    ((MAX_COOLDOWN.as_millis() + DEBOUNCE.as_millis()) / DEBOUNCE.as_millis()) as u32 + 2;

/// The notes task writes reached that no thread has taken yet, and the open vault's view their
/// files are written under.
#[derive(Default)]
pub(crate) struct StatusQueue {
    queued: Mutex<Queued>,
    open: Mutex<Option<OpenVault>>,
}

#[derive(Default)]
struct Queued {
    notes: Vec<(Weak<Vault>, BTreeSet<String>)>,
    taking: bool,
}

impl NotesService {
    /// Every open and close hook the service owns: the tag rename's resume and the task status
    /// follower.
    pub fn register(self: &Arc<Self>, session: &Session) {
        self.register_resume(session);
        self.register_task_status(session);
    }

    /// On every open, before its watcher's walk, the vault's task writes start handing this
    /// service the notes whose header status they refreshed; a close lets go of its view. The
    /// follower holds the vault and the service weakly, so it keeps neither alive.
    pub fn register_task_status(self: &Arc<Self>, session: &Session) {
        let notes = Arc::downgrade(self);
        session.on_open(
            "task-status-follow",
            OpenStage::LockGuard,
            Arc::new(move |open| {
                if let Some(service) = notes.upgrade() {
                    *lock(&service.task_status.open) = Some(open.clone());
                }
                let (notes, vault) = (notes.clone(), Arc::downgrade(&open.vault));
                open.vault
                    .follow_task_status(Arc::new(move |note_ids| match notes.upgrade() {
                        Some(notes) => notes.queue_status(&vault, note_ids),
                        None => tracing::warn!(
                            scope = SCOPE,
                            notes = note_ids.len(),
                            "no notes service: a task write's header status stays out of the files"
                        ),
                    }));
                Ok(())
            }),
        );
        let notes = Arc::downgrade(self);
        session.on_close(
            "task-status-follow",
            Arc::new(move |view| {
                let Some(service) = notes.upgrade() else {
                    return;
                };
                let mut open = lock(&service.task_status.open);
                if open
                    .as_ref()
                    .is_some_and(|open| Arc::ptr_eq(&open.vault, &view.vault))
                {
                    *open = None;
                }
            }),
        );
    }

    /// Queues `note_ids` of `vault` and starts the thread that takes them unless one runs. Never
    /// waits on the vault: it runs on its writer.
    fn queue_status(self: &Arc<Self>, vault: &Weak<Vault>, note_ids: Vec<String>) {
        let mut queued = lock(&self.task_status.queued);
        match queued.notes.iter_mut().find(|(of, _)| of.ptr_eq(vault)) {
            Some((_, notes)) => notes.extend(note_ids),
            None => queued
                .notes
                .push((vault.clone(), note_ids.into_iter().collect())),
        }
        if queued.taking {
            return;
        }
        let notes = Arc::clone(self);
        match thread::Builder::new()
            .name("task-status-follow".to_owned())
            .spawn(move || notes.take_status())
        {
            Ok(_) => queued.taking = true,
            Err(error) => tracing::warn!(
                scope = SCOPE,
                "the queued notes' header status waits for the next task write: {error}"
            ),
        }
    }

    /// Takes the queued notes until none is left, each batch into its vault's files while that
    /// vault is open.
    fn take_status(&self) {
        loop {
            let batch = {
                let mut queued = lock(&self.task_status.queued);
                if queued.notes.is_empty() {
                    queued.taking = false;
                    return;
                }
                std::mem::take(&mut queued.notes)
            };
            for (vault, note_ids) in batch {
                let note_ids: Vec<String> = note_ids.into_iter().collect();
                let open = lock(&self.task_status.open).clone().filter(|open| {
                    vault
                        .upgrade()
                        .is_some_and(|vault| Arc::ptr_eq(&open.vault, &vault))
                });
                match open {
                    Some(open) => self.follow_header_status(&open, &note_ids),
                    None => tracing::warn!(
                        scope = SCOPE,
                        notes = note_ids.len(),
                        "the vault closed before its notes' files took the header status their tasks set"
                    ),
                }
            }
        }
    }

    /// After a landed task write: each note's file takes the header status the write refreshed
    /// in its record.
    fn follow_header_status(&self, open: &OpenVault, note_ids: &[String]) {
        for note_id in note_ids {
            self.tier.schedule(note_id);
        }
        for note_id in note_ids {
            if let Err(error) = self.follow_header_status_of(open, note_id) {
                tracing::warn!(
                    scope = SCOPE,
                    note_id = note_id.as_str(),
                    "a note's file did not take the header status its tasks set: {error}"
                );
            }
        }
    }

    fn follow_header_status_of(&self, open: &OpenVault, note_id: &str) -> Result<(), NotesError> {
        let mut tries = 1;
        loop {
            let decide = || self.record_header_status(open, note_id);
            match self.edit_properties_decided(open, note_id, decide) {
                Ok(_) => return Ok(()),
                Err(NotesError::EditKept(kept)) if kept_is_retryable(&kept) && tries < TRIES => {
                    tracing::info!(
                        scope = SCOPE,
                        note_id,
                        tries,
                        "a note's header status waits for another try: {kept:?}"
                    );
                    tries += 1;
                    sleep(DEBOUNCE);
                }
                Err(error) => return Err(error),
            }
        }
    }

    /// The command line's follow of a landed task write: the note's file takes the checkbox
    /// lines core wrote into its document, as a write-back pass writes them ([`output_over`]),
    /// and the header status its record holds, in one edit. Only a file its row names, or the
    /// one `vouched` names (the hash [`Self::task_file_held`] found held before the write), is
    /// written; any other is [`Kept::FileChanged`] and left. A file that is the whole note
    /// ([`file_is_whole_note`]) takes the status in its own text, as the command line's other
    /// edits of it do. The edit goes to the file alone, so the app takes it as an outside edit.
    pub fn follow_task_status_in_file(
        &self,
        open: &OpenVault,
        note_id: &str,
        vouched: Option<&str>,
    ) -> Result<(), NotesError> {
        let status = self.record_header_status(open, note_id)?;
        let settings = self.tier.device().app_settings(&open.vault).ok();
        let to_file = self.writes_files_only();
        let own = self.tier.own_files();
        let seam = AppEdit::new(&self.tier, open)?;
        let save = Precondition::Save(&own, None);
        let written = self.order.run(note_id, |turn| {
            seam.run(turn, save, ChangeSource::AppEdit, |_| {
                task_status_text(open, settings.as_ref(), note_id, &status, vouched, to_file)
            })
        })?;
        match written {
            Edited::Kept(kept) => Err(NotesError::EditKept(kept)),
            Edited::Wrote { .. } | Edited::Unchanged { .. } => Ok(()),
        }
    }

    /// Before a command-line task write that can reach `note_id`: the hash of the note's file
    /// when the app's next feed of it keeps the note's document as it is, so the write's
    /// checkbox flip survives it. That file is held when its row names it, or when it is the
    /// text the document writes out over it (an earlier command-line write the app has not fed
    /// yet), or when it is the whole note ([`file_is_whole_note`]: the command line made or
    /// edited it and the app has not fed it into the empty document, which a task write leaves
    /// empty). Any other file holds a change the app has not taken: [`Kept::FileChanged`].
    /// `None` for a note with no row or no file, which the write leaves.
    pub fn task_file_held(
        &self,
        open: &OpenVault,
        note_id: &str,
    ) -> Result<Option<String>, NotesError> {
        let Some(row) = open.vault.note_files().by_id(note_id)? else {
            return Ok(None);
        };
        let Some(file) = read_note(&open.path, &row.path)? else {
            return Ok(None);
        };
        if row.content_hash.as_deref() == Some(file.hash.as_str())
            || (self.writes_files_only()
                && file_is_whole_note(&open.vault, note_id, row.content_hash.as_deref())?)
        {
            return Ok(Some(file.hash));
        }
        let settings = self.tier.device().app_settings(&open.vault).ok();
        let made = (&*open.vault, settings.as_ref(), open.path.as_path());
        match output_over(made, note_id, &row.path, &file, Over::OnDisk, None) {
            Ok(text) if text == file.raw => Ok(Some(file.hash)),
            _ => Err(NotesError::kept(note_id, Kept::FileChanged)),
        }
    }

    /// The edit that gives the file the header status the note's record holds; an empty merge,
    /// which writes nothing, for a note with none.
    fn record_header_status(
        &self,
        open: &OpenVault,
        note_id: &str,
    ) -> Result<PropertyEdit, NotesError> {
        let types = self.definition_types(open);
        let record = open
            .vault
            .note_files()
            .listed_by_id(note_id)?
            .map(|listed| listed.properties)
            .unwrap_or_default();
        let status = record.into_iter().find(|(name, value)| {
            is_header_status_property(name)
                && value.is_string()
                && types.get(name).map(String::as_str) == Some(STATUS_TYPE)
        });
        Ok(PropertyEdit::Merge(Map::from_iter(status)))
    }
}

/// The note's file with its document's body and `status` (the header status edit), read under
/// the rows' lane; `None` leaves the file. The command line's writer (`to_file`) edits a file
/// that is the whole note ([`file_is_whole_note`]) in its own text.
fn task_status_text(
    open: &OpenVault,
    settings: Option<&AppSettings>,
    note_id: &str,
    status: &PropertyEdit,
    vouched: Option<&str>,
    to_file: bool,
) -> Result<Option<String>, NotesError> {
    let Some(row) = open.vault.note_files().by_id(note_id)? else {
        return Ok(None);
    };
    let Some(file) = read_note(&open.path, &row.path)? else {
        return Ok(None);
    };
    let hash = Some(file.hash.as_str());
    let whole = to_file && file_is_whole_note(&open.vault, note_id, row.content_hash.as_deref())?;
    if !whole && row.content_hash.as_deref() != hash && vouched != hash {
        return Err(NotesError::EditKept(Kept::FileChanged));
    }
    let made = (&*open.vault, settings, open.path.as_path());
    let text = match whole {
        true => Ok(file.raw.clone()),
        false => output_over(made, note_id, &row.path, &file, Over::OnDisk, None),
    };
    let text = text.map_err(|outcome| match outcome {
        Outcome::FrontmatterUnreadable(_) => NotesError::FrontmatterUnreadable,
        Outcome::Kept(Keep::FileAhead) => NotesError::EditKept(Kept::FileAhead),
        Outcome::Kept(Keep::BodyNotPulled) => NotesError::EditKept(Kept::BodyNotPulled),
        Outcome::Kept(Keep::NoNote) => NotesError::EditKept(Kept::NoBody),
        _ => NotesError::EditKept(Kept::NotRepresentable),
    })?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    let parsed = parse_markdown_note(text).map_err(|_| NotesError::FrontmatterUnreadable)?;
    let read = match &parsed.frontmatter {
        YamlValue::Map(map) => (**map).clone(),
        _ if parsed.raw_frontmatter_block.is_none() => YamlMap::new(),
        _ => return Err(NotesError::FrontmatterNotAMap),
    };
    let next = edited(&read, status)?;
    if deep_strict_equal(&YamlValue::map(read.clone()), &YamlValue::map(next.clone())) {
        return Ok(Some(text.to_owned()));
    }
    let body = parsed.content.clone();
    Ok(Some(serialize_updated_note(
        parsed, &read, next, &body, true,
    )?))
}

fn lock<T>(slot: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    slot.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tries_outlast_the_longest_write_back_wait() {
        assert!(DEBOUNCE * (TRIES - 1) > MAX_COOLDOWN + DEBOUNCE);
    }
}
