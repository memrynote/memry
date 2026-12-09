//! The sidebar's manual order of notes and folders (`notes:reorder`, `notes:get-all-positions`
//! and `notes:get-positions` of `ipc/notes-handlers.ts`), over the core's device-local
//! `note_positions`
//! ([`memry_core::domain::note_positions`]). As in Electron, a reorder writes the paths the
//! renderer sends as they are; a rename or move carries its own slot in its transaction.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::error::NotesError;
use crate::session::OpenVault;

/// `paths` become the order of `folder` (`""` is the root): slot `i` for the item at `i`.
pub fn reorder(open: &OpenVault, folder: &str, paths: Vec<String>) -> Result<(), NotesError> {
    Ok(open.vault.note_positions().reorder(folder, paths)?)
}

/// One `note_positions` row as Electron's `getNotesInFolder` answers it (`NotePosition`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FolderPosition {
    pub path: String,
    pub folder_path: String,
    pub position: i64,
}

/// The ordered items directly in `folder` (`""` is the root), in order
/// (`getNotesInFolder`, `database/queries/note-positions.ts:9`).
pub fn in_folder(open: &OpenVault, folder: &str) -> Result<Vec<FolderPosition>, NotesError> {
    let rows = open.vault.note_positions().in_folder(folder)?;
    Ok(rows
        .into_iter()
        .map(|row| FolderPosition {
            path: row.path,
            folder_path: row.folder_path,
            position: row.position,
        })
        .collect())
}

/// Every ordered item's slot, by its vault-relative path.
pub fn all(open: &OpenVault) -> Result<BTreeMap<String, i64>, NotesError> {
    let rows = open.vault.note_positions().all()?;
    Ok(rows
        .into_iter()
        .map(|row| (row.path, row.position))
        .collect())
}
