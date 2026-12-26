//! #3554: a signed-in vault still owing the server rows of every kind Electron pushes at its next
//! signed-in start migrates, and none is lost. The clocked rows its dirty sweeps push are queued
//! as those sweeps queue them; the unclocked ones Electron seeds after its pull are staged with no
//! clock and no outbox row, and the core's pass seed, which the sync pass runs after a pull that
//! reached the feed head, gives each its first clock and queues its create.

use memry_core::domain::unclocked_seed;
use memry_desktop::electron_import::orchestrator::FirstLaunch;
use memry_desktop::electron_import::report::VaultStatus;
use rusqlite::{Connection, OptionalExtension};

use super::Launch;
use crate::electron_owed::{SEEDED, SWEPT, seed_owed};

/// The fixture's own owed row: an Inbox capture Electron never pushed.
const CAPTURE: (&str, &str) = ("inbox", "inbox-fixture-1");

fn outbox(core: &Connection) -> Vec<(String, String, String)> {
    let mut stmt = core
        .prepare("SELECT item_type, item_id, op FROM outbox ORDER BY item_type, item_id")
        .unwrap();
    stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// `Some(clock)` of a live record, `None` when the core holds none.
fn clock(core: &Connection, item_type: &str, id: &str) -> Option<Option<String>> {
    core.query_row(
        "SELECT clock FROM sync_items WHERE item_type = ?1 AND item_id = ?2 \
         AND deleted_at IS NULL AND payload IS NOT NULL",
        [item_type, id],
        |row| row.get(0),
    )
    .optional()
    .unwrap()
}

fn owned(rows: &[(&str, &str)]) -> Vec<(String, String)> {
    rows.iter()
        .map(|(t, id)| ((*t).to_owned(), (*id).to_owned()))
        .collect()
}

#[test]
fn a_signed_in_vault_owing_rows_of_every_kind_migrates_and_loses_none() {
    let launch = Launch::new();
    let device = launch.fixture.expected.device_id.clone();
    let data = Connection::open(launch.fixture.data_db()).unwrap();
    seed_owed(&data, &launch.fixture.vault, &device);
    drop(data);
    let before = launch.fixture.snapshot();

    let report = match launch.run() {
        Ok(FirstLaunch::Migrated(report)) => report,
        other => panic!("not migrated: {other:?}"),
    };

    let vault = &report.vaults[0];
    assert_eq!(vault.status, VaultStatus::Imported);
    assert_eq!(vault.checks_passed, [1, 2, 3, 4, 5, 6, 7, 8]);
    assert_eq!(launch.fixture.snapshot(), before, "Electron data untouched");
    memry_core::storage::vec::register().unwrap();
    let core = Connection::open(launch.core_data()).unwrap();
    let queued = outbox(&core);
    let mut unclocked = owned(&SEEDED);
    unclocked.push((CAPTURE.0.to_owned(), CAPTURE.1.to_owned()));
    unclocked.sort();
    for (item_type, id) in &unclocked {
        assert_eq!(clock(&core, item_type, id), Some(None), "{item_type} {id}");
        assert!(
            !queued.iter().any(|(t, i, _)| t == item_type && i == id),
            "{item_type} {id} waits for the pull"
        );
    }
    for (item_type, id, op) in SWEPT {
        let row = (item_type.to_owned(), id.to_owned(), op.to_owned());
        assert!(queued.contains(&row), "{row:?} in {queued:?}");
        let ticked = format!(r#"{{"{device}":2}}"#);
        assert_eq!(clock(&core, item_type, id), Some(Some(ticked)), "{id}");
    }

    // The fixture's own unclocked notes and definitions are seeded too.
    let seeded = unclocked_seed::seed(&core, "device-core", 1_800_000_000_000).unwrap();
    for row in &unclocked {
        assert!(seeded.contains(row), "{row:?} seeded");
    }
    let queued = outbox(&core);
    for (item_type, id) in &unclocked {
        let row = (item_type.clone(), id.clone(), "create".to_owned());
        assert!(queued.contains(&row), "{row:?} in {queued:?}");
        let first = Some(Some(r#"{"device-core":1}"#.to_owned()));
        assert_eq!(clock(&core, item_type, id), first, "{item_type} {id}");
    }
}
