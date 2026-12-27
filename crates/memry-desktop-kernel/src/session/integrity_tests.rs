use std::fs::OpenOptions;
use std::io::{Read as _, Seek as _, SeekFrom, Write as _};
use std::path::{Path, PathBuf};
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

fn index_db(vault: &Path) -> PathBuf {
    vault.join(".memry/core/index.db")
}

/// Seeds enough rows into `sync_items` (data.db) and `note_links` (index.db) so
/// their root pages are distinct from page 1, closes cleanly, and returns
/// `((data_page_start, data_page_size), (index_page_start, index_page_size))`.
fn seed_multi_page_vault(f: &Fixture, vault: &Path) -> ((u64, usize), (u64, usize)) {
    let opened = f.session.open(vault, OpenSource::Select).expect("open");
    put_meta(&opened, "keep", "alive");
    let data_range = opened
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
            Ok(root_page_range_on(conn, "sync_items"))
        })
        .expect("seed sync_items");
    let index_range = opened
        .vault
        .search
        .index_handle()
        .call_blocking(|conn| {
            let title = "Target ".repeat(40);
            for i in 0..300 {
                conn.execute(
                    "INSERT INTO note_links (source_id, target_id, target_title)
                     VALUES (?1, ?2, ?3)",
                    rusqlite::params![format!("s{i}"), format!("t{i}"), &title],
                )
                .map_err(|e| StorageError::Failed {
                    what: e.to_string(),
                })?;
            }
            Ok(root_page_range_on(conn, "note_links"))
        })
        .expect("seed note_links");
    drop(opened);
    f.session.close();

    let path = data_db(vault);
    assert!(
        sentinel_path(&path).is_file(),
        "clean close must write data.db clean-close sentinel"
    );
    assert!(
        sentinel_path(&index_db(vault)).is_file(),
        "clean close must write index.db clean-close sentinel"
    );
    (data_range, index_range)
}

fn root_page_range_on(conn: &rusqlite::Connection, table: &str) -> (u64, usize) {
    let root: u64 = conn
        .query_row(
            "SELECT rootpage FROM sqlite_master WHERE name = ?1",
            [table],
            |row| row.get::<_, i64>(0),
        )
        .expect("rootpage") as u64;
    let page_size: usize = conn
        .query_row("PRAGMA page_size", [], |row| row.get::<_, i64>(0))
        .expect("page_size") as usize;
    assert!(root > 1, "{table} root page must not be page 1");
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

    let opened = f
        .session
        .open(&vault, OpenSource::Select)
        .expect("first open");
    drop(opened);
    f.session.close();

    let data_path = data_db(&vault);
    let idx_path = index_db(&vault);
    assert!(sentinel_path(&data_path).is_file());
    assert!(sentinel_path(&idx_path).is_file());

    // Without sentinels on existing DBs, synchronous quick_check runs on both.
    std::fs::remove_file(sentinel_path(&data_path)).expect("drop data sentinel");
    std::fs::remove_file(sentinel_path(&idx_path)).expect("drop index sentinel");
    let before_unclean = thread_quick_check_runs();
    let opened = f
        .session
        .open(&vault, OpenSource::Select)
        .expect("reopen without sentinels");
    assert_eq!(thread_quick_check_runs() - before_unclean, 2);
    assert!(!opened.vault.vault.integrity_deferred());
    drop(opened);
    f.session.close();
    assert!(sentinel_path(&data_path).is_file());
    assert!(sentinel_path(&idx_path).is_file());

    // Clean reopen: skips synchronous quick_check on both and clears sentinels while open.
    let before_clean = thread_quick_check_runs();
    let reopened = f
        .session
        .open(&vault, OpenSource::Select)
        .expect("clean reopen");
    assert_eq!(
        thread_quick_check_runs() - before_clean,
        0,
        "clean reopen must skip synchronous PRAGMA quick_check(1) on data.db and index.db"
    );
    assert!(reopened.vault.vault.integrity_deferred());
    assert!(!sentinel_path(&data_path).exists());
    assert!(!sentinel_path(&idx_path).exists());
    // Wait for deferred background checks to pass, then clean close re-stamps both sentinels.
    f.session.wait_for_background_integrity();
    drop(reopened);
    f.session.close();
    assert!(sentinel_path(&data_path).is_file());
    assert!(sentinel_path(&idx_path).is_file());
}

