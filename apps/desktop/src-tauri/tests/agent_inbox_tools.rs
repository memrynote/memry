//! The agent's inbox writes (`shell::agent` over `shell::agent_tools`, Step 28, #3545), through a
//! chat turn on a mock app over a real vault: each of Electron's eight inbox write tools
//! (`tools/write-tools.ts:463-575`) asks through the write gate, lands in the inbox the app's
//! `inbox_*` commands write, answers the item as stored, and every window hears it as it hears
//! the command. A delete's card is a `loss` preview and asks every time, even after
//! "always allow".

use std::sync::Arc;

use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore, Store, StoreFactory};
use memry_desktop::services::inbox_items::{CaptureTextInput, InboxItems};
use memry_tauri::events::{
    InboxArchivedEvent, InboxCapturedEvent, InboxSnoozedEvent, InboxUpdatedEvent,
};
use serde_json::{Value, json};
use tauri::Manager as _;
use tauri_specta::Event as _;

use crate::agent_chat::{Chat, Script};
use crate::agent_preview::{pending, preview};
use crate::agent_tools::{cards, chat, heard, write};
use crate::inbox::counted_passes;
use crate::support::WAIT;
use crate::task_push::pushed;

struct Keychain(Store);

impl StoreFactory for Keychain {
    fn build(&self) -> keyring_core::Result<Store> {
        Ok(self.0.clone())
    }
}

/// A chat whose app holds the device identity `agent_preview_diff` opens the inbox with: the
/// signing key the vault's writes use.
fn inbox_chat() -> (Chat, tempfile::TempDir) {
    let chat = chat();
    let keys = tempfile::tempdir().unwrap();
    let keychain = Keychain(keyring_core::mock::Store::new().unwrap());
    let keyring = Arc::new(KeyringStore::with_factory(keychain, None, WAIT));
    let identity = Arc::new(DeviceIdentityStore::with_probe(
        &keyring,
        keys.path(),
        || false,
    ));
    let key = chat
        .mocked
        .store
        .get(SecureStoreKey::DeviceSigningKey)
        .unwrap()
        .unwrap();
    identity.set(SecureStoreKey::DeviceSigningKey, key).unwrap();
    chat.mocked.webview.app_handle().manage(identity);
    (chat, keys)
}

fn items(chat: &Chat) -> InboxItems {
    let open = chat.mocked.session().current().unwrap();
    InboxItems::open(&open, chat.mocked.store.clone()).unwrap()
}

/// A capture made as the app's `inbox_capture_text` makes it.
fn captured(chat: &Chat, title: &str, content: &str) -> String {
    let response = items(chat).capture_text(CaptureTextInput {
        content: content.to_owned(),
        title: Some(title.to_owned()),
        tags: None,
        force: Some(true),
        source: None,
    });
    response.item.unwrap().id
}

/// Answers the card on screen with `decision` and returns what the tool answered.
fn decide(chat: &Chat, conversation: &str, card: &str, decision: Value) -> Value {
    let written = chat.results().len();
    let answer = chat.invoke(
        "agent_approve_tool",
        json!({ "conversationId": conversation, "toolCallId": card, "decision": decision }),
    );
    assert_eq!(answer.unwrap(), json!({ "ok": true }));
    chat.wait("the tool's answer", |chat| chat.results().len() > written);
    chat.results().pop().unwrap()
}

