//! Opening `index.db`: migrate in place, set aside and rebuild only what cannot
//! be trusted, and never mistake "could not look" for "cannot be used"
//! (data-model §A.0, §A.5).
//!
//! `index.db` is derived from `data.db`, so recreating it can never cost a row of
//! user data. Four things send a file to a rebuild:
//!
//! - `quick_check` (or the header/truncation/schema probe on a clean-close reopen)
//!   reports damage, or SQLite says it is not a database;
//! - the stored `user_version` is **newer** than this build writes, i.e. a newer
//!   build created it and an older one opened it;
//! - an in-place migration fails with a defect of its own (a SQL error or a
//!   constraint), which would otherwise fail every launch;
//! - the file's counter is past one of main's migrations an earlier
//!   feat/tauri-v2 numbering gave its own number, and it lacks the table that
//!   migration creates ([`MAIN_TABLES`]): a file numbered before #4438 left at
//!   3..6 has no `fts_inbox`. Every inbox pass would fail on it, and the index
//!   is derived. A file numbered before #6112 left at 4..9 has no
//!   `extracted_text` either, but it lacks nothing else, so it is repaired in
//!   place instead ([`FEAT_BEFORE_FILE_TEXT`]) and keeps its embeddings.
//!
//! A **lower** `user_version` is none of them. It migrates in place through the
//! hand-written, additive [`INDEX_MIGRATIONS`], each with its `user_version`
//! written in the migration's own transaction ([`migrations::run_atomic`]), keeping
//! every row, because later steps put content in this file (embeddings) that a
//! rebuild does not recover cheaply. A missing file is created. Main's builds
//! rebuild an index below their version instead; here a version-2 index from
//! main migrates in place through 0003, and the missing inbox watermark then
//! fills `fts_inbox` from `data.db`.
//!
//! Every other failure is an error, not a rebuild: a lock (a second instance, a
//! backup tool), a permission or I/O error, a full disk. Deleting a healthy index
//! because it was busy for a moment would be the bug.
//!
//! A file that is rebuilt is **moved aside** (`index.db.corrupt-<ms>`,
//! `.newer-<ms>` or `.old-<ms>`, with its `-wal` and `-shm`), never deleted. The
//! newer one matters: after a downgrade the newer build wants its index back, and
//! two builds alternating would otherwise wipe it each time. Only the newest of
//! each kind is kept.

use std::ffi::OsString;
use std::fs;
use std::ops::RangeInclusive;
use std::path::{Path, PathBuf};

use crate::api::errors::StorageError;
use crate::storage::clean_close;
use crate::storage::connection::{Db, Profile};
use crate::storage::guard::{self, is_damage};
use crate::storage::migrations::{self, INDEX_MIGRATIONS};
use crate::storage::{nested_tx, quarantine};

/// main's index migrations an earlier feat/tauri-v2 numbering gave its own
/// number, each by its version and a table only it creates: 0003 `fts_inbox`
/// (#4438) and 0004 `extracted_text` (#6112). A file whose counter is at or past
/// one of them and lacks its table came from that numbering and is rebuilt,
/// unless [`FEAT_BEFORE_FILE_TEXT`] repairs it. No migration drops either table.
pub(super) const MAIN_TABLES: [(u32, &str); 2] = [(3, "fts_inbox"), (4, "extracted_text")];

/// The counters a feat/tauri-v2 build between #4438 and #6112 left: it ran its
/// own 4..9 (`note_stats` .. `property_refs`, now 5..10) where main's 0004
/// `file_text` sits, and created `extracted_text` at its own 10. Such a file
/// holds `fts_inbox` and this list's 1..3 and 5..=found+1, and lacks only 0004,
/// whose statements are all `IF NOT EXISTS`. So it is repaired, not rebuilt: 0004
/// runs and the counter moves to found + 1 in one transaction, then the file
/// migrates on and keeps every row, the vec0 embeddings among them, which cost
/// hours of re-embedding. At 10 or later that numbering had created the table, so
/// a file there without it is rebuilt.
const FEAT_BEFORE_FILE_TEXT: RangeInclusive<u32> = 4..=9;

/// Quarantined copies kept per kind. One: the index is derived, and a pile of
/// multi-hundred-megabyte copies is a disk hazard.
const KEEP_SET_ASIDE: usize = 1;

