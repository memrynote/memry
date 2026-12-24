//! `vault_desktop_write`'s steps around the window's write (Step 28, #3545), over a real opened
//! vault and a scripted window: Electron's `withAgentChecklists` (`tools/agent-checklists.ts`),
//! `writeAndReadBack` with `stored` or its warning and `keepLegacyPropertyKeys`
//! (`tools/desktop-api-readback.ts`), and `withCreatedFolders` (`tools/created-folders.ts`). The
//! write gate has approved each call; the window answers as `desktop-api-handler.ts` does.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use memry_core::domain::search::LinkChanges;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::agent::mcp::{
    AskFuture, CallContext, RendererRpc, VaultToolHost as _, WindowReply,
};
use memry_desktop::agent::tools::DesktopToolHost;
use memry_desktop::notes::read;
use serde_json::{Map, Value, json};

use crate::journal_folder::daily;
use crate::vault_env::Env;
use crate::vault_settings::opened_noticing;

type Answer = Box<dyn Fn(&str, &Value) -> Value + Send + Sync>;

/// A window that answers each operation with `answer(operation, args)`'s data, or with the
/// handler's error for a `{"fail": message}` answer, and records what it was asked.
struct Page {
    vault: PathBuf,
    answer: Answer,
    asked: Mutex<Vec<(String, Value)>>,
}

impl RendererRpc for Page {
    fn ask<'a>(&'a self, _: &'a str, _: &'a str, payload: Value, _: Duration) -> AskFuture<'a> {
        let operation = payload["operation"].as_str().unwrap().to_owned();
        let args = payload["args"].clone();
        let data = (self.answer)(&operation, &args);
        // A note write lands its folders, as the app's would.
        if let Some(folder) = data["madeFolder"].as_str() {
            std::fs::create_dir_all(self.vault.join(folder)).unwrap();
        }
        self.asked.lock().unwrap().push((operation, args));
        let reply = match data.get("fail") {
            Some(message) => json!({
                "ok": false,
                "error": { "code": "DESKTOP_API_ERROR", "message": message },
            }),
            None => json!({ "ok": true, "data": data }),
        };
        Box::pin(async move { WindowReply::Answered(reply) })
    }
}

struct App {
    e: Env,
    store: Arc<dyn SecureStore>,
    page: Arc<Page>,
    host: DesktopToolHost,
}

fn app(answer: impl Fn(&str, &Value) -> Value + Send + Sync + 'static) -> App {
    let (e, store, _) = opened_noticing(
        daily("journal"),
        &[
            (
                "Plan.md",
                "---\ntitle: Plan\ncreated: 2024-01-01\nstatus: open\n---\n- [ ] old\n",
            ),
            ("journal/2025-01-02.md", "- [ ] day\n"),
        ],
    );
    let open = e.session.current().unwrap();
    open.search
        .reindex_until(&|| false, &mut LinkChanges::default())
        .unwrap();
    let page = Arc::new(Page {
        vault: e.vault.clone(),
        answer: Box::new(answer),
        asked: Mutex::default(),
    });
    let host = DesktopToolHost::new(e.session.clone(), open.vault_id, store.clone())
        .with_renderer(page.clone());
    App {
        e,
        store,
        page,
        host,
    }
}

impl App {
    async fn write(&self, operation: &str, args: Value) -> Value {
        let ctx = CallContext {
            window: Some("main".into()),
            ..CallContext::default()
        };
        let args = json!({ "operation": operation, "args": args });
        self.host
            .call("vault_desktop_write", args, &ctx)
            .await
            .unwrap()
            .value
    }

    fn asked(&self) -> Vec<(String, Value)> {
        self.page.asked.lock().unwrap().clone()
    }

    fn plan_id(&self) -> String {
        let open = self.e.session.current().unwrap();
        open.vault
            .note_files()
            .listed_by_path("Plan.md")
            .unwrap()
            .unwrap()
            .id
    }

    fn convert_checklists(&self, on: bool) {
        let open = self.e.session.current().unwrap();
        let mut editor = Map::new();
        editor.insert("convertAgentChecklistsToTasks".to_owned(), json!(on));
        let settings = open.vault.app_settings(self.store.clone()).unwrap();
        settings.set_group("editor", editor).unwrap();
    }
}

fn success(_: &str, _: &Value) -> Value {
    json!({ "success": true })
}

