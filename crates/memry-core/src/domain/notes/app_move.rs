//! The app's own rename or move of a note's file (desktop Step 13g, #3530), after
//! `renameNote` and `moveNote` (`apps/desktop/src/main/vault/notes-rename.ts`), markdown and
//! file notes (PDF, image, audio, video) alike. Under its rows' lane the vault tier records
//! the move ([`begin`]), moves the file, and then calls [`moved_by_app`]. That one transaction
//! moves the record, the file's `note_files` row and the manual slot together, and forgets the
//! record of the move.
//!
//! The order is what makes a crash converge. Until the transaction, the note's record of the
//! move names both paths and the title, and the vault tier's next open, before its watcher
//! starts (13g-1c), finishes the move when the file is at the new path and forgets it when it
//! is not ([`pending`], [`abandon`]; the record's format is a contract, [`Recorded`]). That
//! works for a file note too, whose row has no hash to pair a moved file by. After the
//! transaction, file, row and record all agree. A failed transaction changes nothing, so the
//! tier moves the file back. A record that moved without its row is never left behind, which
//! the watcher's two steps (record, then row) allow.
//!
//! Power loss converges as a crash does only when the disk has the steps in this order:
//! [`begin`] syncs its write (`synchronous = FULL`) before the file moves, and the tier syncs
//! the file's folder after the rename and before the transaction (13g-1c). The transaction
//! itself may be lost; the record then finishes it again.
//!
//! The record takes the title the person gave, not the file name, which is the title with
//! the characters a file name cannot hold replaced (Electron's `title: newTitle`). A move keeps
//! the title. A rename keeps the note's manual slot. A move drops the slot of the old folder
//! and puts the note above every placed sibling of the new one (`placeNewItemAtTop`), as a new
//! note there would be.
//!
//! A move that changes what the file is (a note into a journal day's path, a day out of the
//! journal or to another day's) leaves the record as it was, owed the move
//! ([`super::identity::owe_place`]), and only the row follows the file; the tier's next open
//! makes it as the watcher's move is made ([`super::removal::crossed`], Step 13m-6).
//!
//! A folder the app renames or moves (Step 13h) moves each note in it the same way: every
//! note's move and the folder's own are recorded first ([`begin_folder`], one synced write),
//! the folder moves on disk, and [`folder_moved_by_app`] then moves every record and row,
//! re-keys the folder's `folder_config` records and carries its manual order, in one
//! transaction that forgets all of those records. A crash in between leaves them, and the next
//! open runs that same transaction for the notes it finds moved ([`pending_folders`],
//! [`abandon_folder`]), so no peer keeps a folder record at the old path.
//!
//! The inbound `[[link]]` rewrite is not here: it edits other notes' files, which only the
//! vault tier writes.

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::failed;
use super::identity::{folder_of, follow, live_place, owe_in, settle_place};
use crate::api::errors::StorageError;
use crate::domain::{folders, note_files, note_positions};
use crate::storage::nested_tx;
use crate::sync::attachments::records;
use crate::sync::attachments::store::{files, upload_queue};

/// Where the app moved a note's file.
#[derive(Debug, Clone, Copy)]
pub struct AppMoved<'a> {
    /// The row's path before the move.
    pub old_path: &'a str,
    /// Vault-relative, `/`-separated; no other row may hold it.
    pub new_path: &'a str,
    /// The title the person gave, or `None` to keep the record's (a move). Always `None`
    /// without `keeps_kind`: the record keeps its title then, as it keeps its folder.
    pub title: Option<&'a str>,
    /// The new path is what the file was: the record's journal day (none for a note) is the
    /// day the new path names. The tier knows the journal folder and format, so it decides.
    pub keeps_kind: bool,
}

/// The `meta` key of a note's record of an app move, before the note's id: one row per note
/// whose file may have moved and whose record has not followed ([`begin`]).
const PREFIX: &str = "notes.app_move.v1:";
/// The first key after every key with [`PREFIX`] (`:` is followed by `;`).
const PREFIX_END: &str = "notes.app_move.v1;";

