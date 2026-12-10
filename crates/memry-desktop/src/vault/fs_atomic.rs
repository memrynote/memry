//! Atomic file writes (`atomicWrite` and `withTransientFsRetry`, `vault/file-ops.ts`).
//!
//! The bytes go to a fresh `.<12 hex>.tmp` in the target's directory (created exclusively,
//! mode 0600 on Unix, so a planted link is never followed), reach disk, then take the
//! target's place. A crash leaves the old file or the new one, never half of either.
//!
//! Two ways to take the place, and a writer picks by what it knows about the target:
//! - [`atomic_write`] replaces the target (`rename`; on Windows std's rename with POSIX
//!   semantics, which also replaces a file another process holds open). The successor keeps the
//!   replaced file's permissions, owner and group, and on Unix its extended attributes (Finder tags,
//!   quarantine flags), so a save does not quietly turn a 0644 note into 0600 or drop its tags.
//!   Windows ACLs are not copied: the successor inherits the folder's, as a rename from the
//!   Electron app did.
//! - [`atomic_create`] makes a file that must not exist yet. It moves the finished temp file
//!   into place without replacing ([`rename_no_replace`]'s exclusive rename), so a file another
//!   process created after the caller looked is never overwritten: the call fails with
//!   `AlreadyExists`. Only a Unix volume that refuses the exclusive rename gets a hard link
//!   instead: on APFS, FSEvents reports nothing more for a file that once had a second link, so
//!   a note created that way would lose its outside edits and deletes (#3912).
//!   [`create_unique`] picks the first free `<name> N<ext>` that way, and
//!   [`atomic_create_streamed`] creates a copy of another file that way, streamed instead of
//!   held in memory.
//!
//! [`rename_no_replace`] moves a file or folder that is already whole into a name that must
//! still be free, the same way as a create: `AlreadyExists` rather than a replace.
//!
//! After a replace or create the directory is synced (Unix), so the rename itself survives a
//! power cut, not only the file's bytes. Windows has no directory sync; a create there is a
//! `MOVEFILE_WRITE_THROUGH` move, a replace relies on the file's own `sync_all`.
//!
//! A create inside [`SyncBatch::defer`] (Unix) leaves both syncs to the batch's
//! [`SyncBatch::flush`], which syncs every file and folder it holds together ([`deferred`]). A
//! volume without hard links still syncs the copy it makes in place.
//!
//! Cloud-sync clients and antivirus scanners lock files for a moment, so a sharing violation
//! is retried after 50, 150 and 450 ms and then tried once more. The lock guard (`locks`) wraps
//! the writers that call in here, not this module.

use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

mod deferred;

pub use deferred::SyncBatch;
pub(crate) use deferred::active as syncs_deferred;

/// Waits between attempts of a transient failure (`TRANSIENT_FS_RETRY_DELAYS_MS`).
pub const RETRY_DELAYS_MS: [u64; 3] = [50, 150, 450];

#[derive(Debug, thiserror::Error)]
#[error("failed to write file {}: {source}", path.display())]
pub struct WriteError {
    pub path: PathBuf,
    /// The errno is the only thing that tells a cloud-sync lock apart from a full disk or a
    /// read-only vault once a report reaches us.
    #[source]
    pub source: io::Error,
}

impl WriteError {
    /// A create found a file already there.
    pub fn already_exists(&self) -> bool {
        self.source.kind() == io::ErrorKind::AlreadyExists
    }
}

/// A sharing or lock violation: `EBUSY`, `EPERM`, `EACCES`, and on Windows `ERROR_SHARING_VIOLATION` (32)
/// and `ERROR_LOCK_VIOLATION` (33).
pub fn is_transient(err: &io::Error) -> bool {
    matches!(
        err.kind(),
        io::ErrorKind::PermissionDenied | io::ErrorKind::ResourceBusy
    ) || cfg!(windows) && matches!(err.raw_os_error(), Some(32 | 33))
}

