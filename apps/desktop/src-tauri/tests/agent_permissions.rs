//! #8083: read-only vault tools run without an approval prompt in both existing and fresh vaults,
//! writes requiring consent reach the user, and explicit denials stay enforced — including under
//! Claude CLI `computer_access` (`--permission-mode dontAsk`), which must still pass
//! `--allowed-tools` for the vault's MCP tools so Claude Code does not auto-deny them.

#[cfg(unix)]
mod unix_claude_permissions {
    use std::io::{Read as _, Write as _};
    use std::net::TcpStream;
    use std::os::unix::fs::PermissionsExt as _;
    use std::path::{Path, PathBuf};
    use std::sync::Arc;
    use std::time::Duration;

    use memry_core::seams::secure_store::SecureStore;
    use memry_desktop::agent::backends::{CliBackends, CliConfig, agent_workdir};
    use memry_desktop::agent::runtime::AgentEvent;
    use memry_desktop::agent::tools::{DesktopToolHost, FileViewer};
    use memry_desktop::services::image_processing::ImageService;
    use memry_desktop::session::{OpenSource, OpenVault, Session};
    use memry_tauri::shell::agent_tools::with_app_tools;
    use serde_json::{Value, json};
    use tauri::test::MockRuntime;
    use tauri::{AppHandle, Manager as _};

    use crate::agent_chat::{Chat, chat_on};

    struct Fixture {
        chat: Chat,
        dir: tempfile::TempDir,
        workdirs: PathBuf,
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

