//! Folder create and icon/iconColor write helpers, split from `folders.rs` for the line ceiling.

use rusqlite::Connection;
use serde_json::{Value, json};

use super::{ITEM_TYPE, failed, iso, notes, object, valid_path, write_over_tombstone};
use crate::api::errors::StorageError;
use crate::storage::repositories::Change;
use crate::sync::outbox::{self, Durable};

/// Creates a `folder_config` at `path` with optional `icon` and `icon_color`.
///
/// `icon` is always present (`null` when unset, §13.7.10). `iconColor` is included
/// when `Some` and non-empty.
pub fn create_with_color(
    conn: &Connection,
    path: &str,
    icon: Option<&str>,
    icon_color: Option<&str>,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<String>, StorageError> {
    let path = valid_path(path)?.to_owned();
    outbox::commit(
        conn,
        &outbox::Change::upsert(ITEM_TYPE, &path),
        now_ms,
        |tx| {
            let at = iso(now_ms)?;
            let mut payload = object(json!({
                "icon": icon,
                "createdAt": at,
                "modifiedAt": at,
            }));
            if let Some(color) = icon_color.filter(|c| !c.is_empty()) {
                payload.insert("iconColor".to_owned(), json!(color));
            }
            // A path deleted before is created over its tombstone (#2409).
            write_over_tombstone(tx, ITEM_TYPE, &path, payload, device_id, now_ms)
        },
    )
}

/// Sets or clears a folder's `icon` and/or `iconColor` in one transaction and clock tick.
///
/// Clearing `icon` (`Some(None)`) without an explicit `icon_color` also writes
/// `iconColor: null` so removing a folder's icon resets its badge background color.
pub fn set_icon_and_color(
    conn: &Connection,
    path: &str,
    icon: Option<Option<&str>>,
    icon_color: Option<Option<&str>>,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<String>, StorageError> {
    let path = valid_path(path)?;
    let exists = conn
        .query_row(
            "SELECT 1 FROM folders WHERE path = ?1 AND deleted_at IS NULL",
            [path],
            |_| Ok(()),
        )
        .map(|()| true)
        .or_else(|error| match error {
            rusqlite::Error::QueryReturnedNoRows => Ok(false),
            other => Err(failed(other)),
        })?;
    if !exists {
        let icon_val = icon.flatten();
        let color_val = if icon == Some(None) && icon_color.is_none() {
            None
        } else {
            icon_color.flatten()
        };
        return create_with_color(conn, path, icon_val, color_val, device_id, now_ms);
    }
    let mut changes = Vec::new();
    if let Some(icon_val) = icon {
        match icon_val {
            Some(icon) => changes.push(("icon", Change::set(icon))),
            None => {
                changes.push(("icon", Change::Set(Value::Null)));
                if icon_color.is_none() {
                    changes.push(("iconColor", Change::Set(Value::Null)));
                }
            }
        }
    }
    if let Some(color_val) = icon_color {
        match color_val.filter(|c| !c.is_empty()) {
            Some(color) => changes.push(("iconColor", Change::set(color))),
            None => changes.push(("iconColor", Change::Set(Value::Null))),
        }
    }
    changes.push(("modifiedAt", Change::set(iso(now_ms)?)));
    notes::edit(conn, ITEM_TYPE, path, changes, device_id, now_ms)
}
