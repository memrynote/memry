//! The Claude Code backend through `agent_send_turn`, over a fake `claude` on PATH and the real
//! vault MCP server (#3545, 28e): the CLI gets Electron's arguments, the prompt on stdin and the
//! turn's capability in a private config file (never on the command line), its stream becomes
//! the reply, a missing or failing CLI ends the turn with Electron's message, and stop kills
//! the CLI and every process it started. The MCP server starts with the vault's agent, is shared
//! by its turns, and stops on close and switch.

use std::io::{Read as _, Write as _};
use std::net::TcpStream;
use std::path::Path;
#[cfg(unix)]
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

#[cfg(unix)]
use memry_desktop::agent::backends::agent_workdir;
use memry_desktop::agent::backends::{CLAUDE, CliBackends, CliConfig};
use memry_desktop::agent::mcp::{McpEndpoint, McpEndpoints as _};
use memry_desktop::agent::runtime::AgentService;
use memry_desktop::session::OpenSource;
use serde_json::{Value, json};
use tauri::Manager as _;

use crate::agent_chat::{Chat, chat_with};

struct Cli {
    chat: Chat,
    /// Holds `bin/` (the PATH), what the fake CLI records, and `agent-workdirs/`.
    #[cfg_attr(windows, allow(dead_code, reason = "kept alive for the fake CLI"))]
    dir: tempfile::TempDir,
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
        claude_config: None,
        agy: None,
    };
    let chat = chat_with(move |service, _| {
        service.serve_mcp(tauri::async_runtime::handle().inner().clone());
        Some(Arc::new(CliBackends::new(config, service.clone())))
    });
    Cli { chat, dir }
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

    fn service(&self) -> Arc<AgentService> {
        Arc::clone(&self.chat.mocked.webview.state::<Arc<AgentService>>())
    }

    /// What a turn starting now would reach.
    fn served(&self) -> Option<McpEndpoint> {
        self.service().endpoint()
    }

    fn endpoint(&self) -> McpEndpoint {
        self.served().expect("a running MCP server")
    }

    #[cfg(unix)]
    fn vault_id(&self) -> String {
        self.service().current().unwrap().vault_id().to_owned()
    }

    /// Closes the vault and opens a new one.
    fn switch(&self) {
        let other = self.chat.mocked.vault.parent().unwrap().join("other");
        std::fs::create_dir_all(&other).unwrap();
        let session = self.chat.mocked.session();
        session.close();
        session.open(&other, OpenSource::Select).unwrap();
    }
}

/// `GET /healthz` with the bearer: the status code, `None` once the port refuses or drops it.
pub(crate) fn health(endpoint: &McpEndpoint) -> Option<u16> {
    let address = endpoint.url.strip_prefix("http://").unwrap();
    let mut stream = TcpStream::connect(address).ok()?;
    stream
        .set_read_timeout(Some(Duration::from_secs(30)))
        .unwrap();
    let request = format!(
        "GET /healthz HTTP/1.1\r\nHost: {address}\r\nAuthorization: Bearer {}\r\nConnection: close\r\n\r\n",
        endpoint.token
    );
    stream.write_all(request.as_bytes()).ok()?;
    let mut response = String::new();
    stream.read_to_string(&mut response).ok()?;
    response.split(' ').nth(1)?.parse().ok()
}

#[test]
fn the_mcp_server_starts_with_the_agent_and_stops_when_its_vault_closes() {
    let cli = cli(None);
    assert_eq!(cli.served(), None, "no agent before the first use");
    // The first use (Electron's `ensureLazyAgentServicesStarted`) starts it; no turn needed.
    cli.chat.create();
    let endpoint = cli.endpoint();
    assert_eq!(health(&endpoint), Some(200));

    cli.chat.mocked.session().close();
    assert_eq!(cli.served(), None);
    cli.chat
        .wait("the old port to close", |_| health(&endpoint).is_none());
}

