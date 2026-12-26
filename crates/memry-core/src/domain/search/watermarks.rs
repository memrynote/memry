//! Watermark boundary fingerprinting, dirty-rowid resolution, and scoped FTS rowid lookups.
//!
//! Keeps incremental `Search::reindex()` O(changed) without adding any `data.db` migration:
//! - On durable SQL scans (cold start, raw `&Connection`, external write), rows sitting at
//!   `stamp == watermark` are fingerprinted with a SHA-256 hash stored alongside the integer
//!   watermark (`watermark.fts_*.tie`). Unchanged boundary rows are skipped; any same-ms
//!   insert (even with a lower id), edit, or tombstone changes the hash and is re-indexed.
//! - On in-process `Db` passes with a valid [`ChangeDelta::Rows`], only the exact modified
//!   rowids are looked up by integer primary key (`WHERE rowid = ?1`).
//! - For small incremental passes, existing FTS rowids are looked up via the `c0` indexes on
//!   `fts_notes_content` and `fts_tasks_content` (index migrations 0014 and 0016) instead of
//!   full-scanning all rows into a `HashMap`.

use std::collections::{BTreeSet, HashMap};

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::crdt::update_log::LOCAL_NAMESPACE_PREFIX;
use crate::storage::change_log::DirtyRowids;

use super::boundary_hash::{inbox_boundary_hash, notes_boundary_hash, tasks_boundary_hash};
use super::failed;
use super::maintenance::meta_set;

/// `index_meta` key: SHA-256 state fingerprint of rows at `watermark.fts_notes`.
pub(crate) const NOTES_TIE_KEY: &str = "watermark.fts_notes.tie";
/// `index_meta` key: SHA-256 state fingerprint of rows at `watermark.fts_tasks`.
pub(crate) const TASKS_TIE_KEY: &str = "watermark.fts_tasks.tie";
/// `index_meta` key: SHA-256 state fingerprint of rows at `watermark.fts_inbox`.
pub(crate) const INBOX_TIE_KEY: &str = "watermark.fts_inbox.tie";

/// Above this candidate count, scanning the FTS content table once is cheaper than point seeks.
const SCOPED_FTS_MAX: usize = 256;

/// Candidates selected for one index stream (notes, tasks, or inbox).
#[derive(Debug, Default)]
pub(super) struct CandidateSet {
    pub(super) ids: BTreeSet<String>,
    pub(super) high: i64,
    /// Updated tie token (`"{high}:{hex}"`) to persist when the pass finishes, or `None` to
    /// clear the tie key (e.g. a same-ms write via dirty rowids whose peer rows weren't scanned).
    pub(super) tie: TieUpdate,
    pub(super) has_null_stamp: bool,
    /// True when any candidate came from an unfed markdown file whose body lives on disk
    /// outside `data.db` (`note_files.content_hash IS NULL`), so in-process anchor caching
    /// must stay disabled until the app feeds it.
    pub(super) has_unfed_file: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) enum TieUpdate {
    /// Leave the stored tie key as is (nothing in this stream changed).
    #[default]
    Keep,
    /// Write this exact `"{stamp}:{hex}"` value.
    Set(String),
    /// Delete the tie key so the next cold scan re-verifies the boundary once.
    Clear,
}

impl TieUpdate {
    pub(super) fn apply(&self, index: &Connection, key: &str) -> Result<(), StorageError> {
        match self {
            Self::Keep => Ok(()),
            Self::Set(value) => meta_set(index, key, value),
            Self::Clear => index
                .execute("DELETE FROM index_meta WHERE key = ?1", params![key])
                .map(|_| ())
                .map_err(failed),
        }
    }
}

/// Parses `"{stamp}:{hex}"` only when `stamp == expected_stamp`.
pub(super) fn parse_tie(raw: Option<&str>, expected_stamp: i64) -> Option<&str> {
    let (stamp, hash) = raw?.split_once(':')?;
    (stamp.parse::<i64>().ok() == Some(expected_stamp) && !hash.is_empty()).then_some(hash)
}

fn format_tie(stamp: i64, hash: &str) -> String {
    format!("{stamp}:{hash}")
}

