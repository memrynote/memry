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
//! | no pull, a failed pull, an empty answer | push: the delete is held          |
//! | the id is in `blobMissing`              | push: the delete is held          |
//! | the server purged the tombstone         | push: the delete retires          |
//! | a pulled copy that decodes corrupt      | held each wave until it reads     |
//! | a pulled copy left live                 | next wave deletes over it, sends  |
//! | a peer edits the task meanwhile         | delete wins on every device       |
//! | a project with a task moved out of it   | the project delete retires        |

use std::path::Path;

use crate::desktop_relay::{
    Device, NOW, Relay, Sent, by_id_pull, failed, items, unclocked_by_id_pull,
};
use crate::http_fakes::response;

use memry_core::api::errors::TransportError;
use memry_core::domain::projects::{self, NewProject, TaskDisposition};
use memry_core::domain::tasks::{self, NewTask};
use memry_core::protocol::envelope::SyncOperation;
use memry_core::seams::transport::HttpResponse;
use memry_core::storage::recovery::quarantine_and_rebuild;
use serde_json::json;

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
    repaired(a)
}

/// `a` after the repair took the task's row and kept its queued delete.
fn repaired(a: Device) -> Device {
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

/// The retry backoff of every held row runs out, as it does between passes.
fn elapse_backoff(a: &Device) {
    a.db()
        .call_blocking(|conn| {
            conn.execute("UPDATE outbox SET next_attempt_at = NULL", [])
                .map(drop)
                .map_err(failed)
        })
        .expect("the backoff runs out");
}

fn assert_sent_the_delete(sent: &[Sent]) {
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert_eq!(
        (sent[0].operation, sent[0].rejected),
        (SyncOperation::Delete, None),
        "a delete the server takes: {sent:?}"
    );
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

    assert_sent_the_delete(&relay.push_pulling(&a).await);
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

/// The server's copy is live and the delete is still queued on `a`: what a
/// held delete leaves for a later pass, rather than nothing.
fn assert_held(a: &Device, relay: &Relay, sent: &[Sent], held: usize) {
    assert_eq!(held, 1, "the delete is held");
    assert!(
        sent.iter().all(|item| item.item_id != TASK),
        "nothing to send for the task yet: {sent:?}"
    );
    assert_eq!(
        a.count("SELECT COUNT(*) FROM outbox WHERE item_id = 'task-1' AND op = 'delete'"),
        1,
        "the delete stays queued"
    );
    let held = relay.snapshot();
    assert!(
        held[&("task".to_owned(), TASK.to_owned())]
            .deleted_at
            .is_none(),
        "the server's copy is untouched"
    );
}

/// A wave whose by-id pull answers `answer` from what the server holds.
async fn held_by(answer: Result<HttpResponse, TransportError>) {
    let relay = Relay::default();
    let a = repaired_after_a_delete(&relay, true).await;

    let pull = by_id_pull(&a, relay.snapshot(), answer);
    let (sent, report) = relay.push_reported(&a, Some(pull)).await;

    assert_held(&a, &relay, &sent, report.held);
}

/// With no by-id pull wired (the CLI without a device directory) nothing
/// proves the server holds no copy, so the delete waits.
#[tokio::test]
async fn a_delete_whose_row_is_gone_is_held_with_no_pull_wired() {
    let relay = Relay::default();
    let a = repaired_after_a_delete(&relay, true).await;

    let (sent, report) = relay.push_reported(&a, None).await;

    assert_held(&a, &relay, &sent, report.held);
}

#[tokio::test]
async fn a_delete_whose_row_is_gone_is_held_when_the_pull_fails() {
    held_by(response(400, "{}")).await;
}

/// An answer that is not a pull envelope is a server fault (`dropped_pages`),
/// not the server saying it holds nothing.
#[tokio::test]
async fn a_delete_whose_row_is_gone_is_held_when_the_answer_is_not_an_envelope() {
    held_by(response(200, "{}")).await;
}

/// The server lost the task's payload and keeps its live row (§5.12.4): the
/// answer lists the id in `blobMissing` and serves no item, which is never a
/// delete.
#[tokio::test]
async fn a_delete_whose_row_is_gone_is_held_when_the_server_lost_the_blob() {
    let lost = json!({
        "items": [],
        "blobMissing": [{ "id": TASK, "type": "task", "serverCursor": 1 }],
    });
    held_by(response(200, &lost.to_string())).await;
}

/// The server deleted the task and shed its tombstone, so the by-id pull
/// answers a purged tombstone marker (§5.12.3): the server's word that it
/// deleted the item. The delete has nothing left to do and retires rather
/// than waiting for ever.
#[tokio::test]
async fn a_delete_whose_row_is_gone_retires_on_a_purged_tombstone_marker() {
    let relay = Relay::default();
    let a = repaired_after_a_delete(&relay, false).await;
    let marker = json!({
        "items": [],
        "purgedTombstones": [{
            "id": TASK, "type": "task", "deletedAt": NOW + 1, "serverCursor": 2,
            "clock": { "a": 2 },
        }],
    });

    let pull = by_id_pull(&a, relay.snapshot(), response(200, &marker.to_string()));
    let (sent, report) = relay.push_reported(&a, Some(pull)).await;

    assert_eq!((report.held, report.retired), (0, 1), "{report:?}");
    assert!(sent.is_empty(), "nothing to send: {sent:?}");
    assert_eq!(
        a.count("SELECT COUNT(*) FROM outbox WHERE item_id = 'task-1'"),
        0,
        "the delete retired"
    );
}

/// The server holds a copy this build cannot read (a newer shape, a signer
/// not refreshed yet): the item is stored corrupt, not tombstoned. The next
/// wave does not seal a delete from that row: it pulls again and holds again.
/// Once the copy reads, it is deleted over and the delete goes out.
#[tokio::test]
async fn a_delete_whose_row_is_gone_is_held_when_the_pulled_copy_is_corrupt() {
    let relay = Relay::default();
    let a = repaired_after_a_delete(&relay, true).await;
    let body = json!({ "items": items(&relay.snapshot()) }).to_string();

    for _ in 0..2 {
        let mut unreadable = relay.snapshot();
        for record in unreadable.values_mut() {
            record.payload = "not a payload".to_owned();
        }
        let pull = by_id_pull(&a, unreadable, response(200, &body));
        let (sent, report) = relay.push_reported(&a, Some(pull)).await;
        assert_held(&a, &relay, &sent, report.held);
        assert_eq!(
            a.count(
                "SELECT COUNT(*) FROM sync_items WHERE item_id = 'task-1' AND deleted_at IS NULL"
            ),
            1,
            "the corrupt copy is stored, not tombstoned"
        );
        elapse_backoff(&a);
    }

    assert_sent_the_delete(&relay.push_pulling(&a).await);
    relay.sync(&a).await;
    assert_deleted_everywhere(&a, &relay);
}

/// A pull with no clock device applies the server's copy live over the lost
/// row. The next wave pulls the id again rather than sealing a delete from
/// that live row, deletes over the copy with this device's tick, and sends
/// that tombstone.
#[tokio::test]
async fn a_pulled_copy_left_live_is_deleted_over_and_its_delete_sent() {
    let relay = Relay::default();
    let a = repaired_after_a_delete(&relay, true).await;
    let records = relay.snapshot();
    let answer = response(200, &json!({ "items": items(&records) }).to_string());

    let pull = unclocked_by_id_pull(&a, records, answer);
    let (sent, report) = relay.push_reported(&a, Some(pull)).await;
    assert_held(&a, &relay, &sent, report.held);
    assert_eq!(
        a.count("SELECT COUNT(*) FROM tasks WHERE id = 'task-1' AND deleted_at IS NULL"),
        1,
        "the copy applied live"
    );
    elapse_backoff(&a);

    assert_sent_the_delete(&relay.push_pulling(&a).await);
    relay.sync(&a).await;
    assert_deleted_everywhere(&a, &relay);
}

/// B edits the task while A's delete waits for its first pass after the
/// repair. A's pass pulls B's edit and deletes over it with A's tick, so the
/// delete wins on every device, as `docs/protocol/05-record-sync.md` §5.8
/// ("Client-side rule") has a delete win over a concurrent write.
#[tokio::test]
async fn a_peer_edit_while_the_delete_waits_ends_deleted_everywhere() {
    let relay = Relay::default();
    let a = Device::bare("a");
    create(&a);
    relay.sync(&a).await;
    let b = Device::bare("b");
    relay.sync(&b).await;
    delete(&a);
    let a = repaired(a);

    b.db()
        .call_blocking(|conn| {
            tasks::set_title(conn, TASK, "Ship it", "b", NOW + 2)
                .map(drop)
                .map_err(failed)
        })
        .expect("b edits");
    let sent = relay.push(&b).await;
    assert!(
        sent.iter()
            .any(|item| item.item_id == TASK && item.rejected.is_none()),
        "the server takes b's edit: {sent:?}"
    );

    relay.sync(&a).await;
    relay.sync(&b).await;

    assert_deleted_everywhere(&a, &relay);
    assert_eq!(
        b.count("SELECT COUNT(*) FROM tasks WHERE id = 'task-1' AND deleted_at IS NULL"),
        0,
        "the task is deleted on b"
    );
}

/// The user moves the task out of `proj-1` and then deletes `proj-1`; the
/// repair loses every row. The project's rowless delete retires as it did
/// before VERIFY-6586.3: had it reached the server, which still holds the
/// task under `proj-1` (the move is lost with its row), orphan repair would
/// delete the task the user kept on every device.
#[tokio::test]
async fn a_project_delete_whose_row_is_gone_retires_and_its_moved_out_task_stays() {
    let relay = Relay::default();
    let a = Device::bare("a");
    a.db()
        .call_blocking(|conn| {
            for id in ["proj-1", "proj-2"] {
                let project = NewProject {
                    id: Some(id),
                    name: id,
                    description: None,
                    color: None,
                    icon: None,
                    statuses: None,
                };
                projects::create(conn, &project, "a", NOW).map_err(failed)?;
            }
            Ok(())
        })
        .expect("the projects");
    create(&a);
    relay.sync(&a).await;
    a.db()
        .call_blocking(|conn| {
            tasks::assign(conn, TASK, "proj-2", "a", NOW + 1).map_err(failed)?;
            projects::delete(conn, "proj-1", TaskDisposition::Delete, "a", NOW + 2)
                .map(drop)
                .map_err(failed)
        })
        .expect("move the task out, then delete the project");
    let a = a.reopen_after(damage_and_salvage);
    assert_eq!(
        a.count("SELECT COUNT(*) FROM sync_items WHERE item_id IN ('proj-1', 'task-1')"),
        0,
        "the damage took the rows"
    );
    assert_eq!(
        a.count("SELECT COUNT(*) FROM outbox WHERE item_id = 'proj-1' AND op = 'delete'"),
        1,
        "the salvage kept the project's queued delete"
    );

    relay.push_pulling(&a).await;
    relay.sync(&a).await;

    let held = relay.snapshot();
    let held_live = |item_type: &str, item_id: &str| {
        held[&(item_type.to_owned(), item_id.to_owned())]
            .deleted_at
            .is_none()
    };
    assert!(held_live("project", "proj-1"), "the project delete retired");
    assert!(held_live("task", TASK), "the server keeps the task");
    assert_eq!(
        a.count("SELECT COUNT(*) FROM projects WHERE id = 'proj-1' AND deleted_at IS NULL"),
        1,
        "the project comes back on a, visible and recoverable"
    );
    assert_eq!(
        a.count("SELECT COUNT(*) FROM tasks WHERE id = 'task-1' AND deleted_at IS NULL"),
        1,
        "a keeps the task"
    );
}
