use rusqlite::Connection;

use crate::api::errors::StorageError;
use crate::storage::nested_tx;

use super::folders::{rewritten, within};
use super::notes::failed;

/// Marks each non-empty path in `paths` and every non-empty ancestor folder segment as seen on
/// disk, in one transaction.
pub fn mark_seen(conn: &Connection, paths: &[String]) -> Result<(), StorageError> {
    if paths.iter().all(|path| path.is_empty()) {
        return Ok(());
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    insert_with_ancestors(&tx, paths)?;
    tx.commit().map_err(failed)
}

/// Removes `root` and every descendant under it from `folder_disk_seen` in one transaction.
pub fn unmark_tree(conn: &Connection, root: &str) -> Result<(), StorageError> {
    if root.is_empty() {
        return Ok(());
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let matching = matching_within(&tx, root)?;
    if !matching.is_empty() {
        let mut delete = tx
            .prepare("DELETE FROM folder_disk_seen WHERE path = ?1")
            .map_err(failed)?;
        for path in matching {
            delete.execute([&path]).map_err(failed)?;
        }
    }
    tx.commit().map_err(failed)
}

/// Removes each exact path in `paths` from `folder_disk_seen` in one transaction.
pub fn unmark_paths(conn: &Connection, paths: &[String]) -> Result<(), StorageError> {
    if paths.is_empty() {
        return Ok(());
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let mut delete = tx
        .prepare("DELETE FROM folder_disk_seen WHERE path = ?1")
        .map_err(failed)?;
    for path in paths {
        if !path.is_empty() {
            delete.execute([path.as_str()]).map_err(failed)?;
        }
    }
    drop(delete);
    tx.commit().map_err(failed)
}

/// Rewrites every receipt at or under `from` to `to` (along with non-empty ancestors of `to`) in
/// one transaction. If no path under `from` was seen on disk, nothing is written so an
/// unmaterialized folder never gains a synthetic disk receipt.
pub fn rekey_tree(conn: &Connection, from: &str, to: &str) -> Result<(), StorageError> {
    if from.is_empty() || to.is_empty() || from == to {
        return Ok(());
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let matching = matching_within(&tx, from)?;
    if !matching.is_empty() {
        let mut delete = tx
            .prepare("DELETE FROM folder_disk_seen WHERE path = ?1")
            .map_err(failed)?;
        let mut rewritten_paths = Vec::with_capacity(matching.len());
        for old in matching {
            delete.execute([&old]).map_err(failed)?;
            rewritten_paths.push(rewritten(&old, from, to));
        }
        drop(delete);
        insert_with_ancestors(&tx, &rewritten_paths)?;
    }
    tx.commit().map_err(failed)
}

/// Every path recorded as seen on disk, sorted ascending.
pub fn list_seen(conn: &Connection) -> Result<Vec<String>, StorageError> {
    let mut statement = conn
        .prepare("SELECT path FROM folder_disk_seen ORDER BY path")
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(failed)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(failed)
}

/// Returns the non-empty paths in `paths` whose own entry or any ancestor segment is absent from
/// `folder_disk_seen`.
pub fn unseen_paths(conn: &Connection, paths: &[String]) -> Result<Vec<String>, StorageError> {
    if paths.iter().all(|path| path.is_empty()) {
        return Ok(Vec::new());
    }
    let seen: std::collections::HashSet<String> = list_seen(conn)?.into_iter().collect();
    let mut missing = Vec::new();
    for path in paths {
        if path.is_empty() {
            continue;
        }
        let ancestor_missing = path.match_indices('/').any(|(idx, _)| {
            let ancestor = &path[..idx];
            !ancestor.is_empty() && !seen.contains(ancestor)
        });
        if ancestor_missing || !seen.contains(path.as_str()) {
            missing.push(path.clone());
        }
    }
    Ok(missing)
}

fn matching_within(tx: &Connection, root: &str) -> Result<Vec<String>, StorageError> {
    let mut statement = tx
        .prepare("SELECT path FROM folder_disk_seen ORDER BY path")
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(failed)?;
    let mut found = Vec::new();
    for row in rows {
        let path = row.map_err(failed)?;
        if within(&path, root) {
            found.push(path);
        }
    }
    Ok(found)
}

fn insert_with_ancestors(tx: &Connection, paths: &[String]) -> Result<(), StorageError> {
    let mut insert = tx
        .prepare("INSERT OR IGNORE INTO folder_disk_seen (path) VALUES (?1)")
        .map_err(failed)?;
    for path in paths {
        if path.is_empty() {
            continue;
        }
        for (idx, _) in path.match_indices('/') {
            let ancestor = &path[..idx];
            if !ancestor.is_empty() {
                insert.execute([ancestor]).map_err(failed)?;
            }
        }
        insert.execute([path.as_str()]).map_err(failed)?;
    }
    Ok(())
}