/// Durable SQL candidate scan for notes, journals, and body logs since `from`.
pub(super) fn note_candidates_since(
    data: &Connection,
    from: i64,
    stored_tie: Option<&str>,
    full: bool,
) -> Result<CandidateSet, StorageError> {
    let sql = "
        SELECT id AS doc_id, synced_at AS stamp FROM notes
          WHERE synced_at IS NULL OR synced_at >= ?1
        UNION ALL
        SELECT id, synced_at FROM journal_entries
          WHERE synced_at IS NULL OR synced_at >= ?1
        UNION ALL
        SELECT CASE WHEN doc_id LIKE ?2 THEN substr(doc_id, ?3) ELSE doc_id END, created_at
          FROM yjs_updates WHERE created_at >= ?1
        UNION ALL
        SELECT CASE WHEN doc_id LIKE ?2 THEN substr(doc_id, ?3) ELSE doc_id END, compacted_at
          FROM yjs_snapshots WHERE compacted_at >= ?1";
    let local = format!("{LOCAL_NAMESPACE_PREFIX}%");
    let skip = LOCAL_NAMESPACE_PREFIX.len() as i64 + 1;
    scan_candidates(
        data,
        sql,
        params![from, local, skip],
        from,
        stored_tie,
        full,
        notes_boundary_hash,
    )
}

/// Durable SQL candidate scan for tasks since `from`.
pub(super) fn task_candidates_since(
    data: &Connection,
    from: i64,
    stored_tie: Option<&str>,
    full: bool,
) -> Result<CandidateSet, StorageError> {
    scan_candidates(
        data,
        "SELECT id AS doc_id, synced_at AS stamp FROM tasks
           WHERE synced_at IS NULL OR synced_at >= ?1",
        params![from],
        from,
        stored_tie,
        full,
        tasks_boundary_hash,
    )
}

/// Durable SQL candidate scan for inbox items since `from`.
pub(super) fn inbox_candidates_since(
    data: &Connection,
    from: i64,
    stored_tie: Option<&str>,
    full: bool,
) -> Result<CandidateSet, StorageError> {
    scan_candidates(
        data,
        "SELECT id AS doc_id, synced_at AS stamp FROM inbox_items
           WHERE synced_at IS NULL OR synced_at >= ?1",
        params![from],
        from,
        stored_tie,
        full,
        inbox_boundary_hash,
    )
}

fn scan_candidates(
    data: &Connection,
    sql: &str,
    bound: &[&dyn rusqlite::ToSql],
    from: i64,
    stored_tie: Option<&str>,
    full: bool,
    hash_fn: fn(&Connection, i64, &BTreeSet<String>) -> Result<String, StorageError>,
) -> Result<CandidateSet, StorageError> {
    let mut statement = data.prepare(sql).map_err(failed)?;
    let rows = statement
        .query_map(bound, |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<i64>>(1)?))
        })
        .map_err(failed)?;
    let mut strictly_after = BTreeSet::new();
    let mut at_from = BTreeSet::new();
    let mut at_high = BTreeSet::new();
    let mut high = from;
    let mut has_null_stamp = false;

    for row in rows {
        let (id, stamp) = row.map_err(failed)?;
        match stamp {
            None => {
                has_null_stamp = true;
                strictly_after.insert(id);
            }
            Some(s) => {
                if s > high {
                    high = s;
                    at_high.clear();
                    at_high.insert(id.clone());
                } else if s == high {
                    at_high.insert(id.clone());
                }
                if !full && s == from {
                    at_from.insert(id);
                } else {
                    strictly_after.insert(id);
                }
            }
        }
    }

    let expected_tie = (!full).then(|| parse_tie(stored_tie, from)).flatten();
    let mut ids = strictly_after;
    let mut from_hash: Option<String> = None;
    if !full && !at_from.is_empty() {
        let computed = hash_fn(data, from, &at_from)?;
        if expected_tie != Some(computed.as_str()) {
            ids.extend(at_from);
        }
        from_hash = Some(computed);
    }

    let tie = if !at_high.is_empty() {
        if high == from
            && let Some(hash) = from_hash
        {
            if expected_tie == Some(hash.as_str()) {
                TieUpdate::Keep
            } else {
                TieUpdate::Set(format_tie(high, &hash))
            }
        } else {
            let hash = hash_fn(data, high, &at_high)?;
            TieUpdate::Set(format_tie(high, &hash))
        }
    } else if full {
        TieUpdate::Clear
    } else {
        TieUpdate::Keep
    };

    Ok(CandidateSet {
        ids,
        high,
        tie,
        has_null_stamp,
        has_unfed_file: false,
    })
}

