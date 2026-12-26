//! `agent *` beyond the golden scenarios, through the real binary: the CLIs checked as the app
//! checks them, the local provider in the app's own `memry-config.json` with requests that carry
//! no key, and the conversations' metadata the app wrote (`deliberate-differences/`, the
//! `agent` entry).

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use memry_core::crypto::agent_envelope::AtRestKey;
use memry_core::domain::agent_conversation::{self, NewConversation};
use memry_core::domain::agent_message::{self, NewMessage};
use memry_core::domain::agent_queue::Queue;
use memry_desktop::ai::local_provider::read_stored;
use memry_desktop::registry::AppConfig;
use serde_json::{Value, json};
use zeroize::Zeroizing;

struct Rig {
    _tmp: tempfile::TempDir,
    app_data: PathBuf,
    vault: PathBuf,
}

fn rig() -> Rig {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    let vault = tmp.path().join("vault");
    Rig {
        app_data,
        vault,
        _tmp: tmp,
    }
}

impl Rig {
    fn run(&self, args: &[&str], path: Option<&Path>) -> Output {
        let mut command = Command::new(env!("CARGO_BIN_EXE_memrynote-cli"));
        command
            .arg("--vault")
            .arg(&self.vault)
            .arg("--json")
            .args(args)
            .env("MEMRY_APP_DATA_DIR", &self.app_data)
            .env(
                "MEMRY_ELECTRON_PROFILE_DIR",
                self.app_data.join("no-electron-profile"),
            );
        if let Some(path) = path {
            command.env("PATH", path);
        }
        command.output().expect("run memrynote-cli")
    }

    fn cli(&self, args: &[&str]) -> Value {
        self.cli_on(args, None)
    }

    fn cli_on(&self, args: &[&str], path: Option<&Path>) -> Value {
        let out = self.run(args, path);
        assert!(
            out.status.success(),
            "{args:?} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        serde_json::from_slice(&out.stdout).expect("JSON output")
    }
}

/// An executable `name` in `dir` that prints `version`.
#[cfg(unix)]
fn fake_cli(dir: &Path, name: &str, version: &str) {
    use std::os::unix::fs::PermissionsExt as _;
    let path = dir.join(name);
    std::fs::write(&path, format!("#!/bin/sh\necho '{version}'\n")).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

/// Each CLI is available only when found and at least the app's minimum version, with the
/// app's reason and install hint; the local provider is reported, not probed.
#[cfg(unix)]
#[test]
fn backends_check_each_cli_as_the_app_does() {
    let rig = rig();
    let bin = rig.app_data.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    fake_cli(&bin, "claude", "2.1.5 (Claude Code)");
    fake_cli(&bin, "codex", "codex-cli 0.1.0");

    let statuses = rig.cli_on(&["agent", "backends"], Some(&bin));

    assert_eq!(
        statuses["claude_cli"],
        json!({"backend": "claude_cli", "available": true, "reason": null, "detail": null,
               "version": "2.1.5", "minimumRequired": "2.1.0"})
    );
    let codex = &statuses["codex_cli"];
    assert_eq!(
        (&codex["available"], &codex["reason"], &codex["version"]),
        (&json!(false), &json!("missing_binary"), &json!("0.1.0")),
        "an older codex than the app runs is not available: {codex}"
    );
    assert!(
        codex["detail"]
            .as_str()
            .unwrap()
            .starts_with("Install Codex CLI")
    );
    let agy = &statuses["antigravity_cli"];
    assert_eq!(
        (&agy["available"], &agy["reason"], &agy["version"]),
        (&json!(false), &json!("missing_binary"), &json!(null))
    );
    assert_eq!(
        statuses["local_openai_compatible"],
        json!({"backend": "local_openai_compatible", "available": false, "reason": "not_probed",
               "detail": "Configured at http://localhost:11434/v1; use desktop Agent Chat to test live provider connectivity.",
               "version": null, "minimumRequired": null})
    );
    assert!(statuses.get("historyPersisted").is_none());
}

/// A loopback server that answers `requests` model lists and returns each request's head.
fn model_server(requests: usize) -> (String, std::thread::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/v1", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        (0..requests)
            .map(|_| {
                let (stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut head = String::new();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                    head.push_str(&line.to_ascii_lowercase());
                }
                let body = r#"{"data":[{"id":"qwen"},{"id":"llama"}]}"#;
                let mut stream = stream;
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
                head
            })
            .collect()
    });
    (url, server)
}

