//! A day edited in the app (`journal:updateEntry`, `journal/update-entry.ts`): the editor's
//! save of its text, its tags, its properties.
//!
//! In the day's write order (by date, as its create and delete), then:
//! - a day with no file is made by its first write ([`NotesService::create_day`]'s steps), as
//!   Electron's update creates a missing entry. When a live record had no file yet (another
//!   device's day), the file is made from what it holds, and the whole update then goes over
//!   it as a save: the user's text (keeping a held text it replaces as a version), tags and
//!   properties;
//! - a live day's file is edited through the app-edit seam's editor save
//!   ([`Precondition::Save`]), inside the day's own turn (its record id, the turn every other
//!   app edit of the day takes; the date's turn is always taken first): its body when the text
//!   changed (trimmed, as `serializeJournalEntry` writes it) with `date` set in place as the
//!   write-back sets it, its properties at the top level when the update names them, and its
//!   `tags:` when the update names tags (given or inline) and the day's next tags differ from
//!   them (case-insensitive), as Electron's `composeJournalEntry` writes `tags ?? existing.tags`
//!   (#5509, reversing #3530's "journal tags are never written back to the file"), every
//!   other key keeping its lines. A new body follows the block with one line end, as
//!   `joinBlockAndBody` writes it; a body equal once trimmed keeps its bytes. The seam feeds
//!   the body to the day's document, keeps a file the run did not write (an outside edit, fed
//!   or not) as a version first, and never puts the file's old body over a document that is
//!   ahead when only the properties change. The fact goes out as [`ChangeSource::App`]: the
//!   command sends `journal:entryUpdated` itself, and Electron sends no `notes:updated` for a
//!   day;
//! - the record, once the file holds the edit (the seam's `landed`, under the lane and before
//!   the fact; a refused write leaves it, and a day deleted meanwhile stays deleted): its tags
//!   when they changed, and the property keys the file edit set or dropped (`edited_values`, as
//!   the property panel's writer mirrors them). Every other key keeps the record's value: one a
//!   pull brought in is not in the file yet (13k-4). A file whose frontmatter is not a map keeps
//!   its block; a tag edit then reaches the record alone.
//!
//! A day's tags are the given list, or the record's, with the `#tags` typed into or deleted
//! from the body applied on top (`inlineTags`): a plain tag joins or leaves the list, a tag
//! with fields stays a mention (`applyInlineTagEdit`).
//!
//! Refused, with nothing changed: a file past the size the page reads whole, before or after
//! the edit; a file the seam keeps (a frontmatter that does not parse, a file that changed
//! during the write); properties for a file whose frontmatter is not a map; a file at the
//! day's path the day does not hold (no live day, or no row), which the identity takes in
//! first.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::sync::PoisonError;
use std::time::Duration;

use memry_core::domain::header_tags::{self, EditSource, Existing, HeaderTagEdit, Update};
use memry_core::domain::journal::valid_date;
use memry_core::domain::note_stats::header_tags as block_tags;
use memry_core::domain::properties::RESERVED_DAY_KEYS;
use memry_core::markdown::frontmatter::{
    Eol, ParsedMarkdownNote, YamlMap, YamlValue, is_js_whitespace, json_to_yaml,
    parse_markdown_note, serialize_parsed_markdown_note, serialize_updated_note,
    split_frontmatter_block,
};
use memry_core::markdown::shared::markdown_class::MarkdownClassThresholds;
use serde_json::{Map, Value};

use super::append_blocks::JournalDaySeed;
use super::append_line::Join;
use super::write::{NewDay, order_key};
use super::{JournalEntryView, SCOPE, entry, existing_day, is_reserved_day_key};
use crate::notes::error::NotesError;
use crate::notes::frontmatter::{is_reserved_yaml, user_properties};
use crate::notes::properties::{EditedValues, edited_values};
use crate::notes::service::NotesService;
use crate::session::OpenVault;
use crate::vault::app_edit::{Edited, Kept, Precondition};
use crate::vault::consumer::ChangeSource;
use crate::vault::hash::content_hash;
use crate::vault::writeback::journal::{Dated, dated_block, set_date};
use memry_core::api::journal::Journal;