/// Adds live notes and journals whose markdown file has not yet been fed into a Yjs document
/// (`note_files.content_hash IS NULL AND file_type = 'markdown'`, #7697). Because CLI file-only
/// writes modify the file on disk without bumping `data.db` stamps, `ReindexPass` re-checks
/// those unfed rows whenever a [`VaultFiles`] reader is present.
pub(super) fn add_unfed_markdown_notes(
    data: &Connection,
    candidates: &mut CandidateSet,
    has_files: bool,
) -> Result<(), StorageError> {
    #[cfg(feature = "markdown")]
    if has_files {
        let mut stmt = data
            .prepare_cached(
                "SELECT nf.note_id FROM note_files nf
                 WHERE nf.content_hash IS NULL
                   AND nf.file_type = 'markdown'
                   AND (
                     EXISTS (SELECT 1 FROM notes n WHERE n.id = nf.note_id AND n.deleted_at IS NULL)
                     OR EXISTS (
                       SELECT 1 FROM journal_entries j
                       WHERE j.id = nf.note_id AND j.deleted_at IS NULL
                     )
                   )",
            )
            .map_err(failed)?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(failed)?;
        for row in rows {
            candidates.ids.insert(row.map_err(failed)?);
            candidates.has_unfed_file = true;
        }
    }
    #[cfg(not(feature = "markdown"))]
    let _ = (data, candidates, has_files);
    Ok(())
}

/// Resolved candidates from an in-process [`DirtyRowids`] batch (O(K) PK lookups).
pub(super) struct DirtyCandidates {
    pub(super) notes: CandidateSet,
    pub(super) tasks: CandidateSet,
    pub(super) inbox: CandidateSet,
}

