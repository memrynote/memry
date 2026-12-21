//! Filesystem half of the confirmed folder recovery move. Capture before trying the OS trash;
//! only offer recovery after a refusal and a successful recheck. This API moves disk files only.
//! It does not write a delete record, settle a delete, or preserve bodies held only in the DB.
//! Before exposing it, stage B must preserve kept bodies and durably distinguish a verified
//! move from an interrupted move. Do not use the OS-trash marker: it settles on source absence
//! alone, including a crash between rename and verification. `.memry/folder-recovery` is
//! local-only. No permanent deletion, cross-volume copy, or purge.
//! Hashing and the final metadata scan are observations, not an atomic snapshot. An open writer
//! can write after its last check, and coarse timestamps can hide an intervening write.
//! The rename retains the same inodes, including bytes written through open handles.

use std::fs::{File, Metadata};
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};

use rustix::fd::AsFd;
use rustix::fs::{
    AtFlags, CWD, FileType, Mode, OFlags, RenameFlags, fstat, mkdirat, openat, renameat_with,
    statat,
};

use crate::locks::{Locks, Refused};
use crate::notes::error::NotesError;
use crate::notes::moves::plain_folder;
use crate::session::OpenVault;

mod tree;

use self::tree::Tree;

const RECOVERY: &str = "folder-recovery";
const OPEN: OFlags = OFlags::RDONLY
    .union(OFlags::CLOEXEC)
    .union(OFlags::NOFOLLOW);

/// A one-use, in-memory receipt for exactly the tree seen before the trash attempt.
pub struct FolderRecovery {
    root: PathBuf,
    folder: String,
    vault_root: File,
    parent: File,
    source: File,
    tree: Tree,
}

#[derive(Debug, thiserror::Error)]
pub enum FolderRecoveryError {
    /// No rename took place, or rollback was synced and the original pathname was verified.
    #[error(transparent)]
    Refused(#[from] NotesError),
    /// Rollback failed but the original tree's identity was verified at this recovery pathname.
    #[error("{why}; recovery move could not be rolled back ({rollback})")]
    Retained {
        path: PathBuf,
        why: NotesError,
        rollback: io::Error,
    },
    /// An unapproved entry was observed after rename at this verified pathname. This is not the
    /// authorized tree or proof that the observed entry was the one renamed. It may be a link.
    #[error("an unapproved entry was observed after the folder rename")]
    Displaced { path: PathBuf },
    /// Neither restoration nor the expected recovery location could be verified. No path may
    /// be offered to the user as a verified location, and no delete may be settled.
    #[error("{why}; recovery location for {id} could not be verified ({rollback})")]
    Unresolved {
        id: String,
        why: NotesError,
        rollback: io::Error,
    },
}

impl From<io::Error> for FolderRecoveryError {
    fn from(error: io::Error) -> Self {
        Self::Refused(error.into())
    }
}

impl FolderRecovery {
    pub(super) fn folder(&self) -> &str {
        &self.folder
    }

    pub fn inspect(open: &OpenVault, path: &str) -> Result<Self, NotesError> {
        let folder = plain_folder(path)?;
        if folder.is_empty() || folder != path || folder.split('/').any(|s| s.starts_with('.')) {
            return Err(NotesError::InvalidFolder);
        }
        let vault_root = vault_root(&open.path)?;
        let parent = parent_of(&vault_root, &folder)?;
        let source = directory(&parent, name_of(&folder))?;
        let tree = protected_tree(open, &folder, &vault_root, &source)?;
        Ok(Self {
            root: open.path.clone(),
            folder,
            vault_root,
            parent,
            source,
            tree,
        })
    }

    /// A partial trash, an outside edit, or a replacement invalidates the offer.
    pub fn recheck(&self, open: &OpenVault) -> Result<(), NotesError> {
        if self.root != open.path {
            return Err(changed().into());
        }
        let root = vault_root(&open.path)?;
        let parent = parent_of(&root, &self.folder)?;
        let source = directory(&parent, name_of(&self.folder))?;
        if !same(&self.vault_root, &root)?
            || !same(&self.parent, &parent)?
            || !same(&self.source, &source)?
            || self.tree != protected_tree(open, &self.folder, &root, &source)?
        {
            return Err(changed().into());
        }
        Ok(())
    }

