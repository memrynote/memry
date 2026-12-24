//! Which journal day a vault file is (desktop Step 13m, #3530): the journal half of
//! [`super::identity`]. The tier asks here about a file no row names whose path names a day:
//! it is under the vault's journal folder and its name parses in the journal date format
//! (Electron's `isJournalEntry`, `database/queries/notes/journal-queries.ts`). The path rules
//! are the shell's; nothing here reads or writes a file or a row.
//!
//! A day has one id on every device, `j<YYYY-MM-DD>` (chapter 01 §1.9.1), so a day file never
//! gets a note id, and never a second day id. As for a note, a file gets its day only on
//! evidence; otherwise the answer is [`Adopted::Deferred`], and the next open asks again:
//!
//! - a live note no row names with the file's folder and title claims the file, as Electron
//!   keeps a claimed id (`vault/watcher.ts`): the file is that note when its body is empty or
//!   already the file's text, and defers otherwise, as [`super::identity::adopt`] decides. The
//!   claim is decided in the same transaction as the day, so a pull that removes or adds the
//!   note meanwhile never gives the file a second id, nor a note id for a day;
//! - an entry for the day that no row names is the file's when its body is empty or already
//!   the file's text: a day pulled before its file was written, or one a crash left between
//!   its create and its row. One whose body says something else, is owed a pull, or is not one
//!   this build writes out whole defers, as a note does. A deleted entry is revived on the same
//!   evidence: a deleted day whose file comes back is the day again, as a deleted note whose
//!   file comes back is a note again; its document still holds the body it was deleted with,
//!   and a revive over another text would show that body, not the file's;
//! - an entry a row names is another file's day (a file a format rename could not move), and a
//!   day held by a foreign id (§1.9.1, the day-merge drain's to settle) is not decided here:
//!   both defer;
//! - otherwise the day is created, with the file's dates. Beside an Electron database the core
//!   did not import, nothing is created or revived ([`Deferral::ElectronNotImported`]): the
//!   import brings Electron's days, as it brings its notes.
//!
//! A date the record cannot hold (`2025-02-31`, which Electron's file names allow) defers.
//!
//! A new or revived day takes the file's frontmatter `tags`, `aliases` and property values onto
//! its record in the write that makes it, so a new day keeps its file's dates (#3547), as
//! Electron seeds a found day's document with its tags (`declaredTags`,
//! `vault/ingest-backfill.ts`) and caches the rest with the file's times (`syncNoteToCache`).
//! A body `#tag` is not one: the record's tags are the ones the file declares. A day the file
//! was already (`Existing`) keeps its record's tags, and takes its names and values from the
//! caller, as a matched note does.
//!
//! Notes and days share one body feed (chapter 07 §7.1): [`body_owner`] is how the feed and the
//! write-back tell a note's body from a day's. A day's kept versions are titled by its date;
//! Electron titles them by the file name, which differs for a format like `YYYY-MM-DD dddd`.

use rusqlite::{Connection, OptionalExtension as _, params};
use serde_json::{Map, Value};

use super::identity::{
    Adopted, Deferral, Evidence, body_says, claimed, mints_beside_electron, unfiled_notes,
};
use super::{failed, iso};
use crate::api::errors::StorageError;
use crate::crdt::errors::CrdtError;
use crate::domain::journal_ops::metadata;
use crate::domain::{journal, note_files};
use crate::markdown::convert::EmbedResolver;
use crate::markdown::convert::api::Converter;
use crate::storage::nested_tx;

const UNDECIDED: Adopted = Adopted::Deferred(Deferral::Undecided);

/// What a file under the journal folder says about the day it is.
#[derive(Debug, Clone, Copy)]
pub struct FileDay<'a> {
    /// Vault-relative, `/`-separated.
    pub path: &'a str,
    /// The day the path names, `YYYY-MM-DD`.
    pub date: &'a str,
    /// The file name without `.md`, the title a note at this path has.
    pub title: &'a str,
    /// The folder the file is in, `None` at the vault root.
    pub folder_path: Option<&'a str>,
    /// The file's markdown below its frontmatter block.
    pub body: &'a str,
    /// The frontmatter's `tags` (`extractTags`): a new or revived day takes them.
    pub tags: &'a [String],
    /// The frontmatter's property values as a record stores them: a new or revived day takes
    /// those it lacks, and they become its baseline; `None` when the frontmatter does not read
    /// as a map.
    pub properties: Option<&'a Map<String, Value>>,
    /// The frontmatter's `aliases`: a new or revived day takes them; `None` without the key.
    pub aliases: Option<&'a [String]>,
    /// When the file was created, for a new entry's `createdAt`.
    pub created_ms: i64,
    /// When the file was last modified, for a new entry's `modifiedAt`.
    pub modified_ms: i64,
    /// `<vault>/.memry/data.db` of Electron is beside the core's database.
    pub electron_db_beside: bool,
}

/// Whether an entry for `date` is there, live or deleted: [`adopt_day`] then needs a converter
/// to read its body with.
pub fn has_day_entry(conn: &Connection, date: &str) -> Result<bool, StorageError> {
    Ok(journal::valid_date(date).is_ok() && journal::entry_for(conn, date)?.is_some())
}

