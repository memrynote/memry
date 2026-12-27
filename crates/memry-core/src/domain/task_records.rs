//! Every live task as the shell renders it (spec 004 TP028).
//!
//! Read from the **stored payload** — the source of record (§13.2 rule 4) —
//! because the projection has no column for `linkedCanvasIds` and keeps
//! `repeatConfig` as text. The status is resolved inside the task's own
//! project, as [`crate::domain::task_views`] does, so `done` here and the view
//! predicates can never disagree.
//!
//! A payload that will not parse is an error, never a task that does not
//! exist (FR-032's rule).

use std::borrow::Cow;
use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::fmt;

thread_local! {
    static ALL_SCANS: Cell<usize> = const { Cell::new(0) };
}

/// Number of full `sync_items` task scans performed on this thread (for
/// regression tests verifying single-pass `Tasks::snapshot`).
#[doc(hidden)]
pub fn all_scans() -> usize {
    ALL_SCANS.with(Cell::get)
}

use rusqlite::{Connection, OptionalExtension, params};
use serde::de::{Deserialize, Deserializer, IgnoredAny, MapAccess, Visitor};
use serde_json::{Map, Value};

use crate::api::errors::StorageError;
use crate::domain::calendar::LocalDateTime;
use crate::domain::notes::failed;
use crate::domain::projects::{self, StatusType};
use crate::domain::task_filter::{FilterTask, Priority};
use crate::domain::task_views::{self, ViewTask};
use crate::sync::versioned;

/// One task, every field the shell shows.
#[derive(Debug, Clone, PartialEq)]
pub struct TaskRecord {
    pub id: String,
    pub title: String,
    pub description: Option<String>,
    pub project_id: String,
    pub status_id: Option<String>,
    pub parent_id: Option<String>,
    pub priority: i64,
    pub position: i64,
    pub due_date: Option<String>,
    pub due_time: Option<String>,
    pub duration_minutes: Option<i64>,
    pub start_date: Option<String>,
    /// The raw `repeatConfig` JSON, verbatim (`None` for absent or null).
    pub repeat_config: Option<Value>,
    pub repeat_from: Option<String>,
    pub source_note_id: Option<String>,
    pub completed_at: Option<String>,
    pub archived_at: Option<String>,
    pub tags: Vec<String>,
    pub linked_note_ids: Vec<String>,
    pub linked_canvas_ids: Vec<String>,
    /// The plain values of the stored `fields` map (`plainVersionedMap`).
    pub fields: Map<String, Value>,
    pub created_at: Option<String>,
    pub modified_at: Option<String>,
    /// Resolved status type within the task's own project; `None` when the
    /// status does not resolve (an unresolved status reads as open).
    pub status_type: Option<StatusType>,
}

impl TaskRecord {
    /// `isTaskCompleted`.
    pub fn is_done(&self) -> bool {
        self.status_type == Some(StatusType::Done)
    }

    pub fn is_repeating(&self) -> bool {
        self.repeat_config
            .as_ref()
            .is_some_and(|value| !value.is_null())
    }

    /// The row the view predicates read.
    pub fn view_task(&self) -> ViewTask {
        ViewTask {
            id: self.id.clone(),
            project_id: self.project_id.clone(),
            status_id: self.status_id.clone(),
            parent_id: self.parent_id.clone(),
            position: self.position,
            due: task_views::stored_date(self.due_date.as_deref()),
            start: task_views::stored_date(self.start_date.as_deref()),
            completed_at: task_views::stored_date(self.completed_at.as_deref()),
            archived_at: task_views::stored_date(self.archived_at.as_deref()),
            done: self.is_done(),
        }
    }

    /// The row the filters, sorts and groups read.
    pub fn filter_task(&self) -> FilterTask {
        FilterTask {
            id: self.id.clone(),
            title: self.title.clone(),
            description: self.description.clone(),
            project_id: self.project_id.clone(),
            status_id: self.status_id.clone().unwrap_or_default(),
            parent_id: self.parent_id.clone(),
            priority: Priority::from_wire(self.priority).unwrap_or(Priority::None),
            due_date: task_views::stored_date(self.due_date.as_deref()),
            due_time: self.due_time.clone(),
            created_at: self
                .created_at
                .as_deref()
                .and_then(LocalDateTime::parse)
                .unwrap_or(LocalDateTime::from_ms(0)),
            completed_at: task_views::stored_date(self.completed_at.as_deref()),
            archived_at: task_views::stored_date(self.archived_at.as_deref()),
            is_repeating: self.is_repeating(),
            tags: self.tags.clone(),
            source_note_id: self.source_note_id.clone(),
            linked_note_ids: self.linked_note_ids.clone(),
        }
    }
}

