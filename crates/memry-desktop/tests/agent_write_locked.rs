//! The agent's note and folder writes against a locked note and a locked folder, through the
//! MCP registry, the write gate and `DesktopToolHost` over a real opened vault (Electron
//! `runtime-approval-vault-locks.test.ts`, #2606): with auto-accept on, or with an "Always
//! allow" for the tool, every write is still refused by the notes owner's lock check as
//! `PERMISSION_DENIED` with the lock's text, the files and records stay as they were, and the
//! same calls write once the locks are gone.

use std::sync::{Arc, Mutex};

use memry_core::domain::vault_locks::TargetKind;
use memry_desktop::agent::mcp::{CallContext, ToolRegistry};
use memry_desktop::agent::runtime::{
    AgentWriteGate, ApprovalLabel, ApproveToolDecision, GateHost, PendingApproval, ToolApprovalMode,
};
use memry_desktop::agent::tools::{DesktopToolHost, NoteWriteEvents, NoteWrites};
use memry_desktop::import::task_writes::ImportWriteEvent;
use memry_desktop::journal::update::DayUpdated;
use memry_desktop::notes::service::NotesService;
use memry_desktop::session::OpenVault;
use memry_desktop::vault::config::VaultConfig;
use rmcp::model::CallToolResult;
use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::journal_folder::daily;
use crate::vault_env::Env;
use crate::vault_settings::opened_noticing;

const CONVERSATION: &str = "conversation-1";
const NOTE_LOCKED: &str = "The owner made this note read-only.";
const FOLDER_LOCKED: &str = "The owner made this folder read-only.";
const HELD: &str = "Work/Held.md";
const HELD_TEXT: &str = "# Held\n\nOwner text.\n";

#[derive(Default)]
struct Trust {
    conversation: Vec<String>,
    vault: Vec<String>,
}

struct Host {
    trust: Mutex<Trust>,
    mode: Mutex<ToolApprovalMode>,
    requested: mpsc::UnboundedSender<PendingApproval>,
}

