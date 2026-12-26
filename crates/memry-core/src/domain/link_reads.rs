//! The link reads of desktop's note surface (#3530 13i): the notes linking to a note, and
//! the note a title or a wiki-link target names, with the path of its file.
//!
//! Desktop's `getNoteLinks` (`notes-queries.ts`) and `resolveLinkTargets`
//! (`wiki-target-resolver.ts`) are the reference. They read the index's `note_links` and
//! the names [`WikiNames`] holds; each answer costs a fixed number of statements whatever
//! the size of the vault or the number of links, so a note with many backlinks opens as
//! fast as one with none.

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, params, params_from_iter};

use crate::api::errors::StorageError;
use crate::domain::journal::valid_date;
use crate::domain::journal_ops::links::{Source, id_list, live_items};
use crate::domain::notes::failed;
use crate::domain::notes::link_rewrite::LinkNames;
use crate::domain::notes::names::name_key;
use crate::domain::unlinked_mentions::{fts_query, target_names};
use crate::domain::wiki_target::{self, MatchedBy, WikiMatch, WikiNames};

/// One note or journal day whose body links to the target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IncomingLink {
    pub source_id: String,
    /// The note's title, or the journal's date.
    pub source_title: String,
    /// `note` or `journal`.
    pub source_kind: String,
    /// The journal's date, `None` for a note source.
    pub source_date: Option<String>,
    /// The vault path of the source's file, `None` when no file row names it (a note or day
    /// whose file the vault tier has not recorded).
    pub source_path: Option<String>,
    /// The relation property that names the target, `None` for a link in the source's body
    /// (Electron's `via: { kind: 'property' }`).
    pub via_property: Option<String>,
}

/// The target's name and every link to it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Incoming {
    /// The target's title (a day's date, also for a day not written yet), `None` when it is
    /// not live.
    pub target_title: Option<String>,
    pub sources: Vec<IncomingLink>,
}

/// Every live note or journal day whose links resolved to `target_id`, once per source,
/// by source title and then id, and the target's own title, read in the same statement.
/// `getIncomingLinks` matches `target_id` only: a link the index resolved to another note of
/// the same name is that note's backlink. A self link and a tombstoned source are left out;
/// so is a second link from the same source, which Electron lists as a second card.
///
/// A journal day, asked about by its `j<date>` id whether or not it is written, also lists
/// the notes whose relation properties name its date, each after the links, once per property
/// (`getIncomingReferences`). A day not written yet lists the links left unresolved under its
/// date, unless the date names another note, and is titled by its date.
pub fn incoming(
    data: &Connection,
    index: &Connection,
    target_id: &str,
) -> Result<Incoming, StorageError> {
    let mut ids = linking_ids(index, target_id)?;
    let mut sources = live_items(data, ids.iter().map(String::as_str).chain([target_id]))?;
    let target = sources.get(target_id).map(Source::named);
    let journal_date = match &target {
        Some((_, _, date)) => date.clone(),
        None => target_id
            .strip_prefix('j')
            .filter(|date| valid_date(date).is_ok())
            .map(str::to_owned),
    };
    let Some(date) = journal_date else {
        return Ok(Incoming {
            target_title: target.map(|(title, _, _)| title),
            sources: named_sources(&sources, ids, target_id),
        });
    };
    let unwritten = target.is_none();
    if unwritten
        && WikiNames::load_for(data, [date.as_str()])?
            .resolve(&date)
            .is_none()
    {
        ids.extend(unresolved_ids(index, &date)?);
        ids.sort();
        ids.dedup();
    }
    let relations = relating(index, "journal", &date)?;
    let unread = ids
        .iter()
        .chain(relations.iter().map(|(id, _)| id))
        .filter(|id| !sources.contains_key(id.as_str()));
    let more = live_items(data, unread.map(String::as_str))?;
    sources.extend(more);
    let mut out = named_sources(&sources, ids, target_id);
    let mut via: Vec<IncomingLink> = relations
        .into_iter()
        .filter_map(|(id, property)| {
            let mut link = named_sources(&sources, vec![id], target_id).pop()?;
            link.via_property = Some(property);
            Some(link)
        })
        .collect();
    via.sort_by_cached_key(|link| {
        (
            link.source_title.to_lowercase(),
            link.source_id.clone(),
            link.via_property.clone(),
        )
    });
    out.extend(via);
    Ok(Incoming {
        target_title: Some(target.map_or(date, |(title, _, _)| title)),
        sources: out,
    })
}