/// How long an append waits for an open editor's typing to reach the day's file.
const APPEND_SETTLE: Duration = Duration::from_secs(2);

/// What `journal:updateEntry` is asked to change (`UpdateEntryInputSchema`); `None` leaves it.
#[derive(Debug, Clone, Default)]
pub struct DayUpdate {
    /// `YYYY-MM-DD`
    pub date: String,
    pub content: Option<String>,
    pub tags: Option<Vec<String>>,
    pub inline_tags: Option<InlineTags>,
    pub properties: Option<Map<String, Value>>,
}

/// What an update came to.
#[derive(Debug, Clone, PartialEq)]
pub struct DayUpdated {
    pub entry: JournalEntryView,
    /// The day had no file, and the update made it (`journal:entryCreated`, not `Updated`).
    pub created: bool,
    /// The save went over an outside edit the editor never had an event for, kept as a version.
    pub kept_outside_edit: bool,
    /// The content hash of the replaced file's body as a day's entry reads it (trimmed), when
    /// that file is a version: the journal editor compares it with the outside text it held back
    /// (`JournalEntryView::content`), as a note's editor compares `NoteUpdatedView`'s.
    pub kept_replaced_hash: Option<String>,
}

/// The `#tags` typed into or deleted from the body.
#[derive(Debug, Clone, Default)]
pub struct InlineTags {
    pub add: Vec<String>,
    pub remove: Vec<String>,
}

impl NotesService {
    pub fn update_day(
        &self,
        open: &OpenVault,
        update: DayUpdate,
    ) -> Result<DayUpdated, NotesError> {
        let date = valid_date(&update.date)?.to_owned();
        self.order.run(&order_key(&date), |_| {
            self.update_day_now(open, &date, update, Join::Replace, None)
        })
    }

    /// `journal.createIfMissing` (the agent's `vault_create_journal_entry`): the day made with
    /// `content`, as an update makes a day with no file; `None`, with nothing written, when the
    /// day exists ([`existing_day`]): a file, or a live record whose file is not written yet
    /// (another device's day, or a day a crash left without its file), which Electron's pull
    /// would have written and its `createIfMissing` leaves (`journal-handles.ts:40-42`).
    /// Decided in the day's write turn, so a create that lands first is never written over.
    ///
    /// [`existing_day`]: super::existing_day
    pub fn create_day_if_missing(
        &self,
        open: &OpenVault,
        date: &str,
        content: String,
    ) -> Result<Option<DayUpdated>, NotesError> {
        let date = valid_date(date)?.to_owned();
        self.order.run(&order_key(&date), |_| {
            let journal = self.tier.device().journal(&open.vault)?;
            if existing_day(open, &journal, &date)?.is_some() {
                return Ok(None);
            }
            let update = DayUpdate {
                date: date.clone(),
                content: Some(content),
                ..DayUpdate::default()
            };
            self.update_day_now(open, &date, update, Join::Replace, None)
                .map(Some)
        })
    }

    /// `appendToJournalEntry`: `markdown`, trimmed, as its own paragraph after the day's text
    /// (the text with its trailing whitespace cut, a blank line, then `markdown`); a day with no
    /// file is made with it. The day's text is the one the save reads in its write turn, so a
    /// save or another append that lands first is kept. The write-back of an editor's typing
    /// runs first (Electron's `writebackNow`): the save puts the file's text and the markdown
    /// over the day's document, so typing the file does not hold yet would be gone from the day.
    /// A write-back that does not finish in [`APPEND_SETTLE`] refuses the append
    /// ([`NotesError::DayBusy`]), with nothing written. The append goes only over a file the
    /// day's document holds ([`Precondition::Held`]): a document still ahead of its file, or an
    /// outside edit not read yet, refuses it, with nothing written. The caller sends non-blank
    /// text. A day with no entry when the turn reads it starts from `seed` (its template's text,
    /// tags and properties) with the markdown below it; a day written since the caller looked
    /// keeps what it holds.
    pub fn append_to_day(
        &self,
        open: &OpenVault,
        date: &str,
        markdown: &str,
        seed: Option<JournalDaySeed>,
    ) -> Result<DayUpdated, NotesError> {
        let date = valid_date(date)?.to_owned();
        // Outside the day's turn, which the write-back takes to write the day's file.
        if !self.tier.flush(APPEND_SETTLE) {
            return Err(NotesError::DayBusy);
        }
        let update = DayUpdate {
            date: date.clone(),
            content: Some(markdown.trim().to_owned()),
            ..DayUpdate::default()
        };
        self.order.run(&order_key(&date), |_| {
            self.update_day_now(open, &date, update, Join::Paragraph, seed)
        })
    }

