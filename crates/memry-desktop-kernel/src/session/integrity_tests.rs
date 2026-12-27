use std::fs::OpenOptions;
use std::io::{Read as _, Seek as _, SeekFrom, Write as _};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use memry_core::storage::clean_close::sentinel_path;
use memry_core::storage::guard::thread_quick_check_runs;

use super::super::fixture::*;
use crate::session::prompt::{Asker, RecoveryPrompt};

struct Answer(bool, AtomicUsize);

impl Asker for Answer {
    fn confirm_repair(&self, _data_db: &Path) -> bool {
        self.1.fetch_add(1, Ordering::SeqCst);
        self.0
    }
}

/// Seeds enough rows into `sync_items` so its root page is distinct from page 1,
/// closes cleanly, and returns `(page_start, page_size)`.
fn seed_multi_page_vault(f: &Fixture, vault: &Path) -> (u64, usize) {
    let opened = f.session.open(vault, OpenSource::Select).expect("open");
    put_meta(&opened, "keep", "alive");
    opened
        .vault
        .vault
        .db_handle()
        .call_blocking(|conn| {
            let filler = "payload-".repeat(80);
            for i in 0..200 {
                conn.execute(
                    "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
                     VALUES ('note', ?1, ?2, 'full', 1)",
                    rusqlite::params![format!("item-{i}"), &filler],
                )
                .map_err(|e| StorageError::Failed {
                    what: e.to_string(),
                })?;
            }
            Ok(())
        })
        .expect("seed sync_items");
    drop(opened);
    f.session.close();

    let path = data_db(vault);
    assert!(
        sentinel_path(&path).is_file(),
        "clean close must write clean-close sentinel"
    );
    let conn =
        rusqlite::Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .expect("read rootpage");
    let root: u64 = conn
        .query_row(
            "SELECT rootpage FROM sqlite_master WHERE name = 'sync_items'",
            [],
            |row| row.get::<_, i64>(0),
        )
        .expect("rootpage") as u64;
    let page_size: usize = conn
        .query_row("PRAGMA page_size", [], |row| row.get::<_, i64>(0))
        .expect("page_size") as usize;
    assert!(root > 1, "sync_items root page must not be page 1");
    ((root - 1) * page_size as u64, page_size)
}

/// Corrupts an interior page in-place, optionally restoring the exact original mtime
/// to simulate silent bit-rot with unchanged `(size, mtime, ino, dev, header)`.
fn corrupt_interior_page(path: &Path, page_start: u64, page_size: usize, preserve_mtime: bool) {
    let orig_mtime = std::fs::metadata(path)
        .expect("meta")
        .modified()
        .expect("mtime");
    let mut file = OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .expect("open in-place");
    file.seek(SeekFrom::Start(page_start)).expect("seek");
    let mut page = vec![0u8; page_size];
    file.read_exact(&mut page).expect("read page");
    page.fill(0xFF);
    file.seek(SeekFrom::Start(page_start)).expect("seek back");
    file.write_all(&page).expect("write corrupt page");
    if preserve_mtime {
        file.set_modified(orig_mtime).expect("restore mtime");
    } else {
        let later = orig_mtime + Duration::from_secs(5);
        file.set_modified(later).expect("bump mtime");
    }
    file.sync_all().expect("sync");
}

#[test]
fn clean_close_and_reopen_skips_sync_quick_check_and_invalidates_sentinel_while_open() {
    let f = fixture();
    let vault = f.vault("clean-reopen");
    f.session.set_integrity_check_delay(Duration::ZERO);

    // Seed data.db and close cleanly.
    let opened = f
        .session
        .open(&vault, OpenSource::Select)
        .expect("first open");
    drop(opened);
    f.session.close();

    let path = data_db(&vault);
    assert!(sentinel_path(&path).is_file(), "sentinel written on close");

    // Without sentinel on an existing data.db, synchronous quick_check runs once.
    std::fs::remove_file(sentinel_path(&path)).expect("drop sentinel");
    let before_unclean = thread_quick_check_runs();
    let opened = f
        .session
        .open(&vault, OpenSource::Select)
        .expect("reopen without sentinel");
    assert_eq!(thread_quick_check_runs() - before_unclean, 1);
    assert!(!opened.vault.vault.integrity_deferred());
    drop(opened);
    f.session.close();
    assert!(
        sentinel_path(&path).is_file(),
        "sentinel rewritten on clean close"
    );

    // Clean reopen: skips synchronous quick_check and removes sentinel while open.
    let before_clean = thread_quick_check_runs();
    let reopened = f
        .session
        .open(&vault, OpenSource::Select)
        .expect("clean reopen");
    assert_eq!(
        thread_quick_check_runs() - before_clean,
        0,
        "clean reopen must skip synchronous PRAGMA quick_check(1)"
    );
    assert!(
        reopened.vault.vault.integrity_deferred(),
        "deferred background check must be armed"
    );
    assert!(
        !sentinel_path(&path).exists(),
        "sentinel must be cleared upon open for write"
    );
    drop(reopened);
    f.session.close();
    assert!(
        sentinel_path(&path).is_file(),
        "sentinel rewritten after clean close"
    );
}

