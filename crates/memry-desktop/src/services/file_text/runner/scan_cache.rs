//! Symlink-safe fast metadata resolution and persisted per-note attachment scan caching for
//! [`super::FileTextRunner`].
//!
//! On a warm vault open, the runner compares every attachment folder and markdown note against
//! `file_text_jobs`. Calling `fs::canonicalize` per file, `read_dir` on every unchanged
//! `attachments/<noteId>/` folder, and `read_note_lossy` on every unchanged markdown note turns
//! a no-op reopen into thousands of `open`/`opendir`/`realpath` syscalls.
//!
//! Two invariants keep the fast path identical to the uncached scan:
//! - Any non-plain path, symlink/reparse point, hard-linked note, oversized note, or missing
//!   directory bypasses the fast path and falls back to `UnderRoot::resolve` / `read_note_lossy`.
//! - A cache entry is recorded only when both the attachment directory's and the note file's
//!   timestamps settled before the scan began (racy-timestamp guard), preventing stale hits
//!   from same-tick filesystem writes.

use std::collections::HashMap;
use std::fs::Metadata;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use super::{OUTSIDE_VAULT, Signature, file_signature, signature_from_metadata};
use crate::shell::file_open::{Resolution, UnderRoot, is_plain_relative, is_plain_segment};
use crate::vault::note_file::MAX_NOTE_BYTES;

/// Safety margin for nanosecond-resolution filesystems (APFS, ext4, NTFS) to avoid caching a
/// directory or file modified in the same kernel timer tick as the scan.
const RACY_MARGIN_NS_FS_MS: i128 = 50;
/// Safety margin for coarse 1–2s filesystems (HFS+, FAT32) where sub-second mtime is zero.
const RACY_MARGIN_COARSE_FS_MS: i128 = 2_000;

/// Metadata stamp for an `attachments/<noteId>/` directory. Any file creation, removal, or
/// rename inside the directory updates its mtime/ctime (or LastWriteTime on Windows).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct DirStamp {
    #[cfg(unix)]
    mtime_sec: i64,
    #[cfg(unix)]
    mtime_nsec: u32,
    #[cfg(unix)]
    ctime_sec: i64,
    #[cfg(unix)]
    ctime_nsec: u32,
    #[cfg(unix)]
    ino: u64,
    #[cfg(unix)]
    dev: u64,
    size: u64,
    #[cfg(windows)]
    write_time: u64,
    #[cfg(windows)]
    create_time: u64,
    #[cfg(windows)]
    attrs: u32,
}

/// Metadata stamp for a markdown note file on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct FileStamp {
    size: u64,
    #[cfg(unix)]
    mtime_sec: i64,
    #[cfg(unix)]
    mtime_nsec: u32,
    #[cfg(unix)]
    ctime_sec: i64,
    #[cfg(unix)]
    ctime_nsec: u32,
    #[cfg(unix)]
    ino: u64,
    #[cfg(unix)]
    dev: u64,
    #[cfg(unix)]
    mode: u32,
    #[cfg(windows)]
    write_time: u64,
    #[cfg(windows)]
    create_time: u64,
    #[cfg(windows)]
    attrs: u32,
}

impl DirStamp {
    fn from_metadata(meta: &Metadata) -> Self {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt as _;
            Self {
                mtime_sec: meta.mtime(),
                mtime_nsec: u32::try_from(meta.mtime_nsec()).unwrap_or(0),
                ctime_sec: meta.ctime(),
                ctime_nsec: u32::try_from(meta.ctime_nsec()).unwrap_or(0),
                ino: meta.ino(),
                dev: meta.dev(),
                size: meta.len(),
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt as _;
            Self {
                size: meta.file_size(),
                write_time: meta.last_write_time(),
                create_time: meta.creation_time(),
                attrs: meta.file_attributes(),
            }
        }
    }

    pub(super) fn is_settled(&self, scan_started: SystemTime) -> bool {
        #[cfg(unix)]
        {
            unix_time_settled(self.mtime_sec, self.mtime_nsec, scan_started)
                && unix_time_settled(self.ctime_sec, self.ctime_nsec, scan_started)
        }
        #[cfg(windows)]
        {
            win_time_settled(self.write_time, scan_started)
        }
    }
}

