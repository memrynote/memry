use memry_core::storage::recovery::{marker_path, quarantine_and_rebuild};
use memry_core::storage::recovery_prune::prune_settled;

use super::fixture::*;
use crate::vault::notices::VaultNotices;

#[test]
fn corrupt_data_db_is_reported_untouched_then_repaired_on_request() {
    let f = fixture();
    let vault = f.vault("v");
    let opened = f.session.open(&vault, OpenSource::Select).expect("open");
    put_meta(&opened, "keep", "me");
    drop(opened);
    f.session.close();
    let path = data_db(&vault);
    let mut bytes = std::fs::read(&path).expect("read");
    bytes[..64].copy_from_slice(&[0xAB; 64]);
    std::fs::write(&path, &bytes).expect("damage");
    let before = sha(&path);

    assert!(matches!(
        f.session.open(&vault, OpenSource::Select),
        Err(SessionError::Corrupt { .. })
    ));
    assert_eq!(
        sha(&path),
        before,
        "a damaged database is left byte for byte as found"
    );
    assert!(!f.session.status().is_open);
    assert_eq!(
        f.session.registry().current().as_deref(),
        Some(&*vault.to_string_lossy()),
        "a damaged vault stays registered for the recovery prompt"
    );

    let outcome = f.session.repair(&vault).expect("repair");
    let RepairOutcome::Rebuilt(report) = outcome else {
        panic!("expected a rebuild")
    };
    assert_eq!(sha(&report.quarantined), before, "the damaged file is kept");
    f.session
        .open(&vault, OpenSource::Select)
        .expect("reopens after repair");
    // A second repair finds nothing wrong and moves nothing.
    f.session.close();
    assert!(matches!(
        f.session.repair(&vault).expect("again"),
        RepairOutcome::NotCorrupt
    ));
}

fn seeded_vault(f: &Fixture) -> (PathBuf, String) {
    let vault = f.vault("v");
    let opened = f.session.open(&vault, OpenSource::Select).expect("open");
    put_meta(&opened, "live", "row");
    put_meta(&opened, "device.id", "original-device");
    let id = opened.vault.vault_id.clone();
    drop(opened);
    f.session.close();
    (vault, id)
}

fn assert_no_quarantine(vault: &Path) {
    assert!(
        std::fs::read_dir(vault.join(".memry/core"))
            .expect("dir")
            .all(|e| {
                !e.expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .contains("corrupt")
            })
    );
}

type LogRow = (String, i64, i64, i64, String);

fn recovery_log(path: &Path) -> Vec<LogRow> {
    let db =
        rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .expect("read live database");
    db.prepare(
        "SELECT quarantine_name, completed_at, rows_copied, rows_rejected, detail
         FROM recovery_log ORDER BY quarantine_name",
    )
    .expect("prepare")
    .query_map([], |row| {
        Ok((
            row.get(0)?,
            row.get(1)?,
            row.get(2)?,
            row.get(3)?,
            row.get(4)?,
        ))
    })
    .expect("read log")
    .collect::<Result<_, _>>()
    .expect("log rows")
}

const MISSING_QUARANTINE: &str =
    "Quarantine data.db.corrupt-1 is missing and has no matching recovery record.";

fn reopen_live(f: &Fixture, vault: &Path, id: &str, log: &[LogRow]) -> Vec<String> {
    let rx = f.session.subscribe();
    let opened = f.session.open(vault, OpenSource::Select).expect("live db");
    assert_eq!(opened.vault.vault_id, id);
    let path = data_db(vault);
    assert!(!marker_path(&path).try_exists().expect("stat marker"));
    drop(opened);
    let events = drain(&rx);
    f.session.close();
    assert!(path.is_file());
    assert_eq!(recovery_log(&path), log);
    assert_eq!(meta(vault, "live").as_deref(), Some("row"));
    assert_eq!(meta(vault, "device.id").as_deref(), Some("original-device"));
    assert_no_quarantine(vault);

    events
        .into_iter()
        .filter_map(|event| match event {
            SessionEvent::Error { message, .. } => Some(message),
            SessionEvent::StatusChanged(status) => status.error,
            _ => None,
        })
        .collect()
}

fn assert_warns_once(f: &Fixture, vault: &Path, id: &str, log: &[LogRow]) {
    let notices = reopen_live(f, vault, id, log);
    assert_eq!(notices, [MISSING_QUARANTINE]);
    let next = reopen_live(f, vault, id, log);
    assert!(next.is_empty(), "unexpected second-open notices: {next:?}");
}

