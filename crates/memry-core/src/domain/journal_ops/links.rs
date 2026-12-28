//! Backlinks and outgoing links over notes **and** journal days (N800).
//!
//! Desktop titles a journal with its date (`journal-handler.ts`, `title:
//! entry.date`), so for link matching a day's title is its `YYYY-MM-DD` date:
//! `[[2026-04-16]]` links to that day, and a day that links somewhere is a
//! backlink source named by its date. The `j<date>` id form names the day too
//! ([`note_meta::resolve_wiki_target_kind`]).
//!
//! `note_links` lives in `index.db` and titles live in `data.db`; the two are
//! joined here in Rust because they are separate databases on purpose.

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::api::search::BacklinkOrder;
use crate::domain::note_meta;
use crate::domain::notes::failed;
use crate::domain::notes::names::name_key;
use crate::domain::task_filter::locale_compare;
use crate::domain::wiki_target::WikiNames;

/// One item linking to a note or a journal day.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct BacklinkRow {
    pub source_id: String,
    /// The note's title, or the journal's date.
    pub source_title: String,
    /// `note` or `journal`.
    pub source_kind: String,
    /// The journal's date, `None` for a note source.
    pub source_date: Option<String>,
    /// The title the link spells, which can lag a rename of the target.
    pub target_title: String,
    /// Always `false`: nothing projects property-sourced links yet.
    pub via_property: bool,
    /// The source's `modified_at`, else `created_at`, else 0 (epoch ms).
    pub stamp: i64,
}

/// One link a note or journal day makes.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct OutgoingLink {
    /// The title the link spells.
    pub target_title: String,
    /// `None` when the link is broken.
    pub target_id: Option<String>,
    /// `note`, `journal` or `missing`.
    pub target_kind: String,
    /// The journal's date when the target is a day.
    pub target_date: Option<String>,
}

/// What a target or source id names in `data.db`.
pub(crate) enum Item {
    Note { title: String, stamp: i64 },
    Journal { date: String, stamp: i64 },
}

/// Every live note or journal day linking to `target_id`, a note id or a
/// journal record id. Empty when the id names nothing live. A self-link and a
/// tombstoned source are left out.
///
/// A note target matches on `target_id` or its exact title (the existing
/// `Search::backlinks` rule). A day matches on `target_id` or on a title
/// spelling its date (`2026-04-16` or `j2026-04-16`) unless that link was
/// resolved to a live note of the same title, which wins resolution.
pub fn backlinks(
    data: &Connection,
    index: &Connection,
    target_id: &str,
    order: BacklinkOrder,
) -> Result<Vec<BacklinkRow>, StorageError> {
    let Some(target) = live_item(data, target_id)? else {
        return Ok(Vec::new());
    };
    let (title, id_form) = match &target {
        Item::Note { title, .. } => (title.clone(), title.clone()),
        Item::Journal { date, .. } => (date.clone(), format!("j{date}")),
    };

    let rows = link_rows_for_target(index, target_id, &title, &id_form)?;

    // Two batched reads whatever the number of rows (no read per row): the
    // sources, and which other link targets are live notes.
    let sources = live_items(data, rows.iter().map(|(source, _, _)| source.as_str()))?;
    let other_notes = match target {
        Item::Journal { .. } => live_note_ids(
            data,
            rows.iter()
                .filter_map(|(_, linked, _)| linked.as_deref())
                .filter(|id| *id != target_id),
        )?,
        Item::Note { .. } => HashSet::new(),
    };
    let mut out = Vec::new();
    for (source_id, linked_id, target_title) in rows {
        if source_id == target_id {
            continue;
        }
        if linked_id
            .as_deref()
            .is_some_and(|other| other_notes.contains(other))
        {
            continue;
        }
        let Some(source) = sources.get(&source_id) else {
            continue;
        };
        let (source_title, source_kind, source_date) = source.named();
        out.push(BacklinkRow {
            source_id,
            source_title,
            source_kind: source_kind.to_owned(),
            source_date,
            target_title,
            via_property: false,
            stamp: source.item.stamp(),
        });
    }
    sort(&mut out, order);
    Ok(out)
}

