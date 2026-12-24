//! The Antigravity CLI backend through `agent_send_turn`, over a fake `agy` on PATH and the real
//! vault MCP server (#3545, 28e): each turn registers `<app> --mcp-bridge` in agy's
//! `mcp_config.json` without touching the user's other servers, the CLI gets Electron's
//! arguments, the prompt as one stream-json line on stdin and the turn's capability only in its
//! environment; the bridge agy launches from that file relays JSON-RPC to the vault server; its
//! stream becomes the reply and tool calls. The app binary's `--mcp-bridge` is a shipped stdio
//! contract, tested on every OS.

use std::io::Write as _;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Arc;

#[cfg(unix)]
use memry_desktop::agent::backends::AGY;
use memry_desktop::agent::backends::{AgyPaths, CliBackends, CliConfig};
use memry_desktop::agent::mcp::McpEndpoints as _;
use memry_desktop::agent::runtime::AgentService;
use serde_json::{Value, json};
use tauri::Manager as _;

use crate::agent_chat::{Chat, chat_with};

const BRIDGE: &str = env!("CARGO_BIN_EXE_memry-tauri");

struct Agy {
    chat: Chat,
    /// Holds `bin/` (the PATH), `gemini/` (agy's config root), what the fake CLI records, and
    /// `agent-workdirs/`.
    dir: tempfile::TempDir,
}

/// A chat whose `agy` reports `version` and then runs `script` (none: no `agy` on PATH).
fn agy(version: &str, script: Option<&str>) -> Agy {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    if let Some(script) = script {
        install(&bin, version, script);
    }
    let config = CliConfig {
        workdirs: dir.path().join("agent-workdirs"),
        path: Some(bin.into_os_string()),
        claude_config: None,
        agy: Some(AgyPaths {
            config_root: dir.path().join("gemini"),
            bridge: BRIDGE.into(),
        }),
    };
    let chat = chat_with(move |service, _| {
        service.serve_mcp(tauri::async_runtime::handle().inner().clone());
        Some(Arc::new(CliBackends::new(config, service.clone())))
    });
    Agy { chat, dir }
}

impl Agy {
    #[cfg(unix)]
    fn read(&self, name: &str) -> String {
        std::fs::read_to_string(self.dir.path().join(name)).unwrap()
    }

    #[cfg(unix)]
    fn mcp_config(&self) -> std::path::PathBuf {
        self.dir.path().join("gemini/config/mcp_config.json")
    }

    #[cfg(unix)]
    fn turn(&self, text: &str) -> (String, Value) {
        let conversation = self.chat.create();
        self.chat.show(&conversation);
        let sent =
            self.chat
                .send_text(&conversation, json!({ "backend": "antigravity_cli" }), text);
        let end = self.chat.ended(sent["turnId"].as_str().unwrap());
        (conversation, end)
    }

    fn service(&self) -> Arc<AgentService> {
        Arc::clone(&self.chat.mocked.webview.state::<Arc<AgentService>>())
    }
}