/// The `meta` key of a folder's record of an app move, before the folder's old path: outside
/// [`PREFIX`]'s range, so a build that knows only the notes' records never reads it.
const FOLDER_PREFIX: &str = "notes.folder_move.v1:";
/// The first key after every key with [`FOLDER_PREFIX`].
const FOLDER_PREFIX_END: &str = "notes.folder_move.v1;";

/// The `version` of the record this build writes and acts on.
const RECORD_VERSION: u64 = 1;

/// The `meta` key of `note_id`'s record of an app move.
pub fn record_key(note_id: &str) -> String {
    format!("{PREFIX}{note_id}")
}

/// A note's app move that [`begin`] recorded and that was not finished or forgotten.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingMove {
    pub old_path: String,
    pub new_path: String,
    pub title: Option<String>,
}

/// What a note's [`record_key`] holds.
///
/// The value is JSON, `{"version": 1, "oldPath", "newPath", "title"}`, a format that crosses
/// builds: a build before this one does not know the key; every later build reads a version 1
/// record as this build writes it, and a field a later build adds to version 1 is ignored here.
/// A record of another version, or one that does not parse, is [`Recorded::Unreadable`]:
/// nothing here acts on it, replaces it or deletes it, and it holds back that note's moves
/// only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Recorded {
    /// A version 1 record, which this build finishes or forgets.
    Move(PendingMove),
    /// A record this build cannot act on, left for the build that wrote it; says why.
    Unreadable(String),
}

/// Why [`begin`] did not record a move.
#[derive(Debug, thiserror::Error)]
pub enum BeginError {
    /// The note's last move is recorded and not settled: its file may be at either path, so
    /// it moves again only after the next open settled that.
    #[error("the last move of this note did not finish; reopen the vault to finish it")]
    Unsettled,
    /// Another version of the app recorded a move of the note that this one cannot read.
    #[error(
        "another version of the app recorded a move of this note that this version cannot \
         finish ({0}); open the vault in that version"
    )]
    Unreadable(String),
    /// A folder's delete found this row, whose id no note delete can tombstone (a journal
    /// day's, or a row with no note); nothing was recorded.
    #[error("the folder holds {0}, which is not a note this delete can take")]
    NotANote(String),
    #[error(transparent)]
    Storage(#[from] StorageError),
}

/// A folder's app move that [`begin_folder`] recorded and that was not finished or forgotten.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingFolderMove {
    pub from: String,
    pub to: String,
}

/// What a folder's record holds: JSON `{"version": 1, "from", "to"}`, a format that crosses
/// builds as [`Recorded`]'s does, and read the same way: another version, or a record that
/// does not parse, is left as it is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FolderRecorded {
    Move(PendingFolderMove),
    Unreadable(String),
}

#[derive(Serialize, Deserialize)]
struct FolderRecord {
    version: u64,
    from: String,
    to: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    version: u64,
    old_path: String,
    new_path: String,
    title: Option<String>,
}

/// Records the note's move before its file moves, on disk before it returns
/// (`synchronous = FULL` for this one write), so the next open knows of it whatever happens
/// to the file next. Writes no note. One move per note: refused while the note has a record.
///
/// Runs on its own, never inside a transaction: SQLite refuses to change `synchronous` inside
/// one ("Safety level may not be changed inside a transaction"), so `begin` would fail there
/// and record nothing.
pub fn begin(conn: &Connection, note_id: &str, moved: &AppMoved<'_>) -> Result<(), BeginError> {
    begin_records(conn, &[(note_id, *moved)], None)
}

