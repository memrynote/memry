//! The app's note reads (`getNoteById`, `getNoteByPath`, `noteExists`, `getFileById`,
//! `listNotes`). The record and its row come from one query; a note's text comes from its
//! file, opened under the vault and refusing links, its size classified before a byte is read
//! (`classifyMarkdownStat`), then by its blocks (`classifyMarkdownContent`).

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::PathBuf;

use memry_core::domain::inbox::queries::FiledVoice;
use memry_core::domain::note_list::{ListedNote, NoteListQuery};
use memry_core::domain::note_stats::word_count;
use memry_core::markdown::frontmatter::{gray_matter_data, split_frontmatter_block};
use memry_core::markdown::shared::markdown_class::{
    LargeFileReason, MarkdownClassification, NOTE_MAX_BYTES,
};

use super::error::{NotesError, SCOPE};
use super::frontmatter::{FileFields, file_fields, is_reserved_key};
use super::view::{
    AttachedFileType, FileView, LargeFileInfo, LargeFileReasonView, NoteListFields,
    NoteListItemView, NoteListOptions, NoteListPageView, NoteView, SizeClass, SortOrder,
    SyncNoteMeta, TranscriptionStatus, dates,
};
use crate::session::OpenVault;
use crate::shell::file_open::Resolution;
use crate::telemetry::main_warning::Level;
use crate::telemetry::service::Service;
use crate::vault::file_types::FileType;
use crate::vault::note_file::{large_by_size, large_file_class, record_large_file};
use crate::vault::paths::{open_vault_file, resolve_vault_file};

/// `NoteListSchema`'s `limit` bounds and default.
const MAX_LIMIT: u32 = 10_000;
const DEFAULT_LIMIT: u32 = 100;

/// The note, `None` when no live note has that id and a row, or its file is gone. A gone file
/// is counted on `telemetry`: the records and the disk disagree until the watcher catches up.
pub fn get(
    open: &OpenVault,
    note_id: &str,
    telemetry: Option<&Service>,
) -> Result<Option<NoteView>, NotesError> {
    match open.vault.note_files().listed_by_id(note_id)? {
        Some(listed) => Ok(recorded(open, note_of(open, listed, telemetry)?)),
        None => Ok(None),
    }
}

/// [`get`] for a note or a journal day (`entry_by_id`): a day's file reads as a note's, as
/// Electron's `note_cache` holds days and notes alike.
pub fn get_entry(open: &OpenVault, id: &str) -> Result<Option<NoteView>, NotesError> {
    match open.vault.note_files().entry_by_id(id)? {
        Some(listed) => Ok(recorded(open, note_of(open, listed, None)?)),
        None => Ok(None),
    }
}

/// The export dialog serves notes and journal days. Only the latter hide the day key.
pub fn get_for_export(
    open: &OpenVault,
    id: &str,
    telemetry: Option<&Service>,
    service: &super::service::NotesService,
    include_properties: bool,
) -> Result<Option<NoteView>, NotesError> {
    let Some(listed) = open.vault.note_files().entry_by_id(id)? else {
        return Ok(None);
    };
    let journal = listed.journal_date.is_some();
    let mut entry = recorded(open, note_of(open, listed, telemetry)?);
    if journal
        && include_properties
        && let Some(note) = &mut entry
    {
        note.properties = service
            .properties(open, id)?
            .into_iter()
            .filter(|p| p.name != "date")
            .map(|p| (p.name, p.value))
            .collect();
    }
    Ok(entry)
}

/// The note's title, `None` as [`get`] answers it: no live note with that id and a row, or its
/// file is gone. Neither its text is read nor its size class recorded.
pub fn title(open: &OpenVault, note_id: &str) -> Result<Option<String>, NotesError> {
    let Some(listed) = open.vault.note_files().listed_by_id(note_id)? else {
        return Ok(None);
    };
    Ok(open_vault_file(&open.path, &listed.path)?.map(|_| listed.title))
}

/// Resolved titles for batched note and attached-file lookups.
pub struct ResolvedTitles {
    pub notes: HashMap<String, String>,
    pub files: HashMap<String, String>,
}

