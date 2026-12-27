//! Clean-close integrity sentinel for SQLite databases (`data.db` and `index.db`).
//!
//! On a clean vault close (all SQLite handles closed, WAL checkpointed and
//! absent/empty, `-shm` absent, integrity verified, no corruption observed during
//! the session), the shell records the database's on-disk identity in
//! `<db>.clean-close`: file size, modification time (with sub-second precision),
//! Unix `(dev, ino)`, and the SQLite header's `change_counter` and `user_version`.
//!
//! Before opening a database for writing, the opener deletes this sentinel first.
//! If an existing sentinel cannot be removed, the opener fails closed and runs
//! synchronous `PRAGMA quick_check(1)`. Consequently:
//! - Any crash (`SIGKILL`, panic, power loss) leaves no sentinel -> fail closed.
//! - Any external edit, copy, restore, leftover `-wal` bytes, or live `-shm`
//!   mismatches the sentinel -> fail closed.
//! - Only when the sentinel exists, matches every field, and is successfully
//!   invalidated may a verified open defer `PRAGMA quick_check(1)` to a post-open
//!   background check.

use std::fs::{self, File};
use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

const FORMAT_VERSION: u32 = 1;
const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";
const HEADER_LEN: usize = 100;
const NANOS_PER_SEC: u32 = 1_000_000_000;

/// On-disk fingerprint of a cleanly closed, checkpointed SQLite database.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct CleanCloseSentinel {
    format_version: u32,
    len: u64,
    mtime_secs: i64,
    mtime_nanos: u32,
    #[cfg(unix)]
    dev: u64,
    #[cfg(unix)]
    ino: u64,
    change_counter: u32,
    user_version: u32,
}

/// Path of the clean-close sentinel beside `path` (`<db>.clean-close`).
pub fn sentinel_path(path: &Path) -> PathBuf {
    PathBuf::from(format!("{}.clean-close", path.display()))
}

fn wal_path(path: &Path) -> PathBuf {
    PathBuf::from(format!("{}-wal", path.display()))
}

fn shm_path(path: &Path) -> PathBuf {
    PathBuf::from(format!("{}-shm", path.display()))
}

/// True only when `<path>-wal` is absent or empty (0 bytes) AND `<path>-shm` is absent.
fn sidecars_are_clean(path: &Path) -> bool {
    let wal_clean = match fs::metadata(wal_path(path)) {
        Ok(meta) => meta.len() == 0,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => true,
        Err(_) => false,
    };
    if !wal_clean {
        return false;
    }
    match fs::metadata(shm_path(path)) {
        Ok(_) => false,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => true,
        Err(_) => false,
    }
}

/// Euclidean floor `(secs, nanos)` where `time = UNIX_EPOCH + secs + nanos`
/// and `0 <= nanos < 1_000_000_000` for both post-epoch and pre-epoch timestamps.
fn mtime_parts(time: SystemTime) -> (i64, u32) {
    match time.duration_since(UNIX_EPOCH) {
        Ok(dur) => (
            i64::try_from(dur.as_secs()).unwrap_or(i64::MAX),
            dur.subsec_nanos(),
        ),
        Err(err) => {
            let dur = err.duration();
            let secs = i64::try_from(dur.as_secs()).unwrap_or(i64::MAX);
            let nanos = dur.subsec_nanos();
            if nanos == 0 {
                (-secs, 0)
            } else {
                (-secs - 1, NANOS_PER_SEC - nanos)
            }
        }
    }
}

/// Parses the SQLite page size field at bytes 16..18. Returns `None` if invalid.
pub(crate) fn parse_sqlite_page_size(header: &[u8; HEADER_LEN]) -> Option<u64> {
    let raw = u16::from_be_bytes([header[16], header[17]]);
    let size = if raw == 1 { 65_536 } else { u64::from(raw) };
    (size >= 512 && size.is_power_of_two()).then_some(size)
}

