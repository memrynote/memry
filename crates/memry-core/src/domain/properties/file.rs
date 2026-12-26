//! The property values of a note's or a journal day's file that reach its record: an edit made
//! outside the app, measured against what the record last took from the file (desktop, #3530
//! 13k-4c). The vault tier asks here once the file's text reached the document, for bytes the
//! app did not write, and for a file it names; nothing here reads a file.
//!
//! The values the record last took from the file are the item's **baseline**, kept on this
//! device only, in `meta` (`note.file_properties:<id>`, a JSON object of the values as the
//! record stores them; an older build ignores the key, so no migration). It is written by each
//! take, and by each app edit's mirror ([`super::mirror_file`]) as the values the edit left in
//! the file. A day's keeps none of the [`super::RESERVED_DAY_KEYS`], which are not a day's
//! property values: neither its record nor its baseline takes them. A frontmatter that does
//! not parse never reaches here, so a half-typed value leaves the baseline as it was. It holds
//! no file hash: a body the write-back writes into the file changes its hash and none of its
//! values, and the values alone decide what an edit changed.
//!
//! An item with no baseline (one found or made by an older build) falls back to the index's
//! reading of the replaced file, when the caller has one. With neither, the record takes only
//! the keys it lacks ([`super::fill_file`]): a key it holds may be a pulled value the file does
//! not hold yet, which the server's record wins. A found file of a record it matched, which no
//! baseline knows, takes its properties that way; a new note's record is made with its file's
//! values, which become its baseline ([`written`]).

use rusqlite::{Connection, OptionalExtension as _, params};
use serde_json::{Map, Value};

use crate::api::errors::StorageError;
use crate::storage::nested_tx;

use super::{RESERVED_DAY_KEYS, edit_file, failed, fill_file, mirrored, stored};

/// The `meta` key prefix of an item's baseline.
const BASELINE: &str = "note.file_properties:";

/// Takes the file's property values `after` into the record `id`; `indexed` is the index's
/// reading of the file the edit replaced, when it read that file. `Ok(false)` when no live note
/// or day has that id.
pub fn taken(
    conn: &Connection,
    id: &str,
    indexed: Option<Map<String, Value>>,
    after: Map<String, Value>,
    device_id: &str,
    now_ms: i64,
) -> Result<bool, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let found = take_in(&tx, id, indexed, after, device_id, now_ms, None)?;
    tx.commit().map_err(failed)?;
    Ok(found)
}

/// Reconciles an interrupted app projection without mirroring its status to the record.
pub(crate) fn taken_without_projection(
    conn: &Connection,
    id: &str,
    indexed: Option<Map<String, Value>>,
    after: Map<String, Value>,
    device_id: &str,
    now_ms: i64,
    projected: &str,
) -> Result<bool, StorageError> {
    take_in(conn, id, indexed, after, device_id, now_ms, Some(projected))
}

fn take_in(
    tx: &Connection,
    id: &str,
    indexed: Option<Map<String, Value>>,
    after: Map<String, Value>,
    device_id: &str,
    now_ms: i64,
    projected: Option<&str>,
) -> Result<bool, StorageError> {
    let after = own(tx, id, after)?;
    let indexed = indexed.map(|indexed| own(tx, id, indexed)).transpose()?;
    let found = match baseline(tx, id)?.or(indexed) {
        Some(before) => {
            let (mut changed, mut removed) = file_changes(&before, &after);
            if let Some(projected) = projected {
                changed.remove(projected);
                removed.retain(|name| name != projected);
            }
            edit_file(tx, id, device_id, now_ms, |next| {
                mirrored(next, changed, &removed);
            })?
        }
        None => {
            let mut values = after.clone();
            if let Some(projected) = projected {
                values.remove(projected);
            }
            fill_file(tx, id, values, device_id, now_ms)?
        }
    };
    if found {
        record(tx, id, &after)?;
    }
    Ok(found)
}

/// [`taken`] of an item that has a baseline: `Ok(None)` when it has none, and nothing is written.
/// Desktop's open-time project link repair takes a file again this way (#5348.3): with no
/// baseline, [`fill_file`] would give the record a key a pull removed and the file still holds,
/// and push it. A baseline that already holds `after` is not written again.
pub fn retaken(
    conn: &Connection,
    id: &str,
    after: Map<String, Value>,
    device_id: &str,
    now_ms: i64,
) -> Result<Option<bool>, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let after = own(&tx, id, after)?;
    let Some(before) = baseline(&tx, id)? else {
        return Ok(None);
    };
    // This path has no verified file hash. Defer to the ordinary hash-bearing file feed
    // instead of accepting or suppressing any values while a task rename may be incomplete.
    if crate::domain::note_status::file_debt::has_intent(&tx, id)? {
        return Ok(None);
    }
    let (changed, removed) = file_changes(&before, &after);
    let found = edit_file(&tx, id, device_id, now_ms, |next| {
        mirrored(next, changed, &removed);
    })?;
    if found && before != after {
        record(&tx, id, &after)?;
    }
    tx.commit().map_err(failed)?;
    Ok(Some(found))
}

/// `values` without the keys that are not the item's property values: a day's
/// [`RESERVED_DAY_KEYS`].
pub(super) fn own(
    conn: &Connection,
    id: &str,
    mut values: Map<String, Value>,
) -> Result<Map<String, Value>, StorageError> {
    if stored(conn, "journal", id)?.is_some() {
        values.retain(|name, _| !RESERVED_DAY_KEYS.contains(&name.as_str()));
    }
    Ok(values)
}

/// The keys `after` set (new, or with another value) and the keys it dropped, from `before`.
pub(super) fn file_changes(
    before: &Map<String, Value>,
    after: &Map<String, Value>,
) -> (Map<String, Value>, Vec<String>) {
    let changed = after
        .iter()
        .filter(|(name, value)| before.get(*name) != Some(value))
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect();
    let removed = before
        .keys()
        .filter(|name| !after.contains_key(*name))
        .cloned()
        .collect();
    (changed, removed)
}

pub(crate) fn baseline(
    conn: &Connection,
    id: &str,
) -> Result<Option<Map<String, Value>>, StorageError> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = ?1",
            params![format!("{BASELINE}{id}")],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    // A value that does not read is no baseline: the fallback, or a fill, is taken instead.
    Ok(raw.and_then(|raw| serde_json::from_str(&raw).ok()))
}

/// The item's file is gone from this device: its baseline goes with its row.
pub(crate) fn forget(conn: &Connection, id: &str) -> Result<(), StorageError> {
    conn.execute(
        "DELETE FROM meta WHERE key = ?1",
        params![format!("{BASELINE}{id}")],
    )
    .map_err(failed)?;
    Ok(())
}

/// The write-back wrote `values`, the record's own, into the item's file (a pulled change,
/// #5309), or a new note's record was made with its file's `values` (#3547): they are what the
/// file holds now, so a later outside edit is measured against them.
pub fn written(
    conn: &Connection,
    id: &str,
    values: Map<String, Value>,
) -> Result<(), StorageError> {
    let values = own(conn, id, values)?;
    record(conn, id, &values)
}

pub(super) fn record(
    conn: &Connection,
    id: &str,
    values: &Map<String, Value>,
) -> Result<(), StorageError> {
    let value = serde_json::to_string(values).map_err(|error| StorageError::Failed {
        what: format!("a file's property values will not serialise: {error}"),
    })?;
    conn.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![format!("{BASELINE}{id}"), value],
    )
    .map_err(failed)?;
    Ok(())
}
