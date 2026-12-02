//! A new note made in the app (`createNote`, `vault/notes-crud.ts`).
//!
//! Order, all under the rows' lane so no watcher fact for the path lands in between:
//! 1. the path: the title's file name in the folder (the vault's default note folder when none
//!    is given), the first that no note holds under any spelling the volume folds and no file
//!    or link stands at, as `<name> N.md`; inside the vault or refused;
//! 2. the record, with the tags, the user properties and the icon (one outbox row);
//! 3. the row, with no hash yet, so the watcher's report of the file is a change of this note;
//! 4. the file, created and never replacing one that appeared meanwhile, told to the own-write
//!    record first;
//! 5. the body, seeded from the file, then the row's hashes once the document holds its text,
//!    and only then the `Added` fact, so a create taken back sends no note event.
//!
//! The row comes before the file because a file without a row is offered to the identity, which
//! takes it for a row-less note only by its folder and title (`identity::adopt`): `Plan 1.md` is
//! not the title `Plan`, so after a crash between the two it would become a second note.
//!
//! A failure takes back what this call made: the file only when this call wrote it (a file that
//! was there first stays as it is, and the watcher makes it a note), the record (a tombstone
//! after its create), then the row. A crash leaves one of three states, each one an open
//! converges or the user can act on:
//! - between 2 and 3: a live record with no row and no file. It is not listed here (a note
//!   lists once a row names its file) and syncs as an empty note; a file of that folder and
//!   title is adopted as it.
//! - between 3 and 4: a row with no hash and no file. The removal the next open's watcher finds
//!   keeps the note, since nothing proves only the file went (`identity::removed`), so it lists
//!   with its file missing until it is deleted, or a file at its path brings it back.
//! - between 4 and 5: a row without a hash beside the file, whose text seeds the empty body at
//!   the next open walk, as for any file the app wrote and did not read back.
//!
//! A template (Step 13l) is read before any of it: the one named, else the one a tag names,
//! else the one the note's folder gives through its `.folder.md`, inherited from the folders
//! above (Step 13h, `Templates::for_new_note`). Its body, tags, properties and icon are merged
//! under what the caller gave, as `createNote` merges `applyTemplate`'s, and the merged note is
//! what the steps write.
//!
//! A note whose file would land in a locked folder is refused before step 2.
//!
//! Once the note is made, its header tags with no definition get one
//! ([`NotesService::define_tags`]), so the first colour a tag list shows for a new header tag is
//! its definition's. Its body `#tags` are left to the index pass, as Electron's `createNote`
//! mints only the template's and the input's tags: they are not indexed yet when create
//! answers, so a mint here would leave the pass nothing to mint and no `TagsDefined` to send,
//! and the lists would miss them.
//!
//! Not here yet, though Electron's create does it: the note's date reminders (Step 21).

use std::path::Path;

use memry_core::api::notes_write::NotesWriter;
use memry_core::crdt::errors::CrdtError;
use memry_core::domain::external_feed::{AppRead, FeedInput, FeedOutcome};
use memry_core::domain::note_stats::word_count;
use memry_core::markdown::convert::api::Converter;
use memry_core::markdown::convert::apply::CriticMarks;
use memry_core::markdown::frontmatter::{YamlMap, split_frontmatter_block, write_markdown_note};
use memry_core::markdown::shared::checklist_plain::mark_added_checklist_lines_plain;
use memry_core::markdown::shared::writing_tools::WritingFrontmatter;
use serde_json::{Map, Value};

