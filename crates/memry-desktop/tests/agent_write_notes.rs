//! The agent's note and folder writes through the MCP registry, the write gate and
//! `DesktopToolHost` over a real opened vault (Step 28 J2a, #3545): Electron's reply shapes
//! (`tools/write-tools.ts:84-166`), the card each write raises, a delete that asks whatever was
//! trusted, a denied or cancelled write that changes nothing, a path that would leave the vault,
//! typing in an open note that survives a rename, and no write after a vault switch.

use std::path::Path;
use std::sync::{Arc, Mutex};

use memry_core::domain::search::LinkChanges;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::agent::mcp::{CallContext, ToolRegistry};
use memry_desktop::agent::runtime::{
    AgentWriteGate, ApprovalLabel, ApproveToolDecision, DENIED, GateHost, PendingApproval,
    PreviewKind, ToolApprovalMode,
};
use memry_desktop::agent::tools::{DesktopToolHost, NoteWriteEvents, NoteWrites, VAULT_CLOSED};
use memry_desktop::import::task_writes::ImportWriteEvent;
use memry_desktop::notes::service::NotesService;
use memry_desktop::vault::config::VaultConfig;
use rmcp::model::CallToolResult;
use serde_json::{Map, Value, json};
use tokio::sync::mpsc;

use crate::journal_folder::daily;
use crate::tasks_service::draft;
use crate::vault_env::Env;
use crate::vault_settings::opened_noticing;

const CONVERSATION: &str = "conversation-1";

struct Host {
    trusted: Mutex<Vec<String>>,
    mode: Mutex<ToolApprovalMode>,
    requested: mpsc::UnboundedSender<PendingApproval>,
}