    /// Rechecks after writing and taking back temporary kept-note copies inside the folder,
    /// which bumps directory timestamps without changing any file or directory identity.
    pub(super) fn recheck_after_kept_takeback(
        &mut self,
        open: &OpenVault,
    ) -> Result<(), NotesError> {
        if self.root != open.path {
            return Err(changed().into());
        }
        let root = vault_root(&open.path)?;
        let parent = parent_of(&root, &self.folder)?;
        let source = directory(&parent, name_of(&self.folder))?;
        if !same(&self.vault_root, &root)?
            || !same(&self.parent, &parent)?
            || !same(&self.source, &source)?
        {
            return Err(changed().into());
        }
        let fresh = protected_tree(open, &self.folder, &root, &source)?;
        if !self.tree.same_ignoring_dir_times(&fresh) {
            return Err(changed().into());
        }
        self.tree = fresh;
        Ok(())
    }

    /// Consume the receipt only after explicit consent. The result is a filesystem observation,
    /// not a durable verification record or permission to settle a delete on restart.
    pub fn confirm(self, open: &OpenVault) -> Result<PathBuf, FolderRecoveryError> {
        self.recheck(open)?;
        let moved = self.stage()?;
        #[cfg(test)]
        tests::edit_before_verification(&moved);
        let checked = moved.verify_contents();
        moved.finish(checked)
    }

    fn live_root(&self) -> io::Result<File> {
        let root = vault_root(&self.root)?;
        if !same(&self.vault_root, &root)? {
            return Err(changed());
        }
        Ok(root)
    }

    fn live_parent(&self) -> io::Result<File> {
        let parent = parent_of(&self.live_root()?, &self.folder)?;
        if !same(&self.parent, &parent)? {
            return Err(changed());
        }
        Ok(parent)
    }

    fn stage(&self) -> Result<StagedMove<'_>, FolderRecoveryError> {
        self.prepare()?.rename()
    }

    fn prepare(&self) -> Result<ReadyMove<'_>, FolderRecoveryError> {
        let private = directory(&self.vault_root, ".memry")?;
        if mount(&private)? != mount(&self.vault_root)? {
            return Err(NotesError::InvalidFolder.into());
        }
        if let Err(error) = mkdirat(&private, RECOVERY, Mode::RUSR | Mode::WUSR | Mode::XUSR)
            && error != rustix::io::Errno::EXIST
        {
            return Err(io::Error::from(error).into());
        }
        let recovery = directory(&private, RECOVERY)?;
        if mount(&recovery)? != mount(&self.vault_root)? {
            return Err(NotesError::InvalidFolder.into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        mkdirat(&recovery, id.as_str(), Mode::RUSR | Mode::WUSR | Mode::XUSR)
            .map_err(io::Error::from)?;
        let slot = directory(&recovery, id.as_str())?;
        private.sync_all()?;
        recovery.sync_all()?;
        let name = name_of(&self.folder);
        let staged = StagedMove {
            receipt: self,
            slot,
            id,
            name,
        };
        let dest = staged.live_slot()?;
        let parent = self.live_parent()?;
        if !same(&self.source, &directory(&parent, name)?)? {
            return Err(changed().into());
        }
        Ok(ReadyMove {
            staged,
            parent,
            dest,
        })
    }
}

struct ReadyMove<'a> {
    staged: StagedMove<'a>,
    parent: File,
    dest: File,
}