/// Batched title lookup for notes ([`title`]) and non-markdown attached files ([`get_file`]'s
/// title), using one chunked database read instead of per-id `listed_by_id` / `own_file` calls.
pub fn titles_and_file_titles(
    open: &OpenVault,
    note_ids: &[String],
    file_ids: &[String],
) -> Result<ResolvedTitles, NotesError> {
    if note_ids.is_empty() && file_ids.is_empty() {
        return Ok(ResolvedTitles {
            notes: HashMap::new(),
            files: HashMap::new(),
        });
    }
    let mut seen = HashSet::with_capacity(note_ids.len() + file_ids.len());
    let all_ids: Vec<String> = note_ids
        .iter()
        .chain(file_ids.iter())
        .filter(|id| seen.insert(id.as_str()))
        .cloned()
        .collect();
    let refs = open.vault.note_files().listed_file_refs_by_ids(&all_ids)?;
    let mut note_titles = HashMap::with_capacity(note_ids.len());
    let mut note_checked = HashSet::with_capacity(note_ids.len());
    for id in note_ids {
        if !note_checked.insert(id.as_str()) {
            continue;
        }
        let Some(row) = refs.get(id) else {
            continue;
        };
        if open_vault_file(&open.path, &row.path)?.is_some() {
            note_titles.insert(id.clone(), row.title.clone());
        }
    }
    let mut file_titles = HashMap::with_capacity(file_ids.len());
    let mut file_checked = HashSet::with_capacity(file_ids.len());
    for id in file_ids {
        if !file_checked.insert(id.as_str()) {
            continue;
        }
        let Some(row) = refs.get(id) else {
            continue;
        };
        let attached = FileType::of_stored(&row.file_type).and_then(AttachedFileType::of);
        if attached.is_none() {
            continue;
        }
        match resolve_vault_file(&open.path, &row.path)? {
            Resolution::Inside(_) => {
                file_titles.insert(id.clone(), row.title.clone());
            }
            Resolution::Missing if row.attachment_id.is_some() => {
                file_titles.insert(id.clone(), row.title.clone());
            }
            Resolution::Missing => {}
            Resolution::Outside => return Err(NotesError::Outside),
        }
    }
    Ok(ResolvedTitles {
        notes: note_titles,
        files: file_titles,
    })
}

/// The note whose file is at the vault-relative `path`.
pub fn get_by_path(
    open: &OpenVault,
    path: &str,
    telemetry: Option<&Service>,
) -> Result<Option<NoteView>, NotesError> {
    match open.vault.note_files().listed_by_path(path)? {
        Some(listed) => Ok(recorded(open, note_of(open, listed, telemetry)?)),
        None => Ok(None),
    }
}

/// `view`, its file's class recorded: the renderer opens the note's editor right after this
/// read, and the editor decides from the record whether it takes edits.
fn recorded(open: &OpenVault, view: Option<NoteView>) -> Option<NoteView> {
    if let Some(view) = &view {
        let large = view.size_class == SizeClass::LargeFile;
        record_large_file(&open.vault.note_files(), &view.id, large);
    }
    view
}

/// `noteExists`: a `.md` path names a live note's file, anything else is a link target
/// that resolves to a note (`resolveLinkTarget`).
pub fn exists(open: &OpenVault, title_or_path: &str) -> Result<bool, NotesError> {
    if title_or_path.ends_with(".md") {
        return Ok(open
            .vault
            .note_files()
            .listed_by_path(title_or_path)?
            .is_some());
    }
    let target = open
        .vault
        .notes()
        .resolve_wiki_target(title_or_path.to_owned())?;
    Ok(target.is_some())
}

/// A note whose file is not markdown; `None` for a markdown note, no note, or a file that is
/// gone (`getFileById`). A missing file whose note names its own attachment is not gone: a file
/// note synced from another device waits for its bytes, and its file page downloads them
/// (`main/vault/notes-crud.ts:596-607`).
pub fn get_file(open: &OpenVault, note_id: &str) -> Result<Option<FileView>, NotesError> {
    let files = open.vault.note_files();
    let Some(listed) = files.listed_by_id(note_id)? else {
        return Ok(None);
    };
    let attached = FileType::of_stored(&listed.file_type).and_then(AttachedFileType::of);
    let Some(file_type) = attached else {
        return Ok(None);
    };
    match resolve_vault_file(&open.path, &listed.path)? {
        Resolution::Missing if files.own_file(&listed.id)?.is_none() => return Ok(None),
        Resolution::Inside(_) | Resolution::Missing => {}
        Resolution::Outside => return Err(NotesError::Outside),
    }
    let voice = match file_type {
        AttachedFileType::Audio => files.filed_voice(&listed.path)?.unwrap_or_default(),
        _ => FiledVoice::default(),
    };
    let (created, modified) = dates(&listed);
    // Joined a segment at a time, so the separators are the platform's (`path.join`).
    let absolute_path = listed
        .path
        .split('/')
        .fold(open.path.clone(), |path, segment| path.join(segment));
    Ok(Some(FileView {
        absolute_path: absolute_path.to_string_lossy().into_owned(),
        id: listed.id,
        path: listed.path,
        title: listed.title,
        file_type,
        mime_type: listed.mime_type,
        file_size: listed.file_size,
        created,
        modified,
        transcription: voice.transcription,
        transcription_status: voice.status.as_deref().and_then(TranscriptionStatus::parse),
    }))
}

