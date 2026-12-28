//! #8083: read-only vault tools run without an approval prompt in both existing and fresh vaults,
//! writes requiring consent reach the user, and explicit denials stay enforced across both
//! `computer_access` and `vault_only` turns over the real loopback MCP server.

use std::io::{Read as _, Write as _};
use std::net::TcpStream;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::agent::chat::{
    AgentAccessMode, AgentBackendId, AgentTurnPermissions, BackendEvent, BackendEvents, BackendRun,
    ChatBackend, ChatBackends,
};
use memry_desktop::agent::mcp::{McpEndpoint, McpEndpoints as _};
use memry_desktop::agent::runtime::{AgentEvent, AgentService};
use memry_desktop::agent::tools::{DesktopToolHost, FileViewer};
use memry_desktop::services::image_processing::ImageService;
use memry_desktop::session::{OpenSource, OpenVault, Session};
use memry_tauri::shell::agent_tools::with_app_tools;
use serde_json::{Value, json};
use tauri::test::MockRuntime;
use tauri::{AppHandle, Manager as _};
use tokio::sync::Notify;

use crate::agent_chat::{Chat, chat_on};

/// Captures a live turn's MCP headers and permissions while holding the turn open so the test
/// drives the real loopback MCP server with the turn's write grant.
struct HoldTurn {
    endpoint: McpEndpoint,
    write_grant: String,
    window_id: String,
    permissions: AgentTurnPermissions,
}

#[derive(Default)]
struct Held {
    turn: Mutex<Option<HoldTurn>>,
    release: Mutex<Option<Arc<Notify>>>,
}

struct LiveClaude {
    service: Arc<AgentService>,
    held: Arc<Held>,
}

#[async_trait]
impl ChatBackend for LiveClaude {
    async fn run_turn(&self, run: BackendRun) -> Result<BackendEvents, String> {
        let endpoint = self
            .service
            .endpoint()
            .ok_or_else(|| "Agent MCP server not running".to_owned())?;
        let release = Arc::new(Notify::new());
        *self.held.release.lock().unwrap() = Some(Arc::clone(&release));
        *self.held.turn.lock().unwrap() = Some(HoldTurn {
            endpoint,
            write_grant: run.write_grant,
            window_id: run.window_id,
            permissions: run.permissions,
        });
        Ok(Box::pin(futures_util::stream::once(async move {
            release.notified().await;
            BackendEvent::AssistantDelta {
                text: "Done".into(),
            }
        })))
    }
}

struct Backends(Arc<LiveClaude>);

impl ChatBackends for Backends {
    fn get(&self, backend: AgentBackendId) -> Option<Arc<dyn ChatBackend>> {
        (backend == AgentBackendId::ClaudeCli).then(|| Arc::clone(&self.0) as Arc<dyn ChatBackend>)
    }
}

struct Fixture {
    chat: Chat,
    held: Arc<Held>,
}

fn tools(
    app: &AppHandle<MockRuntime>,
    session: Session,
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
) -> DesktopToolHost {
    let viewer = FileViewer {
        images: Arc::new(ImageService::new()),
        pdf: None,
    };
    let host = DesktopToolHost::new(session, open.vault_id.clone(), store);
    with_app_tools(app, host, viewer, None)
}

fn fixture() -> Fixture {
    let held = Arc::new(Held::default());
    let held_backend = Arc::clone(&held);
    let chat = chat_on(
        Some(Box::new(|app, open, store| {
            let session = app.state::<Session>().inner().clone();
            Arc::new(tools(app, session, open, store))
        })),
        move |service, _| {
            service.serve_mcp(tauri::async_runtime::handle().inner().clone());
            let backend = Arc::new(LiveClaude {
                service: Arc::clone(service),
                held: held_backend,
            });
            Some(Arc::new(Backends(backend)))
        },
    );
    Fixture { chat, held }
}

