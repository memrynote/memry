//! The commands for one book (`readwise/book-commands.ts`, #1408 D16): Re-import, Refresh book
//! info, the Deleted books list and Restore. Each needs the token, so each runs on the pulling
//! device only (D8, `assertThisDevicePulls`), and each writes through the run's own writer and
//! note owner. Every call blocks: the command runs it on a blocking thread, and Readwise is
//! reached through the library's runtime. Each joins the run service's stop: the quit cancels
//! its Readwise reads and its write, and the vault close waits for it.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Mutex;

use memry_core::domain::readwise::{LinkState, ReadwiseItem, parse_readwise_url};
use memry_core::domain::tags::fold;
use serde::Serialize;
use serde_json::{Map, Value};

use super::connection::Sentence;
use super::cursor::iso;
use super::images::resolve_images;
use super::limiter::RequestLimiter;
use super::options::ReadwiseOptions;
use super::plan_note::{BookPlan, NotePlan};
use super::pull_gate::Authority;
use super::reader_notes::{ReaderNoteOptions, ReaderOutcome, write_reader_note};
use super::run_state::RunState;
use super::run_types::system_time_zone;
use super::scheduler::ReadwiseRuns;
use super::types::{
    CategorySwitches, FrontmatterValue, ReadwiseBook, ReadwiseHighlight, SavedImages, json_value,
};
use super::writer::{Outcome, PlanBase, UpsertOptions, Writer};
use crate::notes::read;
use crate::notes::update::{HeaderTagEditInput, NoteUpdateInput};
use crate::notes::view::NoteView;
use crate::web::extract::utils::js::trim as js_trim;

const SCOPE: &str = "ReadwiseBookCommands";

/// `FRONTMATTER_FIELDS`: the Readwise fields Refresh book info writes.
const FRONTMATTER_FIELDS: [&str; 4] = ["author", "category", "source", "source_url"];

const NOT_CONNECTED: &str = "errors:importer.readwiseNotConnected";
const SYNCS_ELSEWHERE: &str = "errors:importer.readwiseSyncsElsewhere";
const BOOK_GONE: &str = "errors:importer.readwiseBookGone";
const NOT_LINKED: &str = "errors:importer.readwiseNotLinked";
const NOT_DELETED: &str = "errors:importer.readwiseNotDeleted";
const BOOK_BUSY: &str = "errors:importer.readwiseBookBusy";

/// `restoring`: one restore at a time per document, since two calls would both create the note
/// before the index names it.
static RESTORING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

fn restoring() -> std::sync::MutexGuard<'static, BTreeSet<String>> {
    RESTORING.lock().unwrap_or_else(|e| e.into_inner())
}

/// `ReadwiseDeletedBook`: a row of the Deleted books list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ReadwiseDeletedBook {
    /// `None` for a Reader document that has no v2 book: restore it by `reader_document_id`.
    pub readwise_book_id: Option<i64>,
    pub reader_document_id: Option<String>,
    pub title: String,
    /// ISO time the link row went to `note-deleted`.
    pub deleted_at: String,
    pub highlight_count: u32,
}

fn raw(error: impl std::fmt::Display) -> Sentence {
    Sentence::Raw(error.to_string())
}

/// The vault is closing. Empty, so the command answers with its own failure sentence.
fn cancelled() -> Sentence {
    Sentence::Raw(String::new())
}

/// `(text || '').trim() || 'Untitled'`.
fn or_untitled(text: &str) -> String {
    match js_trim(text) {
        "" => "Untitled".to_owned(),
        title => title.to_owned(),
    }
}

/// `isLive`.
fn is_live(highlight: &ReadwiseHighlight) -> bool {
    highlight.is_deleted != Some(true) && highlight.is_discard != Some(true)
}

/// `failureOf`.
fn failure_of(outcome: Outcome) -> Result<(), Sentence> {
    match outcome {
        Outcome::Failed(reason) => Err(Sentence::Raw(reason)),
        Outcome::Skipped { .. } => Err(Sentence::Key(BOOK_BUSY)),
        Outcome::Cancelled => Err(cancelled()),
        _ => Ok(()),
    }
}

/// `fullPlan`: a deleted book or a planner refusal is not a note to write.
fn full_plan(
    base: &PlanBase,
    book: &ReadwiseBook,
    images: &SavedImages,
) -> Result<NotePlan, Sentence> {
    match base.plan(book, images).map_err(Sentence::Raw)? {
        BookPlan::Note(plan) => Ok(plan),
        BookPlan::Deleted { .. } | BookPlan::Skipped => Err(Sentence::Key(BOOK_GONE)),
    }
}

