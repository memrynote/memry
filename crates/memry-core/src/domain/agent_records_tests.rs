//! [`seal_pending`] on a real `data.db` (Step 16, #3533): the work it skips
//! and the connection state it hands back.

use crate::domain::agent_queue::Queue;
use std::time::Duration;

use serde_json::json;
use zeroize::Zeroizing;

use super::*;
use crate::domain::desktop_records::testing::{DEVICE, NOW, open, remote};
use crate::sync::apply::apply_page;

fn key() -> AtRestKey {
    let key = AtRestKey::default();
    key.set(Some(Zeroizing::new([4; 32])));
    key
}

fn storage(error: AgentError) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

/// Another connection holds the write lock and this one does not wait for
/// it: a pass that began a write transaction would fail with `SQLITE_BUSY`.
#[test]
fn sealing_with_nothing_pending_or_held_opens_no_write_transaction() {
    let (db, dir) = open("agent-seal-nothing");
    let writer = Connection::open(dir.path().join("data.db")).expect("a second connection");
    writer
        .execute_batch("BEGIN IMMEDIATE")
        .expect("the write lock");
    db.call_blocking(|conn| {
        conn.busy_timeout(Duration::ZERO).map_err(failed)?;
        assert_eq!(
            seal_pending(conn, &key(), NOW).map_err(storage)?,
            Sealed::default()
        );
        Ok(())
    })
    .expect("nothing to write");
    writer.execute_batch("ROLLBACK").expect("release");
}

#[test]
fn sealing_hands_back_a_fast_secure_delete_as_it_found_it() {
    let (db, _dir) = open("agent-seal-fast");
    db.call_blocking(|conn| {
        let message = json!({
            "conversationId": "c1", "role": "user", "content": {"text": "plan"},
            "attachments": [], "toolCallId": null, "status": "completed",
            "clock": {"peer": 1}, "createdAt": NOW, "updatedAt": NOW,
        });
        let pulled = remote("agent_message", "m1", &message);
        apply_page(conn, vec![pulled], NOW, Some(DEVICE), &AtRestKey::default())?;
        conn.execute_batch("PRAGMA secure_delete = FAST")
            .map_err(failed)?;
        assert_eq!(seal_pending(conn, &key(), NOW).map_err(storage)?.records, 1);
        let mode: i64 = conn
            .query_row("PRAGMA secure_delete", [], |row| row.get(0))
            .map_err(failed)?;
        assert_eq!(mode, 2, "FAST, not ON");
        Ok(())
    })
    .expect("fast");
}

/// A pending conversation whose title changes once a key is installed stores
/// the new title sealed and is no longer pending, so a later pass does not
/// seal it a second time.
#[test]
fn a_title_written_over_a_pending_record_is_sealed_once() {
    use crate::domain::agent_conversation::{ConversationPatch, get, update_fields};

    let (db, _dir) = open("agent-seal-pending-edit");
    db.call_blocking(|conn| {
        let conversation = json!({
            "vaultId": "vault-1", "title": "Pulled", "backend": "local",
            "backendModel": null, "trustList": [], "pinned": false,
            "clock": {"peer": 1}, "fieldClocks": {}, "createdAt": NOW, "updatedAt": NOW,
            "deletedAt": null,
        });
        let pulled = remote("agent_conversation", "c1", &conversation);
        apply_page(conn, vec![pulled], NOW, Some(DEVICE), &AtRestKey::default())?;
        let key = key();
        let patch = ConversationPatch {
            title: Some("Renamed"),
            ..ConversationPatch::default()
        };
        update_fields(conn, &key, "c1", &patch, Queue::Outbox, DEVICE, NOW + 1).map_err(storage)?;
        assert_eq!(
            seal_pending(conn, &key, NOW + 2).map_err(storage)?.records,
            0
        );
        let read = get(conn, &key, "c1").map_err(storage)?.expect("live");
        assert_eq!(read.title, "Renamed");
        Ok(())
    })
    .expect("edit");
}

/// A local title sealed under another key refuses every remote of its id,
/// concurrent or dominating: the pull records it corrupt and the local
/// record stays byte for byte.
#[test]
fn a_local_title_under_another_key_makes_the_merge_corrupt() {
    use crate::domain::agent_conversation::{NewConversation, create};

    let (db, _dir) = open("agent-merge-foreign");
    db.call_blocking(|conn| {
        let earlier = AtRestKey::default();
        earlier.set(Some(Zeroizing::new([8; 32])));
        let new = NewConversation {
            vault_id: "vault-1",
            title: "Plan",
            backend: "local",
            backend_model: None,
        };
        let id = create(conn, &earlier, &new, Queue::Outbox, DEVICE, NOW)
            .map_err(storage)?
            .id;
        let stored = || sync_items::push_payload(conn, "agent_conversation", &id);
        let before = stored()?;
        for clock in [json!({"peer": 1}), json!({DEVICE: 5})] {
            let body = json!({
                "vaultId": "vault-1", "title": "Peer", "backend": "local",
                "backendModel": null, "trustList": [], "pinned": true,
                "clock": clock, "fieldClocks": {}, "createdAt": NOW, "updatedAt": NOW + 1,
                "deletedAt": null,
            });
            let pulled = remote("agent_conversation", &id, &body);
            let totals = apply_page(conn, vec![pulled], NOW, Some(DEVICE), &key())?;
            assert_eq!(totals.corrupt, 1, "{clock}");
            assert_eq!(stored()?, before, "{clock}");
        }
        Ok(())
    })
    .expect("merge");
}

