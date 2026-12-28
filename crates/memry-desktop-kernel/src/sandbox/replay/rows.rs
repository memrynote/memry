//! The template's project, task, task activity, calendar event and Inbox rows, and the rows
//! [`extra`] builds, written into the staged vault's core through the import writer, as the
//! Electron import writes a vault's rows.
//!
//! The public create APIs stamp the current time and a fresh history, so a completed task
//! would lose `completedAt` and a filed capture its filed state. The import writer stores each
//! record's payload verbatim in `sync_items` and projects it like a pulled record, so every
//! column survives, and with no `synced_at` and no clock it queues nothing: the sandbox never
//! syncs. Each payload is the one Electron's handler pushes for the row: the drizzle row in
//! camelCase, boolean and JSON columns read as drizzle reads them, plus the junction arrays a
//! project or a task carries.
//!
//! Every row id is minted ([`mint_ids`]) before the plan rewrites the files, so a checklist's
//! `{task:<id>}`, a `memry://event/` link, a canvas's `entityId` and a capture's file folder
//! follow it as the payloads' references do. A journal day's id becomes the day's canonical id.
//! The Inbox project and its statuses keep their ids, which every desktop vault shares
//! (`projects::ensure_inbox`).

mod extra;

use std::borrow::Cow;
use std::collections::HashMap;
use std::path::Path;

use memry_core::domain::inbox::write::mint_id;
use memry_core::domain::journal_rules::day_identity::canonical_journal_id;
use memry_core::domain::pdf_highlights::{SourceKind, resolve_sidecar_dir, write_source_sidecar};
use memry_core::domain::projects::INBOX_ID;
use memry_core::domain::tasks::model::new_task_id;
use memry_core::storage::import::{ImportInboxTag, ImportNoteSnapshot, ImportRecord, ImportWriter};
use memry_core::storage::repositories::instants::to_epoch_ms;
use serde_json::{Map, Value};

use super::SeedCounts;
use super::plan::rewrite_ids;
use crate::sandbox::{Manifest, Row, SandboxError};

/// Drizzle `mode: 'boolean'` columns, sent as `true`/`false` (`packages/db-schema/src/schema`).
const BOOL_COLUMNS: &[&str] = &[
    "is_inbox",
    "is_default",
    "is_done",
    "is_all_day",
    "local_only",
    "color_authored",
];
/// Drizzle `mode: 'json'` columns, sent parsed, and the two a tag's handler parses
/// (`views`, `schema`).
const JSON_COLUMNS: &[&str] = &[
    "repeat_config",
    "fields",
    "metadata",
    "recurrence_rule",
    "recurrence_exceptions",
    "attendees",
    "reminders",
    "conference_data",
    "tags",
    "properties",
    "config",
    "expression",
    "cover",
    "views",
    "schema",
    "rects",
    "clock",
    "field_clocks",
];

pub(super) struct Rows {
    records: Vec<ImportRecord>,
    tags: Vec<ImportInboxTag>,
    snapshots: Vec<ImportNoteSnapshot>,
}

/// A new id for each row of `manifest` (already rebased), and each journal day note's
/// canonical id, by template id.
pub(super) fn mint_ids(manifest: &Manifest) -> HashMap<String, String> {
    let table = |name: &str| manifest.data.get(name).map_or(&[][..], Vec::as_slice);
    let mut ids = HashMap::new();
    // A journal day's note is made by the first open under the day's canonical id.
    for row in table("note_metadata") {
        if let Some(date) = row.get("journal_date").and_then(Value::as_str) {
            ids.insert(text(row, "id").to_owned(), canonical_journal_id(date));
        }
    }
    let mut mint = |name: &str, new: fn() -> String, keep: fn(&Row) -> bool| {
        for row in table(name).iter().filter(|row| !keep(row)) {
            ids.insert(text(row, "id").to_owned(), new());
        }
    };
    mint("projects", mint_id, |row| text(row, "id") == INBOX_ID);
    mint("statuses", mint_id, |row| {
        text(row, "project_id") == INBOX_ID
    });
    mint("project_links", mint_id, |_| false);
    mint("tasks", new_task_id, |_| false);
    mint("task_activity", mint_id, |_| false);
    mint("calendar_events", mint_id, |_| false);
    mint("inbox_items", mint_id, |_| false);
    mint("pdf_highlights", mint_id, |_| false);
    extra::mint_ids(manifest, &mut ids);
    ids
}

