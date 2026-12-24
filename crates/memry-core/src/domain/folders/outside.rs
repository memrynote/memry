//! The records of folders made or removed outside a desktop app, each written in one
//! transaction with the check that allows it: a delete committed between the check and the
//! write (a pull's apply takes no lane of the shell's) is never written over, and a note that
//! arrived meanwhile keeps its folder's records.

use std::collections::HashSet;

use rusqlite::Connection;

use super::{
    ITEM_TYPE, Removal, create_with_color, delete_tree_in, failed, folders_within,
    notes_within_but_days, valid_path,
};
use crate::api::errors::StorageError;
use crate::domain::canvas::folder_paths::canvas_path_key as folded;
use crate::domain::folder_disk_seen;
use crate::storage::nested_tx;

/// Creates a `folder_config` at `path` for a folder found on disk, unless a live record is at
/// `path` or the folder was deleted in any case or Unicode form ([`create_all_unless_deleted`]).
/// `Ok(false)` when nothing was written.
pub fn create_unless_deleted(
    conn: &Connection,
    path: &str,
    icon: Option<&str>,
    device_id: &str,
    now_ms: i64,
) -> Result<bool, StorageError> {
    create_unless_deleted_with_color(conn, path, icon, None, device_id, now_ms)
}

/// [`create_unless_deleted`] carrying an optional `iconColor` from `.folder.md`.
pub fn create_unless_deleted_with_color(
    conn: &Connection,
    path: &str,
    icon: Option<&str>,
    icon_color: Option<&str>,
    device_id: &str,
    now_ms: i64,
) -> Result<bool, StorageError> {
    let found = [(
        path.to_owned(),
        icon.map(str::to_owned),
        icon_color.map(str::to_owned),
    )];
    Ok(create_all_unless_deleted_with_color(conn, &found, device_id, now_ms)? == [true])
}

/// [`create_unless_deleted`] for each of `found` in order, as `(path, icon)`, in one transaction
/// that reads and folds the live records and the deletes once, so a batch costs one pass over
/// them rather than one per folder. A folder is skipped when a live record is at its path, or
/// when a delete names it in any case or Unicode form and no live record does
/// ([`deleted_ids`]); one created earlier in the batch counts as live. Returns whether each was
/// written. A path no record can hold fails the batch, which writes nothing.
pub fn create_all_unless_deleted(
    conn: &Connection,
    found: &[(String, Option<String>)],
    device_id: &str,
    now_ms: i64,
) -> Result<Vec<bool>, StorageError> {
    let items: Vec<(String, Option<String>, Option<String>)> = found
        .iter()
        .map(|(path, icon)| (path.clone(), icon.clone(), None))
        .collect();
    create_all_unless_deleted_with_color(conn, &items, device_id, now_ms)
}

/// [`create_all_unless_deleted`] carrying `(path, icon, icon_color)` tuples.
pub fn create_all_unless_deleted_with_color(
    conn: &Connection,
    found: &[(String, Option<String>, Option<String>)],
    device_id: &str,
    now_ms: i64,
) -> Result<Vec<bool>, StorageError> {
    for (path, _, _) in found {
        valid_path(path)?;
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let mut live: HashSet<String> = live_paths(&tx)?.into_iter().collect();
    let mut live_keys: HashSet<String> = live.iter().map(|at| folded(at)).collect();
    let deleted_keys: HashSet<String> = (deleted_ids(&tx)?.iter()).map(|id| folded(id)).collect();
    let mut written = Vec::with_capacity(found.len());
    for (path, icon, icon_color) in found {
        let key = folded(path);
        let deleted = !live_keys.contains(&key) && deleted_keys.contains(&key);
        if live.contains(path) || deleted {
            written.push(false);
            continue;
        }
        create_with_color(
            &tx,
            path,
            icon.as_deref(),
            icon_color.as_deref(),
            device_id,
            now_ms,
        )?
        .acknowledge();
        live.insert(path.clone());
        live_keys.insert(key);
        written.push(true);
    }
    tx.commit().map_err(failed)?;
    Ok(written)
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

/// Tombstones `path` and its live `folder_config` subtree only when no live note is held under
/// `path` and every live folder in that subtree is recorded in `folder_disk_seen`. Prevents an
/// offline deletion pass from cascading into an unmaterialized remote descendant committed before
/// or concurrently with reconciliation. `Ok(None)` when kept or when no live folder exists.
pub fn delete_seen_unless_held(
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
    let live_in_subtree = folders_within(&tx, path)?;
    if live_in_subtree.is_empty() {
        return Ok(None);
    }
    let seen: HashSet<String> = folder_disk_seen::list_seen(&tx)?.into_iter().collect();
    if live_in_subtree.iter().any(|folder| !seen.contains(folder)) {
        return Ok(None);
    }
    let removal = delete_tree_in(&tx, path, device_id, now_ms)?;
    tx.commit().map_err(failed)?;
    Ok(Some(removal))
}

/// The ids of deleted folders: a tombstone clock, or a record marked deleted. A pulled delete
/// that carries no clock leaves only the mark (`apply_tombstone`), and a record found after it
/// would push the folder back over the delete to every device. They name a folder in any case or
/// Unicode form (NFC, lowercase: one folder on APFS and NTFS).
fn deleted_ids(conn: &Connection) -> Result<Vec<String>, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT item_id FROM sync_tombstone_clocks WHERE item_type = ?1
             UNION SELECT item_id FROM sync_items WHERE item_type = ?1 AND deleted_at IS NOT NULL",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map([ITEM_TYPE], |row| row.get::<_, String>(0))
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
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
