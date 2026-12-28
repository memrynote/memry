//! Note read inputs and results. Dates travel as epoch milliseconds; the renderer's
//! service converts them to `Date` objects.

use memry_core::domain::note_list::{ListedNote, NoteSort};
use memry_core::domain::note_stats::measure;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use super::create::NewNoteFile;
use super::error::NotesError;
use crate::vault::file_types::FileType;

/// `NoteCreateSchema`: `title` is at most 200 UTF-16 units, `tags` at most 50 of at most 50.
const MAX_TITLE_UNITS: usize = 200;
const MAX_TAGS: usize = 50;
const MAX_TAG_UNITS: usize = 50;

/// `NoteCreateSchema`.
#[derive(Debug, Clone, Default, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NoteCreateInput {
    pub title: String,
    #[serde(default)]
    pub content: Option<String>,
    /// Vault-relative. `None` puts the note in the vault's default note folder.
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub properties: Option<Map<String, Value>>,
    /// The template to make the note from (`templates_get`'s ids).
    #[serde(default)]
    pub template: Option<String>,
    /// Absent: the template's icon, if any; `null`: no icon.
    #[serde(default, deserialize_with = "crate::templates::present")]
    #[specta(optional, type = Option<String>)]
    pub emoji: Option<Option<String>>,
    /// Absent or `null`: default icon background color.
    #[serde(default, deserialize_with = "crate::templates::present")]
    #[specta(optional, type = Option<String>)]
    pub icon_color: Option<Option<String>>,
    /// The body's checkbox lines stay checklists (`NewNoteFile::plain_checklists`).
    #[serde(default)]
    pub plain_checklists: Option<bool>,
}

impl NoteCreateInput {
    /// The note `notes:create` makes. The title and tag limits are this command's alone:
    /// Electron checks `NoteCreateSchema` at its IPC handler (`notes-handlers.ts`) and never in
    /// `createNote`, so an importer's empty title is kept, its file `untitled` (#7424), a longer
    /// one too, its file name cut to 200 units (`sanitize_filename`, #6292), and so are its
    /// tags (#6294).
    pub fn into_new_note(self) -> Result<NewNoteFile, NotesError> {
        let units = |text: &str| text.encode_utf16().count();
        if self.title.is_empty() || units(&self.title) > MAX_TITLE_UNITS {
            return Err(NotesError::InvalidTitle);
        }
        let tags = self.tags.unwrap_or_default();
        if tags.len() > MAX_TAGS || tags.iter().any(|tag| units(tag) > MAX_TAG_UNITS) {
            return Err(NotesError::InvalidTags);
        }
        Ok(NewNoteFile {
            id: None,
            title: self.title,
            content: self.content.unwrap_or_default(),
            folder: self.folder,
            tags,
            properties: self.properties.unwrap_or_default(),
            emoji: self.emoji,
            icon_color: self.icon_color,
            template: self.template,
            plain_checklists: self.plain_checklists.unwrap_or(false),
            ..NewNoteFile::default()
        })
    }
}

/// `NoteSizeClass`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum SizeClass {
    Note,
    LargeFile,
}

/// `NoteLargeFileReason`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum LargeFileReasonView {
    FileBytes,
    BlockBytes,
}

/// `NoteLargeFileInfo`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LargeFileInfo {
    pub reason: LargeFileReasonView,
    pub file_bytes: u32,
    /// `None` when the file was classified on its size alone and never read.
    pub largest_block_bytes: Option<u32>,
}

/// `Note`.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NoteView {
    pub id: String,
    pub path: String,
    pub title: String,
    /// The body without the frontmatter block; empty when `content_omitted`.
    pub content: String,
    pub frontmatter: Map<String, Value>,
    pub created: i64,
    pub modified: i64,
    /// The frontmatter's tags and the body's together.
    pub tags: Vec<String>,
    /// The frontmatter `tags:` list alone.
    pub header_tags: Vec<String>,
    pub aliases: Vec<String>,
    pub word_count: u32,
    pub properties: Map<String, Value>,
    pub emoji: Option<String>,
    pub icon_color: Option<String>,
    /// The note's changes and body never leave this device (`note_files.local_only`).
    pub local_only: bool,
    pub size_class: SizeClass,
    pub large_file: Option<LargeFileInfo>,
    pub content_omitted: bool,
}

