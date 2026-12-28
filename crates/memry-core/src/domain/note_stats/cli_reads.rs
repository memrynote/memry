//! Freshness-verified indexed reads for `memrynote-cli` (`journal tags`,
//! `folder-view properties`, `notes links`, `notes unlinked-mentions`).
//!
//! Each read follows the same contract as [`super::filed_tags`]: `data.db` supplies the live
//! rows and current file hash (`COALESCE(note_files.content_hash, note_file_hashes.file_hash)`),
//! and `index.db` supplies derived rows only where `note_stats` proves the indexed bytes match
//! (`file_hash` matches and `modified_at < indexed_at`). Any missing, stale, or unindexed row
//! stays `None` (or outside `fresh_ids`) so the CLI falls back to reading only those `.md` files
//! from disk.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

use rusqlite::{Connection, params, params_from_iter, types::Value as SqlValue};

use crate::api::errors::StorageError;
use crate::domain::link_reads;
use crate::domain::note_list::ascii_prefix_bounds;
use crate::domain::note_properties::{self, StoredProperty};
use crate::domain::note_stats::FiledNoteTagRow;
use crate::domain::note_stats::filed_tags::open_index_probe;
use crate::domain::notes::failed;
use crate::domain::search::ReindexPass;
use crate::domain::wiki_target::WikiNames;

/// Live filed journal days (`LIMIT limit`) in `modified_at DESC, id` order, ready for
/// [`super::filed_tags::attach_index_headers`].
pub fn read_journal_tag_rows(
    conn: &Connection,
    limit: i64,
) -> Result<Vec<FiledNoteTagRow>, StorageError> {
    let mut stmt = conn
        .prepare(
            "SELECT j.id, f.path, j.date, j.created_at, j.modified_at,
                    COALESCE(f.content_hash, h.file_hash)
               FROM journal_entries j
               JOIN note_files f ON f.note_id = j.id
               LEFT JOIN note_file_hashes h ON h.note_id = j.id
              WHERE j.deleted_at IS NULL
              ORDER BY j.modified_at DESC, j.id
              LIMIT ?1",
        )
        .map_err(failed)?;
    let mapped = stmt
        .query_map([limit], |row| {
            let path: String = row.get(1)?;
            Ok(FiledNoteTagRow {
                id: row.get(0)?,
                title: day_title(&path),
                path,
                emoji: None,
                created_at: row.get(3)?,
                modified_at: row.get(4)?,
                journal_date: Some(row.get(2)?),
                file_hash: row.get(5)?,
                indexed_header_tags: None,
            })
        })
        .map_err(failed)?;
    mapped.collect::<Result<Vec<_>, _>>().map_err(failed)
}

/// One live filed note under a folder, with optional fresh frontmatter properties from
/// `index.db` `note_properties`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FiledNotePropertiesRow {
    pub id: String,
    pub path: String,
    pub modified_at: Option<i64>,
    pub file_hash: Option<String>,
    /// `Some(props)` (possibly empty) when `note_stats` proves `index.db` is current for this
    /// file; `None` requires a frontmatter read from disk.
    pub indexed_properties: Option<Vec<StoredProperty>>,
}

/// Live filed notes under `folder` (normalized, or every note when `None`/empty) in
/// `modified_at DESC, id` order, capped at `limit`.
pub fn read_folder_property_rows(
    conn: &Connection,
    folder: Option<&str>,
    limit: i64,
) -> Result<Vec<FiledNotePropertiesRow>, StorageError> {
    let mut args: Vec<SqlValue> = Vec::new();
    let folder_filter = match folder.filter(|f| !f.is_empty()) {
        Some(prefix) => {
            let (lower, upper) = ascii_prefix_bounds(prefix, b'/');
            args.push(SqlValue::Text(lower));
            args.push(SqlValue::Text(upper));
            " AND f.path >= ?1 AND f.path < ?2"
        }
        None => "",
    };
    args.push(SqlValue::Integer(limit));
    let limit_param = args.len();
    let sql = format!(
        "SELECT n.id, f.path, n.modified_at, COALESCE(f.content_hash, h.file_hash)
           FROM notes n
           JOIN note_files f ON f.note_id = n.id
           LEFT JOIN note_file_hashes h ON h.note_id = n.id
          WHERE n.deleted_at IS NULL{folder_filter}
          ORDER BY n.modified_at DESC, n.id
          LIMIT ?{limit_param}"
    );
    let mut stmt = conn.prepare(&sql).map_err(failed)?;
    let mapped = stmt
        .query_map(params_from_iter(args.iter()), |row| {
            Ok(FiledNotePropertiesRow {
                id: row.get(0)?,
                path: row.get(1)?,
                modified_at: row.get(2)?,
                file_hash: row.get(3)?,
                indexed_properties: None,
            })
        })
        .map_err(failed)?;
    mapped.collect::<Result<Vec<_>, _>>().map_err(failed)
}