pub(super) fn resolve_dirty_rowids(
    data: &Connection,
    dirty: &DirtyRowids,
    notes_from: i64,
    tasks_from: i64,
    inbox_from: i64,
    has_files: bool,
) -> Result<DirtyCandidates, StorageError> {
    let mut notes = DirtyBucket::new(notes_from);
    let mut tasks = DirtyBucket::new(tasks_from);
    let mut inbox = DirtyBucket::new(inbox_from);

    resolve_id_stamp(
        data,
        "SELECT id, synced_at FROM notes WHERE rowid = ?1",
        &dirty.notes,
        &mut notes,
        false,
    )?;
    resolve_id_stamp(
        data,
        "SELECT id, synced_at FROM journal_entries WHERE rowid = ?1",
        &dirty.journals,
        &mut notes,
        false,
    )?;
    resolve_id_stamp(
        data,
        "SELECT doc_id, created_at FROM yjs_updates WHERE rowid = ?1",
        &dirty.yjs_updates,
        &mut notes,
        true,
    )?;
    resolve_id_stamp(
        data,
        "SELECT doc_id, compacted_at FROM yjs_snapshots WHERE rowid = ?1",
        &dirty.yjs_snapshots,
        &mut notes,
        true,
    )?;
    resolve_id_stamp(
        data,
        "SELECT id, synced_at FROM tasks WHERE rowid = ?1",
        &dirty.tasks,
        &mut tasks,
        false,
    )?;
    resolve_id_stamp(
        data,
        "SELECT id, synced_at FROM inbox_items WHERE rowid = ?1",
        &dirty.inbox,
        &mut inbox,
        false,
    )?;

    if !dirty.sync_items.is_empty() {
        let mut stmt = data
            .prepare_cached("SELECT item_type, item_id FROM sync_items WHERE rowid = ?1")
            .map_err(failed)?;
        for &rowid in &dirty.sync_items {
            let row: Option<(String, String)> = stmt
                .query_row(params![rowid], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()
                .map_err(failed)?;
            if let Some((item_type, item_id)) = row {
                match item_type.as_str() {
                    "note" | "journal" => notes.add_unbounded(item_id),
                    "task" => tasks.add_unbounded(item_id),
                    "inbox" => inbox.add_unbounded(item_id),
                    _ => {}
                }
            }
        }
    }

    #[cfg(feature = "markdown")]
    if has_files && !dirty.note_files.is_empty() {
        let mut stmt = data
            .prepare_cached(
                "SELECT note_id, content_hash, file_type FROM note_files WHERE rowid = ?1",
            )
            .map_err(failed)?;
        for &rowid in &dirty.note_files {
            let row: Option<(String, Option<String>, String)> = stmt
                .query_row(params![rowid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .optional()
                .map_err(failed)?;
            if let Some((note_id, None, file_type)) = row
                && file_type == "markdown"
            {
                notes.add_unbounded(note_id);
                notes.has_unfed_file = true;
            }
        }
    }
    #[cfg(not(feature = "markdown"))]
    let _ = has_files;

    Ok(DirtyCandidates {
        notes: notes.finish(data, notes_boundary_hash)?,
        tasks: tasks.finish(data, tasks_boundary_hash)?,
        inbox: inbox.finish(data, inbox_boundary_hash)?,
    })
}

struct DirtyBucket {
    from: i64,
    high: i64,
    ids: BTreeSet<String>,
    at_high: BTreeSet<String>,
    touched_old_boundary: bool,
    has_null_stamp: bool,
    has_unfed_file: bool,
}

impl DirtyBucket {
    fn new(from: i64) -> Self {
        Self {
            from,
            high: from,
            ids: BTreeSet::new(),
            at_high: BTreeSet::new(),
            touched_old_boundary: false,
            has_null_stamp: false,
            has_unfed_file: false,
        }
    }

    fn add(&mut self, id: String, stamp: Option<i64>) {
        self.ids.insert(id.clone());
        match stamp {
            None => {
                self.has_null_stamp = true;
                self.touched_old_boundary = true;
            }
            Some(s) => {
                if s > self.high {
                    self.high = s;
                    self.at_high.clear();
                    self.at_high.insert(id);
                } else if s == self.high {
                    self.at_high.insert(id);
                }
                if s <= self.from {
                    self.touched_old_boundary = true;
                }
            }
        }
    }

    /// `sync_items`-only mutation (no projection rowid recorded): index the id and
    /// conservatively clear the tie key if the watermark doesn't advance past `from`.
    fn add_unbounded(&mut self, id: String) {
        self.ids.insert(id);
        self.touched_old_boundary = true;
    }

    fn finish(
        self,
        data: &Connection,
        hash_fn: fn(&Connection, i64, &BTreeSet<String>) -> Result<String, StorageError>,
    ) -> Result<CandidateSet, StorageError> {
        let tie = if self.ids.is_empty() {
            TieUpdate::Keep
        } else if self.high > self.from && !self.at_high.is_empty() {
            // Strictly above the previous watermark: `at_high` is the complete set of
            // rows in `data.db` at `self.high`.
            let hash = hash_fn(data, self.high, &self.at_high)?;
            TieUpdate::Set(format_tie(self.high, &hash))
        } else if self.touched_old_boundary {
            TieUpdate::Clear
        } else {
            TieUpdate::Keep
        };
        Ok(CandidateSet {
            ids: self.ids,
            high: self.high,
            tie,
            has_null_stamp: self.has_null_stamp,
            has_unfed_file: self.has_unfed_file,
        })
    }
}

fn resolve_id_stamp(
    data: &Connection,
    sql: &str,
    rowids: &BTreeSet<i64>,
    bucket: &mut DirtyBucket,
    strip_local: bool,
) -> Result<(), StorageError> {
    if rowids.is_empty() {
        return Ok(());
    }
    let mut stmt = data.prepare_cached(sql).map_err(failed)?;
    for &rowid in rowids {
        let row: Option<(String, Option<i64>)> = stmt
            .query_row(params![rowid], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .map_err(failed)?;
        if let Some((raw_id, stamp)) = row {
            let id = if strip_local {
                raw_id
                    .strip_prefix(LOCAL_NAMESPACE_PREFIX)
                    .unwrap_or(&raw_id)
                    .to_owned()
            } else {
                raw_id
            };
            bucket.add(id, stamp);
        }
    }
    Ok(())
}

/// `id -> rowids` of an FTS5 content table (`fts_notes_content` or `fts_tasks_content`),
/// scoped to `ids` via the `c0` index on small incremental passes and full-scanned only on
/// full rebuilds or large bursts.
pub(super) fn fts_rows_for(
    index: &Connection,
    content: &str,
    ids: &BTreeSet<String>,
    full: bool,
) -> Result<HashMap<String, Vec<i64>>, StorageError> {
    if !full && ids.is_empty() {
        return Ok(HashMap::new());
    }
    if !full && ids.len() <= SCOPED_FTS_MAX {
        let mut stmt = index
            .prepare_cached(&format!(
                "SELECT id FROM {content} WHERE c0 = ?1 ORDER BY id"
            ))
            .map_err(failed)?;
        let mut found: HashMap<String, Vec<i64>> = HashMap::with_capacity(ids.len());
        for id in ids {
            let rowids: Vec<i64> = stmt
                .query_map(params![id], |row| row.get(0))
                .map_err(failed)?
                .collect::<Result<_, _>>()
                .map_err(failed)?;
            if !rowids.is_empty() {
                found.insert(id.clone(), rowids);
            }
        }
        return Ok(found);
    }
    let mut statement = index
        .prepare(&format!("SELECT id, c0 FROM {content}"))
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(failed)?;
    let mut found: HashMap<String, Vec<i64>> = HashMap::new();
    for row in rows {
        let (rowid, id) = row.map_err(failed)?;
        found.entry(id).or_default().push(rowid);
    }
    Ok(found)
}
