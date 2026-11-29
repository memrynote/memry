//! `DesktopToolHost`'s note, folder and journal reads over a real opened and indexed vault
//! (Step 28c4 stage 2, #3545): Electron's reply shapes, each note with its `sync` state, the
//! folder refusal, and no read of another vault after a switch.

use std::sync::Arc;

use memry_core::crdt::body_edit::BlockEdit;
use memry_core::domain::journal_ops::reads::DayHeld;
use memry_core::domain::search::LinkChanges;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::agent::mcp::{CallContext, ToolRegistry};
use memry_desktop::agent::tools::{DesktopToolHost, VAULT_CLOSED};
use serde_json::{Value, json};

use crate::journal_folder::daily;
use crate::vault_env::Env;
use crate::vault_settings::opened_noticing;

struct App {
    e: Env,
    registry: ToolRegistry,
    store: Arc<dyn SecureStore>,
}

fn app() -> App {
    let (e, store, _) = opened_noticing(
        daily("journal"),
        &[
            ("Work/alpha.md", "# Alpha\n\nzebracorn lives here\n"),
            ("Work/Plans/beta.md", "# Beta\n\nzebracorn again\n"),
            ("root.md", "# Root\n\nplain\n"),
            ("journal/2025-01-02.md", "A day\n"),
            ("journal/2025-01-05.md", "Another day\n"),
        ],
    );
    let open = e.session.current().unwrap();
    // The app's note index runs this pass after the walk; the env starts no index service.
    open.search
        .reindex_until(&|| false, &mut LinkChanges::default())
        .unwrap();
    let vault_id = open.vault_id;
    let host = DesktopToolHost::new(e.session.clone(), vault_id, store.clone());
    App {
        e,
        registry: ToolRegistry::new(Arc::new(host)),
        store,
    }
}

impl App {
    async fn reply(&self, tool: &str, args: Value) -> (bool, Value) {
        let result = self
            .registry
            .call(tool, args.as_object().cloned(), &CallContext::default())
            .await;
        let value = serde_json::to_value(&result).unwrap();
        let text: Value =
            serde_json::from_str(value["content"][0]["text"].as_str().unwrap()).unwrap();
        (result.is_error == Some(true), text)
    }

    async fn ok(&self, tool: &str, args: Value) -> Value {
        let (refused, value) = self.reply(tool, args).await;
        assert!(!refused, "{tool}: {value}");
        value
    }
}

fn by_path<'a>(list: &'a Value, path: &str) -> &'a Value {
    list.as_array()
        .unwrap()
        .iter()
        .find(|item| item["path"] == json!(path))
        .unwrap_or_else(|| panic!("{path} not in {list}"))
}

#[tokio::test(flavor = "multi_thread")]
async fn search_notes_answers_electrons_note_summary_with_sync() {
    let app = app();
    let hits = app
        .ok("vault_search_notes", json!({ "query": "zebracorn" }))
        .await;
    let hits = hits.as_array().unwrap();
    assert_eq!(hits.len(), 2, "{hits:?}");
    let alpha = hits
        .iter()
        .find(|hit| hit["title"] == json!("alpha"))
        .unwrap_or_else(|| panic!("{hits:?}"));
    assert_eq!(alpha["folder_path"], json!("Work"));
    assert_eq!(alpha["file_type"], json!("markdown"));
    assert!(alpha["snippet"].as_str().unwrap().contains("zebracorn"));
    assert!(alpha["sync"]["state"].is_string(), "{alpha}");

    let in_plans = app
        .ok(
            "vault_search_notes",
            json!({ "query": "zebracorn", "folder_id": "/Work/Plans/" }),
        )
        .await;
    let titles: Vec<&Value> = in_plans
        .as_array()
        .unwrap()
        .iter()
        .map(|hit| &hit["title"])
        .collect();
    assert_eq!(titles, [&json!("beta")]);
}