/// Indexed `UNION` over `note_links_target_id` and `note_links_target_key` for
/// [`backlinks`] (`Search::links_to`). Falls back to the legacy `OR` scan only
/// if a synthetic test table lacks `target_key`.
fn link_rows_for_target(
    index: &Connection,
    target_id: &str,
    title: &str,
    id_form: &str,
) -> Result<Vec<(String, Option<String>, String)>, StorageError> {
    let mut keys: Vec<String> = [title, id_form].into_iter().filter_map(name_key).collect();
    keys.sort();
    keys.dedup();
    let keys_json = serde_json::to_string(&keys).map_err(|error| StorageError::Failed {
        what: error.to_string(),
    })?;
    let indexed_sql = if keys.is_empty() {
        "SELECT source_id, target_id, target_title FROM note_links WHERE target_id = ?1"
    } else {
        "SELECT source_id, target_id, target_title FROM note_links WHERE target_id = ?1 \
         UNION \
         SELECT source_id, target_id, target_title FROM note_links \
         WHERE target_key IN (SELECT value FROM json_each(?2)) \
           AND (target_title = ?3 OR target_title = ?4)"
    };
    match index.prepare(indexed_sql) {
        Ok(mut stmt) => {
            if keys.is_empty() {
                stmt.query_map(params![target_id], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                })
                .map_err(failed)?
                .collect::<Result<_, _>>()
                .map_err(failed)
            } else {
                stmt.query_map(params![target_id, &keys_json, title, id_form], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                })
                .map_err(failed)?
                .collect::<Result<_, _>>()
                .map_err(failed)
            }
        }
        Err(err) if is_missing_target_key(&err) => {
            let mut stmt = index
                .prepare(
                    "SELECT source_id, target_id, target_title FROM note_links \
                     WHERE target_id = ?1 OR target_title = ?2 OR target_title = ?3",
                )
                .map_err(failed)?;
            stmt.query_map(params![target_id, title, id_form], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .map_err(failed)?
            .collect::<Result<_, _>>()
            .map_err(failed)
        }
        Err(err) => Err(failed(err)),
    }
}