#[test]
fn every_inbox_write_asks_lands_and_is_heard() {
    let chat = chat();
    let captures = heard(&chat, InboxCapturedEvent::NAME);
    let updates = heard(&chat, InboxUpdatedEvent::NAME);
    let snoozes = heard(&chat, InboxSnoozedEvent::NAME);
    let archives = heard(&chat, InboxArchivedEvent::NAME);
    let passes = counted_passes(&chat.mocked);
    let conversation = chat.create();

    let added = write(
        &chat,
        &conversation,
        "vault_add_to_inbox",
        json!({ "source": "agent", "title": "Call Ana", "content": "About the trip" }),
    );
    let id = added["id"].as_str().unwrap().to_owned();
    assert_eq!(added["title"], "Call Ana");
    assert_eq!(added["content"], "About the trip");
    assert_eq!(added["captureSource"], "inline");
    chat.wait("the capture's event", |_| {
        captures
            .lock()
            .unwrap()
            .iter()
            .any(|e| e["item"]["id"] == id.as_str())
    });
    pushed(&passes, 0, "the agent's capture");

    let updated = write(
        &chat,
        &conversation,
        "vault_update_inbox_item",
        json!({ "id": id, "title": "Call Ana today" }),
    );
    assert_eq!(updated["title"], "Call Ana today");
    assert_eq!(updated["content"], "About the trip");
    chat.wait("the update's event", |_| {
        updates
            .lock()
            .unwrap()
            .iter()
            .any(|e| e["changes"]["title"] == "Call Ana today")
    });

    let until = "2099-01-05T00:00:00.000Z";
    let snoozed = write(
        &chat,
        &conversation,
        "vault_snooze_inbox_item",
        json!({ "id": id, "snooze_until": until, "reason": "after the trip" }),
    );
    assert_eq!(snoozed["snoozedUntil"], until);
    assert_eq!(snoozed["snoozeReason"], "after the trip");
    chat.wait("the snooze's event", |_| {
        snoozes
            .lock()
            .unwrap()
            .contains(&json!({ "id": id, "snoozeUntil": until }))
    });

    let tagged = write(
        &chat,
        &conversation,
        "vault_add_inbox_tag",
        json!({ "id": id, "tag": "travel" }),
    );
    assert_eq!(tagged["tags"], json!(["travel"]));
    let untagged = write(
        &chat,
        &conversation,
        "vault_remove_inbox_tag",
        json!({ "id": id, "tag": "travel" }),
    );
    assert_eq!(untagged["tags"], json!([]));

    let archived = write(
        &chat,
        &conversation,
        "vault_archive_inbox_item",
        json!({ "id": id }),
    );
    assert!(archived["archivedAt"].is_string(), "{archived}");
    chat.wait("the archive's event", |_| {
        archives.lock().unwrap().contains(&json!({ "id": id }))
    });
    let unarchived = write(
        &chat,
        &conversation,
        "vault_unarchive_inbox_item",
        json!({ "id": id }),
    );
    assert!(unarchived["archivedAt"].is_null(), "{unarchived}");

    let deleted = write(
        &chat,
        &conversation,
        "vault_delete_inbox_item",
        json!({ "id": id }),
    );
    assert_eq!(deleted, json!({ "id": id }));
    assert!(items(&chat).get(id).unwrap().is_none());
}

#[test]
fn a_write_the_inbox_refuses_is_the_tools_error() {
    let chat = chat();
    let conversation = chat.create();
    let sent = chat.send(
        &conversation,
        "claude_cli",
        Some(Script::Write(
            "vault_archive_inbox_item",
            json!({ "id": "missing" }),
        )),
    );
    let card = chat.card();
    chat.approve(&conversation, &card);
    chat.ended(sent["turnId"].as_str().unwrap());
    let answer = chat.results().pop().unwrap();
    assert_eq!(answer["isError"], true, "{answer}");
    let text = answer["content"][0]["text"].as_str().unwrap();
    let error: Value = serde_json::from_str(text).unwrap();
    assert_eq!(error["code"], "INTERNAL");
    assert_eq!(error["message"], "Item not found");
}

