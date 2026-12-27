//! Fail-closed clean-close sentinel tests for `index_db::open_keeping` (#8132 contract).

use std::fs;
use std::io::{Seek as _, SeekFrom, Write as _};
use std::path::Path;

use memry_core::api::errors::StorageError;
use memry_core::storage::{clean_close, guard, index_db};

fn seed_index(path: &Path) {
    let opened = index_db::open_or_rebuild(path).expect("create index");
    opened
        .db
        .call_blocking(|conn| {
            let title = "Target ".repeat(40);
            for i in 0..300 {
                conn.execute(
                    "INSERT INTO note_links (source_id, target_id, target_title)
                     VALUES (?1, ?2, ?3)",
                    rusqlite::params![format!("s{i}"), format!("t{i}"), &title],
                )
                .map_err(|err| StorageError::Failed {
                    what: err.to_string(),
                })?;
            }
            Ok(())
        })
        .expect("seed note_links");
    drop(opened);
}

#[test]
fn open_keeping_honors_clean_close_sentinel_and_fails_closed_when_dirty_or_corrupt() {
    let dir = tempfile::Builder::new()
        .prefix("memry-open-keeping-cc-")
        .tempdir()
        .expect("tempdir");
    let path = dir.path().join("index.db");
    let sentinel = clean_close::sentinel_path(&path);
    seed_index(&path);
    assert!(
        !sentinel.exists(),
        "open_or_rebuild does not stamp sentinel"
    );

    // 1. First open_keeping without sentinel fails closed -> runs quick_check(1), then stamps on clean drop.
    let before = guard::thread_quick_check_runs();
    let first = index_db::open_keeping(&path).expect("first keeping open");
    assert_eq!(guard::thread_quick_check_runs() - before, 1);
    assert!(!first.integrity_deferred);
    assert!(!sentinel.exists(), "sentinel stays absent while open");
    drop(first);
    assert!(sentinel.exists(), "clean drop records sentinel");
    assert!(clean_close::matches(&path));

    // 2. Subsequent open_keeping matches sentinel -> invalidates before open, skips quick_check(1),
    //    and re-records sentinel on clean drop.
    let before = guard::thread_quick_check_runs();
    let second = index_db::open_keeping(&path).expect("second keeping open");
    assert_eq!(guard::thread_quick_check_runs() - before, 0);
    assert!(second.integrity_deferred);
    assert!(
        !sentinel.exists(),
        "sentinel must be invalidated before open so a crash fails closed"
    );
    drop(second);
    assert!(sentinel.exists(), "clean drop restores sentinel");
    assert!(clean_close::matches(&path));

    // 3. Active peer connection holding -shm (e.g. running desktop app) fails closed and never stamps.
    let peer = rusqlite::Connection::open(&path).expect("peer");
    let _: i64 = peer
        .query_row("SELECT COUNT(*) FROM note_links", [], |r| r.get(0))
        .expect("peer read establishes -shm");
    let before = guard::thread_quick_check_runs();
    let concurrent = index_db::open_keeping(&path).expect("concurrent keeping open");
    assert_eq!(guard::thread_quick_check_runs() - before, 1);
    assert!(!concurrent.integrity_deferred);
    drop(concurrent);
    assert!(
        !sentinel.exists(),
        "must not stamp sentinel while another process holds -shm"
    );
    drop(peer);

    // Re-establish a clean sentinel.
    drop(index_db::open_keeping(&path).expect("re-verify"));
    assert!(clean_close::matches(&path));

    // 4. External write invalidates fingerprint -> fails closed and runs quick_check(1).
    {
        let ext = rusqlite::Connection::open(&path).expect("external");
        ext.execute(
            "INSERT OR REPLACE INTO index_meta (key, value) VALUES ('ext', '1')",
            [],
        )
        .expect("external write");
    }
    assert!(!clean_close::matches(&path));
    let before = guard::thread_quick_check_runs();
    let after_ext = index_db::open_keeping(&path).expect("reopen after external write");
    assert_eq!(guard::thread_quick_check_runs() - before, 1);
    assert!(!after_ext.integrity_deferred);
    drop(after_ext);
    assert!(clean_close::matches(&path));

    // 5. Corrupt interior note_links page (not page 1) -> fails closed, runs quick_check(1),
    //    returns Err, leaves file in place (no .corrupt-*), and writes no sentinel.
    let (root, page_size): (u64, usize) = {
        let conn = rusqlite::Connection::open_with_flags(
            &path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .expect("ro");
        let root: i64 = conn
            .query_row(
                "SELECT rootpage FROM sqlite_master WHERE name = 'note_links'",
                [],
                |row| row.get(0),
            )
            .expect("rootpage");
        let ps: i64 = conn
            .query_row("PRAGMA page_size", [], |row| row.get(0))
            .expect("page_size");
        assert!(root > 1);
        (root as u64, ps as usize)
    };
    let mut file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(&path)
        .expect("rw");
    file.seek(SeekFrom::Start((root - 1) * page_size as u64))
        .expect("seek");
    file.write_all(&vec![0xFF; page_size])
        .expect("corrupt interior page");
    file.sync_all().expect("sync");
    drop(file);

    let before = guard::thread_quick_check_runs();
    let err = index_db::open_keeping(&path)
        .err()
        .expect("corrupt index must fail");
    assert_eq!(guard::thread_quick_check_runs() - before, 1);
    assert!(
        matches!(err, StorageError::Failed { ref what } if what.contains("needs a rebuild")),
        "unexpected error: {err:?}"
    );
    assert!(!sentinel.exists(), "corrupt open must leave no sentinel");
    let set_aside: Vec<String> = fs::read_dir(dir.path())
        .expect("dir")
        .filter_map(|e| e.ok()?.file_name().into_string().ok())
        .filter(|n| n.starts_with("index.db.corrupt-"))
        .collect();
    assert!(
        set_aside.is_empty(),
        "open_keeping must never set aside: {set_aside:?}"
    );
}

#[test]
fn open_keeping_fails_closed_when_sentinel_cannot_be_invalidated() {
    let dir = tempfile::Builder::new()
        .prefix("memry-open-keeping-blocked-")
        .tempdir()
        .expect("tempdir");
    let path = dir.path().join("index.db");
    let sentinel = clean_close::sentinel_path(&path);
    seed_index(&path);

    // A directory blocking the sentinel path prevents both matching and invalidation.
    fs::create_dir(&sentinel).expect("dir blocking sentinel");
    let before = guard::thread_quick_check_runs();
    let opened = index_db::open_keeping(&path).expect("open still succeeds after quick_check");
    assert_eq!(guard::thread_quick_check_runs() - before, 1);
    assert!(!opened.integrity_deferred);
    drop(opened);
}
