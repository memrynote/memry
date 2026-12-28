//! `createImportedNote` (`apps/desktop/src/main/import/_shared/imported-note.ts`): the note
//! write of the production import sink, with its checklist step. The `- [ ] ...` lines of the
//! body become task rows in the import target ([`ImportTaskWrites::import_target`]) and are
//! rewritten to their `{task:<id>}` lines ([`convert_checklists_to_tasks`]) before the note is
//! written, so the file, the row and the body agree from the first byte.
//!
//! The note's id is fixed before the tasks are made, since each task links to it. When the
//! note write then fails, [`NotesService::create`] has taken back what it made, and the rows
//! this note created are deleted ([`ImportTaskWrites::delete_imported_tasks`]): no task is
//! left linked to a note that was never written. Rows of other notes, and any the vault held,
//! are not touched. A cancel stops an importer between notes, never inside this call, so every
//! note an import wrote keeps its tasks and every task it keeps has its line.
//!
//! A crash between the task rows and the note write leaves those rows linked to a note id no
//! row holds, as Electron's order does; no line ever names a row that is gone.

use chrono::{Local, Utc};
use memry_core::api::notes_write::NotesWriter;

use super::checklist::{CreatedChecklistTask, convert_checklists_to_tasks};
use super::task_writes::ImportTaskWrites;
use crate::notes::create::NewNoteFile;
use crate::notes::error::NotesError;
use crate::notes::service::NotesService;
use crate::notes::view::NoteView;
use crate::session::OpenVault;

/// `createImportedNote(input)`: `note` as `createNote` takes it, its checklist lines made tasks
/// first (module doc).
pub fn create_imported_note(
    notes: &NotesService,
    open: &OpenVault,
    writes: &ImportTaskWrites,
    note: NewNoteFile,
) -> Result<NoteView, NotesError> {
    create_with_checklist_tasks(notes, open, writes, note).map(|(note, ..)| note)
}

/// [`create_imported_note`] that also answers the body it wrote and the tasks its checklist
/// lines became, for the agent's reply (`writeAgentBody`, `tools/agent-checklists.ts:118`).
pub fn create_with_checklist_tasks(
    notes: &NotesService,
    open: &OpenVault,
    writes: &ImportTaskWrites,
    mut note: NewNoteFile,
) -> Result<(NoteView, String, Vec<CreatedChecklistTask>), NotesError> {
    let id = note.id.get_or_insert_with(NotesWriter::new_note_id).clone();
    if note.content.is_empty() {
        return notes
            .create(open, note)
            .map(|note| (note, String::new(), Vec::new()));
    }
    let planned = convert_checklists_to_tasks(
        writes,
        || writes.import_target(),
        &id,
        &note.content,
        |_| false,
        Utc::now(),
        &Local,
    );
    // Commit this note's checklist tasks in one transaction before writing the `.md` file so
    // no `{task:<id>}` line ever names a row that has not committed yet. If the flush fails
    // (including a mid-batch refusal or SQLite fault), roll back any tasks that did commit and
    // abort the note write so no file lands with dangling `{task:<id>}` markers.
    if !planned.created.is_empty()
        && let Err(error) = writes.flush()
    {
        tracing::warn!(
            scope = "import",
            note_id = id.as_str(),
            %error,
            "flushing checklist tasks before note write failed; rolling back"
        );
        writes.delete_imported_tasks(&id, &planned.created);
        return Err(NotesError::Storage(
            memry_core::api::errors::StorageError::Failed { what: error.0 },
        ));
    }
    note.content = planned.markdown.clone();
    let created = notes.create(open, note).inspect_err(|error| {
        tracing::warn!(scope = "import", note_id = id.as_str(), %error, "an imported note was not written; rolling back its checklist tasks");
        writes.delete_imported_tasks(&id, &planned.created);
    })?;
    Ok((created, planned.markdown, planned.created))
}
