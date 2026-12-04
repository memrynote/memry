//! The production [`ImportSink`]: an import's writes over the open vault's owners. Notes go
//! through [`create_imported_note`] (`createImportedNote`) or [`NotesService::create`]
//! (`createNote`), attachments through [`attachments::save`] (`saveAttachment`), and tasks,
//! projects and reminders through [`ImportTaskWrites`]. No write here touches SQL or a vault
//! file directly, and a note is never written over: core refuses an id the vault holds and the
//! create picks a free file name.
//!
//! An [`ImportedNote`] reaches `createNote` as Electron's importers built `NoteCreateInput`: its
//! frontmatter properties in their order, the YAML ones JSON cannot hold (a `Date`, a `Buffer`)
//! kept in their type for the file ([`NewNoteFile::file_values`]) and their JSON form for the
//! record, and the source file's `created` and `modified` instants as the note's dates.
//!
//! Journal entries and inbox bookmarks are not written yet: those calls fail their item with
//! [`NOT_SUPPORTED`], so an Apple Journal, NotePlan calendar or Raindrop import reports what it
//! could not write instead of losing it.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use chrono::DateTime;
use memry_core::api::notes_write::NotesWriter;
use memry_core::markdown::frontmatter::{YamlMap, YamlValue, iso_string, yaml_to_json};
use serde_json::{Map, Value, json};

use super::imported_note::create_imported_note;
use super::task_writes::ImportTaskWrites;
use super::{
    ImportSink, ImportedBookmark, ImportedJournalEntry, ImportedNote, ImportedProjectTask,
    ImportedStatus, ImportedTask, ImportedTickTickTask, JournalEntry, ProjectStatus, SinkError,
};
use crate::attachments::{self, SavedAttachment};
use crate::notes::create::NewNoteFile;
use crate::notes::service::NotesService;
use crate::session::OpenVault;

/// The failure of a write this sink does not make yet.
pub const NOT_SUPPORTED: &str = "This import is not supported yet";

pub struct CoreSink {
    notes: Arc<NotesService>,
    open: OpenVault,
    writes: ImportTaskWrites,
    wrote_notes: AtomicBool,
}

impl CoreSink {
    pub fn new(notes: Arc<NotesService>, open: OpenVault, writes: ImportTaskWrites) -> Self {
        Self {
            notes,
            open,
            writes,
            wrote_notes: AtomicBool::new(false),
        }
    }

    /// Whether a note, task or project write landed an outbox row, so the run's caller asks
    /// sync for one push once the run is done.
    pub fn wrote_rows(&self) -> bool {
        self.wrote_notes.load(Ordering::Relaxed) || self.writes.wrote_tasks()
    }

    fn created(&self) {
        self.wrote_notes.store(true, Ordering::Relaxed);
    }
}

fn not_supported<T>() -> Result<T, SinkError> {
    Err(SinkError(NOT_SUPPORTED.to_owned()))
}

/// `NoteCreateInput` of an imported note (module doc).
pub fn new_note_file(note: ImportedNote) -> NewNoteFile {
    let mut properties = Map::new();
    let mut file_values = YamlMap::new();
    for (name, value) in note.properties.iter() {
        if yaml_to_json(value).is_none() {
            file_values.insert(name.to_owned(), value.clone());
        }
        properties.insert(name.to_owned(), json_form(value));
    }
    NewNoteFile {
        id: note.id,
        title: note.title,
        content: note.content,
        folder: note.folder,
        tags: note.tags,
        properties,
        file_values,
        created: note.created.as_deref().and_then(instant_ms),
        modified: note.modified.as_deref().and_then(instant_ms),
        ..NewNoteFile::default()
    }
}

/// `JSON.stringify` of a gray-matter value: a `Date` is its ISO string, a `Buffer`
/// `{ type: 'Buffer', data }`, a number that is not finite `null`.
fn json_form(value: &YamlValue) -> Value {
    match value {
        YamlValue::Date(ms) => Value::String(iso_string(*ms)),
        YamlValue::Binary(bytes) => json!({ "type": "Buffer", "data": bytes.as_slice() }),
        YamlValue::Seq(items) => Value::Array(items.iter().map(json_form).collect()),
        YamlValue::Map(map) => Value::Object(
            map.iter()
                .map(|(key, value)| (key.to_owned(), json_form(value)))
                .collect(),
        ),
        other => yaml_to_json(other).unwrap_or(Value::Null),
    }
}