/// [`begin`] for a folder the app moves from `from` to `to`, and for every note in it: each
/// note's record and the folder's, or none, in one synced transaction. Refused when any of the
/// notes has a record, or the folder has one.
pub fn begin_folder(
    conn: &Connection,
    from: &str,
    to: &str,
    moves: &[(&str, AppMoved<'_>)],
) -> Result<(), BeginError> {
    begin_records(conn, moves, Some((from, to)))
}

fn begin_records(
    conn: &Connection,
    moves: &[(&str, AppMoved<'_>)],
    folder: Option<(&str, &str)>,
) -> Result<(), BeginError> {
    let mut records = Vec::with_capacity(moves.len() + 1);
    if let Some((from, to)) = folder {
        match recorded_folder(conn, from)? {
            Some(FolderRecorded::Move(_)) => return Err(BeginError::Unsettled),
            Some(FolderRecorded::Unreadable(why)) => return Err(BeginError::Unreadable(why)),
            None => {}
        }
        let record = FolderRecord {
            version: RECORD_VERSION,
            from: from.to_owned(),
            to: to.to_owned(),
        };
        records.push((folder_key(from), json(&record)?));
    }
    for (note_id, moved) in moves {
        match recorded(conn, note_id)? {
            Some(Recorded::Move(_)) => return Err(BeginError::Unsettled),
            Some(Recorded::Unreadable(why)) => return Err(BeginError::Unreadable(why)),
            None => {}
        }
        let record = Record {
            version: RECORD_VERSION,
            old_path: moved.old_path.to_owned(),
            new_path: moved.new_path.to_owned(),
            title: moved.title.map(str::to_owned),
        };
        records.push((record_key(note_id), json(&record)?));
    }
    Ok(write_synced(conn, &records)?)
}

/// Inserts `records` into `meta` in one transaction, on disk before it returns
/// (`synchronous = FULL` for this one write). A record written and a setting not restored is
/// still an `Err`: the caller does not touch the disk, so the record names a change that never
/// happened, and the next open finds that out and forgets it.
pub(super) fn write_synced(
    conn: &Connection,
    records: &[(String, String)],
) -> Result<(), StorageError> {
    let was: i64 = conn
        .query_row("PRAGMA synchronous", [], |row| row.get(0))
        .map_err(failed)?;
    conn.pragma_update(None, "synchronous", "FULL")
        .map_err(failed)?;
    let written = insert_records(conn, records);
    let restored = conn.pragma_update(None, "synchronous", was);
    written?;
    restored.map_err(failed)
}

fn json(record: &impl Serialize) -> Result<String, StorageError> {
    serde_json::to_string(record).map_err(|error| StorageError::Failed {
        what: error.to_string(),
    })
}

fn insert_records(conn: &Connection, records: &[(String, String)]) -> Result<(), StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    for (key, value) in records {
        tx.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)",
            params![key, value],
        )
        .map_err(failed)?;
    }
    tx.commit().map_err(failed)
}

/// Every note's record, in note id order.
pub fn pending(conn: &Connection) -> Result<Vec<(String, Recorded)>, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT substr(key, ?1), value FROM meta WHERE key >= ?2 AND key < ?3 ORDER BY key",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(
            params![PREFIX.len() as i64 + 1, PREFIX, PREFIX_END],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .map_err(failed)?;
    rows.map(|row| {
        let (note_id, value) = row.map_err(failed)?;
        Ok((note_id, parse(&value)))
    })
    .collect()
}

fn recorded(conn: &Connection, note_id: &str) -> Result<Option<Recorded>, StorageError> {
    let mut statement = conn
        .prepare_cached("SELECT value FROM meta WHERE key = ?1")
        .map_err(failed)?;
    let mut rows = statement
        .query(params![record_key(note_id)])
        .map_err(failed)?;
    match rows.next().map_err(failed)? {
        Some(row) => Ok(Some(parse(&row.get::<_, String>(0).map_err(failed)?))),
        None => Ok(None),
    }
}

fn parse(value: &str) -> Recorded {
    let version = match serde_json::from_str::<serde_json::Value>(value) {
        Ok(json) => json.get("version").and_then(serde_json::Value::as_u64),
        Err(error) => {
            return Recorded::Unreadable(format!("a record that does not parse: {error}"));
        }
    };
    match version {
        Some(RECORD_VERSION) => match serde_json::from_str::<Record>(value) {
            Ok(record) => Recorded::Move(PendingMove {
                old_path: record.old_path,
                new_path: record.new_path,
                title: record.title,
            }),
            Err(error) => {
                Recorded::Unreadable(format!("a version 1 record that does not parse: {error}"))
            }
        },
        Some(version) => Recorded::Unreadable(format!("a version {version} record")),
        None => Recorded::Unreadable("a record with no version".to_owned()),
    }
}