/// The notes and property names whose relations name `target_type`/`target_id`
/// (`getIncomingPropertyRefs`), by note and name.
fn relating(
    index: &Connection,
    target_type: &str,
    target_id: &str,
) -> Result<Vec<(String, String)>, StorageError> {
    let mut statement = index
        .prepare(
            "SELECT source_id, name FROM property_refs \
             WHERE target_type = ?1 AND target_id = ?2 ORDER BY source_id, name",
        )
        .map_err(failed)?;
    statement
        .query_map(params![target_type, target_id], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

/// The notes and days whose links to `date` are left unresolved, by the date's `target_key`.
fn unresolved_ids(index: &Connection, date: &str) -> Result<Vec<String>, StorageError> {
    let mut statement = index
        .prepare(
            "SELECT DISTINCT source_id FROM note_links WHERE target_id IS NULL AND target_key = ?1",
        )
        .map_err(failed)?;
    statement
        .query_map(params![name_key(date)], |row| row.get::<_, String>(0))
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)
}

/// The notes and days whose links may name the note once called `from`, the note itself
/// included, by id (desktop `getInboundLinkSourceIds`): a link resolved to `target_id`, or one
/// left unresolved under the old title (its note half) or the old path, which a reindex after
/// the rename leaves it as.
pub fn rewrite_sources(
    index: &Connection,
    target_id: &str,
    from: &LinkNames,
) -> Result<Vec<String>, StorageError> {
    let title = match wiki_target::split(&from.title).0 {
        "" => from.title.as_str(),
        note => note,
    };
    let stem = from.path_stem();
    let paths = [stem.clone(), format!("{stem}.md")]
        .into_iter()
        .filter(|_| !stem.is_empty())
        .flat_map(|form| [format!("/{form}"), form]);
    let mut keys: Vec<String> = std::iter::once(title.to_owned())
        .chain(paths)
        .filter_map(|form| name_key(&form))
        .collect();
    keys.sort();
    keys.dedup();
    let marks = vec!["?"; keys.len()].join(", ");
    let mut statement = index
        .prepare(&format!(
            "SELECT DISTINCT source_id FROM note_links WHERE target_id = ?
              OR (target_id IS NULL AND target_key IN ({marks})) ORDER BY source_id"
        ))
        .map_err(failed)?;
    let args = std::iter::once(target_id.to_owned()).chain(keys);
    statement
        .query_map(params_from_iter(args), |row| row.get(0))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

/// The ids of the notes and days whose links resolved to `target_id`.
pub(crate) fn linking_ids(
    index: &Connection,
    target_id: &str,
) -> Result<Vec<String>, StorageError> {
    let mut statement = index
        .prepare("SELECT DISTINCT source_id FROM note_links WHERE target_id = ?1")
        .map_err(failed)?;
    statement
        .query_map(params![target_id], |row| row.get::<_, String>(0))
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)
}

/// `ids` that name a live item other than `target_id`, named, by title and then id.
fn named_sources(
    sources: &HashMap<String, Source>,
    ids: Vec<String>,
    target_id: &str,
) -> Vec<IncomingLink> {
    let mut out: Vec<IncomingLink> = ids
        .into_iter()
        .filter(|id| id != target_id)
        .filter_map(|source_id| {
            let source = sources.get(&source_id)?;
            let (source_title, source_kind, source_date) = source.named();
            Some(IncomingLink {
                source_path: source.path.clone(),
                source_id,
                source_title,
                source_kind: source_kind.to_owned(),
                source_date,
                via_property: None,
            })
        })
        .collect();
    out.sort_by_cached_key(|link| (link.source_title.to_lowercase(), link.source_id.clone()));
    out
}

/// The target's names and the notes and days that may mention one of them unlinked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MentionSources {
    /// The target's title (a day's date), which a linked mention spells.
    pub title: String,
    /// The title, then the aliases.
    pub names: Vec<String>,
    pub sources: Vec<IncomingLink>,
}

/// The live notes and days whose indexed text holds every word of one of the target's names
/// (`getUnlinkedMentions`'s candidates), less the target and every source that already
/// references it ([`referencing_ids`]). `None` when the target is not live. The caller
/// matches each candidate's markdown exactly (`mention_mask`). Sources sort as [`incoming`]'s
/// do: by title, then id.
pub fn mention_sources(
    data: &Connection,
    index: &Connection,
    target_id: &str,
) -> Result<Option<MentionSources>, StorageError> {
    let names = target_names(data, target_id)?;
    let Some(title) = names.first().cloned() else {
        return Ok(None);
    };
    let Some(query) = fts_query(&names) else {
        return Ok(Some(MentionSources {
            title,
            names,
            sources: Vec::new(),
        }));
    };
    // A day's title is its date, and its id `j<date>`.
    let date = target_id.strip_prefix('j').filter(|date| *date == title);
    let linked = referencing_ids(index, target_id, date)?;
    let mut statement = index
        .prepare("SELECT id FROM fts_notes WHERE fts_notes MATCH ?1")
        .map_err(failed)?;
    let ids = statement
        .query_map(params![query], |row| row.get::<_, String>(0))
        .map_err(failed)?
        .filter(|id| id.as_ref().is_ok_and(|id| !linked.contains(id)))
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    let sources = live_items(data, ids.iter().map(String::as_str))?;
    Ok(Some(MentionSources {
        title,
        names,
        sources: named_sources(&sources, ids, target_id),
    }))
}

