use std::collections::BTreeMap;
use std::fs::{File, Metadata};
use std::io::{self, Read};
use std::os::unix::fs::MetadataExt;

use rustix::fs::{AtFlags, Dir, FileType, Mode, OFlags, openat, statat};
use sha2::{Digest, Sha256};

use super::{OPEN, changed, directory, identity, mount};

const MAX_ENTRIES: usize = 16_384;
const MAX_DEPTH: usize = 64;
const MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;

#[derive(PartialEq, Eq)]
pub(super) struct Tree {
    entries: BTreeMap<String, Entry>,
    bytes: u64,
    root_mode: u32,
    root_modified: (i64, i64),
}

#[derive(PartialEq, Eq)]
struct Entry {
    stamp: Stamp,
    body: Option<[u8; 32]>,
}

#[derive(PartialEq, Eq)]
struct Stamp {
    inode: (u64, u64),
    mode: u32,
    modified: (i64, i64),
    changed: (i64, i64),
    size: u64,
    links: u64,
}

impl Stamp {
    fn of(meta: &Metadata) -> Self {
        Self {
            inode: identity(meta),
            mode: meta.mode(),
            modified: modified(meta),
            changed: (meta.ctime(), meta.ctime_nsec()),
            size: meta.len(),
            links: meta.nlink(),
        }
    }
}

impl Tree {
    pub(super) fn read(root: &File, device: u64) -> io::Result<Self> {
        Self::scan(root, device, true)
    }

    pub(super) fn verify_stamps(&self, root: &File, device: u64) -> io::Result<()> {
        let current = Self::scan(root, device, false)?;
        let expected = self
            .entries
            .iter()
            .map(|(path, entry)| (path, &entry.stamp));
        let found = current
            .entries
            .iter()
            .map(|(path, entry)| (path, &entry.stamp));
        if self.root_mode != current.root_mode
            || self.root_modified != current.root_modified
            || !expected.eq(found)
        {
            return Err(changed());
        }
        Ok(())
    }

    pub(super) fn paths(&self) -> impl Iterator<Item = &str> {
        self.entries.keys().map(String::as_str)
    }

    /// True when `other` holds the exact same tree entries, file stamps and content hashes, and
    /// directory inodes/modes, ignoring only directory `mtime`/`ctime` bumped by writing and
    /// taking back temporary kept-note copies inside the folder.
    pub(super) fn same_ignoring_dir_times(&self, other: &Self) -> bool {
        if self.bytes != other.bytes
            || self.root_mode != other.root_mode
            || self.entries.len() != other.entries.len()
        {
            return false;
        }
        self.entries
            .iter()
            .zip(&other.entries)
            .all(|((kp, a), (op, b))| {
                if kp != op || a.body != b.body {
                    return false;
                }
                if a.body.is_some() {
                    a.stamp == b.stamp
                } else {
                    a.stamp.inode == b.stamp.inode && a.stamp.mode == b.stamp.mode
                }
            })
    }

    fn scan(root: &File, device: u64, hash_files: bool) -> io::Result<Self> {
        let meta = root.metadata()?;
        let mut tree = Self {
            entries: BTreeMap::new(),
            bytes: 0,
            root_mode: meta.mode(),
            root_modified: modified(&meta),
        };
        tree.walk(root, "", device, 0, hash_files)?;
        let after = root.metadata()?;
        if after.mode() != tree.root_mode || modified(&after) != tree.root_modified {
            return Err(changed());
        }
        Ok(tree)
    }

    fn walk(
        &mut self,
        dir: &File,
        parent: &str,
        device: u64,
        depth: usize,
        hash_files: bool,
    ) -> io::Result<()> {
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
            let file = match kind {
                FileType::Directory => directory(dir, name)?,
                FileType::RegularFile => {
                    File::from(openat(dir, name, OPEN | OFlags::NONBLOCK, Mode::empty())?)
                }
                _ => return Err(changed()),
            };
            let meta = file.metadata()?;
            if meta.ino() != listed.st_ino || mount(&file)? != device {
                return Err(changed());
            }
            let stamp = Stamp::of(&meta);
            let body = if kind == FileType::Directory {
                None
            } else {
                if !meta.is_file() || stamp.links != 1 || stamp.size > MAX_BYTES - self.bytes {
                    return Err(changed());
                }
                self.bytes += stamp.size;
                if hash_files {
                    Some(hash_file(&file, &stamp)?)
                } else {
                    None
                }
            };
            if self
                .entries
                .insert(rel.clone(), Entry { stamp, body })
                .is_some()
            {
                return Err(changed());
            }
            if kind == FileType::Directory {
                self.walk(&file, &rel, device, depth + 1, hash_files)?;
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

fn hash_file(file: &File, stamp: &Stamp) -> io::Result<[u8; 32]> {
    let mut hash = Sha256::new();
    let mut bounded = file.take(stamp.size + 1);
    let mut buf = [0; 8192];
    loop {
        let n = bounded.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    if bounded.limit() != 1 || *stamp != Stamp::of(&file.metadata()?) {
        return Err(changed());
    }
    Ok(hash.finalize().into())
}
