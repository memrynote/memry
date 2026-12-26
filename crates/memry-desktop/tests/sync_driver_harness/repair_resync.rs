//! A repaired `data.db` gets back the synced rows its damage took (#3517), through the desktop
//! repair (`Session::repair`) and the real Worker. Electron rebuilds without its `sync_state`
//! (`apps/desktop/src/main/database/data-db-recovery.ts:14-22`), so its next pull reads the
//! feed from cursor 0 and "synced items come back from the next sync pull"
//! (`apps/desktop/src/main/vault/data-db-recovery-prompt.ts:38-40`).
//!
//! | Test                                                   | Rule                                 |
//! | ------------------------------------------------------ | ------------------------------------ |
//! | a repaired vault pulls back the rows its damage took   | cursor rewound, watermark dropped    |
//! | a repaired vault keeps and pushes its unpushed edit    | the outbox is salvaged untouched     |

use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use memry_core::api::auth::AuthSession;
use memry_core::api::vault::Vault;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::property_definitions::PropertyDefinitions;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::{RepairOutcome, Session};
use zeroize::Zeroizing;

use super::{AT_REST, Device, Local, Server, VAULT};

/// A's 40 tasks, pushed and pulled by B; their ids in push order.
async fn synced(a: &Device, b: &Device) -> Vec<String> {
    let filler = "x".repeat(400);
    let ids: Vec<String> = (0..40)
        .map(|i| a.new_task(&format!("Task {i} {filler}")))
        .collect();
    assert!(a.sync().await.pushed);
    b.sync().await;
    assert!(ids.iter().all(|id| b.stored("task", id).is_some()));
    ids
}

/// B's `data.db` loses the `sync_items` leaf that holds `id` and not `spare` (the salvage stops
/// there, so every row after it goes too), and the user repairs it. B's vault opens again with
/// a fresh driver; its next pass is the first since the repair.
async fn damage_and_repair(b: Device, id: &str, spare: &str) -> Device {
    let (dir, store, session) = close(b);
    let vault = dir.path().join("vault");
    damage_the_leaf_holding(&vault.join(".memry/core/data.db"), id, spare);
    let app = tempfile::tempdir().unwrap();
    let registry = VaultRegistry::new(Arc::new(AppConfig::load(app.path().join("config.json"))));
    let repaired = Session::new(registry).repair(&vault).expect("repair");
    assert!(
        matches!(repaired, RepairOutcome::Rebuilt(_)),
        "{repaired:?}"
    );
    reopen(dir, store, session).await
}

/// B loses A's last tasks to the damage. A adds a task since, so the server holds a row above
/// B's manifest watermark, and B has nothing to push, so no push drops the watermark (data
/// migration 0041's trigger) and the manifest check lists only the newer row. Only the rewound
/// cursor and the dropped watermark bring the lost tasks back on B's next pass.
#[tokio::test(flavor = "multi_thread")]
async fn a_repaired_vault_pulls_back_the_rows_its_damage_took() {
    let server = Server::start();
    let a = Device::new(&server, 0).await;
    let b = Device::new(&server, 1).await;
    let synced = synced(&a, &b).await;
    let later = a.new_task("Later");
    assert!(a.sync().await.pushed);

    let b = damage_and_repair(b, synced.last().unwrap(), &synced[0]).await;
    assert!(
        synced.iter().any(|id| b.stored("task", id).is_none()),
        "the damage took synced rows"
    );
    assert_eq!(b.outbox(), 0, "nothing waits to be pushed");

    b.sync().await;
    let missing: Vec<&String> = synced
        .iter()
        .chain([&later])
        .filter(|id| b.stored("task", id).is_none())
        .collect();
    assert!(missing.is_empty(), "never pulled again: {missing:?}");
}