/// The records of `manifest` (already rebased), every template id replaced through `ids`
/// ([`mint_ids`] and the notes'). Adds what it builds to `counts`.
pub(super) fn plan(
    manifest: &Manifest,
    ids: &HashMap<String, String>,
    counts: &mut SeedCounts,
) -> Result<Rows, SandboxError> {
    let data = &manifest.data;
    let table = |name: &str| data.get(name).map_or(&[][..], Vec::as_slice);
    let projects = table("projects");

    let mut records = Vec::new();
    let mut record = |item_type: &'static str, row: &Row, mut payload: Value| {
        rewrite(&mut payload, ids);
        let id = text(row, "id");
        records.push(ImportRecord {
            item_type,
            item_id: ids.get(id).cloned().unwrap_or_else(|| id.to_owned()),
            payload: payload.to_string(),
            synced_at: None,
        });
    };

    // `project-handler.ts` `buildPushPayload`: `{ ...project, statuses, links }`.
    for row in projects {
        let id = text(row, "id");
        let of_project = |name: &str| -> Result<Vec<Value>, SandboxError> {
            table(name)
                .iter()
                .filter(|child| text(child, "project_id") == id)
                .map(|child| wire(name, child).map(Value::Object))
                .collect()
        };
        let mut payload = wire("projects", row)?;
        payload.insert("statuses".into(), Value::Array(of_project("statuses")?));
        payload.insert("links".into(), Value::Array(of_project("project_links")?));
        record("project", row, Value::Object(payload));
    }
    // `taskRowToWire` (`packages/sync-client/src/task-wire.ts`): the row, `fields` only when
    // set, and the three junctions.
    for row in table("tasks") {
        let id = text(row, "id");
        let junction = |name: &str, column: &str| -> Value {
            table(name)
                .iter()
                .filter(|link| text(link, "task_id") == id)
                .map(|link| Value::from(text(link, column)))
                .collect()
        };
        let mut payload = wire("tasks", row)?;
        if payload.get("fields").is_some_and(Value::is_null) {
            payload.remove("fields");
        }
        payload.insert("tags".into(), junction("task_tags", "tag"));
        payload.insert("linkedNoteIds".into(), junction("task_notes", "note_id"));
        payload.insert(
            "linkedCanvasIds".into(),
            junction("task_canvases", "canvas_id"),
        );
        record("task", row, Value::Object(payload));
    }
    for row in table("task_activity") {
        record(
            "task_activity",
            row,
            Value::Object(wire("task_activity", row)?),
        );
    }
    // `calendar-event-handler.ts:210-244` names the fields, the id not among them.
    for row in table("calendar_events") {
        let mut payload = wire("calendar_events", row)?;
        payload.remove("id");
        record("calendar_event", row, Value::Object(payload));
    }
    // `inbox-handler.ts`: the whole drizzle row, which the Inbox view reads local columns from.
    for row in table("inbox_items") {
        record("inbox", row, Value::Object(wire("inbox_items", row)?));
    }
    for row in table("pdf_highlights") {
        let mut payload = wire("pdf_highlights", row)?;
        payload.remove("id");
        record("pdf_highlight", row, Value::Object(payload));
    }

    let mut tags = Vec::new();
    for row in table("inbox_item_tags") {
        let item = text(row, "item_id");
        let created_at = to_epoch_ms(text(row, "created_at"))
            .ok_or_else(|| SandboxError::BadRow(format!("inbox_item_tags.created_at of {item}")))?;
        tags.push(ImportInboxTag {
            item_id: ids.get(item).cloned().unwrap_or_else(|| item.to_owned()),
            tag: text(row, "tag").to_owned(),
            created_at,
        });
    }

    counts.projects = projects.len();
    counts.tasks = table("tasks").len();
    counts.task_activity = table("task_activity").len();
    counts.calendar_events = table("calendar_events").len();
    counts.inbox_items = table("inbox_items").len();
    counts.pdf_highlights = table("pdf_highlights").len();
    let (extra, snapshots) = extra::plan(manifest, ids, counts)?;
    records.extend(extra);
    Ok(Rows {
        records,
        tags,
        snapshots,
    })
}

impl Rows {
    /// Creates the core pair in `core_dir` and writes every row into it. The pair is left
    /// without the import marker (`ImportWriter::finish`): the sandbox is not an import.
    pub fn write(&self, core_dir: &Path, now_ms: i64) -> Result<(), SandboxError> {
        let core_error = |error: &dyn std::fmt::Display| SandboxError::Core(error.to_string());
        let mut writer = ImportWriter::create(core_dir).map_err(|error| core_error(&error))?;
        writer
            .put_records(&self.records, now_ms)
            .map_err(|error| core_error(&error))?;
        writer
            .put_inbox_tags(&self.tags)
            .map_err(|error| core_error(&error))?;
        writer
            .put_note_snapshots(&self.snapshots)
            .map_err(|error| core_error(&error))?;
        Ok(())
    }

