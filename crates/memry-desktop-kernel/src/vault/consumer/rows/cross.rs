//! The row lane across processes (#3552): the app and the command line (`memrynote-cli`) each
//! keep their own lane and their own [`PathIndex`] over one `note_files` table.
//!
//! Without more, the command line creates `Notes/Foo.md`, the app's index never hears of it,
//! and the app then gives another note `notes/foo.md`: two rows for one file on APFS or NTFS,
//! and the write-back of one note overwrites the other. So:
//!
//! - **One writer at a time.** The lane also holds an OS lock (`flock`, `LockFileEx`) on
//!   `.memry/core/rows.lock`, taken after the in-process line in both processes, so the two
//!   locks never wait on each other in a cycle, and before the rows' state, so the wait stalls
//!   only the lane's takers. The OS lets go of a dead holder's lock; the file is never removed.
//!   A lock still held after [`WAIT`] is [`RowError::Busy`], and a volume without file locks
//!   (NFS, SMB) leaves the lane unlocked, as before. A take after a `Busy` joins the wait the
//!   last one left running ([`LockWait`]).
//! - **A lane sees the other's writes.** Under the lock, `PRAGMA data_version` of the core's
//!   writer connection, which this process's own commits never change, tells whether another
//!   process committed since this one's last turn. If it did, the lane reloads the index, runs
//!   the session's [`Settle`] (the finish of an app move the other process left cut short: it
//!   held the lock for its whole step, so a record found under the lock is no live move), and
//!   publishes the rows that came, moved or went ([`ChangeSource::OtherProcess`]).
//!
//! The app alone pays one uncontended `try_lock` and one pragma read per lane.

use std::cell::Cell;
use std::fs::{File, OpenOptions, TryLockError};
use std::io::ErrorKind;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use memry_core::api::vault::Vault;
use memry_core::domain::note_files::NoteFileStat;

use super::{
    Applied, ChangeSource, Lane, MoveKind, PathIndex, RowError, RowOwner, RowSession, RowStat,
    RowState,
};
use crate::registry::config_lock::{LockWait, unsupported};
use crate::vault::file_types::{extension, mime_of_extension};

/// How long an app lane waits for another process's lane: a step of the command line holds it
/// for one note or folder operation.
pub(super) const WAIT: Duration = Duration::from_secs(10);

const SCOPE: &str = "vault_rows";

/// The vault's `rows.lock`, open for the session. `None` where it cannot be opened or the volume
/// has no file locks: the lane then goes ahead unlocked, as before the lock.
pub(super) struct RowsLock {
    file: Option<File>,
    /// The wait for another process's lock, kept across takes.
    wait: LockWait,
}