#[test]
fn closing_before_deferred_check_finishes_does_not_stamp_sentinel_and_forces_sync_check() {
    let f = fixture();
    let vault = f.vault("quick-close");
    // Long delay ensures the background check has not completed when we close.
    f.session.set_integrity_check_delay(Duration::from_secs(60));
    let _ = seed_multi_page_vault(&f, &vault);

    let before_deferred = thread_quick_check_runs();
    let opened = f
        .session
        .open(&vault, OpenSource::Select)
        .expect("deferred open");
    assert_eq!(thread_quick_check_runs() - before_deferred, 0);
    assert!(opened.vault.vault.integrity_deferred());
    drop(opened);
    // Close before the deferred background check ran: must NOT stamp fresh sentinels.
    f.session.close();
    assert!(
        !sentinel_path(&data_db(&vault)).exists(),
        "unverified session must not stamp data.db.clean-close"
    );
    assert!(
        !sentinel_path(&index_db(&vault)).exists(),
        "unverified session must not stamp index.db.clean-close"
    );

    // Next open must fail closed and run synchronous quick_check(1) on both databases.
    let before_next = thread_quick_check_runs();
    let reopened = f
        .session
        .open(&vault, OpenSource::Select)
        .expect("sync verified reopen");
    assert_eq!(thread_quick_check_runs() - before_next, 2);
    assert!(!reopened.vault.vault.integrity_deferred());
    drop(reopened);
    f.session.close();
    assert!(sentinel_path(&data_db(&vault)).is_file());
    assert!(sentinel_path(&index_db(&vault)).is_file());
}

#[test]
fn crash_without_clean_close_or_previous_crash_flag_forces_sync_quick_check() {
    let f = fixture();
    let vault = f.vault("crash");
    let ((page_start, page_size), _) = seed_multi_page_vault(&f, &vault);
    let path = data_db(&vault);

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

    // App-level CrashMarker (`mark_previous_crash`) forces sync check on both DBs,
    // and survives a transient open failure (locked DB) until a real check runs.
    let vault2 = f.vault("crash-flag");
    let _ = seed_multi_page_vault(&f, &vault2);
    let path2 = data_db(&vault2);
    assert!(sentinel_path(&path2).is_file());
    f.session.mark_previous_crash();

    // Transient open error (non-existent folder) must NOT consume previous_crash.
    let missing_dir = f.dir.path().join("does-not-exist");
    assert!(f.session.open(&missing_dir, OpenSource::Startup).is_err());

    let before_flag = thread_quick_check_runs();
    let opened = f
        .session
        .open(&vault2, OpenSource::Startup)
        .expect("open after transient failure");
    assert_eq!(
        thread_quick_check_runs() - before_flag,
        2,
        "previous crash marker must survive transient failure and force sync quick_check"
    );
    assert!(!opened.vault.vault.integrity_deferred());
    drop(opened);
    f.session.close();
}

#[test]
fn external_modification_or_dirty_wal_fails_closed_to_sync_quick_check() {
    let f = fixture();
    let vault = f.vault("external-mod");
    let ((page_start, page_size), _) = seed_multi_page_vault(&f, &vault);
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

    // Dirty non-empty -wal beside clean-close sentinel -> fails closed synchronously.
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
        "dirty data.db-wal must fail closed to synchronous quick_check(1)"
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
    let ((page_start, page_size), _) = seed_multi_page_vault(&f, &vault);
    let path = data_db(&vault);

    corrupt_interior_page(&path, page_start, page_size, true);

    let rx = f.session.subscribe();
    let before_sync = thread_quick_check_runs();
    let opened = f.session.open(&vault, OpenSource::Select).expect("open");
    assert_eq!(thread_quick_check_runs() - before_sync, 0);
    assert!(opened.vault.vault.integrity_deferred());
    drop(opened);

    let mut detected = false;
    while let Ok(event) = rx.recv_timeout(Duration::from_secs(5)) {
        if matches!(event, SessionEvent::DataCorruptionDetected { .. }) {
            detected = true;
            break;
        }
    }
    assert!(detected, "background quick_check must detect bit-rot");

    f.session.close();
    assert!(!sentinel_path(&path).exists());

    let before_next = thread_quick_check_runs();
    assert!(matches!(
        f.session.open(&vault, OpenSource::Select),
        Err(SessionError::Corrupt { .. })
    ));
    assert_eq!(thread_quick_check_runs() - before_next, 1);

    // Mid-session repair flow end-to-end when corruption surfaces while open.
    let vault2 = f.vault("bit-rot-repair");
    let ((p2, ps2), _) = seed_multi_page_vault(&f, &vault2);
    let path2 = data_db(&vault2);
    corrupt_interior_page(&path2, p2, ps2, true);
    let rx2 = f.session.subscribe();
    let opened2 = f.session.open(&vault2, OpenSource::Select).expect("open");
    drop(opened2);
    let mut detected_path = None;
    while let Ok(event) = rx2.recv_timeout(Duration::from_secs(5)) {
        if let SessionEvent::DataCorruptionDetected { path } = event {
            detected_path = Some(PathBuf::from(path));
            break;
        }
    }
    let detected_path = detected_path.expect("detected path");

    let prompt = RecoveryPrompt::default();
    let asker = Answer(true, AtomicUsize::new(0));
    let repaired = prompt
        .offer_for_open_vault_if(&f.session, &asker, Some(&detected_path))
        .expect("repair offered")
        .expect("repaired and reopened");
    assert_eq!(asker.1.load(Ordering::SeqCst), 1);
    drop(repaired);
    f.session.close();
    assert_eq!(meta(&vault2, "keep").as_deref(), Some("alive"));
}

