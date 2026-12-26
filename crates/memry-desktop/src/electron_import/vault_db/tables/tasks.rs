//! Stage 36d2, tasks and projects. Each `tasks`, `projects` and `task_activity` row becomes the
//! record its handler pushes (`buildPushPayload`), key for key, with its clock and field clocks
//! kept, and the core projects it. A task's tags, notes and canvases and a project's statuses
//! and links travel inside the parent's payload, so their tables write no rows of their own: each
//! counts the rows its parent carries and drops, by name, a row whose parent is gone.
//!
//! The junction reads are Electron's queries (drizzle's SQL), run on the copy of Electron's file,
//! so SQLite returns their rows in the order Electron's push sends them.

use memry_core::storage::import::ImportRecord;
use rusqlite::{Connection, Row};
use serde_json::{Map, Value};

use super::inbox::{Columns, Kind, payload, push_dropped, select};
use super::records::records;
use super::row_dumps::synced_at;
use super::{SourceDb, TableStats, js_json};
use crate::electron_import::vault_db::source::source_error;
use crate::electron_import::vault_db::{ImportError, TableCtx, read_source_id};

/// `packages/db-schema/src/schema/tasks.ts`, schema order. `fields` is placed after the
/// columns, and only when set (`taskRowToWire`, `packages/sync-client/src/task-wire.ts`).
const TASK_COLUMNS: Columns = &[
    ("id", "id", Kind::Plain),
    ("projectId", "project_id", Kind::Plain),
    ("statusId", "status_id", Kind::Plain),
    ("parentId", "parent_id", Kind::Plain),
    ("title", "title", Kind::Plain),
    ("description", "description", Kind::Plain),
    ("priority", "priority", Kind::Plain),
    ("position", "position", Kind::Plain),
    ("dueDate", "due_date", Kind::Plain),
    ("dueTime", "due_time", Kind::Plain),
    ("durationMinutes", "duration_minutes", Kind::Plain),
    ("startDate", "start_date", Kind::Plain),
    ("repeatConfig", "repeat_config", Kind::Json),
    ("repeatFrom", "repeat_from", Kind::Plain),
    ("sourceNoteId", "source_note_id", Kind::Plain),
    ("completedAt", "completed_at", Kind::Plain),
    ("archivedAt", "archived_at", Kind::Plain),
    ("clock", "clock", Kind::Json),
    ("fieldClocks", "field_clocks", Kind::Json),
    ("syncedAt", "synced_at", Kind::Plain),
    ("createdAt", "created_at", Kind::Plain),
    ("modifiedAt", "modified_at", Kind::Plain),
    ("fields", "fields", Kind::JsonOrAbsent),
];

/// `projects.ts`, schema order; `statuses` and `links` follow (`project-handler.ts:374-387`).
const PROJECT_COLUMNS: Columns = &[
    ("id", "id", Kind::Plain),
    ("name", "name", Kind::Plain),
    ("description", "description", Kind::Plain),
    ("color", "color", Kind::Plain),
    ("icon", "icon", Kind::Plain),
    ("position", "position", Kind::Plain),
    ("isInbox", "is_inbox", Kind::Bool),
    ("createdAt", "created_at", Kind::Plain),
    ("modifiedAt", "modified_at", Kind::Plain),
    ("archivedAt", "archived_at", Kind::Plain),
    ("homeNoteId", "home_note_id", Kind::Plain),
    ("clock", "clock", Kind::Json),
    ("fieldClocks", "field_clocks", Kind::Json),
    ("syncedAt", "synced_at", Kind::Plain),
];

/// `statuses.ts`, schema order.
const STATUS_COLUMNS: Columns = &[
    ("id", "id", Kind::Plain),
    ("projectId", "project_id", Kind::Plain),
    ("name", "name", Kind::Plain),
    ("color", "color", Kind::Plain),
    ("position", "position", Kind::Plain),
    ("isDefault", "is_default", Kind::Bool),
    ("isDone", "is_done", Kind::Bool),
    ("createdAt", "created_at", Kind::Plain),
];

/// `project-links.ts`, schema order. `pinned` is a plain integer column.
const LINK_COLUMNS: Columns = &[
    ("id", "id", Kind::Plain),
    ("projectId", "project_id", Kind::Plain),
    ("itemType", "item_type", Kind::Plain),
    ("itemId", "item_id", Kind::Plain),
    ("position", "position", Kind::Plain),
    ("pinned", "pinned", Kind::Plain),
    ("createdAt", "created_at", Kind::Plain),
];

/// `task-activity.ts`, schema order; the handler pushes the row (`task-activity-handler.ts:96-105`).
const ACTIVITY_COLUMNS: Columns = &[
    ("id", "id", Kind::Plain),
    ("taskId", "task_id", Kind::Plain),
    ("action", "action", Kind::Plain),
    ("field", "field", Kind::Plain),
    ("oldValue", "old_value", Kind::Plain),
    ("newValue", "new_value", Kind::Plain),
    ("actor", "actor", Kind::Plain),
    ("deviceId", "device_id", Kind::Plain),
    ("createdAt", "created_at", Kind::Plain),
    ("clock", "clock", Kind::Json),
    ("syncedAt", "synced_at", Kind::Plain),
];

/// `task-handler.ts:69-96` (`queryTags`, `queryNoteIds`, `queryCanvasIds`): `(payload key,
/// table, column)`, read by the SQL drizzle sends.
const TASK_JUNCTIONS: [(&str, &str, &str); 3] = [
    ("tags", "task_tags", "tag"),
    ("linkedNoteIds", "task_notes", "note_id"),
    ("linkedCanvasIds", "task_canvases", "canvas_id"),
];

