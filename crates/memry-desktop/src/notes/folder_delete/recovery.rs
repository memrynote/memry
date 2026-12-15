//! Filesystem half of the confirmed folder recovery move. Capture before trying the OS trash;
//! only offer recovery after a refusal and a successful recheck. The confirming caller must
//! hold the folder delete lane and record the delete before moving, then settle it as for trash.
//! It must also preserve kept-note bodies: this receipt covers disk files, not bodies held only
//! in the database. There is no permanent deletion, cross-volume copy, or purge.
//! `.memry/folder-recovery` is local-only and ignored by vault walks.

use std::collections::BTreeMap;
use std::fs::{File, Metadata};
use std::io::{self, Read};
use std::os::unix::fs::MetadataExt;
use std::path::{Component, Path, PathBuf};

use rustix::fd::AsFd;
use rustix::fs::{
    AtFlags, CWD, Dir, FileType, Mode, OFlags, RenameFlags, mkdirat, openat, renameat_with, statat,
};
use sha2::{Digest, Sha256};

use crate::locks::{Locks, Refused};
use crate::notes::error::NotesError;
use crate::notes::moves::plain_folder;
use crate::session::OpenVault;

const RECOVERY: &str = "folder-recovery";
const MAX_ENTRIES: usize = 16_384;
const MAX_DEPTH: usize = 64;
const MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;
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
    #[error(transparent)]
    Refused(#[from] NotesError),
    /// Rollback failed. Reveal the retained data; do not report a successful delete or assume
    /// the original path is empty.
    #[error("{why}; recovery move could not be rolled back ({rollback})")]
    Retained {
        path: PathBuf,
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

    /// Consume the receipt only after explicit user consent. On success, reveal the returned
    /// path. The original was renamed as one entry, never walked for removal.
    pub fn confirm(self, open: &OpenVault) -> Result<PathBuf, FolderRecoveryError> {
        self.recheck(open)?;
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
        let retained = self.root.join(".memry").join(RECOVERY).join(&id).join(name);
        renameat_with(&self.parent, name, &slot, name, RenameFlags::NOREPLACE)
            .map_err(io::Error::from)?;
        let verify = || -> Result<(), NotesError> {
            let moved = directory(&slot, name)?;
            let root = vault_root(&open.path)?;
            let parent = parent_of(&root, &self.folder)?;
            let private = directory(&root, ".memry")?;
            let recovery = directory(&private, RECOVERY)?;
            if !same(&self.source, &moved)?
                || !same(&slot, &directory(&recovery, id.as_str())?)?
                || !same(&self.parent, &parent)?
                || !matches!(
                    statat(&parent, name, AtFlags::SYMLINK_NOFOLLOW),
                    Err(rustix::io::Errno::NOENT)
                )
                || Tree::read(&moved, mount(&self.vault_root)?)? != self.tree
            {
                return Err(changed().into());
            }
            slot.sync_all()?;
            self.parent.sync_all()?;
            Ok(())
        };
        if let Err(error) = verify() {
            if let Err(rollback) =
                renameat_with(&slot, name, &self.parent, name, RenameFlags::NOREPLACE)
            {
                return Err(FolderRecoveryError::Retained {
                    path: retained,
                    why: error,
                    rollback: rollback.into(),
                });
            }
            if let Err(error) = self.parent.sync_all().and_then(|()| slot.sync_all()) {
                tracing::warn!(
                    scope = crate::notes::error::SCOPE,
                    "recovery rollback could not be synced: {error}"
                );
            }
            return Err(error.into());
        }
        Ok(retained)
    }
}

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
            .entries
            .keys()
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

#[derive(PartialEq, Eq)]
struct Tree {
    entries: BTreeMap<String, Entry>,
    bytes: u64,
    root_mode: u32,
    root_modified: (i64, i64),
}

#[derive(PartialEq, Eq)]
struct Entry {
    inode: (u64, u64),
    mode: u32,
    modified: (i64, i64),
    body: Option<([u8; 32], i64, i64)>,
}

impl Tree {
    fn read(root: &File, device: u64) -> io::Result<Self> {
        let meta = root.metadata()?;
        let mut tree = Self {
            entries: BTreeMap::new(),
            bytes: 0,
            root_mode: meta.mode(),
            root_modified: modified(&meta),
        };
        tree.walk(root, "", device, 0)?;
        let after = root.metadata()?;
        if after.mode() != tree.root_mode || modified(&after) != tree.root_modified {
            return Err(changed());
        }
        Ok(tree)
    }

    fn walk(&mut self, dir: &File, parent: &str, device: u64, depth: usize) -> io::Result<()> {
        if mount(dir)? != device || depth >= MAX_DEPTH {
            return Err(changed());
        }
        let before = dir.metadata()?;
        for child in Dir::read_from(dir)? {
            let child = child?;
            let name = child.file_name().to_str().map_err(io::Error::other)?;
            if matches!(name, "." | "..") {
                continue;
            }
            if name.eq_ignore_ascii_case(".memry")
                || name.eq_ignore_ascii_case(".git")
                || self.entries.len() >= MAX_ENTRIES
            {
                return Err(changed());
            }
            let rel = if parent.is_empty() {
                name.to_owned()
            } else {
                format!("{parent}/{name}")
            };
            let listed = statat(dir, name, AtFlags::SYMLINK_NOFOLLOW)?;
            let kind = FileType::from_raw_mode(listed.st_mode);
            let (file, body) = match kind {
                FileType::Directory => (directory(dir, name)?, None),
                FileType::RegularFile => {
                    let file =
                        File::from(openat(dir, name, OPEN | OFlags::NONBLOCK, Mode::empty())?);
                    let meta = file.metadata()?;
                    if !meta.is_file() || meta.nlink() != 1 || mount(&file)? != device {
                        return Err(changed());
                    }
                    let left = MAX_BYTES - self.bytes;
                    if meta.len() > left {
                        return Err(changed());
                    }
                    let mut hash = Sha256::new();
                    let mut bounded = (&file).take(meta.len() + 1);
                    let mut buf = [0; 8192];
                    loop {
                        let n = bounded.read(&mut buf)?;
                        if n == 0 {
                            break;
                        }
                        hash.update(&buf[..n]);
                    }
                    let after = file.metadata()?;
                    if bounded.limit() != 1
                        || modified(&meta) != modified(&after)
                        || ctime(&meta) != ctime(&after)
                    {
                        return Err(changed());
                    }
                    self.bytes += meta.len();
                    (
                        file,
                        Some((hash.finalize().into(), meta.ctime(), meta.ctime_nsec())),
                    )
                }
                _ => return Err(changed()),
            };
            let meta = file.metadata()?;
            if meta.ino() != listed.st_ino
                || self
                    .entries
                    .insert(
                        rel.clone(),
                        Entry {
                            inode: identity(&meta),
                            mode: meta.mode(),
                            modified: modified(&meta),
                            body,
                        },
                    )
                    .is_some()
            {
                return Err(changed());
            }
            if kind == FileType::Directory {
                self.walk(&file, &rel, device, depth + 1)?;
            }
        }
        if modified(&before) != modified(&dir.metadata()?) {
            return Err(changed());
        }
        Ok(())
    }
}

fn modified(meta: &Metadata) -> (i64, i64) {
    (meta.mtime(), meta.mtime_nsec())
}

fn ctime(meta: &Metadata) -> (i64, i64) {
    (meta.ctime(), meta.ctime_nsec())
}
