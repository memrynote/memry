//! The desktop's tag reads: Electron's `getAllTagsWithCounts` (`database/queries/tags.ts`) and
//! `findNotesWithTagInfo` (`database/queries/notes/tag-queries.ts`).
//!
//! Electron reads a note's tags from its index of the file: the frontmatter `tags:` and the
//! body's `#tags`. Here they sit in three places, and a note carries them by tag fold (§13.7.7),
//! in the order the note reads give it (`notes::read` on desktop):
//! - the record's `tags` (`note_tags`), which the app writes together with the file's header;
//! - the body's `#tags` (`note_body_tags`), parsed from the document;
//! - the file's header tags as the note index last measured them (`note_stats` in `index.db`,
//!   [`FileTags`]), the only place a file the open adopted carries them: the identity gives its
//!   record none.
//!
//! A journal day's record owns its tags (#3931): the day file's `tags:` are the author's text,
//! which an outside edit brings into the record (`notes::file_tags`), so a day carries its
//! record's tags and its body's, never its header's.
//!
//! For a note, when the index measured the bytes on disk now (its row's hash is the file's,
//! `note_file_hashes`), the file's header tags stand for the header and the record's are left
//! out: an edit outside the app reaches the record only once the vault tier fed it
//! (`notes::file_tags`, #3825), and a tag removed there must not count meanwhile. Until the
//! index catches up with a change, the record's tags, the body's and the header's last measure
//! are joined, since an app edit writes the record first.
//!
//! Only a note or journal day with a file row is counted or listed, as Electron's index holds
//! files only and the note list lists only those. A task counts with its own tags. Each item
//! counts once per tag, whatever spellings it carries.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use rusqlite::{Connection, params_from_iter};

use crate::api::errors::StorageError;
use crate::domain::journal_ops::links::id_list;
use crate::domain::note_list::NoteSort;
use crate::domain::note_stats::{self, FileTags};
use crate::domain::notes::failed;
use crate::domain::tag_admin::{self, default_color};
use crate::domain::tags::{fold, tag_key};

/// One row of the tag list (`TagWithCount`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TagCount {
    pub name: String,
    pub count: u32,
    pub color: String,
    pub icon: Option<String>,
    pub category_id: Option<String>,
    pub sort_order: i64,
}

/// A note or journal day carrying a tag, as a tag view lists it (`TagNoteItem`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaggedNote {
    pub id: String,
    pub path: String,
    /// A journal day's is its date, as Electron's index titles a day's file.
    pub title: String,
    pub emoji: Option<String>,
    pub icon_color: Option<String>,
    pub created_at: Option<i64>,
    pub modified_at: Option<i64>,
    pub tags: Vec<String>,
    pub word_count: u32,
    /// When this device applied the record payload that pinned the tag (`note_tags.pinned_at`,
    /// kept through later payloads that still pin it); `None` when the record does not pin it.
    pub pinned_at: Option<i64>,
}

/// A note with when its record pinned each of its tags, by position.
type WithPins = (TaggedNote, Vec<Option<i64>>);

/// A filed note while its tags are gathered.
struct Gathered {
    note: TaggedNote,
    /// The index's row measured the bytes on disk now.
    current: bool,
    /// A journal day, whose record owns its tags.
    day: bool,
    /// The record's tags in its order, with when each was pinned.
    record: Vec<(String, Option<i64>)>,
    body: Vec<String>,
}

impl Gathered {
    /// The note with one spelling per tag, and the pin of each: a day's record tags then its
    /// body's; a note's file header tags then the body's when the index is current, else the
    /// record's, the body's and the header's.
    fn into_tagged(self, header: &[String]) -> WithPins {
        let Self {
            mut note,
            current,
            day,
            record,
            body,
        } = self;
        let header = header.iter().map(String::as_str);
        let body = body.iter().map(String::as_str);
        let kept = record.iter().map(|(tag, _)| tag.as_str());
        let ordered: Vec<&str> = match (day, current) {
            (true, _) => kept.chain(body).collect(),
            (false, true) => header.chain(body).collect(),
            (false, false) => kept.chain(body).chain(header).collect(),
        };
        let mut seen = HashSet::with_capacity(ordered.len());
        let mut pin_by_fold: HashMap<String, Option<i64>> = HashMap::with_capacity(record.len());
        for (kept, pinned_at) in &record {
            pin_by_fold.entry(fold(kept)).or_insert(*pinned_at);
        }
        let mut pins = Vec::with_capacity(ordered.len());
        for tag in ordered {
            let key = fold(tag);
            if !seen.insert(key.clone()) {
                continue;
            }
            note.tags.push(tag.to_owned());
            pins.push(pin_by_fold.get(&key).copied().flatten());
        }
        (note, pins)
    }
}

