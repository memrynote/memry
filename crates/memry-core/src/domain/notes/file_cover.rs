//! A note file's frontmatter cover keys taken into its record on an outside edit (#6766):
//! `cover`, `coverFocus`, `coverFocusX`, `coverZoom`, `coverHeight`, `coverCredit`,
//! `coverCreditUrl` (protocol §13.7.1.1).
//!
//! A device-local baseline (`note.file_cover:<id>` in `meta`, ignored by older builds) remembers
//! the cover the file last held, so:
//! - an outside edit that adds, edits (e.g. `coverFocus`), or removes `cover` updates the note
//!   record and queues an `upsert`;
//! - a body-only or tag-only edit whose file holds no cover never wipes a pulled cover on the
//!   record that has not been written to disk yet;
//! - a fast revert (`A -> B -> A`) sees `B` in the baseline and pushes `A` even before `index.db`
//!   catches up;
//! - a journal day never writes or pushes a `note` record, even when a same-id `note` row holds
//!   its attachments (#5731, #6766).

use rusqlite::{Connection, OptionalExtension as _, params};
use serde_json::{Map, Value};

use crate::api::errors::StorageError;
use crate::domain::journal;
use crate::storage::nested_tx;
use crate::storage::repositories::sync_items;

use super::{ITEM_TYPE, failed, take_file_cover};

/// The `meta` key prefix of a note's file cover baseline.
const BASELINE: &str = "note.file_cover:";

/// Takes the file's cover `after` into the note record `id`; `indexed_had_cover` is whether the
/// index's measure of the replaced file saw a cover (when it read that file's header).
/// `Ok(false)` when no live note owns `id` (deleted, absent, or a journal day).
pub fn taken(
    conn: &Connection,
    id: &str,
    indexed_had_cover: Option<bool>,
    after: Option<Map<String, Value>>,
    device_id: &str,
    now_ms: i64,
) -> Result<bool, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    if journal::date_of(&tx, id)?.is_some() {
        return Ok(false);
    }
    let live = sync_items::load(&tx, ITEM_TYPE, id)?.is_some_and(|row| row.deleted_at.is_none());
    if !live {
        return Ok(false);
    }
    let changed = match baseline(&tx, id)? {
        Some(before) => before != after,
        None => after.is_some() || indexed_had_cover == Some(true),
    };
    if changed {
        take_file_cover(&tx, id, after.clone(), device_id, now_ms)?;
    }
    record(&tx, id, after.as_ref())?;
    tx.commit().map_err(failed)?;
    Ok(true)
}

/// Records the cover the app wrote into or found in `id`'s file as its baseline.
pub fn written(
    conn: &Connection,
    id: &str,
    cover: Option<&Map<String, Value>>,
) -> Result<(), StorageError> {
    if journal::date_of(conn, id)?.is_some() {
        return Ok(());
    }
    record(conn, id, cover)
}

/// The note's file is gone from this device: its cover baseline goes with its row.
pub(crate) fn forget(conn: &Connection, id: &str) -> Result<(), StorageError> {
    conn.execute(
        "DELETE FROM meta WHERE key = ?1",
        params![format!("{BASELINE}{id}")],
    )
    .map_err(failed)?;
    Ok(())
}

fn baseline(
    conn: &Connection,
    id: &str,
) -> Result<Option<Option<Map<String, Value>>>, StorageError> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = ?1",
            params![format!("{BASELINE}{id}")],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    Ok(
        raw.and_then(|raw| match serde_json::from_str::<Value>(&raw).ok()? {
            Value::Null => Some(None),
            Value::Object(map) => Some(Some(map)),
            _ => None,
        }),
    )
}

fn record(
    conn: &Connection,
    id: &str,
    cover: Option<&Map<String, Value>>,
) -> Result<(), StorageError> {
    let value = match cover {
        Some(map) => Value::Object(map.clone()),
        None => Value::Null,
    };
    let encoded = serde_json::to_string(&value).map_err(|error| StorageError::Failed {
        what: format!("a file's cover will not serialise: {error}"),
    })?;
    conn.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![format!("{BASELINE}{id}"), encoded],
    )
    .map_err(failed)?;
    Ok(())
}