/// The result of opening the index.
pub struct OpenedIndex {
    pub db: Db,
    /// `None` when the file on disk was reused, or migrated in place and kept its
    /// rows.
    ///
    /// `Some(reason)` when it was set aside and rebuilt (damaged, from a newer
    /// build, a failed migration) or did not exist, in which case the tables are
    /// empty and the caller owes a reindex from `data.db`. The reason is for
    /// logs; the decision has already been made.
    pub rebuild_reason: Option<String>,
    /// `true` when [`open_or_rebuild_with`] matched a valid clean-close sentinel
    /// and deferred synchronous `PRAGMA quick_check(1)` to the caller's post-open
    /// background check.
    pub integrity_deferred: bool,
}

/// Why a file cannot be reused, and what to call it when it is set aside.
/// The `rebuild_reason` of a first open: no `index.db` existed, nothing was repaired.
pub const MISSING_REASON: &str = "index.db does not exist";

struct Rebuild {
    label: &'static str,
    reason: String,
}

/// Opens `index.db` with fail-closed synchronous `PRAGMA quick_check(1)`. See the
/// module docs for what rebuilds and what errors. With feature `vec`, the vector
/// tables are created after the migrations ([`super::vec`]).
pub fn open_or_rebuild(path: &Path) -> Result<OpenedIndex, StorageError> {
    open_or_rebuild_with(path, false)
}

/// [`open_or_rebuild`] that allows deferring synchronous `PRAGMA quick_check(1)`
/// when `trust_clean_close` is `true`, a matching clean-close sentinel exists,
/// and the sentinel is invalidated before open. Callers that pass `true` must
/// run a post-open background check when [`OpenedIndex::integrity_deferred`] is
/// `true` and only stamp a new sentinel after it succeeds.
pub fn open_or_rebuild_with(
    path: &Path,
    trust_clean_close: bool,
) -> Result<OpenedIndex, StorageError> {
    #[cfg(feature = "vec")]
    super::vec::register()?;
    open_tables(path, true, trust_clean_close)
}

/// [`open_or_rebuild`] for a process that is not the index's owner (the command line beside a
/// running app): a file that would be set aside is an error naming why, and stays in place,
/// so the owner's open handles never lose their file. A missing file is still created.
///
/// Honors the fail-closed clean-close sentinel (`index.db.clean-close`, #8132): skips
/// `PRAGMA quick_check(1)` only when the sentinel matches every on-disk fingerprint field with
/// clean sidecars and is successfully invalidated before open, and re-records the sentinel when
/// the handle closes cleanly without corruption. Any dirty, crashed, or externally modified
/// `index.db` fails closed and runs synchronous `PRAGMA quick_check(1)`.
pub fn open_keeping(path: &Path) -> Result<OpenedIndex, StorageError> {
    #[cfg(feature = "vec")]
    super::vec::register()?;
    let opened = open_tables(path, false, true)?;
    opened.db.arm_clean_close();
    Ok(opened)
}

/// The vector tables, after the migrations. A defect of the file (a vec0 table
/// that cannot be dropped) is a verdict that sends the index to the rebuild path,
/// like a migration defect; a lock or an I/O error stays an error.
#[cfg(feature = "vec")]
fn ensure_vectors(conn: &mut rusqlite::Connection) -> Result<Option<Rebuild>, StorageError> {
    match super::vec::ensure_vec_tables(conn) {
        Ok(dropped) => {
            for table in dropped {
                eprintln!("memry index: dropped {table}, built for another embedding width");
            }
            Ok(None)
        }
        Err(err) if is_damage(&err) => Ok(Some(Rebuild {
            label: "corrupt",
            reason: format!("vector table corrupt: {err}"),
        })),
        Err(err) if is_migration_defect(&err) => Ok(Some(Rebuild {
            label: "old",
            reason: format!("vector table: {err}"),
        })),
        Err(err) => Err(StorageError::Failed {
            what: format!("vector table: {err}"),
        }),
    }
}