impl GateHost for Host {
    fn conversation_trust_list(&self, _: &str) -> Option<Vec<String>> {
        Some(self.trusted.lock().unwrap().clone())
    }
    fn add_to_trust_list(&self, _: &str, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn vault_trust_list(&self) -> Vec<String> {
        self.trusted.lock().unwrap().clone()
    }
    fn grant_vault_tool(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn approval_mode(&self) -> ToolApprovalMode {
        *self.mode.lock().unwrap()
    }
    fn approval_requested(&self, approval: &PendingApproval) {
        let _ = self.requested.send(approval.clone());
    }
    fn approval_failed(&self, _: &PendingApproval, _: &str, _: &str) {}
    fn approval_decided(&self, _: ApprovalLabel) {}
}

#[derive(Default)]
struct Events {
    tags_changed: Mutex<usize>,
    settings: Mutex<Vec<String>>,
    checklist: Mutex<usize>,
}

impl NoteWriteEvents for Events {
    fn tags_changed(&self) {
        *self.tags_changed.lock().unwrap() += 1;
    }
    fn settings_changed(&self, settings: &VaultConfig) {
        self.settings
            .lock()
            .unwrap()
            .push(settings.journal_folder.clone());
    }
    fn checklist_written(&self, _: ImportWriteEvent) {
        *self.checklist.lock().unwrap() += 1;
    }
}

struct App {
    e: Env,
    store: Arc<dyn SecureStore>,
    registry: Arc<ToolRegistry>,
    gate: Arc<AgentWriteGate>,
    host: Arc<Host>,
    events: Arc<Events>,
    requested: mpsc::UnboundedReceiver<PendingApproval>,
}

fn app() -> App {
    let (e, store, _) = opened_noticing(
        daily("journal"),
        &[
            ("Work/alpha.md", "# Alpha\n\nfirst line\n"),
            ("Work/Plans/beta.md", "Beta body\n"),
            ("root.md", "Root body\n"),
        ],
    );
    let open = e.session.current().unwrap();
    open.search
        .reindex_until(&|| false, &mut LinkChanges::default())
        .unwrap();
    let events = Arc::new(Events::default());
    let writes = NoteWrites {
        notes: NotesService::new(e.tier.clone(), store.clone()),
        events: events.clone(),
    };
    let tools = DesktopToolHost::new(e.session.clone(), open.vault_id, store.clone())
        .with_note_writes(writes);
    let registry = Arc::new(ToolRegistry::new(Arc::new(tools)));
    let (sender, requested) = mpsc::unbounded_channel();
    let host = Arc::new(Host {
        trusted: Mutex::default(),
        mode: Mutex::default(),
        requested: sender,
    });
    let gate = Arc::new(AgentWriteGate::new(host.clone()));
    registry.set_write_gate(Some(gate.clone()));
    App {
        e,
        store,
        registry,
        gate,
        host,
        events,
        requested,
    }
}

/// `(code, message)` of a refused call, or the reply of one that landed.
fn outcome(result: &CallToolResult) -> Result<Value, (String, String)> {
    let text = serde_json::to_value(result).unwrap()["content"][0]["text"]
        .as_str()
        .unwrap()
        .to_owned();
    let Ok(body) = serde_json::from_str::<Value>(&text) else {
        // The SDK's own refusal (`MCP error -32602: ...`) is text, not a tool error.
        assert_eq!(result.is_error, Some(true), "{text}");
        return Err(("INPUT".to_owned(), text));
    };
    if result.is_error == Some(true) {
        return Err((
            body["code"].as_str().unwrap_or_default().to_owned(),
            body["message"].as_str().unwrap_or_default().to_owned(),
        ));
    }
    Ok(body)
}

impl App {
    fn spawn(
        &self,
        tool: &str,
        args: Value,
        grant: &str,
    ) -> tokio::task::JoinHandle<CallToolResult> {
        let registry = self.registry.clone();
        let ctx = CallContext {
            write_grant: Some(grant.to_owned()),
            window: Some("main".into()),
        };
        let (tool, args) = (tool.to_owned(), args.as_object().cloned());
        tokio::spawn(async move { registry.call(&tool, args, &ctx).await })
    }

    /// The card the call raised, answered with `decision`, then the call's outcome.
    async fn answered(
        &mut self,
        tool: &str,
        args: Value,
        decision: ApproveToolDecision,
    ) -> (PendingApproval, Result<Value, (String, String)>) {
        let grant = self.gate.mint_turn_write_grant(CONVERSATION);
        let mut call = self.spawn(tool, args, grant.secret());
        let card = tokio::select! {
            card = self.requested.recv() => card.unwrap(),
            done = &mut call => panic!("{tool} ended without a card: {:?}", done.map(|r| outcome(&r))),
        };
        assert!(self.gate.resolve_approval(&card.tool_call_id, decision));
        let result = call.await.unwrap();
        (card, outcome(&result))
    }

    async fn approved(&mut self, tool: &str, args: Value) -> (PreviewKind, Value) {
        let (card, result) = self.answered(tool, args, ApproveToolDecision::Allow).await;
        (
            card.preview_kind,
            result.unwrap_or_else(|e| panic!("{tool}: {e:?}")),
        )
    }

    /// A call auto-accept lets through with no card.
    async fn accepted(&self, tool: &str, args: Value) -> Result<Value, (String, String)> {
        *self.host.mode.lock().unwrap() = ToolApprovalMode::AlwaysAccept;
        let grant = self.gate.mint_turn_write_grant(CONVERSATION);
        let result = self.spawn(tool, args, grant.secret()).await.unwrap();
        *self.host.mode.lock().unwrap() = ToolApprovalMode::Ask;
        outcome(&result)
    }

    fn id_of(&self, path: &str) -> String {
        let open = self.e.session.current().unwrap();
        let listed = open.vault.note_files().listed_by_path(path).unwrap();
        listed.unwrap_or_else(|| panic!("{path} not recorded")).id
    }

    fn exists(&self, rel: &str) -> bool {
        self.e.vault.join(rel).exists()
    }
}

fn keys(value: &Value) -> Vec<&str> {
    value
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect()
}

fn vault_files(root: &Path) -> Vec<String> {
    let mut found = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).unwrap().flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            if path.is_dir() {
                stack.push(path);
            } else {
                found.push(path.strip_prefix(root).unwrap().display().to_string());
            }
        }
    }
    found.sort();
    found
}

