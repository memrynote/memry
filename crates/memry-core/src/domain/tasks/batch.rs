//! Writes that touch more than one task, as **one** transaction.
//!
//! Completing a parent completes its open subtasks; completing a repeating
//! task closes it and creates the next occurrence; a bulk action edits every
//! selected task. Each of those is one user action, so each is one
//! transaction: every payload merge and every outbox row commits together or
//! not at all (FR-030), exactly as the single-task writes in [`super`] do
//! through [`crate::sync::outbox::commit`].
//!
//! [`TaskWrite`] is what such a write reports back: the prior value of every
//! field it changed, and the ids it created and deleted — what a shell needs
//! to show the result and to offer an undo ([`undo`]).

use std::collections::HashMap;

use rusqlite::Connection;
use serde_json::{Map, Value};

use crate::api::errors::StorageError;
use crate::storage::nested_tx;
use crate::storage::repositories::schema::Object;
use crate::storage::repositories::{Change, StoredPayload, sync_items};
use crate::sync::clock::clock_total;
use crate::sync::field_merge::TASK_SYNCABLE_FIELDS;
use crate::sync::{outbox, versioned};

use super::super::notes::{clock_in, failed, insert_local, iso, tombstone_local};
use super::super::projects;
use super::super::recreate::write_over_tombstone;
use super::create::seeded;
use super::model::{ProjectStatuses, find_live, new_task_id};
use super::structure::{SubtaskDisposal, delete_in};
use super::{ITEM_TYPE, UNCLOCKED_LISTS, edit_merged_in};

/// What one task looked like before a write changed it: each changed field
/// with its **prior** value (`null` when the key was absent or null).
/// `fields` holds only the entries the write changed, each with its prior
/// plain value (`null` when absent), never the stamped `{v,t}` entries.
#[derive(Debug, Clone, PartialEq)]
pub struct Prior {
    pub task_id: String,
    pub fields: Vec<(String, Value)>,
}

/// The result of a task write that may touch several tasks.
///
/// A task edited twice in one write appears twice in `changed`, in write
/// order; [`undo`] replays `changed` newest first, so that is still exact.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct TaskWrite {
    /// Every task the write edited, with the prior value of each field it
    /// actually changed. A field already holding the target value is not a
    /// change and is neither written nor listed.
    pub changed: Vec<Prior>,
    /// Ids of the tasks the write created or restored ([`restore`]), in write
    /// order: what an undo of this write tombstones.
    pub created: Vec<String>,
    /// Ids of the tasks the write tombstoned.
    pub deleted: Vec<String>,
    /// Each tombstoned task's payload as it was just before the delete, so
    /// [`undo`] can bring it back.
    pub removed: Vec<Removed>,
}

/// A deleted task's last live payload, verbatim (unknown keys included, D7).
#[derive(Debug, Clone, PartialEq)]
pub struct Removed {
    pub task_id: String,
    pub payload: Object,
}

impl TaskWrite {
    /// Whether the write changed nothing at all.
    pub fn is_empty(&self) -> bool {
        self.changed.is_empty() && self.created.is_empty() && self.deleted.is_empty()
    }

    /// The edited task ids, each once, in first-edit order.
    pub fn changed_ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = Vec::new();
        for prior in &self.changed {
            if !ids.contains(&prior.task_id) {
                ids.push(prior.task_id.clone());
            }
        }
        ids
    }
}

/// One open transaction plus the report of what it wrote.
pub(super) struct Batch<'c> {
    tx: nested_tx::NestedTx<'c>,
    device_id: String,
    now_ms: i64,
    write: TaskWrite,
    statuses: HashMap<String, ProjectStatuses>,
    all_statuses_loaded: bool,
}

impl<'c> Batch<'c> {
    pub(super) fn open(
        conn: &'c Connection,
        device_id: &str,
        now_ms: i64,
    ) -> Result<Self, StorageError> {
        Ok(Self {
            tx: nested_tx::begin(conn).map_err(failed)?,
            device_id: device_id.to_owned(),
            now_ms,
            write: TaskWrite::default(),
            statuses: HashMap::new(),
            all_statuses_loaded: false,
        })
    }

