//! Batched note-list reads over `NoteFiles`, separated to keep `api/note_files.rs` under the line
//! ceiling.

use std::collections::HashMap;

use super::NoteFiles;
use crate::api::errors::StorageError;
use crate::domain::note_files;
use crate::domain::note_list::{self, NoteFileRef};

impl NoteFiles {
    /// Live note titles for `note_ids` that have a file row ([`note_list::titles_by_ids`]).
    pub fn listed_titles_by_ids(
        &self,
        note_ids: &[String],
    ) -> Result<HashMap<String, String>, StorageError> {
        let refs: Vec<&str> = note_ids.iter().map(String::as_str).collect();
        self.db
            .read_blocking(|conn| note_list::titles_by_ids(conn, &refs))
    }

    /// Live note file references for `note_ids` that have a file row
    /// ([`note_list::file_refs_by_ids`]).
    pub fn listed_file_refs_by_ids(
        &self,
        note_ids: &[String],
    ) -> Result<HashMap<String, NoteFileRef>, StorageError> {
        let refs: Vec<&str> = note_ids.iter().map(String::as_str).collect();
        self.db
            .read_blocking(|conn| note_list::file_refs_by_ids(conn, &refs))
    }

    /// Resolves `(note_id, path)` for explicit `note_ids` and `folder_paths` in one pooled read
    /// ([`note_files::resolve_delete_targets`]).
    pub fn resolve_delete_targets(
        &self,
        note_ids: &[String],
        folder_paths: &[String],
    ) -> Result<Vec<(String, String)>, StorageError> {
        let id_refs: Vec<&str> = note_ids.iter().map(String::as_str).collect();
        let folder_refs: Vec<&str> = folder_paths.iter().map(String::as_str).collect();
        self.db
            .read_blocking(|conn| note_files::resolve_delete_targets(conn, &id_refs, &folder_refs))
    }
}
