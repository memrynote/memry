//! The journal writes of [`CoreSink`]: `resolveJournalEntryId`, `readJournalEntry` and
//! `createJournalEntry` as NotePlan's calendar notes use them (`noteplan-importer.ts:439-490`,
//! `journal/create-entry.ts:49-67`, `vault/journal.ts:279`).
//!
//! An importer reads the day, builds the entry over the text it read, then writes it. Electron
//! wrote that entry over the day's file, so a save that landed between the read and the write
//! (the day's editor, a pull) was lost. Here the write keeps it: an entry that starts with the
//! text read, then a blank line, goes below the text the day holds in its write turn
//! ([`NotesService::append_import_to_day`]); with nothing read, the whole entry does. A day
//! no save touched comes out as Electron wrote it. An entry that does not start with the text
//! read replaces the day's text ([`NotesService::update_day`]), as the sink's contract says.
//!
//! A day whose editor is still writing, or whose document holds an edit its file has not,
//! refuses the write and fails that entry; nothing is written over it.

use memry_core::markdown::frontmatter::{YamlMap, js_trim, json_to_yaml};
use serde_json::Map;

use super::{CoreSink, failed, json_form};
use crate::import::task_writes::ImportWriteEvent;
use crate::import::{ImportedJournalEntry, JournalEntry, SinkError};
use crate::journal::existing_day;
use crate::journal::update::DayUpdate;
use crate::session::lock;

impl CoreSink {
    /// The id the day has (its live record's, else the row's of the file at its path), else
    /// the one its create gives it.
    pub(super) fn day_id(&self, date: &str) -> Result<String, SinkError> {
        let journal = self.notes.journal(&self.open).map_err(failed)?;
        let id = existing_day(&self.open, &journal, date).map_err(failed)?;
        Ok(id.unwrap_or_else(|| format!("j{date}")))
    }

    /// The day as the journal page reads it, remembered for [`Self::write_day`].
    pub(super) fn read_day(&self, date: &str) -> Result<Option<JournalEntry>, SinkError> {
        let journal = self.notes.journal(&self.open).map_err(failed)?;
        let read = self.notes.day_entry(&self.open, &journal, date);
        let mut days_read = lock(&self.days_read);
        let Some(view) = read.map_err(failed)? else {
            days_read.remove(date);
            return Ok(None);
        };
        days_read.insert(date.to_owned(), view.content.clone());
        let properties = view.properties.unwrap_or_default().into_iter().fold(
            YamlMap::new(),
            |mut map, (name, value)| {
                map.insert(name, json_to_yaml(&value));
                map
            },
        );
        Ok(Some(JournalEntry {
            content: view.content,
            tags: view.tags,
            properties,
        }))
    }

    /// Writes the entry (module docs) and announces the day.
    pub(super) fn write_day(&self, entry: ImportedJournalEntry) -> Result<(), SinkError> {
        let read = lock(&self.days_read).remove(&entry.date);
        let head = read.as_deref().map(js_trim).unwrap_or_default();
        let below = match head {
            "" => Some(entry.content.as_str()),
            head => (entry.content.strip_prefix(head)).and_then(|rest| rest.strip_prefix("\n\n")),
        };
        let update = DayUpdate {
            date: entry.date.clone(),
            content: Some(js_trim(below.unwrap_or(&entry.content)).to_owned()),
            tags: Some(entry.tags),
            properties: entry.properties.map(|properties| {
                properties
                    .iter()
                    .map(|(name, value)| (name.to_owned(), json_form(value)))
                    .collect::<Map<_, _>>()
            }),
            ..DayUpdate::default()
        };
        let updated = match below {
            Some(_) => self.notes.append_import_to_day(&self.open, update),
            None => self.notes.update_day(&self.open, update),
        };
        let updated = updated.map_err(|error| {
            tracing::warn!(scope = "import", date = entry.date, %error, "an imported journal day was not written");
            failed(error)
        })?;
        self.writes
            .announce(ImportWriteEvent::JournalDay(Box::new(updated)));
        Ok(())
    }
}
