//! The iOS Task command and its session-local history. The block, task, and
//! outbox commit together; the history receipts themselves are never stored.

use rusqlite::Connection;

use crate::api::errors::StorageError;
use crate::api::tasks::Tasks;
use crate::api::tasks_write::{after, now_ms};
use crate::crdt::blocks::{Block, extract_blocks};
use crate::crdt::body_edit::{self, BlockEdit};
use crate::domain::notes::failed;
use crate::domain::tasks::{self, NewTask, TaskDetails, TaskPatch, TaskWrite};
use crate::domain::{body_write, note_tasks, projects, task_records};
use crate::storage::{nested_tx, repositories::sync_items};

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct NoteTaskCommand {
    pub note_id: String,
    pub before: Block,
    pub after: Block,
    pub before_snapshot: String,
    pub after_snapshot: String,
    pub task: Option<NoteTaskCommandTask>,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct NoteTaskCommandTask {
    pub id: String,
    pub revision: String,
}

#[uniffi::export]
impl Tasks {
    /// Admits exactly the block the editor saw. The typing base can be older
    /// than that read; merge only the change from that base before converting.
    /// An empty title starts a checkbox draft without creating a task.
    pub fn apply_note_task_command(
        &self,
        note_id: String,
        expected: Block,
        text: String,
        base: String,
        local_now: String,
    ) -> Result<Option<NoteTaskCommand>, StorageError> {
        let device = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            let Some(id) = expected.id.as_deref() else {
                return Ok(None);
            };
            let tx = nested_tx::begin(conn).map_err(failed)?;
            body_write::refuse_locked(&tx, &note_id).map_err(crdt_failed)?;
            let now = now_ms();
            let step = note_tasks::write_body(&tx, &note_id, &device, now, |document| {
                let blocks = extract_blocks(document)?;
                let Some(live) = find(&blocks, id) else {
                    return Ok(None);
                };
                if live != &expected
                    || !matches!(
                        live.kind.as_str(),
                        "paragraph"
                            | "heading"
                            | "bulletListItem"
                            | "numberedListItem"
                            | "checkListItem"
                            | "toggleListItem"
                            | "quote"
                            | "callout"
                    )
                    || live.props.iter().any(|prop| {
                        (prop.name == "canceled" && prop.value == "true")
                            || (prop.name == "taskId" && !prop.value.is_empty())
                    })
                    || note_tasks::carries_task_link(live)
                {
                    return Ok(None);
                }
                body_edit::apply(
                    document,
                    &BlockEdit::ReplaceText {
                        block_id: id.to_owned(),
                        text,
                        base: Some(base),
                    },
                )?;
                let blocks = extract_blocks(document)?;
                let Some(index) = blocks
                    .iter()
                    .position(|block| block.id.as_deref() == Some(id))
                else {
                    return Ok(None);
                };
                let before = blocks[index].clone();
                let before_snapshot = body_edit::snapshot_block(document, id)?;
                let empty = before.inline.iter().all(|run| run.text.trim().is_empty());
                let task = if empty {
                    if before.kind != "checkListItem" {
                        body_edit::apply(
                            document,
                            &BlockEdit::TurnInto {
                                block_id: id.to_owned(),
                                kind: "checkListItem".into(),
                            },
                        )?;
                    }
                    None
                } else {
                    // The explicit command uses checkbox filing rules without
                    // persisting an intermediate checkbox.
                    let Some(candidate) = note_tasks::command_conversion(&blocks, index) else {
                        return Ok(None);
                    };
                    let Some(task_id) =
                        create_task(&tx, &note_id, &candidate, &local_now, &device, now)?
                    else {
                        return Ok(None);
                    };
                    note_tasks::write_task_line(document, &candidate, &task_id)?;
                    Some(task_revision(&tx, task_id)?)
                };
                let Some(after) = find(&extract_blocks(document)?, id).cloned() else {
                    return Ok(None);
                };
                Ok(Some(NoteTaskCommand {
                    note_id: note_id.clone(),
                    before,
                    after,
                    before_snapshot,
                    after_snapshot: body_edit::snapshot_block(document, id)?,
                    task,
                }))
            })
            .map_err(crdt_failed)?
            .flatten();
            if step.is_some() {
                tx.commit().map_err(failed)?;
            }
            Ok(step)
        })
    }

    /// Undo tombstones precisely the task this editor created; redo restores
    /// the same id. Refuse stale history rather than discarding later changes.
    pub fn replay_note_task_command(
        &self,
        note_id: String,
        mut step: NoteTaskCommand,
        undo: bool,
    ) -> Result<Option<NoteTaskCommand>, StorageError> {
        let device = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            if step.note_id != note_id {
                return Ok(None);
            }
            let (expected, snapshot) = if undo {
                (&step.after, &step.before_snapshot)
            } else {
                (&step.before, &step.after_snapshot)
            };
            let Some(id) = expected.id.as_deref() else {
                return Ok(None);
            };
            let tx = nested_tx::begin(conn).map_err(failed)?;
            body_write::refuse_locked(&tx, &note_id).map_err(crdt_failed)?;
            let now = now_ms();
            let mut effects = None;
            let applied = note_tasks::write_body(&tx, &note_id, &device, now, |document| {
                let blocks = extract_blocks(document)?;
                let Some(index) = blocks
                    .iter()
                    .position(|block| block.id.as_deref() == Some(id))
                else {
                    return Ok(false);
                };
                if &blocks[index] != expected {
                    return Ok(false);
                }
                if let Some(task) = &mut step.task {
                    let Some(row) = sync_items::load(&tx, tasks::ITEM_TYPE, &task.id)? else {
                        return Ok(false);
                    };
                    if row.clock.as_deref() != Some(&task.revision)
                        || row.deleted_at.is_some() == undo
                        || note_tasks::task_lines(&blocks)
                            .iter()
                            .any(|line| line.task_id == task.id && line.block_id != id)
                        || (undo && !tasks::list::subtasks(&tx, &task.id)?.is_empty())
                    {
                        return Ok(false);
                    }
                    if !undo {
                        let parent = step
                            .after
                            .props
                            .iter()
                            .find(|prop| prop.name == "parentTaskId" && !prop.value.is_empty())
                            .map(|prop| prop.value.as_str());
                        let Some(candidate) = note_tasks::command_conversion(&blocks, index) else {
                            return Ok(false);
                        };
                        if candidate.parent_task_id.as_deref() != parent {
                            return Ok(false);
                        }
                        if let Some(parent) = parent
                            && task_records::get(&tx, parent)?.is_none()
                        {
                            return Ok(false);
                        }
                    }
                    let mut before = std::collections::HashMap::new();
                    let write = if undo {
                        let Some(record) = task_records::get(&tx, &task.id)? else {
                            return Ok(false);
                        };
                        if record.source_note_id.as_deref() != Some(note_id.as_str()) {
                            return Ok(false);
                        }
                        before.insert(task.id.clone(), (note_id.clone(), record.title));
                        tasks::undo(
                            &tx,
                            &TaskWrite {
                                created: vec![task.id.clone()],
                                ..TaskWrite::default()
                            },
                            &device,
                            now,
                        )?
                    } else {
                        tasks::restore(&tx, std::slice::from_ref(&task.id), &device, now)?
                    };
                    if (undo && write.deleted.is_empty()) || (!undo && write.created.is_empty()) {
                        return Ok(false);
                    }
                    effects = Some((write, before));
                    *task = task_revision(&tx, task.id.clone())?;
                }
                body_edit::apply(
                    document,
                    &BlockEdit::RestoreBlock {
                        snapshot: snapshot.clone(),
                    },
                )?;
                Ok(true)
            })
            .map_err(crdt_failed)?;
            if applied != Some(true) {
                return Ok(None);
            }
            if let Some((write, before)) = effects {
                after(&tx, &write, &before, &device, now);
            }
            tx.commit().map_err(failed)?;
            Ok(Some(step))
        })
    }
}