#[test]
fn a_vault_switch_moves_the_mcp_server_to_the_next_vault() {
    let cli = cli(None);
    cli.chat.create();
    let old = cli.endpoint();

    cli.switch();
    assert_eq!(
        cli.served(),
        None,
        "the next vault's agent starts on its first use"
    );
    cli.chat.create();
    let new = cli.endpoint();
    assert_ne!(new.token, old.token);
    assert_eq!(health(&new), Some(200));
    // Closed, or (should the port come back) refusing the old bearer.
    cli.chat
        .wait("the old server to stop", |_| health(&old) != Some(200));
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
# A one-shot run (the title) has no MCP config: it records itself and answers a title.
case " $* " in *" --mcp-config "*) ;; *)
  printf '%s\n' "$@" > "$OUT/oneshot-argv"; cat > "$OUT/oneshot-stdin"
  echo '{{"type":"stream_event","event":{{"type":"content_block_delta","delta":{{"type":"text_delta","text":"\"Weekly Plan.\""}}}}}}'
  exit 0 ;;
esac
printf '%s\n' "$@" > "$OUT/argv"
pwd -P > "$OUT/cwd"
prev=""
for arg in "$@"; do
  if [ "$prev" = "--mcp-config" ]; then
    cp "$arg" "$OUT/mcp.json"; printf '%s' "$arg" > "$OUT/mcp-path"
    cp "$arg" "$OUT/turn-mcp.$$"
  fi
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
    // The assembled prompt: Electron's header first, the user's message last, no secret.
    let stdin = cli.read("stdin");
    assert!(stdin.starts_with("# Identity\n"));
    assert!(stdin.ends_with("\n\nUser: plan my week"));
    assert!(!stdin.contains(&endpoint.token) && !stdin.contains(grant));
    // The config folder goes with the CLI.
    assert!(!Path::new(&config_path).parent().unwrap().exists());
    let workdir = agent_workdir(&cli.dir.path().join("agent-workdirs"), &cli.vault_id());
    assert_eq!(
        cli.read("cwd").trim(),
        workdir.canonicalize().unwrap().to_str().unwrap()
    );
}