/// Forgets the note's record of the move from `old_path` to `new_path`: the file did not
/// move, went back, or the note followed it. Any other record of the note stays, and so does
/// one this build cannot read. True when one was forgotten.
pub fn abandon(
    conn: &Connection,
    note_id: &str,
    old_path: &str,
    new_path: &str,
) -> Result<bool, StorageError> {
    let names_it = matches!(
        recorded(conn, note_id)?,
        Some(Recorded::Move(recorded))
            if recorded.old_path == old_path && recorded.new_path == new_path
    );
    if names_it {
        conn.execute(
            "DELETE FROM meta WHERE key = ?1",
            params![record_key(note_id)],
        )
        .map_err(failed)?;
    }
    Ok(names_it)
}

/// The `meta` key of the record of an app move of the folder at `from`.
fn folder_key(from: &str) -> String {
    format!("{FOLDER_PREFIX}{from}")
}

/// Every folder's record, by old path.
pub fn pending_folders(conn: &Connection) -> Result<Vec<FolderRecorded>, StorageError> {
    let mut statement = conn
        .prepare("SELECT value FROM meta WHERE key >= ?1 AND key < ?2 ORDER BY key")
        .map_err(failed)?;
    let rows = statement
        .query_map(params![FOLDER_PREFIX, FOLDER_PREFIX_END], |row| {
            row.get::<_, String>(0)
        })
        .map_err(failed)?;
    rows.map(|row| Ok(parse_folder(&row.map_err(failed)?)))
        .collect()
}

fn recorded_folder(conn: &Connection, from: &str) -> Result<Option<FolderRecorded>, StorageError> {
    let value: Option<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = ?1",
            params![folder_key(from)],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    Ok(value.as_deref().map(parse_folder))
}

fn parse_folder(value: &str) -> FolderRecorded {
    let version = match serde_json::from_str::<serde_json::Value>(value) {
        Ok(json) => json.get("version").and_then(serde_json::Value::as_u64),
        Err(error) => {
            return FolderRecorded::Unreadable(format!("a record that does not parse: {error}"));
        }
    };
    match version {
        Some(RECORD_VERSION) => match serde_json::from_str::<FolderRecord>(value) {
            Ok(record) => FolderRecorded::Move(PendingFolderMove {
                from: record.from,
                to: record.to,
            }),
            Err(error) => FolderRecorded::Unreadable(format!(
                "a version 1 record that does not parse: {error}"
            )),
        },
        Some(version) => FolderRecorded::Unreadable(format!("a version {version} record")),
        None => FolderRecorded::Unreadable("a record with no version".to_owned()),
    }
}

/// Forgets the folder's record of the move from `from` to `to`; any other record stays. True
/// when one was forgotten.
pub fn abandon_folder(conn: &Connection, from: &str, to: &str) -> Result<bool, StorageError> {
    let names_it = matches!(
        recorded_folder(conn, from)?,
        Some(FolderRecorded::Move(recorded)) if recorded.to == to
    );
    if names_it {
        conn.execute("DELETE FROM meta WHERE key = ?1", params![folder_key(from)])
            .map_err(failed)?;
    }
    Ok(names_it)
}

/// A pulled title can move only the file that landed for this note, never a
/// replacement still on its way or an embed that happens to share its name.
pub fn landed_place(
    conn: &Connection,
    note_id: &str,
    path: &str,
) -> Result<Option<(String, Option<String>)>, StorageError> {
    let Some(id) = records::own_file(conn, note_id, path)?.and_then(|file| file.named) else {
        return Ok(None);
    };
    if files::recorded_id(conn, note_id, path)?.as_ref() != Some(&id) {
        return Ok(None);
    }
    live_place(conn, note_id)
}