fn open_tables(
    path: &Path,
    set_aside: bool,
    trust_clean_close: bool,
) -> Result<OpenedIndex, StorageError> {
    // Check the clean-close sentinel (including absence of `-shm` and non-empty
    // `-wal`) before `refuse_foreign_schema_or_damaged` opens a read-only SQLite
    // handle, which creates a `-shm` sidecar on WAL-mode files.
    let sentinel_matched = trust_clean_close && clean_close::matches(path);
    let schema_damaged = guard::refuse_foreign_schema_or_damaged(path)?;
    let rebuild_reason = if path.exists() {
        let mut integrity_deferred = false;
        let inspected = if schema_damaged {
            let _ = clean_close::invalidate(path);
            Err(Rebuild {
                label: "corrupt",
                reason: "index.db header or schema is damaged".to_owned(),
            })
        } else {
            let can_defer = sentinel_matched && clean_close::invalidate(path).is_ok();
            if can_defer {
                integrity_deferred = true;
            } else {
                let _ = clean_close::invalidate(path);
            }
            inspect(path, !can_defer)?
        };
        match inspected {
            Ok(db) => {
                return Ok(OpenedIndex {
                    db,
                    rebuild_reason: None,
                    integrity_deferred,
                });
            }
            Err(rebuild) if !set_aside => {
                return Err(StorageError::Failed {
                    what: format!("index.db needs a rebuild: {}", rebuild.reason),
                });
            }
            Err(rebuild) => {
                let _ = clean_close::invalidate(path);
                quarantine::move_aside(path, rebuild.label, quarantine::now_ms())?;
                quarantine::prune(path, rebuild.label, KEEP_SET_ASIDE);
                rebuild.reason
            }
        }
    } else {
        let _ = clean_close::invalidate(path);
        MISSING_REASON.to_owned()
    };

    let db = build(path)?;
    Ok(OpenedIndex {
        db,
        rebuild_reason: Some(rebuild_reason),
        integrity_deferred: false,
    })
}

/// Reuses the file, migrating it in place when it is behind. The inner `Err` is
/// the verdict that it cannot be used (every handle on it is closed by then, so
/// it can be renamed); the outer `Err` is a failure to look, which is not a
/// verdict.
fn inspect(path: &Path, run_quick_check: bool) -> Result<Result<Db, Rebuild>, StorageError> {
    let db = match Db::open_with(path, Profile::Index) {
        Ok(db) => db,
        Err(err) if err.is_corrupt() => {
            return Ok(Err(Rebuild {
                label: "corrupt",
                reason: format!("could not open: {err}"),
            }));
        }
        Err(err) => return Err(err),
    };

    let verdict = db.call_blocking(|conn| {
        if run_quick_check {
            guard::record_quick_check_run();
            match conn.query_row("PRAGMA quick_check(1)", [], |row| row.get::<_, String>(0)) {
                Ok(check) if check == "ok" => {}
                Ok(check) => {
                    return Ok(Some(Rebuild {
                        label: "corrupt",
                        reason: format!("integrity check reported {check}"),
                    }));
                }
                Err(err) if is_damage(&err) => {
                    return Ok(Some(Rebuild {
                        label: "corrupt",
                        reason: format!("integrity check failed: {err}"),
                    }));
                }
                Err(err) => {
                    return Err(StorageError::Failed {
                        what: format!("integrity check did not finish: {err}"),
                    });
                }
            }
        }
        let found = match migrations::user_version(conn) {
            Ok(version) => version,
            Err(err) if err.is_corrupt() => {
                return Ok(Some(Rebuild {
                    label: "corrupt",
                    reason: format!("could not read user_version: {err}"),
                }));
            }
            Err(err) => return Err(err),
        };
        let expected = migrations::latest_version(INDEX_MIGRATIONS);
        if found > expected {
            return Ok(Some(Rebuild {
                label: "newer",
                reason: format!(
                    "user_version is {found}, newer than the {expected} this build writes"
                ),
            }));
        }
        let mut found = found;
        for (version, table) in MAIN_TABLES {
            if found < version {
                continue;
            }
            match has_table(conn, table) {
                Ok(true) => continue,
                Ok(false) => {}
                Err(err) if err.is_corrupt() => {
                    return Ok(Some(Rebuild {
                        label: "corrupt",
                        reason: format!("schema check failed: {err}"),
                    }));
                }
                Err(err) => return Err(err),
            }
            if version == 4 && FEAT_BEFORE_FILE_TEXT.contains(&found) {
                match insert_file_text(conn, found) {
                    Ok(repaired) => {
                        found = repaired;
                        continue;
                    }
                    Err(err) if is_damage(&err) => {
                        return Ok(Some(Rebuild {
                            label: "corrupt",
                            reason: format!("{table} repair hit corruption at {found}: {err}"),
                        }));
                    }
                    Err(err) if is_migration_defect(&err) => {
                        return Ok(Some(Rebuild {
                            label: "old",
                            reason: format!("{table} could not be added at {found}: {err}"),
                        }));
                    }
                    Err(err) => {
                        return Err(StorageError::Failed {
                            what: format!("{table} could not be added at {found}: {err}"),
                        });
                    }
                }
            }
            return Ok(Some(Rebuild {
                label: "old",
                reason: format!("{table} is missing at user_version {found}"),
            }));
        }
        if found < expected
            && let Err(failure) = migrations::run_atomic(conn, INDEX_MIGRATIONS)
        {
            // A defect in the migration itself will fail again next launch. A
            // lock, an I/O error or a full disk will not, and is no reason to
            // throw the index away.
            return if is_damage(&failure.error) {
                Ok(Some(Rebuild {
                    label: "corrupt",
                    reason: format!(
                        "in-place migration from {found} to {expected} hit corruption: {}",
                        StorageError::from(failure)
                    ),
                }))
            } else if is_migration_defect(&failure.error) {
                Ok(Some(Rebuild {
                    label: "old",
                    reason: format!(
                        "in-place migration from {found} to {expected} failed: {}",
                        StorageError::from(failure)
                    ),
                }))
            } else {
                Err(failure.into())
            };
        }
        crate::storage::tag_folds::settle_index_header_tags(conn)?;
        #[cfg(feature = "vec")]
        return ensure_vectors(conn);
        #[cfg(not(feature = "vec"))]
        Ok(None)
    })?;

    Ok(match verdict {
        None => Ok(db),
        Some(rebuild) => Err(rebuild),
    })
}

