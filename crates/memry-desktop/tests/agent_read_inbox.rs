//! `DesktopToolHost`'s inbox reads over a real opened vault (Step 28c4 stage 3, #3545):
//! Electron's `InboxSummary` list, the unread filter, and the `toInboxItem` detail.

use std::sync::Arc;

use memry_core::api::inbox::Inbox;
use memry_desktop::agent::mcp::{CallContext, ToolRegistry};
use memry_desktop::agent::tools::DesktopToolHost;
use serde_json::{Value, json};

use crate::journal_folder::daily;
use crate::vault_env::Env;
use crate::vault_settings::opened_noticing;

struct App {
    _e: Env,
    registry: ToolRegistry,
    inbox: Arc<Inbox>,
    note_id: String,
    link_id: String,
}

fn app() -> App {
    let (e, store, _) = opened_noticing(daily("journal"), &[]);
    let open = e.session.current().unwrap();
    let inbox = open.vault.inbox(Arc::clone(&store)).unwrap();
    let note_id = inbox
        .capture_text("remember the milk".into(), Some("Milk".into()), None, true)
        .unwrap()
        .item
        .id;
    let link_id = inbox
        .capture_link("https://x.com/someone/status/1".into(), None, true)
        .unwrap()
        .item
        .id;
    inbox.mark_viewed(link_id.clone()).unwrap();
    let host = DesktopToolHost::new(e.session.clone(), open.vault_id, store);
    App {
        _e: e,
        registry: ToolRegistry::new(Arc::new(host)),
        inbox,
        note_id,
        link_id,
    }
}

impl App {
    async fn ok(&self, tool: &str, args: Value) -> Value {
        let result = self
            .registry
            .call(tool, args.as_object().cloned(), &CallContext::default())
            .await;
        let value = serde_json::to_value(&result).unwrap();
        let text: Value =
            serde_json::from_str(value["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_ne!(result.is_error, Some(true), "{tool}: {text}");
        text
    }
}

fn ids(list: &Value) -> Vec<&str> {
    let mut ids: Vec<&str> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].as_str().unwrap())
        .collect();
    ids.sort_unstable();
    ids
}

fn by_id<'a>(list: &'a Value, id: &str) -> &'a Value {
    list.as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == json!(id))
        .unwrap_or_else(|| panic!("{id} not in {list}"))
}

#[tokio::test(flavor = "multi_thread")]
async fn list_inbox_items_answers_electrons_summary() {
    let app = app();
    let list = app.ok("vault_list_inbox_items", json!({})).await;
    let mut all = [app.link_id.as_str(), app.note_id.as_str()];
    all.sort_unstable();
    assert_eq!(ids(&list), all);

    let note = by_id(&list, &app.note_id);
    assert_eq!(note["type"], json!("note"));
    assert_eq!(note["title"], json!("Milk"));
    assert_eq!(note["snippet"], json!("remember the milk"));
    assert!(note["captured_at"].is_i64(), "{note}");
    assert!(note.get("visual_type").is_none(), "{note}");

    let link = by_id(&list, &app.link_id);
    assert_eq!(link["visual_type"], json!("twitter"), "{link}");
    assert_eq!(link["source"], json!("https://x.com/someone/status/1"));

    let unread = app
        .ok("vault_list_inbox_items", json!({ "unread_only": true }))
        .await;
    assert_eq!(ids(&unread), [app.note_id.as_str()]);
}

#[tokio::test(flavor = "multi_thread")]
async fn get_inbox_item_answers_the_full_item_or_null() {
    let app = app();
    let item = app
        .ok("vault_get_inbox_item", json!({ "id": app.note_id }))
        .await;
    assert_eq!(item["id"], json!(app.note_id));
    assert_eq!(item["type"], json!("note"));
    assert_eq!(item["content"], json!("remember the milk"));
    assert_eq!(item["processingStatus"], json!("complete"));
    assert_eq!(item["isStale"], json!(false));
    assert_eq!(item["viewedAt"], Value::Null);
    assert_eq!(item["attachmentUrl"], Value::Null);
    assert_eq!(item["tags"], json!([]));
    assert!(item["createdAt"].as_str().unwrap().ends_with('Z'), "{item}");

    let viewed = app
        .ok("vault_get_inbox_item", json!({ "id": app.link_id }))
        .await;
    assert!(viewed["viewedAt"].is_string(), "{viewed}");
    assert_eq!(viewed["processingError"], Value::Null);

    let url = "https://x.com/someone/status/1";
    app.inbox
        .fail_link(app.link_id.clone(), url.into(), "HTTP 500".into())
        .unwrap();
    let failed = app
        .ok("vault_get_inbox_item", json!({ "id": app.link_id }))
        .await;
    assert_eq!(failed["processingStatus"], json!("failed"));
    assert_eq!(failed["processingError"], json!("HTTP 500"));

    let none = app
        .ok("vault_get_inbox_item", json!({ "id": "nope" }))
        .await;
    assert_eq!(none, Value::Null);
}