    /// [`Self::append_to_day`] for an import (NotePlan's calendar note): `update.content` below
    /// the text the day holds in its write turn, and the day's tags and properties set when the
    /// update names them, in the one save. A day with no entry is made with the content alone.
    pub fn append_import_to_day(
        &self,
        open: &OpenVault,
        update: DayUpdate,
    ) -> Result<DayUpdated, NotesError> {
        let date = valid_date(&update.date)?.to_owned();
        if !self.tier.flush(APPEND_SETTLE) {
            return Err(NotesError::DayBusy);
        }
        self.order.run(&order_key(&date), |_| {
            self.update_day_now(open, &date, update, Join::Paragraph, None)
        })
    }

    pub(super) fn update_day_now(
        &self,
        open: &OpenVault,
        date: &str,
        update: DayUpdate,
        append: Join,
        seed: Option<JournalDaySeed>,
    ) -> Result<DayUpdated, NotesError> {
        let journal = self.tier.device().journal(&open.vault)?;
        if entry(open, &journal, date)?.is_none() {
            // A live record with no file (made on another device) keeps its own fields and text
            // through the create; the update then goes over them as a save.
            let held = journal.stamp(date)?.is_some();
            let content = update.content.clone().unwrap_or_default();
            let day = match seed.filter(|_| !held) {
                // The template above the appended text, as `appendToJournalEntry` writes it.
                Some(seed) => {
                    let head = seed.content.trim_end_matches(is_js_whitespace);
                    let seeded = DayUpdate {
                        tags: seed.tags,
                        ..update.clone()
                    };
                    NewDay {
                        date: date.to_owned(),
                        content: match head.is_empty() {
                            true => content,
                            false => format!("{head}\n\n{content}"),
                        },
                        tags: next_tags(open, &[], &seeded)?,
                        properties: seed.properties.unwrap_or_default(),
                    }
                }
                None => NewDay {
                    date: date.to_owned(),
                    content,
                    tags: next_tags(open, &[], &update)?,
                    properties: update.properties.clone().unwrap_or_default(),
                },
            };
            let made = self.create_day_now(open, date, day, &mut || Ok(()))?;
            // A held text the user's differs from is kept as a version by that save.
            return Ok(match held {
                true => DayUpdated {
                    created: true,
                    ..self.save_day(open, &journal, date, update, append)?
                },
                false => DayUpdated {
                    entry: made,
                    created: true,
                    kept_outside_edit: false,
                    kept_replaced_hash: None,
                },
            });
        }
        self.save_day(open, &journal, date, update, append)
    }