/// The live note `note_id` as the list shows it, `None` without a row (`notes:created`).
pub fn list_item(open: &OpenVault, note_id: &str) -> Result<Option<NoteListItemView>, NotesError> {
    let listed = open.vault.note_files().listed_by_id(note_id)?;
    let mut item = listed.map(|note| NoteListItemView::of(note, false));
    fill_task_ids(open, item.as_mut_slice());
    Ok(item)
}

/// Metadata-only read for a `ChangeSource::Sync` `notes:updated` event.
/// Matches [`get`] + `NoteView::changes()` (minus `content`/`snippet`) without reading the
/// `.md` body from disk, scanning markdown blocks, parsing YAML, or computing a snippet.
pub fn sync_update_meta(
    open: &OpenVault,
    note_id: &str,
) -> Result<Option<SyncNoteMeta>, NotesError> {
    let Some(mut listed) = open.vault.note_files().listed_by_id(note_id)? else {
        return Ok(None);
    };
    match resolve_vault_file(&open.path, &listed.path)? {
        Resolution::Inside(_) => {}
        Resolution::Missing => return Ok(None),
        Resolution::Outside => return Err(NotesError::Outside),
    }
    let stats = match open.search.note_stats(&listed.id) {
        Ok(stats) => stats,
        Err(error) => {
            tracing::warn!(
                scope = SCOPE,
                note_id = listed.id,
                "a note's index row does not read: {error}"
            );
            None
        }
    };
    let (_, modified) = dates(&listed);
    let (word_count, tags) = match stats {
        Some(stored) if stored.file_hash.is_some() => {
            let on_disk_hash = open
                .vault
                .note_files()
                .by_id(&listed.id)?
                .and_then(|file| file.file_hash);
            if on_disk_hash.is_some() && stored.file_hash == on_disk_hash {
                let tags = open
                    .search
                    .note_tags(&listed.id, stored.stats.header_tags, stored.file_hash)?
                    .unwrap_or(listed.tags);
                (Some(stored.stats.word_count), tags)
            } else {
                (None, listed.tags)
            }
        }
        _ => (None, listed.tags),
    };
    listed
        .properties
        .retain(|name, value| !is_reserved_key(name, value));
    Ok(Some(SyncNoteMeta {
        id: listed.id,
        title: listed.title,
        tags,
        properties: listed.properties,
        modified,
        word_count,
        emoji: listed.emoji,
        icon_color: listed.icon_color,
    }))
}

pub fn list(open: &OpenVault, options: &NoteListOptions) -> Result<NoteListPageView, NotesError> {
    let query = NoteListQuery {
        folder: options.folder.clone().filter(|folder| !folder.is_empty()),
        tags: options.tags.clone().unwrap_or_default(),
        sort: options.sort(),
        ascending: options.sort_order == Some(SortOrder::Asc),
        limit: options.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT),
        offset: options.offset.unwrap_or(0),
        include_journals: options.include_journals == Some(true),
    };
    let page = open.vault.note_files().list_notes(query)?;
    let tree = options.fields == Some(NoteListFields::Tree);
    let mut notes: Vec<_> = page
        .notes
        .into_iter()
        .map(|note| NoteListItemView::of(note, tree))
        .collect();
    fill_task_ids(open, &mut notes);
    Ok(NoteListPageView {
        notes,
        total: page.total,
        has_more: page.has_more,
    })
}

/// Each note's task ids as the note index last measured them (`listNotesFromCache` reads
/// `note_cache.task_ids`). An index that cannot be read lists the notes without them, as not
/// yet measured, rather than failing the list.
fn fill_task_ids(open: &OpenVault, notes: &mut [NoteListItemView]) {
    if notes.is_empty() {
        return;
    }
    let ids = notes.iter().map(|note| note.id.clone()).collect();
    match open.search.note_task_ids(ids) {
        Ok(mut task_ids) => {
            for note in notes {
                note.task_ids = task_ids.remove(&note.id);
            }
        }
        Err(error) => tracing::warn!(
            scope = SCOPE,
            notes = notes.len(),
            "the listed notes' task ids do not read: {error}"
        ),
    }
}

/// The note's file on disk, for the OS to open or show; refused when it resolves outside
/// the vault.
pub fn file_path(open: &OpenVault, note_id: &str) -> Result<PathBuf, NotesError> {
    let Some(row) = open.vault.note_files().by_id(note_id)? else {
        return Err(NotesError::NotFound(note_id.to_owned()));
    };
    match resolve_vault_file(&open.path, &row.path)? {
        Resolution::Inside(real) => Ok(real),
        Resolution::Missing => Err(NotesError::NotFound(note_id.to_owned())),
        Resolution::Outside => Err(NotesError::Outside),
    }
}