/// Live filed notes under a folder together with the vault property definitions map recorded in
/// `index.db` (`note_properties.typed_with`) when those `note_properties` rows were written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderNoteProperties {
    pub rows: Vec<FiledNotePropertiesRow>,
    /// `Some(map)` when `index_meta` recorded `note_properties.typed_with`; `None` when the
    /// index is absent, unreadable, or predates `typed_with` (so callers treat all properties as
    /// potentially definition-typed).
    pub typed_with: Option<BTreeMap<String, String>>,
}

/// Live filed journal days (`LIMIT limit`) in `modified_at DESC, id` order, ready for
/// [`attach_journal_index_properties`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FiledJournalPropertiesRow {
    pub id: String,
    pub path: String,
    pub title: String,
    pub journal_date: String,
    pub modified_at: Option<i64>,
    pub file_hash: Option<String>,
    /// `Some(props)` (possibly empty) when `note_stats` proves `index.db` is current for this
    /// file; `None` requires a frontmatter read from disk.
    pub indexed_properties: Option<Vec<StoredProperty>>,
}

/// Live filed journal days together with the vault property definitions map recorded in
/// `index.db` (`note_properties.typed_with`) when those `note_properties` rows were written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JournalNoteProperties {
    pub rows: Vec<FiledJournalPropertiesRow>,
    pub typed_with: Option<BTreeMap<String, String>>,
}

/// Live filed journal days (`LIMIT limit`) in `modified_at DESC, id` order, carrying current
/// `data.db` file hashes for freshness verification against `index.db`.
pub fn read_journal_property_rows(
    conn: &Connection,
    limit: i64,
) -> Result<Vec<FiledJournalPropertiesRow>, StorageError> {
    let mut stmt = conn
        .prepare(
            "SELECT j.id, f.path, j.date, j.modified_at,
                    COALESCE(f.content_hash, h.file_hash)
               FROM journal_entries j
               JOIN note_files f ON f.note_id = j.id
               LEFT JOIN note_file_hashes h ON h.note_id = j.id
              WHERE j.deleted_at IS NULL
              ORDER BY j.modified_at DESC, j.id
              LIMIT ?1",
        )
        .map_err(failed)?;
    let mapped = stmt
        .query_map([limit], |row| {
            let path: String = row.get(1)?;
            Ok(FiledJournalPropertiesRow {
                id: row.get(0)?,
                title: day_title(&path),
                path,
                journal_date: row.get(2)?,
                modified_at: row.get(3)?,
                file_hash: row.get(4)?,
                indexed_properties: None,
            })
        })
        .map_err(failed)?;
    mapped.collect::<Result<Vec<_>, _>>().map_err(failed)
}

/// Attaches fresh `note_properties` from `index_path` over a strictly read-only probe without
/// ever creating, writing, migrating, or running `quick_check` on `index.db`. Returns the
/// `note_properties.typed_with` definition map recorded in `index_meta` when present. Any error
/// leaves `indexed_properties` as `None` so the caller falls back to frontmatter reads on disk.
pub fn attach_index_properties(
    index_path: &Path,
    rows: &mut [FiledNotePropertiesRow],
) -> Option<BTreeMap<String, String>> {
    attach_properties_to(
        index_path,
        rows,
        |r| (r.id.as_str(), r.file_hash.as_deref(), r.modified_at),
        |r, props| r.indexed_properties = Some(props),
    )
}