    /// The update of a day whose file is there.
    fn save_day(
        &self,
        open: &OpenVault,
        journal: &Journal,
        date: &str,
        update: DayUpdate,
        append: Join,
    ) -> Result<DayUpdated, NotesError> {
        let unheld = || NotesError::DayTextUnwritable("the file is not the day's yet".to_owned());
        let stamp = journal.stamp(date)?.ok_or_else(unheld)?;
        if stamp.path.is_none() {
            return Err(unheld());
        }
        // Against the record's tags as the save lands: a save over an outside edit not fed
        // yet has just taken that edit's tags (`AppEdit`).
        let mirror_tags = || -> Result<(), NotesError> {
            let current = journal
                .stamp(date)?
                .map(|stamp| stamp.tags)
                .unwrap_or_default();
            let tags = next_tags(open, &current, &update)?;
            if header_tags::compare(&current, &tags).is_some() {
                journal.set_live_tags(date, &tags)?;
            }
            Ok(())
        };
        // Read as the save reads the file, after the seam took an outside edit's tags in.
        let file_tags = || -> Result<Vec<String>, NotesError> {
            let current = journal
                .stamp(date)?
                .map(|stamp| stamp.tags)
                .unwrap_or_default();
            next_tags(open, &current, &update)
        };
        let names_tags = update.tags.is_some() || update.inline_tags.is_some();
        let properties = update.properties.as_ref().map(|given| {
            let given = given.iter().fold(YamlMap::new(), |mut map, (name, value)| {
                map.insert(name.clone(), json_to_yaml(value));
                map
            });
            (user_properties(&given), self.definition_types(open))
        });
        let change = FileChange {
            date,
            content: update.content.as_deref(),
            join: append,
            properties: properties.as_ref(),
            tags: names_tags.then_some(&file_tags as &dyn Fn() -> Result<Vec<String>, NotesError>),
            mirrored: RefCell::new(None),
        };
        let writer = self.tier.device().notes_writer(&open.vault)?;
        // The record's tags and the property keys the edit set or dropped, once the file holds
        // it. Not `set_properties`: it takes the day's turn, which this save holds.
        let landed = || -> Result<bool, NotesError> {
            mirror_tags()?;
            if let Some((before, after)) = change.mirrored.take()
                && !writer.file_properties(&stamp.id, before, after)?
            {
                tracing::warn!(
                    scope = SCOPE,
                    date,
                    "a day's file took a property edit its record could not: no record"
                );
            }
            Ok(false)
        };
        let edit = self.save_edit(open)?;
        // The file the save read, which it replaces: `Edited::Wrote`'s `kept` hashes its body
        // untrimmed, and the editor holds it trimmed.
        let mut replaced_body = String::new();
        let edited = self.order.run(&stamp.id, |turn| {
            // An append replaces no text of the user's: only a file the day's document holds,
            // so a document ahead of its file (a write-back that did not write) refuses it
            // rather than lose the edit the file does not have.
            let save = match append {
                Join::Paragraph => Precondition::Held,
                Join::Replace | Join::Line => Precondition::Save(&self.own_files, None),
            };
            let text = |read: &str| {
                replaced_body = trimmed(split_frontmatter_block(read).body).to_owned();
                change.text(read)
            };
            let mut between = || {
                let hook = self
                    .day_file_lands
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .take();
                if let Some(hook) = hook {
                    hook();
                }
            };
            edit.run_then(turn, save, ChangeSource::App, text, landed, &mut between)
        })?;
        let (kept_outside_edit, kept) = match edited {
            Edited::Kept(kept) => {
                return Err(match kept {
                    Kept::Locked | Kept::Excluded => NotesError::EditKept(kept),
                    kept => NotesError::DayTextUnwritable(kept_reason(&kept).to_owned()),
                });
            }
            Edited::Wrote {
                kept_outside, kept, ..
            } => (kept_outside, kept),
            Edited::Unchanged { .. } => (false, None),
        };
        Ok(DayUpdated {
            entry: self.answer(open, journal, date)?,
            created: false,
            kept_outside_edit,
            kept_replaced_hash: kept.map(|_| content_hash(&replaced_body)),
        })
    }
}

