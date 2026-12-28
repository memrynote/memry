//! Recovery of a corrupt `data.db`: quarantine the file, build a fresh one, and
//! salvage every row that can still be read.
//!
//! Nothing is deleted. The damaged file keeps its name plus `.corrupt-<unix ms>`
//! (and its `-wal` and `-shm` with the same suffixes), because it may be the only
//! copy of anything that has not synced yet.
//!
//! Unlike the Electron recovery, which carries four tables and lets the rest
//! refill from vault files, **every** core table is salvaged. Core rows (tasks,
//! projects, the outbox, Yjs updates) have no other copy until they sync. The
//! `meta` table travels with them, so `device.id` survives and the vault does not
//! turn into a stranger to the server.
//!
//! **Resumable, and finished exactly once.** Before the file moves, the
//! quarantine's path is written to a marker beside the database
//! (`data.db.recovering`). The salvage then runs in ONE transaction that also
//! inserts a `recovery_log` row for that quarantine, so the rows and the proof
//! that they were carried over commit together or not at all. The marker is a
//! hint, the log row is the truth:
//!
//! - marker, quarantine on disk, no log row: the salvage did not finish. The
//!   verified open refuses, the default open finishes it (the database it
//!   salvages into holds no user rows: nothing opens it before this).
//! - marker and a log row: the salvage finished. A marker that could not be
//!   removed is removed on the next open and never triggers a second salvage,
//!   which would bring back rows deleted since.
//! - marker, no log row, quarantine gone (a shell pruned it, or the app died
//!   before the move): the live `data.db` is opened as it is, never moved aside.
//!   If the live database is gone too, refuse the open and keep the marker.
//!   Shells must not prune the quarantine a marker names while no log row
//!   records it.
//!
//! Failures sort by SQLite's error code. Damage in the quarantined file
//! (`CORRUPT`, `NOTADB`) is permanent: the log row records what was lost and the
//! marker goes, because retrying cannot help; so is an I/O error reading the
//! quarantine, which repeats on every launch. Anything else (disk full, a lock,
//! an I/O error writing the fresh database, an unreadable file) is transient: nothing commits, the marker
//! stays, and the open fails instead of handing out an empty database.
//!
//! Salvage never overwrites a row the fresh database holds (`ON CONFLICT DO
//! NOTHING`). A row the fresh schema refuses, and a table that cannot be read to
//! the end, are counted in the [`RecoveryReport`] and the log row.
//!
//! Synced rows the damage took come back on the next sync (#3517): the same
//! transaction runs [`restart_sync`]. The outbox and every clock stay as salvaged.

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags, params};

use crate::api::errors::StorageError;
use crate::storage::guard::is_damage;
use crate::storage::nested_tx;
use crate::storage::quarantine::{free_name, move_to, now_ms};
pub use crate::storage::salvage::TableSalvage;
use crate::storage::salvage::{copy_table, is_transient, plain_tables, transient};
use crate::storage::{guard, open_data_unchecked};
use crate::sync::hardening::manifest_watermark::META_MANIFEST_WATERMARK;
use crate::sync::store::RECORD_CURSOR_SCOPE;

/// What recovery did, for the log.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecoveryReport {
    /// Where the damaged database now lives. Never pruned by core: it may be the
    /// only copy of unsynced work, so the shell should tell the user where it is.
    pub quarantined: PathBuf,
    pub tables: Vec<TableSalvage>,
    /// Set when the damaged file would not open or list its tables. The fresh
    /// database is empty in that case and the quarantined file still holds every
    /// row: nothing is lost, but nothing was carried over either.
    pub salvage_error: Option<String>,
    /// The damaged `meta` could not be read whole and no `vault.id` came over,
    /// so the next open mints a new one (#3534, the Step 08c recovery case):
    /// records stamped with the old id (a canvas's `vaultId`) stop matching,
    /// and the server vault binding (`sync.server_vault_id`) went with it.
    pub vault_id_lost: bool,
}

impl RecoveryReport {
    /// What could not be carried over, or `None` for a clean salvage. The same
    /// text is stored in the database's `recovery_log`.
    pub fn problems(&self) -> Option<String> {
        let text = describe(
            &self.tables,
            self.salvage_error.as_deref(),
            self.vault_id_lost,
        );
        (!text.is_empty()).then_some(text)
    }
}