impl NoteView {
    /// The `changes` of an outside edit's `notes:updated` (`handleFileChange` of desktop
    /// `vault/watcher.ts`): what the edit may have changed, as the note reads now, so the
    /// backlinks, the unlinked mentions, the similar notes and the properties panel take the new
    /// text and fields. A large note's text is not read, so `content` is left out rather than
    /// sent empty, and `snippet`, which is made from it, with it. `modified` is epoch
    /// milliseconds, which the renderer's service makes a `Date`.
    pub fn changes(&self) -> Map<String, Value> {
        let mut changes = Map::new();
        changes.insert("title".into(), json!(self.title));
        if !self.content_omitted {
            changes.insert("content".into(), json!(self.content));
            changes.insert("snippet".into(), json!(measure(&self.content).snippet));
        }
        changes.insert("tags".into(), json!(self.tags));
        changes.insert("properties".into(), Value::Object(self.properties.clone()));
        changes.insert("modified".into(), json!(self.modified));
        changes.insert("wordCount".into(), json!(self.word_count));
        changes
    }
}

/// Metadata-only view of a synced note update (`notes:updated` with `source = Sync`),
/// read from `data.db` and `index.db` without opening or parsing the `.md` body on disk.
#[derive(Debug, Clone, PartialEq)]
pub struct SyncNoteMeta {
    pub id: String,
    pub title: String,
    pub tags: Vec<String>,
    pub properties: Map<String, Value>,
    pub modified: i64,
    /// Present only when `index.db`'s `note_stats` row matches the current on-disk file hash;
    /// omitted when missing or stale so listeners keep their existing word count.
    pub word_count: Option<u32>,
    pub emoji: Option<String>,
    pub icon_color: Option<String>,
}

impl SyncNoteMeta {
    /// Exact `NoteUpdatedEvent.changes` map for `NoteEventSource::Sync`, matching
    /// [`NoteView::changes`] minus `content`/`snippet` plus `emoji`/`iconColor`,
    /// omitting `wordCount` when no current index measurement exists.
    pub fn changes(&self) -> Map<String, Value> {
        let mut changes = Map::new();
        changes.insert("title".into(), json!(self.title));
        changes.insert("tags".into(), json!(self.tags));
        changes.insert("properties".into(), Value::Object(self.properties.clone()));
        changes.insert("modified".into(), json!(self.modified));
        if let Some(word_count) = self.word_count {
            changes.insert("wordCount".into(), json!(word_count));
        }
        changes.insert("emoji".into(), json!(self.emoji));
        changes.insert("iconColor".into(), json!(self.icon_color));
        changes
    }
}

/// `notes:move`'s answer: the note, and why its relative links to images and files still point
/// from its old folder when they could not follow it (`rewriteNoteRefsForMove`; Electron logs
/// that and answers success).
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MovedNoteView {
    pub note: NoteView,
    pub refs_kept: Option<RefsKept>,
}

/// Why a moved note's relative refs were left as they were: `changing`, the note changed while
/// it moved (an outside edit or a sync merge not written yet); `unreadable`, the app cannot edit
/// the file (a frontmatter that does not parse, a document a markdown file cannot hold).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum RefsKept {
    Changing,
    Unreadable,
}

/// `NoteListItem`. `word_count` is `None` until the note index (Step 13e) measured the file.
/// Deserialize is for the note event that carries it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NoteListItemView {
    pub id: String,
    pub path: String,
    pub title: String,
    pub created: i64,
    pub modified: i64,
    pub tags: Vec<String>,
    pub word_count: Option<u32>,
    pub emoji: Option<String>,
    pub icon_color: Option<String>,
    /// The ids of the note's task lines in body order, from the note index; absent until the
    /// index measured the file (`note_cache.task_ids`, `listNotesFromCache`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional, type = Vec<String>)]
    pub task_ids: Option<Vec<String>>,
    pub local_only: bool,
    /// `None` for a type a newer build stored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional, type = FileType)]
    pub file_type: Option<FileType>,
    /// Left out of the sidebar's `tree` shape, as `listNotes` leaves them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional, type = Vec<String>)]
    pub aliases: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional, type = String)]
    pub mime_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional, type = i64)]
    pub file_size: Option<i64>,
    /// A journal entry's day, in an `includeJournals` list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional, type = String)]
    pub journal_date: Option<String>,
}

impl NoteListItemView {
    pub fn of(note: ListedNote, tree: bool) -> Self {
        let (created, modified) = dates(&note);
        Self {
            id: note.id,
            path: note.path,
            title: note.title,
            created,
            modified,
            tags: note.tags,
            word_count: None,
            emoji: note.emoji,
            icon_color: note.icon_color,
            task_ids: None,
            local_only: note.local_only,
            file_type: FileType::of_stored(&note.file_type),
            aliases: (!tree).then_some(note.aliases),
            mime_type: if tree { None } else { note.mime_type },
            file_size: if tree { None } else { note.file_size },
            journal_date: note.journal_date,
        }
    }
}