/// Same freshness-verified read-only `note_properties` attachment as [`attach_index_properties`],
/// for journal days.
pub fn attach_journal_index_properties(
    index_path: &Path,
    rows: &mut [FiledJournalPropertiesRow],
) -> Option<BTreeMap<String, String>> {
    attach_properties_to(
        index_path,
        rows,
        |r| (r.id.as_str(), r.file_hash.as_deref(), r.modified_at),
        |r, props| r.indexed_properties = Some(props),
    )
}

fn attach_properties_to<T>(
    index_path: &Path,
    rows: &mut [T],
    key: impl Fn(&T) -> (&str, Option<&str>, Option<i64>),
    set: impl Fn(&mut T, Vec<StoredProperty>),
) -> Option<BTreeMap<String, String>> {
    if rows.is_empty() {
        return None;
    }
    let conn = open_index_probe(index_path)?;
    let typed_with = note_properties::typed_with(&conn).ok().flatten();
    let targets: Vec<(&str, Option<&str>, Option<i64>)> = rows.iter().map(&key).collect();
    let ids: Vec<&str> = targets.iter().map(|(id, _, _)| *id).collect();
    let Ok(stats) = load_fresh_stats_for(&conn, &ids) else {
        return typed_with;
    };
    let fresh_ids: Vec<&str> = targets
        .into_iter()
        .filter(|(id, file_hash, modified_at)| is_fresh(*file_hash, *modified_at, stats.get(*id)))
        .map(|(id, _, _)| id)
        .collect();
    if fresh_ids.is_empty() {
        return typed_with;
    }
    let Ok(fresh_json) = serde_json::to_string(&fresh_ids) else {
        return typed_with;
    };
    let Ok(mut stmt) = conn.prepare(
        "SELECT note_id, name, value, type, rowid
           FROM note_properties
          WHERE note_id IN (SELECT value FROM json_each(?1))",
    ) else {
        return typed_with;
    };
    let Ok(mapped) = stmt.query_map([fresh_json], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, i64>(4)?,
            StoredProperty {
                name: row.get(1)?,
                text: row.get(2)?,
                type_name: row.get(3)?,
            },
        ))
    }) else {
        return typed_with;
    };
    let mut grouped: HashMap<String, Vec<(i64, StoredProperty)>> =
        HashMap::with_capacity(fresh_ids.len());
    for entry in mapped {
        let Ok((note_id, rowid, prop)) = entry else {
            return typed_with;
        };
        grouped.entry(note_id).or_default().push((rowid, prop));
    }
    let fresh_set: HashSet<String> = fresh_ids.into_iter().map(str::to_owned).collect();
    for row in rows.iter_mut() {
        let id = key(row).0;
        if fresh_set.contains(id) {
            let mut props = grouped.remove(id).unwrap_or_default();
            props.sort_by_key(|(rowid, _)| *rowid);
            set(row, props.into_iter().map(|(_, prop)| prop).collect());
        }
    }
    typed_with
}

fn load_fresh_stats_for(
    index: &Connection,
    ids: &[&str],
) -> Result<HashMap<String, (String, i64)>, StorageError> {
    let ids_json = serde_json::to_string(ids).map_err(|err| StorageError::Failed {
        what: format!("note ids will not serialise: {err}"),
    })?;
    let mut stmt = index
        .prepare(
            "SELECT note_id, file_hash, indexed_at
               FROM note_stats
              WHERE note_id IN (SELECT value FROM json_each(?1))
                AND header_read = 1
                AND file_hash IS NOT NULL",
        )
        .map_err(failed)?;
    let rows = stmt
        .query_map([ids_json], |row| {
            Ok((
                row.get::<_, String>(0)?,
                (row.get::<_, String>(1)?, row.get::<_, i64>(2)?),
            ))
        })
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}

/// One live markdown note or journal day in `notes links` / `notes unlinked-mentions` order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MarkdownSource {
    pub id: String,
    pub path: String,
    pub title: String,
    pub journal_date: Option<String>,
    pub modified_at: Option<i64>,
    pub file_hash: Option<String>,
}