/// A pending conversation (pulled with no key) meets a concurrent remote with
/// no title that wins the title field: the merge leaves the plain local title
/// as stored, so the record stays pending and installing the key seals it.
#[test]
fn a_merge_that_keeps_a_pending_title_stays_pending() {
    use crate::domain::agent_conversation::get;

    let (db, _dir) = open("agent-merge-no-title");
    db.call_blocking(|conn| {
        let none = AtRestKey::default();
        let conversation = json!({
            "vaultId": "vault-1", "title": "Pulled", "backend": "local",
            "backendModel": null, "trustList": [], "pinned": false,
            "clock": {"peer": 1}, "fieldClocks": {}, "createdAt": NOW, "updatedAt": NOW,
            "deletedAt": null,
        });
        let pulled = remote("agent_conversation", "c1", &conversation);
        apply_page(conn, vec![pulled], NOW, Some(DEVICE), &none)?;
        let body = json!({
            "vaultId": "vault-1", "backend": "local", "backendModel": null,
            "trustList": [], "pinned": true, "clock": {"other": 1},
            "fieldClocks": {"title": {"other": 5}, "pinned": {"other": 5}},
            "createdAt": NOW, "updatedAt": NOW + 1, "deletedAt": null,
        });
        let concurrent = remote("agent_conversation", "c1", &body);
        let totals = apply_page(conn, vec![concurrent], NOW, Some(DEVICE), &none)?;
        assert_eq!(totals.corrupt, 0);
        assert!(is_sealed_pending(conn, "agent_conversation", "c1")?);

        let key = key();
        assert_eq!(
            seal_pending(conn, &key, NOW + 2).map_err(storage)?.records,
            1
        );
        let read = get(conn, &key, "c1").map_err(storage)?.expect("live");
        assert_eq!((read.title.as_str(), read.pinned), ("Pulled", true));
        Ok(())
    })
    .expect("merge");
}

/// A pending conversation a later pull flagged corrupt still holds its title
/// plain: installing the key seals it and clears the flag.
#[test]
fn a_pending_record_flagged_corrupt_is_sealed() {
    let (db, _dir) = open("agent-seal-corrupt");
    db.call_blocking(|conn| {
        let conversation = json!({
            "vaultId": "vault-1", "title": "PLAIN-TITLE", "backend": "local",
            "backendModel": null, "trustList": [], "pinned": false,
            "clock": {"peer": 1}, "fieldClocks": {}, "createdAt": NOW, "updatedAt": NOW,
            "deletedAt": null,
        });
        let none = AtRestKey::default();
        let pulled = remote("agent_conversation", "c1", &conversation);
        apply_page(conn, vec![pulled], NOW, Some(DEVICE), &none)?;
        let broken = remote("agent_conversation", "c1", &json!([1]));
        let totals = apply_page(conn, vec![broken], NOW, Some(DEVICE), &none)?;
        assert_eq!(totals.corrupt, 1);

        assert_eq!(
            seal_pending(conn, &key(), NOW + 2)
                .map_err(storage)?
                .records,
            1
        );
        let row = sync_items::load(conn, "agent_conversation", "c1")?.expect("row");
        assert!(!row.payload.expect("payload").contains("PLAIN-TITLE"));
        assert_eq!(row.corrupt_reason, None);
        assert!(!is_sealed_pending(conn, "agent_conversation", "c1")?);
        Ok(())
    })
    .expect("seal");
}

fn count(conn: &Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |row| row.get(0)).expect("a count")
}