/// The report line for [`RecoveryReport::vault_id_lost`].
const VAULT_ID_LOST: &str = "meta: no vault id came over, so the next open mints a new one; \
     records stamped with the old id (a canvas's vaultId) no longer match it, and sync stays \
     off until the server vault is bound again";

fn describe(tables: &[TableSalvage], salvage_error: Option<&str>, vault_id_lost: bool) -> String {
    let mut parts: Vec<String> = salvage_error.map(str::to_owned).into_iter().collect();
    if vault_id_lost {
        parts.push(VAULT_ID_LOST.to_owned());
    }
    for table in tables {
        if let Some(err) = &table.read_error {
            parts.push(format!("{}: {err}", table.table));
        }
        if let Some(skipped) = &table.skipped {
            parts.push(format!("{}: {skipped}", table.table));
        }
        if table.rejected > 0 {
            parts.push(format!("{}: {} rows refused", table.table, table.rejected));
        }
    }
    parts.join("; ")
}

/// The marker beside `path` (`data.db.recovering`): written before a recovery starts, removed
/// after it settled. A file there means a recovery may be under way, so a caller that replaces
/// `path` must leave it alone, and a process that must not run the recovery (the desktop command
/// line) refuses while it is there.
pub fn marker_path(path: &Path) -> PathBuf {
    PathBuf::from(format!("{}.recovering", path.display()))
}

pub(crate) fn io_failure(what: &str, path: &Path, err: &dyn std::fmt::Display) -> StorageError {
    StorageError::Failed {
        what: format!("recovery could not check {what} {}: {err}", path.display()),
    }
}

/// Whether `path` holds the proof that the salvage of `quarantined` finished.
/// Only a missing database, a missing table or row, or a damaged file mean "no":
/// a busy, locked or unreadable one is an error, because answering "no" would
/// salvage a second time and bring back rows deleted since.
fn completed(path: &Path, quarantined: &Path) -> Result<bool, StorageError> {
    let Some(name) = quarantined.file_name() else {
        return Ok(false);
    };
    if !path
        .try_exists()
        .map_err(|err| io_failure("the database", path, &err))?
    {
        return Ok(false);
    }
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|err| io_failure("the database", path, &err))?;
    match conn.query_row(
        "SELECT 1 FROM recovery_log WHERE quarantine_name = ?1",
        [name.to_string_lossy()],
        |_| Ok(()),
    ) {
        Ok(()) => Ok(true),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(false),
        Err(err) if is_damage(&err) || err.to_string().contains("no such table") => Ok(false),
        Err(err) => Err(io_failure("the recovery log in", path, &err)),
    }
}

/// What the marker beside a database says.
pub(super) enum Marker {
    /// No marker, or one that is not a file (nothing to act on).
    Absent,
    /// An unfinished recovery: the quarantine is on disk and unrecorded.
    Pending(PathBuf),
    Recorded,
    Missing(MissingQuarantine),
}

pub(super) fn marker_state(path: &Path) -> Result<Marker, StorageError> {
    let marker = marker_path(path);
    // A directory is not a marker (and Windows reports reading one as "access
    // denied", which would read as an undecidable marker).
    if marker.is_dir() {
        return Ok(Marker::Absent);
    }
    let text = match std::fs::read_to_string(&marker) {
        Ok(text) => text,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Marker::Absent),
        Err(err) => return Err(io_failure("the marker", &marker, &err)),
    };
    let quarantined = PathBuf::from(text.trim());
    if quarantined.as_os_str().is_empty() {
        return Ok(Marker::Absent);
    }
    // A stat error is not "gone": treating it so would drop the marker and
    // abandon the salvage.
    let on_disk = quarantined
        .try_exists()
        .map_err(|err| io_failure("the quarantine", &quarantined, &err))?;
    if completed(path, &quarantined)? {
        return Ok(Marker::Recorded);
    }
    if on_disk {
        return Ok(Marker::Pending(quarantined));
    }
    Ok(Marker::Missing(MissingQuarantine {
        database: path.to_owned(),
        quarantined,
    }))
}

/// A marker with neither a quarantine nor proof of salvage. An open that fails
/// before it reports the warning must leave the marker for the next attempt.
pub struct MissingQuarantine {
    database: PathBuf,
    quarantined: PathBuf,
}

impl MissingQuarantine {
    pub fn name(&self) -> &str {
        self.quarantined
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or_default()
    }