/// Freshness-partitioned link and FTS scan result for one target note or journal day.
#[derive(Debug, Clone)]
pub struct IndexedLinkScan {
    /// Live markdown notes (`modified_at DESC, id`) followed by live markdown journal days
    /// (`modified_at DESC, id`), matching `note_links::load_all`.
    pub sources: Vec<MarkdownSource>,
    /// Source ids whose `index.db` (`note_stats`, `fts_notes`, `note_links`) rows are proven
    /// current against `data.db`.
    pub fresh_ids: HashSet<String>,
    /// Subset of `fresh_ids` (excluding `target_id`) whose indexed `note_links` currently
    /// resolve to `target_id`.
    pub indexed_backlink_ids: HashSet<String>,
    /// When `fts_query` was provided, the ids matched by `fts_notes MATCH ?1`.
    pub fts_candidate_ids: Option<HashSet<String>>,
}

/// Scans `data.db` and `index.db` for backlinks and optional FTS mention candidates for
/// `target_id`, partitioning sources into proven-fresh vs stale/unindexed.
pub fn scan_markdown_links(
    data: &Connection,
    index: &Connection,
    target_id: &str,
    fts_query: Option<&str>,
) -> Result<IndexedLinkScan, StorageError> {
    let sources = read_markdown_sources(data)?;
    let self_names =
        WikiNames::load_for_with_ids(data, std::iter::empty(), std::iter::once(target_id))?;
    let (exact_keys, prefix_keys) = self_names.link_keys(target_id);

    let mut fresh_ids = HashSet::new();
    if let Some(stale_search_ids) = ReindexPass::stale_note_ids(data, index)? {
        let stats = load_fresh_stats(index)?;
        let fts_ids = load_fts_note_ids(index)?;
        fresh_ids.reserve(sources.len().min(stats.len()));
        for source in &sources {
            if !stale_search_ids.contains(&source.id)
                && fts_ids.contains(&source.id)
                && is_fresh(
                    source.file_hash.as_deref(),
                    source.modified_at,
                    stats.get(&source.id),
                )
            {
                fresh_ids.insert(source.id.clone());
            }
        }
    }

    let link_rows = if fresh_ids.is_empty() {
        Vec::new()
    } else {
        query_candidate_links(index, target_id, exact_keys, prefix_keys)?
    };
    let fts_candidate_ids = match (fts_query, fresh_ids.is_empty()) {
        (Some(query), false) => Some(query_fts_candidates(index, query)?),
        (Some(_), true) => Some(HashSet::new()),
        (None, _) => None,
    };

    let fresh_links: Vec<(String, String)> = link_rows
        .into_iter()
        .filter(|(source_id, _)| source_id != target_id && fresh_ids.contains(source_id))
        .collect();
    let indexed_backlink_ids = if fresh_links.is_empty() {
        HashSet::new()
    } else {
        let mut distinct: Vec<String> =
            fresh_links.iter().map(|(_, title)| title.clone()).collect();
        distinct.sort();
        distinct.dedup();
        let resolved = link_reads::resolve_titles(data, &distinct)?;
        let matching_titles: HashSet<String> = distinct
            .into_iter()
            .zip(resolved)
            .filter_map(|(title, target)| {
                target
                    .filter(|target| target.id == target_id)
                    .map(|_| title)
            })
            .collect();
        fresh_links
            .into_iter()
            .filter(|(_, title)| matching_titles.contains(title))
            .map(|(source_id, _)| source_id)
            .collect()
    };

    Ok(IndexedLinkScan {
        sources,
        fresh_ids,
        indexed_backlink_ids,
        fts_candidate_ids,
    })
}

