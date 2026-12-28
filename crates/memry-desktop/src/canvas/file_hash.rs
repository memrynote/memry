//! Streaming SHA-256 hashing and racy-clean metadata fingerprinting for canvas
//! documents on disk.

use std::fs;
use std::io::{self, Read as _};
use std::path::Path;
use std::time::{Duration, SystemTime};

use sha2::{Digest as _, Sha256};

use crate::shell::file_open::OpenError;
use crate::vault::fs_atomic::{self, RETRY_DELAYS_MS};
use crate::vault::paths::open_vault_file;

use super::scene_file::{MAX_CANVAS_FILE_BYTES, ReadError, is_absent, resolve_canvas_file};

/// Minimum age of a file's mtime before a stat match can skip re-hashing its
/// bytes (git's racy-clean guard for coarse filesystem timestamps).
const RACY_CLEAN_WINDOW: Duration = Duration::from_secs(2);

/// Metadata fingerprint of a canvas document on disk. Only trusted to skip a
/// full content SHA-256 read when `mtime` is older than [`RACY_CLEAN_WINDOW`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FileFingerprint {
    len: u64,
    mtime: Option<SystemTime>,
    #[cfg(unix)]
    dev: u64,
    #[cfg(unix)]
    ino: u64,
    #[cfg(unix)]
    ctime_sec: i64,
    #[cfg(unix)]
    ctime_nsec: i64,
}

impl FileFingerprint {
    pub(crate) fn from_metadata(meta: &fs::Metadata) -> Self {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt as _;
        Self {
            len: meta.len(),
            mtime: meta.modified().ok(),
            #[cfg(unix)]
            dev: meta.dev(),
            #[cfg(unix)]
            ino: meta.ino(),
            #[cfg(unix)]
            ctime_sec: meta.ctime(),
            #[cfg(unix)]
            ctime_nsec: meta.ctime_nsec(),
        }
    }

    /// True only when `mtime` is strictly outside the 2-second racy-clean window.
    pub(crate) fn is_racy_clean(&self, now: SystemTime) -> bool {
        self.mtime
            .and_then(|m| now.duration_since(m).ok())
            .is_some_and(|age| age >= RACY_CLEAN_WINDOW)
    }
}

/// Computes the SHA-256 and [`FileFingerprint`] of the document at `relative`
/// without allocating a full-file buffer or validating UTF-8. When `cached`
/// matches the opened file's fingerprint and its `mtime` is outside the 2-second
/// racy-clean window, returns the cached SHA-256 without reading file bytes.
pub(crate) fn hash_canvas_file(
    vault: &Path,
    relative: &str,
    cached: Option<(FileFingerprint, &str)>,
) -> Result<Option<(String, FileFingerprint)>, ReadError> {
    let Ok(path) = resolve_canvas_file(vault, relative) else {
        return Err(ReadError::Unreadable(OpenError::Outside));
    };
    if fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_dir()) {
        return Ok(None);
    }
    let delays = RETRY_DELAYS_MS.map(Duration::from_millis);
    let mut buf = [0u8; 64 * 1024];
    let opened =
        fs_atomic::with_transient_retry(&delays, || match open_vault_file(vault, relative) {
            Ok(Some(file)) => {
                let meta = file.metadata()?;
                let fp = FileFingerprint::from_metadata(&meta);
                if let Some((expected_fp, expected_sha)) = cached
                    && fp == expected_fp
                    && fp.is_racy_clean(SystemTime::now())
                {
                    return Ok(Ok(Some((expected_sha.to_owned(), fp))));
                }
                let sha = hash_capped(file, fp.len, &mut buf)?;
                Ok(Ok(Some((sha, fp))))
            }
            Ok(None) => Ok(Ok(None)),
            Err(OpenError::Io(error)) => Err(error),
            Err(other) => Ok(Err(other)),
        });
    match opened {
        Ok(Ok(found)) => Ok(found),
        Ok(Err(OpenError::NotRegular)) => Ok(None),
        Ok(Err(OpenError::Outside)) => Err(ReadError::Outside),
        Ok(Err(other)) => Err(ReadError::Unreadable(other)),
        Err(error) if is_absent(&error) => Ok(None),
        Err(error) => Err(ReadError::Unreadable(OpenError::Io(error))),
    }
}

fn hash_capped(mut file: fs::File, initial_len: u64, buf: &mut [u8]) -> io::Result<String> {
    let too_large = || {
        io::Error::new(
            io::ErrorKind::FileTooLarge,
            format!("canvas document is larger than {MAX_CANVAS_FILE_BYTES} bytes"),
        )
    };
    if initial_len > MAX_CANVAS_FILE_BYTES {
        return Err(too_large());
    }
    let mut hasher = Sha256::new();
    let mut total: u64 = 0;
    loop {
        let n = file.read(buf)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > MAX_CANVAS_FILE_BYTES {
            return Err(too_large());
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}