/// `(created, modified)` in epoch milliseconds; an instant the record lacks reads as the other.
pub(crate) fn dates(note: &ListedNote) -> (i64, i64) {
    let created = note.created_at.or(note.modified_at).unwrap_or(0);
    (created, note.modified_at.unwrap_or(created))
}

/// `NoteListSchema`'s options this slice reads; a value the schema does not name is refused,
/// as zod refuses it.
#[derive(Debug, Clone, Default, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NoteListOptions {
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub sort_by: Option<NoteListSortBy>,
    #[serde(default)]
    pub sort_order: Option<SortOrder>,
    /// 1 to 10000, 100 when absent.
    #[serde(default)]
    pub limit: Option<u32>,
    #[serde(default)]
    pub offset: Option<u32>,
    #[serde(default)]
    pub fields: Option<NoteListFields>,
    /// The journal days with a file are listed too (the sidebar's `journalShowInSidebar`).
    #[serde(default)]
    pub include_journals: Option<bool>,
}

/// `NoteListSchema.sortBy`. `position` sorts as `modified`, as in `listNotesFromCache`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum NoteListSortBy {
    Modified,
    Created,
    Title,
    Position,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum SortOrder {
    Asc,
    Desc,
}

/// `NoteListSchema.fields`: `tree` drops the fields the sidebar never reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum NoteListFields {
    Full,
    Tree,
}

impl NoteListOptions {
    pub(crate) fn sort(&self) -> NoteSort {
        match self.sort_by {
            Some(NoteListSortBy::Created) => NoteSort::Created,
            Some(NoteListSortBy::Title) => NoteSort::Title,
            Some(NoteListSortBy::Modified | NoteListSortBy::Position) | None => NoteSort::Modified,
        }
    }
}

/// `NoteListResponse`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NoteListPageView {
    pub notes: Vec<NoteListItemView>,
    pub total: u32,
    pub has_more: bool,
}

/// The kinds of a note whose file is not markdown.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum AttachedFileType {
    Pdf,
    Image,
    Audio,
    Video,
}

impl AttachedFileType {
    /// `None` for markdown.
    pub fn of(file_type: FileType) -> Option<Self> {
        match file_type {
            FileType::Markdown => None,
            FileType::Pdf => Some(Self::Pdf),
            FileType::Image => Some(Self::Image),
            FileType::Audio => Some(Self::Audio),
            FileType::Video => Some(Self::Video),
        }
    }
}

/// `FileMetadata`: a note whose file is not markdown.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FileView {
    pub id: String,
    pub path: String,
    pub absolute_path: String,
    pub title: String,
    pub file_type: AttachedFileType,
    pub mime_type: Option<String>,
    pub file_size: Option<i64>,
    pub created: i64,
    pub modified: i64,
    /// The text of the voice capture filed as this file, when one was.
    pub transcription: Option<String>,
    pub transcription_status: Option<TranscriptionStatus>,
}

/// `FileMetadata.transcriptionStatus`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum TranscriptionStatus {
    Pending,
    Processing,
    Complete,
    Failed,
}

impl TranscriptionStatus {
    /// The stored status; `None` for a value no build writes.
    pub fn parse(stored: &str) -> Option<Self> {
        match stored {
            "pending" => Some(Self::Pending),
            "processing" => Some(Self::Processing),
            "complete" => Some(Self::Complete),
            "failed" => Some(Self::Failed),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(content: &str, content_omitted: bool) -> NoteView {
        NoteView {
            id: "n".into(),
            path: "n.md".into(),
            title: "N".into(),
            content: content.into(),
            frontmatter: Map::new(),
            created: 1,
            modified: 2,
            tags: Vec::new(),
            header_tags: Vec::new(),
            aliases: Vec::new(),
            word_count: 0,
            properties: Map::new(),
            emoji: None,
            icon_color: None,
            local_only: false,
            size_class: SizeClass::Note,
            large_file: None,
            content_omitted,
        }
    }

    #[test]
    fn a_large_note_s_changes_leave_out_its_text_and_the_snippet_made_from_it() {
        let changes = note("", true).changes();
        assert!(!changes.contains_key("content"), "{changes:?}");
        assert!(!changes.contains_key("snippet"), "{changes:?}");
        let changes = note("Some text", false).changes();
        assert_eq!(changes["content"], "Some text");
        assert_eq!(changes["snippet"], "Some text");
    }
}