/// Every live task, in `position` then `id` order.
pub fn all(conn: &Connection) -> Result<Vec<TaskRecord>, StorageError> {
    let status_types = status_types(conn)?;
    all_with_status_types(conn, &status_types)
}

/// Every live task, in `position` then `id` order, reusing a preloaded
/// `(project_id, status_id) -> StatusType` map.
pub(crate) fn all_with_status_types(
    conn: &Connection,
    status_types: &HashMap<(String, String), StatusType>,
) -> Result<Vec<TaskRecord>, StorageError> {
    ALL_SCANS.with(|c| c.set(c.get().saturating_add(1)));
    let mut statement = conn
        .prepare(
            "SELECT s.item_id, s.payload
               FROM sync_items s
               JOIN tasks t ON t.id = s.item_id
              WHERE s.item_type = 'task'
                AND s.deleted_at IS NULL
                AND t.deleted_at IS NULL
                AND s.payload IS NOT NULL
              ORDER BY t.position, t.id",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(failed)?;
    let mut tasks = Vec::new();
    for row in rows {
        let (id, payload) = row.map_err(failed)?;
        tasks.push(record(&id, &payload, status_types)?);
    }
    Ok(tasks)
}

/// The live tasks among `ids`, in `ids` order; an id that is not a live task
/// is skipped. One query for the rows, one indexed query for their projects'
/// statuses.
pub fn by_ids(conn: &Connection, ids: &[String]) -> Result<Vec<TaskRecord>, StorageError> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let wanted = serde_json::to_string(ids).map_err(|error| StorageError::Failed {
        what: format!("task ids will not encode: {error}"),
    })?;
    let mut statement = conn
        .prepare(
            "SELECT s.item_id, s.payload
               FROM sync_items s
               JOIN tasks t ON t.id = s.item_id
              WHERE s.item_type = 'task'
                AND s.item_id IN (SELECT value FROM json_each(?1))
                AND s.deleted_at IS NULL
                AND t.deleted_at IS NULL
                AND s.payload IS NOT NULL",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![wanted], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(failed)?;
    let mut parsed = HashMap::new();
    let mut project_ids = HashSet::new();
    for row in rows {
        let (id, payload) = row.map_err(failed)?;
        let object = read_keys(&id, &payload)?;
        if let Some(project_id) = string(&object, "projectId") {
            project_ids.insert(project_id);
        }
        parsed.insert(id, object);
    }
    let status_types = status_types_for_projects(conn, &project_ids)?;
    Ok(ids
        .iter()
        .filter_map(|id| {
            parsed
                .get(id)
                .map(|object| record_from_object(id, object, &status_types))
        })
        .collect())
}

/// A live task's tags as stored, and the names of its fields that hold a value: a value removed
/// holds none (`plainVersionedMap`). What a tag schema change reaches on tasks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskFieldHolder {
    pub id: String,
    pub tags: Vec<String>,
    pub fields: Vec<String>,
}

/// [`field_holders`]' answer.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FieldHolders {
    pub holders: Vec<TaskFieldHolder>,
    /// Live tasks whose payload is not a JSON object: in neither count, for the caller to report.
    pub unreadable: Vec<String>,
}

/// Every live task's tags and filled fields, live as [`all`] reads it.
pub fn field_holders(conn: &Connection) -> Result<FieldHolders, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT s.item_id, s.payload
               FROM sync_items s
               JOIN tasks t ON t.id = s.item_id
              WHERE s.item_type = 'task'
                AND s.deleted_at IS NULL
                AND t.deleted_at IS NULL
                AND s.payload IS NOT NULL
              ORDER BY t.position, t.id",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(failed)?;
    let mut out = FieldHolders::default();
    for row in rows {
        let (id, payload) = row.map_err(failed)?;
        let Ok(Value::Object(object)) = serde_json::from_str::<Value>(&payload) else {
            out.unreadable.push(id);
            continue;
        };
        let fields = versioned::plain(object.get("fields"))
            .into_iter()
            .map(|(name, _)| name)
            .collect();
        out.holders.push(TaskFieldHolder {
            tags: strings(&object, "tags"),
            fields,
            id,
        });
    }
    Ok(out)
}

