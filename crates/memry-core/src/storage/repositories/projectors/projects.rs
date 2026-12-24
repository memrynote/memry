//! `project`, plus the `project_statuses` and `project_links` rows its two
//! nested arrays feed (chapter 13 §13.7.4, data-model §A.4).
//!
//! The second field-merged type, over the 9 entries of
//! `PROJECT_SYNCABLE_FIELDS` (§6.7). Read and assign only in this feature
//! (FR-060), but projected fully so the read surface is complete.
//!
//! The two nested arrays are read as **opaque arrays**, not as nested field
//! tables. A status or a link written by a newer build carries its unknown keys
//! into the row set unchanged, which is §13.2 applied one level down: nothing
//! here is ever serialised back to the wire, so the arrays only ever need to be
//! walkable, never re-declarable.

use rusqlite::{Connection, params};
use serde_json::Value;

use crate::api::errors::StorageError;

use super::super::schema::{Field, Kind, Object, ProjectionError, read_fields};
use super::{
    ItemContext, clock_text, failed, field_clocks_text, flag, instant, number, number_or_default,
    text, text_or_default,
};

/// **Every entry is `opt_null`**, for the reason `TASK_FIELDS` in the sibling
/// `tasks` module gives at length: §13.3 and §A.4
/// oblige a projector to substitute rather than refuse, and every writer below
/// absorbs `Value::Null` — `text_or_default`, `number_or_default` and `flag`
/// fall back to the column's declared default, `json` and `instant` write SQL
/// NULL into a nullable column, and the two nested arrays treat an explicit
/// null as the clear §13.4 says it is.
const PROJECT_FIELDS: &[Field] = &[
    Field::opt_null("name", Kind::Text),
    Field::opt_null("description", Kind::Text),
    Field::opt_null("color", Kind::Text),
    Field::opt_null("icon", Kind::Text),
    Field::opt_null("position", Kind::Number),
    Field::opt_null("isInbox", Kind::Bool),
    Field::opt_null("archivedAt", Kind::Text),
    Field::opt_null("homeNoteId", Kind::Text),
    Field::opt_null("statuses", Kind::Array),
    Field::opt_null("links", Kind::Array),
    Field::opt_null("clock", Kind::Clock),
    Field::opt_null("fieldClocks", Kind::ClockMap),
    Field::opt_null("createdAt", Kind::Text),
    Field::opt_null("modifiedAt", Kind::Text),
];

pub fn read_project(parsed: &Object) -> Result<Object, ProjectionError> {
    read_fields("project", parsed, PROJECT_FIELDS)
}

pub fn project_project(
    conn: &Connection,
    item: ItemContext<'_>,
    view: &Object,
) -> Result<(), StorageError> {
    conn.execute(
        "INSERT INTO projects (
             id, name, description, color, icon, position, is_inbox, archived_at,
             home_note_id, created_at, modified_at, clock, field_clocks,
             synced_at, deleted_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
         ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             description = excluded.description,
             color = excluded.color,
             icon = excluded.icon,
             position = excluded.position,
             is_inbox = excluded.is_inbox,
             archived_at = excluded.archived_at,
             home_note_id = excluded.home_note_id,
             created_at = excluded.created_at,
             modified_at = excluded.modified_at,
             clock = excluded.clock,
             field_clocks = excluded.field_clocks,
             synced_at = excluded.synced_at,
             deleted_at = excluded.deleted_at",
        params![
            item.item_id,
            text_or_default(view, "name", ""),
            text(view, "description"),
            text_or_default(view, "color", ""),
            text(view, "icon"),
            number_or_default(view, "position", 0),
            flag(view, "isInbox").unwrap_or(0),
            // A wall-clock value on the wire, kept as TEXT (§A.6).
            text(view, "archivedAt"),
            // A note id, not a home page id (§13.11).
            text(view, "homeNoteId"),
            instant(view, "createdAt"),
            instant(view, "modifiedAt"),
            clock_text(view),
            field_clocks_text(view),
            item.synced_at,
            item.deleted_at,
        ],
    )
    .map_err(failed)?;

    project_statuses(conn, item, view)?;
    project_links(conn, item, view)
}

