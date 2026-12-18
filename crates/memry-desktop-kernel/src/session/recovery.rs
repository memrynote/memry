use memry_core::storage::recovery::{marker_path, quarantine_and_rebuild};
use memry_core::storage::recovery_prune::prune_settled;

use super::fixture::*;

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

fn reports_missing_quarantine(message: &str) -> bool {
    let message = message.to_lowercase().replace('_', " ");
    let has = |terms: &[&str]| terms.iter().any(|&term| message.contains(term));
    has(&["quarantine", "data.db.corrupt-"])
        && has(&["missing", "gone", "not found", "no longer exists"])
        && has(&["record", "recovery log", "log entry"])
        && !has(&[
            "recovery succeeded",
            "successfully recovered",
            "recovery successful",
        ])
        && has(&[
            "no recovery",
            "no matching",
            "no corresponding",
            "no record",
            "no log",
            "without a record",
            "not recorded",
            "unrecorded",
        ])
}

fn refuses_open(message: &str) -> bool {
    let message = message.to_lowercase();
    message.contains("open")
        && [
            "refus",
            "cannot open",
            "can't open",
            "not open",
            "won't open",
            "unable to open",
            "blocked",
        ]
        .into_iter()
        .any(|term| message.contains(term))
}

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
            SessionEvent::Error { message } => Some(message),
            SessionEvent::StatusChanged(status) => status.error,
            _ => None,
        })
        .collect()
}

fn assert_warns_once(f: &Fixture, vault: &Path, id: &str, log: &[LogRow]) {
    let notices = reopen_live(f, vault, id, log);
    assert!(
        matches!(notices.as_slice(), [message] if reports_missing_quarantine(message) && !refuses_open(message)),
        "expected exactly one missing quarantine warning: {notices:?}"
    );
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
    struct NoRepair;
    impl prompt::Asker for NoRepair {
        fn confirm_repair(&self, _: &Path) -> bool {
            panic!("a missing database must not trigger a repair offer")
        }
    }

    let f = fixture();
    let (vault, id) = seeded_vault(&f);
    let path = data_db(&vault);
    let marker = marker_path(&path);
    let gone = path.with_file_name("data.db.corrupt-1");
    std::fs::write(&marker, gone.display().to_string()).expect("marker");
    std::fs::remove_file(&path).expect("lose the only database");

    for _ in 0..2 {
        let rx = f.session.subscribe();
        let prompt = prompt::RecoveryPrompt::default();
        let result =
            response::open_response(prompt.open_with_offer(&f.session, &NoRepair, &vault, || {
                f.session.replace(&vault, OpenSource::Select)
            }));
        assert!(
            !path.try_exists().expect("stat"),
            "created an empty data.db"
        );
        assert!(!result.success && !f.session.status().is_open);
        assert!(
            result.error.as_deref().is_some_and(|message| reports_missing_quarantine(message) && refuses_open(message)),
            "{result:?}"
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
        let stored = f
            .session
            .registry()
            .get(&vault.to_string_lossy())
            .expect("still registered");
        assert_eq!(stored.vault_uuid.as_deref(), Some(id.as_str()));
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
