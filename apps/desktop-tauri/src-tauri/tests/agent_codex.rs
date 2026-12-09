//! The Codex CLI backend through `agent_send_turn`, over a fake `codex` on PATH and the real
//! vault MCP server (#3545, 28e): the CLI gets Electron's arguments, the turn's capability only
//! in its environment, the prompt as its last argument up to 20 000 UTF-16 units and on stdin
//! past that or through a Windows `.cmd` shim; its JSONL becomes the streamed reply and tool
//! calls; a CLI below 0.130.0 is refused with Electron's message; stop kills the CLI and every
//! process it started.

use std::path::{Path, PathBuf};
use std::sync::Arc;

#[cfg(unix)]
use memry_desktop::agent::backends::{ARGV_PROMPT_LIMIT, CODEX, agent_workdir};
use memry_desktop::agent::backends::{CliBackends, CliConfig};
#[cfg(unix)]
use memry_desktop::agent::mcp::McpEndpoints as _;
#[cfg(unix)]
use memry_desktop::agent::runtime::AgentService;
use serde_json::{Value, json};
#[cfg(unix)]
use tauri::Manager as _;

use crate::agent_chat::{Chat, chat_with};

struct Codex {
    chat: Chat,
    /// Holds `bin/` (the PATH), what the fake CLI records, and `agent-workdirs/`.
    dir: tempfile::TempDir,
}

/// A chat whose `codex` reports `version` and then runs `script`.
fn codex(version: &str, script: &str) -> Codex {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    install(&bin, version, script);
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
    Codex { chat, dir }
}

impl Codex {
    fn out(&self, name: &str) -> PathBuf {
        self.dir.path().join(name)
    }

    fn read(&self, name: &str) -> String {
        std::fs::read_to_string(self.out(name)).unwrap()
    }

    /// Sends `text` to Codex with `options` in a new conversation and returns the turn's end.
    fn turn(&self, options: Value, text: &str) -> Value {
        let conversation = self.chat.create();
        let mut options = options;
        options["backend"] = json!("codex_cli");
        let sent = self.chat.send_text(&conversation, options, text);
        self.chat.ended(sent["turnId"].as_str().unwrap())
    }

    #[cfg(unix)]
    fn service(&self) -> Arc<AgentService> {
        Arc::clone(&self.chat.mocked.webview.state::<Arc<AgentService>>())
    }

    /// The arguments the fake CLI was run with last.
    #[cfg(unix)]
    fn argv(&self) -> Vec<String> {
        let argv = self.read("argv");
        let argv = argv.strip_suffix('\0').unwrap_or(&argv);
        argv.split('\0').map(str::to_owned).collect()
    }
}

#[cfg(unix)]
fn install(bin: &Path, version: &str, body: &str) {
    use std::os::unix::fs::PermissionsExt as _;
    let out = bin.parent().unwrap().display();
    // Codex prints its version on stderr. Every run records the turn's capability variables.
    let script = format!(
        r#"#!/bin/sh
PATH=/bin:/usr/bin
OUT='{out}'
if [ "$1" = "--version" ]; then
  printf '%s' "$MEMRY_AGENT_TOKEN$MEMRY_AGENT_TURN$MEMRY_AGENT_WINDOW" > "$OUT/version-env"
  echo "codex-cli {version}" >&2; exit 0
fi
# A one-shot run (the title) reaches no MCP server: it records itself and answers a title.
case "$*" in *mcp_servers.memry.url*) ;; *)
  printf '%s\0' "$@" > "$OUT/oneshot-argv"
  printf '%s\n%s\n%s\n' "$MEMRY_AGENT_TOKEN" "$MEMRY_AGENT_TURN" "$MEMRY_AGENT_WINDOW" > "$OUT/oneshot-env"
  echo '{{"type":"item.completed","item":{{"id":"m1","type":"agent_message","text":"Codex Week"}}}}'
  exit 0 ;;
esac
printf '%s\0' "$@" > "$OUT/argv"
printf '%s\n%s\n%s\n' "$MEMRY_AGENT_TOKEN" "$MEMRY_AGENT_TURN" "$MEMRY_AGENT_WINDOW" > "$OUT/env"
cat > "$OUT/stdin"
{body}
"#
    );
    let path = bin.join("codex");
    std::fs::write(&path, script).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