/// The rows of a nested table, by Electron's query of the parent's push.
fn nested(
    source: &Connection,
    sql: &str,
    parent: &str,
    each: impl Fn(&Row<'_>) -> Result<Value, ImportError>,
) -> Result<Value, ImportError> {
    let mut stmt = source
        .prepare_cached(sql)
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let mut rows = stmt
        .query([parent])
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let mut values = Vec::new();
    while let Some(row) = rows.next().map_err(|e| source_error(SourceDb::Data, e))? {
        values.push(each(row)?);
    }
    Ok(Value::Array(values))
}

/// Every `tasks` row as `buildPushPayload` sends it: `taskRowToWire(row, junctions)`.
pub fn tasks(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    const TABLE: &str = "tasks";
    let source = ctx.source;
    records(ctx, &select(TABLE, TASK_COLUMNS, ""), |row, rowid| {
        let id = read_source_id(row, SourceDb::Data, TABLE, "id")?;
        let mut task = payload(row, TASK_COLUMNS, TABLE, rowid)?;
        for (key, table, column) in TASK_JUNCTIONS {
            let sql = format!(r#"select "{column}" from "{table}" where "{table}"."task_id" = ?"#);
            // `text NOT NULL` columns.
            let values = nested(source, &sql, &id, |row| {
                read_source_id(row, SourceDb::Data, table, column).map(Value::String)
            })?;
            task.insert(key.to_owned(), values);
        }
        Ok(ImportRecord {
            item_type: "task",
            item_id: id,
            payload: js_json::stringify(&Value::Object(task)),
            synced_at: synced_at(row, TABLE, rowid)?,
        })
    })
}

/// Every `projects` row as `buildPushPayload` sends it: `{ ...project, statuses, links }`.
pub fn projects(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    const TABLE: &str = "projects";
    let source = ctx.source;
    let nested_sql = |table: &str, columns: Columns| {
        let names: Vec<String> = columns.iter().map(|(_, c, _)| format!("\"{c}\"")).collect();
        format!(
            r#"select {} from "{table}" where "{table}"."project_id" = ?"#,
            names.join(", ")
        )
    };
    let statuses = nested_sql("statuses", STATUS_COLUMNS);
    let links = nested_sql("project_links", LINK_COLUMNS);
    records(ctx, &select(TABLE, PROJECT_COLUMNS, ""), |row, rowid| {
        let id = read_source_id(row, SourceDb::Data, TABLE, "id")?;
        let mut project: Map<String, Value> = payload(row, PROJECT_COLUMNS, TABLE, rowid)?;
        for (key, sql, table, columns) in [
            ("statuses", &statuses, "statuses", STATUS_COLUMNS),
            ("links", &links, "project_links", LINK_COLUMNS),
        ] {
            // A nested row has no rowid in the payload; errors name the parent's.
            let values = nested(source, sql, &id, |row| {
                payload(row, columns, table, rowid).map(Value::Object)
            })?;
            project.insert(key.to_owned(), values);
        }
        Ok(ImportRecord {
            item_type: "project",
            item_id: id,
            payload: js_json::stringify(&Value::Object(project)),
            synced_at: synced_at(row, TABLE, rowid)?,
        })
    })
}

/// Every `task_activity` row, the drizzle row as its handler pushes it. Rows outlive their task
/// on purpose (no foreign key, `task-activity.ts`), so none is dropped for a missing task.
pub fn task_activity(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    super::inbox::payload_records(ctx, "task_activity", "task_activity", ACTIVITY_COLUMNS, "")
}

/// A table whose rows ride in their parent's payload: written are the rows whose parent exists
/// (the payload's query finds them), the rest dropped under `orphans`. Electron's foreign keys
/// cascade, so an orphan is a row of a file written with them off.
fn carried(
    ctx: &TableCtx<'_>,
    table: &str,
    parents: &str,
    key: &str,
    orphans: &'static str,
) -> Result<TableStats, ImportError> {
    let count = |exists: &str| {
        ctx.source
            .query_row(
                &format!(
                    "SELECT count(*) FROM {table} \
                     WHERE {exists} (SELECT 1 FROM {parents} p WHERE p.id = {table}.{key})"
                ),
                [],
                |row| row.get::<_, i64>(0),
            )
            .map(|n| n as u64)
            .map_err(|e| source_error(SourceDb::Data, e))
    };
    let mut stats = TableStats {
        written: count("EXISTS")?,
        ..TableStats::default()
    };
    push_dropped(&mut stats, orphans, count("NOT EXISTS")?);
    Ok(stats)
}

pub fn task_tags(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    carried(ctx, "task_tags", "tasks", "task_id", "taskTagsWithoutTask")
}

pub fn task_notes(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    carried(
        ctx,
        "task_notes",
        "tasks",
        "task_id",
        "taskNotesWithoutTask",
    )
}

pub fn task_canvases(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    carried(
        ctx,
        "task_canvases",
        "tasks",
        "task_id",
        "taskCanvasesWithoutTask",
    )
}

pub fn statuses(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    carried(
        ctx,
        "statuses",
        "projects",
        "project_id",
        "statusesWithoutProject",
    )
}

pub fn project_links(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    carried(
        ctx,
        "project_links",
        "projects",
        "project_id",
        "projectLinksWithoutProject",
    )
}