#[test]
fn missing_quarantine_warns_once_without_resalvaging_or_moving_the_live_db() {
    let f = fixture();
    let (vault, id) = seeded_vault(&f);
    let path = data_db(&vault);
    let gone = path.with_file_name("data.db.corrupt-1");
    std::fs::write(marker_path(&path), gone.display().to_string()).expect("marker");

    assert_warns_once(&f, &vault, &id, &[]);
}

#[test]
fn missing_quarantine_without_a_live_db_refuses_every_open() {
    assert_selection_refused(LiveDb::Missing);
}

#[test]
fn missing_quarantine_with_a_zero_byte_live_db_refuses_every_open() {
    assert_selection_refused(LiveDb::Empty);
}

enum LiveDb {
    Missing,
    Empty,
}

fn assert_selection_refused(live: LiveDb) {
    struct NoRepair;
    impl prompt::Asker for NoRepair {
        fn confirm_repair(&self, _: &Path) -> bool {
            panic!("a missing or empty database must not trigger a repair offer")
        }
    }

    let f = fixture();
    let (vault, id) = seeded_vault(&f);
    let path = data_db(&vault);
    let marker = marker_path(&path);
    let gone = path.with_file_name("data.db.corrupt-1");
    std::fs::write(&marker, gone.display().to_string()).expect("marker");
    let registered_uuid = || {
        f.session
            .registry()
            .get(&vault.to_string_lossy())
            .expect("registered vault")
            .vault_uuid
    };
    assert_eq!(registered_uuid().as_deref(), Some(id.as_str()));
    let reason = match live {
        LiveDb::Missing => {
            std::fs::remove_file(&path).expect("lose the only database");
            "also missing"
        }
        LiveDb::Empty => {
            std::fs::OpenOptions::new()
                .write(true)
                .truncate(true)
                .open(&path)
                .expect("truncate existing data.db");
            "empty"
        }
    };

    for _ in 0..2 {
        let rx = f.session.subscribe();
        let prompt = prompt::RecoveryPrompt::default();
        let result =
            response::open_response(prompt.open_with_offer(&f.session, &NoRepair, &vault, || {
                f.session.replace(&vault, OpenSource::Select)
            }));
        match live {
            LiveDb::Missing => assert!(
                !path.try_exists().expect("stat"),
                "created an empty data.db"
            ),
            LiveDb::Empty => assert_eq!(
                std::fs::metadata(&path).expect("keep data.db").len(),
                0,
                "migrated a zero-byte data.db"
            ),
        }
        assert!(!result.success && !f.session.status().is_open);
        assert_eq!(
            result.error,
            Some(format!(
                "storage failure: {MISSING_QUARANTINE} Cannot open the vault because data.db is {reason}."
            ))
        );
        assert!(
            !drain(&rx)
                .iter()
                .any(|e| matches!(e, SessionEvent::Opened { .. }))
        );
        assert_eq!(
            std::fs::read_to_string(&marker).expect("keep marker"),
            gone.to_string_lossy()
        );
        assert_no_quarantine(&vault);
        assert_eq!(registered_uuid().as_deref(), Some(id.as_str()));
    }
}

fn complete_and_prune(path: &Path) -> PathBuf {
    let gone = quarantine_and_rebuild(path).expect("recover").quarantined;
    assert_eq!(prune_settled(path, 0).expect("prune"), 1);
    assert!(!gone.try_exists().expect("stat"));
    gone
}

#[test]
fn missing_quarantine_with_a_matching_log_is_quiet() {
    let f = fixture();
    let (vault, id) = seeded_vault(&f);
    let path = data_db(&vault);
    let gone = complete_and_prune(&path);
    let log = recovery_log(&path);
    assert_eq!(log.len(), 1);
    assert_eq!(log[0].0, gone.file_name().expect("name").to_string_lossy());
    let marker = marker_path(&path);
    std::fs::write(&marker, gone.display().to_string()).expect("leftover marker");

    for _ in 0..2 {
        assert!(reopen_live(&f, &vault, &id, &log).is_empty());
    }
}

#[test]
fn missing_quarantine_with_an_unrelated_log_still_warns() {
    let f = fixture();
    let (vault, id) = seeded_vault(&f);
    let path = data_db(&vault);
    let recorded = complete_and_prune(&path);
    let log = recovery_log(&path);
    assert_eq!(log.len(), 1);
    assert_eq!(
        log[0].0,
        recorded.file_name().expect("name").to_string_lossy()
    );
    let other = path.with_file_name("data.db.corrupt-1");
    assert_ne!(recorded, other);
    std::fs::write(marker_path(&path), other.display().to_string()).expect("unrelated marker");

    assert_warns_once(&f, &vault, &id, &log);
}

