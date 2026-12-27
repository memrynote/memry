//! Core-owned SQLite: two databases per vault (data-model §A.0).
//!
//! ```text
//! Application Support/<bundle>/vault/<vaultId>/
//!   data.db        # source of record plus typed projections
//!   index.db       # rebuildable search and link index
//!   vectors.db     # iOS only: semantic-search cache, while the device opts in
//!   images/        # downloaded inline image bytes
//! ```
//!
//! Desktop keeps `data.db` and `index.db` in the vault's `.memry/core/` and has
//! no `vectors.db`: its embeddings live in `index.db`'s sqlite-vec tables
//! (`vec.rs`, created when [`index_db`] opens), as Electron's do. Only the iOS
//! semantic search opens `vectors.db` ([`vector_db`]).
//!
//! The split is not tidiness. `index.db` is deletable: a full-text rebuild is a
//! large write that must never contend with, or risk, the outbox, which is the
//! one table whose loss loses a user's work. So `data.db` migrates forward and
//! `index.db` migrates in place and is deleted and rebuilt only when it is
//! damaged or newer than this build. `vectors.db` is a cache too, but it
//! migrates forward like `data.db`, because rebuilding it means re-embedding
//! every note on the phone.
//!
//! File protection (`completeUntilFirstUserAuthentication`) and backup exclusion
//! are attributes of the files, not of the connections, and belong to the shell
//! through the `FileProtection` seam.

pub(crate) mod change_log;
pub mod connection;
pub mod guard;
pub mod import;
pub mod index_db;
pub mod migrations;
pub mod nested_tx;
pub mod outbox_writes;
pub(crate) mod pool;
pub mod pragmas;
pub(crate) mod quarantine;
pub mod recovery;
pub mod recovery_prune;
mod recovery_sync;
pub mod repositories;
mod salvage;
pub(crate) mod tag_folds;
pub mod task_writes;
pub mod vault_identity;
#[cfg(feature = "vec")]
pub mod vec;
pub mod vector_db;

use std::path::Path;

use rusqlite::OpenFlags;

pub use connection::Db;
pub use index_db::OpenedIndex;

use crate::api::errors::StorageError;

/// How [`open_data_with`] treats a database it may not be able to trust.
#[derive(Debug, Clone, Copy, Default)]
pub struct OpenOptions {
    /// Run `quick_check(1)` on a read-only probe before the file is opened for
    /// writing, and report damage (and a recovery that never finished) as
    /// [`StorageError::Corrupt`] with the file left byte-for-byte as found.
    ///
    /// **Off by default**, which is how every shell opened `data.db` before this
    /// existed: the vault opens, and only a read that reaches the damaged page
    /// fails. A shell turns it on only when it also offers the user a way out
    /// ([`recovery::quarantine_and_rebuild`]); without one, `Corrupt` on every
    /// launch is a dead end. Desktop's session sets it; iOS does not.
    pub verify_integrity: bool,
    /// Report header/schema damage and an unfinished recovery as
    /// [`StorageError::Corrupt`] with the file left untouched, without running
    /// a full-file `PRAGMA quick_check(1)` and without running
    /// [`recovery::quarantine_and_rebuild`].
    ///
    /// Implied when `verify_integrity` is `true`. Headless/CLI opens set this
    /// without `verify_integrity` so routine commands avoid scanning the entire
    /// `data.db` while still leaving a damaged or mid-recovery file untouched
    /// for the app's Repair.
    pub report_corrupt: bool,
}

/// Opens `data.db` and brings it to the latest schema version, with the default
/// [`OpenOptions`]. This is what `Vault::open` calls.
///
/// Forward only: an existing file steps through the migrations it has not seen
/// and keeps every row it already had. Refuses, without writing the file, a
/// database written by the Electron app ([`StorageError::ForeignSchema`]).
pub fn open_data(path: &Path) -> Result<Db, StorageError> {
    open_data_with(path, OpenOptions::default())
}

/// [`open_data`] with explicit [`OpenOptions`].
pub fn open_data_with(path: &Path, options: OpenOptions) -> Result<Db, StorageError> {
    open_data_reporting(path, options, recovery::MissingQuarantine::report)
}