/// `serializeJournalEntry` writes the text trimmed.
fn trimmed(content: &str) -> &str {
    content.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

/// The day's tags after `update`, from `current` (`givenTags` and `applyInlineTagEdit`).
fn next_tags(
    open: &OpenVault,
    current: &[String],
    update: &DayUpdate,
) -> Result<Vec<String>, NotesError> {
    let given = update.tags.as_deref().unwrap_or(current);
    let Some(inline) = &update.inline_tags else {
        return Ok(given.to_vec());
    };
    let with_fields: HashSet<String> = open.vault.tags_with_fields()?;
    let edit = HeaderTagEdit {
        add: inline.add.clone(),
        remove: inline.remove.clone(),
        source: Some(EditSource::Inline),
        ..HeaderTagEdit::default()
    };
    let existing = Existing {
        header_tags: given,
        content: "",
    };
    let update = Update {
        header_tags: Some(&edit),
        ignore_inline_tags: true,
        ..Update::default()
    };
    Ok(header_tags::next(&existing, &update, &with_fields))
}

/// The file text an update makes.
struct FileChange<'a> {
    date: &'a str,
    content: Option<&'a str>,
    /// How `content` joins the text read.
    join: Join,
    /// The given properties, and each defined property's type.
    properties: Option<&'a (YamlMap, HashMap<String, String>)>,
    /// The day's next tags, when the update names tags.
    tags: Option<&'a dyn Fn() -> Result<Vec<String>, NotesError>>,
    /// What the record takes once the file holds the text ([`edited_values`]), set by
    /// [`Self::text`] when it changes the properties.
    mirrored: RefCell<Option<EditedValues>>,
}

impl FileChange<'_> {
    /// The day file `read` (no byte order mark) with this change, or `None` when it already
    /// says it.
    fn text(&self, read: &str) -> Result<Option<String>, NotesError> {
        let ceiling = MarkdownClassThresholds::default().max_file_bytes;
        if read.len() > ceiling {
            return Err(NotesError::TooLarge(ceiling));
        }
        let mut parsed = parse_markdown_note(read)?;
        // A body equal once trimmed keeps its bytes (`editJournalFile`).
        let body = self
            .content
            .map(|content| match (self.join, parsed.content.trim_end()) {
                (Join::Paragraph, head) if !head.is_empty() => {
                    format!("{}\n\n{content}", trimmed(head))
                }
                // `trim(body + "\n" + text)`: `trimmed` cuts every white space `js_trim` does.
                (Join::Line, _) => trimmed(&format!("{}\n{content}", parsed.content)).to_owned(),
                _ => trimmed(content).to_owned(),
            })
            .filter(|content| content != parsed.content.trim());
        let frontmatter = self.next_frontmatter(&parsed)?;
        let output = match (frontmatter, body) {
            (None, None) => return Ok(None),
            (frontmatter, Some(body)) => {
                // `joinBlockAndBody(block, body)`: the text and one line end, right after the
                // block, in the file's line ends.
                let eol = match parsed.eol {
                    Eol::Lf => "\n",
                    Eol::CrLf => "\r\n",
                };
                parsed.content = format!("{body}\n").replace("\r\n", "\n").replace('\n', eol);
                let body = parsed.content.clone();
                match frontmatter {
                    Some((reading, next)) => {
                        serialize_updated_note(parsed, &reading, next, &body, true)?
                    }
                    None => body_with_date(parsed, read, self.date, &body)?,
                }
            }
            (Some((reading, next)), None) => {
                let body = parsed.content.clone();
                serialize_updated_note(parsed, &reading, next, &body, true)?
            }
        };
        if output.len() > ceiling {
            return Err(NotesError::TooLarge(ceiling));
        }
        Ok((output != read).then_some(output))
    }

    /// The block's reading and its next keys when the update changes the file's properties or
    /// tags: when it names properties, every key that is not a property keeps its place (the
    /// legacy nested envelope goes, as Electron flattens it) and the given properties follow in
    /// their order; `tags` follow the day's next ones; `date` says the day. Sets what the record
    /// takes: the property keys the edit set or dropped, the day's own keys left out as a read
    /// leaves them out.
    fn next_frontmatter(
        &self,
        parsed: &ParsedMarkdownNote,
    ) -> Result<Option<(YamlMap, YamlMap)>, NotesError> {
        if self.properties.is_none() && self.tags.is_none() {
            return Ok(None);
        }
        let YamlValue::Map(map) = &parsed.frontmatter else {
            if self.properties.is_none_or(|(given, _)| given.is_empty()) {
                return Ok(None);
            }
            // A top level that is a list or a scalar is the author's; no key goes into it.
            return Err(NotesError::DayTextUnwritable(
                "the file's frontmatter is not a map".to_owned(),
            ));
        };
        let reading = (**map).clone();
        let mut next = self.next_properties(&reading)?;
        if let Some(tags) = self.tags {
            let tags = tags()?;
            if folded(&block_tags(&next)) != folded(&tags) {
                set_tags(&mut next, &tags);
            }
        }
        if next == reading {
            return Ok(None);
        }
        set_date(&mut next, self.date);
        Ok(Some((reading, next)))
    }

    /// `reading` with the given properties in place of its own, when the update names them;
    /// sets what the record takes.
    fn next_properties(&self, reading: &YamlMap) -> Result<YamlMap, NotesError> {
        let Some((given, types)) = self.properties else {
            return Ok(reading.clone());
        };
        let mut next = YamlMap::new();
        for (name, value) in reading.iter() {
            let stays = name != "properties"
                && (is_reserved_day_key(name) || is_reserved_yaml(name, value));
            if stays {
                next.insert(name.to_owned(), value.clone());
            }
        }
        for (name, value) in given.iter() {
            next.insert(name.to_owned(), value.clone());
        }
        let (mut before, mut after) = edited_values(reading, &next, types);
        before.retain(|name, _| !RESERVED_DAY_KEYS.contains(&name.as_str()));
        after.retain(|name, _| !RESERVED_DAY_KEYS.contains(&name.as_str()));
        if before == after {
            return Ok(reading.clone());
        }
        *self.mirrored.borrow_mut() = Some((before, after));
        Ok(next)
    }
}