    /// Cached statuses for `project_id`. Loads one project on the first miss
    /// and all live projects in one query if a batch spans multiple projects.
    pub(super) fn project_statuses(
        &mut self,
        project_id: &str,
    ) -> Result<ProjectStatuses, StorageError> {
        if let Some(cached) = self.statuses.get(project_id) {
            return Ok(cached.clone());
        }
        if self.all_statuses_loaded {
            return Ok(ProjectStatuses::default());
        }
        if self.statuses.is_empty() {
            let loaded = ProjectStatuses::load(&self.tx, project_id)?;
            self.statuses.insert(project_id.to_owned(), loaded.clone());
            return Ok(loaded);
        }
        let mut grouped: HashMap<String, Vec<projects::Status>> = HashMap::new();
        for status in projects::all_statuses(&self.tx)? {
            grouped
                .entry(status.project_id.clone())
                .or_default()
                .push(status);
        }
        self.statuses = grouped
            .into_iter()
            .map(|(pid, list)| (pid, ProjectStatuses::from_list(list)))
            .collect();
        self.all_statuses_loaded = true;
        Ok(self.statuses.get(project_id).cloned().unwrap_or_default())
    }

    pub(super) fn conn(&self) -> &Connection {
        &self.tx
    }

    pub(super) fn now_ms(&self) -> i64 {
        self.now_ms
    }

    pub(super) fn device_id(&self) -> &str {
        &self.device_id
    }