use super::error::{NotesError, SCOPE};
use super::frontmatter::{FileFields, file_fields, is_reserved_key, new_file_frontmatter};
use super::moves::disk_spelling;
use super::read;
use super::service::NotesService;
use super::view::{NoteView, SizeClass};
use crate::locks::Locks;
use crate::session::OpenVault;
use crate::shell::file_open::Resolution;
use crate::templates::{TemplateView, Templates};
use crate::vault::config::read_vault_config;
use crate::vault::consumer::rows::{Lane, RowStat, now_ms};
use crate::vault::consumer::{Applied, BodySink, ChangeSource, converter_for};
use crate::vault::embeds::Resolved;
use crate::vault::file_types::FileType;
use crate::vault::hash::content_hash;
use crate::vault::note_file::{NoteFileError, large_file_class, record_large_file, write_new_note};
use crate::vault::paths::{generate_file_path, resolve_vault_file, unique_candidates};
use crate::vault::watch::EchoGuard;

/// Names tried before a create gives up: `<title>.md`, then `<title> 1.md` up to this.
const MAX_CANDIDATES: usize = 10_000;
/// `NoteCreateSchema`: `title` is 1 to 200 UTF-16 units.
const MAX_TITLE_UNITS: usize = 200;
/// `NoteCreateSchema`: at most 50 tags of at most 50 UTF-16 units each.
const MAX_TAGS: usize = 50;
const MAX_TAG_UNITS: usize = 50;

/// What a create is asked to make.
#[derive(Debug, Clone, Default)]
pub struct NewNoteFile {
    /// A preset id (`NoteCreateInput.id`): an import saves attachments or task rows under it
    /// before the note exists. `None` mints one.
    pub id: Option<String>,
    pub title: String,
    pub content: String,
    pub folder: Option<String>,
    pub tags: Vec<String>,
    pub properties: Map<String, Value>,
    /// `None`: the template's icon, if any; `Some(None)`: no icon.
    pub emoji: Option<Option<String>>,
    /// The template to make the note from; a tag's template when `None`.
    pub template: Option<String>,
    /// The body's checkbox lines stay checklists (`plainChecklists`, Step 32h1): each gets the
    /// plain marker, so the editor does not turn it into a task.
    pub plain_checklists: bool,
    /// The values of `properties` the file keeps in a YAML type JSON has none of (an imported
    /// `Date` or `Buffer`), by name: the file holds these, the record their JSON form, as
    /// Electron's `createNote` wrote gray-matter's values to the file and their JSON to the cache.
    pub file_values: YamlMap,
    /// `NoteCreateInput.created`/`modified` in epoch milliseconds: an import keeps its source
    /// file's dates. `None` is the time of the create.
    pub created: Option<i64>,
    pub modified: Option<i64>,
}

impl NewNoteFile {
    /// `NoteCreateSchema` and `createNote`'s reading of it: the title's and the tags' limits,
    /// checked on what the caller gave, and a body of whitespace alone made empty.
    fn checked(mut self) -> Result<Self, NotesError> {
        let units = |text: &str| text.encode_utf16().count();
        let title_units = units(&self.title);
        if title_units == 0 || title_units > MAX_TITLE_UNITS {
            return Err(NotesError::InvalidTitle);
        }
        if self.tags.len() > MAX_TAGS || self.tags.iter().any(|tag| units(tag) > MAX_TAG_UNITS) {
            return Err(NotesError::InvalidTags);
        }
        // `String.prototype.trim` also strips the byte order mark.
        if self
            .content
            .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
            .is_empty()
        {
            self.content.clear();
        }
        Ok(self)
    }

    /// `createNote`'s merge of `applyTemplate`: the template's body with `{{title}}` filled when
    /// none was given, its tags first, its property values under the given ones (each in its
    /// first place), and its icon when none was asked for. Then an exact repeat of a tag goes
    /// (`new Set`) and the reserved keys leave the properties (`writePropertiesToRoot`), for the
    /// record as for the file. A template whose properties do not read refuses the note. With
    /// `plain_checklists` the body's checkbox lines are then marked plain, as `createNote`
    /// marks the body it chose.
    fn merged(mut self, template: Option<TemplateView>) -> Result<Self, NotesError> {
        if let Some(template) = template {
            if self.content.is_empty() {
                self.content = template.body_for(&self.title);
            }
            let mut properties = template.note_properties()?;
            properties.extend(std::mem::take(&mut self.properties));
            self.properties = properties;
            self.tags = template.tags.into_iter().chain(self.tags).collect();
            self.emoji.get_or_insert(template.icon);
        }
        if self.plain_checklists {
            self.content = mark_added_checklist_lines_plain(&self.content, "");
        }
        let mut seen = std::collections::HashSet::new();
        self.tags.retain(|tag| seen.insert(tag.clone()));
        self.properties
            .retain(|name, value| !is_reserved_key(name, value));
        Ok(self)
    }
}

