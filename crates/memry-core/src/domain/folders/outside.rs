//! The records of folders made or removed outside a desktop app, each written in one
//! transaction with the check that allows it: a delete committed between the check and the
//! write (a pull's apply takes no lane of the shell's) is never written over, and a note that
//! arrived meanwhile keeps its folder's records.

use rusqlite::Connection;

use super::{
    ITEM_TYPE, Removal, create, delete_tree_in, failed, notes_within_but_days, valid_path,
};
use crate::api::errors::StorageError;
use crate::domain::canvas::folder_paths::canvas_path_key as folded;
use crate::storage::nested_tx;

/// Creates a `folder_config` at `path` for a folder found on disk, unless a live record is at
/// `path` or the folder was deleted in any case or Unicode form ([`deleted_in_any_spelling`]).
/// `Ok(false)` when nothing was written.
pub fn create_unless_deleted(
    conn: &Connection,
    path: &str,
    icon: Option<&str>,
    device_id: &str,
    now_ms: i64,
) -> Result<bool, StorageError> {
    let path = valid_path(path)?;
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let live = live_paths(&tx)?;
    if live.iter().any(|at| at == path) || deleted_in_any_spelling(&tx, &live, path)? {
        return Ok(false);
    }
    create(&tx, path, icon, device_id, now_ms)?.acknowledge();
    tx.commit().map_err(failed)?;
    Ok(true)
}

/// Tombstones the folder at `path` and every `folder_config` under it, for a folder removed
/// from disk, unless a live note is still at or under `path`: that note is still in the
/// folder. `Ok(None)` when kept.
pub fn delete_unless_held(
    conn: &Connection,
    path: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Option<Removal>, StorageError> {
    let path = valid_path(path)?;
    let tx = nested_tx::begin(conn).map_err(failed)?;
    if !notes_within_but_days(&tx, path)?.is_empty() {
        return Ok(None);
    }
    let removal = delete_tree_in(&tx, path, device_id, now_ms)?;
    tx.commit().map_err(failed)?;
    Ok(Some(removal))
}

/// The deleted folder ids that name `path` in any case or Unicode form (NFC, lowercase: one
/// folder on APFS and NTFS): a tombstone clock, or a record marked deleted. A pulled delete that
/// carries no clock leaves only the mark (`apply_tombstone`), and a record found after it would
/// push the folder back over the delete to every device.
fn deleted_spellings(conn: &Connection, path: &str) -> Result<Vec<String>, StorageError> {
    let key = folded(path);
    let mut statement = conn
        .prepare(
            "SELECT item_id FROM sync_tombstone_clocks WHERE item_type = ?1
             UNION SELECT item_id FROM sync_items WHERE item_type = ?1 AND deleted_at IS NOT NULL",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map([ITEM_TYPE], |row| row.get::<_, String>(0))
        .map_err(failed)?;
    let mut found = Vec::new();
    for row in rows {
        let id = row.map_err(failed)?;
        if folded(&id) == key {
            found.push(id);
        }
    }
    Ok(found)
}

/// Whether the folder at `path` was deleted, as [`super::deleted`] says, in any case or
/// Unicode form: a delete names it ([`deleted_spellings`]) and no live record does.
fn deleted_in_any_spelling(
    conn: &Connection,
    live: &[String],
    path: &str,
) -> Result<bool, StorageError> {
    let key = folded(path);
    Ok(!live.iter().any(|at| folded(at) == key) && !deleted_spellings(conn, path)?.is_empty())
}

fn live_paths(conn: &Connection) -> Result<Vec<String>, StorageError> {
    let mut statement = conn
        .prepare("SELECT path FROM folders WHERE deleted_at IS NULL")
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}
