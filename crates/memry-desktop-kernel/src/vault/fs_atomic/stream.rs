//! Streaming atomic writes and creates: copies or encodes large files into a
//! sibling temp file in fixed-size chunks, then commits with the same atomic
//! replace or exclusive create as [`super::atomic_write`] and
//! [`super::atomic_create`].

use std::fs::{self, OpenOptions};
use std::io::{self, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

use super::{
    BeforeCommit, WriteError, carry_over_attributes, create_file, default_delays, deferred,
    folder_of, open_temp, remove_temp, replace_file, sync_dir, temp_name, with_transient_retry,
};

/// Chunk size for streamed file copies and buffered atomic writes (64 KiB).
const STREAM_BUF_BYTES: usize = 64 * 1024;

/// Why [`stage_streamed_create`] stopped before committing.
#[derive(Debug)]
pub enum StageError {
    TooLarge(u64),
    Io(io::Error),
}

impl From<io::Error> for StageError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

/// A temp file already filled with a streamed attachment's bytes, ready to take
/// its final name without re-reading the source on a filename collision. Dropping
/// an uncommitted handle deletes the temp file.
pub struct StagedCreate {
    temp: PathBuf,
    dir: PathBuf,
    written: u64,
    deferred: bool,
    committed: bool,
}

impl StagedCreate {
    /// Exact byte count written to the temp file.
    pub fn written(&self) -> u64 {
        self.written
    }

    /// Moves the staged file to `target` without replacing an existing file,
    /// running `before_commit` right before the exclusive create. On
    /// `AlreadyExists` the staged file stays alive so the caller can pick a
    /// fresh name without re-reading the source.
    pub fn try_commit(
        &mut self,
        target: &Path,
        before_commit: BeforeCommit<'_>,
    ) -> Result<(), WriteError> {
        let fail = |source| WriteError {
            path: target.to_path_buf(),
            source,
        };
        with_transient_retry(&default_delays(), || {
            before_commit()?;
            create_file(&self.temp, target)
        })
        .map_err(fail)?;
        self.committed = true;
        if self.deferred {
            deferred::record(target);
        } else {
            sync_dir(&self.dir);
        }
        remove_temp(&self.temp, true);
        Ok(())
    }
}

impl Drop for StagedCreate {
    fn drop(&mut self) {
        if !self.committed {
            remove_temp(&self.temp, false);
        }
    }
}

/// Copies `content` in fixed [`STREAM_BUF_BYTES`] chunks into a fresh temp file
/// in `dir`, stopping immediately if the stream exceeds `max_bytes`. Honors
/// [`super::SyncBatch::defer`] on Unix just like [`super::atomic_create`].
pub fn stage_streamed_create(
    dir: &Path,
    content: &mut dyn Read,
    max_bytes: u64,
) -> Result<StagedCreate, StageError> {
    fs::create_dir_all(dir)?;
    let temp = dir.join(temp_name());
    let mut staged = StagedCreate {
        temp: temp.clone(),
        dir: dir.to_path_buf(),
        written: 0,
        deferred: deferred::active(),
        committed: false,
    };
    let mut file = open_temp(&temp)?;
    let mut buf = vec![0u8; STREAM_BUF_BYTES];
    loop {
        let remaining = max_bytes.saturating_sub(staged.written);
        // Read up to `remaining + 1` bytes so a stream past `max_bytes` is
        // caught without writing past the cap.
        let want = usize::try_from(remaining.saturating_add(1))
            .unwrap_or(buf.len())
            .min(buf.len());
        let read = match content.read(&mut buf[..want]) {
            Ok(0) => break,
            Ok(n) => n,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err.into()),
        };
        if staged.written.saturating_add(read as u64) > max_bytes {
            return Err(StageError::TooLarge(
                staged.written.saturating_add(read as u64),
            ));
        }
        file.write_all(&buf[..read])?;
        staged.written += read as u64;
    }
    if !staged.deferred {
        file.sync_all()?;
    }
    drop(file);
    Ok(staged)
}

/// Atomically replaces `target` by streaming into a sibling temp file through a
/// buffered writer, syncing the file, renaming it into place with transient
/// retries, and syncing the directory. Any error or panic removes the temp file
/// (after closing its handle) and leaves `target` untouched.
pub fn atomic_write_streamed(
    target: &Path,
    write_body: impl FnOnce(&mut BufWriter<fs::File>) -> io::Result<()>,
) -> Result<(), WriteError> {
    struct TempGuard {
        path: PathBuf,
        armed: bool,
    }
    impl Drop for TempGuard {
        fn drop(&mut self) {
            if self.armed {
                remove_temp(&self.path, false);
            }
        }
    }

    let fail = |source| WriteError {
        path: target.to_path_buf(),
        source,
    };
    let dir = folder_of(target);
    let temp = dir.join(temp_name());
    // Declared before `file`/`writer` so on Windows the handle closes before
    // `TempGuard::drop` unlinks `temp` on error or unwind.
    let mut guard = TempGuard {
        path: temp.clone(),
        armed: true,
    };
    // Default permissions (matching `std::fs::write` for user-exported files),
    // created exclusively (`O_CREAT | O_EXCL`) so symlinks are never followed.
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)
        .map_err(fail)?;
    let mut writer = BufWriter::with_capacity(STREAM_BUF_BYTES, file);
    write_body(&mut writer).map_err(fail)?;
    let file = writer
        .into_inner()
        .map_err(io::IntoInnerError::into_error)
        .map_err(fail)?;
    file.sync_all().map_err(fail)?;
    drop(file);
    carry_over_attributes(target, &temp);
    with_transient_retry(&default_delays(), || replace_file(&temp, target)).map_err(fail)?;
    guard.armed = false;
    sync_dir(dir);
    Ok(())
}

/// [`super::atomic_create_checked`] for bytes read from `content` as they are written, never all in
/// memory: a copy of another file. `content` is read to its end, so the caller bounds a reader
/// that may not end. The temp file is filled once; only `before_commit` and the
/// move into place are retried. On Unix the new file takes `mode`, as `fs.copyFile` kept its
/// source's; a volume that refuses a mode (CIFS, some FUSE mounts, FAT) leaves it 0600 and the
/// copy goes on, as a save does without its carried attributes.
pub fn atomic_create_streamed(
    target: &Path,
    content: &mut dyn Read,
    mode: fs::Permissions,
    before_commit: BeforeCommit<'_>,
) -> Result<(), WriteError> {
    let fail = |source| WriteError {
        path: target.to_path_buf(),
        source,
    };
    let dir = folder_of(target);
    fs::create_dir_all(dir).map_err(fail)?;
    let temp = dir.join(temp_name());
    let result = (|| {
        let mut file = open_temp(&temp)?;
        io::copy(content, &mut file)?;
        #[cfg(unix)]
        if let Err(err) = file.set_permissions(mode) {
            tracing::warn!(
                scope = "fs_atomic",
                "could not keep the copied file's mode: {:?}",
                err.kind()
            );
        }
        // Windows: a read-only attribute on the temp file would keep a failed create from
        // removing it.
        #[cfg(not(unix))]
        let _ = mode;
        file.sync_all()?;
        drop(file);
        with_transient_retry(&default_delays(), || {
            before_commit()?;
            create_file(&temp, target)
        })?;
        sync_dir(dir);
        Ok(())
    })();
    remove_temp(&temp, result.is_ok());
    result.map_err(fail)
}