impl FileStamp {
    fn from_metadata(meta: &Metadata) -> Self {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt as _;
            Self {
                size: meta.len(),
                mtime_sec: meta.mtime(),
                mtime_nsec: u32::try_from(meta.mtime_nsec()).unwrap_or(0),
                ctime_sec: meta.ctime(),
                ctime_nsec: u32::try_from(meta.ctime_nsec()).unwrap_or(0),
                ino: meta.ino(),
                dev: meta.dev(),
                mode: meta.mode(),
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt as _;
            Self {
                size: meta.file_size(),
                write_time: meta.last_write_time(),
                create_time: meta.creation_time(),
                attrs: meta.file_attributes(),
            }
        }
    }

    pub(super) fn is_settled(&self, scan_started: SystemTime) -> bool {
        #[cfg(unix)]
        {
            unix_time_settled(self.mtime_sec, self.mtime_nsec, scan_started)
                && unix_time_settled(self.ctime_sec, self.ctime_nsec, scan_started)
        }
        #[cfg(windows)]
        {
            win_time_settled(self.write_time, scan_started)
        }
    }
}

#[cfg(unix)]
fn unix_time_settled(sec: i64, nsec: u32, scan_started: SystemTime) -> bool {
    let Ok(now) = scan_started.duration_since(UNIX_EPOCH) else {
        return false;
    };
    let margin = if nsec == 0 {
        RACY_MARGIN_COARSE_FS_MS
    } else {
        RACY_MARGIN_NS_FS_MS
    };
    let stamp_ms = i128::from(sec) * 1_000 + i128::from(nsec / 1_000_000);
    let scan_ms = i128::try_from(now.as_millis()).unwrap_or(i128::MAX);
    scan_ms - stamp_ms >= margin
}

#[cfg(windows)]
fn win_time_settled(filetime_100ns: u64, scan_started: SystemTime) -> bool {
    const WINDOWS_EPOCH_TO_UNIX_100NS: u64 = 116_444_736_000_000_000;
    let Ok(now) = scan_started.duration_since(UNIX_EPOCH) else {
        return false;
    };
    let Some(unix_100ns) = filetime_100ns.checked_sub(WINDOWS_EPOCH_TO_UNIX_100NS) else {
        return false;
    };
    let margin = if unix_100ns.is_multiple_of(10_000_000) {
        RACY_MARGIN_COARSE_FS_MS
    } else {
        RACY_MARGIN_NS_FS_MS
    };
    let stamp_ms = i128::from(unix_100ns / 10_000);
    let scan_ms = i128::try_from(now.as_millis()).unwrap_or(i128::MAX);
    scan_ms - stamp_ms >= margin
}