impl<'a> ReadyMove<'a> {
    fn rename(self) -> Result<StagedMove<'a>, FolderRecoveryError> {
        let staged = self.staged;
        let name = staged.name;
        renameat_with(&self.parent, name, &self.dest, name, RenameFlags::NOREPLACE)
            .map_err(io::Error::from)?;
        let check = || -> io::Result<bool> {
            let observed = statat(&self.dest, name, AtFlags::SYMLINK_NOFOLLOW)?;
            let source = fstat(&staged.receipt.source)?;
            if FileType::from_raw_mode(observed.st_mode) == FileType::Directory
                && observed.st_dev == source.st_dev
                && observed.st_ino == source.st_ino
            {
                return Ok(true);
            }
            let live = statat(staged.live_slot()?, name, AtFlags::SYMLINK_NOFOLLOW)?;
            if same_entry(&observed, &live) {
                return Ok(false);
            }
            Err(changed())
        };
        match check() {
            Ok(true) => Ok(staged),
            Ok(false) => Err(FolderRecoveryError::Displaced {
                path: staged.path(),
            }),
            Err(error) => Err(FolderRecoveryError::Unresolved {
                id: staged.id,
                why: changed().into(),
                rollback: error,
            }),
        }
    }
}

fn same_entry(observed: &rustix::fs::Stat, live: &rustix::fs::Stat) -> bool {
    observed.st_dev == live.st_dev
        && observed.st_ino == live.st_ino
        && observed.st_mode == live.st_mode
        && observed.st_ctime == live.st_ctime
        && observed.st_ctime_nsec == live.st_ctime_nsec
}

enum Rollback {
    Restored,
    Displaced,
}

struct StagedMove<'a> {
    receipt: &'a FolderRecovery,
    slot: File,
    id: String,
    name: &'a str,
}

impl StagedMove<'_> {
    fn path(&self) -> PathBuf {
        self.receipt
            .root
            .join(".memry")
            .join(RECOVERY)
            .join(&self.id)
            .join(self.name)
    }

    fn live_slot(&self) -> io::Result<File> {
        let root = self.receipt.live_root()?;
        let private = directory(&root, ".memry")?;
        let recovery = directory(&private, RECOVERY)?;
        let slot = directory(&recovery, self.id.as_str())?;
        if !same(&self.slot, &slot)? {
            return Err(changed());
        }
        Ok(slot)
    }

    fn retained_path(&self) -> io::Result<PathBuf> {
        let slot = self.live_slot()?;
        if !same(&self.receipt.source, &directory(&slot, self.name)?)? {
            return Err(changed());
        }
        Ok(self.path())
    }

    fn verify_locations(&self) -> io::Result<PathBuf> {
        let parent = self.receipt.live_parent()?;
        if !matches!(
            statat(&parent, self.name, AtFlags::SYMLINK_NOFOLLOW),
            Err(rustix::io::Errno::NOENT)
        ) {
            return Err(changed());
        }
        self.retained_path()
    }

    fn verify_contents(&self) -> Result<(), NotesError> {
        let moved = directory(&self.slot, self.name)?;
        if !same(&self.receipt.source, &moved)?
            || Tree::read(&moved, mount(&self.receipt.vault_root)?)? != self.receipt.tree
        {
            return Err(changed().into());
        }
        self.slot.sync_all()?;
        self.receipt.parent.sync_all()?;
        Ok(())
    }

    fn finish(self, checked: Result<(), NotesError>) -> Result<PathBuf, FolderRecoveryError> {
        let why = match checked.and_then(|()| {
            let moved = directory(&self.slot, self.name)?;
            if !same(&self.receipt.source, &moved)? {
                return Err(changed().into());
            }
            self.receipt
                .tree
                .verify_stamps(&moved, mount(&self.receipt.vault_root)?)?;
            Ok(self.verify_locations()?)
        }) {
            Ok(path) => return Ok(path),
            Err(error) => error,
        };
        match self.rollback() {
            Ok(Rollback::Restored) => Err(why.into()),
            Ok(Rollback::Displaced) => Err(FolderRecoveryError::Displaced {
                path: self.receipt.root.join(&self.receipt.folder),
            }),
            Err(rollback) => Err(match self.retained_path() {
                Ok(path) => FolderRecoveryError::Retained {
                    path,
                    why,
                    rollback,
                },
                Err(_) => FolderRecoveryError::Unresolved {
                    id: self.id,
                    why,
                    rollback,
                },
            }),
        }
    }

    fn rollback(&self) -> io::Result<Rollback> {
        if !same(&self.receipt.source, &directory(&self.slot, self.name)?)? {
            return Err(changed());
        }
        let parent = self.receipt.live_parent()?;
        #[cfg(test)]
        tests::swap_before_rollback(self);
        renameat_with(
            &self.slot,
            self.name,
            &parent,
            self.name,
            RenameFlags::NOREPLACE,
        )?;
        // NOREPLACE guards the destination, not the entry taken from the slot.
        let observed = statat(&parent, self.name, AtFlags::SYMLINK_NOFOLLOW)?;
        parent.sync_all()?;
        self.slot.sync_all()?;
        let live_parent = self.receipt.live_parent()?;
        let live = statat(&live_parent, self.name, AtFlags::SYMLINK_NOFOLLOW)?;
        if !same_entry(&observed, &live) {
            return Err(changed());
        }
        let source = fstat(&self.receipt.source)?;
        if live.st_dev != source.st_dev || live.st_ino != source.st_ino {
            return Ok(Rollback::Displaced);
        }
        if !same(&self.receipt.source, &directory(&live_parent, self.name)?)? {
            return Err(changed());
        }
        Ok(Rollback::Restored)
    }
}

