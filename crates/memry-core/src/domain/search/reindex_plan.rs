//! Planning phase for [`super::reindex_pass::ReindexPass`]: fast in-process dirty-rowid
//! planning with fallback to durable SQL watermark + boundary-hash planning.

use std::sync::Arc;

use rusqlite::Connection;

use crate::api::errors::StorageError;
use crate::storage::change_log::{ChangeCursor, ChangeDelta};
use crate::sync::attachments::queue::VaultFiles;

use super::failed;
use super::inbox::INBOX_WATERMARK_KEY;
use super::maintenance::{
    DATA_VERSION_KEY, NOTES_WATERMARK_KEY, Reindexed, STAMPS_KEY, STAMPS_VERSION,
    TASKS_WATERMARK_KEY, meta_number, meta_raw,
};
use super::pdf_highlights::{CANVAS_HIGHLIGHT_REFS_WATERMARK_KEY, PDF_HIGHLIGHTS_WATERMARK_KEY};
use super::reindex_pass::{Planned, RESUME_KEY, ReindexPass, Resume, SEQ_KEY};
use super::watermarks::{
    CANVAS_HIGHLIGHT_REFS_TIE_KEY, INBOX_TIE_KEY, NOTES_TIE_KEY, PDF_HIGHLIGHTS_TIE_KEY,
    TASKS_TIE_KEY, TieUpdate, WatermarkStarts, add_unfed_markdown_notes, canvas_candidates_since,
    fts_rows_for, inbox_candidates_since, note_candidates_since, pdf_highlight_candidates_since,
    resolve_dirty_rowids, task_candidates_since,
};

/// Durable `index.db` metadata snapshot used to validate an in-process [`SyncedAnchor`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct IndexState {
    pub(crate) data_version: i64,
    pub(crate) index_version: i64,
    pub(crate) seq: Option<String>,
    pub(crate) notes_watermark: Option<i64>,
    pub(crate) tasks_watermark: Option<i64>,
    pub(crate) inbox_watermark: Option<i64>,
    pub(crate) pdf_highlights_watermark: Option<i64>,
    pub(crate) canvas_refs_watermark: Option<i64>,
}

/// Last known synchronized state between `data.db` (`ChangeCursor`) and `index.db` (`IndexState`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SyncedAnchor {
    pub(crate) data_cursor: ChangeCursor,
    pub(crate) index: IndexState,
    pub(crate) has_files: bool,
}

impl ReindexPass {
    /// Plans a pass, or the rest of a stopped one: reads only, so `data` and `index` may be
    /// readers and no writer waits on the walk of the vault's changes.
    pub fn plan(
        data: &Connection,
        index: &Connection,
        files: Option<Arc<dyn VaultFiles>>,
    ) -> Result<Self, StorageError> {
        Self::plan_with_delta(data, index, files, None, ChangeDelta::FullScan(None))
    }

    /// Reads the durable [`IndexState`] metadata needed to validate an in-process anchor.
    pub(crate) fn read_index_state(
        data: &Connection,
        index: &Connection,
    ) -> Result<IndexState, StorageError> {
        Ok(IndexState {
            data_version: user_version(data)?,
            index_version: user_version(index)?,
            seq: meta_raw(index, SEQ_KEY)?,
            notes_watermark: meta_number(index, NOTES_WATERMARK_KEY)?,
            tasks_watermark: meta_number(index, TASKS_WATERMARK_KEY)?,
            inbox_watermark: meta_number(index, INBOX_WATERMARK_KEY)?,
            pdf_highlights_watermark: meta_number(index, PDF_HIGHLIGHTS_WATERMARK_KEY)?,
            canvas_refs_watermark: meta_number(index, CANVAS_HIGHLIGHT_REFS_WATERMARK_KEY)?,
        })
    }

