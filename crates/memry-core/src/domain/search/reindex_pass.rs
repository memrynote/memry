//! A search reindex in short transactions (#5417).
//!
//! A pass is planned once on readers ([`super::reindex_plan`]) and worked in batches
//! of at most [`BATCH_NOTES`] notes and tasks or [`BATCH_TIME`]: each batch takes the
//! writers, commits both databases once, and lets go.

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;
use std::time::{Duration, Instant};

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

use crate::api::errors::StorageError;
use crate::domain::wiki_target::{WikiNames, settle_name_keys};
use crate::storage::change_log::ChangeCursor;
use crate::storage::nested_tx;
use crate::sync::attachments::queue::VaultFiles;

use super::failed;
use super::inbox::INBOX_WATERMARK_KEY;
use super::links::LinkChanges;
use super::maintenance::{
    DATA_VERSION_KEY, NOTES_WATERMARK_KEY, Reindexed, STAMPS_KEY, STAMPS_VERSION,
    TASKS_WATERMARK_KEY, index_note, index_task, meta_number, meta_raw, meta_set,
};
use super::pdf_highlights::{CANVAS_HIGHLIGHT_REFS_WATERMARK_KEY, PDF_HIGHLIGHTS_WATERMARK_KEY};
use super::reindex_plan::{IndexState, SyncedAnchor};
use super::watermarks::{CandidateSet, NOTES_TIE_KEY, TASKS_TIE_KEY, TieUpdate};

/// `index_meta` key: the resume point of a pass that has committed a batch and not its last.
pub const RESUME_KEY: &str = "reindex.resume";
/// `index_meta` key: counts every batch commit, the last one of a pass included.
pub(super) const SEQ_KEY: &str = "reindex.seq";
/// The most notes and tasks one batch indexes.
pub const BATCH_NOTES: usize = 200;
/// A batch that has run this long commits after the row it is on.
pub const BATCH_TIME: Duration = Duration::from_millis(50);
/// Incremental passes at or below this note count use targeted `WikiNames::load_for`
/// instead of loading every note/journal name in the vault.
const TARGETED_NAMES_MAX: usize = 32;

/// What [`RESUME_KEY`] holds. Every version field is required: a key an older build wrote
/// does not parse, and is ignored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Resume {
    pub(super) version: i64,
    pub(super) index_version: i64,
    pub(super) stamps: i64,
    pub(super) full: bool,
    pub(super) notes_from: i64,
    pub(super) notes_to: i64,
    pub(super) tasks_from: i64,
    pub(super) tasks_to: i64,
    pub(super) notes_after: Option<String>,
    pub(super) notes_done: bool,
    pub(super) tasks_after: Option<String>,
    pub(super) failed: bool,
}

/// What one [`ReindexPass::batch`] did.
#[derive(Debug)]
pub enum Step {
    /// The batch committed and rows remain.
    More,
    /// The last batch committed the watermarks.
    Done(Reindexed),
    /// `stop` answered true: the open batch rolled back, the committed ones stand.
    Stopped,
    /// Another pass committed since this one planned: plan again.
    Stale,
}

pub(super) struct Planned {
    ids: Vec<String>,
    next: usize,
    all: Option<BTreeSet<String>>,
    rows: HashMap<String, Vec<i64>>,
    dropped: bool,
}

impl Planned {
    pub(super) fn new(
        candidates: BTreeSet<String>,
        after: Option<&str>,
        full: bool,
        rows: HashMap<String, Vec<i64>>,
    ) -> Self {
        let ids = candidates
            .iter()
            .filter(|id| after.is_none_or(|after| id.as_str() > after))
            .cloned()
            .collect();
        Self {
            ids,
            next: 0,
            all: full.then_some(candidates),
            rows,
            dropped: !full,
        }
    }

    pub(super) fn empty() -> Self {
        Self {
            ids: Vec::new(),
            next: 0,
            all: None,
            rows: HashMap::new(),
            dropped: true,
        }
    }

    fn remaining(&self) -> bool {
        self.next < self.ids.len()
    }

    fn drop_unplanned(&mut self, index: &Connection, table: &str) -> Result<(), StorageError> {
        if self.dropped || self.remaining() {
            return Ok(());
        }
        let all = self.all.as_ref().expect("a full pass plans every id");
        let mut statement = index
            .prepare_cached(&format!("DELETE FROM {table} WHERE rowid = ?1"))
            .map_err(failed)?;
        for (id, rowids) in &self.rows {
            if !all.contains(id) {
                for rowid in rowids {
                    statement.execute(params![rowid]).map_err(failed)?;
                }
            }
        }
        self.dropped = true;
        Ok(())
    }
}