/// The lock a lane holds.
pub(super) enum Held {
    /// The session's own handle, let go when the lane drops.
    Own(Arc<RowsLock>),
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
        Self {
            file,
            wait: LockWait::new(path),
        }
    }

    pub(super) fn hold(self: &Arc<Self>, wait: Duration) -> Result<Held, RowError> {
        let Some(file) = &self.file else {
            return Ok(Held::Unlocked);
        };
        let failed = |error: &dyn std::fmt::Display| {
            tracing::error!(scope = SCOPE, "the rows lock was not taken: {error}");
            RowError::Busy
        };
        match file.try_lock() {
            Ok(()) => Ok(Held::Own(self.clone())),
            // The blocking wait on a fresh handle, as a config write waits: a poll of
            // `try_lock` loses to a holder that takes the lock back at once (#3967).
            Err(TryLockError::WouldBlock) => match self.wait.hold(wait) {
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

impl RowOwner {
    /// [`Self::lane_of`] for work that is owed and has no later turn: a lock another process
    /// holds past the wait is waited for again, logged each time, until it is let go, the
    /// session closes or `stopped`. Between two waits the line and the rows are let go, so an
    /// app operation or a close goes ahead. A lane not taken is logged with `what` unless the
    /// session closed: the work is left for the next open.
    pub(crate) fn lane_owed(
        &self,
        session: RowSession,
        what: &str,
        stopped: &dyn Fn() -> bool,
    ) -> Result<Lane<'_>, RowError> {
        let open = |state: &RowState| state.session == session;
        loop {
            match self.lane_of(session) {
                Err(RowError::Busy) if !stopped() && self.is_open(open) => waiting(what),
                Err(RowError::Closed) => return Err(RowError::Closed),
                Err(error) => {
                    tracing::warn!(scope = SCOPE, what, "left for the next open: {error}");
                    return Err(error);
                }
                lane => return lane,
            }
        }
    }

    /// The lane while `vault`, the handle the caller was handed, is the open one, for a caller
    /// with no session of its own: the sync observer of a vault, whose pulled lock's reconcile
    /// never runs without the lane (`sync::disk`). It waits for another process's lock as long
    /// as that process holds it, so it fails only when the vault closed; a catch-up that fails
    /// is logged and the lane handed out all the same. No deadlock: that process's step never
    /// waits on this one's sync, and in this process the wait holds the line as any lane does,
    /// after the sync's pass gate, which no lane holder takes, and no state, which an app
    /// operation's session and a close take. The vault is checked under the lane, so a close
    /// during the wait is seen.
    pub(crate) fn lane_for(&self, vault: &Arc<Vault>) -> Result<Lane<'_>, RowError> {
        let open = |state: &RowState| Arc::ptr_eq(&state.vault, vault);
        loop {
            match self.lane_held() {
                Ok(mut lane) if open(lane.state()) => {
                    // Still under the lane: a reconcile without it could race another process.
                    if let Err(error) = lane.catch_up() {
                        tracing::warn!(
                            scope = SCOPE,
                            "a pulled lock's reconcile runs without catching up with another \
                             process's writes: {error}"
                        );
                    }
                    return Ok(lane);
                }
                Ok(_) => return Err(RowError::Closed),
                Err(RowError::Busy) if self.is_open(open) => waiting("a pulled lock's reconcile"),
                Err(RowError::Busy) => return Err(RowError::Closed),
                Err(error) => return Err(error),
            }
        }
    }

    fn is_open(&self, open: impl Fn(&RowState) -> bool) -> bool {
        self.lock().as_ref().is_some_and(open)
    }

    /// Current mutation generation of the rows, bumped on every in-process write, open/close,
    /// and foreign catch-up.
    pub(crate) fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }
}

fn waiting(what: &str) {
    tracing::warn!(
        scope = SCOPE,
        what,
        "another process held the vault's rows past the wait; waiting again"
    );
}

/// A `stopped` for [`RowOwner::lane_owed`] that stops after `count` waits.
pub(crate) fn tries(count: u32) -> impl Fn() -> bool {
    let waited = Cell::new(0);
    move || {
        waited.set(waited.get() + 1);
        waited.get() >= count
    }
}

impl Lane<'_> {
    pub(super) fn bump_generation(&self) {
        self.generation.fetch_add(1, Ordering::Release);
    }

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
        let settle = state.settle.clone();
        self.bump_generation();
        if let Some(settle) = settle {
            settle(self);
        }
        for fact in foreign_facts(&before, &self.state().index) {
            self.publish(fact);
        }
        Ok(())
    }
}

/// The row of `note_id` at `path` as `stat` describes its file, stamped `at`.
pub(super) fn file_stat(note_id: &str, path: &str, stat: RowStat, at: i64) -> NoteFileStat {
    NoteFileStat {
        note_id: note_id.to_owned(),
        path: path.to_owned(),
        file_type: stat.file_type.as_str().to_owned(),
        mime_type: mime_of_extension(&extension(path)).map(str::to_owned),
        file_size: i64::try_from(stat.size).ok(),
        content_hash: stat.content_hash,
        file_hash: stat.file_hash,
        indexed_at: at,
    }
}

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

impl Drop for Held {
    fn drop(&mut self) {
        if let Held::Own(lock) = self {
            lock.release();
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