/// An importer's `toISOString()` instant in epoch milliseconds. One that does not parse keeps
/// the create's time, with a warning.
fn instant_ms(text: &str) -> Option<i64> {
    match DateTime::parse_from_rfc3339(text) {
        Ok(instant) => Some(instant.timestamp_millis()),
        Err(error) => {
            tracing::warn!(scope = "import", %error, "an imported note's date did not parse; it gets the import time");
            None
        }
    }
}

fn failed(error: impl std::fmt::Display) -> SinkError {
    SinkError(error.to_string())
}

impl ImportSink for CoreSink {
    fn new_note_id(&self) -> String {
        NotesWriter::new_note_id()
    }

    fn save_attachment(
        &self,
        note_id: &str,
        file_name: &str,
        bytes: &[u8],
    ) -> Result<SavedAttachment, SinkError> {
        attachments::save(&self.open.path, note_id, None, file_name, bytes).map_err(failed)
    }

    fn discard_attachments(&self, note_id: &str, saved: &[SavedAttachment]) {
        if let Err(error) = attachments::discard_unwritten(&self.open.path, note_id, saved) {
            tracing::warn!(scope = "import", note_id, %error, "the attachments of a note that was not written stay on disk");
        }
    }

    fn create_note(&self, note: ImportedNote) -> Result<(), SinkError> {
        create_imported_note(&self.notes, &self.open, &self.writes, new_note_file(note))
            .map(|_| self.created())
            .map_err(failed)
    }

    fn create_note_as_written(&self, note: ImportedNote) -> Result<(), SinkError> {
        self.notes
            .create(&self.open, new_note_file(note))
            .map(|_| self.created())
            .map_err(failed)
    }

    fn inbox_project_id(&self) -> Option<String> {
        self.writes.inbox_project_id()
    }

    fn nested_subtasks(&self) -> bool {
        self.writes.nested_subtasks()
    }

    fn create_task(&self, task: ImportedTask) -> Result<String, SinkError> {
        self.writes.create_task(task)
    }

    fn complete_task(&self, id: &str, completed_at: Option<&str>) -> Result<(), SinkError> {
        self.writes.complete_task(id, completed_at)
    }

    fn archive_task(&self, id: &str) -> Result<(), SinkError> {
        self.writes.archive_task(id)
    }

    fn journal_entry_id(&self, _date: &str) -> Result<String, SinkError> {
        not_supported()
    }

    fn read_journal_entry(&self, _date: &str) -> Result<Option<JournalEntry>, SinkError> {
        not_supported()
    }

    fn create_journal_entry(&self, _entry: ImportedJournalEntry) -> Result<(), SinkError> {
        not_supported()
    }

    fn save_bookmark(&self, _bookmark: ImportedBookmark) -> Result<(), SinkError> {
        not_supported()
    }

    fn create_project(&self, name: &str) -> Result<String, SinkError> {
        self.writes.create_project(name)
    }

    fn create_project_task(&self, task: ImportedProjectTask) -> Result<String, SinkError> {
        self.writes.create_project_task(task)
    }

    fn create_status_project(
        &self,
        name: &str,
        statuses: &[ImportedStatus],
    ) -> Result<String, SinkError> {
        self.writes.create_status_project(name, statuses)
    }

    fn project_statuses(&self, project_id: &str) -> Vec<ProjectStatus> {
        self.writes.project_statuses(project_id)
    }

    fn create_ticktick_task(&self, task: ImportedTickTickTask) -> Result<String, SinkError> {
        self.writes.create_ticktick_task(task)
    }

    fn create_reminder(&self, task_id: &str, remind_at: &str) -> Result<(), SinkError> {
        self.writes.create_reminder(task_id, remind_at)
    }
}