#[test]
fn crash_without_clean_close_or_previous_crash_flag_forces_sync_quick_check() {
    let f = fixture();
    let vault = f.vault("crash");
    let (page_start, page_size) = seed_multi_page_vault(&f, &vault);
    let path = data_db(&vault);

    // Simulate a mid-session crash: sentinel is absent, interior page is corrupt.
    std::fs::remove_file(sentinel_path(&path)).expect("simulate missing sentinel from crash");
    corrupt_interior_page(&path, page_start, page_size, true);
    let before_sha = sha(&path);

    let before_runs = thread_quick_check_runs();
    let err = f.session.open(&vault, OpenSource::Startup);
    assert!(
        matches!(err, Err(SessionError::Corrupt { .. })),
        "missing sentinel must run sync quick_check and catch corruption"
    );
    assert_eq!(thread_quick_check_runs() - before_runs, 1);
    assert_eq!(sha(&path), before_sha, "corrupt file left byte-identical");

    // Also verify app-level CrashMarker (`mark_previous_crash`) forces sync check
    // even when a clean-close sentinel exists on disk.
    let vault2 = f.vault("crash-flag");
    let _ = seed_multi_page_vault(&f, &vault2);
    assert!(sentinel_path(&data_db(&vault2)).is_file());
    f.session.mark_previous_crash();
    let before_flag = thread_quick_check_runs();
    let opened = f.session.open(&vault2, OpenSource::Startup).expect("open");
    assert_eq!(
        thread_quick_check_runs() - before_flag,
        1,
        "previous crash marker must force synchronous quick_check(1)"
    );
    assert!(!opened.vault.vault.integrity_deferred());
    drop(opened);
    f.session.close();
}

#[test]
fn external_modification_or_dirty_wal_fails_closed_to_sync_quick_check() {
    // 1. External mtime modification + interior page damage -> fails closed synchronously.
    let f = fixture();
    let vault = f.vault("external-mod");
    let (page_start, page_size) = seed_multi_page_vault(&f, &vault);
    let path = data_db(&vault);
    corrupt_interior_page(&path, page_start, page_size, false);
    let before_sha = sha(&path);

    let before_runs = thread_quick_check_runs();
    assert!(matches!(
        f.session.open(&vault, OpenSource::Select),
        Err(SessionError::Corrupt { .. })
    ));
    assert_eq!(thread_quick_check_runs() - before_runs, 1);
    assert_eq!(sha(&path), before_sha, "damaged file left untouched");

    // 2. Dirty non-empty -wal beside clean-close sentinel -> fails closed synchronously.
    let vault2 = f.vault("dirty-wal");
    let _ = seed_multi_page_vault(&f, &vault2);
    let path2 = data_db(&vault2);
    let wal2 = path2.with_file_name("data.db-wal");
    std::fs::write(&wal2, vec![0u8; 32]).expect("non-empty wal");

    let before_wal = thread_quick_check_runs();
    let opened = f.session.open(&vault2, OpenSource::Select).expect("open");
    assert_eq!(
        thread_quick_check_runs() - before_wal,
        1,
        "dirty -wal must fail closed to synchronous quick_check(1)"
    );
    assert!(!opened.vault.vault.integrity_deferred());
    drop(opened);
    f.session.close();
}