/// `bindLocalVaultToMasterKey` (`vault-key-state.ts:35-57`): the agent records
/// sealed under the old key and the key-scoped sync state go, the verifier
/// moves to the new key, and every other record and queued push stays.
#[test]
fn a_rebind_drops_the_old_keys_agent_records_and_reads_the_feed_again() {
    let (db, _dir) = open("agent-rebind");
    db.call_blocking(|conn| {
        check_verifier(conn, "old")?;
        let conversation = json!({
            "vaultId": "vault-1", "title": "Sealed", "backend": "local",
            "backendModel": null, "trustList": [], "pinned": false,
            "clock": {"peer": 1}, "fieldClocks": {}, "createdAt": NOW, "updatedAt": NOW,
            "deletedAt": null,
        });
        let pulled = remote("agent_conversation", "c1", &conversation);
        apply_page(conn, vec![pulled], NOW, Some(DEVICE), &key())?;
        conn.execute_batch(
            "INSERT INTO outbox (item_type, item_id, op, enqueued_at)
               VALUES ('agent_conversation', 'c1', 'upsert', 1), ('task', 't1', 'upsert', 1);
             INSERT INTO sync_items (item_type, item_id, payload_state, updated_at)
               VALUES ('task', 't1', 'full', 1);
             INSERT INTO sync_quarantine
               (item_type, item_id, signer_device_id, failed_at, attempt_count, last_error)
               VALUES ('note', 'n1', 'peer', 1, 3, 'will not open');
             INSERT INTO meta (key, value) VALUES ('sync.manifest_watermark', '{}');",
        )
        .map_err(failed)?;
        store::write_cursor(conn, RECORD_CURSOR_SCOPE, Some("4200"), NOW)?;
        assert!(verifier_differs(conn, "new")?);
        assert!(!verifier_differs(conn, "old")?);
        assert!(!body_republish::is_pending(conn)?);

        rebind_verifier(conn, "new", NOW)?;

        check_verifier(conn, "new")?;
        assert!(!verifier_differs(conn, "new")?);
        assert!(body_republish::is_pending(conn)?);
        let agent = "IN ('agent_conversation', 'agent_message')";
        assert_eq!(
            count(
                conn,
                &format!("SELECT COUNT(*) FROM sync_items WHERE item_type {agent}")
            ),
            0
        );
        assert_eq!(
            count(
                conn,
                &format!("SELECT COUNT(*) FROM outbox WHERE item_type {agent}")
            ),
            0
        );
        assert_eq!(count(conn, "SELECT COUNT(*) FROM agent_conversations"), 0);
        assert_eq!(count(conn, "SELECT COUNT(*) FROM sync_quarantine"), 0);
        assert_eq!(
            count(
                conn,
                "SELECT COUNT(*) FROM meta WHERE key = 'sync.manifest_watermark'"
            ),
            0
        );
        assert_eq!(store::read_cursor(conn, RECORD_CURSOR_SCOPE)?, None);
        assert_eq!(
            count(conn, "SELECT COUNT(*) FROM outbox WHERE item_type = 'task'"),
            1
        );
        assert_eq!(
            count(
                conn,
                "SELECT COUNT(*) FROM sync_items WHERE item_type = 'task'"
            ),
            1
        );
        Ok(())
    })
    .expect("rebind");
}

/// A vault no key has bound has nothing to rebind, and binding it fresh does
/// not arm key-change republishing or attachment rechecks.
#[test]
fn no_stored_verifier_differs_from_nothing() {
    let (db, _dir) = open("agent-rebind-none");
    db.call_blocking(|conn| {
        assert!(!verifier_differs(conn, "any")?);
        conn.execute_batch(
            "INSERT INTO notes (id, title, file_type, attachment_references, created_at, modified_at)
               VALUES ('n-ref', 'With pic', 'markdown', '[\"att-1\"]', 1, 1);",
        )
        .map_err(failed)?;
        check_verifier(conn, "first")?;
        assert!(!body_republish::is_pending(conn)?);
        assert!(revival::revived(conn)?.is_empty());
        Ok(())
    })
    .expect("read");
}

/// Rebinding arms body republishing and marks every live note, file note, and
/// journal day companion note with attachments for server recheck, skipping
/// plain notes and deleted notes.
#[test]
fn a_rebind_arms_body_republish_and_attachment_recheck_for_live_attached_notes() {
    let (db, _dir) = open("agent-rebind-republish");
    db.call_blocking(|conn| {
        check_verifier(conn, "old")?;
        conn.execute_batch(
            "INSERT INTO notes (id, title, file_type, attachment_id, attachment_references, deleted_at, created_at, modified_at)
               VALUES ('n-ref', 'Ref', 'markdown', NULL, '[\"att-1\"]', NULL, 1, 1),
                      ('n-file', 'Doc', 'pdf', 'att-pdf', NULL, NULL, 1, 1),
                      ('j2026-01-05', '2026-01-05', 'markdown', NULL, '[\"att-day\"]', NULL, 1, 1),
                      ('n-plain', 'Plain', 'markdown', NULL, '[]', NULL, 1, 1),
                      ('n-deleted', 'Gone', 'markdown', 'att-del', '[\"att-del\"]', 100, 1, 1);",
        )
        .map_err(failed)?;

        rebind_verifier(conn, "new", NOW)?;

        assert!(body_republish::is_pending(conn)?);
        assert_eq!(
            revival::revived(conn)?,
            vec!["j2026-01-05", "n-file", "n-ref"]
        );
        Ok(())
    })
    .expect("rebind");
}
