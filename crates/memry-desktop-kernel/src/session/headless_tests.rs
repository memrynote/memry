use super::fixture::*;
use memry_core::storage::recovery::marker_path;

fn wal(vault: &Path) -> PathBuf {
    vault.join(".memry/core/data.db-wal")
}

fn created(vault: &Path) -> PathBuf {
    let opened = open_headless(vault).expect("first open");
    assert!(matches!(opened, HeadlessOpen::Opened(_)));
    drop(opened);
    for side in ["data.db-wal", "data.db-shm"] {
        let _ = std::fs::remove_file(vault.join(".memry/core").join(side));
    }
    data_db(vault)
}

/// The app leaves a damaged `data.db` byte for byte as found until the user chooses Repair; the
/// command line's open does the same instead of migrating and writing into it.
#[test]
fn a_damaged_data_db_is_reported_and_left_as_found() {
    let f = fixture();
    let vault = f.vault("v");
    let path = created(&vault);
    let mut bytes = std::fs::read(&path).expect("read");
    bytes[..64].copy_from_slice(&[0xAB; 64]);
    std::fs::write(&path, &bytes).expect("damage");
    let before = sha(&path);

    assert!(matches!(
        open_headless(&vault).expect("decided"),
        HeadlessOpen::Damaged
    ));
    assert_eq!(sha(&path), before, "the damaged file is left as found");
    assert!(!wal(&vault).exists(), "no journal created beside it");
}

/// A recovery the app started and has not finished: the command line never runs the rescue.
#[test]
fn a_leftover_recovery_is_never_run_by_the_command_line() {
    let f = fixture();
    let vault = f.vault("v");
    let path = created(&vault);
    let parked = vault.join(".memry/core/data.db.corrupt-1");
    std::fs::rename(&path, &parked).expect("quarantine");
    std::fs::write(marker_path(&path), parked.to_string_lossy().as_bytes()).expect("marker");
    let before = sha(&parked);

    assert!(matches!(
        open_headless(&vault).expect("decided"),
        HeadlessOpen::Recovering | HeadlessOpen::Damaged
    ));
    assert_eq!(sha(&parked), before, "the quarantine is the app's");
    assert!(marker_path(&path).exists(), "the marker is the app's");
    assert!(!path.exists(), "no rescue built a new data.db");
}

/// The origin row is what keeps a rerun of the Electron import from replacing a core the command
/// line wrote into: an open that cannot record it fails, as the app's open does.
#[test]
fn an_origin_the_core_cannot_record_fails_the_open() {
    let f = fixture();
    let vault = f.vault("v");
    let path = created(&vault);
    let conn = rusqlite::Connection::open(&path).expect("core");
    conn.execute_batch(
        "DELETE FROM meta WHERE key = 'vault.origin.v1';
         CREATE TRIGGER refuse_origin BEFORE INSERT ON meta
         WHEN NEW.key = 'vault.origin.v1' BEGIN SELECT RAISE(ABORT, 'refused'); END;",
    )
    .expect("refuse the origin write");
    drop(conn);

    assert!(open_headless(&vault).is_err());
}

/// Routine headless opens skip full-database `PRAGMA quick_check(1)` (#7503) so opening a large
/// vault does not scan every page, while still letting verified opens detect deep corruption and
/// still reporting `SQLITE_CORRUPT` reactively if a query touches the damaged page.
#[test]
fn open_headless_skips_full_quick_check_and_surfaces_corruption_on_read() {
    use memry_core::api::errors::StorageError;
    use memry_core::storage::{OpenOptions, open_data_with};

    let f = fixture();
    let vault = f.vault("v");
    let path = created(&vault);

    // Seed an unqueried table with a dedicated multi-page blob payload, checkpoint into data.db,
    // and corrupt a leaf page header belonging to that payload without touching page 1.
    let marker = b"HEADLESS_CORRUPT_PAGE_MARKER_9876543210";
    let payload = marker.repeat(120);
    let page_size: usize = {
        let conn = rusqlite::Connection::open(&path).expect("open core");
        let ps: i64 = conn
            .query_row("PRAGMA page_size", [], |row| row.get(0))
            .expect("page_size");
        for i in 0..8 {
            conn.execute(
                "INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at)
                 VALUES (?1, ?2, ?3, 1)",
                rusqlite::params![format!("doc-{i}"), i, &payload],
            )
            .expect("seed blob");
        }
        conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
            .expect("checkpoint");
        usize::try_from(ps).expect("positive page size")
    };
    for side in ["data.db-wal", "data.db-shm"] {
        let _ = std::fs::remove_file(vault.join(".memry/core").join(side));
    }

    let mut bytes = std::fs::read(&path).expect("read data.db");
    let pos = bytes
        .windows(marker.len())
        .position(|w| w == marker)
        .expect("seeded payload page in data.db");
    let page_start = (pos / page_size) * page_size;
    assert!(page_start >= page_size, "target page must not be page 1");
    bytes[page_start..page_start + 16].fill(0xFF);
    std::fs::write(&path, &bytes).expect("corrupt leaf page");

    // A verified open (the desktop GUI app / Repair) still runs quick_check(1) and detects it.
    assert!(matches!(
        open_data_with(
            &path,
            OpenOptions {
                verify_integrity: true,
                ..Default::default()
            },
        ),
        Err(StorageError::Corrupt { .. })
    ));

    // Headless open skips the full-DB scan and opens without reading every page.
    let HeadlessOpen::Opened(opened) = open_headless(&vault).expect("headless open") else {
        panic!("open_headless should not run full-DB quick_check(1) over unqueried pages");
    };

    // Reading the damaged table still fails reactively with SQLITE_CORRUPT.
    let err = opened
        .db_handle()
        .read_blocking(|conn| {
            let mut stmt = conn
                .prepare("SELECT update_blob FROM yjs_updates")
                .map_err(|e| StorageError::Failed {
                    what: e.to_string(),
                })?;
            let rows = stmt
                .query_map([], |row| row.get::<_, Vec<u8>>(0))
                .map_err(|e| StorageError::Failed {
                    what: e.to_string(),
                })?;
            for row in rows {
                let _ = row.map_err(|e| StorageError::Failed {
                    what: e.to_string(),
                })?;
            }
            Ok(())
        })
        .expect_err("reading corrupt page must fail");
    assert!(err.is_corrupt(), "expected reactive SQLITE_CORRUPT: {err}");
}