#[test]
fn stale_corruption_event_for_previous_vault_is_ignored_after_vault_switch() {
    let f = fixture();
    let vault_a = f.vault("vault-a");
    let vault_b = f.vault("vault-b");
    let _ = seed_multi_page_vault(&f, &vault_a);
    let _ = seed_multi_page_vault(&f, &vault_b);

    let opened_b = f
        .session
        .open(&vault_b, OpenSource::Select)
        .expect("open vault b");
    drop(opened_b);

    let prompt = RecoveryPrompt::default();
    let asker = Answer(true, AtomicUsize::new(0));
    // Stale corruption event naming vault A while vault B is open must be ignored.
    assert!(
        prompt
            .offer_for_open_vault_if(&f.session, &asker, Some(&data_db(&vault_a)))
            .is_none()
    );
    assert_eq!(asker.1.load(Ordering::SeqCst), 0);
    assert_eq!(
        f.session.status().path.as_deref(),
        Some(&*vault_b.to_string_lossy())
    );
    f.session.close();
}

#[test]
fn interior_index_db_corruption_after_crash_or_silent_bit_rot_heals_without_touching_data_db() {
    let f = fixture();
    f.session.set_integrity_check_delay(Duration::ZERO);

    // 1. After crash (no index.db.clean-close), non-FTS5 interior corruption in note_links
    //    is caught synchronously at open and rebuilt without touching data.db.
    let vault1 = f.vault("index-crash-interior");
    let (_, (idx_start, idx_ps)) = seed_multi_page_vault(&f, &vault1);
    let idx1 = index_db(&vault1);
    std::fs::remove_file(sentinel_path(&idx1)).expect("simulate crash missing sentinel");
    corrupt_interior_page(&idx1, idx_start, idx_ps, true);

    let rx1 = f.session.subscribe();
    let opened1 = f.session.open(&vault1, OpenSource::Select).expect("reopen");
    assert!(opened1.index_recovered.is_some());
    let events1 = drain(&rx1);
    assert!(
        events1
            .iter()
            .any(|e| matches!(e, SessionEvent::IndexRecovered { .. }))
    );
    assert!(
        !events1
            .iter()
            .any(|e| matches!(e, SessionEvent::DataCorruptionDetected { .. })),
        "index.db corruption must never misroute to data.db repair"
    );
    drop(opened1);
    f.session.close();
    assert_eq!(meta(&vault1, "keep").as_deref(), Some("alive"));

    // 2. Silent bit-rot inside index.db with preserved mtime/size: caught by background check,
    //    blocks index.db.clean-close on close, never emits DataCorruptionDetected, and rebuilds
    //    cleanly on the next open without touching data.db.
    let vault2 = f.vault("index-bit-rot");
    let (_, (idx_start2, idx_ps2)) = seed_multi_page_vault(&f, &vault2);
    let idx2 = index_db(&vault2);
    corrupt_interior_page(&idx2, idx_start2, idx_ps2, true);

    let rx2 = f.session.subscribe();
    let opened2 = f.session.open(&vault2, OpenSource::Select).expect("open");
    f.session.wait_for_background_integrity();
    drop(opened2);
    f.session.close();
    assert!(
        !sentinel_path(&idx2).exists(),
        "background index.db corruption must prevent stamping index.db.clean-close"
    );
    assert!(
        !drain(&rx2)
            .iter()
            .any(|e| matches!(e, SessionEvent::DataCorruptionDetected { .. })),
        "index.db bit-rot must never trigger data.db repair prompt"
    );

    let reopened2 = f
        .session
        .open(&vault2, OpenSource::Select)
        .expect("reopen rebuilds index");
    assert!(reopened2.index_recovered.is_some());
    drop(reopened2);
    f.session.close();
    assert_eq!(meta(&vault2, "keep").as_deref(), Some("alive"));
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
    let index_path = index_db(&vault);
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
