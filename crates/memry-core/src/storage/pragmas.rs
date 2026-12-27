//! The pragmas and SQL functions every core-owned connection runs under, written
//! once so the writer and every reader of a database agree (research R4, §A.0).
//!
//! | Pragma                 | Writer | Reader | Why                                         |
//! | ---------------------- | ------ | ------ | ------------------------------------------- |
//! | `busy_timeout` 5000    | yes    | yes    | a checkpoint must not fail a concurrent read |
//! | `foreign_keys` ON      | yes    | yes    | a reader runs the same joins                 |
//! | `synchronous` NORMAL   | yes    | no     | only a writer syncs; harmless on a reader   |
//! | `temp_store` MEMORY    | yes    | yes    | sort and index spill stays off the disk     |
//! | `cache_size`           | yes    | yes    | per [`Profile`] and [`PoolBudget`]          |
//! | `journal_mode` WAL     | yes    | no     | persistent in the file; readers inherit it  |
//! | `journal_size_limit`   | yes    | no     | caps the `-wal` the writer leaves behind    |
//! | `mmap_size` 0          | yes    | yes    | a truncated page must not SIGBUS the app    |
//! | `query_only` ON        | no     | yes    | a misclassified write fails, never corrupts |
//!
//! `wal_autocheckpoint` stays at SQLite's 1000 pages. A reader holds a snapshot
//! only for one call, so checkpoints finish.

use std::thread;
use std::time::{Duration, Instant};

use rusqlite::functions::FunctionFlags;
use rusqlite::types::{Value, ValueRef};
use rusqlite::{Connection, ErrorCode};

use crate::api::errors::StorageError;

/// How long a connection waits for another connection's lock, and how long a
/// caller waits for a free reader, before giving up (research R4). Long enough
/// that a compaction pass does not fail a concurrent read, short enough that a
/// genuinely stuck writer surfaces.
pub const BUSY_TIMEOUT_MS: u64 = 5_000;

/// Which database a connection belongs to. Only the page cache and pool size differ.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Profile {
    /// `data.db`: source of record and projections.
    Data,
    /// `index.db`: full-text search, link index, and desktop vector tables.
    Index,
    /// `vectors.db`: mobile on-device semantic-search cache (sequential scan).
    Vectors,
}

/// Per-platform SQLite page-cache and reader-pool budget.
///
/// Negative cache sizes are KiB (SQLite's `PRAGMA cache_size` convention).
/// Readers share the OS kernel page cache with the writer and each other, so
/// giving every pooled reader an 8–16 MiB userspace cache duplicates hot pages
/// five times per database without avoiding disk I/O.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PoolBudget {
    pub data_writer_kib: i64,
    pub data_reader_kib: i64,
    pub index_writer_kib: i64,
    pub index_reader_kib: i64,
    pub vectors_writer_kib: i64,
    pub max_readers: usize,
}

impl PoolBudget {
    /// Desktop budget: 4 lazy readers so concurrent UI views never queue behind
    /// each other or sync writes, with 1.5 MiB reader caches (large enough to
    /// hold a 15k-note `notes` table in each reader) and 3 MiB writer caches
    /// (18 MiB page-cache ceiling across `data.db` + `index.db` vs 120 MiB
    /// previously).
    pub const DESKTOP: Self = Self {
        data_writer_kib: -3_000,
        data_reader_kib: -1_500,
        index_writer_kib: -3_000,
        index_reader_kib: -1_500,
        vectors_writer_kib: -1_000,
        max_readers: 4,
    };

    /// Mobile (iOS / Android) budget: 2 lazy readers with compact caches and a
    /// single-connection `vectors.db` (~10 MiB ceiling across all three
    /// databases vs 160 MiB previously) to preserve Jetsam headroom.
    pub const MOBILE: Self = Self {
        data_writer_kib: -2_000,
        data_reader_kib: -1_000,
        index_writer_kib: -2_000,
        index_reader_kib: -1_500,
        vectors_writer_kib: -1_000,
        max_readers: 2,
    };

    /// The budget active on the compiled target.
    #[cfg(any(target_os = "ios", target_os = "android"))]
    pub const PLATFORM: Self = Self::MOBILE;

    /// The budget active on the compiled target.
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    pub const PLATFORM: Self = Self::DESKTOP;

    /// Negative `cache_size` in KiB for the writer of `profile`.
    pub const fn writer_cache_kib(self, profile: Profile) -> i64 {
        match profile {
            Profile::Data => self.data_writer_kib,
            Profile::Index => self.index_writer_kib,
            Profile::Vectors => self.vectors_writer_kib,
        }
    }

    /// Negative `cache_size` in KiB for a pooled reader of `profile`.
    pub const fn reader_cache_kib(self, profile: Profile) -> i64 {
        match profile {
            Profile::Data => self.data_reader_kib,
            Profile::Index => self.index_reader_kib,
            Profile::Vectors => self.vectors_writer_kib,
        }
    }