#[cfg(unix)]
const REPLY: &str = r#"echo '{"type":"thread.started","thread_id":"t1"}'
echo '{"type":"turn.started"}'
echo '{"type":"item.completed","item":{"id":"r1","type":"reasoning","text":"Looking"}}'
echo '{"type":"item.started","item":{"id":"call_1","type":"mcp_tool_call","server":"memry","tool":"vault_list_tasks","arguments":{"limit":5},"status":"in_progress"}}'
echo '{"type":"item.completed","item":{"id":"call_1","type":"mcp_tool_call","server":"memry","tool":"vault_list_tasks","arguments":{"limit":5},"result":{"tasks":[]},"status":"completed"}}'
echo '{"type":"item.completed","item":{"id":"m1","type":"agent_message","text":"Hello"}}'
echo '{"type":"turn.completed","usage":{}}'"#;

#[cfg(unix)]
#[test]
fn a_codex_turn_streams_text_and_tool_calls_with_the_capability_only_in_its_env() {
    let codex = codex("0.130.0", REPLY);
    let conversation = codex.chat.create();
    codex.chat.show(&conversation);
    let sent = codex.chat.send_text(
        &conversation,
        json!({ "backend": "codex_cli" }),
        "plan my week",
    );
    let end = codex.chat.ended(sent["turnId"].as_str().unwrap());
    assert_eq!(end["outcome"], "completed", "{end}");

    let messages = codex.chat.messages(&conversation);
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
    let kinds: Vec<String> = codex
        .chat
        .streams
        .lock()
        .unwrap()
        .iter()
        .map(|(_, event)| event["kind"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(
        kinds,
        [
            "assistant_reasoning_delta",
            "tool_call_started",
            "tool_call_completed",
            "assistant_text_delta",
        ]
    );

    let endpoint = codex.service().endpoint().expect("a running MCP server");
    let vault_id = codex.service().current().unwrap().vault_id().to_owned();
    let workdir = agent_workdir(&codex.dir.path().join("agent-workdirs"), &vault_id);
    let argv = codex.argv();
    let expected = [
        "--ask-for-approval",
        "never",
        "--disable",
        "shell_tool",
        "--disable",
        "apply_patch_freeform",
        "exec",
        "--json",
        "--sandbox",
        "read-only",
        "--ephemeral",
        "--ignore-user-config",
        "--ignore-rules",
        "--skip-git-repo-check",
        "-C",
        workdir.to_str().unwrap(),
        "-c",
        "model_reasoning_effort=\"medium\"",
        "-c",
        &format!("mcp_servers.memry.url=\"{}/mcp\"", endpoint.url),
        "-c",
        "mcp_servers.memry.bearer_token_env_var=\"MEMRY_AGENT_TOKEN\"",
        "-c",
        "mcp_servers.memry.env_http_headers={\"X-Memry-Turn\"=\"MEMRY_AGENT_TURN\",\"X-Memry-Window\"=\"MEMRY_AGENT_WINDOW\"}",
        "-c",
        "mcp_servers.memry.default_tools_approval_mode=\"approve\"",
        "--",
    ];
    let (prompt, options) = argv.split_last().unwrap();
    assert_eq!(options, expected);
    // The assembled prompt: Electron's header first, the user's message last.
    assert!(prompt.starts_with("# Identity\n"));
    assert!(prompt.ends_with("\n\nUser: plan my week"));
    let env = codex.read("env");
    let env: Vec<&str> = env.lines().collect();
    assert_eq!(env[0], endpoint.token);
    assert_eq!(env[1].len(), 64, "a 256-bit capability");
    assert_eq!(env[2], "main");
    assert!(
        argv.iter()
            .all(|arg| !arg.contains(&endpoint.token) && !arg.contains(env[1])),
        "secrets stay off the command line"
    );
    assert_eq!(
        codex.read("stdin"),
        "",
        "the prompt went on the command line"
    );
    assert_eq!(
        codex.read("version-env"),
        "",
        "the version probe never sees the capability"
    );
}

/// `generateTitle` over `spawnCodexAdapter` with `purpose: 'title'` (`bootstrap.ts:176-230`):
/// the turn's model and effort, the default permissions, no MCP server and no capability.
#[cfg(unix)]
#[test]
fn a_first_turn_titles_the_conversation_with_a_tool_free_codex_run() {
    let codex = codex("0.130.0", REPLY);
    let conversation = codex.chat.create();
    let options = json!({ "backend": "codex_cli", "reasoningEffort": "high", "model": "gpt-5.5" });
    let sent = codex.chat.send_text(&conversation, options, "plan my week");
    let end = codex.chat.ended(sent["turnId"].as_str().unwrap());
    assert_eq!(end["outcome"], "completed", "{end}");
    codex.chat.wait("the title", |chat| {
        chat.title(&conversation) == "Codex Week"
    });

    let vault_id = codex.service().current().unwrap().vault_id().to_owned();
    let workdir = agent_workdir(&codex.dir.path().join("agent-workdirs"), &vault_id);
    let argv = codex.read("oneshot-argv");
    let argv: Vec<&str> = argv.strip_suffix('\0').unwrap().split('\0').collect();
    let (prompt, options) = argv.split_last().unwrap();
    assert_eq!(
        options,
        [
            "--ask-for-approval",
            "never",
            "--disable",
            "shell_tool",
            "--disable",
            "apply_patch_freeform",
            "exec",
            "--json",
            "--sandbox",
            "read-only",
            "--ephemeral",
            "--ignore-user-config",
            "--ignore-rules",
            "--skip-git-repo-check",
            "-C",
            workdir.to_str().unwrap(),
            "-c",
            "model_reasoning_effort=\"high\"",
            "--model",
            "gpt-5.5",
            "--",
        ]
    );
    assert!(prompt.starts_with("Generate a short title for this memrynote Agent Chat"));
    assert!(prompt.ends_with("\n\nUser message: plan my week"));
    assert_eq!(codex.read("oneshot-env"), "\n\n\n", "no capability");
}

#[cfg(unix)]
#[test]
fn the_prompt_goes_on_stdin_past_20000_utf16_units() {
    let codex = codex(
        "0.130.0",
        r#"echo '{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}'"#,
    );
    let options = json!({ "reasoningEffort": "xhigh", "model": "gpt-5.5" });
    // The CLI gets the assembled prompt, so the probe measures what wraps the user's text.
    assert_eq!(codex.turn(options.clone(), "a")["outcome"], "completed");
    let wrapper = codex.argv().last().unwrap().encode_utf16().count() - 1;
    let room = ARGV_PROMPT_LIMIT - wrapper;
    // Two UTF-16 units each: the limit is counted in units, not characters or bytes.
    let at_limit = format!("{}{}", "😀".repeat(room / 2), "a".repeat(room % 2));
    assert_eq!(
        codex.turn(options.clone(), &at_limit)["outcome"],
        "completed"
    );
    let argv = codex.argv();
    let prompt = argv.last().unwrap();
    // `assert!`, not `assert_eq!`: a failure prints no 40 KB prompt.
    assert!(
        prompt.ends_with(&format!("\n\nUser: {at_limit}")),
        "the prompt is the last argument"
    );
    assert_eq!(prompt.encode_utf16().count(), ARGV_PROMPT_LIMIT);
    assert!(argv.windows(2).any(|pair| pair == ["--model", "gpt-5.5"]));
    assert!(argv.contains(&"model_reasoning_effort=\"xhigh\"".to_owned()));
    assert_eq!(codex.read("stdin"), "");

    let past_limit = format!("{at_limit}a");
    assert_eq!(codex.turn(options, &past_limit)["outcome"], "completed");
    let argv = codex.argv();
    assert_eq!(argv.last().unwrap(), "-");
    assert!(
        argv.iter().all(|arg| !arg.contains('😀')),
        "the prompt is off the command line"
    );
    let stdin = codex.read("stdin");
    assert!(
        stdin.ends_with(&format!("\n\nUser: {past_limit}")),
        "the prompt is on stdin"
    );
    assert_eq!(stdin.encode_utf16().count(), ARGV_PROMPT_LIMIT + 1);
}

/// A prompt that reads as a flag (`- buy milk` is a markdown bullet), a subcommand or the stdin
/// marker still reaches Codex as the prompt. The fake parses its arguments as `codex exec` does:
/// the prompt follows `--`, and `-` reads it from stdin.
#[cfg(unix)]
#[test]
fn a_prompt_that_looks_like_an_option_reaches_codex_as_the_prompt() {
    let codex = codex(
        "0.130.0",
        r#"prev=; last=
for arg; do prev=$last; last=$arg; done
if [ "$prev" != "--" ]; then echo "error: unexpected argument '$last' found" >&2; exit 2; fi
if [ "$last" = "-" ]; then cp "$OUT/stdin" "$OUT/prompt"; else printf '%s' "$last" > "$OUT/prompt"; fi
echo '{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}'"#,
    );
    for prompt in ["- buy milk", "--version", "-c", "resume", "-"] {
        let end = codex.turn(json!({}), prompt);
        assert_eq!(end["outcome"], "completed", "{prompt}: {end}");
        assert!(
            codex
                .read("prompt")
                .ends_with(&format!("\n\nUser: {prompt}")),
            "{prompt}"
        );
    }
}

#[cfg(unix)]
#[test]
fn a_codex_below_the_floor_or_an_unknown_effort_is_refused_before_it_runs() {
    let codex = codex("0.129.9", "exit 0");
    let end = codex.turn(json!({}), "plan my week");
    assert_eq!(end["outcome"], "error");
    assert_eq!(end["message"], CODEX.install_hint);
    assert!(!codex.out("argv").exists(), "the turn never started Codex");

    let codex = self::codex("0.130.0", "exit 0");
    let end = codex.turn(json!({ "reasoningEffort": "max\" x=\"y" }), "plan my week");
    assert_eq!(end["outcome"], "error");
    assert_eq!(
        end["message"],
        "Unknown Codex reasoning effort: max\" x=\"y"
    );
    assert!(!codex.out("argv").exists());
}

#[cfg(unix)]
#[test]
fn stop_kills_codex_and_every_process_it_started() {
    // The CLI and its child ignore SIGTERM, so only the escalation ends them.
    let codex = codex(
        "0.130.0",
        r#"trap '' TERM
echo '{"type":"item.completed","item":{"type":"agent_message","text":"partial"}}'
sleep 600 &
echo $! > "$OUT/child.pid"
echo $$ > "$OUT/cli.pid"
wait"#,
    );
    let conversation = codex.chat.create();
    let sent = codex.chat.send_text(
        &conversation,
        json!({ "backend": "codex_cli" }),
        "plan my week",
    );
    let turn_id = sent["turnId"].as_str().unwrap().to_owned();
    codex
        .chat
        .wait("the CLI and its child", |_| codex.out("cli.pid").exists());
    let pids = ["cli.pid", "child.pid"].map(|name| codex.read(name).trim().to_owned());
    assert!(pids.iter().all(|pid| alive(pid)));

    let stopped = codex.chat.invoke(
        "agent_cancel_turn",
        json!({ "conversationId": conversation }),
    );
    assert_eq!(stopped.unwrap(), json!({ "ok": true }));
    assert_eq!(codex.chat.ended(&turn_id)["outcome"], "cancelled");
    codex.chat.wait("the process tree to die", |_| {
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
fn install(bin: &Path, version: &str, body: &str) {
    let out = bin.parent().unwrap().display();
    // PATH is `bin` alone, as on Unix: `findstr` needs System32 back, or cmd skips it and leaves
    // the stdin file empty.
    let script = format!(
        "@echo off\r\nset \"PATH=%SystemRoot%\\System32\"\r\nif \"%~1\"==\"--version\" (\r\n  echo codex-cli {version}\r\n  exit /b 0\r\n)\r\n\
         echo %*| findstr /c:\"mcp_servers.memry.url\" >nul || exit /b 0\r\n\
         echo %*> \"{out}\\argv\"\r\nfindstr \"^\" > \"{out}\\stdin\"\r\n{body}\r\n"
    );
    std::fs::write(bin.join("codex.cmd"), script).unwrap();
}

/// npm installs Codex as a `.cmd` shim, whose arguments `cmd.exe` parses again: the prompt
/// never goes there, however short.
#[cfg(windows)]
#[test]
fn a_cmd_shim_gets_the_prompt_on_stdin() {
    let codex = codex(
        "0.130.0",
        "echo {\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"ok\"}}",
    );
    let end = codex.turn(json!({}), "plan my week & echo pwned");
    assert_eq!(end["outcome"], "completed", "{end}");
    let argv = codex.read("argv");
    assert!(argv.trim_end().ends_with(" -"), "{argv}");
    assert!(!argv.contains("plan my week"), "{argv}");
    // `findstr` may end the lines it copies with CRLF.
    let stdin = codex.read("stdin").replace("\r\n", "\n");
    assert!(stdin.starts_with("# Identity"), "{stdin}");
    assert!(
        stdin
            .trim_end()
            .ends_with("\n\nUser: plan my week & echo pwned"),
        "{stdin}"
    );
}

/// `workdir.test.ts:55`: the vault's agent folder outlives the turn, so what one Codex turn
/// wrote there is there for the next.
#[cfg(unix)]
#[test]
fn what_a_codex_turn_wrote_is_there_for_the_next_codex_turn() {
    let codex = codex(
        "0.130.0",
        r#"echo turn >> memory.txt
n=$(wc -l < memory.txt | tr -d ' ')
echo "{\"type\":\"item.completed\",\"item\":{\"id\":\"m1\",\"type\":\"agent_message\",\"text\":\"$n\"}}"
echo '{"type":"turn.completed","usage":{}}'"#,
    );
    let conversation = codex.chat.create();
    let reply = || {
        let sent = codex
            .chat
            .send_text(&conversation, json!({ "backend": "codex_cli" }), "hi");
        let end = codex.chat.ended(sent["turnId"].as_str().unwrap());
        assert_eq!(end["outcome"], "completed", "{end}");
        codex.chat.messages(&conversation).pop().unwrap()["content"]["data"]["text"].clone()
    };
    assert_eq!(reply(), "1");
    assert_eq!(reply(), "2");
}