#[test]
fn silent_bit_rot_with_preserved_mtime_and_size_is_caught_in_background_and_offers_repair() {
    let f = fixture();
    let vault = f.vault("bit-rot");
    f.session.set_integrity_check_delay(Duration::ZERO);
    let (page_start, page_size) = seed_multi_page_vault(&f, &vault);
    let path = data_db(&vault);

    // Corrupt an interior page in-place while preserving exact (size, mtime, ino, dev, header).
    corrupt_interior_page(&path, page_start, page_size, true);

    let rx = f.session.subscribe();
    let before_sync = thread_quick_check_runs();
    let opened = f.session.open(&vault, OpenSource::Select).expect("open");
    assert_eq!(
        thread_quick_check_runs() - before_sync,
        0,
        "matching sentinel defers quick_check to background"
    );
    assert!(opened.vault.vault.integrity_deferred());
    drop(opened);

    // Background quick_check catches the silent bit-rot and emits DataCorruptionDetected.
    let mut detected = false;
    while let Ok(event) = rx.recv_timeout(Duration::from_secs(5)) {
        if matches!(event, SessionEvent::DataCorruptionDetected { .. }) {
            detected = true;
            break;
        }
    }
    assert!(
        detected,
        "background quick_check(1) must detect silent bit-rot and emit DataCorruptionDetected"
    );

    // Closing after background corruption detection must NOT write a clean-close sentinel.
    f.session.close();
    assert!(
        !sentinel_path(&path).exists(),
        "closing a vault with detected corruption must not stamp clean-close"
    );

    // Next open now runs synchronous quick_check and returns Corrupt, then repair salvages.
    let before_next = thread_quick_check_runs();
    assert!(matches!(
        f.session.open(&vault, OpenSource::Select),
        Err(SessionError::Corrupt { .. })
    ));
    assert_eq!(thread_quick_check_runs() - before_next, 1);

    // Now prove the mid-session repair prompt flow end-to-end when corruption surfaces while open.
    let vault2 = f.vault("bit-rot-repair");
    let (p2, ps2) = seed_multi_page_vault(&f, &vault2);
    corrupt_interior_page(&data_db(&vault2), p2, ps2, true);
    let rx2 = f.session.subscribe();
    let opened2 = f.session.open(&vault2, OpenSource::Select).expect("open");
    drop(opened2);
    let mut detected2 = false;
    while let Ok(event) = rx2.recv_timeout(Duration::from_secs(5)) {
        if matches!(event, SessionEvent::DataCorruptionDetected { .. }) {
            detected2 = true;
            break;
        }
    }
    assert!(detected2);

    let prompt = RecoveryPrompt::default();
    let asker = Answer(true, AtomicUsize::new(0));
    let repaired = prompt
        .offer_for_open_vault(&f.session, &asker)
        .expect("repair offered")
        .expect("repaired and reopened");
    assert_eq!(asker.1.load(Ordering::SeqCst), 1);
    drop(repaired);
    f.session.close();
    assert_eq!(
        meta(&vault2, "keep").as_deref(),
        Some("alive"),
        "user data survived repair"
    );
}

#[test]
fn corrupt_index_db_header_and_runtime_fts_page_rebuild_without_data_loss() {
    let f = fixture();
    let vault = f.vault("corrupt-index");
    let opened = f.session.open(&vault, OpenSource::Select).expect("open");
    put_meta(&opened, "keep", "note-data");
    opened
        .vault
        .vault
        .db_handle()
        .call_blocking(|conn| {
            let note = memry_core::domain::notes::NewNote {
                id: "n1",
                title: "Cardamom",
                folder_path: None,
                content: "",
                tags: &[],
                properties: None,
                emoji: None,
            };
            memry_core::domain::notes::create(conn, &note, "device-test", 1)
        })
        .expect("seed note");
    opened.vault.search.reindex().expect("index");
    assert_eq!(
        opened
            .vault
            .search
            .search("Cardamom".to_owned(), None, 10)
            .expect("search")
            .notes
            .len(),
        1
    );

    // 1. Runtime FTS5 corruption while open -> reindex repairs and restores search without data loss.
    let index_path = vault.join(".memry/core/index.db");
    {
        let conn = rusqlite::Connection::open(&index_path).expect("second conn");
        conn.execute_batch(
            "UPDATE fts_notes_data SET block = x'ffffffffffffffffffffffffffffffff';",
        )
        .expect("corrupt fts_notes_data");
    }
    assert!(
        opened
            .vault
            .search
            .search("Cardamom".to_owned(), None, 10)
            .is_err(),
        "corrupt FTS5 page surfaces runtime error"
    );
    opened
        .vault
        .vault
        .db_handle()
        .call_blocking(|conn| {
            let note = memry_core::domain::notes::NewNote {
                id: "n2",
                title: "Saffron",
                folder_path: None,
                content: "",
                tags: &[],
                properties: None,
                emoji: None,
            };
            memry_core::domain::notes::create(conn, &note, "device-test", 2)
        })
        .expect("add second note to trigger reindex write");
    let summary = opened
        .vault
        .search
        .reindex()
        .expect("runtime reindex repairs corrupt FTS5 table");
    assert!(summary.full);
    assert_eq!(
        opened
            .vault
            .search
            .search("Cardamom".to_owned(), None, 10)
            .expect("search after runtime repair")
            .notes
            .len(),
        1
    );
    assert_eq!(
        opened
            .vault
            .search
            .search("Saffron".to_owned(), None, 10)
            .expect("search second note after runtime repair")
            .notes
            .len(),
        1
    );
    drop(opened);
    f.session.close();

    // 2. Corrupt index.db header on disk -> next open rebuilds cleanly without touching data.db.
    std::fs::write(&index_path, b"not a sqlite index").expect("corrupt header");
    let rx = f.session.subscribe();
    let reopened = f.session.open(&vault, OpenSource::Select).expect("reopen");
    assert!(reopened.index_recovered.is_some());
    assert!(
        drain(&rx)
            .iter()
            .any(|e| matches!(e, SessionEvent::IndexRecovered { .. }))
    );
    reopened.vault.search.reindex().expect("rebuild search");
    assert_eq!(
        reopened
            .vault
            .search
            .search("Cardamom".to_owned(), None, 10)
            .expect("search after rebuild")
            .notes
            .len(),
        1
    );
    drop(reopened);
    f.session.close();
    assert_eq!(meta(&vault, "keep").as_deref(), Some("note-data"));
}
