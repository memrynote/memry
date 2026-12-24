//! Readwise image scratch under the current app profile, never the vault or system temp.
//!
//! A job holds a shared lock on the profile's lease from before creation through marker-last
//! cleanup. Startup takes the exclusive lease or defers: a live job, even in another
//! process, may be using any folder here. A crash closes the lease without removing the copy.
//! Old builds' anonymous system temp directories have no ownership record and are left alone.
//! The supplied profile is the app's trusted, private data directory, with stable ownership.
//! An operator override must not point at a shared or externally mutated location.

use std::fs::{self, File, Metadata, OpenOptions, TryLockError};
use std::io;
use std::path::{Path, PathBuf};

use tempfile::Builder;

use crate::vault::fs_atomic::exclusive_rename;

const PREFIX: &str = "job-";
const RANDOM_BYTES: usize = 12;
const MARKER: &str = "memry-readwise-image-staging-v1";
const LEASE: &str = "memry-readwise-image-lease-v1";

#[derive(Debug, Clone)]
pub struct ImageStaging {
    root: PathBuf,
}

pub(super) struct ImageJob {
    dir: PathBuf,
    _lease: File,
}

impl ImageJob {
    pub(super) fn path(&self) -> &Path {
        &self.dir
    }
}

impl Drop for ImageJob {
    fn drop(&mut self) {
        // The shared lease stays locked until Drop returns, even on partial cleanup.
        if let Err(error) = remove_job(&self.dir) {
            tracing::warn!(%error, "could not remove Readwise image staging job");
        }
    }
}

impl ImageStaging {
    pub fn new(profile: &Path) -> Self {
        Self {
            root: profile.join("readwise-image-staging"),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub(super) fn start(&self) -> io::Result<ImageJob> {
        let mut builder = Builder::new();
        builder.rand_bytes(RANDOM_BYTES);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(fs::Permissions::from_mode(0o700));
        }
        if let Err(error) = fs::symlink_metadata(&self.root) {
            if error.kind() != io::ErrorKind::NotFound {
                return Err(error);
            }
            // Publish the sentinel and its directory together. Never fall back to
            // plain rename: on Unix that can replace an unrelated empty directory.
            let profile = self
                .root
                .parent()
                .expect("staging is a child of the profile");
            let pending = builder.prefix(".rw-init-").tempdir_in(profile)?;
            drop(Self::lease(pending.path(), true)?);
            match exclusive_rename(pending.path(), &self.root) {
                Ok(()) => drop(pending.keep()),
                // A concurrent winner must pass the same checks as any existing root.
                Err(_) if fs::symlink_metadata(&self.root).is_ok() => {}
                Err(error) => return Err(error),
            }
        }
        let lease = Self::lease(&self.root, false)?;
        lease.try_lock_shared()?;
        let dir = builder.prefix(PREFIX).tempdir_in(&self.root)?.keep();
        if let Err(error) = File::create_new(dir.join(MARKER)) {
            if let Err(cleanup) = fs::remove_dir(&dir) {
                tracing::warn!(%cleanup, "could not remove unmarked Readwise staging directory");
            }
            return Err(error);
        }
        Ok(ImageJob { dir, _lease: lease })
    }

    fn lease(directory: &Path, initialize: bool) -> io::Result<File> {
        let root = fs::symlink_metadata(directory)?;
        if !root.is_dir() || !plain(&root) || !private(&root) {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Readwise staging root is not a private directory",
            ));
        }
        let path = directory.join(LEASE);
        let mut options = OpenOptions::new();
        options.read(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            use windows::Win32::Storage::FileSystem::{
                FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE,
            };
            // Do not follow the final link, or allow deleting/replacing the lease while in use.
            options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0);
            options.share_mode(FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0);
        }
        let lease = options.create_new(initialize).open(&path)?;
        let meta = lease.metadata()?;
        if !meta.is_file() || !plain(&meta) || !private(&meta) || meta.len() != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Readwise staging lease is not an app-owned sentinel",
            ));
        }
        // Never unlink this sentinel: concurrent jobs must lock the same file.
        Ok(lease)
    }

    /// Removes abandoned jobs without blocking an active process or preventing Readwise use.
    /// An unexpected path or an I/O failure is left alone.
    pub fn sweep(&self) -> io::Result<usize> {
        let lease = match Self::lease(&self.root, false) {
            Ok(lease) => lease,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(0),
            Err(error) => return Err(error),
        };
        match lease.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => return Ok(0),
            Err(TryLockError::Error(error)) => return Err(error),
        }
        let mut removed = 0;
        for entry in fs::read_dir(&self.root)? {
            let result = entry.and_then(|entry| {
                let name = entry.file_name();
                let suffix = name.to_str().and_then(|name| name.strip_prefix(PREFIX));
                if !suffix.is_some_and(|s| {
                    s.len() == RANDOM_BYTES && s.bytes().all(|b| b.is_ascii_alphanumeric())
                }) {
                    return Ok(false);
                }
                remove_job(&entry.path())
            });
            match result {
                Ok(true) => removed += 1,
                Ok(false) => {}
                Err(error) => tracing::warn!(%error, "could not remove abandoned Readwise staging"),
            }
        }
        Ok(removed)
    }
}

fn remove_job(dir: &Path) -> io::Result<bool> {
    let meta = fs::symlink_metadata(dir)?;
    if !meta.is_dir() || !plain(&meta) || !private(&meta) {
        return Ok(false);
    }
    let marker = dir.join(MARKER);
    let mut images = Vec::new();
    let mut marked = false;
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let meta = fs::symlink_metadata(entry.path())?;
        if !meta.is_file() || !plain(&meta) {
            return Ok(false);
        }
        let name = entry.file_name();
        if name == MARKER && meta.len() == 0 {
            marked = true;
        } else if name.to_str().is_some_and(image_name) {
            images.push(entry.path());
        } else {
            return Ok(false);
        }
    }
    if !marked {
        return Ok(false);
    }
    // Never recurse. Files that do not match the names we wrote leave the whole job alone.
    for path in images {
        fs::remove_file(path)?;
    }
    fs::remove_file(marker)?;
    fs::remove_dir(dir)?;
    Ok(true)
}

fn image_name(name: &str) -> bool {
    let Some((stem, extension)) = name.strip_prefix("rw-").and_then(|s| s.split_once('.')) else {
        return false;
    };
    stem.len() == 16
        && stem.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        && matches!(extension, "jpg" | "png" | "webp" | "gif" | "avif")
}

fn plain(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        // Includes directory junctions as well as symlinks.
        meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 == 0
    }
    #[cfg(not(windows))]
    {
        !meta.file_type().is_symlink()
    }
}

fn private(meta: &Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // SAFETY: geteuid takes no pointers, and has no preconditions.
        meta.uid() == unsafe { libc::geteuid() } && meta.mode() & 0o077 == 0
    }
    #[cfg(not(unix))]
    {
        // On Windows this is a child of the current user's app profile, inheriting its ACL.
        let _ = meta;
        true
    }
}

#[cfg(test)]
mod tests;