/// Runs `operation`, retrying a transient failure after each delay and then once more.
pub fn with_transient_retry<T>(
    delays: &[Duration],
    mut operation: impl FnMut() -> io::Result<T>,
) -> io::Result<T> {
    for (index, delay) in delays.iter().enumerate() {
        match operation() {
            Err(err) if is_transient(&err) => {
                // Only the error kind and the attempt number: the path is note-derived.
                tracing::warn!(
                    scope = "fs_atomic",
                    "transient {:?} on attempt {} of {}, retrying in {}ms",
                    err.kind(),
                    index + 1,
                    delays.len() + 1,
                    delay.as_millis()
                );
                std::thread::sleep(*delay);
            }
            other => return other,
        }
    }
    operation()
}

pub(super) fn temp_name() -> String {
    let id = uuid::Uuid::new_v4().simple().to_string();
    format!(".{}.tmp", &id[..12])
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Commit {
    Replace,
    Create,
}

/// Called once per attempt after the temp file is complete and right before it takes the
/// target's place. An error stops the write and removes the temp file.
pub type BeforeCommit<'a> = &'a mut dyn FnMut() -> io::Result<()>;

fn write_once(
    dir: &Path,
    target: &Path,
    bytes: &[u8],
    commit: Commit,
    before_commit: BeforeCommit<'_>,
) -> io::Result<()> {
    // A fresh name per attempt, so a failed attempt cannot collide with its own leftovers.
    let temp = dir.join(temp_name());
    let result = (|| {
        let mut file = open_temp(&temp)?;
        file.write_all(bytes)?;
        // Only a new file's syncs wait for a batch: a replace that lost its bytes to a power
        // cut would lose the file's old text with them.
        let deferred = commit == Commit::Create && deferred::active();
        if !deferred {
            file.sync_all()?;
        }
        drop(file);
        if commit == Commit::Replace {
            carry_over_attributes(target, &temp);
        }
        before_commit()?;
        match commit {
            Commit::Replace => replace_file(&temp, target)?,
            Commit::Create => create_file(&temp, target)?,
        }
        if deferred {
            deferred::record(target);
        } else {
            sync_dir(dir);
        }
        Ok(())
    })();
    if result.is_err() || commit == Commit::Create {
        remove_temp(&temp, result.is_ok());
    }
    result
}

pub(super) fn open_temp(temp: &Path) -> io::Result<fs::File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(temp)
}

/// Best effort: a write error is the one to report. After a create the temp file was moved,
/// or is the second name of the new file and has done its job.
pub(super) fn remove_temp(temp: &Path, written: bool) {
    let removed = fs::remove_file(temp);
    // A Windows create moves the temp file, so there is nothing left to remove.
    if written
        && let Err(err) = removed
        && err.kind() != io::ErrorKind::NotFound
    {
        tracing::warn!(
            scope = "fs_atomic",
            "left a temp file behind: {:?}",
            err.kind()
        );
    }
}

/// The replaced file's permissions, owner, group and extended attributes, put on the temp
/// file. A failure is logged and does not stop the save: the content matters more than a tag.
pub(super) fn carry_over_attributes(target: &Path, temp: &Path) {
    let Ok(existing) = fs::metadata(target) else {
        return;
    };
    if !existing.is_file() {
        return;
    }
    if let Err(err) = fs::set_permissions(temp, existing.permissions()) {
        tracing::warn!(
            scope = "fs_atomic",
            "could not keep the file mode: {:?}",
            err.kind()
        );
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // The owner is this process already; only the group can differ, and only a member of
        // that group may set it.
        let _ = std::os::unix::fs::chown(temp, None, Some(existing.gid()));
        if fs::metadata(temp).is_ok_and(|m| m.gid() != existing.gid()) {
            tracing::warn!(scope = "fs_atomic", "could not keep the file group");
        }
        if let Ok(names) = xattr::list(target) {
            for name in names {
                if let Ok(Some(value)) = xattr::get(target, &name)
                    && let Err(err) = xattr::set(temp, &name, &value)
                {
                    tracing::warn!(
                        scope = "fs_atomic",
                        "could not keep an extended attribute: {:?}",
                        err.kind()
                    );
                }
            }
        }
    }
}