/// The record, row, manual slot and matching own attachment (including its stamp)
/// follow the file in the transaction that forgets the move ([`begin`], [`abandon`]).
/// An `Err` leaves all of it as it was.
pub fn moved_by_app(
    conn: &Connection,
    note_id: &str,
    moved: &AppMoved<'_>,
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    debug_assert!(
        moved.keeps_kind || moved.title.is_none(),
        "a move that changes what the file is keeps the record's title"
    );
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let (old, new) = (moved.old_path, moved.new_path);
    let mut carry_file = false;
    if old != new
        && moved.keeps_kind
        && let Some(own) = records::own_file(&tx, note_id, old)?
    {
        // The uploader keeps its original path until settlement. Recheck under
        // the writer even when write-back already checked before the disk move.
        if upload_queue::has_pending(&tx, note_id, old)?
            || upload_queue::has_pending(&tx, note_id, new)?
        {
            return Err(StorageError::Failed {
                what: format!("file note {note_id} has a pending upload at a move path"),
            });
        }
        if moved.title.is_none()
            && folder_of(old) == folder_of(new)
            && live_place(&tx, note_id)?
                .is_some_and(|(_, folder)| folder.as_deref().unwrap_or("") != folder_of(new))
        {
            return Err(StorageError::Failed {
                what: format!("file note {note_id} changed folders during its rename"),
            });
        }
        if let Some(id) = files::recorded_id(&tx, note_id, old)? {
            // move_record takes over a stale destination. A note move cannot
            // assume a destination record (even one without an id) is stale.
            if own.named.as_ref() != Some(&id)
                || files::records(&tx, note_id)?
                    .iter()
                    .any(|file| file.path == new)
            {
                return Err(StorageError::Failed {
                    what: format!(
                        "attachment records conflict with the move of file note {note_id}"
                    ),
                });
            }
            carry_file = true;
        }
    }
    follow_file(&tx, note_id, moved, device_id, now_ms, |tx| {
        let (old_folder, new_folder) = (folder_of(moved.old_path), folder_of(moved.new_path));
        if old_folder == new_folder {
            note_positions::carry(tx, moved.old_path, moved.new_path)
        } else {
            note_positions::remove(tx, moved.old_path)?;
            note_positions::place_at_top(tx, moved.new_path, new_folder)
        }
    })?;
    if carry_file {
        files::move_record(&tx, note_id, old, new, now_ms)?;
    }
    tx.commit().map_err(failed)
}

/// The folder `from` is at `to` on disk now, with every note in it ([`AppMoved`] each, under
/// `to`): records, rows and the folder's `folder_config` records follow, and its manual order
/// is carried, notes' slots included, in one transaction that also forgets each note's record
/// of the move and the folder's ([`begin_folder`]). An `Err` leaves all of it as it was.
pub fn folder_moved_by_app(
    conn: &Connection,
    from: &str,
    to: &str,
    moves: &[(&str, AppMoved<'_>)],
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    for (note_id, moved) in moves {
        follow_file(&tx, note_id, moved, device_id, now_ms, |_| Ok(()))?;
    }
    folders::rekey_subtree(&tx, from, to, device_id, now_ms)?;
    abandon_folder(&tx, from, to)?;
    tx.commit().map_err(failed)
}

/// One note's record and row follow its file, in the caller's transaction; `place` moves its
/// manual slot when the file kept what it is.
fn follow_file(
    tx: &Connection,
    note_id: &str,
    moved: &AppMoved<'_>,
    device_id: &str,
    now_ms: i64,
    place: impl FnOnce(&Connection) -> Result<(), StorageError>,
) -> Result<(), StorageError> {
    if moved.keeps_kind {
        let new_folder = folder_of(moved.new_path);
        let folder = (!new_folder.is_empty()).then_some(new_folder);
        follow(tx, note_id, moved.title, folder, device_id, now_ms)?;
        place(tx)?;
        settle_place(tx, note_id)?;
    } else {
        owe_in(tx, note_id, moved.old_path, now_ms)?;
    }
    note_files::rename_path(tx, note_id, moved.new_path)?;
    abandon(tx, note_id, moved.old_path, moved.new_path).map(drop)
}
