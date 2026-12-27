//! Folders: create, rename, move, delete (T126, FR-051, chapter 13 §13.7.10,
//! data-model §A.4).
//!
//! **A folder id is its path** (§13.6, §A.4). Everything awkward in this file
//! follows from that one fact:
//!
//! - a rename or a move **changes the id**, so it is a create at the new key
//!   and a tombstone at the old one, not an update in place;
//! - every descendant `folder_config` id carries the same prefix, so it moves
//!   with its ancestor, and so does every `note.folderPath` inside the subtree;
//! - all of it is **one transaction**. A tree half-moved is a tree no peer can
//!   interpret, and the outbox rows that publish the halves are written in the
//!   same transaction as the halves themselves (FR-030, §A.2).
//!
//! A `folder_config` record is *configuration for* a folder, not the folder
//! itself: its modelled fields are `icon`, `clock`, `createdAt` and
//! `modifiedAt` (§13.7.10). A folder that holds notes exists on desktop
//! whether or not a `folder_config` row describes it, so [`relocate`] moves
//! the notes of a subtree that has no `folder_config` row at all, and
//! [`delete`] refuses a subtree that still holds notes.
//!
//! **Recorded gap, not a guess:** no chapter states what a folder rename does
//! to descendant ids or to `note.folderPath`, and none states whether a folder
//! delete cascades. FR-051 requires the resulting hierarchy to match desktop
//! for the same operations, and a path-keyed id leaves the prefix rewrite as
//! the only self-consistent reading — a rename that did not rewrite would
//! leave the notes behind and fork the folder in two. The cascade is the
//! opposite case: deleting notes is not recoverable, so this module refuses
//! rather than invents one.

use rusqlite::Connection;

use crate::api::errors::StorageError;
use crate::storage::nested_tx;
use crate::storage::repositories::{Change, sync_items};
use crate::sync::outbox::{self, Durable};
use crate::sync::store;

use super::folder_disk_seen;
use super::journal::not_a_journal_day;
use super::note_positions;
use super::notes::link_rewrite::{self, LinkNames, Renamed};
use super::notes::{self, failed, iso, object, tombstone_local};
use super::recreate::write_over_tombstone;
use serde_json::json;

pub(crate) mod merge;
mod outside;
mod write;
pub use outside::{
    create_all_unless_deleted, create_all_unless_deleted_with_color, create_unless_deleted,
    create_unless_deleted_with_color, delete_seen_unless_held, delete_unless_held,
};
pub use write::{create_with_color, set_icon_and_color};

/// The `(type, _)` half of every key this module writes.
pub const ITEM_TYPE: &str = "folder_config";

/// What a rename or a move actually touched.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Relocation {
    pub from: String,
    pub to: String,
    /// `(old path, new path)` for every `folder_config` row that moved,
    /// including the folder named in the request when it has one.
    pub folders: Vec<(String, String)>,
    /// The ids of the notes whose `folderPath` was rewritten.
    pub notes: Vec<String>,
}

/// What a delete tombstoned.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Removal {
    pub folders: Vec<String>,
}

