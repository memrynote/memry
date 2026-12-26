//! The tasks a note carries, for the delete dialog's "also delete its tasks" (Electron's
//! `notes:get-carried-tasks`, `tasks/note-carried-tasks.ts`).
//!
//! A note holds a task as a `- [ ] Title {task:<id>}` line. Deleting the note removes the line
//! and nothing else: the task stays in Tasks. The dialog asks first, and this is what it asks
//! about.
//!
//! Only lines count, not linked notes. A task linked to the note from the Tasks view never lived
//! in it, and deleting the note must not take it. A task whose line is here but which is also
//! linked to a note that survives the delete is left out too: it still has a home.

use std::collections::HashSet;
use std::io::Read;

use memry_core::markdown::shared::task_block::scan_task_checkbox_states;
use serde::{Deserialize, Serialize};

use super::service::TasksService;
use crate::notes::error::NotesError;
use crate::session::OpenVault;
use crate::shell::file_open::OpenError;
use crate::vault::note_file::large_by_size;
use crate::vault::paths::open_vault_file;

/// `NoteCarriedTasksSchema`'s bounds.
const MAX_NOTES: usize = 10_000;
const MAX_FOLDERS: usize = 1_000;

/// `CarriedTasksInput`: the notes a delete is about to remove, by id, and folders by path
/// (every note under them).
#[derive(Debug, Clone, Default, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CarriedTasksInput {
    #[serde(default)]
    #[specta(optional)]
    pub note_ids: Option<Vec<String>>,
    #[serde(default)]
    #[specta(optional)]
    pub folder_paths: Option<Vec<String>>,
}

impl CarriedTasksInput {
    /// Whether it breaks a `NoteCarriedTasksSchema` bound, which the caller refuses.
    pub fn out_of_bounds(&self) -> bool {
        self.note_ids
            .as_ref()
            .is_some_and(|ids| ids.len() > MAX_NOTES)
            || self
                .folder_paths
                .as_ref()
                .is_some_and(|paths| paths.len() > MAX_FOLDERS)
    }
}

/// `CarriedTasksResponse`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CarriedTasksResponse {
    pub task_ids: Vec<String>,
}

/// `getCarriedTaskIds`: the live tasks whose line sits in one of the notes, in first-seen order,
/// minus those linked to a note that survives the delete.
pub fn carried_task_ids(
    open: &OpenVault,
    tasks: &TasksService,
    input: CarriedTasksInput,
) -> Result<CarriedTasksResponse, NotesError> {
    let note_ids = input.note_ids.unwrap_or_default();
    let folder_paths = input.folder_paths.unwrap_or_default();
    let files = open.vault.note_files();

    // The notes being deleted, each once, in Electron's `Map` order.
    let mut notes: Vec<(String, String)> = Vec::new();
    let mut deleting: HashSet<String> = HashSet::new();
    for note_id in &note_ids {
        if let Some(row) = files.by_id(note_id)?
            && deleting.insert(row.note_id.clone())
        {
            notes.push((row.note_id, row.path));
        }
    }
    if !folder_paths.is_empty() {
        let all = files.list_paths()?;
        for folder in &folder_paths {
            let prefix = format!("{}/", folder.trim_end_matches('/'));
            for (id, path) in all.iter().filter(|(_, path)| path.starts_with(&prefix)) {
                if deleting.insert(id.clone()) {
                    notes.push((id.clone(), path.clone()));
                }
            }
        }
    }

    let mut found: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for (_, path) in &notes {
        let Some(markdown) = carrier_markdown(open, path)? else {
            continue;
        };
        for (task_id, _) in scan_task_checkbox_states(&markdown) {
            if seen.insert(task_id.clone()) {
                found.push(task_id);
            }
        }
    }

    let mut task_ids = Vec::new();
    for task_id in found {
        let Some(task) = tasks.get(&task_id)? else {
            continue;
        };
        let mut homed = false;
        for note_id in &task.task.linked_note_ids {
            if !deleting.contains(note_id) && files.by_id(note_id)?.is_some() {
                homed = true;
                break;
            }
        }
        if !homed {
            task_ids.push(task_id);
        }
    }
    Ok(CarriedTasksResponse { task_ids })
}

/// The note file's text, `None` when it is gone, sits outside the vault (its task ids are not
/// this note's) or is over the note byte ceiling: such a file opens read-only and never reached
/// the editor, so no task line in it was ever converted.
fn carrier_markdown(open: &OpenVault, path: &str) -> Result<Option<String>, NotesError> {
    let mut file = match open_vault_file(&open.path, path) {
        Ok(Some(file)) => file,
        Ok(None) => return Ok(None),
        Err(OpenError::Outside) => {
            tracing::warn!(
                scope = "NoteCarriedTasks",
                "skipped a note file outside the vault"
            );
            return Ok(None);
        }
        Err(error) => return Err(error.into()),
    };
    if large_by_size(file.metadata()?.len()).is_some() {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
}