/// `generateTitle` over `spawnClaudeAdapter` with `purpose: 'title'` (`bootstrap.ts:118-173`):
/// the same CLI with no MCP config, no tool and no capability, the title prompt on stdin.
#[cfg(unix)]
#[test]
fn a_first_turn_titles_the_conversation_with_a_tool_free_claude_run() {
    let cli = cli(Some(r#"echo '{"type":"result","result":"Hello"}'"#));
    let conversation = cli.chat.create();
    assert_eq!(cli.turn(&conversation)["outcome"], "completed");
    cli.chat.wait("the title", |chat| {
        chat.title(&conversation) == "Weekly Plan"
    });
    let argv = cli.read("oneshot-argv");
    let argv: Vec<&str> = argv.lines().collect();
    assert_eq!(
        argv,
        [
            "-p",
            "--input-format",
            "text",
            "--output-format",
            "stream-json",
            "--include-partial-messages",
            "--verbose",
            "--strict-mcp-config",
            "--no-session-persistence",
            "--tools",
            "",
            "--effort",
            "xhigh",
        ]
    );
    let stdin = cli.read("oneshot-stdin");
    assert!(stdin.starts_with("Generate a short title for this memrynote Agent Chat"));
    assert!(stdin.ends_with("\n\nUser message: plan my week"));
    let token = cli.endpoint().token;
    assert!(!stdin.contains(&token) && argv.iter().all(|arg| !arg.contains(&token)));
}

#[test]
fn a_missing_cli_ends_the_turn_with_the_install_hint() {
    let cli = cli(None);
    let conversation = cli.chat.create();
    let end = cli.turn(&conversation);
    assert_eq!(end["outcome"], "error");
    assert_eq!(end["message"], CLAUDE.install_hint);
    // The title run fails as the turn did, and the message titles the conversation.
    cli.chat.wait("the title", |chat| {
        chat.title(&conversation) == "plan my week"
    });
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
fn two_turns_at_once_share_one_mcp_server() {
    // Each CLI waits until both run.
    let cli = cli(Some(
        r#"touch "$OUT/started.$$"
while [ "$(ls "$OUT" | grep -c '^started\.')" -lt 2 ]; do sleep 0.05; done
echo '{"type":"result","result":"done"}'"#,
    ));
    let turns: Vec<String> = [cli.chat.create(), cli.chat.create()]
        .iter()
        .map(|conversation| {
            let sent = cli.chat.send(conversation, "claude_cli", None);
            sent["turnId"].as_str().unwrap().to_owned()
        })
        .collect();
    for turn in &turns {
        assert_eq!(cli.chat.ended(turn)["outcome"], "completed");
    }
    let endpoint = cli.endpoint();
    let configs: Vec<Value> = std::fs::read_dir(cli.dir.path())
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .filter(|name| name.starts_with("turn-mcp."))
        .map(|name| serde_json::from_str(&cli.read(&name)).unwrap())
        .collect();
    assert_eq!(configs.len(), 2);
    for config in configs {
        let memry = &config["mcpServers"]["memry"];
        assert_eq!(memry["url"], format!("{}/mcp", endpoint.url));
        assert_eq!(
            memry["headers"]["Authorization"],
            format!("Bearer {}", endpoint.token)
        );
    }
}

#[cfg(unix)]
#[test]
fn closing_the_vault_during_a_turn_leaves_no_mcp_server_running() {
    let cli = cli(Some(
        r#"echo $$ > "$OUT/cli.pid"
exec sleep 600"#,
    ));
    let conversation = cli.chat.create();
    let sent = cli.chat.send(&conversation, "claude_cli", None);
    cli.chat
        .wait("the CLI to start", |_| cli.out("cli.pid").exists());
    let endpoint = cli.endpoint();
    let pid = cli.read("cli.pid").trim().to_owned();

    cli.chat.mocked.session().close();
    assert_eq!(
        cli.chat.ended(sent["turnId"].as_str().unwrap())["outcome"],
        "cancelled"
    );
    assert_eq!(cli.served(), None);
    cli.chat
        .wait("the old port to close", |_| health(&endpoint).is_none());
    cli.chat.wait("the CLI to die", |_| !alive(&pid));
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
    // A one-shot run (the title) has no MCP config: it answers at once.
    let script = format!(
        "@echo off\r\nif \"%~1\"==\"--version\" (\r\n  echo 2.1.5\r\n  exit /b 0\r\n)\r\n\
         echo %*| %SystemRoot%\\System32\\findstr.exe /c:\"--mcp-config\" >nul || exit /b 0\r\n{body}\r\n"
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
         start \"\" /b %SystemRoot%\\System32\\cmd.exe /c \"set MEMRY_FAKE={token}& %SystemRoot%\\System32\\ping.exe -n 600 127.0.0.1 >nul\"\r\n\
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

/// `workdir.test.ts:47`: the vault's agent folder outlives the turn, so what one Claude Code
/// turn wrote there is there for the next.
#[cfg(unix)]
#[test]
fn what_a_claude_turn_wrote_is_there_for_the_next_claude_turn() {
    let cli = cli(Some(
        r#"echo turn >> memory.txt
n=$(wc -l < memory.txt | tr -d ' ')
echo "{\"type\":\"result\",\"result\":\"$n\"}""#,
    ));
    let conversation = cli.chat.create();
    let reply = || {
        let end = cli.turn(&conversation);
        assert_eq!(end["outcome"], "completed", "{end}");
        cli.chat.messages(&conversation).pop().unwrap()["content"]["data"]["text"].clone()
    };
    assert_eq!(reply(), "1");
    assert_eq!(reply(), "2");
}