impl NotesService {
    pub fn create(&self, open: &OpenVault, note: NewNoteFile) -> Result<NoteView, NotesError> {
        self.create_checked(open, note, &mut || {}, &mut || Ok(()))
    }

    /// [`Self::create`] that hands `reserved` the new note's id once its record and row exist
    /// and before its file is written, so a caller can record which note it made before a
    /// crash could leave it unknown (inbox filing, `services::inbox_items::filing`). An error
    /// from `reserved` takes the record and the row back and fails the create.
    pub fn create_reserving(
        &self,
        open: &OpenVault,
        note: NewNoteFile,
        reserved: &mut dyn FnMut(&str) -> Result<(), NotesError>,
    ) -> Result<NoteView, NotesError> {
        self.create_inner(open, note, reserved, &mut || {}, &mut || Ok(()))
    }

    /// [`Self::create`] with two hooks for tests: `before_file` runs with the row reserved and
    /// before the file is written, `after_file` once the file landed and before its body is
    /// seeded, so a test can fail the step after it.
    #[doc(hidden)]
    pub fn create_checked(
        &self,
        open: &OpenVault,
        note: NewNoteFile,
        before_file: &mut dyn FnMut(),
        after_file: &mut dyn FnMut() -> Result<(), NotesError>,
    ) -> Result<NoteView, NotesError> {
        self.create_inner(open, note, &mut |_| Ok(()), before_file, after_file)
    }

