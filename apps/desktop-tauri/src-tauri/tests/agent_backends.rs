//! The Claude Code backend through `agent_send_turn`, over a fake `claude` on PATH and the real
//! vault MCP server (#3545, 28e): the CLI gets Electron's arguments, the prompt on stdin and the
//! turn's capability in a private config file (never on the command line), its stream becomes
//! the reply, a missing or failing CLI ends the turn with Electron's message, and stop kills
//! the CLI and every process it started.

use std::path::Path;
#[cfg(unix)]
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

#[cfg(unix)]
use memry_desktop::agent::backends::agent_workdir;
use memry_desktop::agent::backends::{CLAUDE, CliBackends, CliConfig};
use memry_desktop::agent::mcp::VaultMcpServer;
#[cfg(unix)]
use memry_desktop::agent::mcp::{McpEndpoint, McpEndpoints as _};
#[cfg(unix)]
use memry_desktop::agent::runtime::AgentService;
use serde_json::{Value, json};
#[cfg(unix)]
use tauri::Manager as _;

use crate::agent_chat::{Chat, chat_with};

struct Cli {
    chat: Chat,
    /// Holds `bin/` (the PATH), what the fake CLI records, and `agent-workdirs/`.
    #[cfg_attr(windows, allow(dead_code, reason = "kept alive for the fake CLI"))]
    dir: tempfile::TempDir,
    #[cfg_attr(windows, allow(dead_code, reason = "read by the Unix tests"))]
    mcp: Arc<VaultMcpServer>,
}

/// A chat whose `claude` is `script` (none: no CLI on PATH).
fn cli(script: Option<&str>) -> Cli {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    if let Some(script) = script {
        install(&bin, script);
    }
    let config = CliConfig {
        workdirs: dir.path().join("agent-workdirs"),
        path: Some(bin.into_os_string()),
    };
    let served: Arc<Mutex<Option<Arc<VaultMcpServer>>>> = Arc::default();
    let slot = Arc::clone(&served);
    let chat = chat_with(move |service, session| {
        let mcp = VaultMcpServer::new(Arc::clone(service));
        mcp.attach(session);
        *slot.lock().unwrap() = Some(Arc::clone(&mcp));
        Some(Arc::new(CliBackends::new(config, mcp)))
    });
    let mcp = served.lock().unwrap().take().unwrap();
    Cli { chat, dir, mcp }
}

impl Cli {
    #[cfg(unix)]
    fn out(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }

    #[cfg(unix)]
    fn read(&self, name: &str) -> String {
        std::fs::read_to_string(self.out(name)).unwrap()
    }

    /// Sends "plan my week" to Claude Code and returns the turn's end.
    fn turn(&self, conversation: &str) -> Value {
        let sent = self.chat.send(conversation, "claude_cli", None);
        self.chat.ended(sent["turnId"].as_str().unwrap())
    }

    #[cfg(unix)]
    fn endpoint(&self) -> McpEndpoint {
        tauri::async_runtime::block_on(self.mcp.endpoint()).expect("a running MCP server")
    }

    #[cfg(unix)]
    fn vault_id(&self) -> String {
        let service = self.chat.mocked.webview.state::<Arc<AgentService>>();
        service.current().unwrap().vault_id().to_owned()
    }
}