    /// Fake `claude` CLI that records its argv and MCP config and waits until `release` appears,
    /// keeping the turn's write grant live while the test drives the real loopback MCP server.
    fn install_claude(bin: &Path) {
        let out = bin.parent().unwrap().display();
        let script = format!(
            r#"#!/bin/sh
PATH=/bin:/usr/bin
if [ "$1" = "--version" ]; then echo "2.1.5 (Claude Code)"; exit 0; fi
OUT='{out}'
case " $* " in *" --mcp-config "*) ;; *)
  cat > /dev/null
  echo '{{"type":"result","result":"Title"}}'
  exit 0 ;;
esac
cat > /dev/null
printf '%s\n' "$@" > "$OUT/argv"
prev=""
for arg in "$@"; do
  if [ "$prev" = "--mcp-config" ]; then
    cp "$arg" "$OUT/mcp.json"
  fi
  prev="$arg"
done
touch "$OUT/ready"
while [ ! -f "$OUT/release" ]; do sleep 0.02; done
echo '{{"type":"result","result":"Done"}}'
"#
        );
        let path = bin.join("claude");
        std::fs::write(&path, script).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("bin");
        std::fs::create_dir(&bin).unwrap();
        install_claude(&bin);
        let workdirs = dir.path().join("agent-workdirs");
        let config = CliConfig {
            workdirs: workdirs.clone(),
            path: Some(bin.into_os_string()),
            claude_config: None,
            agy: None,
        };
        let chat = chat_on(
            Some(Box::new(|app, open, store| {
                let session = app.state::<Session>().inner().clone();
                Arc::new(tools(app, session, open, store))
            })),
            move |service, _| {
                service.serve_mcp(tauri::async_runtime::handle().inner().clone());
                Some(Arc::new(CliBackends::new(config, service.clone())))
            },
        );
        Fixture {
            chat,
            dir,
            workdirs,
        }
    }

    impl Fixture {
        fn path(&self, name: &str) -> PathBuf {
            self.dir.path().join(name)
        }

        fn clear_turn_files(&self) {
            for name in ["argv", "mcp.json", "ready", "release"] {
                let _ = std::fs::remove_file(self.path(name));
            }
        }

        fn send_with_permissions(&self, conversation: &str, access_mode: &str) -> String {
            self.clear_turn_files();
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
            self.chat
                .wait("the fake claude CLI to record its args", |_| {
                    self.path("ready").exists()
                });
            sent["turnId"].as_str().unwrap().to_owned()
        }

        fn finish_turn(&self, turn_id: &str) {
            std::fs::write(self.path("release"), b"go").unwrap();
            let end = self.chat.ended(turn_id);
            assert_eq!(end["outcome"], "completed", "{end}");
        }

        fn argv(&self) -> Vec<String> {
            std::fs::read_to_string(self.path("argv"))
                .unwrap()
                .lines()
                .map(str::to_owned)
                .collect()
        }

        fn mcp_config(&self) -> Value {
            let text = std::fs::read_to_string(self.path("mcp.json")).unwrap();
            serde_json::from_str(&text).unwrap()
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

    /// Calls `tools/call` on the real loopback MCP server from the turn's `mcp.json`.
    fn mcp_call(mcp_config: &Value, tool: &str, arguments: Value) -> Value {
        let memry = &mcp_config["mcpServers"]["memry"];
        let url = memry["url"].as_str().unwrap();
        let rest = url.strip_prefix("http://").unwrap();
        let (address, path) = rest.split_once('/').unwrap();
        let headers = &memry["headers"];
        let body = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": { "name": tool, "arguments": arguments },
        })
        .to_string();
        let request = format!(
            "POST /{path} HTTP/1.1\r\n\
             Host: {address}\r\n\
             Content-Type: application/json\r\n\
             Accept: application/json, text/event-stream\r\n\
             Authorization: {}\r\n\
             X-Memry-Turn: {}\r\n\
             X-Memry-Window: {}\r\n\
             Content-Length: {}\r\n\
             Connection: close\r\n\r\n\
             {body}",
            headers["Authorization"].as_str().unwrap(),
            headers["X-Memry-Turn"].as_str().unwrap(),
            headers["X-Memry-Window"].as_str().unwrap(),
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
        // Streamable HTTP answers either JSON or SSE `data: {...}` frames.
        let payload = body
            .lines()
            .filter_map(|line| line.strip_prefix("data:"))
            .map(str::trim)
            .find(|data| !data.is_empty())
            .unwrap_or(body.trim());
        let envelope: Value = serde_json::from_str(payload).unwrap();
        envelope["result"].clone()
    }

    /// Simulates Claude Code's `--permission-mode dontAsk` gate: every vault MCP tool the turn
    /// calls must appear in `--allowed-tools` when `dontAsk` is active.
    fn assert_claude_allows_vault_tools(argv: &[String], tools: &[&str]) {
        let allowed = argv
            .iter()
            .position(|arg| arg == "--allowed-tools")
            .and_then(|at| argv.get(at + 1))
            .expect("Claude CLI turn must pass --allowed-tools for vault MCP tools");
        let list: Vec<&str> = allowed.split(',').collect();
        for tool in tools {
            let mcp_name = format!("mcp__memry__{tool}");
            assert!(
                list.contains(&mcp_name.as_str()),
                "{mcp_name} missing from --allowed-tools in argv: {argv:?}"
            );
        }
    }

    /// Runs the #8083 verification matrix on the currently open vault:
    /// 1. Allowed reads (`list`, `get`, `search`, `help`) run without raising an approval card.
    /// 2. Writes requiring consent raise an approval card and land once approved.
    /// 3. Explicit user denials return `PERMISSION_DENIED` and write nothing.
    fn verify_vault_policy(fixture: &Fixture, vault_path: &Path, access_mode: &str) {
        let conversation = fixture.chat.create();
        let turn_id = fixture.send_with_permissions(&conversation, access_mode);
        let argv = fixture.argv();
        let mcp = fixture.mcp_config();

        assert_claude_allows_vault_tools(
            &argv,
            &[
                "vault_list_folder",
                "vault_get_tags",
                "vault_search_notes",
                "memry_help_search",
                "memry_help_read",
                "vault_create_folder",
            ],
        );

        // 1. Read-only queries run immediately with no approval prompt.
        let cards_before = fixture.pending_cards().len();
        for (tool, args) in [
            ("vault_list_folder", json!({})),
            ("vault_get_tags", json!({})),
            ("vault_search_notes", json!({ "query": "vault" })),
            ("memry_help_search", json!({ "query": "notes" })),
        ] {
            let reply = mcp_call(&mcp, tool, args);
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
        let mcp_for_write = mcp.clone();
        let folder_arg = approve_folder.clone();
        let write_call = std::thread::spawn(move || {
            mcp_call(
                &mcp_for_write,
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
        let mcp_for_deny = mcp.clone();
        let deny_arg = deny_folder.clone();
        let deny_call = std::thread::spawn(move || {
            mcp_call(
                &mcp_for_deny,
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
        // Seed existing vault state: a note, persisted computer_access preference, and a
        // pre-existing agent workdir.
        std::fs::write(existing_vault.join("Primary.md"), "# Primary vault note\n").unwrap();
        let session = fixture.chat.mocked.session();
        session
            .registry()
            .config()
            .set_agent_field("accessMode", Some(json!("computer_access")))
            .unwrap();
        let existing_id = session.current().unwrap().vault_id;
        let existing_workdir = agent_workdir(&fixture.workdirs, &existing_id);
        std::fs::create_dir_all(&existing_workdir).unwrap();
        std::fs::write(existing_workdir.join("CLAUDE.md"), "existing memory\n").unwrap();

        verify_vault_policy(&fixture, &existing_vault, "computer_access");
        verify_vault_policy(&fixture, &existing_vault, "vault_only");

        // Switch to a fresh sandbox vault with the same backend and verify identical behavior.
        let fresh_vault = existing_vault.parent().unwrap().join("sandbox-vault");
        std::fs::create_dir_all(&fresh_vault).unwrap();
        session.close();
        session.open(&fresh_vault, OpenSource::Select).unwrap();

        verify_vault_policy(&fixture, &fresh_vault, "computer_access");
        verify_vault_policy(&fixture, &fresh_vault, "vault_only");
    }
}