/// Whether `meta` (from `symlink_metadata`) is a symlink or a Windows reparse point (junction,
/// mount point). Any such entry falls back to full `UnderRoot::resolve`.
fn is_link_or_reparse(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt as _;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        meta.file_type().is_symlink()
            || (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

/// Cached attachment-reference scan outcome for one markdown note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct CachedNoteAttachments {
    pub path: String,
    pub dir: DirStamp,
    /// `None` when the attachment directory had zero indexable candidate files.
    pub note: Option<FileStamp>,
    /// Candidate filenames in `attachments/<note_id>/` embedded in the note body.
    pub matched: Vec<String>,
}

/// In-memory view of the persisted per-note attachment scan cache (`index_meta`).
#[derive(Default)]
pub(super) struct AttachmentScanCache {
    pub loaded: bool,
    pub entries: HashMap<String, CachedNoteAttachments>,
}

impl AttachmentScanCache {
    pub(super) fn load_json(&mut self, raw: Option<&str>) {
        self.loaded = true;
        self.entries = raw
            .and_then(|json| serde_json::from_str(json).ok())
            .unwrap_or_default();
    }

    pub(super) fn to_json(&self) -> Option<String> {
        serde_json::to_string(&self.entries).ok()
    }
}

/// Per-scan containment and metadata helper: canonicalizes the vault root once and caches
/// verified non-symlink directory prefixes so regular files need a single `symlink_metadata`
/// (`lstat`) syscall instead of `fs::canonicalize` + `fs::metadata`.
pub(super) struct FastResolver {
    vault_path: PathBuf,
    under: UnderRoot,
    safe_dirs: HashMap<PathBuf, bool>,
}

impl FastResolver {
    pub(super) fn new(vault_path: &Path) -> io::Result<Self> {
        Ok(Self {
            vault_path: vault_path.to_path_buf(),
            under: UnderRoot::new(vault_path)?,
            safe_dirs: HashMap::new(),
        })
    }

    /// True iff `rel_dir` is a chain of plain normal segments inside `vault_path` where every
    /// segment is a real non-symlink, non-reparse-point directory.
    pub(super) fn is_safe_dir(&mut self, rel_dir: &Path) -> bool {
        if rel_dir.as_os_str().is_empty() {
            return true;
        }
        let Some((parent, last)) = split_strict_rel(rel_dir) else {
            return false;
        };
        let clean = parent.join(last);
        if let Some(&safe) = self.safe_dirs.get(&clean) {
            return safe;
        }
        let safe = self.is_safe_dir(&parent)
            && std::fs::symlink_metadata(self.vault_path.join(&clean))
                .is_ok_and(|meta| !is_link_or_reparse(&meta) && meta.file_type().is_dir());
        self.safe_dirs.insert(clean, safe);
        safe
    }

    /// Returns `Some(DirStamp)` iff `rel_dir` is a verified direct non-symlink directory inside
    /// `vault_path`, and records it in `safe_dirs`.
    pub(super) fn dir_stamp_if_direct(&mut self, rel_dir: &Path) -> Option<DirStamp> {
        let (parent, last) = split_strict_rel(rel_dir)?;
        if !self.is_safe_dir(&parent) {
            return None;
        }
        let clean = parent.join(last);
        let meta = std::fs::symlink_metadata(self.vault_path.join(&clean)).ok()?;
        if is_link_or_reparse(&meta) || !meta.file_type().is_dir() {
            self.safe_dirs.insert(clean, false);
            return None;
        }
        self.safe_dirs.insert(clean, true);
        Some(DirStamp::from_metadata(&meta))
    }

    /// Returns `Some(FileStamp)` iff `rel` is a direct non-symlink regular file inside a safe
    /// vault directory that `read_note_lossy` would not reject for size or hard links.
    pub(super) fn note_stamp_if_direct(&mut self, rel: &str) -> Option<FileStamp> {
        let (parent, name) = split_plain_rel(rel)?;
        if !self.is_safe_dir(&parent) {
            return None;
        }
        let meta = std::fs::symlink_metadata(self.vault_path.join(&parent).join(name)).ok()?;
        if is_link_or_reparse(&meta) || !meta.file_type().is_file() || meta.len() > MAX_NOTE_BYTES {
            return None;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt as _;
            if meta.nlink() > 1 {
                return None;
            }
        }
        Some(FileStamp::from_metadata(&meta))
    }

    /// Equivalent to `resolve_vault_file` + `file_signature`, avoiding `fs::canonicalize` when
    /// every component along `rel` is a regular non-symlink entry inside the vault.
    pub(super) fn file_signature_for(&mut self, rel: &str) -> io::Result<Option<Signature>> {
        if let Some((parent, name)) = split_plain_rel(rel)
            && self.is_safe_dir(&parent)
        {
            match std::fs::symlink_metadata(self.vault_path.join(&parent).join(name)) {
                Ok(meta) if !is_link_or_reparse(&meta) && meta.file_type().is_file() => {
                    return Ok(signature_from_metadata(&meta));
                }
                Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
                _ => {}
            }
        }
        Ok(match self.under.resolve(rel)? {
            Resolution::Outside => Some(Signature {
                signature: OUTSIDE_VAULT.to_owned(),
                size: 0,
            }),
            Resolution::Inside(path) => file_signature(&path),
            Resolution::Missing => None,
        })
    }
}

/// Rejects trailing separators, `.`, `..`, roots, and non-plain segments, then returns the
/// rebuilt `(parent, leaf)` so `symlink_metadata` never receives a trailing `/` or `/.` (which
/// follows a symlink on POSIX).
fn split_strict_rel(path: &Path) -> Option<(PathBuf, &str)> {
    let raw = path.to_str()?;
    if raw.is_empty() || raw.ends_with(['/', '\\']) || raw.contains('\0') {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in raw.split(std::path::is_separator) {
        if !is_plain_segment(part) {
            return None;
        }
        parts.push(part);
    }
    let leaf = parts.pop()?;
    let mut parent = PathBuf::new();
    for seg in parts {
        parent.push(seg);
    }
    Some((parent, leaf))
}

/// Splits a strict plain vault-relative path with no `.`, `..`, or trailing separator into
/// `(parent, file_name)`.
fn split_plain_rel(rel: &str) -> Option<(PathBuf, &str)> {
    if !is_plain_relative(rel) {
        return None;
    }
    split_strict_rel(Path::new(rel))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fast_resolver_matches_resolve_vault_file_for_normal_missing_and_traversal() {
        let dir = tempfile::tempdir().unwrap();
        let vault = dir.path().join("vault");
        std::fs::create_dir_all(vault.join("attachments/n1")).unwrap();
        std::fs::write(vault.join("attachments/n1/shot.png"), b"png").unwrap();

        let mut resolver = FastResolver::new(&vault).unwrap();
        let sig = resolver
            .file_signature_for("attachments/n1/shot.png")
            .unwrap()
            .expect("present");
        assert_eq!(sig.size, 3);
        assert!(
            resolver
                .file_signature_for("attachments/n1/missing.png")
                .unwrap()
                .is_none()
        );
        let traversal = resolver
            .file_signature_for("../escape.png")
            .unwrap()
            .expect("outside");
        assert_eq!(traversal.signature, OUTSIDE_VAULT);
    }

    #[cfg(unix)]
    #[test]
    fn fast_resolver_flags_symlink_dir_and_file_outside_vault() {
        let dir = tempfile::tempdir().unwrap();
        let vault = dir.path().join("vault");
        let outside = dir.path().join("outside");
        std::fs::create_dir_all(vault.join("attachments/n2")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("leak.pdf"), b"%PDF").unwrap();
        std::os::unix::fs::symlink(&outside, vault.join("attachments/n1")).unwrap();
        std::os::unix::fs::symlink(outside.join("leak.pdf"), vault.join("attachments/n2/l.pdf"))
            .unwrap();

        let mut resolver = FastResolver::new(&vault).unwrap();
        assert_eq!(
            resolver
                .file_signature_for("attachments/n1/leak.pdf")
                .unwrap()
                .expect("outside dir")
                .signature,
            OUTSIDE_VAULT
        );
        assert_eq!(
            resolver
                .file_signature_for("attachments/n2/l.pdf")
                .unwrap()
                .expect("outside file")
                .signature,
            OUTSIDE_VAULT
        );
        assert!(
            resolver
                .dir_stamp_if_direct(Path::new("attachments/n1"))
                .is_none()
        );
        // Trailing slash or `/.` must not bypass `lstat` symlink checks on POSIX.
        assert!(!resolver.is_safe_dir(Path::new("attachments/n1/")));
        assert!(!resolver.is_safe_dir(Path::new("attachments/n1/.")));
        assert!(
            resolver
                .dir_stamp_if_direct(Path::new("attachments/n1/"))
                .is_none()
        );
        assert!(
            resolver
                .dir_stamp_if_direct(Path::new("attachments/n1/."))
                .is_none()
        );
        assert_eq!(
            resolver
                .file_signature_for("attachments/n1/./leak.pdf")
                .unwrap()
                .expect("outside dot path")
                .signature,
            OUTSIDE_VAULT
        );
    }

    #[cfg(unix)]
    #[test]
    fn note_stamp_rejects_hard_linked_note_so_read_note_lossy_handles_it() {
        let dir = tempfile::tempdir().unwrap();
        let vault = dir.path().join("vault");
        std::fs::create_dir_all(vault.join("notes")).unwrap();
        let note = vault.join("notes/a.md");
        std::fs::write(&note, b"# Note").unwrap();
        let mut resolver = FastResolver::new(&vault).unwrap();
        assert!(resolver.note_stamp_if_direct("notes/a.md").is_some());

        std::fs::hard_link(&note, dir.path().join("hard.md")).unwrap();
        assert!(resolver.note_stamp_if_direct("notes/a.md").is_none());
    }
}