/// The record of a file no row names whose path names a day: the note that claims it, or the
/// day. One transaction, so a second file naming the same day, asked right after, sees the
/// entry this one created. `converter` reads the body of a claiming note or of an entry
/// already there; without one either defers. `embeds` must not read this database.
pub fn adopt_day(
    conn: &Connection,
    converter: Option<&Converter>,
    embeds: Option<&dyn EmbedResolver>,
    file: &FileDay<'_>,
    device_id: &str,
    now_ms: i64,
) -> Result<Adopted, CrdtError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let claimants = unfiled_notes(&tx, file.title, file.folder_path)?;
    if !claimants.is_empty() {
        let text = (file.path, file.body);
        return claimed(&tx, converter, embeds, text, claimants, device_id);
    }
    let Ok(date) = journal::valid_date(file.date) else {
        return Ok(UNDECIDED);
    };
    let id = journal::document_id_for(date)?;
    let text = (file.path, file.body);
    match day_entry(&tx, converter, embeds, date, &id, text, device_id)? {
        DayEntry::Taken => return Ok(UNDECIDED),
        DayEntry::Existing => return Ok(Adopted::Existing(id)),
        DayEntry::Free => {}
    }
    if file.electron_db_beside && !mints_beside_electron(&tx)? {
        return Ok(Adopted::Deferred(Deferral::ElectronNotImported));
    }
    // A date no record can carry (a corrupt far-future time) is the creation's, as for a note.
    let carried = |ms: i64| if iso(ms).is_ok() { ms } else { now_ms };
    let dates = (carried(file.created_ms), carried(file.modified_ms));
    let opened = journal::open_day_dated_in(&tx, date, device_id, now_ms, dates)?;
    metadata::found_day_in(&tx, &opened, file, device_id, now_ms)?;
    tx.commit().map_err(failed)?;
    Ok(Adopted::Created(opened.id))
}

/// What the entry of the day `date` (id `id`) says of a file at its path, `text` its path and
/// its markdown below the frontmatter: the rule [`adopt_day`] decides by, and
/// [`super::removal::crossed`] before it deletes a note whose file crossed there.
pub(super) enum DayEntry {
    /// No entry, or a deleted one the file revives: the file may be a new or revived day.
    Free,
    /// A live entry no row names that the file already is.
    Existing,
    /// Held by another id or another file, or one whose body is not the file's text (or
    /// cannot be read without `converter`): the file is put off.
    Taken,
}

pub(super) fn day_entry(
    conn: &Connection,
    converter: Option<&Converter>,
    embeds: Option<&dyn EmbedResolver>,
    date: &str,
    id: &str,
    text: (&str, &str),
    device_id: &str,
) -> Result<DayEntry, CrdtError> {
    let deleted = match journal::entry_for(conn, date)? {
        None => return Ok(DayEntry::Free),
        Some((held, _)) if held != id => return Ok(DayEntry::Taken),
        Some((_, deleted)) => deleted,
    };
    if note_files::by_id(conn, id)?.is_some() {
        return Ok(DayEntry::Taken);
    }
    let Some(converter) = converter else {
        return Ok(DayEntry::Taken);
    };
    let evidence = body_says(
        conn,
        converter,
        embeds,
        journal::ITEM_TYPE,
        id,
        text,
        device_id,
    )?;
    Ok(match evidence {
        Evidence::Same if deleted => DayEntry::Free,
        Evidence::Same => DayEntry::Existing,
        _ => DayEntry::Taken,
    })
}

/// The day the vault file of the record `id` is, the date its frontmatter carries: the live
/// journal day's date. `None` for a note, no live record, or a day owed a move of its file
/// ([`super::identity::owe_place`]): the record no longer says which day, or whether a day, the
/// moved file is. The write-back's date and the index's day both read it.
pub fn file_date(conn: &Connection, id: &str) -> Result<Option<String>, StorageError> {
    conn.prepare_cached(
        "SELECT date FROM journal_entries
          WHERE id = ?1 AND deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM note_place_owed WHERE note_id = ?1)",
    )
    .and_then(|mut statement| {
        statement
            .query_row(params![id], |row| row.get(0))
            .optional()
    })
    .map_err(failed)
}

/// The live record a body belongs to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BodyOwner {
    /// `note` or `journal`: the item type its body's outbox rows are queued under.
    pub item_type: &'static str,
    /// A note's title, or a day's date: the title a kept version of its file carries.
    pub title: String,
}

/// The live note or journal day whose body is the document `id`; `None` for neither.
pub fn body_owner(conn: &Connection, id: &str) -> Result<Option<BodyOwner>, StorageError> {
    conn.query_row(
        "SELECT 1, title FROM notes WHERE id = ?1 AND deleted_at IS NULL
         UNION ALL
         SELECT 0, date FROM journal_entries WHERE id = ?1 AND deleted_at IS NULL
         LIMIT 1",
        params![id],
        |row| {
            Ok(BodyOwner {
                item_type: if row.get(0)? {
                    super::ITEM_TYPE
                } else {
                    journal::ITEM_TYPE
                },
                title: row.get(1)?,
            })
        },
    )
    .optional()
    .map_err(failed)
}
