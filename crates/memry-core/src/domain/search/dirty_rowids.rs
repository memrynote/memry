//! In-process dirty-rowid resolution (O(K) primary-key lookups) for incremental search reindex.

use std::collections::BTreeSet;

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::crdt::update_log::LOCAL_NAMESPACE_PREFIX;
use crate::storage::change_log::DirtyRowids;

use super::boundary_hash::{
    canvases_boundary_hash, inbox_boundary_hash, notes_boundary_hash, pdf_highlights_boundary_hash,
    tasks_boundary_hash,
};
use super::failed;
use super::watermarks::{CandidateSet, TieUpdate, format_tie};

/// Starting watermarks passed into [`resolve_dirty_rowids`].
pub(super) struct WatermarkStarts {
    pub(super) notes: i64,
    pub(super) tasks: i64,
    pub(super) inbox: i64,
    pub(super) pdf_highlights: i64,
    pub(super) canvases: i64,
}

/// Resolved candidates from an in-process [`DirtyRowids`] batch (O(K) PK lookups).
pub(super) struct DirtyCandidates {
    pub(super) notes: CandidateSet,
    pub(super) tasks: CandidateSet,
    pub(super) inbox: CandidateSet,
    pub(super) pdf_highlights: CandidateSet,
    pub(super) canvases: CandidateSet,
}

pub(super) fn resolve_dirty_rowids(
    data: &Connection,
    dirty: &DirtyRowids,
    starts: WatermarkStarts,
    has_files: bool,
) -> Result<DirtyCandidates, StorageError> {
    let mut notes = DirtyBucket::new(starts.notes);
    let mut tasks = DirtyBucket::new(starts.tasks);
    let mut inbox = DirtyBucket::new(starts.inbox);
    let mut pdf_highlights = DirtyBucket::new(starts.pdf_highlights);
    let mut canvases = DirtyBucket::new(starts.canvases);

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
    resolve_id_stamp(
        data,
        "SELECT id, synced_at FROM pdf_highlights WHERE rowid = ?1",
        &dirty.pdf_highlights,
        &mut pdf_highlights,
        false,
    )?;
    resolve_id_stamp(
        data,
        "SELECT id, synced_at FROM canvases WHERE rowid = ?1",
        &dirty.canvases,
        &mut canvases,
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
                    "pdf_highlight" => pdf_highlights.add_unbounded(item_id),
                    "canvas" => canvases.add_unbounded(item_id),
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
        pdf_highlights: pdf_highlights.finish(data, pdf_highlights_boundary_hash)?,
        canvases: canvases.finish(data, canvases_boundary_hash)?,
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