/// One live task, or `None`. Reads that one row and its own project's
/// statuses, not the whole vault.
pub fn get(conn: &Connection, task_id: &str) -> Result<Option<TaskRecord>, StorageError> {
    let row = conn
        .query_row(
            "SELECT s.payload
               FROM sync_items s
               JOIN tasks t ON t.id = s.item_id
              WHERE s.item_type = 'task'
                AND s.item_id = ?1
                AND s.deleted_at IS NULL
                AND t.deleted_at IS NULL
                AND s.payload IS NOT NULL",
            params![task_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(failed)?;
    let Some(payload) = row else {
        return Ok(None);
    };
    let project_id = serde_json::from_str::<Value>(&payload)
        .ok()
        .and_then(|value| {
            value
                .get("projectId")
                .and_then(Value::as_str)
                .map(str::to_owned)
        });
    let mut types = HashMap::new();
    if let Some(project_id) = project_id {
        for status in projects::statuses(conn, &project_id)? {
            types.insert(
                (project_id.clone(), status.id.clone()),
                status.status_type(),
            );
        }
    }
    record(task_id, &payload, &types).map(Some)
}

/// `(project_id, status_id) -> type` for every live status in one query.
fn status_types(conn: &Connection) -> Result<HashMap<(String, String), StatusType>, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT s.project_id, s.id, s.position, COALESCE(s.is_default, 0),
                    COALESCE(s.is_done, 0)
               FROM project_statuses s
               JOIN projects p ON p.id = s.project_id
              WHERE p.deleted_at IS NULL
                AND s.deleted_at IS NULL",
        )
        .map_err(failed)?;
    collect_status_types(&mut statement, params![])
}

/// `(project_id, status_id) -> type` for only the live statuses belonging to
/// `project_ids`, probing `idx_project_statuses_project` once per batch.
fn status_types_for_projects(
    conn: &Connection,
    project_ids: &HashSet<String>,
) -> Result<HashMap<(String, String), StatusType>, StorageError> {
    if project_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let ids: Vec<&str> = project_ids.iter().map(String::as_str).collect();
    let wanted = serde_json::to_string(&ids).map_err(|error| StorageError::Failed {
        what: format!("project ids will not encode: {error}"),
    })?;
    let mut statement = conn
        .prepare(
            "SELECT s.project_id, s.id, s.position, COALESCE(s.is_default, 0),
                    COALESCE(s.is_done, 0)
               FROM project_statuses s
               JOIN projects p ON p.id = s.project_id
              WHERE s.project_id IN (SELECT value FROM json_each(?1))
                AND s.deleted_at IS NULL
                AND p.deleted_at IS NULL",
        )
        .map_err(failed)?;
    collect_status_types(&mut statement, params![wanted])
}

fn collect_status_types(
    statement: &mut rusqlite::Statement<'_>,
    args: impl rusqlite::Params,
) -> Result<HashMap<(String, String), StatusType>, StorageError> {
    let rows = statement
        .query_map(args, |row| {
            let project_id: String = row.get(0)?;
            let status_id: String = row.get(1)?;
            let position: i64 = row.get(2)?;
            let is_default = row.get::<_, i64>(3)? != 0;
            let is_done = row.get::<_, i64>(4)? != 0;
            let kind = if is_done {
                StatusType::Done
            } else if is_default && position == 0 {
                StatusType::Todo
            } else {
                StatusType::InProgress
            };
            Ok(((project_id, status_id), kind))
        })
        .map_err(failed)?;
    let mut map = HashMap::new();
    for row in rows {
        let (key, kind) = row.map_err(failed)?;
        map.insert(key, kind);
    }
    Ok(map)
}

/// The payload keys [`record`] reads. A payload is mostly its `clock` and
/// `fieldClocks` vectors, which no record field shows, so [`Read`] skips every
/// other key without building its value.
const READ_KEYS: [&str; 22] = [
    "title",
    "description",
    "projectId",
    "statusId",
    "parentId",
    "priority",
    "position",
    "dueDate",
    "dueTime",
    "durationMinutes",
    "startDate",
    "repeatConfig",
    "repeatFrom",
    "sourceNoteId",
    "completedAt",
    "archivedAt",
    "tags",
    "linkedNoteIds",
    "linkedCanvasIds",
    "fields",
    "createdAt",
    "modifiedAt",
];