fn read_markdown_sources(conn: &Connection) -> Result<Vec<MarkdownSource>, StorageError> {
    let mut out = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT n.id, f.path, n.title, n.modified_at, f.content_hash
                   FROM notes n
                   JOIN note_files f ON f.note_id = n.id
                  WHERE n.deleted_at IS NULL AND f.file_type = 'markdown'
                  ORDER BY n.modified_at DESC, n.id",
            )
            .map_err(failed)?;
        let rows = stmt
            .query_map([], |row| {
                Ok(MarkdownSource {
                    id: row.get(0)?,
                    path: row.get(1)?,
                    title: row.get(2)?,
                    journal_date: None,
                    modified_at: row.get(3)?,
                    file_hash: row.get(4)?,
                })
            })
            .map_err(failed)?;
        for row in rows {
            out.push(row.map_err(failed)?);
        }
    }
    {
        let mut stmt = conn
            .prepare(
                "SELECT j.id, f.path, j.date, j.modified_at, f.content_hash
                   FROM journal_entries j
                   JOIN note_files f ON f.note_id = j.id
                  WHERE j.deleted_at IS NULL AND f.file_type = 'markdown'
                  ORDER BY j.modified_at DESC, j.id",
            )
            .map_err(failed)?;
        let rows = stmt
            .query_map([], |row| {
                let path: String = row.get(1)?;
                Ok(MarkdownSource {
                    id: row.get(0)?,
                    title: day_title(&path),
                    path,
                    journal_date: Some(row.get(2)?),
                    modified_at: row.get(3)?,
                    file_hash: row.get(4)?,
                })
            })
            .map_err(failed)?;
        for row in rows {
            out.push(row.map_err(failed)?);
        }
    }
    Ok(out)
}

fn load_fresh_stats(index: &Connection) -> Result<HashMap<String, (String, i64)>, StorageError> {
    let mut stmt = index
        .prepare(
            "SELECT note_id, file_hash, indexed_at FROM note_stats WHERE file_hash IS NOT NULL",
        )
        .map_err(failed)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                (row.get::<_, String>(1)?, row.get::<_, i64>(2)?),
            ))
        })
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}

fn load_fts_note_ids(index: &Connection) -> Result<HashSet<String>, StorageError> {
    let mut stmt = index
        .prepare("SELECT c0 FROM fts_notes_content")
        .map_err(failed)?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}

fn query_candidate_links(
    index: &Connection,
    target_id: &str,
    exact_keys: &[String],
    prefix_keys: &[String],
) -> Result<Vec<(String, String)>, StorageError> {
    let mut found = Vec::new();
    {
        let mut stmt = index
            .prepare_cached("SELECT source_id, target_title FROM note_links WHERE target_id = ?1")
            .map_err(failed)?;
        let rows = stmt
            .query_map(params![target_id], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(failed)?;
        for row in rows {
            found.push(row.map_err(failed)?);
        }
    }
    if !exact_keys.is_empty() {
        let keys_json = serde_json::to_string(exact_keys).map_err(|err| StorageError::Failed {
            what: format!("link keys will not serialise: {err}"),
        })?;
        let mut stmt = index
            .prepare_cached(
                "SELECT source_id, target_title FROM note_links
                  WHERE target_key IN (SELECT value FROM json_each(?1))",
            )
            .map_err(failed)?;
        let rows = stmt
            .query_map(params![keys_json], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(failed)?;
        for row in rows {
            found.push(row.map_err(failed)?);
        }
    }
    for prefix in prefix_keys {
        let end = format!("{}/", &prefix[..prefix.len() - 1]);
        let mut stmt = index
            .prepare_cached(
                "SELECT source_id, target_title FROM note_links
                  WHERE target_key >= ?1 AND target_key < ?2",
            )
            .map_err(failed)?;
        let rows = stmt
            .query_map(params![prefix, end], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(failed)?;
        for row in rows {
            found.push(row.map_err(failed)?);
        }
    }
    Ok(found)
}

fn query_fts_candidates(
    index: &Connection,
    fts_query: &str,
) -> Result<HashSet<String>, StorageError> {
    let mut stmt = index
        .prepare("SELECT id FROM fts_notes WHERE fts_notes MATCH ?1")
        .map_err(failed)?;
    let rows = stmt
        .query_map(params![fts_query], |row| row.get::<_, String>(0))
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}

fn is_fresh(
    current_hash: Option<&str>,
    modified_at: Option<i64>,
    stored: Option<&(String, i64)>,
) -> bool {
    let Some(current) = current_hash else {
        return false;
    };
    let Some((measured, indexed_at)) = stored else {
        return false;
    };
    if current != measured.as_str() {
        return false;
    }
    modified_at.is_none_or(|modified| modified < *indexed_at)
}

/// Matches `note_list::WITH_DAYS`: the basename without `.md` when longer than 3 bytes.
fn day_title(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.strip_suffix(".md")
        .filter(|stem| !stem.is_empty())
        .unwrap_or(name)
        .to_owned()
}