#[cfg(unix)]
fn install(bin: &Path, version: &str, body: &str) {
    use std::os::unix::fs::PermissionsExt as _;
    let out = bin.parent().unwrap().display();
    let script = format!(
        r#"#!/bin/sh
PATH=/bin:/usr/bin
OUT='{out}'
if [ "$1" = "--version" ]; then echo "agy {version}"; exit 0; fi
# A title run (no turn): recorded apart, answered with a title.
if [ -z "$MEMRY_AGENT_TURN" ]; then
  printf '%s\0' "$@" > "$OUT/title-argv"
  printf '%s' "$MEMRY_MCP_URL$MEMRY_AGENT_TOKEN$MEMRY_AGENT_WINDOW" > "$OUT/title-env"
  cat > "$OUT/title-stdin"
  echo '{{"event":"step_update","step_update":{{"step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"Weekly plan"}}}}'
  echo '{{"event":"result","result":{{"status":"SUCCESS","response":"Weekly plan"}}}}'
  exit 0
fi
printf '%s\0' "$@" > "$OUT/argv"
printf '%s\n%s\n%s\n%s\n' "$MEMRY_MCP_URL" "$MEMRY_AGENT_TOKEN" "$MEMRY_AGENT_TURN" "$MEMRY_AGENT_WINDOW" > "$OUT/env"
cat > "$OUT/stdin"
{body}
"#
    );
    let path = bin.join("agy");
    std::fs::write(&path, script).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

/// The `agy` turns run on Unix only: a fake `agy.cmd` would test cmd.exe, not the backend.
#[cfg(windows)]
fn install(_bin: &Path, _version: &str, _body: &str) {}

/// What agy does with its MCP config: launch the `memry` entry's command with its arguments
/// and speak JSON-RPC over its stdio, with the environment agy was given.
#[cfg(unix)]
const RELAY: &str = r#"
CONFIG="$OUT/gemini/config/mcp_config.json"
COMMAND=$(sed -n '/"memry": {/,/}/s/^ *"command": "\(.*\)",$/\1/p' "$CONFIG")
ARG=$(sed -n '/"memry": {/,/}/s/^ *"\(--[a-z-]*\)"$/\1/p' "$CONFIG")
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"agy","version":"1.2.7"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | "$COMMAND" "$ARG" > "$OUT/bridge" 2> "$OUT/bridge-err"
echo '{"event":"init","init":{"cwd":"/tmp","tools":["call_mcp_tool"],"permission_mode":"request-review"}}'
echo '{"event":"step_update","step_update":{"step_index":4,"state":"ACTIVE","step_type":"tool","tool_name":"call_mcp_tool","tool_info":{"parameters":{"Arguments":{"limit":5},"ServerName":"memry","ToolName":"vault_list_tasks"}}}}'
echo '{"event":"step_update","step_update":{"step_index":4,"state":"DONE","step_type":"tool","tool_name":"call_mcp_tool","tool_info":{"parameters":{},"output":"{\"tasks\":[]}"}}}'
echo '{"event":"step_update","step_update":{"step_index":5,"state":"ACTIVE","step_type":"agent_response","text_delta":"Hello"}}'
echo '{"event":"result","result":{"status":"SUCCESS","response":"Hello"}}'
"#;

#[cfg(unix)]
#[test]
fn an_agy_turn_registers_the_bridge_relays_through_it_and_streams_the_reply() {
    let agy = agy("1.2.7", Some(RELAY));
    // The user's own servers, in agy's comment-tolerant format.
    std::fs::create_dir_all(agy.mcp_config().parent().unwrap()).unwrap();
    std::fs::write(
        agy.mcp_config(),
        "{\n  // mine\n  \"mcpServers\": { \"linter\": { \"command\": \"npx\", \"args\": [\"linter\"] }, }\n}",
    )
    .unwrap();

    let (conversation, end) = agy.turn("plan my week");
    assert_eq!(end["outcome"], "completed", "{end}");

    let messages = agy.chat.messages(&conversation);
    let reply = messages
        .iter()
        .find(|message| message["role"] == "assistant")
        .expect("the reply is kept");
    assert_eq!(reply["content"]["data"]["text"], "Hello");
    let tool = messages
        .iter()
        .find(|message| message["role"] == "tool_call")
        .expect("the tool call is kept");
    assert_eq!(tool["content"]["data"]["tool"], "vault_list_tasks");
    assert_eq!(tool["content"]["data"]["status"], "output-available");

    // The config: the user's server kept, ours added with no secret in it.
    let config: Value =
        serde_json::from_str(&std::fs::read_to_string(agy.mcp_config()).unwrap()).unwrap();
    assert_eq!(
        config["mcpServers"]["linter"],
        json!({ "command": "npx", "args": ["linter"] })
    );
    assert_eq!(
        config["mcpServers"]["memry"],
        json!({ "command": BRIDGE, "args": ["--mcp-bridge"], "env": {}, "memryManaged": true })
    );
    let project = agy
        .dir
        .path()
        .join("gemini/config/projects/memry-agent-vault.json");
    assert!(project.exists());

    // Electron's arguments; the prompt and the capability never on the command line.
    let endpoint = agy.service().endpoint().expect("a running MCP server");
    let argv = agy.read("argv");
    let argv: Vec<&str> = argv.strip_suffix('\0').unwrap().split('\0').collect();
    assert_eq!(
        argv,
        [
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--disable-slash-commands",
            "--project",
            "memry-agent-vault",
        ]
    );
    let env = agy.read("env");
    let env: Vec<&str> = env.lines().collect();
    assert_eq!(env[0], format!("{}/mcp", endpoint.url));
    assert_eq!(env[1], endpoint.token);
    assert_eq!(env[2].len(), 64, "a 256-bit capability");
    assert_eq!(env[3], "main");
    let stdin = agy.read("stdin");
    assert!(stdin.ends_with('\n') && stdin.matches('\n').count() == 1);
    let stdin: Value = serde_json::from_str(&stdin).unwrap();
    assert_eq!(stdin["event"], "user");
    let prompt = stdin["message"]["content"].as_str().unwrap();
    assert!(prompt.starts_with("# Identity\n"));
    assert!(prompt.ends_with("\n\nUser: plan my week"));

    // The bridge agy launched from the config reached the vault server with the turn's
    // capability: one reply per request, none for the notification, stdout carrying JSON only.
    let bridge = agy.read("bridge");
    let replies: Vec<Value> = bridge
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(replies.len(), 2, "{bridge}\n{}", agy.read("bridge-err"));
    assert_eq!(replies[0]["id"], 1);
    assert_eq!(replies[0]["result"]["serverInfo"]["name"], "memry-vault");
    assert_eq!(replies[1]["id"], 2);
    assert_eq!(replies[1]["result"]["tools"].as_array().unwrap().len(), 75);

    // The first turn's title comes from a one-shot agy run: vault-only project, no turn
    // environment, the title prompt on stdin.
    agy.chat.wait("the agy title", |chat| {
        chat.title(&conversation) == "Weekly plan"
    });
    let title_argv = agy.read("title-argv");
    assert_eq!(title_argv.split('\0').nth(6), Some("memry-agent-vault"));
    assert_eq!(agy.read("title-env"), "");
    let title: Value = serde_json::from_str(&agy.read("title-stdin")).unwrap();
    assert!(
        title["message"]["content"]
            .as_str()
            .unwrap()
            .starts_with("Generate a short title")
    );
}

#[cfg(unix)]
#[test]
fn a_second_turn_leaves_the_config_as_it_is() {
    let agy = agy(
        "1.2.7",
        Some(r#"echo '{"event":"result","result":{"status":"SUCCESS","response":"ok"}}'"#),
    );
    agy.turn("one");
    let first = std::fs::read_to_string(agy.mcp_config()).unwrap();
    let modified = std::fs::metadata(agy.mcp_config())
        .unwrap()
        .modified()
        .unwrap();
    agy.turn("two");
    assert_eq!(std::fs::read_to_string(agy.mcp_config()).unwrap(), first);
    assert_eq!(
        std::fs::metadata(agy.mcp_config())
            .unwrap()
            .modified()
            .unwrap(),
        modified
    );
}

#[cfg(unix)]
#[test]
fn an_unparsable_config_fails_the_turn_untouched_and_agy_never_runs() {
    let agy = agy("1.2.7", Some("echo never"));
    std::fs::create_dir_all(agy.mcp_config().parent().unwrap()).unwrap();
    std::fs::write(agy.mcp_config(), "{ \"mcpServers\": ").unwrap();

    let (_, end) = agy.turn("hello");

    assert_eq!(end["outcome"], "error", "{end}");
    let message = end["message"].as_str().unwrap();
    assert!(message.contains("could not be read"), "{message}");
    assert!(message.contains("mcp_config.json"), "{message}");
    assert!(!agy.dir.path().join("argv").exists());
    assert_eq!(
        std::fs::read_to_string(agy.mcp_config()).unwrap(),
        "{ \"mcpServers\": "
    );
}

#[cfg(unix)]
#[test]
fn an_agy_below_1_2_7_is_refused_with_the_install_hint() {
    let agy = agy("1.2.6", Some("echo never"));
    let (_, end) = agy.turn("hello");
    assert_eq!(end["outcome"], "error", "{end}");
    assert_eq!(end["message"], AGY.install_hint);
    assert!(!agy.dir.path().join("argv").exists());
}

/// Runs `<app> --mcp-bridge` with `env`, writes `input` to its stdin and returns its stdout
/// lines, parsed.
fn run_bridge(env: &[(&str, &str)], input: &str) -> Vec<Value> {
    let mut command = Command::new(BRIDGE);
    command
        .arg("--mcp-bridge")
        .env_remove("MEMRY_MCP_URL")
        .env_remove("MEMRY_AGENT_TOKEN")
        .env_remove("MEMRY_AGENT_TURN")
        .env_remove("MEMRY_AGENT_WINDOW")
        .envs(env.iter().copied())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command.spawn().unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

#[test]
fn the_app_binary_answers_as_an_mcp_bridge_with_no_turn() {
    let replies = run_bridge(
        &[],
        "{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"tools/list\"}\nnot json\n",
    );
    assert_eq!(
        replies,
        [
            json!({ "jsonrpc": "2.0", "id": 4, "error": { "code": -32000, "message": "Memry is not running an agent turn, so its vault tools are unavailable in this session." } }),
            json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Parse error" } }),
        ]
    );
}

#[test]
fn the_app_binary_bridges_to_a_running_vault_server() {
    let agy = agy("1.2.7", None);
    agy.chat.create();
    let endpoint = agy.service().endpoint().expect("a running MCP server");
    // agy's config is written by a turn that spawns agy (`agy-spawn.ts:57`), never by the
    // agent starting.
    assert!(!agy.dir.path().join("gemini").exists());
    let url = format!("{}/mcp", endpoint.url);

    let replies = run_bridge(
        &[
            ("MEMRY_MCP_URL", &url),
            ("MEMRY_AGENT_TOKEN", &endpoint.token),
        ],
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}\n",
    );
    assert_eq!(replies.len(), 1);
    assert_eq!(replies[0]["result"]["tools"].as_array().unwrap().len(), 75);

    let refused = run_bridge(
        &[("MEMRY_MCP_URL", &url), ("MEMRY_AGENT_TOKEN", "stale")],
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\"}\n",
    );
    assert_eq!(
        refused,
        [
            json!({ "jsonrpc": "2.0", "id": 2, "error": { "code": -32000, "message": "Memry responded 401" } })
        ]
    );
}

/// `workdir.test.ts:68`: the vault's agent folder outlives the turn, so what one Antigravity
/// turn wrote there is there for the next.
#[cfg(unix)]
#[test]
fn what_an_agy_turn_wrote_is_there_for_the_next_agy_turn() {
    let agy = agy(
        "1.2.7",
        Some(
            r#"echo turn >> memory.txt
n=$(wc -l < memory.txt | tr -d ' ')
echo "{\"event\":\"step_update\",\"step_update\":{\"step_index\":1,\"state\":\"ACTIVE\",\"step_type\":\"agent_response\",\"text_delta\":\"$n\"}}"
echo "{\"event\":\"result\",\"result\":{\"status\":\"SUCCESS\",\"response\":\"$n\"}}""#,
        ),
    );
    let reply = || {
        let (conversation, end) = agy.turn("hi");
        assert_eq!(end["outcome"], "completed", "{end}");
        agy.chat.messages(&conversation).pop().unwrap()["content"]["data"]["text"].clone()
    };
    assert_eq!(reply(), "1");
    assert_eq!(reply(), "2");
}