    fn create_inner(
        &self,
        open: &OpenVault,
        note: NewNoteFile,
        reserved: &mut dyn FnMut(&str) -> Result<(), NotesError>,
        before_file: &mut dyn FnMut(),
        after_file: &mut dyn FnMut() -> Result<(), NotesError>,
    ) -> Result<NoteView, NotesError> {
        let note = note.checked()?;
        let templates = Templates::new(
            open.path.clone(),
            self.tier.device().templates(&open.vault)?,
        );
        let template =
            templates.for_new_note(note.template.as_deref(), &note.tags, note.folder.as_deref())?;
        let note = note.merged(template)?;
        let root = open.path.as_path();
        let rows = self.tier.rows();
        let session = rows.session_for(&open.vault)?;
        let writer = self.tier.device().notes_writer(&open.vault)?;
        let feed = self.tier.device().external_feed(&open.vault)?;
        let mut lane = rows.lane_of(session)?;
        let folder = note.folder.as_deref().filter(|folder| !folder.is_empty());
        let notes_dir = match folder {
            Some(_) => root.to_path_buf(),
            None => root.join(read_vault_config(root).default_note_folder),
        };
        let rel = free_path(&lane, root, &notes_dir, &note.title, "md", folder)?;
        let folder = rel.rsplit_once('/').map(|(folder, _)| folder);
        // The folder the file lands in, the default note folder too (`assertFolderWritable` and
        // Electron's file guard on the new path), as the disk spells it: `ARCHIVE` names a
        // locked `Archive`.
        Locks::of(open).refuse_folder(&disk_spelling(root, folder.unwrap_or("")))?;
        // A file under an exclude pattern, which the next save would refuse.
        Locks::of(open).refuse_path(&rel)?;
        let mut frontmatter = new_file_frontmatter(&note.tags, &note.properties);
        for (name, value) in note.file_values.iter() {
            if frontmatter.get(name).is_some() {
                frontmatter.insert(name.to_owned(), value.clone());
            }
        }
        let output = write_markdown_note(&frontmatter, &note.content)?;
        let hash = content_hash(&output);
        let properties = (!note.properties.is_empty()).then_some(&note.properties);
        let id = writer.create_with_id(
            note.id.clone().unwrap_or_else(NotesWriter::new_note_id),
            &note.title,
            folder,
            &note.tags,
            properties,
            note.emoji.as_ref().and_then(Option::as_deref),
            dates(&note),
        )?;
        let unseeded = RowStat {
            file_type: FileType::Markdown,
            size: 0,
            content_hash: None,
            file_hash: None,
        };
        if let Err(error) = lane.put(&id, &rel, unseeded) {
            undo_record(&writer, &id);
            return Err(error.into());
        }
        if let Err(error) = reserved(&id) {
            undo_record(&writer, &id);
            remove_row(&mut lane, &id);
            return Err(error);
        }
        before_file();
        let echo = self.tier.echo();
        echo.will_write(&rel, &hash);
        if let Err(error) = write_new_note(root, &rel, &frontmatter, &note.content) {
            // Not this call's file: what stands there now is someone else's, its bytes too.
            echo.cancel_write(&rel);
            undo_record(&writer, &id);
            remove_row(&mut lane, &id);
            self.tier.look_again(session, &rel);
            return Err(match error {
                NoteFileError::AlreadyExists => NotesError::NameConflict,
                error => error.into(),
            });
        }
        let seeded = after_file().and_then(|()| {
            let feed_input = Seed {
                root,
                open,
                id: &id,
                rel: &rel,
                raw: &output,
            };
            feed_input.run(self, &feed)
        });
        let take_back = |lane: &mut Lane<'_>, error: NotesError| {
            remove_file(&echo, root, &rel);
            undo_record(&writer, &id);
            remove_row(lane, &id);
            Err(error)
        };
        let holds_text = match seeded {
            Ok(holds_text) => holds_text,
            Err(error) => return take_back(&mut lane, error),
        };
        let stat = RowStat {
            file_type: FileType::Markdown,
            size: output.len() as u64,
            content_hash: holds_text.then(|| hash.clone()),
            file_hash: self.seeded_file_hash(&hash),
        };
        if let Err(error) = lane.put(&id, &rel, stat) {
            return take_back(&mut lane, error.into());
        }
        // The watcher skips this write's echo, so no read of it records the class.
        record_large_file(lane.files(), &id, large_file_class(&output).is_some());
        // The note's first save replaces this file with no version of it.
        self.own_files.wrote(&id, &hash, ChangeSource::App, None);
        lane.publish(Applied::Added {
            note_id: id.clone(),
            path: rel.clone(),
            created: true,
            source: ChangeSource::App,
        });
        lane.publish(Applied::Changed {
            note_id: id.clone(),
            path: rel.clone(),
            content_hash: holds_text.then(|| hash.clone()),
            source: ChangeSource::App,
        });
        drop(lane);
        // The sidebar's manual order; the note is made either way.
        if let Err(error) = open
            .vault
            .note_positions()
            .place_at_top(&rel, folder.unwrap_or(""))
        {
            tracing::warn!(
                scope = SCOPE,
                note_id = id,
                "the new note got no slot: {error}"
            );
        }
        self.define_tags(open, &note.tags, "");
        // The answer is made from the bytes written, not read back: the note is made, so the
        // create cannot fail from here on, and the renderer gets the note it can open.
        Ok(new_note_view(id, rel, note, &output))
    }
}

/// `input.created ?? now` and `input.modified ?? now`; `None` when neither is given.
fn dates(note: &NewNoteFile) -> Option<(i64, i64)> {
    if note.created.is_none() && note.modified.is_none() {
        return None;
    }
    let now = now_ms();
    Some((note.created.unwrap_or(now), note.modified.unwrap_or(now)))
}