/// Creates a `folder_config` at `path`.
///
/// `icon` is written as an explicit `null` when absent, because §13.7.10 makes
/// the key nullable rather than optional: it is always present, and its value
/// may be `null`.
pub fn create(
    conn: &Connection,
    path: &str,
    icon: Option<&str>,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<String>, StorageError> {
    create_with_color(conn, path, icon, None, device_id, now_ms)
}

/// Sets or clears a folder's icon.
///
/// A folder that holds notes exists on desktop with no `folder_config`, so a
/// folder without a live row gets one created here, carrying the icon. A
/// folder with a row is edited in place: only `icon` and `modifiedAt` change
/// (plus `iconColor: null` when clearing the icon), so a key this build does
/// not model survives (FR-033).
///
/// `None` writes an explicit **`null`**, never an absent key (§13.7.10, §13.4):
/// an absent key reads as "this sender does not know", not "cleared".
pub fn set_icon(
    conn: &Connection,
    path: &str,
    icon: Option<&str>,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<String>, StorageError> {
    set_icon_and_color(conn, path, Some(icon), None, device_id, now_ms)
}

/// Renames a folder in place, keeping its parent.
pub fn rename(
    conn: &Connection,
    path: &str,
    new_name: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Relocation, StorageError> {
    let path = valid_path(path)?;
    let name = valid_name(new_name)?;
    let target = match parent_of(path) {
        Some(parent) => format!("{parent}/{name}"),
        None => name.to_owned(),
    };
    relocate(conn, path, &target, device_id, now_ms)
}

/// Moves a folder under `new_parent`, or to the vault root with `None`.
pub fn move_to(
    conn: &Connection,
    path: &str,
    new_parent: Option<&str>,
    device_id: &str,
    now_ms: i64,
) -> Result<Relocation, StorageError> {
    let path = valid_path(path)?;
    let name = name_of(path);
    let target = match new_parent {
        Some(parent) => format!("{}/{name}", valid_path(parent)?),
        None => name.to_owned(),
    };
    relocate(conn, path, &target, device_id, now_ms)
}

/// Tombstones a folder and every `folder_config` under it.
///
/// **Refuses a subtree that still holds a live note.** No chapter defines a
/// cascading folder delete, and a note tombstone travels to every device in
/// the vault; refusing costs a step in the caller's UI, guessing costs a
/// user's notes.
pub fn delete(
    conn: &Connection,
    path: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Removal, StorageError> {
    let path = valid_path(path)?;
    let tx = nested_tx::begin(conn).map_err(failed)?;

    let held = notes_within_but_days(&tx, path)?;
    if !held.is_empty() {
        return Err(StorageError::Failed {
            what: format!(
                "folder `{path}` still holds {} note(s); move or delete them first",
                held.len()
            ),
        });
    }
    let folders = folders_within(&tx, path)?;
    if folders.is_empty() {
        return Err(StorageError::Failed {
            what: format!("no folder `{path}` to delete"),
        });
    }
    tombstone_all(&tx, &folders, device_id, now_ms)?;
    note_positions::drop_folder(&tx, path)?;
    folder_disk_seen::unmark_tree(&tx, path)?;
    tx.commit().map_err(failed)?;
    Ok(Removal { folders })
}

/// Whether the folder at `path` was deleted, here or on another device: it has
/// no live record and a `folder_config` tombstone (`isDeletedFolder` of
/// Electron's `deleted-folder-prune.ts`). A folder made in a file manager has
/// neither and is not deleted.
pub fn deleted(conn: &Connection, path: &str) -> Result<bool, StorageError> {
    let live: bool = conn
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE path = ?1 AND deleted_at IS NULL)",
            [path],
            |row| row.get(0),
        )
        .map_err(failed)?;
    Ok(!live && store::tombstone_clock(conn, ITEM_TYPE, path)?.is_some())
}

/// Tombstones a folder's whole subtree, for a shell whose folders are
/// directories (desktop): deleting the directory deletes everything in it, and
/// the notes follow through their own deletes. The shell removes the files
/// and deletes the notes; this removes the folder records and the manual order
/// of the subtree, in one transaction.
///
/// Unlike [`delete`] it neither refuses a subtree that still holds notes nor
/// fails on a folder that has no `folder_config` row: a folder made in a file
/// manager has none, and deleting it must still work. A note left live under a
/// deleted folder is the caller's to delete, and is not touched here.
pub fn delete_tree(
    conn: &Connection,
    path: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Removal, StorageError> {
    let path = valid_path(path)?;
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let removal = delete_tree_in(&tx, path, device_id, now_ms)?;
    tx.commit().map_err(failed)?;
    Ok(removal)
}

/// [`delete_tree`] in the caller's transaction, for a path [`valid_path`] accepted.
pub(crate) fn delete_tree_in(
    tx: &Connection,
    path: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Removal, StorageError> {
    let folders = folders_within(tx, path)?;
    tombstone_all(tx, &folders, device_id, now_ms)?;
    note_positions::drop_folder(tx, path)?;
    folder_disk_seen::unmark_tree(tx, path)?;
    Ok(Removal { folders })
}

fn tombstone_all(
    tx: &Connection,
    folders: &[String],
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    for folder in folders {
        tombstone_local(tx, ITEM_TYPE, folder, device_id, now_ms)?;
        outbox::enqueue(tx, &outbox::Change::delete(ITEM_TYPE, folder), now_ms)?;
    }
    Ok(())
}

/// The prefix rewrite both [`rename`] and [`move_to`] are.
fn relocate(
    conn: &Connection,
    from: &str,
    to: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Relocation, StorageError> {
    let to = valid_path(to)?;
    if from == to {
        return Err(StorageError::Failed {
            what: format!("folder `{from}` is already there"),
        });
    }
    if within(to, from) {
        return Err(StorageError::Failed {
            what: format!("folder `{from}` cannot be moved inside itself"),
        });
    }

    let tx = nested_tx::begin(conn).map_err(failed)?;
    if !folders_within(&tx, to)?.is_empty() || !note_rows_within(&tx, to)?.is_empty() {
        return Err(StorageError::Failed {
            what: format!("`{to}` is already in use"),
        });
    }

    let mut folders = Vec::new();
    for folder in folders_within(&tx, from)? {
        let target = rewritten(&folder, from, to);
        move_config(&tx, &folder, &target, device_id, now_ms)?;
        folders.push((folder, target));
    }

    let mut moved = Vec::new();
    let mut renamed = Vec::new();
    let modified_at = iso(now_ms)?;
    for (note_id, folder_path, title, markdown) in notes_within_but_days(&tx, from)? {
        let target = rewritten(&folder_path, from, to);
        let names = LinkNames {
            title,
            folder: (!folder_path.is_empty()).then_some(folder_path),
            markdown,
            file_stem: None,
        };
        renamed.push(Renamed {
            note_id: note_id.clone(),
            to: LinkNames {
                folder: Some(target.clone()),
                ..names.clone()
            },
            from: names,
        });
        let (stored, row_deleted_at) = notes::require_payload_row(&tx, notes::ITEM_TYPE, &note_id)?;
        let changes = [
            (
                "clock",
                Change::Set(notes::next_clock(stored.object(), device_id)?),
            ),
            ("modifiedAt", Change::set(modified_at.clone())),
            ("folderPath", Change::set(target)),
        ];
        sync_items::apply_local_edit_with_stored_in(
            &tx,
            notes::ITEM_TYPE,
            &note_id,
            stored,
            row_deleted_at,
            &changes,
            now_ms,
        )?;
        outbox::enqueue(
            &tx,
            &outbox::Change::upsert(notes::ITEM_TYPE, &note_id),
            now_ms,
        )?;
        moved.push(note_id);
    }

    // The manual order follows the folder, in the same transaction, so a
    // rename or a move never leaves a row at a path that no longer exists.
    note_positions::carry_folder(&tx, from, to)?;
    folder_disk_seen::rekey_tree(&tx, from, to)?;
    tx.commit().map_err(failed)?;
    // After the commit, as a note rename does: the links follow a folder that
    // really moved, and a link that fails to follow does not unmove it.
    link_rewrite::rewrite_inbound(conn, &renamed, device_id, now_ms);
    Ok(Relocation {
        from: from.to_owned(),
        to: to.to_owned(),
        folders,
        notes: moved,
    })
}

/// The `folder_config` records at and under `from` re-keyed to `to`, and the
/// subtree's manual order carried, in the caller's transaction: what a folder
/// the desktop app moved on disk leaves to its records once its notes followed
/// it (`notes::app_move::folder_moved_by_app`). `from` may be a folder no record
/// can name (it then has none); `to` must be one.
#[cfg(feature = "markdown")]
pub(crate) fn rekey_subtree(
    tx: &Connection,
    from: &str,
    to: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    let to = valid_path(to)?;
    for folder in folders_within(tx, from)? {
        let target = rewritten(&folder, from, to);
        move_config(tx, &folder, &target, device_id, now_ms)?;
    }
    note_positions::carry_folder(tx, from, to)?;
    folder_disk_seen::rekey_tree(tx, from, to)
}

/// Re-keys one `folder_config`: the same payload under the new id, and a
/// tombstone under the old one.
///
/// The new row is built from the **stored bytes** of the old one, so a key
/// this build does not model moves with the folder instead of being dropped by
/// the re-key (§13.2, FR-033).
fn move_config(
    tx: &Connection,
    from: &str,
    to: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    let parsed = notes::require_payload(tx, ITEM_TYPE, from)?;
    let mut payload = parsed.object().clone();
    payload.insert("modifiedAt".to_owned(), json!(iso(now_ms)?));

    // The target carries the source's clock, ticked past any tombstone at `to` (#2409).
    write_over_tombstone(tx, ITEM_TYPE, to, payload, device_id, now_ms)?;
    outbox::enqueue(tx, &outbox::Change::upsert(ITEM_TYPE, to), now_ms)?;
    tombstone_local(tx, ITEM_TYPE, from, device_id, now_ms)?;
    outbox::enqueue(tx, &outbox::Change::delete(ITEM_TYPE, from), now_ms)?;
    Ok(())
}

/// Every live `folder_config` path at or under `root`.
///
/// Filtered in Rust rather than with `LIKE`, because a folder name may contain
/// `%` or `_` and a pattern would then match the wrong subtree. A row that
/// will not read is an error, never a skipped row (FR-032's rule generalised:
/// a reader never reports "none" for "could not tell").
fn folders_within(tx: &Connection, root: &str) -> Result<Vec<String>, StorageError> {
    let mut statement = tx
        .prepare("SELECT path FROM folders WHERE deleted_at IS NULL ORDER BY path")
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

/// Every live note at or under `root`, as `(id, folder_path, title, markdown)`. A journal
/// day's `notes` row is not a note: desktop's folder move leaves a day where
/// it is (`moveIndexedNotesWithFolder`), so a folder named `journal` moves
/// without it.
fn notes_within_but_days(
    tx: &Connection,
    root: &str,
) -> Result<Vec<(String, String, String, bool)>, StorageError> {
    live_rows_within(tx, root, &not_a_journal_day("id"))
}

/// Every live `notes` row at or under `root`, a journal day's included: a
/// folder holding only a day is still in use, as desktop refuses to move a
/// folder onto an existing directory (`move-directory.ts`).
fn note_rows_within(
    tx: &Connection,
    root: &str,
) -> Result<Vec<(String, String, String, bool)>, StorageError> {
    live_rows_within(tx, root, "1")
}

fn live_rows_within(
    tx: &Connection,
    root: &str,
    filter: &str,
) -> Result<Vec<(String, String, String, bool)>, StorageError> {
    let mut statement = tx
        .prepare(&format!(
            "SELECT id, folder_path, title, file_type FROM notes
              WHERE deleted_at IS NULL AND folder_path IS NOT NULL AND {filter} ORDER BY id"
        ))
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)? == "markdown",
            ))
        })
        .map_err(failed)?;
    let mut found = Vec::new();
    for row in rows {
        let (id, folder_path, title, markdown) = row.map_err(failed)?;
        if within(&folder_path, root) {
            found.push((id, folder_path, title, markdown));
        }
    }
    Ok(found)
}

/// Whether `path` is `root` or sits under it. A prefix test alone would make
/// `Notes2` a child of `Notes`.
pub(crate) fn within(path: &str, root: &str) -> bool {
    path == root
        || path
            .strip_prefix(root)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// `path` with the `from` prefix replaced by `to`.
pub(crate) fn rewritten(path: &str, from: &str, to: &str) -> String {
    match path.strip_prefix(from) {
        Some(rest) => format!("{to}{rest}"),
        None => path.to_owned(),
    }
}

/// The parent of a folder path, or `None` at the vault root.
pub(crate) fn parent_of(path: &str) -> Option<&str> {
    path.rsplit_once('/').map(|(parent, _)| parent)
}

/// The last segment of a folder path.
pub(crate) fn name_of(path: &str) -> &str {
    path.rsplit_once('/').map_or(path, |(_, name)| name)
}

/// A folder path: at least one segment, no empty segment, no traversal.
///
/// The path is an item id on the wire and a prefix every descendant carries,
/// so a malformed one is refused at the door rather than stored and puzzled
/// over on another device.
pub fn valid_path(path: &str) -> Result<&str, StorageError> {
    let ok = !path.is_empty()
        && !path.starts_with('/')
        && !path.ends_with('/')
        && path.split('/').all(segment_ok);
    if ok {
        Ok(path)
    } else {
        Err(StorageError::Failed {
            what: format!("`{path}` is not a folder path"),
        })
    }
}

/// One segment of a folder path.
pub fn valid_name(name: &str) -> Result<&str, StorageError> {
    if segment_ok(name) && !name.contains('/') {
        Ok(name)
    } else {
        Err(StorageError::Failed {
            what: format!("`{name}` is not a folder name"),
        })
    }
}

fn segment_ok(segment: &str) -> bool {
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && !segment.contains('\0')
        && segment.trim() == segment
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sibling_sharing_a_prefix_is_not_a_child() {
        assert!(within("Notes", "Notes"));
        assert!(within("Notes/Protocol", "Notes"));
        assert!(!within("Notes2", "Notes"));
        assert!(!within("Note", "Notes"));
    }

    #[test]
    fn the_prefix_rewrite_keeps_the_tail() {
        assert_eq!(rewritten("Notes/A/B", "Notes", "Archive"), "Archive/A/B");
        assert_eq!(rewritten("Notes", "Notes", "Archive/2026"), "Archive/2026");
        assert_eq!(rewritten("Other", "Notes", "Archive"), "Other");
    }

    #[test]
    fn a_path_is_refused_before_it_can_become_an_item_id() {
        assert!(valid_path("Notes/Protocol").is_ok());
        assert!(valid_path("").is_err());
        assert!(valid_path("/Notes").is_err());
        assert!(valid_path("Notes/").is_err());
        assert!(valid_path("Notes//Protocol").is_err());
        assert!(valid_path("Notes/../etc").is_err());
        assert!(valid_path("Notes/ Protocol").is_err());
        assert!(valid_name("Protocol").is_ok());
        assert!(valid_name("a/b").is_err());
    }

    #[test]
    fn a_parent_and_a_name_come_out_of_the_path() {
        assert_eq!(parent_of("Notes/Protocol"), Some("Notes"));
        assert_eq!(parent_of("Notes"), None);
        assert_eq!(name_of("Notes/Protocol"), "Protocol");
        assert_eq!(name_of("Notes"), "Notes");
    }
}