/// The settings land in the app's `memry-config.json` beside the keys other owners keep, the
/// app reads them back, and the provider's model list and connection test go out without a key.
#[test]
fn the_local_provider_lives_in_the_apps_config_and_is_asked_without_a_key() {
    let rig = rig();
    let config = rig.app_data.join("memry-config.json");
    std::fs::write(&config, r#"{"windowBounds":{"width":800}}"#).unwrap();
    let (url, server) = model_server(2);

    let out = rig.run(
        &[
            "agent",
            "set-local-settings",
            "--base-url",
            &url,
            "--model",
            "qwen",
        ],
        None,
    );
    assert!(out.status.success());
    // A running app reads its config once, so the write says so on stderr; stdout is unchanged.
    assert_eq!(
        String::from_utf8_lossy(&out.stderr),
        "If MemryNote is open, it keeps its current local provider settings until it restarts or saves its settings again. Change them in the app to apply them now.\n"
    );
    let set: Value = serde_json::from_slice(&out.stdout).unwrap();

    assert_eq!(set["baseUrl"], url.as_str());
    assert_eq!(set["apiKeyConfigured"], false);
    let stored: Value = serde_json::from_str(&std::fs::read_to_string(&config).unwrap()).unwrap();
    assert_eq!(stored["windowBounds"], json!({"width": 800}));
    let app = read_stored(&AppConfig::load(config.clone()));
    assert_eq!(
        (app.base_url.as_str(), app.model.as_str()),
        (url.as_str(), "qwen")
    );

    assert_eq!(
        rig.cli(&["agent", "local-models"]),
        json!({"models": ["qwen", "llama"]})
    );
    assert_eq!(
        rig.cli(&["agent", "test-local"]),
        json!({"connected": true, "modelAvailable": true, "streamingSupported": true,
               "toolCallingSupported": false, "toolContinuationSupported": false,
               "toolsEnabled": false, "detail": null})
    );
    for head in server.join().unwrap() {
        assert!(head.starts_with("get /v1/models "), "{head}");
        assert!(!head.contains("authorization"), "{head}");
    }

    // The server is gone: the list is empty and the test says why, in the app's words.
    assert_eq!(rig.cli(&["agent", "local-models"]), json!({"models": []}));
    let down = rig.cli(&["agent", "test-local"]);
    assert_eq!(down["connected"], false);
    assert!(!down["detail"].as_str().unwrap().is_empty(), "{down}");
}

/// A base URL that is not http or https is refused and nothing is written.
#[test]
fn a_base_url_that_is_not_http_is_refused_and_writes_nothing() {
    let rig = rig();
    let out = rig.run(
        &[
            "agent",
            "set-local-settings",
            "--base-url",
            "ftp://example.com",
            "--allow-non-loopback",
        ],
        None,
    );
    assert!(!out.status.success());
    assert_eq!(
        String::from_utf8_lossy(&out.stderr),
        "the base URL is not an http or https URL\n"
    );
    assert!(!rig.app_data.join("memry-config.json").exists());
}

/// The conversations the app wrote list without their sealed titles: live ones only, most
/// recently updated first, with their live message count.
#[test]
fn conversations_list_the_apps_records_without_the_key() {
    let rig = rig();
    assert_eq!(rig.cli(&["agent", "conversations"]), json!([]));
    let conn = rusqlite::Connection::open(rig.vault.join(".memry/core/data.db")).unwrap();
    let key = AtRestKey::default();
    key.set(Some(Zeroizing::new([7; 32])));
    let new = NewConversation {
        vault_id: "vault-1",
        title: "Secret plan",
        backend: "claude_cli",
        backend_model: Some("opus"),
    };
    let first = agent_conversation::create(&conn, &key, &new, Queue::Outbox, "dev", 1_000).unwrap();
    let second =
        agent_conversation::create(&conn, &key, &new, Queue::Outbox, "dev", 2_000).unwrap();
    let content = json!({"role": "user", "data": {"text": "hi"}});
    let message = NewMessage {
        id: None,
        conversation_id: &first.id,
        role: "user",
        content: &content,
        attachments: &json!([]),
        tool_call_id: None,
        status: "completed",
    };
    agent_message::append(&conn, &key, &message, Queue::Outbox, "dev", 1_500).unwrap();
    drop(conn);

    let summary = |id: &str, count: i64, at: i64| {
        json!({"id": id, "backend": "claude_cli", "backendModel": "opus", "pinned": false,
               "messageCount": count, "createdAt": at, "updatedAt": at})
    };
    let listed = rig.cli(&["agent", "conversations"]);
    assert_eq!(
        listed,
        json!([summary(&second.id, 0, 2_000), summary(&first.id, 1, 1_000)])
    );
    assert!(!listed.to_string().contains("Secret plan"));
    assert_eq!(
        rig.cli(&["agent", "conversation", &first.id]),
        summary(&first.id, 1, 1_000)
    );
}

/// Without the CLIs on PATH, `agent models` falls back to the app's current frontier catalogue.
#[cfg(unix)]
#[test]
fn models_fall_back_to_frontier_catalogues_when_cli_is_missing() {
    let rig = rig();
    let empty_bin = rig.app_data.join("empty-bin");
    std::fs::create_dir_all(&empty_bin).unwrap();

    let claude = rig.cli_on(&["agent", "models", "claude_cli"], Some(&empty_bin));
    assert_eq!(
        claude,
        json!({
            "backend": "claude_cli",
            "supportsCustomModel": true,
            "models": [
                { "id": "fable", "label": "Fable" },
                { "id": "opus", "label": "Opus" },
                { "id": "sonnet", "label": "Sonnet" },
                { "id": "haiku", "label": "Haiku" },
            ],
        })
    );

    let codex = rig.cli_on(
        &["agent", "models", "--backend", "codex_cli"],
        Some(&empty_bin),
    );
    assert_eq!(codex["backend"], "codex_cli");
    assert_eq!(codex["models"][0]["id"], "gpt-6.3-astra");
    assert!(
        !codex["models"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["id"] == "gpt-5.5")
    );

    let agy = rig.cli_on(
        &["agent", "models", "--backend", "antigravity_cli"],
        Some(&empty_bin),
    );
    assert_eq!(agy["backend"], "antigravity_cli");
    assert_eq!(agy["models"][0]["id"], "gemini-4-neon-high");
}

/// With an installed CLI on PATH, `agent models` queries its live catalogue.
#[cfg(unix)]
#[test]
fn models_discover_live_catalogues_from_installed_clis() {
    use std::os::unix::fs::PermissionsExt as _;

    let rig = rig();
    let bin = rig.app_data.join("live-bin");
    std::fs::create_dir_all(&bin).unwrap();
    let agy = bin.join("agy");
    std::fs::write(
        &agy,
        "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo '1.6.1'; exit 0; fi\nif [ \"$1\" = \"models\" ]; then printf 'live-model-1\\tLive Model 1\\n'; fi\n",
    )
    .unwrap();
    std::fs::set_permissions(&agy, std::fs::Permissions::from_mode(0o755)).unwrap();

    let listed = rig.cli_on(&["agent", "models", "antigravity_cli"], Some(&bin));
    assert_eq!(
        listed,
        json!({
            "backend": "antigravity_cli",
            "supportsCustomModel": true,
            "models": [{ "id": "live-model-1", "label": "Live Model 1" }],
        })
    );
}