fn text_field<'a>(plan: &'a NotePlan, key: &str) -> Option<&'a FrontmatterValue> {
    plan.frontmatter
        .iter()
        .find_map(|(name, value)| (*name == key).then_some(value))
}

impl ReadwiseRuns {
    /// A Readwise read's failure, or the stop that ended it.
    fn read_failed(&self, error: impl std::fmt::Display) -> Sentence {
        match self.closing().is_cancelled() {
            true => cancelled(),
            false => raw(error),
        }
    }

    fn check_closing(&self) -> Result<(), Sentence> {
        match self.closing().is_cancelled() {
            true => Err(cancelled()),
            false => Ok(()),
        }
    }

    /// `requireToken`: the gate (`assertThisDevicePulls`: refused while another device holds
    /// the claim) and the token every command starts with.
    fn require_token(&self) -> Result<String, Sentence> {
        if let Authority::Elsewhere(_) = self.authority_now().map_err(Sentence::Raw)? {
            return Err(Sentence::Key(SYNCS_ELSEWHERE));
        }
        let token = self.parts().token.read().map_err(raw)?;
        token.ok_or(Sentence::Key(NOT_CONNECTED))
    }

    /// `planOptions`: a sync run's options with every category on. The user named this book, so
    /// a category they switched off for sync must not block it.
    fn plan_base(&self) -> Result<PlanBase, Sentence> {
        let group = self.library().store().settings_group().map_err(raw)?;
        let options = ReadwiseOptions::from_group(&group);
        Ok(PlanBase {
            root: options.root_folder,
            folder_layout: options.folder_layout,
            categories: CategorySwitches {
                books: Some(true),
                articles: Some(true),
                tweets: Some(true),
                podcasts: Some(true),
                supplementals: Some(true),
            },
            time_zone: system_time_zone().map_err(Sentence::Raw)?,
        })
    }

    /// `fetchBooks`: full books by id, through every page.
    fn fetch_books(
        &self,
        token: &str,
        ids: &[i64],
    ) -> Result<HashMap<i64, ReadwiseBook>, Sentence> {
        let library = self.library();
        let mut pages = self.parts().client.export_books(token, ids);
        let mut books = HashMap::new();
        while let Some(page) = (library.runtime)
            .block_on(pages.next(self.closing()))
            .map_err(|error| self.read_failed(error))?
        {
            books.extend(page.into_iter().map(|book| (book.user_book_id, book)));
        }
        Ok(books)
    }

    /// `fetchLiveBook`.
    fn fetch_live_book(&self, token: &str, book_id: i64) -> Result<ReadwiseBook, Sentence> {
        match self.fetch_books(token, &[book_id])?.remove(&book_id) {
            Some(book) if book.is_deleted != Some(true) => Ok(book),
            _ => Err(Sentence::Key(BOOK_GONE)),
        }
    }

    /// `linkedBook`: the note's Readwise book, from its link row, else from the `readwise_url`
    /// it carries when it has no link row at all.
    fn linked_book(&self, note_id: &str) -> Result<(i64, NoteView), Sentence> {
        let note = read::get(&self.library().open, note_id, None).map_err(raw)?;
        let note = note.ok_or(Sentence::Key(NOT_LINKED))?;
        let link = self.library().store().link_by_note(note_id).map_err(raw)?;
        let book_id = match &link {
            Some(link) if link.state == LinkState::Linked => link.readwise_book_id,
            Some(_) => None,
            None => match note.properties.get("readwise_url").and_then(Value::as_str) {
                Some(url) => match parse_readwise_url(url) {
                    Some(ReadwiseItem::Book(id)) => Some(id),
                    _ => None,
                },
                None => None,
            },
        };
        let book_id = book_id.ok_or(Sentence::Key(NOT_LINKED))?;
        Ok((book_id, note))
    }

    fn upsert(
        &self,
        base: &PlanBase,
        book: &ReadwiseBook,
        options: UpsertOptions,
    ) -> Result<(), Sentence> {
        self.check_closing()?;
        let plan = full_plan(base, book, &SavedImages::new())?;
        let state = RunState::new(self.library().store());
        let writer = Writer {
            library: self.library(),
            state: &state,
            base,
            cancel: self.closing(),
        };
        failure_of(writer.upsert(book, &plan, options))
    }