    pub fn acknowledge(self) {
        let marker = marker_path(&self.database);
        match std::fs::read_to_string(&marker) {
            Ok(target) if Path::new(target.trim()) == self.quarantined => {
                remove_marker(&self.database)
            }
            Ok(_) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => eprintln!(
                "memry recovery: could not check {}: {err}",
                marker.display()
            ),
        }
    }

    pub(crate) fn report(self) {
        eprintln!("memry recovery: {self}");
        self.acknowledge();
    }
}

impl std::fmt::Display for MissingQuarantine {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "Quarantine {} is missing and has no matching recovery record.",
            self.name()
        )
    }
}

/// The quarantined file of a recovery that has not finished: a marker beside
/// `path`, a quarantine still on disk, and no `recovery_log` row for it. An
/// error means that could not be decided, and the caller must not open.
pub fn pending_recovery(path: &Path) -> Result<Option<PathBuf>, StorageError> {
    Ok(match marker_state(path)? {
        Marker::Pending(quarantined) => Some(quarantined),
        _ => None,
    })
}

fn write_marker(path: &Path, quarantined: &Path) -> Result<(), StorageError> {
    let marker = marker_path(path);
    let failed = |err: std::io::Error| StorageError::Failed {
        what: format!(
            "could not record the recovery in {}: {err}",
            marker.display()
        ),
    };
    let mut file = std::fs::File::create(&marker).map_err(failed)?;
    std::io::Write::write_all(&mut file, quarantined.display().to_string().as_bytes())
        .map_err(failed)?;
    file.sync_all().map_err(failed)
}

/// Removes the marker. A marker that stays is harmless (see the module docs), so
/// a failure is logged and never fails an open or a finished recovery.
pub(super) fn remove_marker(path: &Path) {
    let marker = marker_path(path);
    if let Err(err) = std::fs::remove_file(&marker)
        && err.kind() != std::io::ErrorKind::NotFound
    {
        eprintln!(
            "memry recovery: could not remove {}: {err}",
            marker.display()
        );
    }
}

/// Moves the database at `path` aside, creates a fresh migrated one in its
/// place, and copies the salvageable rows into it. The fresh database is closed
/// again on return; open it with [`open_data`](crate::storage::open_data).
///
/// Call it again after a failure and it resumes from the quarantined file (see
/// the module docs). The caller closes every handle on `path` first: an open
/// connection would keep writing to the file that was just renamed.
pub fn quarantine_and_rebuild(path: &Path) -> Result<RecoveryReport, StorageError> {
    rebuild(path, &open_data_unchecked)
}

fn rebuild(
    path: &Path,
    open_fresh: &dyn Fn(&Path) -> Result<crate::storage::Db, StorageError>,
) -> Result<RecoveryReport, StorageError> {
    guard::refuse_foreign_schema(path)?;
    // No unfinished recovery (a marker without its quarantine means the app died
    // before the move): this is a new one.
    let quarantined = match pending_recovery(path)? {
        Some(quarantined) => quarantined,
        None => {
            let _ = crate::storage::clean_close::invalidate(path);
            let planned = free_name(path, "corrupt", now_ms());
            write_marker(path, &planned)?;
            move_to(path, &planned)?;
            planned
        }
    };
    let fresh = open_fresh(path)?;
    let (tables, salvage_error, vault_id_lost) =
        fresh.call_blocking(|conn| salvage(&quarantined, conn))?;
    drop(fresh);
    remove_marker(path);
    Ok(RecoveryReport {
        quarantined,
        tables,
        salvage_error,
        vault_id_lost,
    })
}

type Copied = (Vec<TableSalvage>, Option<String>);
/// What the salvage copied, why it could not start, and whether `vault.id`
/// is missing from the fresh database afterwards.
type Salvaged = (Vec<TableSalvage>, Option<String>, bool);

/// Copies every table present in both files, over the columns both have, and
/// records the recovery, all in one transaction. `Err` means nothing committed.
fn salvage(backup: &Path, fresh: &mut Connection) -> Result<Salvaged, StorageError> {
    // Insertion order is the damaged file's, not the foreign-key order of the
    // fresh schema, so salvage would reject rows for ordering reasons alone.
    fresh
        .execute_batch("PRAGMA foreign_keys = OFF")
        .map_err(|err| transient("suspend foreign keys", &err))?;
    let outcome = salvage_in_transaction(backup, fresh);
    if let Err(err) = fresh.execute_batch("PRAGMA foreign_keys = ON") {
        eprintln!("memry recovery: could not restore foreign keys: {err}");
    }
    outcome
}