    /// Maximum pooled read-only connections for `profile`.
    pub const fn reader_count(self, profile: Profile) -> usize {
        match profile {
            Profile::Data | Profile::Index => self.max_readers,
            // `vectors.db` is scanned sequentially on demand under
            // `SemanticSearch`'s handle lock; pooled readers add only RAM.
            Profile::Vectors => 0,
        }
    }
}

fn fail(what: &str, err: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: format!("could not set {what}: {err}"),
    }
}

const STATEMENT_CACHE_CAPACITY: usize = 64;

/// Pragmas and functions for the one connection that writes, using [`PoolBudget::PLATFORM`].
pub fn configure_writer(conn: &Connection, profile: Profile) -> Result<(), StorageError> {
    configure_writer_with(conn, profile, PoolBudget::PLATFORM)
}

/// Pragmas and functions for the one connection that writes, under an explicit [`PoolBudget`].
pub fn configure_writer_with(
    conn: &Connection,
    profile: Profile,
    budget: PoolBudget,
) -> Result<(), StorageError> {
    // Asserted here rather than discovered on the first search: a core without
    // FTS5 cannot index anything and should say so at startup (research R4).
    assert_fts5(conn)?;
    common(conn, budget.writer_cache_kib(profile))?;

    set_wal(conn)?;
    conn.pragma_update(None, "synchronous", "NORMAL")
        .map_err(|err| fail("synchronous", err))?;
    conn.pragma_update(None, "journal_size_limit", 67_108_864_i64)
        .map_err(|err| fail("journal_size_limit", err))?;
    // The record apply reuses its hot statements through `prepare_cached`
    // (#5231); rusqlite's default of 16 would evict them between items.
    conn.set_prepared_statement_cache_capacity(STATEMENT_CACHE_CAPACITY);
    register_functions(conn)
}

/// `journal_mode` answers with the mode it settled on, so it is a query and not
/// an update. A `:memory:` database answers `memory` and that is fine.
///
/// The pragma reads the header under a shared lock, then upgrades it to switch a
/// new file to WAL. SQLite answers a contended upgrade with `SQLITE_BUSY` at once,
/// without the busy handler, so a second process opening the file while the first
/// switches it retries here for as long as the busy timeout would have waited.
fn set_wal(conn: &Connection) -> Result<(), StorageError> {
    let deadline = Instant::now() + Duration::from_millis(BUSY_TIMEOUT_MS);
    loop {
        match conn.query_row("PRAGMA journal_mode=WAL", [], |row| row.get::<_, String>(0)) {
            Ok(_mode) => return Ok(()),
            Err(err)
                if err.sqlite_error_code() == Some(ErrorCode::DatabaseBusy)
                    && Instant::now() < deadline =>
            {
                thread::sleep(Duration::from_millis(10));
            }
            Err(err) => return Err(fail("journal_mode", err)),
        }
    }
}

/// Pragmas and functions for a database staged by the Electron import
/// ([`crate::storage::import`]): no journal and no syncs, because a staged file
/// that did not finish is deleted, never repaired. The installed file is reopened
/// through [`configure_writer`], which sets WAL again.
pub fn configure_staging(conn: &Connection, profile: Profile) -> Result<(), StorageError> {
    assert_fts5(conn)?;
    common(conn, PoolBudget::PLATFORM.writer_cache_kib(profile))?;
    let _mode: String = conn
        .query_row("PRAGMA journal_mode=OFF", [], |row| row.get(0))
        .map_err(|err| fail("journal_mode", err))?;
    conn.pragma_update(None, "synchronous", "OFF")
        .map_err(|err| fail("synchronous", err))?;
    register_functions(conn)
}

/// Pragmas and functions for a pooled reader, using [`PoolBudget::PLATFORM`].
/// The connection is already opened `SQLITE_OPEN_READ_ONLY`; `query_only` is
/// the second lock on the same door.
pub fn configure_reader(conn: &Connection, profile: Profile) -> Result<(), StorageError> {
    configure_reader_with(conn, profile, PoolBudget::PLATFORM)
}

/// Pragmas and functions for a pooled reader under an explicit [`PoolBudget`].
pub fn configure_reader_with(
    conn: &Connection,
    profile: Profile,
    budget: PoolBudget,
) -> Result<(), StorageError> {
    common(conn, budget.reader_cache_kib(profile))?;
    conn.pragma_update(None, "query_only", true)
        .map_err(|err| fail("query_only", err))?;
    conn.set_prepared_statement_cache_capacity(STATEMENT_CACHE_CAPACITY);
    register_functions(conn)
}