    /// `reimportBook`: the section is written again from the full book, touched or not. The
    /// text outside the section and the frontmatter stay.
    pub fn reimport_book(&self, note_id: &str) -> Result<(), Sentence> {
        let _command = self.enter_command().ok_or_else(cancelled)?;
        let token = self.require_token()?;
        let (book_id, _) = self.linked_book(note_id)?;
        let base = self.plan_base()?;
        let book = self.fetch_live_book(&token, book_id)?;
        let options = UpsertOptions {
            reset: true,
            user_initiated: true,
            ..UpsertOptions::default()
        };
        self.upsert(&base, &book, options)
    }

    /// `refreshBookInfo`: the Readwise fields and an article's cover go into the frontmatter,
    /// and the Readwise tags the note lacks are added. No tag is removed, the body, title and
    /// path stay, and a field Readwise has no value for stays as it is.
    pub fn refresh_book(&self, note_id: &str) -> Result<(), Sentence> {
        let _command = self.enter_command().ok_or_else(cancelled)?;
        let token = self.require_token()?;
        let (book_id, note) = self.linked_book(note_id)?;
        let base = self.plan_base()?;
        let book = self.fetch_live_book(&token, book_id)?;
        let mut plan = full_plan(&base, &book, &SavedImages::new())?;

        let article = matches!(text_field(&plan, "category"), Some(FrontmatterValue::Text(c)) if c == "articles");
        if let Some(cover) = book
            .cover_image_url
            .as_ref()
            .filter(|url| article && !url.is_empty())
        {
            let images = resolve_images(
                self.library(),
                &note.id,
                &note.path,
                std::slice::from_ref(cover),
                self.closing(),
            )
            .map_err(Sentence::Raw)?
            .ok_or_else(cancelled)?;
            plan = full_plan(&base, &book, &images)?;
        }

        // The cover may have taken a while: a closing vault gets no write.
        self.check_closing()?;
        let mut frontmatter = Map::new();
        for field in FRONTMATTER_FIELDS {
            if let Some(value) = text_field(&plan, field) {
                frontmatter.insert(field.to_owned(), json_value(value));
            }
        }
        if let Some(cover @ FrontmatterValue::Text(_)) = text_field(&plan, "cover") {
            frontmatter.insert("cover".to_owned(), json_value(cover));
        }
        let have: HashSet<String> = note.header_tags.iter().map(|tag| fold(tag)).collect();
        let add: Vec<String> = match text_field(&plan, "tags") {
            Some(FrontmatterValue::List(tags)) => tags
                .iter()
                .filter(|tag| !have.contains(&fold(tag)))
                .cloned()
                .collect(),
            _ => Vec::new(),
        };
        let input = NoteUpdateInput {
            id: note.id,
            header_tags: (!add.is_empty()).then(|| HeaderTagEditInput {
                add: Some(add),
                ..HeaderTagEditInput::default()
            }),
            frontmatter: Some(frontmatter),
            ..NoteUpdateInput::default()
        };
        let library = self.library();
        library.notes.update(&library.open, input).map_err(raw)?;
        Ok(())
    }