/// The note just written as `output`, as a read of it answers: past the large-file class,
/// without its text and the fields of its frontmatter (`read::get`).
fn new_note_view(id: String, path: String, note: NewNoteFile, output: &str) -> NoteView {
    let (created, modified) = dates(&note).unwrap_or_else(|| (now_ms(), now_ms()));
    let mut view = NoteView {
        id,
        path,
        title: note.title,
        word_count: 0,
        content: String::new(),
        frontmatter: Map::new(),
        created,
        modified,
        tags: note.tags,
        header_tags: Vec::new(),
        aliases: Vec::new(),
        properties: note.properties,
        emoji: note.emoji.flatten(),
        // A new row carries no flag: a note is made local-only afterwards.
        local_only: false,
        size_class: SizeClass::LargeFile,
        large_file: read::large_file_of(output),
        content_omitted: true,
    };
    if view.large_file.is_some() {
        return view;
    }
    let fields = match memry_core::markdown::frontmatter::parse_markdown_note(output) {
        Ok(parsed) => file_fields(&parsed.frontmatter),
        Err(error) => {
            tracing::warn!(
                scope = SCOPE,
                note_id = view.id,
                "a new note's frontmatter did not read back: {error}"
            );
            FileFields::default()
        }
    };
    view.word_count = word_count(&note.content);
    view.content = note.content;
    view.frontmatter = fields.frontmatter;
    view.header_tags = fields.header_tags;
    view.size_class = SizeClass::Note;
    view.content_omitted = false;
    view
}

/// The first name for the note `title` with `extension` in `folder` under `notes_dir` that no
/// note holds and nothing stands at, vault-relative with `/`. The folder is resolved through links and must
/// stay inside the vault; at the name, any entry takes it: a file, a folder, a link, a
/// dangling one included. A local create and a pulled note's first file both name it so.
pub(crate) fn free_path(
    lane: &Lane<'_>,
    root: &Path,
    notes_dir: &Path,
    title: &str,
    extension: &str,
    folder: Option<&str>,
) -> Result<String, NotesError> {
    let base = generate_file_path(notes_dir, title, extension, folder);
    let Some(base_rel) = vault_relative(root, &base) else {
        return Err(NotesError::Outside);
    };
    // `None`: the folder is not there yet, so no name in it is taken on disk.
    let real_folder = match base_rel.rsplit_once('/') {
        None => Some(root.to_path_buf()),
        Some((folder, _)) => match resolve_vault_file(root, folder)? {
            Resolution::Inside(real) => Some(real),
            Resolution::Missing => None,
            Resolution::Outside => return Err(NotesError::Outside),
        },
    };
    for candidate in unique_candidates(&base).take(MAX_CANDIDATES) {
        let Some(rel) = vault_relative(root, &candidate) else {
            return Err(NotesError::Outside);
        };
        // The folded key covers the exact spelling too.
        if lane.check_free(&rel).is_err() {
            continue;
        }
        let name = rel.rsplit_once('/').map_or(rel.as_str(), |(_, name)| name);
        let taken = real_folder
            .as_ref()
            .is_some_and(|folder| folder.join(name).symlink_metadata().is_ok());
        if !taken {
            return Ok(rel);
        }
    }
    Err(NotesError::NameConflict)
}

/// `path` under `root` as a vault-relative `/` path of plain segments, or `None` outside.
fn vault_relative(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let segments = rel
        .components()
        .map(|component| match component {
            std::path::Component::Normal(name) => name.to_str(),
            _ => None,
        })
        .collect::<Option<Vec<_>>>()?;
    (!segments.is_empty()).then(|| segments.join("/"))
}

/// The body seeded from the file just written: a note's, or a journal day's (`crate::journal`).
pub(crate) struct Seed<'a> {
    pub(crate) root: &'a Path,
    pub(crate) open: &'a OpenVault,
    pub(crate) id: &'a str,
    pub(crate) rel: &'a str,
    pub(crate) raw: &'a str,
}