fn folded(tags: &[String]) -> HashSet<String> {
    tags.iter().map(|tag| tag.to_lowercase()).collect()
}

/// `tags` in the block, none when empty (`composeJournalEntry` writes `tags` only when there
/// are some).
fn set_tags(map: &mut YamlMap, tags: &[String]) {
    if tags.is_empty() {
        map.remove("tags");
    } else {
        let items = tags.iter().cloned().map(YamlValue::String).collect();
        map.insert("tags".to_owned(), YamlValue::seq(items));
    }
}

/// `parsed` with `body`, and its `date` set in place as the write-back sets it on a body write.
fn body_with_date(
    mut parsed: ParsedMarkdownNote,
    read: &str,
    date: &str,
    body: &str,
) -> Result<String, NotesError> {
    match dated_block(&parsed, read, date) {
        Dated::Says => {}
        Dated::Set(block) => parsed.raw_frontmatter_block = Some(block),
        Dated::NotInPlace(why) => tracing::warn!(
            scope = SCOPE,
            date,
            "a journal day's file is saved without the day's date: {why}"
        ),
    }
    Ok(serialize_parsed_markdown_note(&parsed, body, false)?)
}

/// What the user is told when the seam keeps the file.
fn kept_reason(kept: &Kept) -> &'static str {
    match kept {
        Kept::NoRow | Kept::NoFile | Kept::NotMarkdown | Kept::NoBody => {
            "the day's file is not there; try again"
        }
        Kept::NotRead | Kept::FileChanged | Kept::FileAhead => {
            "the day's file changed outside the app; try again once it is read"
        }
        Kept::BodyAhead => "the day holds an edit its file does not have yet; try again",
        Kept::BodyNotPulled => "the day's text has not arrived from sync",
        Kept::AppWriting => {
            "MemryNote has not finished writing this day; open MemryNote, then run this command again"
        }
        Kept::NotRepresentable => "the file would not hold all of the day",
        Kept::FrontmatterUnreadable | Kept::FrontmatterBroken => {
            "the day's frontmatter does not parse"
        }
        Kept::Locked => "the day is locked",
        Kept::Excluded => "the day is in an excluded folder",
    }
}