/// The live notes and journal days that have a file row, by id, each with its tags and when
/// its record pinned each of them (by position); `only` those whose id is in that JSON array,
/// each read by its key.
fn filed(
    data: &Connection,
    files: &HashMap<String, FileTags>,
    only: Option<&str>,
) -> Result<Vec<WithPins>, StorageError> {
    Ok(filed_read(data, files, only)?
        .into_iter()
        .map(|(note, _)| note)
        .collect())
}

/// [`filed`], each note with whether its tags are the ones on disk now: a day's, which its
/// record owns, or a note's whose bytes the index measured.
fn filed_read(
    data: &Connection,
    files: &HashMap<String, FileTags>,
    only: Option<&str>,
) -> Result<Vec<(WithPins, bool)>, StorageError> {
    let args: Vec<&str> = only.into_iter().collect();
    let (one_file, one_row, one_body) = match only {
        Some(_) => (
            " AND f.note_id IN (SELECT value FROM json_each(?1))",
            " AND note_id IN (SELECT value FROM json_each(?1))",
            " WHERE note_id IN (SELECT value FROM json_each(?1))",
        ),
        None => ("", "", ""),
    };
    let mut statement = data
        .prepare_cached(&format!(
            "SELECT f.note_id, f.path, COALESCE(n.title, j.date), n.emoji, ic.icon_color,
                    COALESCE(n.created_at, j.created_at), COALESCE(n.modified_at, j.modified_at),
                    h.file_hash, j.id IS NOT NULL
               FROM note_files f
               LEFT JOIN notes n ON n.id = f.note_id AND n.deleted_at IS NULL
               LEFT JOIN item_icon_colors ic ON ic.item_type = 'note' AND ic.item_id = n.id
               LEFT JOIN journal_entries j ON j.id = f.note_id AND j.deleted_at IS NULL
               LEFT JOIN note_file_hashes h ON h.note_id = f.note_id
              WHERE (n.id IS NOT NULL OR j.id IS NOT NULL){one_file}"
        ))
        .map_err(failed)?;
    let rows = statement
        .query_map(params_from_iter(&args), |row| {
            let note = TaggedNote {
                id: row.get(0)?,
                path: row.get(1)?,
                title: row.get(2)?,
                emoji: row.get(3)?,
                icon_color: row.get(4)?,
                created_at: row.get(5)?,
                modified_at: row.get(6)?,
                tags: Vec::new(),
                word_count: 0,
                pinned_at: None,
            };
            Ok((
                note,
                row.get::<_, Option<String>>(7)?,
                row.get::<_, bool>(8)?,
            ))
        })
        .map_err(failed)?;
    let mut gathered = BTreeMap::new();
    for row in rows {
        let (mut note, on_disk, day) = row.map_err(failed)?;
        let file = files.get(&note.id);
        note.word_count = file.map_or(0, |file| file.word_count);
        let measured = file.and_then(|file| file.file_hash.as_deref());
        let current = measured.is_some() && measured == on_disk.as_deref();
        let entry = Gathered {
            note,
            current,
            day,
            record: Vec::new(),
            body: Vec::new(),
        };
        gathered.insert(entry.note.id.clone(), entry);
    }
    let mut statement = data
        .prepare_cached(&format!(
            "SELECT note_id, tag, pinned_at FROM note_tags WHERE deleted_at IS NULL{one_row}
              ORDER BY note_id, position"
        ))
        .map_err(failed)?;
    let rows = statement
        .query_map(params_from_iter(&args), |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })
        .map_err(failed)?;
    for row in rows {
        let (id, tag, pinned_at): (String, String, Option<i64>) = row.map_err(failed)?;
        if let Some(entry) = gathered.get_mut(&id) {
            entry.record.push((tag, pinned_at));
        }
    }
    let mut statement = data
        .prepare_cached(&format!(
            "SELECT note_id, tag FROM note_body_tags{one_body} ORDER BY note_id, rowid"
        ))
        .map_err(failed)?;
    let rows = statement
        .query_map(params_from_iter(&args), |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .map_err(failed)?;
    for row in rows {
        let (id, tag): (String, String) = row.map_err(failed)?;
        if let Some(entry) = gathered.get_mut(&id) {
            entry.body.push(tag);
        }
    }
    Ok(gathered
        .into_iter()
        .map(|(id, entry)| {
            let header = files.get(&id).map_or(&[][..], |file| &file.header_tags);
            let settled = entry.day || entry.current;
            (entry.into_tagged(header), settled)
        })
        .collect())
}

