//! Reads of an Electron database (`.memry/data.db`, `.memry/index.db`) that leave its folder as
//! found. SQLite never opens an Electron file, not even read-only: a read-only open of a WAL
//! database on a writable folder creates its `-wal` and `-shm` and leaves them there (#7558),
//! which Electron's folder must not gain and which changes the downgrade fingerprint
//! (`orchestrator::vault::source_fingerprint`). `immutable=1` would write nothing, but it reads
//! the file without its WAL, so it misses the last commits, and it is safe only while no Electron
//! runs, which nothing here can rule out. So every read takes a copy: the file and its `-wal` and
//! `-journal` byte for byte (`-shm` is not: the first connection to the copy rebuilds it from the
//! WAL), in a temporary directory removed when the read ends, and opens the copy.

use std::ffi::OsString;
use std::fs;
use std::io;
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use rusqlite::{Connection, OpenFlags};
use tempfile::TempDir;

use super::ImportError;
use super::scratch::DEFAULT_MAX_COPY_BYTES;

/// Copied with the database: the WAL holds the last commits, a hot journal the undo of a torn
/// one. `-shm` is a cache of the WAL and is left behind.
const COPIED_SIDECARS: [&str; 2] = ["-wal", "-journal"];

/// `(suffix, bytes, modified)` of each file the copy reads.
type Fingerprint = Vec<(&'static str, u64, Option<SystemTime>)>;

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = OsString::from(path.as_os_str());
    name.push(suffix);
    PathBuf::from(name)
}

/// Size and modification time of the database and each sidecar present; `None` when the
/// database is absent.
fn fingerprint(src: &Path) -> Result<Option<Fingerprint>, ImportError> {
    let mut found = Vec::new();
    for suffix in std::iter::once("").chain(COPIED_SIDECARS) {
        let path = with_suffix(src, suffix);
        match fs::metadata(&path) {
            Ok(meta) => found.push((suffix, meta.len(), meta.modified().ok())),
            Err(e) if e.kind() == io::ErrorKind::NotFound && suffix.is_empty() => return Ok(None),
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(ImportError::io(path, e)),
        }
    }
    Ok(Some(found))
}

/// An open copy of an Electron database. The copy's directory goes when this drops, after the
/// connection (fields drop in order).
pub struct ElectronDbCopy {
    conn: Connection,
    _dir: TempDir,
}

impl Deref for ElectronDbCopy {
    type Target = Connection;

    fn deref(&self) -> &Connection {
        &self.conn
    }
}

/// Copies the Electron database `src` into a new temporary directory under `scratch` and opens
/// the copy. `Ok(None)` when `src` is absent. A file over [`DEFAULT_MAX_COPY_BYTES`] is refused,
/// and a database that changed during the copy (Electron writing: a checkpoint between the file
/// and its WAL pairs a database with the wrong WAL) fails with [`ImportError::SourceChanged`].
pub fn open_electron_db(src: &Path, scratch: &Path) -> Result<Option<ElectronDbCopy>, ImportError> {
    let Some(before) = fingerprint(src)? else {
        return Ok(None);
    };
    let dir = tempfile::tempdir_in(scratch).map_err(|e| ImportError::io(scratch, e))?;
    let copy = dir
        .path()
        .join(src.file_name().unwrap_or("electron.db".as_ref()));
    for (suffix, bytes, _) in &before {
        let from = with_suffix(src, suffix);
        if *bytes > DEFAULT_MAX_COPY_BYTES {
            return Err(ImportError::TooLarge {
                path: from,
                bytes: *bytes,
                max: DEFAULT_MAX_COPY_BYTES,
            });
        }
        fs::copy(&from, with_suffix(&copy, suffix)).map_err(|e| ImportError::io(&from, e))?;
    }
    if fingerprint(src)?.as_ref() != Some(&before) {
        return Err(ImportError::SourceChanged(src.to_owned()));
    }
    // Read-write on the copy, so its first connection can fold a hot journal or rebuild `-shm`.
    let conn = Connection::open_with_flags(
        &copy,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| ImportError::Sqlite(format!("copy of {}: {e}", src.display())))?;
    Ok(Some(ElectronDbCopy { conn, _dir: dir }))
}
