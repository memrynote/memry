//! The row lane across processes (#3552): the app and the command line (`memrynote-cli`) each
//! keep their own lane and their own [`PathIndex`] over one `note_files` table.
//!
//! Without more, the command line creates `Notes/Foo.md`, the app's index never hears of it,
//! and the app then gives another note `notes/foo.md`: two rows for one file on APFS or NTFS,
//! and the write-back of one note overwrites the other. So:
//!
//! - **One writer at a time.** The lane also holds an OS lock (`flock`, `LockFileEx`) on
//!   `.memry/core/rows.lock`, taken after the in-process line in both processes, so the two
//!   locks never wait on each other in a cycle. The OS lets go of a dead holder's lock; the file
//!   is never removed. A lock still held after [`WAIT`] is [`RowError::Busy`], and a volume
//!   without file locks (NFS, SMB) leaves the lane unlocked, as before.
//! - **A lane sees the other's writes.** Under the lock, `PRAGMA data_version` of the core's
//!   writer connection, which this process's own commits never change, tells whether another
//!   process committed since this one's last turn. If it did, the lane reloads the index, runs
//!   the session's [`Settle`] (the finish of an app move the other process left cut short: it
//!   held the lock for its whole step, so a record found under the lock is no live move), and
//!   publishes the rows that came, moved or went ([`ChangeSource::OtherProcess`]).
//!
//! The app alone pays one uncontended `try_lock` and one pragma read per lane.

use std::fs::{File, OpenOptions, TryLockError};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::{Applied, ChangeSource, Lane, MoveKind, PathIndex, RowError};
use crate::registry::config_lock::{hold_file, unsupported};

/// How long an app lane waits for another process's lane: a step of the command line holds it
/// for one note or folder operation.
pub(super) const WAIT: Duration = Duration::from_secs(10);

const SCOPE: &str = "vault_rows";

/// The vault's `rows.lock`, open for the session. `None` where it cannot be opened or the volume
/// has no file locks: the lane then goes ahead unlocked, as before the lock.
pub(super) struct RowsLock {
    path: PathBuf,
    file: Option<File>,
}

/// The lock a lane holds.
pub(super) enum Held {
    /// The session's own handle, let go when the lane drops.
    Own,
    /// A handle the wait for another process's lock took; closing it lets go.
    Waited {
        _file: File,
    },
    Unlocked,
}

impl RowsLock {
    pub(super) fn open(root: &Path) -> Self {
        let path = root.join(".memry").join("core").join("rows.lock");
        // A lock file this user may not write (left by `sudo memrynote`) locks read-only.
        let opened = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&path)
            .or_else(|error| match error.kind() {
                ErrorKind::PermissionDenied => File::open(&path),
                _ => Err(error),
            });
        let file = opened
            .inspect_err(|error| {
                tracing::warn!(
                    scope = SCOPE,
                    path = %path.display(),
                    "the rows lock file cannot be opened; rows are written without it: {error}"
                );
            })
            .ok();
        Self { path, file }
    }

    pub(super) fn hold(&self, wait: Duration) -> Result<Held, RowError> {
        let Some(file) = &self.file else {
            return Ok(Held::Unlocked);
        };
        let failed = |error: &dyn std::fmt::Display| {
            tracing::error!(scope = SCOPE, "the rows lock was not taken: {error}");
            RowError::Busy
        };
        match file.try_lock() {
            Ok(()) => Ok(Held::Own),
            // The blocking wait on a fresh handle, as a config write waits: a poll of
            // `try_lock` loses to a holder that takes the lock back at once (#3967).
            Err(TryLockError::WouldBlock) => match hold_file(&self.path, wait) {
                Ok(Some(file)) => Ok(Held::Waited { _file: file }),
                Ok(None) => Ok(Held::Unlocked),
                Err(error) if error.kind == ErrorKind::WouldBlock => Err(RowError::Busy),
                Err(error) => Err(failed(&error.message)),
            },
            Err(TryLockError::Error(error)) if unsupported(&error) => Ok(Held::Unlocked),
            Err(TryLockError::Error(error)) => Err(failed(&error)),
        }
    }

    fn release(&self) {
        if let Some(file) = &self.file
            && let Err(error) = file.unlock()
        {
            // Closing the handle at the session's close lets go of it all the same.
            tracing::error!(scope = SCOPE, "the rows lock was not let go: {error}");
        }
    }
}

impl Lane<'_> {
    /// Catches up with another process's writes since this process's last turn (module docs).
    pub(super) fn catch_up(&mut self) -> Result<(), RowError> {
        let state = self.state_mut();
        let version = state.files.data_version()?;
        if version == state.seen {
            return Ok(());
        }
        let loaded = PathIndex::load(&state.files)?;
        let before = std::mem::replace(&mut state.index, loaded);
        state.seen = version;
        if let Some(settle) = state.settle.clone() {
            settle(self);
        }
        for fact in foreign_facts(&before, &self.state().index) {
            self.publish(fact);
        }
        Ok(())
    }
}

impl Drop for Lane<'_> {
    fn drop(&mut self) {
        if matches!(self.held, Held::Own)
            && let Some(state) = self.guard.as_ref()
        {
            state.lock.release();
        }
    }
}

/// The rows that came, moved or went between two loads of the index.
fn foreign_facts(before: &PathIndex, after: &PathIndex) -> Vec<Applied> {
    let mut facts = Vec::new();
    for (note_id, path) in after.paths() {
        match before.path_of(note_id) {
            None => facts.push(Applied::Added {
                note_id: note_id.to_owned(),
                path: path.to_owned(),
                created: true,
                source: ChangeSource::OtherProcess,
            }),
            Some(old) if old != path => facts.push(Applied::Renamed {
                note_id: note_id.to_owned(),
                old_path: old.to_owned(),
                new_path: path.to_owned(),
                kind: MoveKind::Renamed,
            }),
            Some(_) => {}
        }
    }
    for (note_id, path) in before.paths() {
        if after.path_of(note_id).is_none() {
            facts.push(Applied::Removed {
                note_id: note_id.to_owned(),
                path: path.to_owned(),
                source: ChangeSource::OtherProcess,
            });
        }
    }
    facts
}