fn find<'a>(blocks: &'a [Block], id: &str) -> Option<&'a Block> {
    blocks.iter().find(|block| block.id.as_deref() == Some(id))
}

fn crdt_failed(error: crate::crdt::errors::CrdtError) -> StorageError {
    match error {
        crate::crdt::errors::CrdtError::Storage { source } => source,
        other => StorageError::Failed {
            what: other.to_string(),
        },
    }
}

fn task_revision(conn: &Connection, id: String) -> Result<NoteTaskCommandTask, StorageError> {
    let revision = sync_items::load(conn, tasks::ITEM_TYPE, &id)?
        .and_then(|row| row.clock)
        .ok_or_else(|| StorageError::Failed {
            what: "task command did not store a revision".into(),
        })?;
    Ok(NoteTaskCommandTask { id, revision })
}

pub(crate) fn create_task(
    conn: &Connection,
    note_id: &str,
    candidate: &note_tasks::ChecklistConversion,
    local_now: &str,
    device: &str,
    now: i64,
) -> Result<Option<String>, StorageError> {
    let parent_project = match &candidate.parent_task_id {
        Some(parent) => task_records::get(conn, parent)?.map(|task| task.project_id),
        None => None,
    };
    let Some(project_id) =
        note_tasks::resolve_note_task_project(&note_tasks::NoteTaskProjectInput {
            parent_task_project_id: parent_project.as_deref(),
            quick_add_project_id: None,
            note_project_ids: &note_tasks::note_project_ids(conn, note_id)?,
            settings_default_project_id: crate::domain::task_settings::read(conn)?
                .default_project_id
                .as_deref(),
            projects: &projects::list(conn, false)?,
        })
    else {
        return Ok(None);
    };
    TaskPatch {
        title: Some(candidate.text.clone()),
        ..TaskPatch::default()
    }
    .validate()?;
    let task_id = tasks::new_task_id();
    tasks::create_detailed(
        conn,
        &NewTask {
            id: &task_id,
            title: &candidate.text,
            project_id: &project_id,
            due_date: None,
            due_time: None,
            priority: 0,
            repeat_config: None,
            tags: &[],
        },
        &TaskDetails {
            parent_id: candidate.parent_task_id.as_deref(),
            linked_note_ids: &[note_id.to_owned()],
            source_note_id: Some(note_id),
            ..TaskDetails::default()
        },
        device,
        now,
    )?
    .acknowledge();
    let created = TaskWrite {
        created: vec![task_id.clone()],
        ..TaskWrite::default()
    };
    after(conn, &created, &Default::default(), device, now);
    if candidate.checked {
        let done = tasks::complete(
            conn,
            &task_id,
            super::task_extras::local(local_now)?,
            device,
            now,
        )?;
        after(conn, &done.write, &Default::default(), device, now);
    }
    Ok(Some(task_id))
}