    /// Mirrors every replayed `pdf_highlights` source into `<vault>/.memry/pdf-annotations/`
    /// so the sandbox vault is portable even without its SQLite databases.
    pub fn write_pdf_sidecars(&self, core_dir: &Path) -> Result<(), SandboxError> {
        let core_error = |error: &dyn std::fmt::Display| SandboxError::Core(error.to_string());
        let conn = rusqlite::Connection::open(core_dir.join("data.db"))
            .map_err(|error| core_error(&error))?;
        let mut stmt = conn
            .prepare(
                "SELECT DISTINCT source_kind, source_id
                 FROM pdf_highlights
                 WHERE deleted_at IS NULL
                 ORDER BY source_kind ASC, source_id ASC",
            )
            .map_err(|error| core_error(&error))?;
        let sources: Vec<(String, String)> = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|error| core_error(&error))?
            .collect::<Result<_, _>>()
            .map_err(|error| core_error(&error))?;
        let sidecar_dir = resolve_sidecar_dir(core_dir);
        for (source_kind, source_id) in sources {
            let kind = SourceKind::parse(&source_kind).map_err(|error| core_error(&error))?;
            write_source_sidecar(&conn, &sidecar_dir, kind, &source_id)
                .map_err(|error| core_error(&error))?;
        }
        Ok(())
    }
}

/// The row as drizzle hands it to a handler: camelCase keys, booleans and parsed JSON.
fn wire(table: &str, row: &Row) -> Result<Map<String, Value>, SandboxError> {
    let mut payload = Map::new();
    for (column, value) in row {
        let value = match value {
            Value::Number(n) if BOOL_COLUMNS.contains(&column.as_str()) => {
                Value::Bool(n.as_i64() != Some(0))
            }
            Value::String(json) if JSON_COLUMNS.contains(&column.as_str()) => {
                serde_json::from_str(json).map_err(|_| {
                    SandboxError::BadRow(format!("{table}.{column} of {}", text(row, "id")))
                })?
            }
            other => other.clone(),
        };
        payload.insert(camel(column), value);
    }
    Ok(payload)
}

fn camel(column: &str) -> String {
    let mut out = String::with_capacity(column.len());
    let mut upper = false;
    for c in column.chars() {
        if c == '_' {
            upper = true;
        } else if upper {
            out.push(c.to_ascii_uppercase());
            upper = false;
        } else {
            out.push(c);
        }
    }
    out
}

/// Replaces each template id inside each string: a reference, a `memry://note/` link in a
/// description or a field, a capture's file under its id's folder.
fn rewrite(value: &mut Value, ids: &HashMap<String, String>) {
    match value {
        Value::String(text) => {
            if let Cow::Owned(new) = rewrite_ids(text, |old| ids.get(old).cloned()) {
                *text = new;
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|item| rewrite(item, ids)),
        Value::Object(map) => map.values_mut().for_each(|item| rewrite(item, ids)),
        Value::Null | Value::Bool(_) | Value::Number(_) => {}
    }
}

fn text<'a>(row: &'a Row, column: &str) -> &'a str {
    row.get(column).and_then(Value::as_str).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn columns_read_as_drizzle_hands_them_over() {
        let row: Row = serde_json::from_value(serde_json::json!({
            "id": "e1", "is_all_day": 1, "recurrence_rule": "{\"frequency\":\"daily\"}",
            "start_at": "2026-01-14T09:00:00.000Z", "attendees": null,
        }))
        .unwrap();
        let payload = wire("calendar_events", &row).unwrap();
        assert_eq!(
            Value::Object(payload),
            serde_json::json!({
                "id": "e1", "isAllDay": true, "recurrenceRule": {"frequency": "daily"},
                "startAt": "2026-01-14T09:00:00.000Z", "attendees": null,
            })
        );
    }

    #[test]
    fn rewrite_follows_every_template_id() {
        let ids: HashMap<String, String> = [
            ("task_FP69asmrPJXp", "T"),
            ("note_q5iU5WM_FjVn", "N"),
            ("inbox_m-HTU89HmGbq", "I"),
        ]
        .into_iter()
        .map(|(a, b)| (a.to_owned(), b.to_owned()))
        .collect();
        let mut payload = serde_json::json!({
            "filedTo": "task_FP69asmrPJXp",
            "fields": {"Waiting on": {"v": ["memry://note/note_q5iU5WM_FjVn"], "t": 1}},
            "attachmentPath": "attachments/inbox/inbox_m-HTU89HmGbq/a.png",
            "title": "Plan the task_ list",
        });
        rewrite(&mut payload, &ids);
        assert_eq!(
            payload,
            serde_json::json!({
                "filedTo": "T",
                "fields": {"Waiting on": {"v": ["memry://note/N"], "t": 1}},
                "attachmentPath": "attachments/inbox/I/a.png",
                "title": "Plan the task_ list",
            })
        );
    }
}