/// The tags of the filed note or journal day `id` by the rule the list counts them by, `None`
/// when it has no live record or no file row. `file` is what is known of its file: the note's
/// own read passes the header it just took from the bytes, with the hash of the bytes the
/// index last measured.
pub fn of_note(
    data: &Connection,
    id: &str,
    file: FileTags,
) -> Result<Option<Vec<String>>, StorageError> {
    let files = HashMap::from([(id.to_owned(), file)]);
    let mut filed = filed(data, &files, Some(&id_list(std::iter::once(id))?))?;
    Ok(filed.pop().map(|(note, _)| note.tags))
}

/// The tags of each filed note or journal day among `ids`, by id, as [`of_note`] lists them
/// with the header the index last measured. Every row is read by its key, in a fixed number
/// of statements whatever the number of ids or the size of the vault; an id with no live
/// record or no file row is left out.
pub fn of_notes<'a>(
    data: &Connection,
    index: &Connection,
    ids: impl Iterator<Item = &'a str>,
) -> Result<HashMap<String, Vec<String>>, StorageError> {
    let ids = id_list(ids)?;
    let files = note_stats::file_tags_of(index, &ids)?;
    Ok(filed(data, &files, Some(&ids))?
        .into_iter()
        .map(|(note, _)| (note.id, note.tags))
        .collect())
}

/// Every filed note and journal day with its tags, as a tag's notes list them.
pub fn filed_notes(
    data: &Connection,
    files: &HashMap<String, FileTags>,
) -> Result<Vec<TaggedNote>, StorageError> {
    Ok(filed(data, files, None)?
        .into_iter()
        .map(|(note, _)| note)
        .collect())
}

/// [`filed_notes`] restricted to the ids in the JSON array `ids`, each read by
/// its key.
pub fn filed_notes_of(
    data: &Connection,
    files: &HashMap<String, FileTags>,
    ids: &str,
) -> Result<Vec<TaggedNote>, StorageError> {
    Ok(filed(data, files, Some(ids))?
        .into_iter()
        .map(|(note, _)| note)
        .collect())
}

/// Every tag a filed journal day, or a note whose bytes on disk the index measured, carries, one
/// spelling per tag, each file's as [`of_note`] lists them; `only` the files with those ids. The
/// files go in Electron's open walk order as far as it has one: `findVaultFiles` takes each
/// folder's entries in the order `readdir` returns them, which no platform promises, and here
/// they go by name, a folder's notes where its name sorts. A note whose file changed since is
/// left to the pass that measures it, as Electron takes a file's tags when it reads it: the
/// header last measured may hold a tag a rename or a delete just took out of the file.
pub fn used(
    data: &Connection,
    files: &HashMap<String, FileTags>,
    only: Option<&[String]>,
) -> Result<Vec<String>, StorageError> {
    let read = match only {
        None => filed_read(data, files, None)?,
        Some(ids) => filed_read(data, files, Some(&id_list(ids.iter().map(String::as_str))?))?,
    };
    let mut notes: Vec<TaggedNote> = read
        .into_iter()
        .filter(|(_, settled)| *settled)
        .map(|((note, _), _)| note)
        .collect();
    notes.sort_by(|a, b| a.path.split('/').cmp(b.path.split('/')));
    let mut seen = BTreeSet::new();
    Ok(notes
        .into_iter()
        .flat_map(|note| note.tags)
        .filter(|tag| seen.insert(tag_key(tag)))
        .collect())
}

