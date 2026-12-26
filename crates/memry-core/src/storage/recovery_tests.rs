//! Tests of the recovery module: resuming, marker states and their failure paths.

use super::*;
use crate::storage::open_data;
use crate::storage::test_support::temp_dir;

fn meta_value(db: &crate::storage::Db, key: &'static str) -> Option<String> {
    db.read_blocking(|conn| {
        conn.query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
            row.get(0)
        })
        .map(Some)
        .or_else(|err| match err {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(StorageError::Failed {
                what: other.to_string(),
            }),
        })
    })
    .expect("meta")
}

#[test]
fn corrupt_recovery_resumes_from_the_quarantine_after_a_failed_rebuild() {
    let dir = temp_dir("recovery-resume");
    let path = dir.path().join("data.db");
    {
        let db = open_data(&path).expect("open");
        db.call_blocking(|conn| {
            conn.execute(
                "INSERT INTO meta (key, value) VALUES ('device.id', 'dev-9')",
                [],
            )
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })
        })
        .expect("a row to keep");
    }

    // The disk fills up after the file moved.
    let full = |_: &Path| -> Result<crate::storage::Db, StorageError> {
        Err(StorageError::OutOfSpace {
            needed_bytes: 1,
            available_bytes: 0,
        })
    };
    assert!(rebuild(&path, &full).is_err());
    assert!(
        !path.exists(),
        "the database is parked, nothing stands in its place"
    );
    let parked = pending_recovery(&path)
        .expect("decidable")
        .expect("the recovery is remembered");
    assert!(parked.exists());
    // Until it finishes, a verified open does not hand out an empty database.
    let verified = crate::storage::OpenOptions {
        verify_integrity: true,
        ..Default::default()
    };
    assert!(matches!(
        crate::storage::open_data_with(&path, verified),
        Err(StorageError::Corrupt { .. })
    ));
    assert!(!path.exists(), "and it did not create one");

    // A later launch finishes the job from the parked file.
    let report = quarantine_and_rebuild(&path).expect("resume");

    assert_eq!(
        report.quarantined, parked,
        "it did not quarantine a second time"
    );
    assert_eq!(
        meta_value(&open_data(&path).expect("open"), "device.id").as_deref(),
        Some("dev-9")
    );
    assert!(
        pending_recovery(&path).expect("decidable").is_none(),
        "done: the marker is gone"
    );
}

#[test]
fn a_marker_that_cannot_be_removed_does_not_fail_a_finished_recovery() {
    let dir = temp_dir("recovery-marker-stuck");
    let path = dir.path().join("data.db");
    drop(open_data(&path).expect("open"));

    // A directory where the marker file was: `remove_file` refuses it.
    let stuck = |p: &Path| -> Result<crate::storage::Db, StorageError> {
        let marker = marker_path(p);
        std::fs::remove_file(&marker).expect("the marker exists");
        std::fs::create_dir(&marker).expect("block the marker");
        open_data_unchecked(p)
    };
    let report = rebuild(&path, &stuck).expect("the recovery itself finished");

    assert!(report.problems().is_none());
    assert!(
        open_data(&path).is_ok(),
        "a stuck marker never fails the open"
    );
}

/// A busy database cannot answer "was this salvage recorded?". Answering "no"
/// would salvage again and bring back rows the user deleted since.
#[test]
fn a_locked_database_is_an_error_not_a_pending_recovery() {
    let dir = temp_dir("recovery-locked");
    let path = dir.path().join("data.db");
    let parked = dir.path().join("data.db.corrupt-1");
    std::fs::write(&parked, b"x").expect("quarantine");
    write_marker(&path, &parked).expect("marker");
    // Rollback-mode database with the proof in it, held under an exclusive lock.
    let holder = Connection::open(&path).expect("create");
    holder
        .execute_batch(
            "CREATE TABLE recovery_log (quarantine_name TEXT PRIMARY KEY);
             INSERT INTO recovery_log VALUES ('data.db.corrupt-1');
             BEGIN EXCLUSIVE;",
        )
        .expect("lock");

    let outcome = pending_recovery(&path);

    assert!(
        matches!(&outcome, Err(StorageError::Failed { .. })),
        "{outcome:?}"
    );
    assert!(marker_path(&path).exists(), "the marker is kept");
    drop(holder);
    assert_eq!(pending_recovery(&path).expect("decidable"), None);
}

#[cfg(unix)]
#[test]
fn a_quarantine_that_cannot_be_statted_is_an_error_not_gone() {
    use std::os::unix::fs::PermissionsExt;
    let dir = temp_dir("recovery-stat");
    let path = dir.path().join("data.db");
    drop(open_data(&path).expect("live database"));
    let sealed = dir.path().join("sealed");
    std::fs::create_dir(&sealed).expect("dir");
    let parked = sealed.join("data.db.corrupt-1");
    std::fs::write(&parked, b"x").expect("quarantine");
    write_marker(&path, &parked).expect("marker");
    std::fs::set_permissions(&sealed, std::fs::Permissions::from_mode(0o000)).expect("chmod");
    let readable = std::fs::metadata(&parked).is_ok();

    let outcome = open_data(&path);

    std::fs::set_permissions(&sealed, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    if readable {
        return; // root ignores permissions
    }
    assert!(matches!(outcome, Err(StorageError::Failed { .. })));
    assert!(marker_path(&path).exists(), "the salvage is not abandoned");
}

#[test]
fn a_marker_from_a_crash_before_the_move_starts_over() {
    let dir = temp_dir("recovery-early-crash");
    let path = dir.path().join("data.db");
    drop(open_data(&path).expect("open"));
    write_marker(&path, &dir.path().join("data.db.corrupt-never-moved")).expect("marker");

    let report = quarantine_and_rebuild(&path).expect("recover");

    assert!(report.quarantined.exists());
    assert!(path.exists());
    assert!(pending_recovery(&path).expect("decidable").is_none());
}