    /// Plans a pass using an optional in-process [`ChangeDelta`] from `Db`'s change log.
    /// Falls back cleanly to the durable SQL watermark scan whenever `anchor` does not match
    /// `index_meta`, a resume point exists, or `delta` is [`ChangeDelta::FullScan`].
    pub(crate) fn plan_with_delta(
        data: &Connection,
        index: &Connection,
        files: Option<Arc<dyn VaultFiles>>,
        anchor: Option<&SyncedAnchor>,
        delta: ChangeDelta,
    ) -> Result<Self, StorageError> {
        let state = Self::read_index_state(data, index)?;
        let version = state.data_version;
        let index_version = state.index_version;
        let expect = (
            meta_raw(index, RESUME_KEY)?,
            meta_raw(index, NOTES_WATERMARK_KEY)?,
            state.seq.clone(),
        );
        let notes_watermark = state.notes_watermark;
        let tasks_watermark = state.tasks_watermark;
        let inbox_watermark = state.inbox_watermark;
        let pdf_highlights_watermark = state.pdf_highlights_watermark;
        let canvas_refs_watermark = state.canvas_refs_watermark;
        let needs_full = meta_number(index, DATA_VERSION_KEY)? != Some(version)
            || meta_number(index, STAMPS_KEY)? != Some(STAMPS_VERSION)
            || notes_watermark.is_none()
            || tasks_watermark.is_none();

        let has_files = cfg!(feature = "markdown") && files.is_some();
        let anchor_valid = !needs_full
            && expect.0.is_none()
            && inbox_watermark.is_some()
            && pdf_highlights_watermark.is_some()
            && canvas_refs_watermark.is_some()
            && anchor.is_some_and(|a| a.index == state && a.has_files == has_files);

        if anchor_valid {
            match delta {
                ChangeDelta::Unchanged(cursor) => {
                    return Ok(Self::noop_pass(
                        version,
                        index_version,
                        notes_watermark.unwrap_or(0),
                        tasks_watermark.unwrap_or(0),
                        expect,
                        files,
                        Some(cursor),
                        state,
                    ));
                }
                ChangeDelta::Rows { cursor, rows } => {
                    let notes_from = notes_watermark.unwrap_or(0);
                    let tasks_from = tasks_watermark.unwrap_or(0);
                    let inbox_from = inbox_watermark.unwrap_or(0);
                    let pdf_highlights_from = pdf_highlights_watermark.unwrap_or(0);
                    let canvases_from = canvas_refs_watermark.unwrap_or(0);
                    let dirty = resolve_dirty_rowids(
                        data,
                        &rows,
                        WatermarkStarts {
                            notes: notes_from,
                            tasks: tasks_from,
                            inbox: inbox_from,
                            pdf_highlights: pdf_highlights_from,
                            canvases: canvases_from,
                        },
                        has_files,
                    )?;
                    let skip_anchor = dirty.notes.has_null_stamp
                        || dirty.notes.has_unfed_file
                        || dirty.tasks.has_null_stamp
                        || dirty.inbox.has_null_stamp
                        || dirty.pdf_highlights.has_null_stamp
                        || dirty.canvases.has_null_stamp;
                    if dirty.notes.ids.is_empty()
                        && dirty.tasks.ids.is_empty()
                        && dirty.inbox.ids.is_empty()
                        && dirty.pdf_highlights.ids.is_empty()
                        && dirty.canvases.ids.is_empty()
                        && !skip_anchor
                    {
                        return Ok(Self::noop_pass(
                            version,
                            index_version,
                            notes_from,
                            tasks_from,
                            expect,
                            files,
                            Some(cursor),
                            state,
                        ));
                    }
                    let notes_rows =
                        fts_rows_for(index, "fts_notes_content", &dirty.notes.ids, false)?;
                    let tasks_rows =
                        fts_rows_for(index, "fts_tasks_content", &dirty.tasks.ids, false)?;
                    let resume = Resume {
                        version,
                        index_version,
                        stamps: STAMPS_VERSION,
                        full: false,
                        notes_from,
                        notes_to: dirty.notes.high.max(notes_from),
                        tasks_from,
                        tasks_to: dirty.tasks.high.max(tasks_from),
                        notes_after: None,
                        notes_done: dirty.notes.ids.is_empty(),
                        tasks_after: None,
                        failed: false,
                    };
                    return Ok(Self::from_parts(
                        Reindexed::default(),
                        resume,
                        Planned::new(dirty.notes.ids, None, false, notes_rows),
                        Planned::new(dirty.tasks.ids, None, false, tasks_rows),
                        dirty.notes.tie,
                        dirty.tasks.tie,
                        Some(dirty.inbox),
                        Some(dirty.pdf_highlights),
                        Some(dirty.canvases),
                        expect,
                        files,
                        false,
                        Some(cursor),
                        skip_anchor,
                        None,
                    ));
                }
                ChangeDelta::FullScan(_) => {}
            }
        }

        let planned_cursor = match delta {
            ChangeDelta::Unchanged(c) | ChangeDelta::Rows { cursor: c, .. } => Some(c),
            ChangeDelta::FullScan(c) => c,
        };

        let resume = expect
            .0
            .as_deref()
            .and_then(|raw| serde_json::from_str::<Resume>(raw).ok())
            .filter(|resume| {
                resume.version == version
                    && resume.index_version == index_version
                    && resume.stamps == STAMPS_VERSION
                    && resume.full == needs_full
                    && (resume.full
                        || (notes_watermark == Some(resume.notes_from)
                            && tasks_watermark == Some(resume.tasks_from)))
            });
        let resumed = resume.is_some();
        let planned_cursor = if resumed { None } else { planned_cursor };
        let (full, notes_from, tasks_from) = match &resume {
            Some(resume) => (resume.full, resume.notes_from, resume.tasks_from),
            None if needs_full => (true, 0, 0),
            None => (
                false,
                notes_watermark.unwrap_or(0),
                tasks_watermark.unwrap_or(0),
            ),
        };
        let stored_notes_tie = (!full)
            .then(|| meta_raw(index, NOTES_TIE_KEY))
            .transpose()?
            .flatten();
        let stored_tasks_tie = (!full)
            .then(|| meta_raw(index, TASKS_TIE_KEY))
            .transpose()?
            .flatten();
        let mut note_cands =
            note_candidates_since(data, notes_from, stored_notes_tie.as_deref(), full)?;
        add_unfed_markdown_notes(data, &mut note_cands, has_files)?;
        let task_cands =
            task_candidates_since(data, tasks_from, stored_tasks_tie.as_deref(), full)?;
        let inbox_cands = match inbox_watermark {
            Some(inbox_from) if !full => {
                let stored_inbox_tie = meta_raw(index, INBOX_TIE_KEY)?;
                Some(inbox_candidates_since(
                    data,
                    inbox_from,
                    stored_inbox_tie.as_deref(),
                    false,
                )?)
            }
            _ => None,
        };
        let pdf_highlight_cands = match pdf_highlights_watermark {
            Some(from) if !full => {
                let stored_tie = meta_raw(index, PDF_HIGHLIGHTS_TIE_KEY)?;
                Some(pdf_highlight_candidates_since(
                    data,
                    from,
                    stored_tie.as_deref(),
                    false,
                )?)
            }
            _ => None,
        };
        let canvas_cands = match canvas_refs_watermark {
            Some(from) if !full => {
                let stored_tie = meta_raw(index, CANVAS_HIGHLIGHT_REFS_TIE_KEY)?;
                Some(canvas_candidates_since(
                    data,
                    from,
                    stored_tie.as_deref(),
                    false,
                )?)
            }
            _ => None,
        };
        let skip_anchor = note_cands.has_null_stamp
            || note_cands.has_unfed_file
            || task_cands.has_null_stamp
            || inbox_cands.as_ref().is_some_and(|c| c.has_null_stamp)
            || pdf_highlight_cands
                .as_ref()
                .is_some_and(|c| c.has_null_stamp)
            || canvas_cands.as_ref().is_some_and(|c| c.has_null_stamp);

        let resume = resume.unwrap_or_else(|| Resume {
            version,
            index_version,
            stamps: STAMPS_VERSION,
            full,
            notes_from,
            notes_to: note_cands.high.max(notes_from),
            tasks_from,
            tasks_to: task_cands.high.max(tasks_from),
            notes_after: None,
            notes_done: false,
            tasks_after: None,
            failed: false,
        });

        let stream_noop = |cands: Option<&super::watermarks::CandidateSet>, wm: Option<i64>| {
            cands.is_some_and(|c| {
                c.ids.is_empty() && wm.is_some_and(|w| c.high <= w) && c.tie == TieUpdate::Keep
            })
        };
        let noop = !resume.full
            && expect.0.is_none()
            && note_cands.ids.is_empty()
            && task_cands.ids.is_empty()
            && stream_noop(inbox_cands.as_ref(), inbox_watermark)
            && stream_noop(pdf_highlight_cands.as_ref(), pdf_highlights_watermark)
            && stream_noop(canvas_cands.as_ref(), canvas_refs_watermark)
            && resume.notes_to == notes_from
            && resume.tasks_to == tasks_from
            && note_cands.tie == TieUpdate::Keep
            && task_cands.tie == TieUpdate::Keep;

        if noop {
            return Ok(Self::from_parts(
                Reindexed::default(),
                resume,
                Planned::empty(),
                Planned::empty(),
                TieUpdate::Keep,
                TieUpdate::Keep,
                inbox_cands,
                pdf_highlight_cands,
                canvas_cands,
                expect,
                files,
                true,
                planned_cursor,
                skip_anchor,
                Some(state),
            ));
        }

        let notes = if resume.notes_done {
            Planned::empty()
        } else {
            let rows = fts_rows_for(index, "fts_notes_content", &note_cands.ids, resume.full)?;
            Planned::new(
                note_cands.ids,
                resume.notes_after.as_deref(),
                resume.full,
                rows,
            )
        };
        let tasks = {
            let rows = fts_rows_for(index, "fts_tasks_content", &task_cands.ids, resume.full)?;
            Planned::new(
                task_cands.ids,
                resume.tasks_after.as_deref(),
                resume.full,
                rows,
            )
        };
        let notes_tie = if resumed {
            TieUpdate::Clear
        } else {
            note_cands.tie
        };
        let tasks_tie = if resumed {
            TieUpdate::Clear
        } else {
            task_cands.tie
        };
        Ok(Self::from_parts(
            Reindexed {
                full: resume.full,
                ..Reindexed::default()
            },
            resume,
            notes,
            tasks,
            notes_tie,
            tasks_tie,
            inbox_cands,
            pdf_highlight_cands,
            canvas_cands,
            expect,
            files,
            false,
            planned_cursor,
            skip_anchor,
            None,
        ))
    }

    #[allow(clippy::too_many_arguments)]
    fn noop_pass(
        version: i64,
        index_version: i64,
        notes_from: i64,
        tasks_from: i64,
        expect: (Option<String>, Option<String>, Option<String>),
        files: Option<Arc<dyn VaultFiles>>,
        planned_cursor: Option<ChangeCursor>,
        state: IndexState,
    ) -> Self {
        Self::from_parts(
            Reindexed::default(),
            Resume {
                version,
                index_version,
                stamps: STAMPS_VERSION,
                full: false,
                notes_from,
                notes_to: notes_from,
                tasks_from,
                tasks_to: tasks_from,
                notes_after: None,
                notes_done: true,
                tasks_after: None,
                failed: false,
            },
            Planned::empty(),
            Planned::empty(),
            TieUpdate::Keep,
            TieUpdate::Keep,
            None,
            None,
            None,
            expect,
            files,
            true,
            planned_cursor,
            false,
            Some(state),
        )
    }
}

fn user_version(conn: &Connection) -> Result<i64, StorageError> {
    conn.query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(failed)
}