/// The ids of the notes and days that reference `target_id` (desktop `getIncomingReferences`,
/// `link-queries.ts:70`): a link resolved to it, a relation property naming it (or naming
/// `date`, the day it is), or a portal showing it.
fn referencing_ids(
    index: &Connection,
    target_id: &str,
    date: Option<&str>,
) -> Result<HashSet<String>, StorageError> {
    let mut statement = index
        .prepare(
            "SELECT source_id FROM note_links WHERE target_id = ?1 \
             UNION SELECT source_id FROM property_refs WHERE target_type = 'note' AND target_id = ?1 \
             UNION SELECT source_id FROM property_refs WHERE target_type = 'journal' AND target_id = ?2 \
             UNION SELECT host_note_id FROM portal_refs WHERE source_note_id = ?1",
        )
        .map_err(failed)?;
    statement
        .query_map(params![target_id, date], |row| row.get::<_, String>(0))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

/// The note or journal day a title or wiki-link target names.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkTarget {
    pub id: String,
    /// The note's title, or the journal's date.
    pub title: String,
    /// The journal's date, `None` for a note.
    pub journal_date: Option<String>,
    /// The note's folder, `None` at the vault root and for a journal day.
    pub folder_path: Option<String>,
    /// The file row's type when the note has one, else the record's (`markdown` for a day).
    pub file_type: String,
    /// The vault path of the note's or day's file, `None` when no file row names it.
    pub path: Option<String>,
    pub matched_by: MatchedBy,
}

/// What each of `queries` names as a whole (`resolveLinkTargets`: no `#` heading split),
/// in order. One load of the names and one read of the matched notes for the whole batch.
pub fn resolve_titles(
    data: &Connection,
    queries: &[String],
) -> Result<Vec<Option<LinkTarget>>, StorageError> {
    if queries.is_empty() {
        return Ok(Vec::new());
    }
    let names = WikiNames::load_for(data, queries.iter().map(String::as_str))?;
    let found: Vec<Option<WikiMatch>> = queries.iter().map(|query| names.resolve(query)).collect();
    targets(data, found)
}

/// What a wiki-link target names, the split note half first and then the raw string, with
/// the heading to scroll to (`resolveWikiTarget`).
pub fn resolve_target(
    data: &Connection,
    target: &str,
) -> Result<Option<(LinkTarget, Option<String>)>, StorageError> {
    let Some((found, heading)) = WikiNames::load_for(data, [target])?.resolve_target(target) else {
        return Ok(None);
    };
    Ok(targets(data, vec![Some(found)])?
        .pop()
        .flatten()
        .map(|target| (target, heading)))
}

/// The matches as targets, read in one statement. A match whose note went between the two
/// reads is `None`.
fn targets(
    data: &Connection,
    found: Vec<Option<WikiMatch>>,
) -> Result<Vec<Option<LinkTarget>>, StorageError> {
    let notes = note_rows(
        data,
        found
            .iter()
            .flatten()
            .filter(|found| found.journal_date.is_none())
            .map(|found| found.id.as_str()),
    )?;
    let days = file_paths(
        data,
        found
            .iter()
            .flatten()
            .filter(|found| found.journal_date.is_some())
            .map(|found| found.id.as_str()),
    )?;
    Ok(found
        .into_iter()
        .map(|found| {
            let found = found?;
            if let Some(date) = found.journal_date {
                return Some(LinkTarget {
                    path: days.get(&found.id).cloned(),
                    id: found.id,
                    title: date.clone(),
                    journal_date: Some(date),
                    folder_path: None,
                    file_type: "markdown".to_owned(),
                    matched_by: found.matched_by,
                });
            }
            let row = notes.get(&found.id)?.clone();
            Some(LinkTarget {
                id: found.id,
                title: row.title,
                journal_date: None,
                folder_path: row.folder_path,
                file_type: row.file_type,
                path: row.path,
                matched_by: found.matched_by,
            })
        })
        .collect())
}

#[derive(Clone)]
struct NoteRow {
    title: String,
    folder_path: Option<String>,
    file_type: String,
    path: Option<String>,
}

/// The `note_files` path of each id among `ids` a row names, in one statement.
fn file_paths<'a>(
    data: &Connection,
    ids: impl Iterator<Item = &'a str>,
) -> Result<HashMap<String, String>, StorageError> {
    let ids = id_list(ids)?;
    let mut statement = data
        .prepare(
            "SELECT note_id, path FROM note_files \
             WHERE note_id IN (SELECT value FROM json_each(?1))",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![ids], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}

fn note_rows<'a>(
    data: &Connection,
    ids: impl Iterator<Item = &'a str>,
) -> Result<HashMap<String, NoteRow>, StorageError> {
    let ids = id_list(ids)?;
    let mut statement = data
        .prepare(
            "SELECT n.id, n.title, n.folder_path, COALESCE(f.file_type, n.file_type), f.path \
             FROM notes n LEFT JOIN note_files f ON f.note_id = n.id \
             WHERE n.deleted_at IS NULL AND n.id IN (SELECT value FROM json_each(?1))",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![ids], |row| {
            Ok((
                row.get::<_, String>(0)?,
                NoteRow {
                    title: row.get(1)?,
                    folder_path: row.get(2)?,
                    file_type: row.get(3)?,
                    path: row.get(4)?,
                },
            ))
        })
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}