    /// Edits one task: drops every change that would not change the stored
    /// value, then — when anything is left — ticks the document clock and the
    /// changed fields' clocks, merges, and queues the outbox row. Returns
    /// whether anything was written. A `fields` change is the whole stamped
    /// map; its record is the cut of the entries it changed ([`fields_cut`]),
    /// so an update's and an undo's records have one shape.
    pub(super) fn edit(
        &mut self,
        task_id: &str,
        changes: Vec<(&'static str, Value)>,
    ) -> Result<bool, StorageError> {
        let Some(stored) = find_live(&self.tx, task_id)? else {
            return Err(StorageError::NotFound {
                what: format!("no task {task_id}"),
            });
        };
        let mut prior = Vec::new();
        let mut effective = Vec::new();
        for (key, value) in changes {
            let before = stored.value(key);
            if before == value {
                continue;
            }
            let before = if key == "fields" {
                fields_cut(stored.object.get("fields"), &value)
            } else {
                before
            };
            prior.push((key.to_owned(), before));
            effective.push((key, Change::Set(value)));
        }
        if effective.is_empty() {
            return Ok(false);
        }
        edit_merged_in(
            &self.tx,
            ITEM_TYPE,
            &TASK_SYNCABLE_FIELDS,
            task_id,
            effective,
            &self.device_id,
            self.now_ms,
        )?;
        outbox::enqueue(
            &self.tx,
            &outbox::Change::upsert(ITEM_TYPE, task_id),
            self.now_ms,
        )?;
        self.write.changed.push(Prior {
            task_id: task_id.to_owned(),
            fields: prior,
        });
        Ok(true)
    }

    /// Inserts a new task payload the caller built and queues it.
    pub(super) fn create(
        &mut self,
        task_id: &str,
        payload: Object,
    ) -> Result<String, StorageError> {
        let stored = insert_local(&self.tx, ITEM_TYPE, task_id, payload, self.now_ms)?;
        outbox::enqueue(
            &self.tx,
            &outbox::Change::upsert(ITEM_TYPE, task_id),
            self.now_ms,
        )?;
        self.write.created.push(task_id.to_owned());
        Ok(stored)
    }

    /// Tombstones one task and queues the delete.
    pub(super) fn delete(&mut self, task_id: &str) -> Result<(), StorageError> {
        if let Some(stored) = find_live(&self.tx, task_id)? {
            self.write.removed.push(Removed {
                task_id: task_id.to_owned(),
                payload: stored.object,
            });
        }
        tombstone_local(&self.tx, ITEM_TYPE, task_id, &self.device_id, self.now_ms)?;
        outbox::enqueue(
            &self.tx,
            &outbox::Change::delete(ITEM_TYPE, task_id),
            self.now_ms,
        )?;
        self.write.deleted.push(task_id.to_owned());
        Ok(())
    }

    /// Brings one tombstoned task back under its own id from the payload the
    /// delete kept, and queues the upsert. A live or unknown id is left alone;
    /// a tombstone without a readable payload is skipped with a log line.
    ///
    /// The clock is [`write_over_tombstone`]'s, strictly after every delete
    /// clock this device knows for the id, so the server takes the upsert over
    /// its tombstone (chapter 05 §5.8) and a peer that applied the delete
    /// applies it. Field clocks keep their pre-delete values: a peer's
    /// concurrent field edit still wins that field (§6.3).
    pub(super) fn restore(&mut self, task_id: &str) -> Result<(), StorageError> {
        let Some(row) = sync_items::load(&self.tx, ITEM_TYPE, task_id)? else {
            return Ok(());
        };
        if row.deleted_at.is_none() {
            return Ok(());
        }
        let parsed = row.payload.as_deref().map(StoredPayload::parse);
        let Some(Ok(stored)) = parsed else {
            eprintln!(
                "memry-core: tasks: restore of {task_id} skipped: its tombstone kept no readable payload"
            );
            return Ok(());
        };
        let mut payload = stored.object().clone();
        payload.remove("deletedAt");
        payload.insert("modifiedAt".to_owned(), Value::String(iso(self.now_ms)?));
        write_over_tombstone(
            &self.tx,
            ITEM_TYPE,
            task_id,
            payload,
            &self.device_id,
            self.now_ms,
        )?;
        outbox::enqueue(
            &self.tx,
            &outbox::Change::upsert(ITEM_TYPE, task_id),
            self.now_ms,
        )?;
        self.write.created.push(task_id.to_owned());
        Ok(())
    }

    /// Commits, and only then reports (§C.4: durable before acknowledged).
    pub(super) fn commit(self) -> Result<TaskWrite, StorageError> {
        self.tx.commit().map_err(failed)?;
        Ok(self.write)
    }
}

/// Reverts a [`TaskWrite`] as one new local write: every deleted task comes
/// back, every changed field is set back to its prior value (newest change
/// first) and every created task is tombstoned with its subtasks, as
/// desktop's `deleteTask` takes the branch (#2854).
///
/// A new write, not a rollback: the clocks tick again, so the revert syncs
/// like any other edit. A task that has since been deleted is skipped.
/// `fields` comes back entry by entry, only the entries the write changed,
/// with fresh stamps ([`restamped`]).
///
/// **A deleted task returns under a new id.** A same-id revive is legal
/// (chapter 05 §5.8, #2409) and is [`restore`]; this undo still re-creates
/// the task from its last payload under a new id, as Electron's undo does
/// (`addTask(snapshot)`). Subtasks deleted with their parent come
/// back under the parent's new id, and a prior `parentId` that named a
/// deleted task is rewritten to its new id.
pub fn undo(
    conn: &Connection,
    write: &TaskWrite,
    device_id: &str,
    now_ms: i64,
) -> Result<TaskWrite, StorageError> {
    let mut batch = Batch::open(conn, device_id, now_ms)?;
    let renamed: HashMap<&str, String> = write
        .removed
        .iter()
        .map(|removed| (removed.task_id.as_str(), new_task_id()))
        .collect();
    let remap = |value: &Value| match value.as_str().and_then(|id| renamed.get(id)) {
        Some(id) => Value::String(id.clone()),
        None => value.clone(),
    };
    let (parents, subtasks): (Vec<&Removed>, Vec<&Removed>) =
        write.removed.iter().partition(|removed| {
            !removed
                .payload
                .get("parentId")
                .is_some_and(|p| !p.is_null())
        });
    for removed in parents.into_iter().chain(subtasks) {
        let Some(id) = renamed.get(removed.task_id.as_str()) else {
            continue;
        };
        let mut fields = removed.payload.clone();
        for key in [
            "id",
            "clock",
            "fieldClocks",
            "createdAt",
            "modifiedAt",
            "deletedAt",
        ] {
            fields.remove(key);
        }
        if let Some(parent) = fields.get("parentId").map(&remap) {
            fields.insert("parentId".to_owned(), parent);
        }
        batch.create(id, seeded(fields, device_id, now_ms)?)?;
    }
    for prior in write.changed.iter().rev() {
        let Some(stored) = find_live(batch.conn(), &prior.task_id)? else {
            continue;
        };
        let mut changes = Vec::new();
        for (field, value) in &prior.fields {
            changes.push(match field.as_str() {
                "fields" => ("fields", restamped(&stored.object, value)?),
                "parentId" => ("parentId", remap(value)),
                _ => (restorable_field(field)?, value.clone()),
            });
        }
        batch.edit(&prior.task_id, changes)?;
    }
    for task_id in &write.created {
        delete_in(&mut batch, task_id, SubtaskDisposal::Delete)?;
    }
    batch.commit()
}

/// Undoes a delete: each tombstoned task in `task_ids` comes back under its
/// own id, position, parent, project and links, in one transaction
/// ([`Batch::restore`]). The caller names every id the delete took, subtasks
/// included (a bulk delete's [`TaskWrite::deleted`]).
pub fn restore(
    conn: &Connection,
    task_ids: &[String],
    device_id: &str,
    now_ms: i64,
) -> Result<TaskWrite, StorageError> {
    let mut batch = Batch::open(conn, device_id, now_ms)?;
    for task_id in task_ids {
        batch.restore(task_id)?;
    }
    batch.commit()
}

/// Writes one task's fields in one transaction and reports what they were
/// before, so any edit can be undone the way a batch can (spec 004 TP051).
///
/// Only task fields are accepted (the same list an undo may restore); a field
/// already holding the value is skipped with no clock tick and no outbox row.
/// `fields` is refused: its entries are stamped and undone one by one, which
/// [`super::update::apply`] owns.
pub fn write_fields(
    conn: &Connection,
    task_id: &str,
    changes: Vec<(String, Value)>,
    device_id: &str,
    now_ms: i64,
) -> Result<TaskWrite, StorageError> {
    let mut batch = Batch::open(conn, device_id, now_ms)?;
    let mut typed = Vec::new();
    for (field, value) in changes {
        if field == "fields" {
            return Err(StorageError::Invalid {
                what: "`fields` is written through a task update".to_owned(),
            });
        }
        typed.push((restorable_field(&field)?, value));
    }
    batch.edit(task_id, typed)?;
    batch.commit()
}

/// The entries of a `fields` map an edit changes, each with its prior plain
/// value (`null` when absent): the undo of `fields` touches only these. An
/// entry the edit did not change keeps any later local or peer value; a later
/// edit to an entry the edit did change is overwritten, as by any undo
/// (desktop's undo, `use-undoable-task-actions.ts:379`, checks no clock either)
/// (§6.11.3).
fn fields_cut(before: Option<&Value>, after: &Value) -> Value {
    let old = versioned::read_map(before).unwrap_or_default();
    let new = versioned::read_map(Some(after)).unwrap_or_default();
    let values = versioned::plain(before);
    let cut: Map<String, Value> = old
        .keys()
        .chain(new.keys())
        .filter(|name| old.get(*name) != new.get(*name))
        .map(|name| {
            (
                name.clone(),
                values.get(name).cloned().unwrap_or(Value::Null),
            )
        })
        .collect();
    Value::Object(cut)
}

/// The prior values of the `fields` entries a write changed (`null` for one
/// that was absent), as [`Batch::edit`] recorded them, laid over the
/// stored map as a new local edit: each of those entries that differs gets
/// one fresh stamp, so it overwrites a later edit to that entry, and every
/// other entry is left alone, so a later local or peer value there survives.
/// Writing the old entries back verbatim would restore
/// their old `t` stamps, which lose to every peer that saw the edit (§6.11.3).
fn restamped(stored: &Object, prior: &Value) -> Result<Value, StorageError> {
    let patch = prior.as_object().cloned().unwrap_or_default();
    // `_offline` is part of the total (§6.11.3), and a total is never negative.
    let total = u64::try_from(clock_total(&clock_in(stored)?)).unwrap_or(0);
    Ok(versioned::stamp_map(stored.get("fields"), &patch, total))
}

/// The static spelling of a field an undo may write, or an error for any
/// other key: a [`Prior`] is data the shell handed back, and it must not be a
/// way to write `clock` or `fieldClocks`.
fn restorable_field(field: &str) -> Result<&'static str, StorageError> {
    TASK_SYNCABLE_FIELDS
        .iter()
        .chain(UNCLOCKED_LISTS.iter())
        .copied()
        .find(|known| *known == field)
        .ok_or_else(|| StorageError::Invalid {
            what: format!("`{field}` is not a task field an undo can restore"),
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_task_fields_are_restorable() {
        assert_eq!(restorable_field("statusId").ok(), Some("statusId"));
        assert_eq!(restorable_field("tags").ok(), Some("tags"));
        assert!(restorable_field("clock").is_err());
        assert!(restorable_field("fieldClocks").is_err());
    }

    #[test]
    fn write_fields_refuses_the_fields_map() {
        let conn = Connection::open_in_memory().expect("open");
        let refused = write_fields(
            &conn,
            "t1",
            vec![("fields".to_owned(), Value::Object(serde_json::Map::new()))],
            "device-a",
            0,
        );
        assert!(matches!(refused, Err(StorageError::Invalid { .. })));
    }

    #[test]
    fn changed_ids_lists_each_task_once() {
        let prior = |id: &str| Prior {
            task_id: id.to_owned(),
            fields: Vec::new(),
        };
        let write = TaskWrite {
            changed: vec![prior("a"), prior("b"), prior("a")],
            ..TaskWrite::default()
        };
        assert_eq!(write.changed_ids(), ["a", "b"]);
    }
}