#[tokio::test(flavor = "multi_thread")]
async fn a_written_body_marks_only_the_checkbox_lines_it_adds() {
    let app = app(success);
    let id = app.plan_id();
    let content = "- [ ] old\n- [ ] new\n";
    app.write("notes.update", json!([{ "id": id, "content": content }]))
        .await;
    app.write(
        "journal.updateEntry",
        json!([{ "date": "2025-01-02", "content": "- [ ] day\n- [ ] more" }]),
    )
    .await;
    app.write(
        "journal.createEntry",
        json!([{ "date": "2025-01-03", "content": "- [ ] first" }]),
    )
    .await;
    let bodies: Vec<Value> = app
        .asked()
        .into_iter()
        .map(|(_, args)| args[0]["content"].clone())
        .collect();
    assert_eq!(
        bodies,
        [
            json!("- [ ] old\n- [ ] new {check}\n"),
            json!("- [ ] day\n- [ ] more {check}"),
            json!("- [ ] first {check}"),
        ]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn with_the_setting_on_the_body_is_sent_as_written_and_built_bodies_convert() {
    let app = app(success);
    app.convert_checklists(true);
    let id = app.plan_id();
    app.write(
        "notes.update",
        json!([{ "id": id, "content": "- [ ] new" }]),
    )
    .await;
    app.write(
        "notes.create",
        json!([{ "title": "T", "plainChecklists": true }]),
    )
    .await;
    let asked = app.asked();
    assert_eq!(asked[0].1[0]["content"], "- [ ] new");
    assert_eq!(asked[1].1[0]["plainChecklists"], false);

    app.convert_checklists(false);
    app.write("inbox.convertToNote", json!(["i1"])).await;
    assert_eq!(app.asked()[2].1, json!(["i1", { "plainChecklists": true }]));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_write_without_its_record_reads_it_back_into_stored() {
    let app = app(|operation, args| match operation {
        "inbox.get" => json!({ "id": args[0], "archivedAt": "now" }),
        "tags.getAllWithCounts" => json!({ "tags": [{ "name": "renamed", "count": 1 }] }),
        "settings.getTabSettings" => json!({ "fail": "Tabs are unreadable" }),
        _ => json!({ "success": true }),
    });
    assert_eq!(
        app.write("inbox.archive", json!(["i1"])).await,
        json!({ "success": true, "stored": { "id": "i1", "archivedAt": "now" } })
    );
    assert_eq!(
        app.write(
            "tags.renameTag",
            json!([{ "oldName": "a", "newName": " Renamed " }])
        )
        .await,
        json!({ "success": true, "stored": { "name": "renamed", "count": 1 } })
    );
    assert_eq!(
        app.write("settings.setTabSettings", json!([{}])).await,
        json!({
            "success": true,
            "warnings": ["The write landed, but reading it back failed (Tabs are unreadable). \
                          Read the record to see what was stored."],
        })
    );
    let operations: Vec<String> = app
        .asked()
        .into_iter()
        .map(|(operation, _)| operation)
        .collect();
    assert_eq!(
        operations,
        [
            "inbox.archive",
            "inbox.get",
            "tags.renameTag",
            "tags.getAllWithCounts",
            "settings.setTabSettings",
            "settings.getTabSettings",
        ]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_write_is_not_read_back() {
    let app = app(|_, _| json!({ "success": false, "error": "Item not found" }));
    assert_eq!(
        app.write("inbox.archive", json!(["i1"])).await,
        json!({ "success": false, "error": "Item not found" })
    );
    assert_eq!(app.asked().len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn properties_set_keeps_the_notes_legacy_keys() {
    let app = app(success);
    let id = app.plan_id();
    app.write("properties.set", json!([id, { "status": "done" }]))
        .await;
    let open = app.e.session.current().unwrap();
    let frontmatter = read::get(&open, &id, None).unwrap().unwrap().frontmatter;
    let sent = &app.asked()[0].1[1];
    assert_eq!(sent["status"], "done");
    assert_eq!(sent["title"], "Plan");
    assert_eq!(sent["created"], frontmatter["created"]);
    assert!(!sent["created"].is_null(), "{sent}");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_reply_names_the_folders_the_write_created() {
    let app = app(|operation, _| match operation {
        "notes.create" => {
            json!({ "success": true, "note": { "id": "n2" }, "madeFolder": "Projects/New" })
        }
        _ => json!({ "success": true }),
    });
    let reply = app
        .write(
            "notes.create",
            json!([{ "title": "T", "folder": "/Projects/New/" }]),
        )
        .await;
    assert_eq!(
        reply["created_folders"],
        json!(["Projects", "Projects/New"])
    );
    // A filing that ignored its path made none.
    let reply = app
        .write(
            "inbox.file",
            json!([{ "itemId": "i1", "destination": { "path": "Elsewhere" } }]),
        )
        .await;
    assert!(reply.get("created_folders").is_none(), "{reply}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_note_write_replies_with_the_body_the_save_stored() {
    // The window "saves" a body it never writes, so the note keeps `- [ ] old\n`.
    let plan = Arc::new(Mutex::new(String::new()));
    let note_id = plan.clone();
    let app = app(move |operation, args| match operation {
        "notes.update" => json!({
            "warnings": ["earlier"],
            "success": true,
            "note": { "id": args[0]["id"], "content": args[0]["content"] },
        }),
        "notes.create" => json!({
            "success": true,
            "note": { "id": *note_id.lock().unwrap(), "content": args[0]["content"] },
        }),
        _ => json!({ "success": true }),
    });
    let id = app.plan_id();
    *plan.lock().unwrap() = id.clone();
    let warning = |sent: usize| {
        format!(
            "The stored body is not the body this write sent. Sent {sent} bytes, stored 10 bytes. \
             Read it back to see what was stored."
        )
    };

    // The byte count is the body after the checkbox step: `- [ ] old\n- [ ] new {check}`.
    let reply = app
        .write(
            "notes.update",
            json!([{ "id": id, "content": "- [ ] old\n- [ ] new" }]),
        )
        .await;
    assert_eq!(
        reply,
        json!({
            "warnings": ["earlier", warning(27)],
            "success": true,
            "note": { "id": id, "content": "- [ ] old\n" },
        })
    );
    assert_eq!(
        reply.as_object().unwrap().keys().next().unwrap(),
        "warnings"
    );

    let reply = app
        .write(
            "notes.create",
            json!([{ "title": "T", "content": "Hello" }]),
        )
        .await;
    assert_eq!(
        reply,
        json!({
            "warnings": [warning(5)],
            "success": true,
            "note": { "id": id, "content": "- [ ] old\n" },
        })
    );
    assert_eq!(
        reply.as_object().unwrap().keys().next().unwrap(),
        "warnings"
    );

    // A save that stored the body sent adds no warning.
    let reply = app
        .write(
            "notes.update",
            json!([{ "id": id, "content": "- [ ] old" }]),
        )
        .await;
    assert_eq!(
        reply,
        json!({
            "warnings": ["earlier"],
            "success": true,
            "note": { "id": id, "content": "- [ ] old\n" },
        })
    );
}