/// Each live task's tags, one spelling per tag.
fn task_tags(data: &Connection) -> Result<Vec<Vec<String>>, StorageError> {
    let has_corrupt: bool = data
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM sync_items WHERE corrupt_at IS NOT NULL)")
        .and_then(|mut s| s.query_row([], |row| row.get(0)))
        .map_err(failed)?;
    if !has_corrupt && !crate::storage::tag_folds::has_owed(data)? {
        let mut statement = data
            .prepare_cached(
                "SELECT tt.task_id, tt.tag, tt.tag_folded
                   FROM task_tags tt
                  WHERE tt.sync_live = 1",
            )
            .map_err(failed)?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(failed)?;
        let mut by_task: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
        for row in rows {
            let (id, tag, folded) = row.map_err(failed)?;
            let tags = by_task.entry(id).or_default();
            if !tags.iter().any(|(_, kept)| *kept == folded) {
                tags.push((tag, folded));
            }
        }
        return Ok(by_task
            .into_values()
            .map(|list| list.into_iter().map(|(tag, _)| tag).collect())
            .collect());
    }
    let mut statement = data
        .prepare(
            "SELECT s.item_id, t.value FROM sync_items s, json_each(s.payload, '$.tags') t
              WHERE s.item_type = 'task' AND s.deleted_at IS NULL AND s.payload IS NOT NULL
                AND json_valid(s.payload) AND json_type(s.payload, '$.tags') = 'array'
                AND t.type = 'text'",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(failed)?;
    let mut by_task: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for row in rows {
        let (id, tag): (String, String) = row.map_err(failed)?;
        let tags = by_task.entry(id).or_default();
        if !tags.iter().any(|kept| fold(kept) == fold(&tag)) {
            tags.push(tag);
        }
    }
    Ok(by_task.into_values().collect())
}

/// One tag's count, and the smallest spelling a note gives it, else a task (`min(tag)` of
/// Electron's two group-bys).
#[derive(Default)]
struct Tally {
    count: u32,
    note_name: Option<String>,
    task_name: Option<String>,
}

fn smallest(kept: &mut Option<String>, name: &str) {
    if kept.as_deref().is_none_or(|kept| name < kept) {
        *kept = Some(name.to_owned());
    }
}

/// Every tag in use, by count, then every tag nobody uses that someone made or styled
/// (`isAuthored`) at 0, by name. A tag no definition names takes the default colour of its name
/// (`defaultTagColorName`); Electron mints a definition on this read instead, coloured by how
/// many definitions the device holds, and collects the unauthored ones nobody uses. Here a read
/// writes nothing: those are only left out.
pub fn counts(
    data: &Connection,
    files: &HashMap<String, FileTags>,
) -> Result<Vec<TagCount>, StorageError> {
    let mut tallies: BTreeMap<String, Tally> = BTreeMap::new();
    for (note, _) in &filed(data, files, None)? {
        for tag in &note.tags {
            let tally = tallies.entry(tag_key(tag)).or_default();
            tally.count += 1;
            smallest(&mut tally.note_name, tag);
        }
    }
    for tags in task_tags(data)? {
        for tag in &tags {
            let tally = tallies.entry(tag_key(tag)).or_default();
            tally.count += 1;
            smallest(&mut tally.task_name, tag);
        }
    }
    let mut definitions = tag_admin::definitions(data)?;
    let mut used: Vec<TagCount> = Vec::new();
    for (key, tally) in tallies {
        let name = tally.note_name.or(tally.task_name).unwrap_or_default();
        let name = name.trim().to_owned();
        let definition = definitions.remove(&key);
        used.push(TagCount {
            color: definition
                .as_ref()
                .map_or_else(|| default_color(&name).to_owned(), |d| d.color.clone()),
            icon: definition.as_ref().and_then(|d| d.icon.clone()),
            category_id: definition.as_ref().and_then(|d| d.category_id.clone()),
            sort_order: definition.as_ref().map_or(0, |d| d.sort_order),
            count: tally.count,
            name,
        });
    }
    // Stable on the fold order the map gave: ties read alike on every open.
    used.sort_by_key(|tag| std::cmp::Reverse(tag.count));
    let mut made: Vec<TagCount> = definitions
        .into_values()
        .filter(|definition| definition.authored)
        .map(|definition| TagCount {
            name: definition.id,
            count: 0,
            color: definition.color,
            icon: definition.icon,
            category_id: definition.category_id,
            sort_order: definition.sort_order,
        })
        .collect();
    made.sort_by(|a, b| {
        fold(&a.name)
            .cmp(&fold(&b.name))
            .then_with(|| a.name.cmp(&b.name))
    });
    used.extend(made);
    Ok(used)
}

