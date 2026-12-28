//! Folder-prefix queries over `NoteFiles`, separated to keep `api/note_files.rs` under the line
//! ceiling.

use super::NoteFiles;
use crate::api::errors::StorageError;
use crate::domain::note_files::{self, FolderNoteInfo, NoteFile};

impl NoteFiles {
    /// Every row strictly under `folder/` with its live note title and journal date
    /// ([`note_files::list_folder_move_info`]).
    pub fn list_folder_move_info(&self, folder: &str) -> Result<Vec<FolderNoteInfo>, StorageError> {
        let folder = folder.to_owned();
        self.db
            .read_blocking(move |conn| note_files::list_folder_move_info(conn, &folder))
    }

    /// Every `note_files` row at `folder` or strictly under `folder/`
    /// ([`note_files::list_within_folder`]).
    pub fn list_within_folder(&self, folder: &str) -> Result<Vec<NoteFile>, StorageError> {
        let folder = folder.to_owned();
        self.db
            .read_blocking(move |conn| note_files::list_within_folder(conn, &folder))
    }

    /// Whether any `note_files` row sits at `folder` or strictly under `folder/`
    /// ([`note_files::has_path_within`]).
    pub fn has_path_within(&self, folder: &str) -> Result<bool, StorageError> {
        let folder = folder.to_owned();
        self.db
            .read_blocking(move |conn| note_files::has_path_within(conn, &folder))
    }
}