fn common(conn: &Connection, cache_kib: i64) -> Result<(), StorageError> {
    conn.busy_timeout(Duration::from_millis(BUSY_TIMEOUT_MS))
        .map_err(|err| fail("busy_timeout", err))?;
    conn.pragma_update(None, "foreign_keys", true)
        .map_err(|err| fail("foreign_keys", err))?;
    conn.pragma_update(None, "temp_store", "MEMORY")
        .map_err(|err| fail("temp_store", err))?;
    conn.pragma_update(None, "cache_size", cache_kib)
        .map_err(|err| fail("cache_size", err))?;
    conn.pragma_update(None, "mmap_size", 0_i64)
        .map_err(|err| fail("mmap_size", err))?;
    Ok(())
}

/// `tag_fold(x)`: a tag's identity (§13.7.7), because `COLLATE NOCASE` folds
/// ASCII only. `ulower(x)`: Unicode lowercase, as `String.prototype.toLowerCase`
/// does it. Both are the SQL twins of the desktop functions in
/// `database/sqlite-functions.ts`, which pass anything but text (NULL, numbers,
/// blobs) through untouched so either is safe to wrap around any column.
fn register_functions(conn: &Connection) -> Result<(), StorageError> {
    let flags = FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC;
    conn.create_scalar_function("tag_fold", 1, flags, |ctx| {
        Ok(map_text(ctx.get_raw(0), |text| {
            crate::domain::tags::fold(text)
        }))
    })
    .map_err(|err| fail("tag_fold", err))?;
    conn.create_scalar_function("ulower", 1, flags, |ctx| {
        Ok(map_text(ctx.get_raw(0), str::to_lowercase))
    })
    .map_err(|err| fail("ulower", err))
}

/// Applies `f` to a text value and returns every other value unchanged.
fn map_text(value: ValueRef<'_>, f: impl Fn(&str) -> String) -> Value {
    match value {
        ValueRef::Text(bytes) => Value::Text(f(&String::from_utf8_lossy(bytes))),
        ValueRef::Null => Value::Null,
        ValueRef::Integer(n) => Value::Integer(n),
        ValueRef::Real(x) => Value::Real(x),
        ValueRef::Blob(bytes) => Value::Blob(bytes.to_vec()),
    }
}

/// `bundled` compiles FTS5 in; there is no `fts5` cargo feature to depend on, so
/// the guarantee is checked against the engine rather than the manifest.
fn assert_fts5(conn: &Connection) -> Result<(), StorageError> {
    let present: bool = conn
        .query_row(
            "SELECT EXISTS(
               SELECT 1 FROM pragma_compile_options
               WHERE compile_options = 'ENABLE_FTS5'
             )",
            [],
            |row| row.get(0),
        )
        .map_err(|err| StorageError::Failed {
            what: format!("could not read pragma_compile_options: {err}"),
        })?;

    if present {
        Ok(())
    } else {
        Err(StorageError::MissingFts5)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::Db;

    fn file_db(label: &str) -> (crate::storage::test_support::TempDir, Db) {
        let dir = crate::storage::test_support::temp_dir(label);
        // File-backed, so the call runs on a pooled reader.
        let db = Db::open(&dir.path().join("data.db")).expect("open");
        (dir, db)
    }

    fn apply(db: &Db, function: &'static str, value: Value) -> Value {
        db.read_blocking(|conn| {
            conn.query_row(&format!("SELECT {function}(?1)"), [value], |row| row.get(0))
                .map_err(|err| StorageError::Failed {
                    what: err.to_string(),
                })
        })
        .expect(function)
    }

    /// Each pair is `String.prototype.toLowerCase` of the input, taken from Node.
    #[test]
    fn ulower_matches_javascript_to_lower_case() {
        let (_dir, db) = file_db("ulower");
        for (input, js) in [
            ("Ödeme Toplantısı", "ödeme toplantısı"),
            // Dotted capital I: `i` plus a combining dot above (U+0307).
            ("İ", "i\u{307}"),
            ("İstanbul", "i\u{307}stanbul"),
            // Final sigma: ς at the end of a word, σ elsewhere.
            ("ΟΔΟΣ", "οδος"),
            ("ΑΣ ΑΣΑ Σ", "ας ασα σ"),
            ("ΣΑΣ", "σας"),
            ("Σ", "σ"),
            ("ǅ", "ǆ"),
            ("ẞ", "ß"),
        ] {
            assert_eq!(
                apply(&db, "ulower", Value::Text(input.to_owned())),
                Value::Text(js.to_owned()),
                "{input}"
            );
        }
    }

    #[test]
    fn ulower_and_tag_fold_pass_anything_but_text_through() {
        let (_dir, db) = file_db("passthrough");
        for function in ["ulower", "tag_fold"] {
            for value in [
                Value::Null,
                Value::Integer(42),
                Value::Real(1.5),
                Value::Blob(vec![0, 1, 0xFF]),
            ] {
                assert_eq!(apply(&db, function, value.clone()), value, "{function}");
            }
        }
    }
}
