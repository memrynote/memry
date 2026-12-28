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
//! A journal day goes through the journal owner ([`journal`]), and a bookmark into the Inbox
//! through core's import write ([`bookmark`]). Apple Journal writes notes, not days.
//!
//! The new files of notes, days and attachments sync in batches ([`SyncBatch`]): once
//! [`FLUSH_AFTER`] wait, and at [`ImportSink::finish`]. One sync per file was most of a
//! 1000-note import's time (#7373). Their rows name their files only after the flush
//! ([`crate::notes::held_rows`]), so a power cut never turns a lost file into a synced delete.

mod bookmark;
mod journal;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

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
use crate::vault::fs_atomic::SyncBatch;
use crate::vault::layout::MEMRY_DIR;

pub use bookmark::ImportInbox;

/// New files whose syncs may wait: about 128 notes with an image each, and what a power cut
/// can lose of an import (`vault::fs_atomic::deferred`).
const FLUSH_AFTER: usize = 256;

pub struct CoreSink {
    notes: Arc<NotesService>,
    open: OpenVault,
    writes: ImportTaskWrites,
    inbox: ImportInbox,
    /// The text of each day [`ImportSink::read_journal_entry`] answered, until that day is
    /// written: what the entry an importer builds over it starts with ([`journal`]).
    days_read: Mutex<HashMap<String, String>>,
    syncs: Mutex<SyncBatch>,
}

impl CoreSink {
    pub fn new(
        notes: Arc<NotesService>,
        open: OpenVault,
        writes: ImportTaskWrites,
        inbox: ImportInbox,
    ) -> Self {
        Self {
            notes,
            open,
            writes: writes.with_batching(),
            inbox,
            days_read: Mutex::new(HashMap::new()),
            syncs: Mutex::new(SyncBatch::default()),
        }
    }

    /// `write` with its new files' syncs left to the batch, flushed once [`FLUSH_AFTER`] wait.
    fn batched<T>(&self, write: impl FnOnce() -> T) -> T {
        let mut syncs = self.syncs.lock().unwrap_or_else(PoisonError::into_inner);
        let written = syncs.defer(write);
        if syncs.len() >= FLUSH_AFTER {
            self.settle(&mut syncs);
        }
        written
    }

    /// Flushes the batch, then writes the rows held for its files: only when every sync
    /// succeeded, else they stay without hashes ([`crate::notes::held_rows`]).
    fn settle(&self, syncs: &mut SyncBatch) {
        let synced = syncs.flush();
        self.notes.settle_held_rows(&self.open, synced);
    }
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
        self.batched(|| attachments::save(&self.open.path, note_id, None, file_name, bytes))
            .map_err(failed)
    }

    fn save_attachment_file(
        &self,
        note_id: &str,
        file_name: &str,
        file: &mut std::fs::File,
        size: u64,
    ) -> Result<SavedAttachment, SinkError> {
        self.batched(|| {
            attachments::save_from_reader(&self.open.path, note_id, None, file_name, file, size)
        })
        .map_err(failed)
    }

    fn save_attachment_allowing(
        &self,
        note_id: &str,
        file_name: &str,
        bytes: &[u8],
        extra: &[&str],
    ) -> Result<SavedAttachment, SinkError> {
        self.batched(|| {
            attachments::save_allowing(&self.open.path, note_id, file_name, bytes, extra)
        })
        .map_err(failed)
    }

    fn import_state_dir(&self) -> Option<std::path::PathBuf> {
        Some(self.open.path.join(MEMRY_DIR).join("import"))
    }

    fn discard_attachments(&self, note_id: &str, saved: &[SavedAttachment]) {
        if let Err(error) = attachments::discard_unwritten(&self.open.path, note_id, saved) {
            tracing::warn!(scope = "import", note_id, %error, "the attachments of a note that was not written stay on disk");
        }
    }

    fn create_note(&self, note: ImportedNote) -> Result<(), SinkError> {
        self.batched(|| {
            create_imported_note(&self.notes, &self.open, &self.writes, new_note_file(note))
        })
        .map(drop)
        .map_err(failed)
    }

    fn create_note_as_written(&self, note: ImportedNote) -> Result<(), SinkError> {
        // Flush any tasks created for this note before writing the file so no `{task:<id>}`
        // line on disk ever references an uncommitted task row.
        self.writes.flush()?;
        self.batched(|| self.notes.create(&self.open, new_note_file(note)))
            .map(drop)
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

    fn journal_entry_id(&self, date: &str) -> Result<String, SinkError> {
        self.day_id(date)
    }

    fn read_journal_entry(&self, date: &str) -> Result<Option<JournalEntry>, SinkError> {
        self.read_day(date)
    }

    fn create_journal_entry(&self, entry: ImportedJournalEntry) -> Result<(), SinkError> {
        // Flush any tasks created for this journal entry before writing its file.
        self.writes.flush()?;
        // A day this batch made has no hashes until the batch settles, and a write to it would
        // read that row as a file the app never read: a second calendar file of one date.
        if self.notes.holds_row(&self.day_id(&entry.date)?) {
            self.settle(&mut self.syncs.lock().unwrap_or_else(PoisonError::into_inner));
        }
        self.batched(|| self.write_day(entry))
    }

    fn save_bookmark(&self, bookmark: ImportedBookmark) -> Result<(), SinkError> {
        self.bookmark(bookmark)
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

    fn finish(&self) {
        if let Err(error) = self.writes.finish() {
            tracing::warn!(scope = "import", %error, "flushing imported task writes failed");
        }
        self.settle(&mut self.syncs.lock().unwrap_or_else(PoisonError::into_inner));
    }
}
