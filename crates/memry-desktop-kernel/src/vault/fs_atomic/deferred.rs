//! The syncs of many new files, made together (#7373).
//!
//! An atomic create syncs its file, then its folder: on macOS two `F_FULLFSYNC`s, each one
//! emptying the drive's write cache. An import of 1000 notes with an image each made 4000 of
//! them, about 22 s of a 27 s run. Inside [`SyncBatch::defer`] a create on this thread skips
//! both and records its file; [`SyncBatch::flush`] then pushes every recorded file and folder
//! to the drive with a plain `fsync` and ends with one `F_FULLFSYNC`, which flushes the whole
//! cache, so after it each file is as durable as an atomic create leaves it.
//!
//! Between two flushes a process crash keeps every file whole: each took its name only once
//! its bytes were written, and the kernel holds them. A power cut can lose a new file since the
//! last flush, or leave it empty. A note's row names no hash of such a file until the flush
//! ([`crate::notes::held_rows`]), so the next open keeps the note and its body. A replace is
//! never deferred, so no file the vault held before can lose its text that way. Windows keeps
//! its write-through moves and defers nothing.

use std::cell::RefCell;
use std::collections::BTreeSet;
use std::fs::File;
use std::io;
use std::mem;
use std::path::{Path, PathBuf};

thread_local! {
    /// The files this thread created inside [`SyncBatch::defer`], `None` outside it.
    static DEFERRED: RefCell<Option<Vec<PathBuf>>> = const { RefCell::new(None) };
}

/// A create on this thread leaves its syncs to a batch.
pub(crate) fn active() -> bool {
    cfg!(unix) && DEFERRED.with(|deferred| deferred.borrow().is_some())
}

/// The create of `target` left its syncs to the batch.
pub(super) fn record(target: &Path) {
    DEFERRED.with(|deferred| {
        if let Some(files) = deferred.borrow_mut().as_mut() {
            files.push(target.to_path_buf());
        }
    });
}

/// New files whose syncs wait for [`Self::flush`]; a dropped batch flushes.
#[derive(Debug, Default)]
pub struct SyncBatch {
    files: Vec<PathBuf>,
}

impl SyncBatch {
    /// Runs `write` with this thread's atomic creates recorded here instead of synced. Inside
    /// another batch's `defer`, they stay that batch's.
    pub fn defer<T>(&mut self, write: impl FnOnce() -> T) -> T {
        if active() {
            return write();
        }
        /// Takes the files back, also when `write` panics.
        struct Restore<'a>(&'a mut Vec<PathBuf>);
        impl Drop for Restore<'_> {
            fn drop(&mut self) {
                *self.0 =
                    DEFERRED.with(|deferred| deferred.borrow_mut().take().unwrap_or_default());
            }
        }
        DEFERRED.with(|deferred| *deferred.borrow_mut() = Some(mem::take(&mut self.files)));
        let _restore = Restore(&mut self.files);
        write()
    }

    /// The files waiting for a flush.
    pub fn len(&self) -> usize {
        self.files.len()
    }

    pub fn is_empty(&self) -> bool {
        self.files.is_empty()
    }

    /// Syncs every file recorded and its folder, then flushes the drive's cache once (module
    /// doc), and answers whether every sync succeeded. A file or folder gone since (an
    /// attachment its note discarded) needs nothing. A sync that fails is logged: the files are
    /// in place either way, but not known to be on disk.
    pub fn flush(&mut self) -> bool {
        let files = mem::take(&mut self.files);
        let folders: BTreeSet<&Path> = files.iter().filter_map(|file| file.parent()).collect();
        let mut failed = 0_usize;
        let mut first: Option<(&Path, io::ErrorKind)> = None;
        let mut fail = |path, error: io::Error| {
            failed += 1;
            first.get_or_insert((path, error.kind()));
        };
        for file in &files {
            match File::open(file).and_then(|file| fsync(&file)) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => fail(file, error),
                _ => {}
            }
        }
        let mut last = None;
        for folder in folders {
            match File::open(folder).and_then(|dir| fsync(&dir).map(|()| (dir, folder))) {
                Ok(dir) => last = Some(dir),
                Err(error) if error.kind() != io::ErrorKind::NotFound => fail(folder, error),
                Err(_) => {}
            }
        }
        // `F_FULLFSYNC` on macOS: the drive writes out its whole cache, every file's bytes above.
        if let Some((dir, folder)) = last
            && let Err(error) = dir.sync_all()
        {
            fail(folder, error);
        }
        if let Some((path, kind)) = first {
            tracing::warn!(
                scope = "fs_atomic",
                failed,
                files = files.len(),
                first = %path.display(),
                ?kind,
                "a batch of new files did not all sync"
            );
        }
        first.is_none()
    }
}

impl Drop for SyncBatch {
    fn drop(&mut self) {
        self.flush();
    }
}

/// `fsync(2)`, which on macOS leaves the drive's cache to the batch's last sync. Std's
/// `sync_all` is `F_FULLFSYNC` there, the cost the batch saves.
#[cfg(unix)]
fn fsync(file: &File) -> io::Result<()> {
    use std::os::fd::AsRawFd as _;
    // SAFETY: `file` owns the descriptor for the whole call.
    if unsafe { libc::fsync(file.as_raw_fd()) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(not(unix))]
fn fsync(file: &File) -> io::Result<()> {
    file.sync_all()
}