/// One of the two nested arrays, with §13.4 applied to it.
///
/// Absent is `None` — "the sender does not know this field", so the projected
/// rows stay. An explicit `null` is a **clear**, exactly as an explicit `[]`
/// is, and reads as the empty array that replaces them. Anything else that is
/// not an array is left alone rather than treated as a clear: the schema let
/// it through as `Kind::Array`, so it cannot be reached, and guessing at a
/// shape is how a projector loses rows it was only asked to cache.
fn nested<'a>(view: &'a Object, key: &str) -> Option<&'a [Value]> {
    match view.get(key)? {
        Value::Null => Some(&[]),
        Value::Array(items) => Some(items),
        _ => None,
    }
}

/// The nested `statuses` array (`StatusSyncSchema`).
///
/// Replaced wholesale: the array is the whole truth for this project, so a
/// status the payload dropped has no row rather than an orphan.
fn project_statuses(
    conn: &Connection,
    item: ItemContext<'_>,
    view: &Object,
) -> Result<(), StorageError> {
    let Some(statuses) = nested(view, "statuses") else {
        return Ok(());
    };

    conn.execute(
        "DELETE FROM project_statuses WHERE project_id = ?1",
        params![item.item_id],
    )
    .map_err(failed)?;

    for (position, status) in statuses.iter().enumerate() {
        let Some(status) = status.as_object() else {
            continue;
        };
        let Some(id) = text(status, "id") else {
            // No id, no primary key. The whole status is still in the verbatim
            // payload, so nothing is lost by leaving it unprojected.
            continue;
        };
        conn.execute(
            "INSERT INTO project_statuses (
                 id, project_id, name, color, position, is_default, is_done,
                 created_at, clock, synced_at, deleted_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
                 project_id = excluded.project_id,
                 name = excluded.name,
                 color = excluded.color,
                 position = excluded.position,
                 is_default = excluded.is_default,
                 is_done = excluded.is_done,
                 created_at = excluded.created_at,
                 clock = excluded.clock,
                 synced_at = excluded.synced_at,
                 deleted_at = excluded.deleted_at",
            params![
                id,
                item.item_id,
                text_or_default(status, "name", ""),
                text_or_default(status, "color", ""),
                number_or_default(status, "position", position as i64),
                flag(status, "isDefault"),
                flag(status, "isDone"),
                instant(status, "createdAt"),
                clock_text(view),
                item.synced_at,
                item.deleted_at,
            ],
        )
        .map_err(failed)?;
    }
    Ok(())
}

/// The nested `links` array (`ProjectLinkSyncSchema`).
fn project_links(
    conn: &Connection,
    item: ItemContext<'_>,
    view: &Object,
) -> Result<(), StorageError> {
    let Some(links) = nested(view, "links") else {
        return Ok(());
    };

    conn.execute(
        "DELETE FROM project_links WHERE project_id = ?1",
        params![item.item_id],
    )
    .map_err(failed)?;

    for (position, link) in links.iter().enumerate() {
        let Some(link) = link.as_object() else {
            continue;
        };
        let Some(id) = text(link, "id") else {
            continue;
        };
        conn.execute(
            "INSERT INTO project_links (
                 id, project_id, item_type, item_id, position, pinned, created_at,
                 clock, synced_at, deleted_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(id) DO UPDATE SET
                 project_id = excluded.project_id,
                 item_type = excluded.item_type,
                 item_id = excluded.item_id,
                 position = excluded.position,
                 pinned = excluded.pinned,
                 created_at = excluded.created_at,
                 clock = excluded.clock,
                 synced_at = excluded.synced_at,
                 deleted_at = excluded.deleted_at",
            params![
                id,
                text(link, "projectId").unwrap_or_else(|| item.item_id.to_owned()),
                text_or_default(link, "itemType", ""),
                text_or_default(link, "itemId", ""),
                number_or_default(link, "position", position as i64),
                // A number on the wire (`ProjectLinkSyncSchema.pinned`), 0 when
                // absent, as Electron's `pinned: l.pinned ?? 0` stores it.
                number(link, "pinned")
                    .or_else(|| flag(link, "pinned"))
                    .unwrap_or(0),
                instant(link, "createdAt"),
                clock_text(view),
                item.synced_at,
                item.deleted_at,
            ],
        )
        .map_err(failed)?;
    }
    Ok(())
}