fn note_of(
    open: &OpenVault,
    listed: ListedNote,
    telemetry: Option<&Service>,
) -> Result<Option<NoteView>, NotesError> {
    let file = match open_vault_file(&open.path, &listed.path) {
        Ok(Some(file)) => file,
        Ok(None) => {
            tracing::warn!(
                scope = SCOPE,
                note_id = listed.id,
                "a note's file is missing; the watcher reconciles it"
            );
            // Index and file disagreeing ("my note is empty") is counted (`getNoteById`).
            if let Some(telemetry) = telemetry {
                telemetry.track_main_log(
                    Level::Warn,
                    "Notes",
                    "note_file_missing",
                    Some("NOTE_FILE_MISSING"),
                    None,
                    None,
                );
            }
            return Ok(None);
        }
        Err(error) => return Err(error.into()),
    };
    let size = file.metadata()?.len();
    if let Some(class) = large_by_size(size) {
        return Ok(Some(large_note(listed, large_file_info(&class, false))));
    }
    let mut bytes = Vec::with_capacity(usize::try_from(size).unwrap_or_default());
    // Bounded: a file that grew since its size was read is cut at the class ceiling, and one
    // past it is a large file.
    file.take(NOTE_MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    let raw = String::from_utf8_lossy(&bytes);
    if let Some(info) = large_file_of(&raw) {
        return Ok(Some(large_note(listed, info)));
    }
    // A block that does not parse costs the note no body: its fields read as none (`parseNote`).
    let split = split_frontmatter_block(&raw);
    let fields = match split.block.map(gray_matter_data).transpose() {
        Ok(Some(data)) => file_fields(&data),
        Ok(None) => FileFields::default(),
        Err(error) => {
            tracing::warn!(
                scope = SCOPE,
                note_id = listed.id,
                "a note's frontmatter does not parse: {error}"
            );
            FileFields::default()
        }
    };
    let content = split.body.to_owned();
    let (created, modified) = dates(&listed);
    // The tag list's rule, over the header just read: a tag removed from the file outside the
    // app leaves the header once the index measured the file, as it leaves the list. An index
    // that cannot be read joins every tag rather than failing the open.
    let file_hash = match open.search.note_stats(&listed.id) {
        Ok(stats) => stats.and_then(|stats| stats.file_hash),
        Err(error) => {
            tracing::warn!(
                scope = SCOPE,
                note_id = listed.id,
                "a note's index row does not read: {error}"
            );
            None
        }
    };
    let tags = open
        .search
        .note_tags(&listed.id, fields.header_tags.clone(), file_hash)?
        .unwrap_or_default();
    Ok(Some(NoteView {
        id: listed.id,
        path: listed.path,
        title: listed.title,
        word_count: word_count(&content),
        content,
        frontmatter: fields.frontmatter,
        created,
        modified,
        tags,
        header_tags: fields.header_tags,
        aliases: fields.aliases,
        properties: fields.properties,
        emoji: listed.emoji,
        icon_color: listed.icon_color,
        local_only: listed.local_only,
        size_class: SizeClass::Note,
        large_file: None,
        content_omitted: false,
    }))
}

/// How a read of the markdown file `raw` classifies it: `None` for a note, else the large
/// file's info, as [`get`] answers it.
pub(super) fn large_file_of(raw: &str) -> Option<LargeFileInfo> {
    // Past the byte ceiling the size settles it, and no block is measured.
    large_file_class(raw).map(|class| large_file_info(&class, raw.len() <= NOTE_MAX_BYTES))
}

/// `read`: the file's blocks were read, not only its size.
fn large_file_info(class: &MarkdownClassification, read: bool) -> LargeFileInfo {
    let to_u32 = |bytes: usize| u32::try_from(bytes).unwrap_or(u32::MAX);
    let reason = match class.large_file {
        Some(LargeFileReason::BlockBytes) => LargeFileReasonView::BlockBytes,
        _ => LargeFileReasonView::FileBytes,
    };
    LargeFileInfo {
        reason,
        file_bytes: to_u32(class.file_bytes),
        largest_block_bytes: read.then(|| to_u32(class.largest_block_bytes)),
    }
}

/// `largeFileNote`: the note without its text, which the editor never mounts.
fn large_note(listed: ListedNote, large_file: LargeFileInfo) -> NoteView {
    let (created, modified) = dates(&listed);
    NoteView {
        id: listed.id,
        path: listed.path,
        title: listed.title,
        content: String::new(),
        frontmatter: serde_json::Map::new(),
        created,
        modified,
        tags: listed.tags,
        header_tags: Vec::new(),
        aliases: Vec::new(),
        word_count: 0,
        // The record's, as Electron reads the index's: the file is never parsed.
        properties: listed.properties,
        emoji: listed.emoji,
        icon_color: listed.icon_color,
        local_only: listed.local_only,
        size_class: SizeClass::LargeFile,
        large_file: Some(large_file),
        content_omitted: true,
    }
}