#[test]
fn missing_quarantine_reaches_a_late_startup_notice_reader() {
    for (recorded, matching) in [(false, false), (true, false), (true, true)] {
        let f = fixture();
        let (vault, _) = seeded_vault(&f);
        let path = data_db(&vault);
        let recovered = recorded.then(|| complete_and_prune(&path));
        let gone = if matching {
            recovered.expect("matching quarantine")
        } else {
            path.with_file_name("data.db.corrupt-1")
        };
        std::fs::write(marker_path(&path), gone.display().to_string()).expect("marker");
        let board = VaultNotices::new();
        board.register(&f.session);
        for attempt in 0..2 {
            let events = f.session.subscribe();
            assert!(matches!(
                f.session
                    .open_startup(&crate::launch_env::LaunchEnv::default()),
                StartupOutcome::Opened(_)
            ));
            let _listener = board.subscribe();
            let notices = serde_json::to_value(board.read().notices).expect("wire notices");
            let expected = if attempt == 0 && !matching {
                serde_json::json!([{"kind": "missingQuarantine", "name": "data.db.corrupt-1"}])
            } else {
                serde_json::json!([])
            };
            assert_eq!(
                notices, expected,
                "recorded={recorded}, matching={matching}, attempt={attempt}"
            );
            let errors: Vec<_> = drain(&events)
                .into_iter()
                .filter_map(|event| match event {
                    SessionEvent::Error { message, on_board } => Some((message, on_board)),
                    _ => None,
                })
                .collect();
            if attempt == 0 && !matching {
                assert_eq!(errors, [(MISSING_QUARANTINE.to_owned(), true)]);
            } else {
                assert!(errors.is_empty());
            }
            f.session.close();
            assert!(board.read().notices.is_empty());
        }
    }
}

#[test]
fn missing_quarantine_survives_an_open_that_fails_after_storage() {
    let f = fixture();
    let (vault, id) = seeded_vault(&f);
    let path = data_db(&vault);
    let marker = marker_path(&path);
    let gone = path.with_file_name("data.db.corrupt-1");
    std::fs::write(&marker, gone.display().to_string()).expect("marker");
    let set_id = |value: &str| {
        let db = rusqlite::Connection::open(&path).expect("live database");
        assert_eq!(
            db.execute("UPDATE meta SET value = ?1 WHERE key = 'vault.id'", [value])
                .expect("change id"),
            1
        );
    };
    set_id("invalid");
    assert!(matches!(
        f.session.open(&vault, OpenSource::Startup),
        Err(SessionError::Storage(StorageError::Failed { what })) if what.contains("vault.id")
    ));
    assert_eq!(
        std::fs::read_to_string(marker).expect("keep marker"),
        gone.to_string_lossy()
    );
    set_id(&id);
    assert_warns_once(&f, &vault, &id, &[]);
}

#[test]
fn corrupt_pruning_keeps_the_newest_settled_quarantines() {
    let f = fixture();
    let vault = f.vault("v");
    f.session.open(&vault, OpenSource::Select).expect("open");
    f.session.close();
    let path = data_db(&vault);
    let made: Vec<_> = (0..4)
        .map(|_| {
            memry_core::storage::recovery::quarantine_and_rebuild(&path)
                .expect("recover")
                .quarantined
        })
        .collect();
    std::fs::write(
        vault.join(".memry/core/data.db.recovering"),
        made[0].display().to_string(),
    )
    .expect("marker");
    f.session
        .open(&vault, OpenSource::Select)
        .expect("open prunes");
    let left: Vec<bool> = made.iter().map(|p| p.exists()).collect();
    // The open proved the marker's recovery settled and removed it, so the oldest quarantine
    // is an ordinary settled one. Core's own tests cover a marker that stays.
    assert_eq!(left, [false, false, true, true]);
}

#[test]
fn electron_databases_beside_the_core_directory_are_never_touched() {
    let f = fixture();
    let vault = f.vault("v");
    std::fs::create_dir_all(vault.join(".memry")).expect(".memry");
    for name in ["data.db", "index.db"] {
        let conn =
            rusqlite::Connection::open(vault.join(".memry").join(name)).expect("electron db");
        conn.execute_batch(
            "CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash TEXT);
             CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT, modified_at TEXT);
             INSERT INTO settings VALUES ('theme', 'dark', 'x');",
        )
        .expect("seed");
    }
    let before: Vec<String> = ["data.db", "index.db"]
        .iter()
        .map(|n| sha(&vault.join(".memry").join(n)))
        .collect();
    f.session.open(&vault, OpenSource::Select).expect("open");
    f.session.close();
    let after: Vec<String> = ["data.db", "index.db"]
        .iter()
        .map(|n| sha(&vault.join(".memry").join(n)))
        .collect();
    assert_eq!(before, after);
    assert!(data_db(&vault).is_file());
}