/// Checks whether a 100-byte SQLite header claims more pages than `file_len` holds.
pub(crate) fn header_claims_more_than_file(header: &[u8; HEADER_LEN], file_len: u64) -> bool {
    if &header[0..16] != SQLITE_MAGIC {
        return true;
    }
    let Some(page_size) = parse_sqlite_page_size(header) else {
        return true;
    };
    let change_counter = u32::from_be_bytes([header[24], header[25], header[26], header[27]]);
    let db_size_pages = u32::from_be_bytes([header[28], header[29], header[30], header[31]]);
    let version_valid_for = u32::from_be_bytes([header[92], header[93], header[94], header[95]]);
    if db_size_pages > 0 && change_counter == version_valid_for {
        let required = u64::from(db_size_pages).saturating_mul(page_size);
        if file_len < required {
            return true;
        }
    }
    false
}

fn snapshot_file(path: &Path) -> Option<CleanCloseSentinel> {
    if !sidecars_are_clean(path) {
        return None;
    }
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() < HEADER_LEN as u64 {
        return None;
    }
    let mut header = [0u8; HEADER_LEN];
    File::open(path).ok()?.read_exact(&mut header).ok()?;
    if header_claims_more_than_file(&header, meta.len()) {
        return None;
    }
    let (mtime_secs, mtime_nanos) = mtime_parts(meta.modified().ok()?);
    let change_counter = u32::from_be_bytes([header[24], header[25], header[26], header[27]]);
    let user_version = u32::from_be_bytes([header[60], header[61], header[62], header[63]]);
    #[cfg(unix)]
    let (dev, ino) = {
        use std::os::unix::fs::MetadataExt as _;
        (meta.dev(), meta.ino())
    };
    Some(CleanCloseSentinel {
        format_version: FORMAT_VERSION,
        len: meta.len(),
        mtime_secs,
        mtime_nanos,
        #[cfg(unix)]
        dev,
        #[cfg(unix)]
        ino,
        change_counter,
        user_version,
    })
}

/// Records a clean-close sentinel for `path` after all SQLite handles have closed.
///
/// Returns `Ok(true)` when recorded, `Ok(false)` (and removes any stale sentinel)
/// when `path` is missing, invalid, or still has `-wal` bytes or a live `-shm`.
pub fn record(path: &Path) -> std::io::Result<bool> {
    let Some(snapshot) = snapshot_file(path) else {
        let _ = invalidate(path);
        return Ok(false);
    };
    let bytes = serde_json::to_vec(&snapshot).map_err(std::io::Error::other)?;
    let target = sentinel_path(path);
    let tmp = PathBuf::from(format!("{}.tmp-{}", target.display(), std::process::id()));
    fs::write(&tmp, &bytes)?;
    if let Err(err) = fs::rename(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(true)
}

/// Removes any clean-close sentinel for `path`. Returns `Ok(())` when removed or
/// already absent; returns `Err` if an existing sentinel could not be removed so
/// callers fail closed and do not defer `PRAGMA quick_check(1)`.
pub fn invalidate(path: &Path) -> std::io::Result<()> {
    let target = sentinel_path(path);
    match fs::remove_file(&target) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => {
            eprintln!(
                "memry storage: could not remove {}: {err}",
                target.display()
            );
            Err(err)
        }
    }
}

