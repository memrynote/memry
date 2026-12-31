//! An imported Electron vault under the production `SyncDriver` (Step 36, #3553): the core
//! `ImportWriter` stages the rows as the import does, and the driver built by
//! `SyncDriver::open` pushes them through the real seal and push.
//!
//! | Test                                                  | Rule                                      |
//! | ----------------------------------------------------- | ----------------------------------------- |
//! | an imported unclocked row is seeded and pushed        | the driver registers `UnclockedSeed`      |
//! | an imported `_offline` create goes out under this device's clock id | `push/offline.rs`, §6.6 |

use crate::driver_fakes::{Desktop, session_on};

use memry_core::protocol::types::Declaration;
use memry_core::storage::import::{DATA_FILE, ImportQueued, ImportRecord, ImportWriter};
use memry_core::storage::open_data;
use memry_core::sync::account_binding;
use memry_core::sync::outbox::RecordOp;
use serde_json::{Value as Json, json};

const NOW_MS: i64 = 1_800_000_000_000;

/// A driver over a vault the import staged with `records` and `queued`.
async fn imported(records: &[ImportRecord], queued: &[ImportQueued]) -> Desktop {
    let dir = tempfile::Builder::new()
        .prefix("memry-imported-")
        .tempdir()
        .expect("the scratch directory")
        .keep();
    let mut writer = ImportWriter::create(&dir).expect("the staged pair");
    writer.put_records(records, NOW_MS).expect("the records");
    writer.put_outbox(queued).expect("the outbox");
    writer.finish("electron").expect("finish the import");
    let db = open_data(&dir.join(DATA_FILE)).expect("open data.db");
    db.call_blocking(|conn| account_binding::bind_cloud(conn, "vault-1", "user-1"))
        .expect("choose Cloud sync for the imported vault");
    let declaration = Declaration::declare(&["folder_config", "template"]).expect("recognised");
    Desktop::over(db, declaration).await
}

fn clock_of(desktop: &Desktop, item_type: &'static str, id: &'static str) -> Option<String> {
    desktop
        .db
        .read_blocking(move |conn| {
            Ok(conn
                .query_row(
                    "SELECT clock FROM sync_items WHERE item_type = ?1 AND item_id = ?2",
                    [item_type, id],
                    |row| row.get(0),
                )
                .expect("the row"))
        })
        .expect("read")
}

/// The import stages a never-clocked row with no clock and no outbox row; the driver's pass
/// that reaches the feed head seeds it under the core's clock device (chapter 01 §1.5) and
/// pushes its create.
#[tokio::test]
async fn an_imported_unclocked_row_is_seeded_and_pushed_by_the_production_driver() {
    let folder = ImportRecord {
        item_type: "folder_config",
        item_id: "Fresh".to_owned(),
        payload: json!({"icon": "star", "createdAt": "2026-01-02T03:04:05.000Z"}).to_string(),
        synced_at: None,
    };
    let desktop = imported(&[folder], &[]).await;
    assert_eq!(clock_of(&desktop, "folder_config", "Fresh"), None);

    desktop.pass().await;

    assert_eq!(
        desktop.server.pushed(),
        vec![(
            "folder_config".to_owned(),
            "Fresh".to_owned(),
            "create".to_owned()
        )]
    );
    let clock: Json =
        serde_json::from_str(&clock_of(&desktop, "folder_config", "Fresh").expect("seeded"))
            .expect("a clock");
    let ticks: Vec<(&String, &Json)> = clock.as_object().expect("a map").iter().collect();
    assert!(
        matches!(ticks.as_slice(), [(device, tick)] if *device != "_offline" && **tick == json!(1)),
        "{clock}"
    );
}

/// A never-signed-in vault's template carries an `_offline` clock and a queued create; the push
/// sends it with the ticks rebound to this device's clock id, the locally derived id every local
/// edit ticks (Kaan 3 Dec: clocks keyed by the local device id), and no `_offline` key. The row
/// keeps the clock it pushed (§6.6), so the pulled echo is no concurrent edit.
#[tokio::test]
async fn an_imported_offline_create_goes_out_under_this_devices_clock_id() {
    let template = ImportRecord {
        item_type: "template",
        item_id: "t-off".to_owned(),
        payload: json!({"name": "Meeting", "content": "", "clock": {"_offline": 2}}).to_string(),
        synced_at: None,
    };
    let create = ImportQueued {
        item_type: "template".to_owned(),
        item_id: "t-off".to_owned(),
        op: RecordOp::Create,
        tombstone: None,
        minted: None,
        enqueued_at: NOW_MS,
        provider_push: true,
    };
    let desktop = imported(&[template], &[create]).await;

    desktop.pass().await;

    let pushed: Vec<(Json, Json, Json)> = desktop
        .server
        .pushed_records()
        .into_iter()
        .map(|item| {
            (
                item["id"].clone(),
                item["operation"].clone(),
                item["clock"].clone(),
            )
        })
        .collect();
    let (session, _) = session_on(&desktop.server);
    let device = session.local_device_id().expect("the clock device");
    let rebound = json!({ device: 2 });
    assert_eq!(
        pushed,
        vec![(json!("t-off"), json!("create"), rebound.clone())]
    );
    let stored: Json =
        serde_json::from_str(&clock_of(&desktop, "template", "t-off").expect("a clock"))
            .expect("a clock");
    assert_eq!(stored, rebound, "the row keeps the clock it pushed");
}