/// Runs 0004 on a file of the [`FEAT_BEFORE_FILE_TEXT`] numbering and moves its
/// counter from `found` to `found + 1`, and returns the counter. Under the write
/// lock it reads the counter again: a second connection that got there first has
/// repaired, or migrated past, the file, and it is left as it is.
fn insert_file_text(conn: &rusqlite::Connection, found: u32) -> Result<u32, rusqlite::Error> {
    let tx = nested_tx::begin(conn)?;
    let current = tx.query_row("PRAGMA user_version", [], |row| row.get::<_, u32>(0))?;
    if current != found {
        return Ok(current);
    }
    tx.execute_batch(INDEX_MIGRATIONS[3].sql)?;
    tx.execute_batch(&format!("PRAGMA user_version = {}", found + 1))?;
    tx.commit()?;
    Ok(found + 1)
}

fn has_table(conn: &rusqlite::Connection, table: &str) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE name = ?1)",
        [table],
        |row| row.get(0),
    )
    .map_err(|err| StorageError::Failed {
        what: format!("could not read the index.db schema: {err}"),
    })
}

/// A SQL error or a constraint: the migration's own fault, as opposed to the
/// environment's (`BUSY`, `LOCKED`, `IOERR`, `FULL`, `CANTOPEN`, `READONLY`).
pub(crate) fn is_migration_defect(err: &rusqlite::Error) -> bool {
    matches!(
        err,
        rusqlite::Error::SqliteFailure(failure, _)
            if matches!(
                failure.code,
                rusqlite::ErrorCode::Unknown | rusqlite::ErrorCode::ConstraintViolation
            )
    )
}

fn build(path: &Path) -> Result<Db, StorageError> {
    let db = Db::open_with(path, Profile::Index)?;
    db.call_blocking(|conn| {
        migrations::run_atomic(conn, INDEX_MIGRATIONS)?;
        #[cfg(feature = "vec")]
        if let Some(rebuild) = ensure_vectors(conn)? {
            return Err(StorageError::Failed {
                what: rebuild.reason,
            });
        }
        Ok(())
    })?;
    Ok(db)
}

/// Removes the database and its `-wal` and `-shm` sidecars. A path that is
/// already absent is not an error.
pub(super) fn delete(path: &Path) -> Result<(), StorageError> {
    for target in [
        path.to_path_buf(),
        sidecar(path, "-wal"),
        sidecar(path, "-shm"),
    ] {
        match fs::remove_file(&target) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => {
                return Err(StorageError::Failed {
                    what: format!("could not delete {}: {err}", target.display()),
                });
            }
        }
    }
    Ok(())
}

fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = OsString::from(path.as_os_str());
    name.push(suffix);
    PathBuf::from(name)
}

#[cfg(test)]
#[path = "index_db_tests.rs"]
mod tests;
