//! A block moved to a journal day (`notes:append-blocks-to-journal`, `appendBlocksToJournalDay`
//! in desktop `journal/append-blocks.ts`, #6184): the target half of the block side menu's "Move
//! to journal day". The renderer removes the block from the source editor only once this
//! answers, so every refusal leaves the day as it was and the move loses nothing.
//!
//! The write is the day's append ([`NotesService::append_to_day`], `appendToJournalEntry`): the
//! markdown, trimmed, as its own paragraph after the day's text, in the day's write turn, through
//! the app-edit seam that feeds the day's document before its file, so the body change and the
//! sync push are one change. A day with no file is made with it. Attachment and image refs are
//! resolved from the source's folder and written from the day's (`rewriteNoteRefsForMove`).
//!
//! Refused before anything is written: nothing to move and the source's own day
//! (`invalid_append`), a source this vault holds no file row for (`note_not_found`), and every
//! refusal of the day's append (typing whose write-back does not finish, `journal_day_busy`; a
//! locked day; ...). The append writes the day's typing back first, so the move never puts the
//! file's older text over the day's document.

use memry_core::domain::journal::valid_date;
use memry_core::markdown::frontmatter::js_trim;
use memry_core::markdown::schema::blocks::note_refs::{
    NoteRefsOptions, rewrite_note_refs_for_move,
};
use serde::Deserialize;
use serde_json::{Map, Value};

use super::update::DayUpdated;
use super::{SCOPE, day_path};
use crate::notes::error::NotesError;
use crate::notes::service::NotesService;
use crate::session::OpenVault;

/// `AppendBlocksToJournalInput`.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AppendBlocksToDayInput {
    pub source_note_id: String,
    /// `YYYY-MM-DD`
    pub date: String,
    pub markdown: String,
    /// The day's template, resolved by the renderer: written above the block only when the day
    /// has no entry at the moment it appends.
    #[serde(default)]
    pub seed: Option<JournalDaySeed>,
}

/// `JournalDaySeed` (`NoteAppendBlocksToJournalSchema.seed`).
#[derive(Debug, Clone, Default, Deserialize, specta::Type)]
pub struct JournalDaySeed {
    pub content: String,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub properties: Option<Map<String, Value>>,
}

impl NotesService {
    pub fn append_blocks_to_day(
        &self,
        open: &OpenVault,
        input: AppendBlocksToDayInput,
    ) -> Result<DayUpdated, NotesError> {
        let AppendBlocksToDayInput {
            source_note_id: source_id,
            date,
            markdown,
            seed,
        } = input;
        if js_trim(&markdown).is_empty() {
            return Err(NotesError::InvalidAppend("there is nothing to move"));
        }
        let date = valid_date(&date)?.to_owned();
        let source = open
            .vault
            .note_files()
            .by_id(&source_id)?
            .ok_or_else(|| NotesError::NotFound(source_id.clone()))?;
        let journal = self.journal(open)?;
        let stamp = journal.stamp(&date)?;
        let target_path = match stamp.as_ref().and_then(|stamp| stamp.path.clone()) {
            Some(path) => path,
            None => day_path(&open.path, &date)?,
        };
        let same_day = stamp.as_ref().is_some_and(|stamp| stamp.id == source_id);
        if same_day || source.path == target_path {
            return Err(NotesError::InvalidAppend(
                "the block is already on that day",
            ));
        }
        let options = NoteRefsOptions {
            source_note_id: Some(&source_id),
            preserve_root_relative_attachments: false,
        };
        let markdown = rewrite_note_refs_for_move(&markdown, &source.path, &target_path, options)
            .unwrap_or(markdown);
        let updated = self.append_to_day(open, &date, &markdown, seed)?;
        tracing::info!(
            scope = SCOPE,
            date,
            source_id,
            chars = markdown.len(),
            "appended blocks to a journal day"
        );
        Ok(updated)
    }
}
