//! The `PRAGMA user_version` migration runner (data-model §A.0).
//!
//! Hand written, forward only, never dropping a column. A removed concept leaves
//! its column in place unread, because a rollback to an older build must still
//! open the file. There is no migrations table, because a migrations table
//! itself eventually needs migrating.
//!
//! §A.0 states the convention, and it is easy to get subtly wrong. Each pending
//! migration runs in **one** `BEGIN IMMEDIATE` transaction that takes the write
//! lock, reads `user_version` again, skips the migration when another connection
//! already took the file to it or past it, and otherwise runs the statements and
//! sets `user_version` to the migration's number before it commits. Two
//! processes can open one file at once (the desktop app and the CLI): the second
//! waits on the busy timeout for the first one's transaction, then sees its
//! counter, so every migration applies once and the counter never moves back.
//! The two databases carry independent counters, which is why [`run`] takes the
//! migration list rather than reading a global.
//!
//! **Why the DDL is written `IF NOT EXISTS`.** Builds before this runner set the
//! counter outside the transaction, after it committed. A crash in that window
//! left a file whose objects exist at the older version, and this runner applies
//! that migration again. `IF NOT EXISTS` makes that re-run a clean no-op that then
//! sets the counter; without it, such a file could never migrate again.

use rusqlite::{Connection, TransactionBehavior};

use crate::api::errors::StorageError;
use crate::storage::repositories::sync_items;

mod registry;

pub use registry::{DATA_MIGRATIONS, INDEX_MIGRATIONS, VECTOR_MIGRATIONS};

/// One hand-written, forward-only step.
pub struct Migration {
    /// The value `user_version` takes once this migration has committed.
    /// Strictly ascending across a list, starting at 1.
    pub version: u32,
    /// For error messages and logs only. Never read as an identity.
    pub name: &'static str,
    /// The statements, run as one batch inside one transaction.
    pub sql: &'static str,
}

/// The version a fully migrated database sits at. Zero for an empty list.
pub fn latest_version(migrations: &[Migration]) -> u32 {
    migrations.last().map_or(0, |migration| migration.version)
}

/// Reads `PRAGMA user_version`.
pub fn user_version(conn: &Connection) -> Result<u32, StorageError> {
    conn.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))
        .map(|version| version as u32)
        .map_err(|err| StorageError::Failed {
            what: format!("could not read user_version: {err}"),
        })
}

/// Migrates `data.db`: reconciles legacy numbering, applies [`DATA_MIGRATIONS`],
/// heals unprojected rows, and settles any non-ASCII tag folds.
pub fn run_data(conn: &mut Connection) -> Result<u32, StorageError> {
    legacy_numbering::renumber(conn)?;
    let version = run(conn, DATA_MIGRATIONS)?;
    sync_items::heal_projections(conn)?;
    crate::storage::tag_folds::settle(conn)?;
    Ok(version)
}

/// Applies every migration newer than the database's `user_version`, in order.
pub fn run(conn: &mut Connection, migrations: &[Migration]) -> Result<u32, StorageError> {
    run_atomic(conn, migrations).map_err(StorageError::from)
}

/// A migration that failed, with the SQLite error that stopped it, so the caller
/// can tell a defect in the migration from a lock or a full disk.
#[derive(Debug)]
pub struct MigrationFailure {
    pub version: u32,
    pub name: &'static str,
    pub error: rusqlite::Error,
}

impl From<MigrationFailure> for StorageError {
    fn from(failure: MigrationFailure) -> Self {
        Self::Migration {
            version: failure.version,
            what: format!("{}: {}", failure.name, failure.error),
        }
    }
}

/// As [`run`], with the failed migration's SQLite error kept for the caller
/// (`index_db` rebuilds on a defect and not on a lock).
pub fn run_atomic(
    conn: &mut Connection,
    migrations: &[Migration],
) -> Result<u32, MigrationFailure> {
    let read = |conn: &Connection| {
        conn.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))
            .map(|version| version as u32)
    };
    let mut current = read(conn).map_err(|error| MigrationFailure {
        version: 0,
        name: "read user_version",
        error,
    })?;
    for migration in migrations {
        if migration.version <= current {
            continue;
        }
        let fail = |error| MigrationFailure {
            version: migration.version,
            name: migration.name,
            error,
        };
        // The write lock before the counter is read: a second connection
        // migrating the same file waits here, then sees how far the first got.
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(fail)?;
        current = read(&tx).map_err(fail)?;
        if migration.version <= current {
            continue;
        }
        tx.execute_batch(migration.sql).map_err(fail)?;
        tx.execute_batch(&format!("PRAGMA user_version = {}", migration.version))
            .map_err(fail)?;
        tx.commit().map_err(fail)?;
        current = migration.version;
    }
    Ok(current)
}

#[cfg(test)]
mod agent_records_tests;
#[cfg(test)]
mod attachment_sync_tests;
#[cfg(test)]
mod canvas_scene_marks_tests;
#[cfg(test)]
mod canvases_tests;
#[cfg(test)]
mod concurrent_open_tests;
#[cfg(test)]
mod desktop_record_types_tests;
#[cfg(test)]
mod file_text_tests;
#[cfg(test)]
mod folder_disk_seen_tests;
#[cfg(test)]
mod ios_history_tests;
mod legacy_numbering;
#[cfg(test)]
mod note_file_marks_tests;
#[cfg(test)]
mod note_large_files_tests;
#[cfg(test)]
mod note_pulled_marks_tests;
#[cfg(test)]
mod numbering_tests;
#[cfg(test)]
mod readwise_tests;
#[cfg(test)]
mod saved_filter_inbox_tests;
#[cfg(test)]
mod sequence_tests;
#[cfg(test)]
mod step_forward_tests;
#[cfg(test)]
mod task_links_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod wiki_names_tests;