/// One reindex pass, planned and then worked in batches.
pub struct ReindexPass {
    resume: Resume,
    notes: Planned,
    tasks: Planned,
    notes_tie: TieUpdate,
    tasks_tie: TieUpdate,
    inbox: Option<CandidateSet>,
    pdf_highlights: Option<CandidateSet>,
    canvases: Option<CandidateSet>,
    expect: (Option<String>, Option<String>, Option<String>),
    names: Option<WikiNames>,
    failure: Option<StorageError>,
    done: Reindexed,
    files: Option<Arc<dyn VaultFiles>>,
    noop: bool,
    planned_cursor: Option<ChangeCursor>,
    saw_null_stamp: bool,
    committed_index: Option<IndexState>,
}

impl ReindexPass {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn from_parts(
        done: Reindexed,
        resume: Resume,
        notes: Planned,
        tasks: Planned,
        notes_tie: TieUpdate,
        tasks_tie: TieUpdate,
        inbox: Option<CandidateSet>,
        pdf_highlights: Option<CandidateSet>,
        canvases: Option<CandidateSet>,
        expect: (Option<String>, Option<String>, Option<String>),
        files: Option<Arc<dyn VaultFiles>>,
        noop: bool,
        planned_cursor: Option<ChangeCursor>,
        saw_null_stamp: bool,
        committed_index: Option<IndexState>,
    ) -> Self {
        Self {
            resume,
            notes,
            tasks,
            notes_tie,
            tasks_tie,
            inbox,
            pdf_highlights,
            canvases,
            expect,
            names: None,
            failure: None,
            done,
            files,
            noop,
            planned_cursor,
            saw_null_stamp,
            committed_index,
        }
    }

    /// True when nothing changed and no metadata needs writing: caller can return immediately
    /// without taking either database's writer lock.
    pub(crate) fn is_noop(&self) -> bool {
        self.noop
    }

    fn uses_full_names(&self) -> bool {
        self.resume.full || self.notes.ids.len() > TARGETED_NAMES_MAX
    }

    /// The synchronized anchor to cache in `Search`'s `PassSlot` after a successful commit.
    pub(crate) fn completed_anchor(&self) -> Option<SyncedAnchor> {
        if self.saw_null_stamp || self.resume.failed {
            return None;
        }
        Some(SyncedAnchor {
            data_cursor: self.planned_cursor?,
            index: self.committed_index.clone()?,
            has_files: cfg!(feature = "markdown") && self.files.is_some(),
        })
    }

    /// Gives the wiki names changed since the last batch their lookup keys back, so a link
    /// lookup reads only its matches again (`wiki_target`); the loaded names are then stale.
    pub fn settle_names(&mut self, data: &Connection) -> Result<(), StorageError> {
        if self.noop || !self.notes.remaining() {
            return Ok(());
        }
        if settle_name_keys(data)? > 0 {
            self.names = None;
        }
        Ok(())
    }

    /// Loads the wiki names the next batch resolves links with, when it has none and notes
    /// remain. Small incremental batches skip this and resolve per-note via `WikiNames::load_for`.
    pub fn load_names(&mut self, data: &Connection) -> Result<(), StorageError> {
        if !self.noop && self.names.is_none() && self.notes.remaining() && self.uses_full_names() {
            self.names = Some(WikiNames::load(data)?);
        }
        Ok(())
    }

    /// The links the batches committed so far changed, for a caller that ends the pass early
    /// (stopped, stale, failed) and owes them to its next announcement.
    pub fn take_links(&mut self) -> LinkChanges {
        std::mem::take(&mut self.done.links)
    }