/// A payload object's [`READ_KEYS`] entries, each as the whole object parsed
/// to a [`Value`] would hold it (a repeated key keeps its last value).
struct Read(Map<String, Value>);

impl<'de> Deserialize<'de> for Read {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_map(ReadVisitor)
    }
}

struct ReadVisitor;

impl<'de> Visitor<'de> for ReadVisitor {
    type Value = Read;

    fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        formatter.write_str("a task payload object")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Read, A::Error> {
        let mut read = Map::new();
        while let Some(key) = map.next_key::<Cow<'de, str>>()? {
            if READ_KEYS.contains(&key.as_ref()) {
                read.insert(key.into_owned(), map.next_value()?);
            } else {
                map.next_value::<IgnoredAny>()?;
            }
        }
        Ok(Read(read))
    }
}

/// The payload's [`READ_KEYS`] entries. A payload that is not an object reads
/// as none, and one that is not JSON is the parse error of the whole payload.
fn read_keys(id: &str, payload: &str) -> Result<Map<String, Value>, StorageError> {
    if let Ok(Read(read)) = serde_json::from_str(payload) {
        return Ok(read);
    }
    match serde_json::from_str::<Value>(payload) {
        Ok(Value::Object(object)) => Ok(object),
        Ok(_) => Ok(Map::new()),
        Err(error) => Err(StorageError::Failed {
            what: format!("task {id} payload will not read: {error}"),
        }),
    }
}

fn record(
    id: &str,
    payload: &str,
    status_types: &HashMap<(String, String), StatusType>,
) -> Result<TaskRecord, StorageError> {
    let object = read_keys(id, payload)?;
    Ok(record_from_object(id, &object, status_types))
}

fn record_from_object(
    id: &str,
    object: &Map<String, Value>,
    status_types: &HashMap<(String, String), StatusType>,
) -> TaskRecord {
    let project_id = string(object, "projectId").unwrap_or_default();
    let status_id = string(object, "statusId");
    let status_type = status_id
        .as_ref()
        .and_then(|status| status_types.get(&(project_id.clone(), status.clone())))
        .copied();
    TaskRecord {
        id: id.to_owned(),
        title: string(object, "title").unwrap_or_default(),
        description: string(object, "description"),
        project_id,
        status_id,
        parent_id: string(object, "parentId"),
        priority: field(object, "priority")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        position: field(object, "position")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        due_date: string(object, "dueDate"),
        due_time: string(object, "dueTime"),
        duration_minutes: field(object, "durationMinutes").and_then(Value::as_i64),
        start_date: string(object, "startDate"),
        repeat_config: field(object, "repeatConfig")
            .filter(|v| !v.is_null())
            .cloned(),
        repeat_from: string(object, "repeatFrom"),
        source_note_id: string(object, "sourceNoteId"),
        completed_at: string(object, "completedAt"),
        archived_at: string(object, "archivedAt"),
        tags: strings(object, "tags"),
        linked_note_ids: strings(object, "linkedNoteIds"),
        linked_canvas_ids: strings(object, "linkedCanvasIds"),
        fields: versioned::plain(field(object, "fields")),
        created_at: timestamp(object, "createdAt"),
        modified_at: timestamp(object, "modifiedAt"),
        status_type,
    }
}

/// A key of the payload; [`read_keys`] kept only [`READ_KEYS`].
fn field<'a>(object: &'a Map<String, Value>, key: &str) -> Option<&'a Value> {
    debug_assert!(READ_KEYS.contains(&key), "{key} is not in READ_KEYS");
    object.get(key)
}

fn string(object: &Map<String, Value>, key: &str) -> Option<String> {
    field(object, key)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

fn strings(object: &Map<String, Value>, key: &str) -> Vec<String> {
    field(object, key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// §13.5: a timestamp may be a string or an epoch number; both read as text.
fn timestamp(object: &Map<String, Value>, key: &str) -> Option<String> {
    match field(object, key)? {
        Value::String(text) => Some(text.clone()),
        Value::Number(number) => number
            .as_i64()
            .and_then(crate::storage::repositories::instants::to_iso8601),
        _ => None,
    }
}

#[cfg(test)]
#[path = "task_records_tests.rs"]
mod tests;