impl GateHost for Host {
    fn conversation_trust_list(&self, _: &str) -> Option<Vec<String>> {
        Some(self.trust.lock().unwrap().conversation.clone())
    }
    fn add_to_trust_list(&self, _: &str, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn vault_trust_list(&self) -> Vec<String> {
        self.trust.lock().unwrap().vault.clone()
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

struct Quiet;

impl NoteWriteEvents for Quiet {
    fn tags_changed(&self) {}
    fn settings_changed(&self, _: &VaultConfig) {}
    fn app_settings_changed(&self, _: &str, _: Vec<String>) {}
    fn checklist_written(&self, _: ImportWriteEvent) {}
    fn day_saved(&self, _: &OpenVault, _: &VaultConfig, _: bool, _: &DayUpdated) {}
    fn day_deleted(&self, _: &str, _: bool) {}
}

struct App {
    e: Env,
    registry: Arc<ToolRegistry>,
    gate: Arc<AgentWriteGate>,
    host: Arc<Host>,
    requested: mpsc::UnboundedReceiver<PendingApproval>,
    held: String,
}

/// A vault whose `Work/Held.md` is locked by id and whose `Archive` folder is locked.
fn locked_app() -> App {
    let (e, store, _) = opened_noticing(
        daily("journal"),
        &[
            (HELD, HELD_TEXT),
            ("Archive/Old.md", "Old body\n"),
            ("Free.md", "Free body\n"),
        ],
    );
    let open = e.session.current().unwrap();
    let writes = NoteWrites {
        notes: NotesService::new(e.tier.clone(), store.clone()),
        events: Arc::new(Quiet),
    };
    let tools = DesktopToolHost::new(e.session.clone(), open.vault_id, store.clone())
        .with_note_writes(writes);
    let registry = Arc::new(ToolRegistry::new(Arc::new(tools)));
    let (sender, requested) = mpsc::unbounded_channel();
    let host = Arc::new(Host {
        trust: Mutex::default(),
        mode: Mutex::new(ToolApprovalMode::AlwaysAccept),
        requested: sender,
    });
    let gate = Arc::new(AgentWriteGate::new(host.clone()));
    registry.set_write_gate(Some(gate.clone()));
    let held = id_at(&e, HELD);
    let app = App {
        e,
        registry,
        gate,
        host,
        requested,
        held,
    };
    app.lock(TargetKind::Note, &app.held.clone(), true);
    app.lock(TargetKind::Folder, "Archive", true);
    app
}

fn id_at(e: &Env, path: &str) -> String {
    e.rows()
        .into_iter()
        .find(|(_, p)| p == path)
        .unwrap_or_else(|| panic!("no row at {path}"))
        .0
}

/// `(code, message)` of a refused call, or the reply of one that landed.
fn outcome(result: &CallToolResult) -> Result<Value, (String, String)> {
    let text = serde_json::to_value(result).unwrap()["content"][0]["text"]
        .as_str()
        .unwrap()
        .to_owned();
    let body: Value = serde_json::from_str(&text).unwrap_or_else(|_| panic!("{text}"));
    if result.is_error == Some(true) {
        return Err((
            body["code"].as_str().unwrap_or_default().to_owned(),
            body["message"].as_str().unwrap_or_default().to_owned(),
        ));
    }
    Ok(body)
}

fn refusal(message: &str) -> Result<Value, (String, String)> {
    Err(("PERMISSION_DENIED".to_owned(), message.to_owned()))
}

impl App {
    fn lock(&self, kind: TargetKind, target: &str, locked: bool) {
        self.e
            .core()
            .locks()
            .set(kind, target, locked, "device-a")
            .unwrap();
    }

    /// The call's outcome. A call that raises a card (a delete always asks) is approved first,
    /// so the refusal seen is the notes owner's, not the gate's.
    async fn call(&mut self, tool: &str, args: Value) -> Result<Value, (String, String)> {
        let grant = self.gate.mint_turn_write_grant(CONVERSATION);
        let registry = self.registry.clone();
        let ctx = CallContext {
            write_grant: Some(grant.secret().to_owned()),
            window: Some("main".into()),
        };
        let (name, args) = (tool.to_owned(), args.as_object().cloned());
        let mut call = tokio::spawn(async move { registry.call(&name, args, &ctx).await });
        let result = tokio::select! {
            card = self.requested.recv() => {
                let card = card.unwrap();
                assert!(self.gate.resolve_approval(&card.tool_call_id, ApproveToolDecision::Allow));
                call.await.unwrap()
            }
            done = &mut call => done.unwrap(),
        };
        outcome(&result)
    }

    /// Every file under the vault with its bytes, hidden folders left out.
    fn files(&self) -> Vec<(String, Vec<u8>)> {
        let mut found = Vec::new();
        let mut stack = vec![self.e.vault.clone()];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap().flatten() {
                let path = entry.path();
                if entry.file_name().to_string_lossy().starts_with('.') {
                    continue;
                }
                if path.is_dir() {
                    stack.push(path);
                } else {
                    let rel = path.strip_prefix(&self.e.vault).unwrap();
                    found.push((rel.display().to_string(), std::fs::read(&path).unwrap()));
                }
            }
        }
        found.sort();
        found
    }

    /// Every note record's path and content hash.
    fn records(&self) -> Vec<(String, String, Option<String>)> {
        let files = self.e.core().note_files();
        let mut rows: Vec<_> = self
            .e
            .rows()
            .into_iter()
            .map(|(id, path)| {
                let hash = files.by_id(&id).unwrap().unwrap().content_hash;
                (id, path, hash)
            })
            .collect();
        rows.sort();
        rows
    }

    fn exists(&self, rel: &str) -> bool {
        self.e.vault.join(rel).exists()
    }
}

/// Each write tool over the locked note, a note in the locked folder, the locked folder, a
/// folder holding the locked note, and a write into the locked folder.
fn locked_writes(held: &str, old: &str, free: &str) -> Vec<(&'static str, Value, &'static str)> {
    vec![
        (
            "vault_update_note",
            json!({ "id": held, "mode": "append", "content_markdown": "agent text" }),
            NOTE_LOCKED,
        ),
        (
            "vault_update_note",
            json!({ "id": old, "mode": "replace", "content_markdown": "agent text" }),
            NOTE_LOCKED,
        ),
        (
            "vault_rename_note",
            json!({ "id": held, "title": "Renamed" }),
            NOTE_LOCKED,
        ),
        (
            "vault_move_to_folder",
            json!({ "id": held, "folder_path": "Elsewhere" }),
            NOTE_LOCKED,
        ),
        (
            "vault_move_to_folder",
            json!({ "id": free, "folder_path": "Archive" }),
            FOLDER_LOCKED,
        ),
        (
            "vault_create_note",
            json!({ "title": "Into the archive", "content_markdown": "body", "folder_path": "Archive" }),
            FOLDER_LOCKED,
        ),
        (
            "vault_create_folder",
            json!({ "path": "Archive/Sub" }),
            FOLDER_LOCKED,
        ),
        (
            "vault_rename_folder",
            json!({ "old_path": "Archive", "new_path": "Moved" }),
            FOLDER_LOCKED,
        ),
        (
            "vault_rename_folder",
            json!({ "old_path": "Work", "new_path": "Moved" }),
            FOLDER_LOCKED,
        ),
        ("vault_delete_note", json!({ "id": held }), NOTE_LOCKED),
        (
            "vault_delete_folder",
            json!({ "path": "Archive" }),
            FOLDER_LOCKED,
        ),
        (
            "vault_delete_folder",
            json!({ "path": "Work" }),
            FOLDER_LOCKED,
        ),
    ]
}

#[tokio::test(flavor = "multi_thread")]
async fn auto_accept_never_lets_a_write_through_a_locked_note_or_folder() {
    let mut app = locked_app();
    let (old, free) = (id_at(&app.e, "Archive/Old.md"), id_at(&app.e, "Free.md"));
    let (files, records) = (app.files(), app.records());

    for (tool, args, message) in locked_writes(&app.held.clone(), &old, &free) {
        let result = app.call(tool, args.clone()).await;
        assert_eq!(result, refusal(message), "{tool} {args}");
    }

    assert_eq!(app.e.read(HELD), HELD_TEXT);
    assert_eq!(app.files(), files);
    assert_eq!(app.records(), records);
    for gone in ["Moved", "Elsewhere", "Archive/Sub", "Work/Renamed.md"] {
        assert!(!app.exists(gone), "{gone}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_always_allow_in_the_conversation_or_the_vault_still_refuses_a_locked_write() {
    let mut app = locked_app();
    *app.host.mode.lock().unwrap() = ToolApprovalMode::Ask;
    let files = app.files();
    let trusted = ["vault_create_note", "vault_update_note"].map(str::to_owned);

    for in_vault in [false, true] {
        *app.host.trust.lock().unwrap() = match in_vault {
            false => Trust {
                conversation: trusted.to_vec(),
                ..Trust::default()
            },
            true => Trust {
                vault: trusted.to_vec(),
                ..Trust::default()
            },
        };
        let into_archive = app
            .call(
                "vault_create_note",
                json!({ "title": "Into the archive", "content_markdown": "body", "folder_path": "Archive" }),
            )
            .await;
        assert_eq!(into_archive, refusal(FOLDER_LOCKED), "in vault: {in_vault}");
        let held = app.held.clone();
        let update = app
            .call(
                "vault_update_note",
                json!({ "id": held, "mode": "append", "content_markdown": "agent text" }),
            )
            .await;
        assert_eq!(update, refusal(NOTE_LOCKED), "in vault: {in_vault}");
        assert!(
            app.requested.try_recv().is_err(),
            "a trusted tool raised a card"
        );
    }

    assert_eq!(app.files(), files);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_same_writes_land_once_the_locks_are_gone() {
    let mut app = locked_app();
    let held = app.held.clone();
    app.lock(TargetKind::Note, &held, false);
    app.lock(TargetKind::Folder, "Archive", false);
    let free = id_at(&app.e, "Free.md");

    let update = app
        .call(
            "vault_update_note",
            json!({ "id": held, "mode": "append", "content_markdown": "agent text" }),
        )
        .await;
    assert!(update.is_ok(), "{update:?}");
    let text = app.e.read(HELD);
    assert!(text.contains("agent text"), "{text}");

    let landed = [
        (
            "vault_rename_note",
            json!({ "id": held, "title": "Renamed" }),
        ),
        (
            "vault_move_to_folder",
            json!({ "id": free, "folder_path": "Archive" }),
        ),
        (
            "vault_create_note",
            json!({ "title": "Into the archive", "content_markdown": "body", "folder_path": "Archive" }),
        ),
        ("vault_create_folder", json!({ "path": "Archive/Sub" })),
        (
            "vault_rename_folder",
            json!({ "old_path": "Archive", "new_path": "Moved" }),
        ),
        ("vault_delete_note", json!({ "id": held })),
        ("vault_delete_folder", json!({ "path": "Moved" })),
    ];
    for (tool, args) in landed {
        let result = app.call(tool, args.clone()).await;
        assert!(result.is_ok(), "{tool} {args}: {result:?}");
    }

    assert!(!app.exists(HELD));
    assert!(!app.exists("Work/Renamed.md"));
    assert!(!app.exists("Moved"));
    assert!(!app.exists("Archive"));
    assert!(app.e.vault.join("Work").is_dir());
}