#[tokio::test(flavor = "multi_thread")]
async fn list_folder_lists_direct_children_or_everything_below() {
    let app = app();
    let root = app.ok("vault_list_folder", json!({})).await;
    assert_eq!(
        *by_path(&root, "Work"),
        json!({ "kind": "folder", "id": "Work", "name": "Work", "path": "Work" })
    );
    let note = by_path(&root, "root.md");
    assert_eq!(note["kind"], json!("note"));
    assert_eq!(note["file_type"], json!("markdown"));
    assert!(note["sync"]["state"].is_string(), "{note}");
    assert!(
        root.as_array()
            .unwrap()
            .iter()
            .all(|item| item["path"] != json!("Work/alpha.md"))
    );

    let work = app.ok("vault_list_folder", json!({ "path": "Work" })).await;
    by_path(&work, "Work/Plans");
    by_path(&work, "Work/alpha.md");
    assert!(
        work.as_array()
            .unwrap()
            .iter()
            .all(|item| item["path"] != json!("Work/Plans/beta.md"))
    );

    let below = app
        .ok(
            "vault_list_folder",
            json!({ "path": "Work", "recursive": true }),
        )
        .await;
    by_path(&below, "Work/Plans/beta.md");

    let (refused, error) = app
        .reply("vault_list_folder", json!({ "path": "Nope" }))
        .await;
    assert!(refused);
    assert_eq!(error["code"], json!("NOT_FOUND"));
    assert!(
        error["message"]
            .as_str()
            .unwrap()
            .starts_with("Folder not found: Nope.")
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn journal_reads_answer_the_day_and_the_range_newest_first() {
    let app = app();
    let day = app
        .ok("vault_get_journal_entry", json!({ "date": "2025-01-02" }))
        .await;
    assert_eq!(day["date"], json!("2025-01-02"));
    assert_eq!(day["content_markdown"], json!("A day"));
    assert!(day["id"].is_string());
    let none = app
        .ok("vault_get_journal_entry", json!({ "date": "2025-02-01" }))
        .await;
    assert_eq!(none, Value::Null);

    let days = app
        .ok(
            "vault_list_journal_entries",
            json!({ "from": "2025-01-01", "to": "2025-01-31" }),
        )
        .await;
    let dates: Vec<&Value> = days
        .as_array()
        .unwrap()
        .iter()
        .map(|d| &d["date"])
        .collect();
    assert_eq!(dates, [&json!("2025-01-05"), &json!("2025-01-02")]);
    assert_eq!(days[0]["title"], json!("2025-01-05"));
}

/// A day that synced in without a file is not listed, and every listed day reads its content.
#[tokio::test(flavor = "multi_thread")]
async fn journal_list_skips_a_day_with_no_file_and_every_listed_day_reads() {
    let app = app();
    let open = app.e.session.current().unwrap();
    let journal = open.vault.journal(app.store.clone()).unwrap();
    let edit = BlockEdit::InsertParagraph {
        after_block_id: None,
        text: "Synced in.".into(),
        new_block_id: "b-synced".into(),
    };
    journal.edit_day("2025-01-03".into(), edit).unwrap();
    assert!(
        journal
            .calendar_days("2025-01-03", "2025-01-03")
            .unwrap()
            .iter()
            .any(|day| matches!(day.held, DayHeld::Record { .. })),
        "the day is a record with no file"
    );

    let days = app
        .ok(
            "vault_list_journal_entries",
            json!({ "from": "2025-01-01", "to": "2025-01-31" }),
        )
        .await;
    let dates: Vec<&Value> = days
        .as_array()
        .unwrap()
        .iter()
        .map(|d| &d["date"])
        .collect();
    assert_eq!(dates, [&json!("2025-01-05"), &json!("2025-01-02")]);
    for day in days.as_array().unwrap() {
        let read = app
            .ok("vault_get_journal_entry", json!({ "date": day["date"] }))
            .await;
        assert!(read["content_markdown"].is_string(), "{day}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn note_reads_after_a_switch_never_read_the_other_vault() {
    let app = app();
    let other = app.e.vault.parent().unwrap().join("other");
    std::fs::create_dir_all(&other).unwrap();
    app.e.session.switch(&other).unwrap();
    for (tool, args) in [
        ("vault_search_notes", json!({ "query": "zebracorn" })),
        ("vault_list_folder", json!({})),
        ("vault_get_journal_entry", json!({ "date": "2025-01-02" })),
        (
            "vault_list_journal_entries",
            json!({ "from": "2025-01-01", "to": "2025-01-31" }),
        ),
        ("vault_view_file", json!({ "id": "any" })),
    ] {
        let (refused, error) = app.reply(tool, args).await;
        assert!(refused, "{tool}");
        assert_eq!(error["code"], json!("PERMISSION_DENIED"));
        assert_eq!(error["message"], json!(VAULT_CLOSED));
    }
}