/// Indexed `UNION` over `note_links_target_id` and `note_links_target_key` for
/// `Search::backlinks` (note-only backlinks including case-insensitive title
/// and vault path-form links).
pub(crate) fn note_backlink_sources(
    index: &Connection,
    note_id: &str,
    title: &str,
    path_keys: &[String],
) -> Result<Vec<(String, String)>, StorageError> {
    let mut target_keys: Vec<String> = std::iter::once(title)
        .chain(path_keys.iter().map(String::as_str))
        .filter_map(name_key)
        .collect();
    target_keys.sort();
    target_keys.dedup();
    let target_keys_json =
        serde_json::to_string(&target_keys).map_err(|error| StorageError::Failed {
            what: error.to_string(),
        })?;
    let path_keys_json =
        serde_json::to_string(path_keys).map_err(|error| StorageError::Failed {
            what: error.to_string(),
        })?;
    let indexed_sql = if target_keys.is_empty() {
        "SELECT source_id, target_title FROM note_links WHERE target_id = ?1"
    } else {
        "SELECT source_id, target_title FROM note_links WHERE target_id = ?1 \
         UNION \
         SELECT source_id, target_title FROM note_links \
         WHERE target_key IN (SELECT value FROM json_each(?2)) \
           AND (target_title = ?3 COLLATE NOCASE \
                OR lower(target_title) IN (SELECT value FROM json_each(?4)))"
    };
    match index.prepare(indexed_sql) {
        Ok(mut stmt) => {
            if target_keys.is_empty() {
                stmt.query_map(params![note_id], |row| Ok((row.get(0)?, row.get(1)?)))
                    .map_err(failed)?
                    .collect::<Result<_, _>>()
                    .map_err(failed)
            } else {
                stmt.query_map(
                    params![note_id, &target_keys_json, title, &path_keys_json],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .map_err(failed)?
                .collect::<Result<_, _>>()
                .map_err(failed)
            }
        }
        Err(err) if is_missing_target_key(&err) => {
            let mut stmt = index
                .prepare(
                    "SELECT source_id, target_title FROM note_links \
                     WHERE target_id = ?1 OR target_title = ?2 COLLATE NOCASE \
                       OR lower(target_title) IN (SELECT value FROM json_each(?3))",
                )
                .map_err(failed)?;
            stmt.query_map(params![note_id, title, &path_keys_json], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .map_err(failed)?
            .collect::<Result<_, _>>()
            .map_err(failed)
        }
        Err(err) => Err(failed(err)),
    }
}

fn is_missing_target_key(err: &rusqlite::Error) -> bool {
    err.to_string().contains("no such column: target_key")
}

/// Every link `source_id` (a note or journal day) makes, resolved now against
/// `data.db` rather than the index's stored `target_id`, so a target created
/// or renamed since the last reindex reads correctly. Ordered by the spelled
/// title in desktop's `localeCompare` order. Empty when the source is not live.
pub fn outgoing_links(
    data: &Connection,
    index: &Connection,
    source_id: &str,
) -> Result<Vec<OutgoingLink>, StorageError> {
    if live_item(data, source_id)?.is_none() {
        return Ok(Vec::new());
    }
    let mut statement = index
        .prepare(
            "SELECT target_title FROM note_links WHERE source_id = ?1 \
             ORDER BY target_title COLLATE NOCASE, target_title",
        )
        .map_err(failed)?;
    let mut titles = statement
        .query_map(params![source_id], |row| row.get::<_, String>(0))
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    // SQLite's NOCASE folds ASCII only; desktop sorts with `localeCompare`.
    // Stable, so the SQL order breaks a full tie.
    titles.sort_by(|a, b| locale_compare(a, b));

    let names = WikiNames::load_for(data, titles.iter().map(String::as_str))?;
    let mut out = Vec::with_capacity(titles.len());
    for target_title in titles {
        let resolved = note_meta::wiki_target_kind(&names, &target_title)?;
        out.push(match resolved {
            Some(found) => OutgoingLink {
                target_title,
                target_id: Some(found.id),
                target_kind: found.kind,
                target_date: found.date,
            },
            None => OutgoingLink {
                target_title,
                target_id: None,
                target_kind: "missing".to_owned(),
                target_date: None,
            },
        });
    }
    Ok(out)
}

/// A live note, else a live journal day, by id.
pub(crate) fn live_item(data: &Connection, id: &str) -> Result<Option<Item>, StorageError> {
    let note = data
        .query_row(
            &format!(
                "SELECT title, COALESCE(modified_at, created_at, 0) FROM notes \
                 WHERE id = ?1 AND deleted_at IS NULL AND {}",
                crate::domain::journal::not_a_journal_day("id")
            ),
            params![id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        )
        .optional()
        .map_err(failed)?;
    if let Some((title, stamp)) = note {
        return Ok(Some(Item::Note { title, stamp }));
    }
    let journal = data
        .query_row(
            "SELECT date, COALESCE(modified_at, created_at, 0) FROM journal_entries \
             WHERE id = ?1 AND deleted_at IS NULL",
            params![id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        )
        .optional()
        .map_err(failed)?;
    Ok(journal.map(|(date, stamp)| Item::Journal { date, stamp }))
}

/// A live note or journal day, with the vault path of its file when a
/// `note_files` row names it (a day's names its `j<date>` id).
pub(crate) struct Source {
    pub(crate) item: Item,
    pub(crate) path: Option<String>,
}

impl Source {
    /// The title a list shows (a day's date), the kind, and the day's date.
    pub(crate) fn named(&self) -> (String, &'static str, Option<String>) {
        match &self.item {
            Item::Note { title, .. } => (title.clone(), "note", None),
            Item::Journal { date, .. } => (date.clone(), "journal", Some(date.clone())),
        }
    }
}

impl Item {
    pub(crate) fn stamp(&self) -> i64 {
        match self {
            Item::Note { stamp, .. } | Item::Journal { stamp, .. } => *stamp,
        }
    }
}

/// The live notes and journal days among `ids`, by id, in one statement
/// whatever their number.
pub(crate) fn live_items<'a>(
    data: &Connection,
    ids: impl Iterator<Item = &'a str>,
) -> Result<HashMap<String, Source>, StorageError> {
    let ids_set: HashSet<&str> = ids.collect();
    if ids_set.is_empty() {
        return Ok(HashMap::new());
    }
    let ids = serde_json::to_string(&ids_set).map_err(|error| StorageError::Failed {
        what: format!("ids will not serialise: {error}"),
    })?;
    let mut statement = data
        .prepare_cached(
            "SELECT n.id, n.title, COALESCE(n.modified_at, n.created_at, 0), 0, f.path \
             FROM json_each(?1) ids \
             CROSS JOIN notes n ON n.id = ids.value \
             LEFT JOIN note_files f ON f.note_id = n.id \
             WHERE n.deleted_at IS NULL \
               AND n.id NOT GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' \
               AND NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.id = n.id) \
             UNION ALL \
             SELECT j.id, j.date, COALESCE(j.modified_at, j.created_at, 0), 1, f.path \
             FROM json_each(?1) ids \
             CROSS JOIN journal_entries j ON j.id = ids.value \
             LEFT JOIN note_files f ON f.note_id = j.id \
             WHERE j.deleted_at IS NULL",
        )
        .map_err(failed)?;
    let found = statement
        .query_map(params![ids], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, bool>(3)?,
                row.get::<_, Option<String>>(4)?,
            ))
        })
        .map_err(failed)?;
    let mut out = HashMap::new();
    for row in found {
        let (id, name, stamp, journal, path) = row.map_err(failed)?;
        let item = if journal {
            Item::Journal { date: name, stamp }
        } else {
            Item::Note { title: name, stamp }
        };
        // A note wins an id it shares with a day, as `live_item` answers it.
        out.entry(id).or_insert(Source { item, path });
    }
    Ok(out)
}

