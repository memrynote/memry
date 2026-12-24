//! `DesktopToolHost`'s note, folder and journal reads over a real opened and indexed vault
//! (Step 28c4 stage 2, #3545): Electron's reply shapes, each note with its `sync` state, the
//! folder refusal, and no read of another vault after a switch.

use std::sync::Arc;

use memry_core::crdt::body_edit::BlockEdit;
use memry_core::domain::file_text::{ExtractedTextMethod, FileTextOwner, OWN_FILE, TextSource};
use memry_core::domain::journal_ops::reads::DayHeld;
use memry_core::domain::note_files::NoteFileStat;
use memry_core::domain::search::LinkChanges;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::agent::mcp::{CallContext, ToolRegistry};
use memry_desktop::agent::tools::{DesktopToolHost, VAULT_CLOSED};
use serde_json::{Value, json};

use crate::journal_folder::daily;
use crate::vault_env::Env;
use crate::vault_settings::opened_noticing;

pub(crate) struct App {
    pub(crate) e: Env,
    registry: ToolRegistry,
    pub(crate) store: Arc<dyn SecureStore>,
}

pub(crate) fn app() -> App {
    let (e, store, _) = opened_noticing(
        daily("journal"),
        &[
            ("Work/alpha.md", "# Alpha\n\nzebracorn lives here\n"),
            ("Work/Plans/beta.md", "# Beta\n\nzebracorn again\n"),
            ("root.md", "# Root\n\nplain\n"),
            (
                "Work/dated.md",
                "---\ndue: 2026-10-07\nemoji: \u{1f9ea}\n---\nDated body\n",
            ),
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
    pub(crate) async fn reply(&self, tool: &str, args: Value) -> (bool, Value) {
        let (refused, text) = self.reply_text(tool, args).await;
        (refused, serde_json::from_str(&text).unwrap())
    }

    /// The reply's JSON text part as the agent reads it.
    pub(crate) async fn reply_text(&self, tool: &str, args: Value) -> (bool, String) {
        let result = self
            .registry
            .call(tool, args.as_object().cloned(), &CallContext::default())
            .await;
        let value = serde_json::to_value(&result).unwrap();
        let text = value["content"][0]["text"].as_str().unwrap().to_owned();
        (result.is_error == Some(true), text)
    }

    pub(crate) async fn ok(&self, tool: &str, args: Value) -> Value {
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

/// A note search whose index read fails is the tool's error, never an empty list the agent takes
/// for "no such notes".
#[tokio::test(flavor = "multi_thread")]
async fn search_notes_fails_on_an_index_it_cannot_read() {
    let app = app();
    let index = app
        .e
        .session
        .current()
        .unwrap()
        .path
        .join(".memry/core/index.db");
    // A notes table the index keeps by name and no search can read.
    rusqlite::Connection::open(&index)
        .unwrap()
        .execute_batch("DROP TABLE fts_notes; CREATE TABLE fts_notes(x);")
        .unwrap();

    let (refused, error) = app
        .reply("vault_search_notes", json!({ "query": "zebracorn" }))
        .await;
    assert!(refused, "{error}");
    assert_eq!(error["code"], json!("INTERNAL"), "{error}");
    assert!(
        error["message"]
            .as_str()
            .unwrap()
            .starts_with("The search index cannot be read: "),
        "{error}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn list_folder_lists_direct_children_or_everything_below() {
    let app = app();
    let root = app.ok("vault_list_folder", json!({})).await;
    assert_eq!(
        *by_path(&root, "Work"),
        json!({
            "kind": "folder",
            "id": "Work",
            "name": "Work",
            "path": "Work",
            "href": "memry://folder/Work",
            "source_ref": {
                "kind": "folder", "id": "Work", "title": "Work", "href": "memry://folder/Work"
            },
        })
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
async fn vault_reads_after_a_switch_never_read_the_other_vault() {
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
        ("vault_read_note", json!({ "id": "any" })),
        ("vault_view_file", json!({ "id": "any" })),
        ("vault_list_inbox_items", json!({})),
        ("vault_get_inbox_item", json!({ "id": "any" })),
        ("vault_list_canvases", json!({})),
        ("vault_read_canvas", json!({ "id": "any" })),
        ("vault_read_canvas_elements", json!({ "id": "any" })),
    ] {
        let (refused, error) = app.reply(tool, args).await;
        assert!(refused, "{tool}");
        assert_eq!(error["code"], json!("PERMISSION_DENIED"));
        assert_eq!(error["message"], json!(VAULT_CLOSED));
    }
}

impl App {
    pub(crate) fn id_of(&self, path: &str) -> String {
        let open = self.e.session.current().unwrap();
        let listed = open.vault.note_files().listed_by_path(path).unwrap();
        listed.unwrap_or_else(|| panic!("{path} not recorded")).id
    }

    /// No step makes a file note yet (attachments do): its record and row, planted.
    fn plant(&self, path: &str, title: &str, file_type: &str) -> String {
        let open = self.e.session.current().unwrap();
        let id = open
            .vault
            .notes_writer(Arc::clone(&self.store))
            .unwrap()
            .create(title.into(), None)
            .unwrap();
        open.vault
            .note_files()
            .upsert_stat(NoteFileStat {
                note_id: id.clone(),
                path: path.into(),
                file_type: file_type.into(),
                mime_type: None,
                file_size: Some(9),
                content_hash: None,
                file_hash: None,
                indexed_at: 0,
            })
            .unwrap();
        id
    }

    fn save_text(&self, note_id: &str, source: &str, part: u32, text: &str) {
        let open = self.e.session.current().unwrap();
        let of = TextSource::new(FileTextOwner::note(note_id), source);
        open.search
            .save_extracted_text_part(
                of.owner.clone(),
                of.source.clone(),
                part,
                ExtractedTextMethod::PdfText,
                text.to_owned(),
            )
            .unwrap();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn read_note_answers_the_body_fields_attachment_text_and_sync() {
    let app = app();
    let id = app.id_of("Work/dated.md");
    app.save_text(&id, "scan.png", 1, "text in the scan");
    let note = app.ok("vault_read_note", json!({ "id": id })).await;
    assert_eq!(note["id"], json!(id));
    assert_eq!(note["content_markdown"], json!("Dated body\n"), "{note}");
    assert_eq!(note["folder_path"], json!("Work"));
    assert_eq!(note["file_type"], json!("markdown"));
    assert_eq!(note["frontmatter"]["due"], json!("2026-10-07"), "{note}");
    assert_eq!(note["icon"], json!("\u{1f9ea}"));
    assert_eq!(
        note["attachment_text"],
        json!([{ "file": "scan.png", "text": "text in the scan" }])
    );
    assert!(note.get("attachment_text_truncated").is_none());
    assert!(note["sync"]["state"].is_string(), "{note}");

    let (refused, error) = app.reply("vault_read_note", json!({ "id": "nope" })).await;
    assert!(refused);
    assert_eq!(error["code"], json!("NOT_FOUND"));
    assert_eq!(error["message"], json!("Note nope not found"));
}

#[tokio::test(flavor = "multi_thread")]
async fn read_note_pages_a_filed_pdf_and_refuses_audio() {
    let app = app();
    let pdf = app.plant("Work/doc.pdf", "doc", "pdf");
    app.save_text(&pdf, OWN_FILE, 1, "first page");
    app.save_text(&pdf, OWN_FILE, 2, "second page");
    let note = app.ok("vault_read_note", json!({ "id": pdf })).await;
    assert_eq!(note["file_type"], json!("pdf"));
    assert_eq!(note["content_markdown"], json!(""));
    let text = &note["extracted_text"];
    assert_eq!(text["status"], json!("extracting"), "{note}");
    assert_eq!(text["pages_read"], json!(2));
    assert_eq!(
        text["pages"],
        json!([{ "page": 1, "text": "first page" }, { "page": 2, "text": "second page" }])
    );
    assert_eq!(text["next_page"], Value::Null);
    let later = app
        .ok("vault_read_note", json!({ "id": pdf, "from_page": 2 }))
        .await;
    assert_eq!(
        later["extracted_text"]["pages"],
        json!([{ "page": 2, "text": "second page" }])
    );

    let audio = app.plant("clip.mp3", "clip", "audio");
    let (refused, error) = app.reply("vault_read_note", json!({ "id": audio })).await;
    assert!(refused);
    assert_eq!(error["code"], json!("VALIDATION"));
    assert_eq!(error["details"]["file_type"], json!("audio"), "{error}");
}