/// `std::fs::rename` replaces the target on both platforms. On Windows it is the POSIX-semantics
/// rename of `SetFileInformationByHandle`, which, unlike `MoveFileExW(REPLACE_EXISTING)`
/// (access denied), replaces a file another process holds open with `FILE_SHARE_DELETE`:
/// the antivirus-style reader the retry table exists for.
pub(super) fn replace_file(temp: &Path, target: &Path) -> io::Result<()> {
    fs::rename(temp, target)
}

#[cfg(windows)]
fn move_file_no_replace(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::Storage::FileSystem::{MOVEFILE_WRITE_THROUGH, MoveFileExW};
    use windows::core::PCWSTR;
    // A plain path fails past `MAX_PATH` on a deep vault; `std::fs` adds the prefix itself.
    let wide = |path: &Path| -> io::Result<Vec<u16>> {
        Ok(verbatim_path(path)?
            .as_os_str()
            .encode_wide()
            .chain([0])
            .collect())
    };
    let (from, to) = (wide(from)?, wide(to)?);
    // SAFETY: both buffers are NUL-terminated and outlive the call.
    unsafe {
        MoveFileExW(
            PCWSTR(from.as_ptr()),
            PCWSTR(to.as_ptr()),
            MOVEFILE_WRITE_THROUGH,
        )
    }
    .map_err(crate::shell::file_open::win_io_error)
}

/// `path` absolute in the literal `\\?\` form: `con` joined onto it is that folder, not the console.
#[cfg(windows)]
pub fn verbatim_path(path: &Path) -> io::Result<PathBuf> {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::path::{Component, Prefix};
    // `GetFullPathNameW`: resolves `.` and `..` and turns `/` into `\`, which the verbatim form
    // takes literally. A path already verbatim comes back as it is.
    let path = std::path::absolute(path)?;
    let full = path.as_os_str().encode_wide();
    let wide: Vec<u16> = match path.components().next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::Disk(_) => r"\\?\".encode_utf16().chain(full).collect(),
            // `\\server\share\x` is `\\?\UNC\server\share\x`.
            Prefix::UNC(..) => r"\\?\UNC".encode_utf16().chain(full.skip(1)).collect(),
            _ => full.collect(),
        },
        _ => full.collect(),
    };
    Ok(std::ffi::OsString::from_wide(&wide).into())
}

/// Renames the file or folder `from` to `to` only while nothing is at `to`: `AlreadyExists`
/// otherwise, never a replace. A plain `rename` replaces a file, and on Unix an empty folder,
/// that appeared at `to` after the caller looked. macOS `renamex_np(RENAME_EXCL)`, Linux
/// `renameat2(RENAME_NOREPLACE)`, Windows `MoveFileExW` without `MOVEFILE_REPLACE_EXISTING`.
/// A volume that has no exclusive rename (some network and FUSE mounts) gets a look first and a
/// plain rename, which leaves only the moment between the two open.
pub fn rename_no_replace(from: &Path, to: &Path) -> io::Result<()> {
    match exclusive_rename(from, to) {
        Err(err) if exclusive_rename_unsupported(&err) => {
            if fs::symlink_metadata(to).is_ok() {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "the target exists",
                ));
            }
            fs::rename(from, to)
        }
        other => other,
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn exclusive_rename(from: &Path, to: &Path) -> io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let c = |p: &Path| {
        CString::new(p.as_os_str().as_bytes())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "a path holds a NUL byte"))
    };
    let (from, to) = (c(from)?, c(to)?);
    // SAFETY: both strings are NUL-terminated and outlive the call.
    #[cfg(target_os = "macos")]
    let status = unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) };
    // SAFETY: as above; `AT_FDCWD` makes both paths relative to the working folder, as `rename`.
    #[cfg(target_os = "linux")]
    let status = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            from.as_ptr(),
            libc::AT_FDCWD,
            to.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if status == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(windows)]
