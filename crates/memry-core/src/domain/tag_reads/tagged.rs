//! Indexed candidate prefiltering and sorting for [`super::tagged`] and
//! [`super::tagged_indexed`].

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::domain::journal_ops::links::id_list;
use crate::domain::note_list::{NoteSort, ascii_prefix_bounds};
use crate::domain::note_stats::{self, FileTags};
use crate::domain::notes::failed;
use crate::domain::tag_admin::{self, default_color};
use crate::domain::tags::{fold, tag_key};
use crate::storage::tag_folds;

use super::{TaggedNote, WithPins, filed};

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
    key == wanted
        || (descendants
            && key
                .strip_prefix(wanted)
                .is_some_and(|rest| rest.starts_with('/')))
}

/// Candidate note and journal ids from `data.db`'s pre-folded `note_tag_index`
/// (`note_tags` + `note_body_tags`), using covering primary-key seeks.
fn candidate_note_ids_from_data(
    data: &Connection,
    wanted: &str,
    descendants: bool,
) -> Result<HashSet<String>, StorageError> {
    let mut ids = HashSet::new();
    if descendants {
        let (lo, hi) = ascii_prefix_bounds(wanted, b'/');
        let mut statement = data
            .prepare_cached(
                "SELECT note_id FROM note_tag_index WHERE tag_folded = ?1
                 UNION ALL
                 SELECT note_id FROM note_tag_index WHERE tag_folded >= ?2 AND tag_folded < ?3",
            )
            .map_err(failed)?;
        let rows = statement
            .query_map(params![wanted, lo, hi], |row| row.get::<_, String>(0))
            .map_err(failed)?;
        for row in rows {
            ids.insert(row.map_err(failed)?);
        }
    } else {
        let mut statement = data
            .prepare_cached("SELECT DISTINCT note_id FROM note_tag_index WHERE tag_folded = ?1")
            .map_err(failed)?;
        let rows = statement
            .query_map([wanted], |row| row.get::<_, String>(0))
            .map_err(failed)?;
        for row in rows {
            ids.insert(row.map_err(failed)?);
        }
    }
    Ok(ids)
}

/// Resolves the colour of `tag` via a primary-key lookup on `tag_definitions`
/// whenever every live definition is plain trimmed ASCII (so `COLLATE NOCASE`
/// matches [`tag_key`] uniquely), falling back to [`tag_admin::definitions`]
/// when any non-ASCII or whitespace-padded definition exists.
fn tag_color(data: &Connection, tag: &str) -> Result<String, StorageError> {
    let key = tag_key(tag);
    if key.is_ascii() {
        let has_non_plain: bool = data
            .prepare_cached(
                "SELECT EXISTS(
                    SELECT 1 FROM tag_definitions
                     WHERE deleted_at IS NULL
                       AND (length(name) <> octet_length(name)
                            OR trim(name, ' ' || char(9, 10, 11, 12, 13)) <> name)
                 )",
            )
            .and_then(|mut s| s.query_row([], |row| row.get(0)))
            .map_err(failed)?;
        if !has_non_plain {
            let color: Option<String> = data
                .prepare_cached(
                    "SELECT color FROM tag_definitions WHERE name = ?1 AND deleted_at IS NULL",
                )
                .and_then(|mut s| s.query_row([&key], |row| row.get(0)).optional())
                .map_err(failed)?;
            return Ok(color.unwrap_or_else(|| default_color(tag).to_owned()));
        }
    }
    Ok(tag_admin::definitions(data)?
        .remove(&key)
        .map_or_else(|| default_color(tag).to_owned(), |d| d.color))
}

fn tagged_from_filed(
    data: &Connection,
    rows: Vec<WithPins>,
    tag: &str,
    wanted: &str,
    descendants: bool,
    sort: NoteSort,
    ascending: bool,
) -> Result<TagNotes, StorageError> {
    let mut pinned = Vec::new();
    let mut rest = Vec::new();
    for (mut note, pins) in rows {
        let Some(at) = note
            .tags
            .iter()
            .position(|kept| matches(kept, wanted, descendants))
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
    let color = tag_color(data, tag)?;
    Ok(TagNotes {
        color,
        notes: pinned,
    })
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
    let rows = if tag_folds::has_owed(data)? {
        filed(data, files, None)?
    } else {
        let mut ids = candidate_note_ids_from_data(data, &wanted, descendants)?;
        for (id, file) in files {
            if !ids.contains(id)
                && file
                    .header_tags
                    .iter()
                    .any(|kept| matches(kept, &wanted, descendants))
            {
                ids.insert(id.clone());
            }
        }
        if ids.is_empty() {
            return Ok(TagNotes {
                color: tag_color(data, tag)?,
                notes: Vec::new(),
            });
        }
        let ids_json = id_list(ids.iter().map(String::as_str))?;
        filed(data, files, Some(&ids_json))?
    };
    tagged_from_filed(data, rows, tag, &wanted, descendants, sort, ascending)
}

/// [`tagged`] reading only candidate notes from `index.db` (`note_stats`) and
/// `data.db` (`note_files`/`notes`/`journal_entries`/`note_tags`/`note_body_tags`),
/// avoiding full-vault scans when `tag_folds_owed` is empty.
pub fn tagged_indexed(
    data: &Connection,
    index: &Connection,
    tag: &str,
    descendants: bool,
    sort: NoteSort,
    ascending: bool,
) -> Result<TagNotes, StorageError> {
    let wanted = fold(tag);
    if tag_folds::has_owed(data)? {
        let files = note_stats::file_tags(index)?;
        let rows = filed(data, &files, None)?;
        return tagged_from_filed(data, rows, tag, &wanted, descendants, sort, ascending);
    }
    let mut ids = candidate_note_ids_from_data(data, &wanted, descendants)?;
    ids.extend(note_stats::filed_tags::matching_header_note_ids_by_fold(
        index,
        &wanted,
        descendants,
    )?);
    if ids.is_empty() {
        return Ok(TagNotes {
            color: tag_color(data, tag)?,
            notes: Vec::new(),
        });
    }
    let ids_json = id_list(ids.iter().map(String::as_str))?;
    let files = note_stats::file_tags_of(index, &ids_json)?;
    let rows = filed(data, &files, Some(&ids_json))?;
    tagged_from_filed(data, rows, tag, &wanted, descendants, sort, ascending)
}