#[test]
fn a_delete_previews_its_loss_and_asks_even_after_always_allow() {
    let (chat, _keys) = inbox_chat();
    let first = captured(&chat, "Trip ideas", "Lisbon in May, then Porto");
    let second = captured(&chat, "Gift list", "Books");
    let conversation = chat.create();

    let card = pending(
        &chat,
        &conversation,
        "vault_delete_inbox_item",
        json!({ "id": first }),
    );
    let item = json!({ "type": "inbox", "id": first, "title": "Trip ideas", "context": null });
    assert_eq!(
        preview(&chat, &conversation, &card).unwrap(),
        json!({
            "title": "Trip ideas",
            "current": "",
            "candidate": "",
            "preview": {
                "kind": "loss",
                "item": item,
                "intent": "delete",
                "fields": [],
                "body": null,
                "loss": ["words:5", "excerpt:Lisbon in May, then Porto"],
                "destructive": true,
            },
        })
    );

    // Deny writes nothing.
    let denied = decide(&chat, &conversation, &card, json!({ "kind": "deny" }));
    assert_eq!(denied["isError"], true, "{denied}");
    assert!(items(&chat).get(first.clone()).unwrap().is_some());

    // "Always allow" lets this delete through, and the next one still asks.
    let card = pending(
        &chat,
        &conversation,
        "vault_delete_inbox_item",
        json!({ "id": first }),
    );
    let always = json!({ "kind": "allow_always", "scope": "vault" });
    let allowed = decide(&chat, &conversation, &card, always);
    assert_ne!(allowed["isError"], true, "{allowed}");
    assert!(items(&chat).get(first).unwrap().is_none());

    let raised = cards(&chat).len();
    write(
        &chat,
        &conversation,
        "vault_delete_inbox_item",
        json!({ "id": second }),
    );
    assert_eq!(cards(&chat).len(), raised + 1);
    assert!(items(&chat).get(second).unwrap().is_none());
}

#[test]
fn inbox_cards_preview_what_each_write_changes() {
    let (chat, _keys) = inbox_chat();
    let id = captured(&chat, "Call Ana", "About the trip");
    let fields = |tool: &'static str, args: Value| {
        let conversation = chat.create();
        let card = pending(&chat, &conversation, tool, args);
        let previewed = preview(&chat, &conversation, &card).unwrap()["preview"].clone();
        (
            previewed["kind"].clone(),
            previewed["fields"].clone(),
            previewed["body"].clone(),
        )
    };

    let conversation = chat.create();
    let card = pending(
        &chat,
        &conversation,
        "vault_add_to_inbox",
        json!({ "source": "agent", "title": "Buy milk", "content": "2 litres" }),
    );
    let added = preview(&chat, &conversation, &card).unwrap()["preview"].clone();
    assert_eq!(added["kind"], "body");
    assert_eq!(added["intent"], "create");
    assert_eq!(
        added["item"],
        json!({ "type": "inbox", "id": null, "title": "Buy milk", "context": "agent" })
    );
    assert_eq!(
        added["body"],
        json!({ "current": "", "candidate": "2 litres" })
    );

    // A title-only update is a fields card; new content is a body diff.
    assert_eq!(
        fields(
            "vault_update_inbox_item",
            json!({ "id": id, "title": "Call Bo" })
        ),
        (
            json!("fields"),
            json!([{ "key": "title", "before": "Call Ana", "after": "Call Bo" }]),
            Value::Null
        )
    );
    assert_eq!(
        fields(
            "vault_update_inbox_item",
            json!({ "id": id, "content": "Flights" })
        ),
        (
            json!("body"),
            json!([]),
            json!({ "current": "About the trip", "candidate": "Flights" })
        )
    );

    let until = "2099-01-05T00:00:00.000Z";
    let (_, rows, _) = fields(
        "vault_snooze_inbox_item",
        json!({ "id": id, "snooze_until": until, "reason": "later" }),
    );
    assert_eq!(
        rows,
        json!([
            { "key": "snoozed_until", "before": null, "after": until },
            { "key": "snooze_reason", "before": null, "after": "later" },
        ])
    );

    let (_, rows, _) = fields("vault_archive_inbox_item", json!({ "id": id }));
    assert_eq!(
        rows,
        json!([{ "key": "archived_at", "before": null, "after": "now" }])
    );
    // Not archived: unarchiving moves nothing.
    let (_, rows, _) = fields("vault_unarchive_inbox_item", json!({ "id": id }));
    assert_eq!(rows, json!([]));

    let (_, rows, _) = fields("vault_add_inbox_tag", json!({ "id": id, "tag": "travel" }));
    assert_eq!(
        rows,
        json!([{ "key": "tags", "before": null, "after": "travel" }])
    );
    let (_, rows, _) = fields(
        "vault_remove_inbox_tag",
        json!({ "id": id, "tag": "travel" }),
    );
    assert_eq!(rows, json!([]));
}
