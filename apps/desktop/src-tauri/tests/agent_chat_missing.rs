//! A turn only writes into a conversation that is live in the open vault (#3545 Design, #7303):
//! `agent_send_turn` on an id that was never created, or on a conversation sync tombstoned,
//! is refused with `conversation_missing` before a message is written or queued for a paid
//! account. A live conversation still runs and queues its messages.

use memry_core::seams::secure_store::SecureStoreKey;
use memry_desktop::session::Session;
use memry_tauri::events::{AgentMessageUpsertedEvent, AgentTurnEndedEvent};
use serde_json::{Value, json};
use tauri::Manager;
use tauri_specta::Event;

use crate::agent_chat::{Chat, Script, chat, delta};

const REFUSED: &str =
    "This conversation no longer exists. It may have been deleted on another device.";

fn scalar(chat: &Chat, sql: String) -> i64 {
    let session = chat.mocked.webview.state::<Session>();
    let vault = session.current().expect("an open vault").vault;
    vault
        .db_handle()
        .call_blocking(move |conn| Ok(conn.query_row(&sql, [], |row| row.get(0)).unwrap()))
        .unwrap()
}

fn messages_of(chat: &Chat, conversation: &str) -> i64 {
    scalar(
        chat,
        format!("SELECT COUNT(*) FROM agent_messages WHERE conversation_id = '{conversation}'"),
    )
}

fn queued_messages(chat: &Chat) -> i64 {
    scalar(
        chat,
        "SELECT COUNT(*) FROM outbox WHERE item_type = 'agent_message'".to_owned(),
    )
}

/// Applies a tombstone to the projection the way a pulled delete lands: nothing is queued.
fn tombstone(chat: &Chat, conversation: &str) {
    let sql = format!("UPDATE agent_conversations SET deleted_at = 1 WHERE id = '{conversation}'");
    let session = chat.mocked.webview.state::<Session>();
    let vault = session.current().expect("an open vault").vault;
    let changed = vault
        .db_handle()
        .call_blocking(move |conn| Ok(conn.execute(&sql, []).unwrap()))
        .unwrap();
    assert_eq!(changed, 1);
}

fn assert_refused(chat: &Chat, sent: &Value, conversation: &str) {
    assert_eq!(
        sent,
        &json!({ "ok": false, "error": REFUSED, "reason": "conversation_missing" })
    );
    assert_eq!(messages_of(chat, conversation), 0);
}

#[test]
fn a_turn_on_a_conversation_that_is_not_live_writes_and_queues_nothing() {
    let chat = chat();
    // With the vault key the records are on disk, where a paid write is queued.
    chat.mocked
        .store
        .set(SecureStoreKey::MasterKey, vec![9u8; 32])
        .unwrap();
    chat.paid.send_replace(true);
    let gone = chat.create();
    tombstone(&chat, &gone);

    let never = chat.send("no-such-conversation", "claude_cli", None);
    assert_refused(&chat, &never, "no-such-conversation");
    let deleted = chat.send(&gone, "claude_cli", None);
    assert_refused(&chat, &deleted, &gone);
    assert_eq!(queued_messages(&chat), 0);
    assert!(chat.named(AgentMessageUpsertedEvent::NAME).is_empty());
    assert!(chat.named(AgentTurnEndedEvent::NAME).is_empty());

    let live = chat.create();
    chat.queue(Script::Events(vec![delta("ok")]));
    let sent = chat.send(&live, "claude_cli", None);
    assert_eq!(sent["ok"], true);
    let end = chat.ended(sent["turnId"].as_str().unwrap());
    assert_eq!(end["outcome"], "completed");
    assert_eq!(messages_of(&chat, &live), 2);
    assert_eq!(
        queued_messages(&chat),
        2,
        "a paid account queues both messages"
    );
}