pub(crate) fn open_data_reporting(
    path: &Path,
    options: OpenOptions,
    warn: impl FnOnce(recovery::MissingQuarantine),
) -> Result<Db, StorageError> {
    let report_corrupt = options.verify_integrity || options.report_corrupt;
    let schema_damaged = guard::refuse_foreign_schema_or_damaged(path)?;
    let corrupt = || StorageError::Corrupt {
        path: path.display().to_string(),
    };
    let marker = recovery::marker_state(path)?;
    match &marker {
        recovery::Marker::Pending(_) if report_corrupt => return Err(corrupt()),
        recovery::Marker::Pending(_) => {
            let report = recovery::quarantine_and_rebuild(path)?;
            if let Some(problems) = report.problems() {
                eprintln!(
                    "memry recovery: {} was salvaged only in part ({problems}); the \
                     damaged file is kept and the outcome is in recovery_log",
                    report.quarantined.display()
                );
            }
        }
        recovery::Marker::Recorded => recovery::remove_marker(path),
        recovery::Marker::Missing(warning) => {
            let refuse = |reason: &str| StorageError::Failed {
                what: format!("{warning} Cannot open the vault because data.db is {reason}."),
            };
            match std::fs::metadata(path) {
                Ok(meta) if meta.len() == 0 => return Err(refuse("empty")),
                Ok(_) => {}
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    return Err(refuse("also missing"));
                }
                Err(err) => return Err(recovery::io_failure("the database", path, &err)),
            }
        }
        recovery::Marker::Absent => {}
    }
    if options.verify_integrity {
        guard::check_integrity(path)?;
    } else if report_corrupt && schema_damaged {
        return Err(corrupt());
    }
    let map = |err: StorageError| {
        if report_corrupt && err.is_corrupt() {
            corrupt()
        } else {
            err
        }
    };
    // A disappearing live file must not turn into a new vault between probe and open.
    let db = if matches!(marker, recovery::Marker::Missing(_)) {
        Db::open_flags(
            path,
            connection::Profile::Data,
            OpenFlags::default() - OpenFlags::SQLITE_OPEN_CREATE,
        )
    } else {
        Db::open(path)
    }
    .map_err(map)?;
    db.call_blocking(|conn| migrations::run_data(conn).map(drop))
        .map_err(map)?;
    if let recovery::Marker::Missing(warning) = marker {
        warn(warning);
    }
    Ok(db)
}

/// Opens and migrates `data.db` without looking at a pending recovery: what the
/// recovery itself uses to build the fresh database.
pub(crate) fn open_data_unchecked(path: &Path) -> Result<Db, StorageError> {
    let db = Db::open(path)?;
    db.call_blocking(|conn| migrations::run_data(conn).map(drop))?;
    Ok(db)
}

/// Opens `index.db`: migrated in place when behind, set aside and rebuilt when
/// damaged or newer than this build, created when missing. Any other failure to
/// open it is an error, never a rebuild. See [`index_db::open_or_rebuild`].
pub fn open_index(path: &Path) -> Result<OpenedIndex, StorageError> {
    index_db::open_or_rebuild(path)
}

/// Asks SQLite's global page-cache allocator (`sqlite3_release_memory`) to
/// reclaim as many clean pages as possible across every open connection in the
/// process. Returns the number of bytes reclaimed.
pub fn release_sqlite_memory() -> usize {
    // SAFETY: `sqlite3_release_memory` is thread-safe and requires no open
    // connection handle; bundled SQLite enables `SQLITE_ENABLE_MEMORY_MANAGEMENT`.
    let freed = unsafe { rusqlite::ffi::sqlite3_release_memory(i32::MAX) };
    usize::try_from(freed).unwrap_or(0)
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::path::Path;

    /// A unique scratch directory, removed when it goes out of scope.
    pub(crate) struct TempDir(tempfile::TempDir);

    impl TempDir {
        pub(crate) fn path(&self) -> &Path {
            self.0.path()
        }
    }

    /// `tempfile` names the directory: a name built from `std::process::id()` collides
    /// across test binaries on Windows, which recycles process ids, and a database left
    /// by the earlier run leaks in.
    pub(crate) fn temp_dir(label: &str) -> TempDir {
        TempDir(
            tempfile::Builder::new()
                .prefix(&format!("memry-{label}-"))
                .tempdir()
                .expect("create the scratch directory"),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_data_migrates_and_keeps_rows_across_reopens() {
        let dir = test_support::temp_dir("open-data");
        let path = dir.path().join("data.db");

        let db = open_data(&path).expect("first open");
        db.call_blocking(|conn| {
            conn.execute(
                "INSERT INTO meta (key, value) VALUES ('device.id', 'dev-1')",
                [],
            )
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })
        })
        .expect("insert");
        drop(db);

        let db = open_data(&path).expect("second open");
        let value: String = db
            .call_blocking(|conn| {
                conn.query_row(
                    "SELECT value FROM meta WHERE key = 'device.id'",
                    [],
                    |row| row.get(0),
                )
                .map_err(|err| StorageError::Failed {
                    what: err.to_string(),
                })
            })
            .expect("read back");

        assert_eq!(value, "dev-1");
    }
}
