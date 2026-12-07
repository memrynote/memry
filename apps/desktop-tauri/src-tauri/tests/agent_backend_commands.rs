//! The agent backend commands Settings and the composer call, through the IPC a renderer calls,
//! on a mock app over a real vault (#3545): each CLI's model picker as Electron lists it, each
//! backend's status from the CLIs on the spawn PATH, and clearing the vault's agent memory
//! (Claude Code's project folder and the agent folder). Without a vault the status and clear
//! answers are Electron's unavailable ones.

use std::path::Path;
use std::sync::{Arc, Mutex};

use memry_desktop::agent::backends::{
    AGY, CLAUDE, CODEX, CliBackends, CliConfig, agent_workdir, claude_project_key,
};
use memry_desktop::agent::chat::ChatBackends;
use memry_desktop::agent::runtime::AgentService;
use serde_json::{Value, json};
use tauri::Manager as _;

use crate::agent_chat::{Chat, chat_with};

const UNAVAILABLE: &str = "Agent runtime unavailable: no vault is open.";

struct Fixture {
    chat: Chat,
    /// Holds `bin/` (the PATH), `agent-workdirs/` and `claude/` (Claude Code's config folder).
    dir: tempfile::TempDir,
}

/// A chat whose PATH holds `claude` 2.1.5 and `agy` 1.0.0 (below its minimum), and no `codex`.
fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    install(&bin, "claude", "2.1.5 (Claude Code)");
    install(&bin, "agy", "agy 1.0.0");
    let config = CliConfig {
        workdirs: dir.path().join("agent-workdirs"),
        path: Some(bin.into_os_string()),
        claude_config: Some(dir.path().join("claude")),
        agy: None,
    };
    let made: Arc<Mutex<Option<Arc<CliBackends>>>> = Arc::default();
    let slot = Arc::clone(&made);
    let chat = chat_with(move |service, _| {
        let backends = Arc::new(CliBackends::new(config, service.clone()));
        *slot.lock().unwrap() = Some(Arc::clone(&backends));
        Some(backends as Arc<dyn ChatBackends>)
    });
    let backends = made.lock().unwrap().take().unwrap();
    // As `shell/agent.rs` manages them next to the chat backends.
    chat.mocked.webview.app_handle().manage(backends);
    Fixture { chat, dir }
}