impl Fixture {
    fn start_turn(&self, conversation: &str, access_mode: &str) -> (String, HoldTurn) {
        *self.held.turn.lock().unwrap() = None;
        let request = json!({
            "conversationId": conversation,
            "sourceWindowId": "main",
            "text": "list my notes",
            "attachments": [],
            "backendOptions": { "backend": "claude_cli" },
            "permissions": { "accessMode": access_mode, "webSearchEnabled": false },
        });
        let sent = self
            .chat
            .invoke("agent_send_turn", json!({ "request": request }))
            .unwrap();
        assert_eq!(sent["ok"], true, "{sent}");
        self.chat.wait("the turn to reach the backend", |_| {
            self.held.turn.lock().unwrap().is_some()
        });
        let turn = self.held.turn.lock().unwrap().take().unwrap();
        (sent["turnId"].as_str().unwrap().to_owned(), turn)
    }

    fn finish_turn(&self, turn_id: &str) {
        if let Some(release) = self.held.release.lock().unwrap().take() {
            release.notify_one();
        }
        let end = self.chat.ended(turn_id);
        assert_eq!(end["outcome"], "completed", "{end}");
    }

    fn pending_cards(&self) -> Vec<String> {
        self.chat
            .cards
            .lock()
            .unwrap()
            .iter()
            .filter_map(|event| match event {
                AgentEvent::ToolCallPendingApproval { tool_call_id, .. } => {
                    Some(tool_call_id.clone())
                }
                AgentEvent::ToolCallFailed { .. } => None,
            })
            .collect()
    }

    fn deny(&self, conversation: &str, card: &str) {
        let answer = self.chat.invoke(
            "agent_approve_tool",
            json!({
                "conversationId": conversation,
                "toolCallId": card,
                "decision": { "kind": "deny" },
            }),
        );
        assert_eq!(answer.unwrap(), json!({ "ok": true }));
    }
}

/// Calls `tools/call` on the real loopback MCP server with the turn's capability headers.
fn mcp_call(turn: &HoldTurn, tool: &str, arguments: Value) -> Value {
    let address = turn.endpoint.url.strip_prefix("http://").unwrap();
    let body = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": { "name": tool, "arguments": arguments },
    })
    .to_string();
    let request = format!(
        "POST /mcp HTTP/1.1\r\n\
         Host: {address}\r\n\
         Content-Type: application/json\r\n\
         Accept: application/json, text/event-stream\r\n\
         Authorization: Bearer {}\r\n\
         X-Memry-Turn: {}\r\n\
         X-Memry-Window: {}\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\r\n\
         {body}",
        turn.endpoint.token,
        turn.write_grant,
        turn.window_id,
        body.len(),
    );
    let mut stream = TcpStream::connect(address).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(30)))
        .unwrap();
    stream.write_all(request.as_bytes()).unwrap();
    let mut raw = String::new();
    stream.read_to_string(&mut raw).unwrap();
    let (head, body) = raw.split_once("\r\n\r\n").unwrap();
    assert!(head.starts_with("HTTP/1.1 200"), "{head}\n{body}");
    let payload = body
        .lines()
        .filter_map(|line| line.strip_prefix("data:"))
        .map(str::trim)
        .find(|data| !data.is_empty())
        .unwrap_or(body.trim());
    let envelope: Value = serde_json::from_str(payload).unwrap();
    envelope["result"].clone()
}

