//! In-process dirty-rowid log for `data.db` search-index inputs.
//!
//! `data.db` has no indexes on `synced_at` / `created_at` / `compacted_at`, so
//! scanning `notes`, `journal_entries`, `yjs_updates`, `yjs_snapshots`, `tasks`
//! and `inbox_items` on every incremental `Search::reindex()` costs O(vault).
//! Installing SQLite's update/commit/rollback hooks on `Db`'s single writer
//! captures the exact rowids committed in-process, while `PRAGMA data_version`
//! detects any write committed by another connection or process and falls back
//! to the durable watermark scan.

use std::collections::{BTreeSet, VecDeque};
use std::sync::{Arc, Mutex, PoisonError};

use rusqlite::Connection;
use rusqlite::hooks::Action;

use crate::api::errors::StorageError;

/// Cap total buffered rowids before overflowing to a durable full scan.
const MAX_BUFFERED_ROWS: usize = 512;

/// Monotonic position in a `Db`'s in-process change log paired with the
/// connection's observed `PRAGMA data_version` (detects external writers).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ChangeCursor {
    pub(crate) seq: u64,
    pub(crate) external_version: i64,
}

/// Rowids modified in `data.db` since a previous [`ChangeCursor`].
#[derive(Debug, Default, Clone)]
pub(crate) struct DirtyRowids {
    pub(crate) notes: BTreeSet<i64>,
    pub(crate) journals: BTreeSet<i64>,
    pub(crate) yjs_updates: BTreeSet<i64>,
    pub(crate) yjs_snapshots: BTreeSet<i64>,
    pub(crate) tasks: BTreeSet<i64>,
    pub(crate) inbox: BTreeSet<i64>,
    pub(crate) pdf_highlights: BTreeSet<i64>,
    pub(crate) canvases: BTreeSet<i64>,
    pub(crate) sync_items: BTreeSet<i64>,
    pub(crate) note_files: BTreeSet<i64>,
}

impl DirtyRowids {
    fn is_empty(&self) -> bool {
        self.notes.is_empty()
            && self.journals.is_empty()
            && self.yjs_updates.is_empty()
            && self.yjs_snapshots.is_empty()
            && self.tasks.is_empty()
            && self.inbox.is_empty()
            && self.pdf_highlights.is_empty()
            && self.canvases.is_empty()
            && self.sync_items.is_empty()
            && self.note_files.is_empty()
    }

    fn len(&self) -> usize {
        self.notes.len()
            + self.journals.len()
            + self.yjs_updates.len()
            + self.yjs_snapshots.len()
            + self.tasks.len()
            + self.inbox.len()
            + self.pdf_highlights.len()
            + self.canvases.len()
            + self.sync_items.len()
            + self.note_files.len()
    }

    fn extend(&mut self, other: &Self) {
        self.notes.extend(&other.notes);
        self.journals.extend(&other.journals);
        self.yjs_updates.extend(&other.yjs_updates);
        self.yjs_snapshots.extend(&other.yjs_snapshots);
        self.tasks.extend(&other.tasks);
        self.inbox.extend(&other.inbox);
        self.pdf_highlights.extend(&other.pdf_highlights);
        self.canvases.extend(&other.canvases);
        self.sync_items.extend(&other.sync_items);
        self.note_files.extend(&other.note_files);
    }

    fn clear(&mut self) {
        self.notes.clear();
        self.journals.clear();
        self.yjs_updates.clear();
        self.yjs_snapshots.clear();
        self.tasks.clear();
        self.inbox.clear();
        self.pdf_highlights.clear();
        self.canvases.clear();
        self.sync_items.clear();
        self.note_files.clear();
    }
}

/// Outcome of querying the change log against a prior [`ChangeCursor`].
pub(crate) enum ChangeDelta {
    /// Zero watched rows changed in-process and no external connection wrote.
    Unchanged(ChangeCursor),
    /// Exact set of watched rowids modified since the prior cursor.
    Rows {
        cursor: ChangeCursor,
        rows: Box<DirtyRowids>,
    },
    /// External write, delete, overflow, busy writer, or cold cursor: run the
    /// durable SQL watermark scan and record `Option<ChangeCursor>` if known.
    FullScan(Option<ChangeCursor>),
}

#[derive(Default)]
struct Staging {
    rows: DirtyRowids,
    overflow: bool,
}

impl Staging {
    fn is_empty(&self) -> bool {
        !self.overflow && self.rows.is_empty()
    }

    fn take(&mut self) -> Self {
        Self {
            rows: std::mem::take(&mut self.rows),
            overflow: std::mem::replace(&mut self.overflow, false),
        }
    }

    fn merge(&mut self, other: Self) {
        if other.overflow || self.overflow {
            self.overflow = true;
            self.rows.clear();
            return;
        }
        self.rows.extend(&other.rows);
        if self.rows.len() > MAX_BUFFERED_ROWS {
            self.overflow = true;
            self.rows.clear();
        }
    }
}

struct Entry {
    seq: u64,
    rows: DirtyRowids,
}

struct LogState {
    /// Uncommitted writes inside the active transaction on the writer.
    staging: Staging,
    /// Committed during the current write closure, published right before the
    /// writer mutex is released (so WAL frames are already visible to readers).
    committed_pending: Staging,
    /// Published history of recent committed batches.
    ring: VecDeque<Entry>,
    ring_rows: usize,
    /// Sequence number of the last published change.
    seq: u64,
    /// Earliest sequence still recoverable from `ring` (`since.seq >= floor`).
    floor: u64,
    /// Last `PRAGMA data_version` observed on the writer connection.
    external_version: i64,
}