fn exclusive_rename(from: &Path, to: &Path) -> io::Result<()> {
    move_file_no_replace(from, to)
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn exclusive_rename(_from: &Path, _to: &Path) -> io::Result<()> {
    Err(io::Error::from(io::ErrorKind::Unsupported))
}

/// The volume or the kernel has no exclusive rename: `EINVAL` (Linux, a file system without
/// `RENAME_NOREPLACE`), `ENOTSUP` (macOS, a volume without `RENAME_EXCL`), `ENOSYS`.
fn exclusive_rename_unsupported(err: &io::Error) -> bool {
    if err.kind() == io::ErrorKind::Unsupported {
        return true;
    }
    #[cfg(unix)]
    {
        matches!(
            err.raw_os_error(),
            Some(libc::EINVAL | libc::ENOTSUP | libc::ENOSYS)
        )
    }
    #[cfg(not(unix))]
    {
        false
    }
}

/// What a create does after its exclusive rename failed.
#[cfg(unix)]
#[derive(Debug, PartialEq, Eq)]
enum RenameFailure {
    /// A file is at the target: the create fails with `AlreadyExists`.
    Exists,
    /// A signal cut the call short: the rename is tried again.
    Interrupted,
    /// Any other error goes to the hard link and then the exclusive copy, which never replace a
    /// file either. A volume can refuse the exclusive rename in ways no list of errors covers:
    /// macOS reports `EOPNOTSUPP` (102), not `ENOTSUP` (45), on SMB and some FUSE volumes. A
    /// lock the fallbacks hit too reaches the caller's transient retry from there.
    Fallback,
}

#[cfg(unix)]
fn rename_failure(err: &io::Error) -> RenameFailure {
    match err.kind() {
        io::ErrorKind::AlreadyExists => RenameFailure::Exists,
        io::ErrorKind::Interrupted => RenameFailure::Interrupted,
        _ => RenameFailure::Fallback,
    }
}

/// Signals a create's exclusive rename sits out before it falls back.
#[cfg(unix)]
const RENAME_INTERRUPTS: usize = 3;

#[cfg(unix)]
fn create_file(temp: &Path, target: &Path) -> io::Result<()> {
    for _ in 0..=RENAME_INTERRUPTS {
        match exclusive_rename(temp, target) {
            Ok(()) => return Ok(()),
            Err(err) => match rename_failure(&err) {
                RenameFailure::Exists => return Err(err),
                RenameFailure::Interrupted => {}
                RenameFailure::Fallback => break,
            },
        }
    }
    match fs::hard_link(temp, target) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => Err(err),
        Err(err) => {
            // A volume without hard links (FAT, some network and FUSE mounts): create the
            // target exclusively and copy the bytes in. Still never replaces a file, but a
            // crash mid-copy leaves a partial new file, which a hard link cannot.
            tracing::warn!(
                scope = "fs_atomic",
                "no hard links here ({:?}); creating the file in place",
                err.kind()
            );
            let mut target_file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(target)?;
            let copied = (|| {
                io::copy(&mut fs::File::open(temp)?, &mut target_file)?;
                target_file.sync_all()
            })();
            if copied.is_err() {
                let _ = fs::remove_file(target);
            }
            copied
        }
    }
}

#[cfg(windows)]
fn create_file(temp: &Path, target: &Path) -> io::Result<()> {
    // Without MOVEFILE_REPLACE_EXISTING the move fails when the target exists.
    move_file_no_replace(temp, target)
}