/// Runs the #8083 verification matrix on the currently open vault:
/// 1. Allowed reads (`list`, `get`, `search`, `help`) run without raising an approval card.
/// 2. Writes requiring consent raise an approval card and land once approved.
/// 3. Explicit user denials return `PERMISSION_DENIED` and write nothing.
fn verify_vault_policy(
    fixture: &Fixture,
    vault_path: &Path,
    access_mode: &str,
    expected_mode: AgentAccessMode,
) {
    let conversation = fixture.chat.create();
    let (turn_id, turn) = fixture.start_turn(&conversation, access_mode);
    assert_eq!(turn.permissions.access_mode, expected_mode);

    // 1. Read-only queries run immediately with no approval prompt.
    let cards_before = fixture.pending_cards().len();
    for (tool, args) in [
        ("vault_list_folder", json!({})),
        ("vault_get_tags", json!({})),
        ("vault_search_notes", json!({ "query": "vault" })),
        ("memry_help_search", json!({ "query": "notes" })),
    ] {
        let reply = mcp_call(&turn, tool, args);
        assert_ne!(
            reply["isError"], true,
            "{access_mode} denied read tool {tool}: {reply}"
        );
    }
    assert_eq!(
        fixture.pending_cards().len(),
        cards_before,
        "read-only tools must never raise an approval prompt"
    );

    // 2. Write requiring consent reaches the user and lands when approved.
    let approve_folder = format!("Approved-{access_mode}");
    let write_turn = HoldTurn {
        endpoint: turn.endpoint.clone(),
        write_grant: turn.write_grant.clone(),
        window_id: turn.window_id.clone(),
        permissions: turn.permissions,
    };
    let folder_arg = approve_folder.clone();
    let write_call = std::thread::spawn(move || {
        mcp_call(
            &write_turn,
            "vault_create_folder",
            json!({ "path": folder_arg }),
        )
    });
    fixture.chat.wait("approval card for allowed write", |_| {
        fixture.pending_cards().len() > cards_before
    });
    let card = fixture.pending_cards().pop().unwrap();
    fixture.chat.approve(&conversation, &card);
    let write_reply = write_call.join().unwrap();
    assert_ne!(write_reply["isError"], true, "{write_reply}");
    assert!(vault_path.join(&approve_folder).exists());

    // 3. Explicit denial stays enforced and writes nothing.
    let cards_before_deny = fixture.pending_cards().len();
    let deny_folder = format!("Denied-{access_mode}");
    let deny_turn = HoldTurn {
        endpoint: turn.endpoint.clone(),
        write_grant: turn.write_grant.clone(),
        window_id: turn.window_id.clone(),
        permissions: turn.permissions,
    };
    let deny_arg = deny_folder.clone();
    let deny_call = std::thread::spawn(move || {
        mcp_call(
            &deny_turn,
            "vault_create_folder",
            json!({ "path": deny_arg }),
        )
    });
    fixture.chat.wait("approval card for denied write", |_| {
        fixture.pending_cards().len() > cards_before_deny
    });
    let deny_card = fixture.pending_cards().pop().unwrap();
    fixture.deny(&conversation, &deny_card);
    let deny_reply = deny_call.join().unwrap();
    assert_eq!(deny_reply["isError"], true, "{deny_reply}");
    let error: Value =
        serde_json::from_str(deny_reply["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(error["code"], "PERMISSION_DENIED", "{error}");
    assert!(!vault_path.join(&deny_folder).exists());

    fixture.finish_turn(&turn_id);
}

#[test]
fn existing_and_fresh_vaults_run_reads_route_approvals_and_enforce_denials() {
    let fixture = fixture();
    let existing_vault = fixture.chat.mocked.vault.clone();
    std::fs::write(existing_vault.join("Primary.md"), "# Primary vault note\n").unwrap();
    let session = fixture.chat.mocked.session();
    session
        .registry()
        .config()
        .set_agent_field("accessMode", Some(json!("computer_access")))
        .unwrap();

    verify_vault_policy(
        &fixture,
        &existing_vault,
        "computer_access",
        AgentAccessMode::ComputerAccess,
    );
    verify_vault_policy(
        &fixture,
        &existing_vault,
        "vault_only",
        AgentAccessMode::VaultOnly,
    );

    let fresh_vault = existing_vault.parent().unwrap().join("sandbox-vault");
    std::fs::create_dir_all(&fresh_vault).unwrap();
    session.close();
    session.open(&fresh_vault, OpenSource::Select).unwrap();

    verify_vault_policy(
        &fixture,
        &fresh_vault,
        "computer_access",
        AgentAccessMode::ComputerAccess,
    );
    verify_vault_policy(
        &fixture,
        &fresh_vault,
        "vault_only",
        AgentAccessMode::VaultOnly,
    );
}