#[cfg(unix)]
fn install(bin: &Path, name: &str, version: &str) {
    use std::os::unix::fs::PermissionsExt as _;
    let path = bin.join(name);
    let script = format!("#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo '{version}'; fi\n");
    std::fs::write(&path, script).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

#[cfg(windows)]
fn install(bin: &Path, name: &str, version: &str) {
    let script = format!("@echo off\r\nif \"%~1\"==\"--version\" echo {version}\r\n");
    std::fs::write(bin.join(format!("{name}.cmd")), script).unwrap();
}

impl Fixture {
    fn statuses(&self) -> Value {
        self.chat
            .invoke("agent_get_backend_statuses", json!({}))
            .unwrap()
    }

    fn vault_id(&self) -> String {
        let service = self.chat.mocked.webview.state::<Arc<AgentService>>();
        service.current().unwrap().vault_id().to_owned()
    }
}

fn unavailable(backend: &str) -> Value {
    json!({
        "backend": backend,
        "available": false,
        "reason": "agent_unavailable",
        "detail": UNAVAILABLE,
        "version": null,
        "minimumRequired": null,
    })
}

#[test]
fn each_cli_lists_electrons_models_with_or_without_a_vault() {
    let app = fixture();
    let list = |backend: &str| {
        app.chat.invoke(
            "agent_list_backend_models",
            json!({ "input": { "backend": backend } }),
        )
    };
    assert_eq!(
        list("claude_cli"),
        Ok(json!({
            "backend": "claude_cli",
            "supportsCustomModel": true,
            "models": [
                { "id": "sonnet", "label": "Sonnet" },
                { "id": "haiku", "label": "Haiku" },
                { "id": "opus", "label": "Opus" },
            ],
        }))
    );
    app.chat.mocked.session().close();
    assert_eq!(
        list("codex_cli"),
        Ok(json!({
            "backend": "codex_cli",
            "supportsCustomModel": true,
            "models": [
                { "id": "gpt-5.5", "label": "GPT-5.5" },
                { "id": "gpt-5.4", "label": "GPT-5.4" },
                { "id": "gpt-5.4-mini", "label": "GPT-5.4 Mini" },
            ],
        }))
    );
    let agy = list("antigravity_cli").unwrap();
    assert_eq!(agy["models"].as_array().unwrap().len(), 5);
    assert_eq!(
        agy["models"][0],
        json!({ "id": "gemini-3.8-flash-high", "label": "Gemini 3.8 Flash (High)" })
    );
    // `AgentBackendModelListRequestSchema` is strict and names the CLIs only.
    assert!(list("local_openai_compatible").is_err());
    let extra = json!({ "input": { "backend": "claude_cli", "model": "x" } });
    assert!(app.chat.invoke("agent_list_backend_models", extra).is_err());
}

#[test]
fn statuses_check_each_cli_on_the_spawn_path() {
    let app = fixture();
    let statuses = app.statuses();
    assert_eq!(
        statuses["claude_cli"],
        json!({
            "backend": "claude_cli",
            "available": true,
            "reason": null,
            "detail": null,
            "version": "2.1.5",
            "minimumRequired": CLAUDE.minimum,
        })
    );
    assert_eq!(
        statuses["codex_cli"],
        json!({
            "backend": "codex_cli",
            "available": false,
            "reason": "missing_binary",
            "detail": CODEX.install_hint,
            "version": null,
            "minimumRequired": CODEX.minimum,
        })
    );
    assert_eq!(
        statuses["antigravity_cli"],
        json!({
            "backend": "antigravity_cli",
            "available": false,
            "reason": "missing_binary",
            "detail": AGY.install_hint,
            "version": "1.0.0",
            "minimumRequired": AGY.minimum,
        })
    );
    // This mock app keeps no local provider settings.
    assert_eq!(
        statuses["local_openai_compatible"]["reason"],
        "agent_unavailable"
    );
    // Whatever the vault's agent records say about the transcript.
    let service = app.chat.mocked.webview.state::<Arc<AgentService>>();
    let store = Arc::clone(service.current().unwrap().store().unwrap());
    assert_eq!(statuses["historyPersisted"], store.history_persisted());
}

#[test]
fn without_a_vault_every_backend_is_unavailable() {
    let app = fixture();
    app.chat.mocked.session().close();
    assert_eq!(
        app.statuses(),
        json!({
            "claude_cli": unavailable("claude_cli"),
            "codex_cli": unavailable("codex_cli"),
            "antigravity_cli": unavailable("antigravity_cli"),
            "local_openai_compatible": unavailable("local_openai_compatible"),
            "historyPersisted": true,
        })
    );
    let cleared = app.chat.invoke("agent_clear_memory", json!({}));
    assert_eq!(cleared.unwrap_err()["code"], "agent_unavailable");
}

#[test]
fn clear_memory_deletes_the_vaults_claude_project_and_agent_folder_only() {
    let app = fixture();
    app.chat.create();
    let workdirs = app.dir.path().join("agent-workdirs");
    let workdir = agent_workdir(&workdirs, &app.vault_id());
    std::fs::create_dir_all(&workdir).unwrap();
    std::fs::write(workdir.join("notes-to-self.md"), "remember").unwrap();
    let other_workdir = workdirs.join("other-vault");
    std::fs::create_dir_all(&other_workdir).unwrap();
    let projects = app.dir.path().join("claude").join("projects");
    let project = projects.join(claude_project_key(
        &std::fs::canonicalize(&workdir).unwrap(),
    ));
    std::fs::create_dir_all(&project).unwrap();
    std::fs::write(project.join("memory.jsonl"), "{}").unwrap();
    let other_project = projects.join("-somewhere-else");
    std::fs::create_dir_all(&other_project).unwrap();

    assert_eq!(
        app.chat.invoke("agent_clear_memory", json!({})),
        Ok(json!({ "ok": true }))
    );
    assert!(!workdir.exists(), "the agent folder is gone");
    assert!(!project.exists(), "Claude Code's project memory is gone");
    assert!(
        other_workdir.exists() && other_project.exists(),
        "nothing else is touched"
    );

    // Nothing left to delete is not a failure, as `rm({ force: true })`.
    assert_eq!(
        app.chat.invoke("agent_clear_memory", json!({})),
        Ok(json!({ "ok": true }))
    );
}