/// The live note ids among `ids`, in one statement.
fn live_note_ids<'a>(
    data: &Connection,
    ids: impl Iterator<Item = &'a str>,
) -> Result<HashSet<String>, StorageError> {
    let ids = id_list(ids)?;
    let mut statement = data
        .prepare(
            "SELECT id FROM notes \
             WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?1))",
        )
        .map_err(failed)?;
    let found = statement
        .query_map(params![ids], |row| row.get::<_, String>(0))
        .map_err(failed)?;
    found.collect::<Result<_, _>>().map_err(failed)
}

/// `ids` as the JSON array `json_each` reads.
pub(crate) fn id_list<'a>(ids: impl Iterator<Item = &'a str>) -> Result<String, StorageError> {
    let ids: HashSet<&str> = ids.collect();
    serde_json::to_string(&ids).map_err(|error| StorageError::Failed {
        what: format!("ids will not serialise: {error}"),
    })
}

/// Desktop's three orders, ties broken by source id.
fn sort(rows: &mut [BacklinkRow], order: BacklinkOrder) {
    match order {
        BacklinkOrder::Recent => rows.sort_by(|a, b| {
            b.stamp
                .cmp(&a.stamp)
                .then_with(|| a.source_id.cmp(&b.source_id))
        }),
        BacklinkOrder::Oldest => rows.sort_by(|a, b| {
            a.stamp
                .cmp(&b.stamp)
                .then_with(|| a.source_id.cmp(&b.source_id))
        }),
        BacklinkOrder::Title => rows.sort_by(|a, b| {
            locale_compare(&a.source_title, &b.source_title)
                .then_with(|| a.source_id.cmp(&b.source_id))
        }),
    }
}
