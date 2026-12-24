//! Copies of the Electron databases: each is read through [`open_electron_db`], which opens a
//! byte-for-byte copy, then checked and written out once more through the online backup API,
//! which folds the WAL into one file.

use std::fs;
use std::io;
use std::path::Path;
use std::time::Duration;

use rusqlite::backup::Backup;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags, Row};

use super::ImportError;
use super::tables::SourceDb;
use crate::electron_import::electron_db::open_electron_db;

const SOURCE_DIR: &str = "source";

pub(super) struct Sources {
    data: Connection,
    index: Connection,
}

impl Sources {
    pub(super) fn conn(&self, db: SourceDb) -> &Connection {
        match db {
            SourceDb::Data => &self.data,
            SourceDb::Index => &self.index,
        }
    }
}

pub(super) fn copy_sources(
    data: &Path,
    index: &Path,
    staging: &Path,
) -> Result<Sources, ImportError> {
    let dir = staging.join(SOURCE_DIR);
    fs::create_dir_all(&dir).map_err(|e| ImportError::io(&dir, e))?;
    Ok(Sources {
        data: copy_one(SourceDb::Data, data, &dir)?,
        index: copy_one(SourceDb::Index, index, &dir)?,
    })
}

/// Deletes the source copies once the staged pair is written.
pub(super) fn remove(staging: &Path) -> Result<(), ImportError> {
    let dir = staging.join(SOURCE_DIR);
    fs::remove_dir_all(&dir).map_err(|e| ImportError::io(&dir, e))
}

fn copy_one(db: SourceDb, src: &Path, dir: &Path) -> Result<Connection, ImportError> {
    let raw = open_electron_db(src, dir)?
        .ok_or_else(|| ImportError::io(src, io::ErrorKind::NotFound.into()))?;
    let check: String = raw
        .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
        .map_err(|e| source_error(db, e))?;
    if check != "ok" {
        return Err(ImportError::Source {
            db: db.name(),
            detail: format!("quick_check: {check}"),
        });
    }
    let out = dir.join(db.name());
    let mut out_conn = Connection::open(&out).map_err(|e| source_error(db, e))?;
    Backup::new(&raw, &mut out_conn)
        .and_then(|backup| backup.run_to_completion(4096, Duration::ZERO, None))
        .map_err(|e| source_error(db, e))?;
    drop(out_conn);
    Connection::open_with_flags(
        &out,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| source_error(db, e))
}

pub(super) fn source_error(db: SourceDb, error: rusqlite::Error) -> ImportError {
    ImportError::Source {
        db: db.name(),
        detail: error.to_string(),
    }
}

/// Reads an id column of a source row byte for byte. Every id imports exactly as Electron stored
/// it: no trimming, case folding, Unicode normalisation or re-minting, because the vault's
/// attachment folders, document names, cursors and server items are keyed on it. An id that is
/// not TEXT, or not UTF-8, fails the import with the table and rowid named (the query selects
/// `rowid`).
pub fn read_source_id(
    row: &Row<'_>,
    db: SourceDb,
    table: &str,
    column: &str,
) -> Result<String, ImportError> {
    let not_text = || ImportError::NonTextId {
        table: table.to_owned(),
        rowid: row.get::<_, i64>("rowid").unwrap_or(-1),
    };
    match row.get_ref(column).map_err(|e| source_error(db, e))? {
        ValueRef::Text(bytes) => String::from_utf8(bytes.to_vec()).map_err(|_| not_text()),
        _ => Err(not_text()),
    }
}