/// Returns `true` only when a valid clean-close sentinel exists and matches every
/// fingerprint field of `path` with no uncheckpointed `-wal` bytes and no `-shm`.
pub fn matches(path: &Path) -> bool {
    let Ok(bytes) = fs::read(sentinel_path(path)) else {
        return false;
    };
    let Ok(stored) = serde_json::from_slice::<CleanCloseSentinel>(&bytes) else {
        return false;
    };
    if stored.format_version != FORMAT_VERSION {
        return false;
    }
    snapshot_file(path).is_some_and(|current| current == stored)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::storage::open_data;
    use crate::storage::test_support::temp_dir;

    #[test]
    fn record_matches_then_invalidate_fails_closed() {
        let dir = temp_dir("clean-close-roundtrip");
        let path = dir.path().join("data.db");
        drop(open_data(&path).expect("create"));

        assert!(!matches(&path), "no sentinel yet");
        assert!(record(&path).expect("record"));
        assert!(matches(&path), "sentinel matches cleanly closed db");

        invalidate(&path).expect("invalidate");
        assert!(!matches(&path), "invalidated sentinel fails closed");
    }

    #[test]
    fn dirty_wal_or_live_shm_refuses_record_and_breaks_match() {
        let dir = temp_dir("clean-close-wal");
        let path = dir.path().join("data.db");
        drop(open_data(&path).expect("create"));
        assert!(record(&path).expect("record"));
        assert!(matches(&path));

        fs::write(wal_path(&path), b"dirty wal frame").expect("dirty wal");
        assert!(!matches(&path), "non-empty wal must fail closed");
        assert!(
            !record(&path).expect("record with dirty wal"),
            "record must refuse while wal is non-empty"
        );
        assert!(!sentinel_path(&path).exists());

        fs::remove_file(wal_path(&path)).expect("clear wal");
        assert!(record(&path).expect("record after wal cleared"));
        assert!(matches(&path));

        fs::write(shm_path(&path), b"shm").expect("live shm");
        assert!(!matches(&path), "existing -shm must fail closed");
        assert!(
            !record(&path).expect("record with -shm"),
            "record must refuse while -shm exists"
        );
        assert!(!sentinel_path(&path).exists());
    }

    #[test]
    fn external_size_or_mtime_change_breaks_match() {
        let dir = temp_dir("clean-close-external");
        let path = dir.path().join("data.db");
        drop(open_data(&path).expect("create"));
        assert!(record(&path).expect("record"));
        assert!(matches(&path));

        let conn = rusqlite::Connection::open(&path).expect("external open");
        conn.execute("INSERT INTO meta (key, value) VALUES ('external', '1')", [])
            .expect("external write");
        drop(conn);

        assert!(!matches(&path), "external write must fail closed");
    }

    #[cfg(unix)]
    #[test]
    fn replaced_inode_breaks_match_even_with_identical_bytes() {
        let dir = temp_dir("clean-close-inode");
        let path = dir.path().join("data.db");
        drop(open_data(&path).expect("create"));
        assert!(record(&path).expect("record"));
        assert!(matches(&path));

        let copy = dir.path().join("data.db.copy");
        fs::copy(&path, &copy).expect("copy");
        fs::rename(&copy, &path).expect("replace inode");

        assert!(!matches(&path), "replaced file inode must fail closed");
    }

    #[test]
    fn unknown_sentinel_fields_are_rejected_and_pre_epoch_mtimes_are_unambiguous() {
        let dir = temp_dir("clean-close-strict");
        let path = dir.path().join("data.db");
        drop(open_data(&path).expect("create"));
        assert!(record(&path).expect("record"));

        let mut map: serde_json::Map<String, serde_json::Value> =
            serde_json::from_slice(&fs::read(sentinel_path(&path)).expect("read")).expect("json");
        map.insert("extra_platform_field".into(), serde_json::json!(123));
        fs::write(
            sentinel_path(&path),
            serde_json::to_vec(&map).expect("serialize"),
        )
        .expect("write");
        assert!(
            !matches(&path),
            "unknown fields must fail closed under deny_unknown_fields"
        );

        // Pre-epoch -0.5s must not collide with post-epoch +0.5s.
        let before = UNIX_EPOCH - Duration::from_millis(500);
        let after = UNIX_EPOCH + Duration::from_millis(500);
        assert_eq!(mtime_parts(before), (-1, 500_000_000));
        assert_eq!(mtime_parts(after), (0, 500_000_000));
        assert_ne!(mtime_parts(before), mtime_parts(after));
        assert_eq!(mtime_parts(UNIX_EPOCH - Duration::from_secs(1)), (-1, 0));
        assert_eq!(mtime_parts(UNIX_EPOCH), (0, 0));
    }

    #[test]
    fn invalidate_returns_err_when_sentinel_cannot_be_removed() {
        let dir = temp_dir("clean-close-invalidate-err");
        let path = dir.path().join("data.db");
        let sentinel = sentinel_path(&path);
        // A directory at the sentinel path makes `remove_file` fail.
        fs::create_dir(&sentinel).expect("dir blocking sentinel");
        assert!(invalidate(&path).is_err());
    }
}