impl Seed<'_> {
    /// `Ok(true)` when the document now holds the file's text; `Ok(false)` when it did not take
    /// it (a body past the large-file class), which leaves the row without a content hash, so
    /// the write-back never writes over the file.
    pub(crate) fn run(
        &self,
        service: &NotesService,
        feed: &memry_core::api::external_feed::ExternalFeed,
    ) -> Result<bool, NotesError> {
        self.feed_with(service, |converter, input| {
            feed.seed_body_if_empty(converter, input)
        })
    }

    /// [`Self::run`] over a body the document already holds: the file's text replaces it as the
    /// app's edit after reading `read` from the file, so a body other than `read` is kept as a
    /// version first (`feed_app_edit`).
    pub(crate) fn replace(
        &self,
        service: &NotesService,
        feed: &memry_core::api::external_feed::ExternalFeed,
        read: &str,
    ) -> Result<bool, NotesError> {
        self.feed_with(service, |converter, input| {
            let read = AppRead {
                file_body: read,
                compared_at: None,
                critic_marks: CriticMarks::FromMarkdown,
            };
            feed.feed_app_edit(converter, input, read)
        })
    }

    fn feed_with(
        &self,
        service: &NotesService,
        step: impl FnOnce(&Converter, FeedInput<'_>) -> Result<FeedOutcome, CrdtError>,
    ) -> Result<bool, NotesError> {
        // The command line's writer: the app's consumer, or the next open's walk, feeds the file.
        if service.writes_files_only() {
            return Ok(false);
        }
        let split = split_frontmatter_block(self.raw);
        // Outside the feed's write: the lookup reads the database the feed holds.
        let embeds = Resolved::of_markdown(
            self.root,
            &self.open.vault.note_files(),
            split.body,
            self.rel,
        );
        let settings = service.tier.device().app_settings(&self.open.vault).ok();
        let input = FeedInput {
            note_id: self.id,
            markdown: split.body,
            note_path: Some(self.rel),
            // A new file holds no writing data.
            writing: Some(WritingFrontmatter::default()),
            frontmatter: split.block,
            embeds: Some(&embeds),
        };
        let outcome = step(&converter_for(settings.as_ref()), input)?;
        if !matches!(outcome, FeedOutcome::Fed | FeedOutcome::Unchanged) {
            tracing::warn!(
                scope = SCOPE,
                note_id = self.id,
                ?outcome,
                "a new note's text did not reach its document"
            );
        }
        Ok(matches!(outcome, FeedOutcome::Fed | FeedOutcome::Unchanged))
    }
}

impl NotesService {
    /// The command line's writer ([`BodySink::File`]): a note's text goes to its file alone.
    pub(crate) fn writes_files_only(&self) -> bool {
        self.tier.body_sink() == BodySink::File
    }

    /// The `file_hash` of the row of a file just written and seeded, `hash`. The command line's
    /// writer records none: the running app's watcher takes a file whose row names its bytes
    /// for one it saw already, and would never report it to its consumer.
    pub(crate) fn seeded_file_hash(&self, hash: &str) -> Option<String> {
        (!self.writes_files_only()).then(|| hash.to_owned())
    }
}

/// Takes back the file this create wrote, as the app's own removal.
pub(crate) fn remove_file(echo: &EchoGuard, root: &Path, rel: &str) {
    if let Err(error) = super::delete::unlink(echo, root, rel) {
        tracing::error!(
            scope = SCOPE,
            "a failed create left its new file behind: {error}"
        );
    }
}

/// Tombstones the record this create made; the create was queued, so peers get both.
fn undo_record(writer: &NotesWriter, id: &str) {
    if let Err(error) = writer.delete(id.to_owned()) {
        tracing::error!(
            scope = SCOPE,
            note_id = id,
            "a failed create left its record: {error}"
        );
    }
}

/// Removes the row this create reserved. No fact goes out: none went out for it.
pub(crate) fn remove_row(lane: &mut Lane<'_>, id: &str) {
    if let Err(error) = lane.remove(id) {
        tracing::error!(
            scope = SCOPE,
            note_id = id,
            "a failed create left its row: {error}"
        );
    }
}