#[cfg(test)]
mod tests;

fn protected_tree(
    open: &OpenVault,
    folder: &str,
    root: &File,
    source: &File,
) -> Result<Tree, NotesError> {
    if !super::check(&open.path, folder)? {
        return Err(NotesError::InvalidFolder);
    }
    Locks::of(open).refuse_folder_tree(folder)?;
    let tree = Tree::read(source, mount(root)?)?;
    let excluded = open.vault.excluded();
    if excluded.covers(folder)
        || tree
            .paths()
            .any(|path| excluded.covers(&format!("{folder}/{path}")))
    {
        return Err(NotesError::Locked(Refused::Excluded));
    }
    Ok(tree)
}

fn changed() -> io::Error {
    io::Error::other("the folder changed; try moving it to the trash again")
}

fn name_of(folder: &str) -> &str {
    folder.rsplit('/').next().unwrap_or(folder)
}

fn directory(parent: impl AsFd, name: impl rustix::path::Arg) -> io::Result<File> {
    Ok(openat(parent, name, OPEN | OFlags::DIRECTORY, Mode::empty()).map(File::from)?)
}

fn vault_root(root: &Path) -> io::Result<File> {
    if !root.is_absolute() {
        return Err(changed());
    }
    let mut opened = directory(CWD, "/")?;
    for part in root.components().skip(1) {
        let Component::Normal(part) = part else {
            return Err(changed());
        };
        opened = directory(&opened, part)?;
    }
    Ok(opened)
}

fn parent_of(root: &File, folder: &str) -> io::Result<File> {
    let mut opened = root.try_clone()?;
    let device = mount(root)?;
    if let Some((parents, _)) = folder.rsplit_once('/') {
        for part in parents.split('/') {
            opened = directory(&opened, part)?;
            if mount(&opened)? != device {
                return Err(changed());
            }
        }
    }
    Ok(opened)
}

fn identity(meta: &Metadata) -> (u64, u64) {
    (meta.dev(), meta.ino())
}

fn same(a: &File, b: &File) -> io::Result<bool> {
    Ok(identity(&a.metadata()?) == identity(&b.metadata()?) && mount(a)? == mount(b)?)
}

#[cfg(target_os = "linux")]
fn mount(file: &File) -> io::Result<u64> {
    use rustix::fs::{StatxFlags, statx};
    let stat = statx(file, "", AtFlags::EMPTY_PATH, StatxFlags::MNT_ID)?;
    if stat.stx_mask & StatxFlags::MNT_ID.bits() == 0 {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "cannot identify filesystem mount",
        ));
    }
    Ok(stat.stx_mnt_id)
}

#[cfg(target_os = "macos")]
fn mount(file: &File) -> io::Result<u64> {
    Ok(file.metadata()?.dev())
}