    /// `listDeletedBooks`: link rows in state `note-deleted`, newest deletion first. A v2 book is
    /// named by one `ids=` read and a Reader document that has no book by one v3 read each; an
    /// item gone from Readwise cannot be restored and is left out. Writes nothing.
    pub fn list_deleted_books(&self) -> Result<Vec<ReadwiseDeletedBook>, Sentence> {
        let _command = self.enter_command().ok_or_else(cancelled)?;
        let token = self.require_token()?;
        let rows = self
            .library()
            .store()
            .links(Some(LinkState::NoteDeleted))
            .map_err(raw)?;
        let ids: Vec<i64> = rows.iter().filter_map(|row| row.readwise_book_id).collect();
        let mut books = match ids.is_empty() {
            true => HashMap::new(),
            false => self.fetch_books(&token, &ids)?,
        };
        let mut deleted = Vec::new();
        for row in rows.iter().filter(|row| row.readwise_book_id.is_some()) {
            let book = row.readwise_book_id.and_then(|id| books.remove(&id));
            let Some(book) = book.filter(|book| book.is_deleted != Some(true)) else {
                continue;
            };
            let title = [book.readable_title.as_deref(), book.title.as_deref()]
                .into_iter()
                .flatten()
                .find(|title| !title.is_empty());
            deleted.push(ReadwiseDeletedBook {
                readwise_book_id: Some(book.user_book_id),
                reader_document_id: row.reader_document_id.clone(),
                title: or_untitled(title.unwrap_or("")),
                deleted_at: iso(row.updated_at).map_err(raw)?,
                highlight_count: book
                    .highlights
                    .iter()
                    .flatten()
                    .filter(|h| is_live(h))
                    .count() as u32,
            });
        }
        let documents = rows.iter().filter(|row| row.readwise_book_id.is_none());
        for row in documents {
            self.check_closing()?;
            let Some(id) = row
                .reader_document_id
                .as_deref()
                .filter(|id| !id.is_empty())
            else {
                continue;
            };
            let read = self.parts().client.reader_document(
                &token,
                id,
                false,
                RequestLimiter::reader(),
                self.closing(),
            );
            let document = match self.library().runtime.block_on(read) {
                Ok(Some(document)) => document,
                Ok(None) => continue,
                Err(error) => {
                    // One unreadable document must not hide the rest of the list.
                    tracing::warn!(scope = SCOPE, %error, "a deleted Reader document could not be read");
                    continue;
                }
            };
            deleted.push(ReadwiseDeletedBook {
                readwise_book_id: None,
                reader_document_id: Some(document.id),
                title: or_untitled(document.title.as_deref().unwrap_or("")),
                deleted_at: iso(row.updated_at).map_err(raw)?,
                highlight_count: 0,
            });
        }
        deleted.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
        Ok(deleted)
    }

    /// `restoreBook`: the note is created the way a new book gets one, or a note that names the
    /// book is adopted, and the link is `linked` again.
    pub fn restore_book(&self, book_id: i64) -> Result<(), Sentence> {
        let _command = self.enter_command().ok_or_else(cancelled)?;
        let token = self.require_token()?;
        let link = self
            .library()
            .store()
            .link_for_book(book_id, None)
            .map_err(raw)?;
        if link.is_none_or(|link| link.state != LinkState::NoteDeleted) {
            return Err(Sentence::Key(NOT_DELETED));
        }
        let base = self.plan_base()?;
        let book = self.fetch_live_book(&token, book_id)?;
        let options = UpsertOptions {
            restore: true,
            ..UpsertOptions::default()
        };
        self.upsert(&base, &book, options)
    }

    /// `restoreReaderDocument`: a Reader document that has no v2 book comes back the way a new
    /// document gets its note.
    pub fn restore_reader_document(&self, document_id: &str) -> Result<(), Sentence> {
        let _command = self.enter_command().ok_or_else(cancelled)?;
        let token = self.require_token()?;
        if !restoring().insert(document_id.to_owned()) {
            return Err(Sentence::Key(BOOK_BUSY));
        }
        // `finally`: the id leaves the set however the restore ends, a panic too.
        struct Done<'a>(&'a str);
        impl Drop for Done<'_> {
            fn drop(&mut self) {
                restoring().remove(self.0);
            }
        }
        let _done = Done(document_id);
        self.restore_document(&token, document_id)
    }

    fn restore_document(&self, token: &str, document_id: &str) -> Result<(), Sentence> {
        let library = self.library();
        let store = library.store();
        let link = store.link_by_reader_document(document_id).map_err(raw)?;
        if link.is_none_or(|link| link.state != LinkState::NoteDeleted) {
            return Err(Sentence::Key(NOT_DELETED));
        }
        let options = ReadwiseOptions::from_group(&store.settings_group().map_err(raw)?);
        let read = self.parts().client.reader_document(
            token,
            document_id,
            options.reader_full_text,
            RequestLimiter::reader(),
            self.closing(),
        );
        let document = library.runtime.block_on(read);
        let document = document.map_err(|error| self.read_failed(error))?;
        let document = document.ok_or(Sentence::Key(BOOK_GONE))?;
        let no_books = HashSet::new();
        let options = ReaderNoteOptions {
            root: &options.root_folder,
            folder_layout: options.folder_layout,
            book_external_ids: &no_books,
            full_text: options.reader_full_text,
            restore: true,
        };
        self.check_closing()?;
        match write_reader_note(library, &document, &options, self.closing()) {
            ReaderOutcome::Failed(reason) => Err(Sentence::Raw(reason)),
            ReaderOutcome::Skipped(_) => Err(Sentence::Key(BOOK_BUSY)),
            ReaderOutcome::Cancelled => Err(cancelled()),
            ReaderOutcome::Created(_) | ReaderOutcome::Unchanged(_) => Ok(()),
        }
    }
}