/// Per-`Db` change log attached to a `data.db` writer connection.
#[derive(Clone)]
pub(crate) struct ChangeLog {
    inner: Arc<Mutex<LogState>>,
}

impl ChangeLog {
    pub(crate) fn install(conn: &Connection) -> Result<Self, StorageError> {
        let external_version = data_version(conn)?;
        let inner = Arc::new(Mutex::new(LogState {
            staging: Staging::default(),
            committed_pending: Staging::default(),
            ring: VecDeque::new(),
            ring_rows: 0,
            seq: 0,
            floor: 0,
            external_version,
        }));

        let for_update = Arc::clone(&inner);
        conn.update_hook(Some(
            move |action: Action, db_name: &str, table: &str, rowid: i64| {
                if db_name != "main" {
                    return;
                }
                let mut state = for_update.lock().unwrap_or_else(PoisonError::into_inner);
                if state.staging.overflow {
                    return;
                }
                let target = match table {
                    "notes" => &mut state.staging.rows.notes,
                    "journal_entries" => &mut state.staging.rows.journals,
                    "yjs_updates" => &mut state.staging.rows.yjs_updates,
                    "yjs_snapshots" => &mut state.staging.rows.yjs_snapshots,
                    "tasks" => &mut state.staging.rows.tasks,
                    "inbox_items" => &mut state.staging.rows.inbox,
                    "pdf_highlights" => &mut state.staging.rows.pdf_highlights,
                    "canvases" => &mut state.staging.rows.canvases,
                    "sync_items" => &mut state.staging.rows.sync_items,
                    "note_files" => &mut state.staging.rows.note_files,
                    _ => return,
                };
                if action == Action::SQLITE_DELETE {
                    state.staging.overflow = true;
                    state.staging.rows.clear();
                    return;
                }
                target.insert(rowid);
                if state.staging.rows.len() > MAX_BUFFERED_ROWS {
                    state.staging.overflow = true;
                    state.staging.rows.clear();
                }
            },
        ))
        .map_err(failed)?;

        let for_commit = Arc::clone(&inner);
        conn.commit_hook(Some(move || {
            let mut state = for_commit.lock().unwrap_or_else(PoisonError::into_inner);
            let batch = state.staging.take();
            if !batch.is_empty() {
                state.committed_pending.merge(batch);
            }
            false
        }))
        .map_err(failed)?;

        let for_rollback = Arc::clone(&inner);
        conn.rollback_hook(Some(move || {
            let mut state = for_rollback.lock().unwrap_or_else(PoisonError::into_inner);
            state.staging.take();
        }))
        .map_err(failed)?;

        Ok(Self { inner })
    }

    /// Publishes any committed changes collected during a write closure. Must
    /// run while the writer mutex is still held, after SQLite commits have
    /// returned so WAL frames are already visible to readers.
    pub(crate) fn publish(&self) {
        let mut state = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        let batch = state.committed_pending.take();
        if batch.is_empty() {
            return;
        }
        state.seq = state.seq.wrapping_add(1);
        if batch.overflow {
            state.ring.clear();
            state.ring_rows = 0;
            state.floor = state.seq;
            return;
        }
        let added = batch.rows.len();
        let seq = state.seq;
        state.ring.push_back(Entry {
            seq,
            rows: batch.rows,
        });
        state.ring_rows += added;
        while state.ring_rows > MAX_BUFFERED_ROWS {
            if let Some(dropped) = state.ring.pop_front() {
                state.ring_rows = state.ring_rows.saturating_sub(dropped.rows.len());
                state.floor = dropped.seq;
            } else {
                break;
            }
        }
    }

    /// Checks `PRAGMA data_version` on the writer connection and computes the
    /// delta since `since`. Caller holds the writer mutex and guarantees
    /// `conn.is_autocommit()`.
    pub(crate) fn check(&self, conn: &Connection, since: Option<ChangeCursor>) -> ChangeDelta {
        let Ok(current_ver) = data_version(conn) else {
            return ChangeDelta::FullScan(None);
        };
        let mut state = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        if current_ver != state.external_version {
            state.external_version = current_ver;
            state.seq = state.seq.wrapping_add(1);
            state.ring.clear();
            state.ring_rows = 0;
            state.floor = state.seq;
            return ChangeDelta::FullScan(Some(ChangeCursor {
                seq: state.seq,
                external_version: current_ver,
            }));
        }
        let cursor = ChangeCursor {
            seq: state.seq,
            external_version: current_ver,
        };
        let Some(since) = since else {
            return ChangeDelta::FullScan(Some(cursor));
        };
        if since.external_version != current_ver || since.seq < state.floor || since.seq > state.seq
        {
            return ChangeDelta::FullScan(Some(cursor));
        }
        if since.seq == state.seq {
            return ChangeDelta::Unchanged(cursor);
        }
        let mut rows = DirtyRowids::default();
        for entry in &state.ring {
            if entry.seq > since.seq {
                rows.extend(&entry.rows);
            }
        }
        ChangeDelta::Rows {
            cursor,
            rows: Box::new(rows),
        }
    }
}

/// Guard that publishes committed hook batches on every exit (normal or panic)
/// before the writer mutex guard drops.
pub(crate) struct PublishGuard<'a>(pub(crate) Option<&'a ChangeLog>);

impl Drop for PublishGuard<'_> {
    fn drop(&mut self) {
        if let Some(log) = self.0 {
            log.publish();
        }
    }
}

fn data_version(conn: &Connection) -> Result<i64, StorageError> {
    conn.query_row("PRAGMA data_version", [], |row| row.get(0))
        .map_err(failed)
}

fn failed(err: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: err.to_string(),
    }
}