#[cfg(unix)]
fn install(bin: &Path, body: &str) {
    use std::os::unix::fs::PermissionsExt as _;
    let out = bin.parent().unwrap().display();
    let script = format!(
        r#"#!/bin/sh
PATH=/bin:/usr/bin
if [ "$1" = "--version" ]; then echo "2.1.5 (Claude Code)"; exit 0; fi
OUT='{out}'
printf '%s\n' "$@" > "$OUT/argv"
pwd -P > "$OUT/cwd"
prev=""
for arg in "$@"; do
  if [ "$prev" = "--mcp-config" ]; then cp "$arg" "$OUT/mcp.json"; printf '%s' "$arg" > "$OUT/mcp-path"; fi
  prev="$arg"
done
cat > "$OUT/stdin"
{body}
"#
    );
    let path = bin.join("claude");
    std::fs::write(&path, script).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

#[cfg(unix)]
#[test]
fn a_claude_turn_streams_the_cli_reply_with_the_capability_off_the_command_line() {
    let cli = cli(Some(
        r#"echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel"}}}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"lo"}}}'
echo '{"type":"result","result":"Hello"}'"#,
    ));
    let conversation = cli.chat.create();
    let end = cli.turn(&conversation);
    assert_eq!(end["outcome"], "completed", "{end}");
    let reply = cli.chat.messages(&conversation).pop().unwrap();
    assert_eq!(reply["role"], "assistant");
    assert_eq!(reply["content"]["data"]["text"], "Hello");

    let endpoint = cli.endpoint();
    let config: Value = serde_json::from_str(&cli.read("mcp.json")).unwrap();
    let memry = &config["mcpServers"]["memry"];
    assert_eq!(memry["type"], "http");
    assert_eq!(memry["url"], format!("{}/mcp", endpoint.url));
    assert_eq!(
        memry["headers"]["Authorization"],
        format!("Bearer {}", endpoint.token)
    );
    assert_eq!(memry["headers"]["X-Memry-Window"], "main");
    let grant = memry["headers"]["X-Memry-Turn"].as_str().unwrap();
    assert_eq!(grant.len(), 64, "a 256-bit capability");

    let config_path = cli.read("mcp-path");
    let argv = cli.read("argv");
    let argv: Vec<&str> = argv.lines().collect();
    let tools = argv[argv
        .iter()
        .position(|arg| *arg == "--allowed-tools")
        .unwrap()
        + 1];
    assert!(
        tools
            .split(',')
            .all(|tool| tool.starts_with("mcp__memry__"))
    );
    let expected = [
        "-p",
        "--input-format",
        "text",
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--verbose",
        "--mcp-config",
        &config_path,
        "--strict-mcp-config",
        "--no-session-persistence",
        "--tools",
        "",
        "--allowed-tools",
        tools,
        "--effort",
        "xhigh",
    ];
    assert_eq!(argv, expected);
    assert!(
        argv.iter()
            .all(|arg| !arg.contains(&endpoint.token) && !arg.contains(grant)),
        "secrets stay off the command line"
    );
    assert_eq!(cli.read("stdin"), "plan my week");
    // The config folder goes with the CLI.
    assert!(!Path::new(&config_path).parent().unwrap().exists());
    let workdir = agent_workdir(&cli.dir.path().join("agent-workdirs"), &cli.vault_id());
    assert_eq!(
        cli.read("cwd").trim(),
        workdir.canonicalize().unwrap().to_str().unwrap()
    );
}

#[test]
fn a_missing_cli_ends_the_turn_with_the_install_hint() {
    let cli = cli(None);
    let conversation = cli.chat.create();
    let end = cli.turn(&conversation);
    assert_eq!(end["outcome"], "error");
    assert_eq!(end["message"], CLAUDE.install_hint);
}

#[cfg(unix)]
#[test]
fn a_cli_that_exits_non_zero_ends_the_turn_with_its_stderr() {
    let cli = cli(Some("echo 'Invalid API key' >&2\nexit 3"));
    let end = cli.turn(&cli.chat.create());
    assert_eq!(end["outcome"], "error");
    assert_eq!(end["message"], "Invalid API key");
}

#[cfg(unix)]
#[test]
fn stop_kills_the_cli_and_every_process_it_started() {
    // The CLI and its child ignore SIGTERM, so only the escalation ends them.
    let cli = cli(Some(
        r#"trap '' TERM
echo '{"type":"result","result":"partial"}'
sleep 600 &
echo $! > "$OUT/child.pid"
echo $$ > "$OUT/cli.pid"
wait"#,
    ));
    let conversation = cli.chat.create();
    let sent = cli.chat.send(&conversation, "claude_cli", None);
    let turn_id = sent["turnId"].as_str().unwrap().to_owned();
    cli.chat
        .wait("the CLI and its child", |_| cli.out("cli.pid").exists());
    let pids = ["cli.pid", "child.pid"].map(|name| cli.read(name).trim().to_owned());
    assert!(pids.iter().all(|pid| alive(pid)));

    let stopped = cli.chat.invoke(
        "agent_cancel_turn",
        json!({ "conversationId": conversation }),
    );
    assert_eq!(stopped.unwrap(), json!({ "ok": true }));
    assert_eq!(cli.chat.ended(&turn_id)["outcome"], "cancelled");
    cli.chat.wait("the process tree to die", |_| {
        pids.iter().all(|pid| !alive(pid))
    });
}

/// Running and not a zombie: a container's init may never reap an orphan.
#[cfg(unix)]
fn alive(pid: &str) -> bool {
    let out = std::process::Command::new("ps")
        .args(["-o", "stat=", "-p", pid])
        .output()
        .unwrap();
    let stat = String::from_utf8_lossy(&out.stdout);
    let stat = stat.trim();
    !stat.is_empty() && !stat.starts_with('Z')
}

#[cfg(windows)]
fn install(bin: &Path, body: &str) {
    let script = format!(
        "@echo off\r\nif \"%~1\"==\"--version\" (\r\n  echo 2.1.5\r\n  exit /b 0\r\n)\r\n{body}\r\n"
    );
    std::fs::write(bin.join("claude.cmd"), script).unwrap();
}

#[cfg(windows)]
#[test]
fn stop_kills_the_cli_and_every_process_it_started() {
    let token = format!("memry-fake-{}", std::process::id());
    let dir = tempfile::tempdir().unwrap();
    let started = dir.path().join("started");
    let cli = cli(Some(&format!(
        "echo {{\"type\":\"result\",\"result\":\"partial\"}}\r\n\
         start \"\" /b %SystemRoot%\\System32\\cmd.exe /c \"rem {token}& %SystemRoot%\\System32\\ping.exe -n 600 127.0.0.1 >nul\"\r\n\
         echo started> \"{}\"\r\n\
         %SystemRoot%\\System32\\ping.exe -n 600 127.0.0.1 >nul",
        started.display()
    )));
    let conversation = cli.chat.create();
    let sent = cli.chat.send(&conversation, "claude_cli", None);
    let turn_id = sent["turnId"].as_str().unwrap().to_owned();
    cli.chat.wait("the CLI and its child", |_| {
        started.exists() && running(&token) > 0
    });

    let stopped = cli.chat.invoke(
        "agent_cancel_turn",
        json!({ "conversationId": conversation }),
    );
    assert_eq!(stopped.unwrap(), json!({ "ok": true }));
    assert_eq!(cli.chat.ended(&turn_id)["outcome"], "cancelled");
    cli.chat
        .wait("the process tree to die", |_| running(&token) == 0);
}

/// Processes whose command line holds `token`.
#[cfg(windows)]
fn running(token: &str) -> usize {
    let query = format!(
        "@(Get-CimInstance Win32_Process | Where-Object {{ $_.CommandLine -like '*{token}*' -and $_.Name -ne 'powershell.exe' }}).Count"
    );
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &query])
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).trim().parse().unwrap()
}
