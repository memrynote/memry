//! A delete still queued when a repair of `data.db` lost its `sync_items` row
//! stays a delete (VERIFY-6586.3): `crates/memry-core/src/sync/push/tombstone_intent.rs`
//! and `task_merge::keep_queued_delete`.
//!
//! A deletes a task the server holds, the damage takes every `sync_items` row,
//! and the salvage keeps the outbox. Before the fix the push retired the delete
//! ("no live sync_items row at send time"), and the next pull applied the
//! server's live copy wholesale: the task came back on A and stayed live on
//! the server.
//!
//! | Test                                    | After the repair                  |
//! | --------------------------------------- | --------------------------------- |
//! | the push pulls the id it cannot build   | push with the by-id pull, pull    |
//! | the pass pulls the server's copy first  | pull (a rewound feed), push       |
//! | a delete the server never held          | push: nothing to delete, retired  |

use std::path::Path;

use crate::desktop_relay::{Device, NOW, Relay, failed};

use memry_core::domain::tasks::{self, NewTask};
use memry_core::protocol::envelope::SyncOperation;
use memry_core::storage::recovery::quarantine_and_rebuild;

const TASK: &str = "task-1";

fn create(device: &Device) {
    let who = device.id;
    device
        .db()
        .call_blocking(move |conn| {
            let task = NewTask {
                id: TASK,
                title: "Ship",
                project_id: "proj-1",
                due_date: None,
                due_time: None,
                priority: 1,
                repeat_config: None,
                tags: &[],
            };
            tasks::create(conn, &task, who, NOW).map_err(failed)?;
            Ok(())
        })
        .expect("create");
}

fn delete(device: &Device) {
    let who = device.id;
    device
        .db()
        .call_blocking(move |conn| {
            tasks::delete(conn, TASK, who, NOW + 1)
                .map(drop)
                .map_err(failed)
        })
        .expect("delete");
}

/// Overwrites the root page of `sync_items`, as a bad sector does, then runs
/// the salvage `Session::repair` runs. The table fits in its root page, so
/// every row is lost; the outbox is another table and survives.
fn damage_and_salvage(path: &Path) {
    let conn = rusqlite::Connection::open(path).expect("open to find the page");
    let root: i64 = conn
        .query_row(
            "SELECT rootpage FROM sqlite_master WHERE name = 'sync_items'",
            [],
            |row| row.get(0),
        )
        .expect("root page");
    let page_size: i64 = conn
        .query_row("PRAGMA page_size", [], |row| row.get(0))
        .expect("page size");
    drop(conn);
    let mut bytes = std::fs::read(path).expect("read");
    let start = ((root - 1) * page_size) as usize;
    bytes[start..start + page_size as usize].fill(0xFF);
    std::fs::write(path, bytes).expect("write the damage back");
    quarantine_and_rebuild(path).expect("the salvage");
}

/// A created, synced and deleted the task, and the repair lost its row.
async fn repaired_after_a_delete(relay: &Relay, synced: bool) -> Device {
    let a = Device::bare("a");
    create(&a);
    if synced {
        relay.sync(&a).await;
    }
    delete(&a);
    let a = a.reopen_after(damage_and_salvage);
    assert_eq!(
        a.count("SELECT COUNT(*) FROM sync_items WHERE item_id = 'task-1'"),
        0,
        "the damage took the row"
    );
    assert_eq!(
        a.count("SELECT COUNT(*) FROM outbox WHERE item_id = 'task-1' AND op = 'delete'"),
        1,
        "the salvage kept the queued delete"
    );
    a
}

fn assert_deleted_everywhere(a: &Device, relay: &Relay) {
    let held = relay.snapshot();
    let held = &held[&("task".to_owned(), TASK.to_owned())];
    assert!(
        held.deleted_at.is_some(),
        "the server tombstoned it: {held:?}"
    );
    assert_eq!(
        a.count("SELECT COUNT(*) FROM tasks WHERE id = 'task-1' AND deleted_at IS NULL"),
        0,
        "the task stays deleted on a"
    );
    assert_eq!(
        a.count(
            "SELECT COUNT(*) FROM sync_items WHERE item_id = 'task-1' AND deleted_at IS NOT NULL"
        ),
        1,
        "a holds the tombstone"
    );
    assert_eq!(
        a.count("SELECT COUNT(*) FROM outbox"),
        0,
        "nothing is left queued"
    );
}

/// The wave cannot build the delete, so it pulls the id: the server's copy is
/// deleted over here, and the next iteration pushes that tombstone.
#[tokio::test]
async fn a_delete_whose_row_the_repair_lost_pulls_its_id_and_pushes_the_tombstone() {
    let relay = Relay::default();
    let a = repaired_after_a_delete(&relay, true).await;

    let sent = relay.push_pulling(&a).await;
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!(
        (sent[0].operation, sent[0].rejected),
        (SyncOperation::Delete, None),
        "a delete the server takes: {sent:?}"
    );
    relay.sync(&a).await;

    assert_deleted_everywhere(&a, &relay);
}

/// A pass pulls before it pushes: the server's live copy arrives first and the
/// queued delete keeps it deleted.
#[tokio::test]
async fn a_pulled_copy_of_a_task_whose_row_the_repair_lost_stays_deleted() {
    let relay = Relay::default();
    let a = repaired_after_a_delete(&relay, true).await;

    relay.sync(&a).await;
    relay.sync(&a).await;

    assert_deleted_everywhere(&a, &relay);
}

/// The server never held the task: the pull finds nothing, the delete has
/// nothing left to do, and it retires rather than waiting for ever.
#[tokio::test]
async fn a_delete_the_server_never_held_retires_after_the_repair() {
    let relay = Relay::default();
    let a = repaired_after_a_delete(&relay, false).await;

    let sent = relay.push_pulling(&a).await;

    assert!(
        sent.iter().all(|item| item.item_id != TASK),
        "nothing to send for the task: {sent:?}"
    );
    assert_eq!(
        a.count("SELECT COUNT(*) FROM outbox WHERE item_id = 'task-1'"),
        0,
        "the delete retired"
    );
    let task = ("task".to_owned(), TASK.to_owned());
    assert!(
        !relay.snapshot().contains_key(&task),
        "the server holds no task"
    );
}