/// Every tag the filed notes and journal days carry, with how many carry it, most carried first;
/// a fold's smallest spelling names it (Electron's `getAllTags`, `tag-queries.ts:133`, which
/// `journal:getAllTags` answers). Ties keep the fold order, so they read alike on every call.
pub fn note_counts(
    data: &Connection,
    files: &HashMap<String, FileTags>,
) -> Result<Vec<(String, u32)>, StorageError> {
    let mut tallies: BTreeMap<String, (Option<String>, u32)> = BTreeMap::new();
    for (note, _) in &filed(data, files, None)? {
        for tag in &note.tags {
            let (name, count) = tallies.entry(tag_key(tag)).or_default();
            *count += 1;
            smallest(name, tag);
        }
    }
    let mut counts: Vec<(String, u32)> = tallies
        .into_values()
        .map(|(name, count)| (name.unwrap_or_default(), count))
        .collect();
    counts.sort_by_key(|(_, count)| std::cmp::Reverse(*count));
    Ok(counts)
}

/// Every tag a filed note or journal day, a live task or a live capture carries, in UTF-16
/// order as JavaScript sorts strings (Electron's `search:get-all-tags`,
/// `search-handlers.ts:293`): the notes' as [`note_counts`] names them, each task's spellings,
/// and the captures' smallest spelling of each fold.
pub fn all_names(
    data: &Connection,
    files: &HashMap<String, FileTags>,
) -> Result<Vec<String>, StorageError> {
    let mut names: BTreeSet<String> = note_counts(data, files)?
        .into_iter()
        .map(|(name, _)| name)
        .collect();
    names.extend(task_tags(data)?.into_iter().flatten());
    names.extend(
        crate::domain::inbox::all_tags(data)?
            .into_iter()
            .map(|(name, _)| name),
    );
    let mut names: Vec<String> = names.into_iter().collect();
    names.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    Ok(names)
}

/// A tag's colour and its notes (`GetNotesByTagResponse`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TagNotes {
    /// The definition's, or the default of the tag's name.
    pub color: String,
    pub notes: Vec<TaggedNote>,
}

/// Whether `tag` is `wanted` (`tagIs`), or under it when `descendants` (`tagOrUnder`).
fn matches(tag: &str, wanted: &str, descendants: bool) -> bool {
    let key = fold(tag);
    key == wanted || (descendants && key.starts_with(&format!("{wanted}/")))
}

/// The notes and journal days carrying `tag` (or a `/` descendant of it), pinned first by
/// `pinned_at`, the rest by `sort` (`findNotesWithTagInfo`). A note's pin is the one its record
/// holds for its first matching tag.
pub fn tagged(
    data: &Connection,
    files: &HashMap<String, FileTags>,
    tag: &str,
    descendants: bool,
    sort: NoteSort,
    ascending: bool,
) -> Result<TagNotes, StorageError> {
    let wanted = fold(tag);
    let mut pinned = Vec::new();
    let mut rest = Vec::new();
    for (mut note, pins) in filed(data, files, None)? {
        let Some(at) = note
            .tags
            .iter()
            .position(|kept| matches(kept, &wanted, descendants))
        else {
            continue;
        };
        note.pinned_at = pins[at];
        if note.pinned_at.is_some() {
            pinned.push(note);
        } else {
            rest.push(note);
        }
    }
    pinned.sort_by_key(|note| note.pinned_at);
    rest.sort_by(|a, b| {
        let order = match sort {
            NoteSort::Title => a.title.to_lowercase().cmp(&b.title.to_lowercase()),
            NoteSort::Created => a.created_at.unwrap_or(0).cmp(&b.created_at.unwrap_or(0)),
            NoteSort::Modified => a.modified_at.unwrap_or(0).cmp(&b.modified_at.unwrap_or(0)),
        };
        if ascending { order } else { order.reverse() }
    });
    pinned.extend(rest);
    let color = tag_admin::definitions(data)?
        .remove(&tag_key(tag))
        .map_or_else(|| default_color(tag).to_owned(), |d| d.color);
    Ok(TagNotes {
        color,
        notes: pinned,
    })
}