    /// Indexes the next batch and commits it, `data.db` first.
    pub fn batch(
        &mut self,
        data: &Connection,
        index: &Connection,
        now_ms: i64,
        stop: &dyn Fn() -> bool,
    ) -> Result<Step, StorageError> {
        if self.noop {
            return Ok(Step::Done(Reindexed::default()));
        }
        let started = Instant::now();
        let data_tx = nested_tx::begin(data).map_err(failed)?;
        let transaction = nested_tx::begin(index).map_err(failed)?;
        let found = (
            meta_raw(&transaction, RESUME_KEY)?,
            meta_raw(&transaction, NOTES_WATERMARK_KEY)?,
            meta_raw(&transaction, SEQ_KEY)?,
        );
        if found != self.expect {
            return Ok(Step::Stale);
        }
        self.settle_names(&data_tx)?;

        let mut count = 0;
        let room =
            |count: usize| count < BATCH_NOTES && (count == 0 || started.elapsed() < BATCH_TIME);
        if self.notes.remaining() {
            let full_names = self.uses_full_names();
            if full_names && self.names.is_none() {
                self.names = Some(WikiNames::load(&data_tx)?);
            }
            let mut batch = BTreeSet::new();
            while self.notes.remaining() && room(count) {
                if stop() {
                    return Ok(Step::Stopped);
                }
                let id = self.notes.ids[self.notes.next].clone();
                let old = self.notes.rows.get(&id).cloned().unwrap_or_default();
                let files = self.files.as_deref();
                let names = full_names.then_some(self.names.as_ref()).flatten();
                let indexed = replaced(&transaction, "fts_notes", &old, || {
                    index_note(
                        &data_tx,
                        names,
                        &transaction,
                        files,
                        &id,
                        now_ms,
                        &mut self.done,
                    )
                });
                match indexed {
                    Ok(()) => {
                        self.notes.rows.remove(&id);
                        batch.insert(id.clone());
                    }
                    Err(error) => failed_row(&mut self.resume, &mut self.failure, error),
                }
                self.resume.notes_after = Some(id);
                self.notes.next += 1;
                count += 1;
            }
            if !self.resume.full && !batch.is_empty() {
                if let Some(names) = full_names.then_some(self.names.as_ref()).flatten() {
                    super::links::reresolve(names, &transaction, &batch, &mut self.done.links)?;
                } else {
                    super::links::reresolve_targeted(
                        &data_tx,
                        &transaction,
                        &batch,
                        &mut self.done.links,
                    )?;
                }
            }
        }
        self.notes.drop_unplanned(&transaction, "fts_notes")?;
        self.resume.notes_done = !self.notes.remaining();

        if self.resume.notes_done {
            while self.tasks.remaining() && room(count) {
                if stop() {
                    return Ok(Step::Stopped);
                }
                let id = self.tasks.ids[self.tasks.next].clone();
                let old = self.tasks.rows.get(&id).cloned().unwrap_or_default();
                match replaced(&transaction, "fts_tasks", &old, || {
                    index_task(&data_tx, &transaction, &id, &mut self.done)
                }) {
                    Ok(()) => {
                        self.tasks.rows.remove(&id);
                    }
                    Err(error) => failed_row(&mut self.resume, &mut self.failure, error),
                }
                self.resume.tasks_after = Some(id);
                self.tasks.next += 1;
                count += 1;
            }
            self.tasks.drop_unplanned(&transaction, "fts_tasks")?;
        }

        if !self.resume.notes_done || self.tasks.remaining() {
            let raw =
                serde_json::to_string(&self.resume).map_err(|error| StorageError::Failed {
                    what: format!("the reindex resume point will not serialise: {error}"),
                })?;
            meta_set(&transaction, RESUME_KEY, &raw)?;
            let watermark = meta_raw(&transaction, NOTES_WATERMARK_KEY)?;
            let seq = count_commit(&transaction)?;
            data_tx.commit().map_err(failed)?;
            transaction.commit().map_err(failed)?;
            self.expect = (Some(raw), watermark, Some(seq));
            return Ok(Step::More);
        }

        super::inbox::reindex(
            &data_tx,
            &transaction,
            self.resume.full,
            self.inbox.as_ref(),
            &mut self.done,
        )?;
        super::pdf_highlights::reindex_preplanned(
            &data_tx,
            &transaction,
            self.resume.full,
            self.pdf_highlights.as_ref(),
            self.canvases.as_ref(),
        )?;
        if !self.resume.failed {
            meta_set(
                &transaction,
                DATA_VERSION_KEY,
                &self.resume.version.to_string(),
            )?;
            meta_set(&transaction, STAMPS_KEY, &STAMPS_VERSION.to_string())?;
            meta_set(
                &transaction,
                NOTES_WATERMARK_KEY,
                &self.resume.notes_to.to_string(),
            )?;
            meta_set(
                &transaction,
                TASKS_WATERMARK_KEY,
                &self.resume.tasks_to.to_string(),
            )?;
            self.notes_tie.apply(&transaction, NOTES_TIE_KEY)?;
            self.tasks_tie.apply(&transaction, TASKS_TIE_KEY)?;
        }
        transaction
            .execute("DELETE FROM index_meta WHERE key = ?1", params![RESUME_KEY])
            .map_err(failed)?;
        let seq = count_commit(&transaction)?;
        let inbox_wm = meta_number(&transaction, INBOX_WATERMARK_KEY)?;
        let pdf_highlights_wm = meta_number(&transaction, PDF_HIGHLIGHTS_WATERMARK_KEY)?;
        let canvas_refs_wm = meta_number(&transaction, CANVAS_HIGHLIGHT_REFS_WATERMARK_KEY)?;
        data_tx.commit().map_err(failed)?;
        transaction.commit().map_err(failed)?;
        if self.resume.failed {
            return Err(self.failure.take().unwrap_or_else(|| StorageError::Failed {
                what: "a row of this reindex pass failed to index in an earlier run; the \
                       watermarks were not moved"
                    .to_owned(),
            }));
        }
        self.committed_index = Some(IndexState {
            data_version: self.resume.version,
            index_version: self.resume.index_version,
            seq: Some(seq),
            notes_watermark: Some(self.resume.notes_to),
            tasks_watermark: Some(self.resume.tasks_to),
            inbox_watermark: inbox_wm,
            pdf_highlights_watermark: pdf_highlights_wm,
            canvas_refs_watermark: canvas_refs_wm,
        });
        Ok(Step::Done(std::mem::take(&mut self.done)))
    }
}