#[cfg(unix)]
pub(crate) fn sync_dir(dir: &Path) {
    // The rename is only durable once the directory entry is. A volume that cannot sync a
    // directory is logged; the file itself is already in place.
    let synced = fs::File::open(dir).and_then(|d| d.sync_all());
    if let Err(err) = synced {
        tracing::warn!(
            scope = "fs_atomic",
            "could not sync the folder: {:?}",
            err.kind()
        );
    }
}

#[cfg(windows)]
pub(crate) fn sync_dir(_dir: &Path) {
    // MOVEFILE_WRITE_THROUGH already waits for the move to reach disk.
}

fn run(
    target: &Path,
    bytes: &[u8],
    delays: &[Duration],
    commit: Commit,
    create_dirs: bool,
    before_commit: BeforeCommit<'_>,
) -> Result<(), WriteError> {
    let fail = |source| WriteError {
        path: target.to_path_buf(),
        source,
    };
    let dir = folder_of(target);
    if create_dirs {
        fs::create_dir_all(dir).map_err(fail)?;
    }
    with_transient_retry(delays, || {
        write_once(dir, target, bytes, commit, &mut *before_commit)
    })
    .map_err(fail)
}

fn folder_of(target: &Path) -> &Path {
    target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
}

fn default_delays() -> [Duration; 3] {
    RETRY_DELAYS_MS.map(Duration::from_millis)
}

/// [`atomic_write`] with explicit retry delays and a check right before the rename.
pub fn atomic_write_checked(
    target: &Path,
    bytes: &[u8],
    delays: &[Duration],
    before_commit: BeforeCommit<'_>,
) -> Result<(), WriteError> {
    run(target, bytes, delays, Commit::Replace, true, before_commit)
}

/// [`atomic_write_checked`] for a file that is there: its folder is never created. A folder
/// that moved or went fails the write (`NotFound`) instead of coming back at the old path.
pub fn atomic_replace_checked(
    target: &Path,
    bytes: &[u8],
    delays: &[Duration],
    before_commit: BeforeCommit<'_>,
) -> Result<(), WriteError> {
    run(target, bytes, delays, Commit::Replace, false, before_commit)
}

pub fn atomic_write_with(
    target: &Path,
    bytes: &[u8],
    delays: &[Duration],
) -> Result<(), WriteError> {
    atomic_write_checked(target, bytes, delays, &mut || Ok(()))
}

pub fn atomic_write(target: &Path, bytes: &[u8]) -> Result<(), WriteError> {
    atomic_write_with(target, bytes, &default_delays())
}

/// Writes a file that must not exist: `AlreadyExists` when one is there, at the check or
/// created by someone else meanwhile.
pub fn atomic_create_checked(
    target: &Path,
    bytes: &[u8],
    delays: &[Duration],
    before_commit: BeforeCommit<'_>,
) -> Result<(), WriteError> {
    run(target, bytes, delays, Commit::Create, true, before_commit)
}

pub fn atomic_create(target: &Path, bytes: &[u8]) -> Result<(), WriteError> {
    atomic_create_checked(target, bytes, &default_delays(), &mut || Ok(()))
}

/// [`atomic_create_checked`] for bytes read from `content` as they are written, never all in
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

/// `base`, or the first of `<name> 1<ext>`, `<name> 2<ext>`, ... that did not exist, created
/// with `bytes`. The path returned is the one this call created; two callers never get one.
pub fn create_unique(base: &Path, bytes: &[u8]) -> Result<PathBuf, WriteError> {
    let mut candidates = super::paths::unique_candidates(base);
    loop {
        let candidate = candidates.next().expect("candidates never end");
        match atomic_create(&candidate, bytes) {
            Ok(()) => return Ok(candidate),
            Err(err) if err.already_exists() => {}
            Err(err) => return Err(err),
        }
    }
}

#[cfg(all(test, unix))]
mod tests;