/// B edits a task and does not push it. The damage takes other rows; the edit, its row and its
/// queued push survive the repair, the re-read feed does not overwrite it (B's clock dominates),
/// and the next pass pushes it to A.
#[tokio::test(flavor = "multi_thread")]
async fn a_repaired_vault_keeps_and_pushes_its_unpushed_edit() {
    let server = Server::start();
    let a = Device::new(&server, 0).await;
    let b = Device::new(&server, 1).await;
    let synced = synced(&a, &b).await;
    let edited = synced[0].clone();
    b.core
        .tasks(b.store.clone())
        .unwrap()
        .set_title(edited.clone(), "Edited offline".into())
        .unwrap();

    let b = damage_and_repair(b, synced.last().unwrap(), &edited).await;
    assert!(b.queued("task") > 0, "the edit's push is still queued");

    b.sync().await;
    assert_eq!(b.queued("task"), 0, "the edit was pushed");
    assert!(
        synced.iter().all(|id| b.stored("task", id).is_some()),
        "and the lost rows came back"
    );
    assert!(
        b.stored("task", &edited)
            .is_some_and(|payload| payload.contains("Edited offline")),
        "the re-read feed kept B's edit"
    );
    a.sync().await;
    assert!(
        a.stored("task", &edited)
            .is_some_and(|payload| payload.contains("Edited offline")),
        "the offline edit reached A"
    );
}

/// Closes B's driver and vault and waits for the last handle to let go, which checkpoints the
/// WAL into `data.db`. Keeps the directory and the signed-in session.
fn close(b: Device) -> (tempfile::TempDir, Arc<dyn SecureStore>, Arc<AuthSession>) {
    let Device {
        _dir: dir,
        core,
        store,
        definitions,
        session,
        driver,
    } = b;
    drop((driver, definitions, core));
    let wal = dir.path().join("vault/.memry/core/data.db-wal");
    let deadline = Instant::now() + Duration::from_secs(30);
    while wal.exists() {
        assert!(Instant::now() < deadline, "a handle still holds data.db");
        std::thread::sleep(Duration::from_millis(50));
    }
    (dir, store, session)
}

/// B's vault opened again over the repaired `data.db`, with a fresh driver.
async fn reopen(
    dir: tempfile::TempDir,
    store: Arc<dyn SecureStore>,
    session: Arc<AuthSession>,
) -> Device {
    let vault = dir.path().join("vault");
    let data = vault.join(".memry").join("core");
    let core = Vault::open("harness".into(), data.to_string_lossy().into_owned()).unwrap();
    core.set_at_rest_key(Some(Zeroizing::new(AT_REST))).unwrap();
    let records = core.property_definition_records(store.clone()).unwrap();
    let definitions = Arc::new(PropertyDefinitions::new(
        vault,
        records,
        Some(core.search(None).unwrap()),
    ));
    let local = Local {
        dir,
        core,
        store,
        definitions,
        session,
    };
    Device::from_local(local, VAULT, Vec::new()).await
}

/// Overwrites the `sync_items` leaf page that holds `id` (and not `spare`) with garbage, the
/// way a bad sector does it.
fn damage_the_leaf_holding(path: &Path, id: &str, spare: &str) {
    let conn = rusqlite::Connection::open(path).unwrap();
    let page_size: i64 = conn
        .query_row("PRAGMA page_size", [], |row| row.get(0))
        .unwrap();
    let leaves: Vec<i64> = conn
        .prepare("SELECT pageno FROM dbstat WHERE name = 'sync_items' AND pagetype = 'leaf'")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    drop(conn);
    let mut bytes = std::fs::read(path).unwrap();
    let holds =
        |page: &[u8], needle: &str| page.windows(needle.len()).any(|w| w == needle.as_bytes());
    let page = leaves
        .into_iter()
        .map(|number| {
            let start = usize::try_from((number - 1) * page_size).unwrap();
            start..start + usize::try_from(page_size).unwrap()
        })
        .find(|range| holds(&bytes[range.clone()], id) && !holds(&bytes[range.clone()], spare))
        .expect("a leaf that holds the row");
    bytes[page].fill(0xFF);
    std::fs::write(path, bytes).unwrap();
}