fn count_commit(index: &Connection) -> Result<String, StorageError> {
    let seq = meta_raw(index, SEQ_KEY)?
        .and_then(|raw| raw.parse::<u64>().ok())
        .unwrap_or(0)
        .wrapping_add(1)
        .to_string();
    meta_set(index, SEQ_KEY, &seq)?;
    Ok(seq)
}

fn failed_row(resume: &mut Resume, failure: &mut Option<StorageError>, error: StorageError) {
    resume.failed = true;
    failure.get_or_insert(error);
}

fn replaced(
    index: &Connection,
    table: &str,
    old: &[i64],
    write: impl FnOnce() -> Result<(), StorageError>,
) -> Result<(), StorageError> {
    index
        .execute_batch("SAVEPOINT reindex_row")
        .map_err(failed)?;
    let written = (|| {
        let mut delete = index
            .prepare_cached(&format!("DELETE FROM {table} WHERE rowid = ?1"))
            .map_err(failed)?;
        for rowid in old {
            delete.execute(params![rowid]).map_err(failed)?;
        }
        write()
    })();
    let end = match &written {
        Ok(()) => "RELEASE reindex_row",
        Err(_) => "ROLLBACK TO reindex_row; RELEASE reindex_row",
    };
    index.execute_batch(end).map_err(failed)?;
    written
}

/// Brings `index.db` up to date with `data.db`, incrementally where it can,
/// reading no vault file ([`ReindexPass::plan`]'s `files`).
pub fn reindex(
    data: &Connection,
    index: &Connection,
    now_ms: i64,
) -> Result<Reindexed, StorageError> {
    reindex_until(data, index, None, now_ms, &|| false).map(|done| done.unwrap_or_default())
}

/// [`reindex`] that `stop` can end between two rows, on connections the caller holds for the
/// whole pass.
pub fn reindex_until(
    data: &Connection,
    index: &Connection,
    files: Option<Arc<dyn VaultFiles>>,
    now_ms: i64,
    stop: &dyn Fn() -> bool,
) -> Result<Option<Reindexed>, StorageError> {
    let mut links = LinkChanges::default();
    loop {
        let mut pass = ReindexPass::plan(data, index, files.clone())?;
        if pass.is_noop() {
            return Ok(Some(Reindexed {
                links,
                ..Reindexed::default()
            }));
        }
        loop {
            match pass.batch(data, index, now_ms, stop)? {
                Step::More => {}
                Step::Done(mut done) => {
                    links.extend(std::mem::take(&mut done.links));
                    done.links = links;
                    return Ok(Some(done));
                }
                Step::Stopped => return Ok(None),
                Step::Stale => {
                    links.extend(pass.take_links());
                    break;
                }
            }
        }
    }
}