#[tokio::test(flavor = "multi_thread")]
async fn each_write_asks_then_lands_through_the_notes_owner_with_electrons_reply() {
    let mut app = app();

    let (kind, folder) = app
        .approved("vault_create_folder", json!({ "path": "/Ideas/" }))
        .await;
    assert_eq!(kind, PreviewKind::Fields);
    assert_eq!(folder, json!({ "path": "Ideas" }));
    assert!(app.e.vault.join("Ideas").is_dir());

    let (kind, note) = app
        .approved(
            "vault_create_note",
            json!({
                "title": "Plan",
                "content_markdown": "Line one\n",
                "folder_path": "Projects/Next",
                "tags": ["work"],
            }),
        )
        .await;
    assert_eq!(kind, PreviewKind::Body);
    assert_eq!(
        keys(&note),
        [
            "id",
            "title",
            "folder_path",
            "tags",
            "properties",
            "body_bytes",
            "body_sha256",
            "created_folders"
        ],
        "{note}"
    );
    assert_eq!(note["title"], json!("Plan"));
    assert_eq!(note["folder_path"], json!("Projects/Next"));
    assert_eq!(note["tags"], json!(["work"]));
    assert_eq!(
        note["created_folders"],
        json!(["Projects", "Projects/Next"])
    );
    assert!(app.exists("Projects/Next/Plan.md"));
    assert_eq!(*app.events.tags_changed.lock().unwrap(), 1);
    let id = note["id"].as_str().unwrap().to_owned();
    assert_eq!(app.id_of("Projects/Next/Plan.md"), id);

    let (kind, renamed) = app
        .approved("vault_rename_note", json!({ "id": id, "title": "Plan B" }))
        .await;
    assert_eq!(kind, PreviewKind::Fields);
    assert_eq!(renamed["id"], json!(id));
    assert_eq!(renamed["title"], json!("Plan B"));
    assert!(app.exists("Projects/Next/Plan B.md"));
    assert!(!app.exists("Projects/Next/Plan.md"));

    let (kind, moved) = app
        .approved(
            "vault_rename_folder",
            json!({ "old_path": "Projects", "new_path": "Archive" }),
        )
        .await;
    assert_eq!(kind, PreviewKind::Fields);
    assert_eq!(moved, json!({ "path": "Archive" }));
    assert!(app.exists("Archive/Next/Plan B.md"));
    assert_eq!(app.id_of("Archive/Next/Plan B.md"), id);

    let (kind, deleted) = app.approved("vault_delete_note", json!({ "id": id })).await;
    assert_eq!(kind, PreviewKind::Loss);
    assert_eq!(deleted, json!({ "id": id }));
    assert!(!app.exists("Archive/Next/Plan B.md"));

    let (kind, gone) = app
        .approved("vault_delete_folder", json!({ "path": "Work" }))
        .await;
    assert_eq!(kind, PreviewKind::Loss);
    assert_eq!(gone, json!({ "path": "Work" }));
    assert!(!app.exists("Work"));
    assert!(app.exists("root.md"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_note_goes_to_the_default_folder_and_its_checklists_stay_plain() {
    let app = app();
    let note = app
        .accepted(
            "vault_create_note",
            json!({ "title": "Todo", "content_markdown": "- [ ] Buy milk\n" }),
        )
        .await
        .unwrap();
    assert!(note.get("created_tasks").is_none(), "{note}");
    assert!(note.get("warnings").is_none(), "{note}");
    let open = app.e.session.current().unwrap();
    let path = open
        .vault
        .note_files()
        .listed_by_id(note["id"].as_str().unwrap())
        .unwrap()
        .unwrap()
        .path;
    let text = std::fs::read_to_string(app.e.vault.join(&path)).unwrap();
    assert!(text.contains("Buy milk"), "{text}");
    assert!(!text.contains("{task:"), "{text}");
}

/// With `convertAgentChecklistsToTasks` on, the agent's checklist lines become tasks in the
/// vault's project and the reply names them (`writeAgentBody`, `tools/agent-checklists.ts:118`;
/// `createdTasksReply`, `:136`). Electron files them into a project
/// (`resolveImportTarget`, `import/_shared/imported-note.ts:41`), so the vault holds one.
#[tokio::test(flavor = "multi_thread")]
async fn with_the_setting_on_a_new_notes_checklist_lines_become_tasks() {
    let app = app();
    let open = app.e.session.current().unwrap();
    open.vault
        .tasks(app.store.clone())
        .unwrap()
        .create_project(draft("Work"))
        .unwrap();
    let mut on = Map::new();
    on.insert("convertAgentChecklistsToTasks".to_owned(), json!(true));
    let settings = open.vault.app_settings(app.store.clone()).unwrap();
    settings.set_group("editor", on).unwrap();
    let note = app
        .accepted(
            "vault_create_note",
            json!({ "title": "Todo", "content_markdown": "- [ ] Buy milk\n" }),
        )
        .await
        .unwrap();
    let created = note["created_tasks"].as_array().expect("created_tasks");
    assert_eq!(created.len(), 1, "{note}");
    assert_eq!(created[0]["title"], json!("Buy milk"));
    let task_id = created[0]["id"].as_str().unwrap();
    let path = open
        .vault
        .note_files()
        .listed_by_id(note["id"].as_str().unwrap())
        .unwrap()
        .unwrap()
        .path;
    let text = std::fs::read_to_string(app.e.vault.join(&path)).unwrap();
    assert!(text.contains(&format!("{{task:{task_id}")), "{text}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_denied_write_changes_nothing() {
    let mut app = app();
    let before = vault_files(&app.e.vault);
    let alpha = app.id_of("Work/alpha.md");
    for (tool, args) in [
        (
            "vault_create_note",
            json!({ "title": "No", "content_markdown": "x" }),
        ),
        ("vault_rename_note", json!({ "id": alpha, "title": "No" })),
        ("vault_delete_note", json!({ "id": alpha })),
        ("vault_create_folder", json!({ "path": "No" })),
        (
            "vault_rename_folder",
            json!({ "old_path": "Work", "new_path": "No" }),
        ),
        ("vault_delete_folder", json!({ "path": "Work" })),
    ] {
        let (_, result) = app.answered(tool, args, ApproveToolDecision::Deny).await;
        assert_eq!(
            result,
            Err(("PERMISSION_DENIED".to_owned(), DENIED.to_owned())),
            "{tool}"
        );
    }
    assert_eq!(vault_files(&app.e.vault), before);
    assert!(!app.exists("No"));
}

/// Kaan's "deletes always ask" (kaan-questions 18-19 Nov): a standing approval of a delete tool,
/// in the conversation or the vault, never skips its card. A trusted create writes with none.
#[tokio::test(flavor = "multi_thread")]
async fn a_delete_asks_even_when_the_tool_is_trusted() {
    let mut app = app();
    *app.host.trusted.lock().unwrap() = [
        "vault_delete_note",
        "vault_delete_folder",
        "vault_create_folder",
    ]
    .map(str::to_owned)
    .to_vec();
    let grant = app.gate.mint_turn_write_grant(CONVERSATION);
    let created = app
        .spawn(
            "vault_create_folder",
            json!({ "path": "Trusted" }),
            grant.secret(),
        )
        .await
        .unwrap();
    assert_eq!(outcome(&created), Ok(json!({ "path": "Trusted" })));
    assert!(app.requested.try_recv().is_err());
    drop(grant);

    let alpha = app.id_of("Work/alpha.md");
    let (kind, _) = app
        .approved("vault_delete_note", json!({ "id": alpha }))
        .await;
    assert_eq!(kind, PreviewKind::Loss);
    let (kind, _) = app
        .approved("vault_delete_folder", json!({ "path": "Trusted" }))
        .await;
    assert_eq!(kind, PreviewKind::Loss);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cancelled_turn_completes_no_pending_write() {
    let mut app = app();
    let grant = app.gate.mint_turn_write_grant(CONVERSATION);
    let alpha = app.id_of("Work/alpha.md");
    let mut call = app.spawn("vault_delete_note", json!({ "id": alpha }), grant.secret());
    let card = tokio::select! {
        card = app.requested.recv() => card.unwrap(),
        _ = &mut call => panic!("no card"),
    };
    app.gate.cancel_turn(CONVERSATION);
    // The user's late answer finds nothing to approve.
    assert!(
        !app.gate
            .resolve_approval(&card.tool_call_id, ApproveToolDecision::Allow)
    );
    let result = outcome(&call.await.unwrap());
    assert_eq!(result.unwrap_err().0, "PERMISSION_DENIED");
    assert!(app.exists("Work/alpha.md"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_path_that_leaves_the_vault_is_refused() {
    let app = app();
    let outside = app.e.vault.parent().unwrap().to_path_buf();
    let before = vault_files(&app.e.vault);
    let alpha = app.id_of("Work/alpha.md");
    // The owner refuses a `..` segment as no folder; a note path that resolves outside is a
    // permission error; the delete's schema refuses it before the gate.
    let invalid = "notes cannot be moved into that folder";
    for (tool, args, code, message) in [
        (
            "vault_create_folder",
            json!({ "path": "../escape" }),
            "INTERNAL",
            invalid,
        ),
        (
            "vault_create_folder",
            json!({ "path": "Work/../../escape" }),
            "INTERNAL",
            invalid,
        ),
        (
            "vault_create_note",
            json!({ "title": "Out", "content_markdown": "x", "folder_path": "../escape" }),
            "PERMISSION_DENIED",
            "the note's file is outside the vault",
        ),
        (
            "vault_rename_folder",
            json!({ "old_path": "Work", "new_path": "../escape" }),
            "INTERNAL",
            invalid,
        ),
        (
            "vault_rename_folder",
            json!({ "old_path": "../", "new_path": "escape" }),
            "INTERNAL",
            invalid,
        ),
    ] {
        let result = app.accepted(tool, args.clone()).await;
        assert_eq!(
            result,
            Err((code.to_owned(), message.to_owned())),
            "{tool} {args}"
        );
    }
    let (code, _) = app
        .accepted("vault_delete_folder", json!({ "path": "../" }))
        .await
        .unwrap_err();
    assert_eq!(code, "INPUT");
    // A title is a name, never a path: it stays in the note's folder.
    let renamed = app
        .accepted(
            "vault_rename_note",
            json!({ "id": alpha, "title": "../../escape" }),
        )
        .await
        .unwrap();
    assert_eq!(renamed["folder_path"], json!("Work"), "{renamed}");
    assert!(!outside.join("escape").exists());
    assert!(!outside.join("escape.md").exists());
    let after = vault_files(&app.e.vault);
    assert!(after.iter().all(|file| !file.contains("..")), "{after:?}");
    assert_eq!(after.len(), before.len());
}

#[tokio::test(flavor = "multi_thread")]
async fn typing_in_an_open_note_survives_the_agents_rename() {
    let mut app = app();
    let root = app.id_of("root.md");
    app.e.edit_in_app(&app.store, &root, "Typed in the editor");
    let (_, renamed) = app
        .approved(
            "vault_rename_note",
            json!({ "id": root, "title": "Renamed" }),
        )
        .await;
    assert_eq!(renamed["title"], json!("Renamed"));
    assert!(app.e.body(&root).contains("Typed in the editor"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_write_after_a_vault_switch_never_writes_the_old_vault() {
    let app = app();
    let old = app.e.vault.clone();
    let before = vault_files(&old);
    let other = old.parent().unwrap().join("other");
    std::fs::create_dir_all(&other).unwrap();
    app.e.session.switch(&other).unwrap();
    for (tool, args) in [
        (
            "vault_create_note",
            json!({ "title": "Late", "content_markdown": "x" }),
        ),
        ("vault_create_folder", json!({ "path": "Late" })),
        ("vault_delete_folder", json!({ "path": "Work" })),
    ] {
        assert_eq!(
            app.accepted(tool, args).await,
            Err(("PERMISSION_DENIED".to_owned(), VAULT_CLOSED.to_owned())),
            "{tool}"
        );
    }
    assert_eq!(vault_files(&old), before);
    assert_eq!(vault_files(&other), Vec::<String>::new());
}

/// A host the app gave no notes owner writes nothing and says the tool is not here.
#[tokio::test(flavor = "multi_thread")]
async fn a_host_without_the_notes_owner_writes_nothing() {
    let app = app();
    let open = app.e.session.current().unwrap();
    let bare = Arc::new(ToolRegistry::new(Arc::new(DesktopToolHost::new(
        app.e.session.clone(),
        open.vault_id,
        app.store.clone(),
    ))));
    bare.set_write_gate(Some(app.gate.clone()));
    *app.host.mode.lock().unwrap() = ToolApprovalMode::AlwaysAccept;
    let grant = app.gate.mint_turn_write_grant(CONVERSATION);
    let ctx = CallContext {
        write_grant: Some(grant.secret().to_owned()),
        window: None,
    };
    let args = json!({ "path": "Nope" }).as_object().cloned();
    let result = bare.call("vault_create_folder", args, &ctx).await;
    assert_eq!(
        outcome(&result),
        Err((
            "INTERNAL".to_owned(),
            "vault_create_folder is not available in this build yet.".to_owned()
        ))
    );
    assert!(!app.exists("Nope"));
}
