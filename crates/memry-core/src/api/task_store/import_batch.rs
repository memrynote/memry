//! Chunked task writes for bulk imports: runs a slice of task creates,
//! completions and archives inside one `BEGIN IMMEDIATE ... COMMIT` transaction,
//! each operation isolated in its own savepoint so one refusal or SQLite fault
//! rolls back only that operation, followed by one shared [`after`] bookkeeping
//! pass.

use std::collections::HashMap;

use serde_json::json;

use super::TaskStore;
use super::writes::{NewDesktopTask, create_in, found};
use crate::api::errors::StorageError;
use crate::api::tasks_write::{after, now_iso, now_ms};
use crate::domain::calendar::LocalDateTime;
use crate::domain::notes::failed;
use crate::domain::tasks::{self, Completing, TaskWrite};
use crate::storage::nested_tx;

/// One task write queued by a bulk importer.
#[derive(Debug, Clone)]
pub enum ImportTaskOp {
    /// Create a task under pre-minted `id` (the id was already returned to the
    /// importer so subtasks and follow-up writes can reference it).
    Create {
        id: String,
        task: Box<NewDesktopTask>,
    },
    /// `completeTask({ id, completedAt, recordOnly: true })`.
    Complete {
        id: String,
        completed_at: Option<String>,
        local_now: LocalDateTime,
    },
    /// `archiveTask(id)`.
    Archive { id: String },
}

/// Outcome of one [`ImportTaskOp`] inside [`TaskStore::apply_import_batch`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ImportTaskOutcome {
    Created { id: String, has_tags: bool },
    Completed { id: String },
    Archived { id: String },
    Refused(String),
    Failed(String),
}

impl TaskStore {
    /// Applies `ops` in one writer transaction with one [`after`] bookkeeping pass.
    ///
    /// Each op runs through the same core write (`create_detailed`, `complete_with`,
    /// `write_fields`) inside its own savepoint (`nested_tx::begin`), producing the
    /// exact same rows in `sync_items`, `tasks`, `task_tags`, `task_links`, `outbox`,
    /// `calendar_push_queue`, and `task_activity` as single-op execution.
    pub fn apply_import_batch(
        &self,
        ops: Vec<ImportTaskOp>,
        allow_nested: bool,
    ) -> Result<Vec<ImportTaskOutcome>, StorageError> {
        if ops.is_empty() {
            return Ok(Vec::new());
        }
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            let now = now_ms();
            let (outcomes, notes) = {
                let tx = nested_tx::begin(conn).map_err(failed)?;
                let mut combined = TaskWrite::default();
                let mut outcomes = Vec::with_capacity(ops.len());

                for op in ops {
                    match op {
                        ImportTaskOp::Create { id, task } => {
                            let has_tags = !task.tags.is_empty();
                            match create_in(&tx, &id, *task, allow_nested, &device_id, now) {
                                Ok(Ok(())) => {
                                    combined.created.push(id.clone());
                                    outcomes.push(ImportTaskOutcome::Created { id, has_tags });
                                }
                                Ok(Err(refusal)) => {
                                    outcomes.push(ImportTaskOutcome::Refused(
                                        refusal.error_key().to_owned(),
                                    ));
                                }
                                Err(error) => {
                                    if tx.is_autocommit() {
                                        return Err(error);
                                    }
                                    outcomes.push(ImportTaskOutcome::Failed(error.to_string()));
                                }
                            }
                        }
                        ImportTaskOp::Complete {
                            id,
                            completed_at,
                            local_now,
                        } => {
                            let how = Completing {
                                subtasks: false,
                                roll: false,
                                completed_at,
                                stamp_done: true,
                            };
                            match found(tasks::complete_with(
                                &tx, &id, local_now, &how, &device_id, now,
                            )) {
                                Ok(Some(done)) => {
                                    combined.changed.extend(done.write.changed);
                                    combined.created.extend(done.write.created);
                                    outcomes.push(ImportTaskOutcome::Completed { id });
                                }
                                Ok(None) => {
                                    outcomes.push(ImportTaskOutcome::Refused(
                                        "Task not found".to_owned(),
                                    ));
                                }
                                Err(error) => {
                                    if tx.is_autocommit() {
                                        return Err(error);
                                    }
                                    outcomes.push(ImportTaskOutcome::Failed(error.to_string()));
                                }
                            }
                        }
                        ImportTaskOp::Archive { id } => {
                            let at = json!(now_iso(now));
                            match found(tasks::write_fields(
                                &tx,
                                &id,
                                vec![("archivedAt".to_owned(), at)],
                                &device_id,
                                now,
                            )) {
                                Ok(Some(write)) => {
                                    combined.changed.extend(write.changed);
                                    outcomes.push(ImportTaskOutcome::Archived { id });
                                }
                                Ok(None) => {
                                    outcomes.push(ImportTaskOutcome::Refused(
                                        "Task not found".to_owned(),
                                    ));
                                }
                                Err(error) => {
                                    if tx.is_autocommit() {
                                        return Err(error);
                                    }
                                    outcomes.push(ImportTaskOutcome::Failed(error.to_string()));
                                }
                            }
                        }
                    }
                }

                // Import batches never delete tasks, so `before` (used only for
                // deleted tasks' source-note lookup) is empty.
                let notes = if combined.is_empty() {
                    Vec::new()
                } else {
                    after(&tx, &combined, &HashMap::new(), &device_id, now).1
                };
                tx.commit().map_err(failed)?;
                (outcomes, notes)
            };
            self.follow.reached(notes);
            Ok(outcomes)
        })
    }
}
