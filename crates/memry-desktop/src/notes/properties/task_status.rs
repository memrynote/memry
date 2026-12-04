//! The header status a task write gave a note: core refreshes it in the note's record
//! (`note_status::refresh`, desktop's `syncHeaderStatusForTask` after each task write of
//! `tasks/publisher.ts:45,58,70,85,97`), and the note's file, which the property panel reads and
//! the record mirrors, takes it here through the property writer.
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
//! after the write-back's [`DEBOUNCE`], [`TRIES`] tries in all. A note whose file still does not
//! take it is logged; the task write stands, as Electron's does.

use std::thread::sleep;

use memry_core::domain::note_status::is_header_status_property;
use serde_json::Map;

use super::edit::PropertyEdit;
use crate::notes::error::{NotesError, SCOPE, kept_is_retryable};
use crate::notes::service::NotesService;
use crate::session::OpenVault;
use crate::vault::writeback::DEBOUNCE;

/// The type a header status property declares (`note_status`'s rule).
const STATUS_TYPE: &str = "status";

/// The tries a note's file gets, the first included: the write-back's pass for the checkbox line
/// runs within two of them, with room for a slow pass under load.
const TRIES: u32 = 10;

impl NotesService {
    /// After a landed task write: each note's file takes the header status the write refreshed
    /// in its record ([`memry_core::api::task_store::TaskStore::take_status_notes`]).
    pub fn follow_header_status(&self, open: &OpenVault, note_ids: &[String]) {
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