fn salvage_in_transaction(backup: &Path, fresh: &mut Connection) -> Result<Salvaged, StorageError> {
    let tx = nested_tx::begin(fresh).map_err(|err| transient("begin the salvage", &err))?;
    let (tables, salvage_error) = copy_all(backup, &tx)?;
    restart_sync(&tx)?;
    let copied: u64 = tables.iter().map(|t| t.copied).sum();
    let rejected: u64 = tables.iter().map(|t| t.rejected).sum();
    let vault_id_lost = vault_id_lost(&tx, &tables, salvage_error.is_some())?;
    crate::storage::recovery_sync::after_salvage(&tx, &tables)?;
    let name = backup
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    tx.execute(
        "INSERT OR REPLACE INTO recovery_log \
         (quarantine_name, completed_at, rows_copied, rows_rejected, detail) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            name,
            i64::try_from(now_ms()).unwrap_or(i64::MAX),
            i64::try_from(copied).unwrap_or(i64::MAX),
            i64::try_from(rejected).unwrap_or(i64::MAX),
            describe(&tables, salvage_error.as_deref(), vault_id_lost),
        ],
    )
    .map_err(|err| transient("record the recovery", &err))?;
    tx.commit()
        .map_err(|err| transient("commit the salvage", &err))?;
    Ok((tables, salvage_error, vault_id_lost))
}

/// A row the damage took sits behind the salvaged record cursor and below the
/// salvaged manifest watermark, so neither the feed nor the manifest check
/// would ever fetch it again. The next pull reads the feed from the start (a
/// row still held is an identical skip, chapter 06 §6.5.2 P4), and the next
/// manifest check lists every row both ways. Electron gets the same by leaving
/// `sync_state` out of its salvage (`data-db-recovery.ts:14-22`).
fn restart_sync(conn: &Connection) -> Result<(), StorageError> {
    conn.execute(
        "UPDATE sync_cursors SET cursor = NULL WHERE scope = ?1",
        [RECORD_CURSOR_SCOPE],
    )
    .and_then(|_| conn.execute("DELETE FROM meta WHERE key = ?1", [META_MANIFEST_WATERMARK]))
    .map(drop)
    .map_err(|err| transient("restart the sync feed", &err))
}

/// Whether the damaged file may have held a `vault.id` that did not come over:
/// the fresh database has none and the old `meta` was not read to the end. A
/// `meta` read whole without one never minted an id, so nothing was stamped
/// with it.
fn vault_id_lost(
    fresh: &Connection,
    tables: &[TableSalvage],
    salvage_failed: bool,
) -> Result<bool, StorageError> {
    let has_id = fresh
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM meta WHERE key = 'vault.id')",
            [],
            |row| row.get::<_, bool>(0),
        )
        .map_err(|err| transient("read the salvaged vault id", &err))?;
    let meta_read_whole = !salvage_failed
        && tables
            .iter()
            .any(|table| table.table == "meta" && table.read_error.is_none());
    Ok(!has_id && !meta_read_whole)
}

fn copy_all(backup: &Path, fresh: &Connection) -> Result<Copied, StorageError> {
    let old = match Connection::open_with_flags(
        backup,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ) {
        Ok(old) => old,
        Err(err) if is_transient(&err) => {
            return Err(transient("open the quarantined file", &err));
        }
        Err(err) => {
            return Ok((
                Vec::new(),
                Some(format!("could not open the damaged file: {err}")),
            ));
        }
    };
    let tables = match plain_tables(&old) {
        Ok(tables) => tables,
        Err(err) if !is_damage(&err) && is_transient(&err) => {
            return Err(transient("list the quarantined file's tables", &err));
        }
        Err(err) => {
            return Ok((
                Vec::new(),
                Some(format!("could not list the damaged file's tables: {err}")),
            ));
        }
    };
    let mut report = Vec::new();
    for table in &tables {
        report.extend(copy_table(&old, fresh, table)?);
    }
    Ok((report, None))
}

#[cfg(test)]
#[path = "recovery_tests.rs"]
mod tests;
