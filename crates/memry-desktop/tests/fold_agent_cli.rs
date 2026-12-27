//! The fold's agent CLI candidates (`note-fold/agent.ts:15-24`, #3545 28e) over fake `claude`,
//! `codex` and `agy` on PATH: `auto` takes Claude, Codex, Antigravity, then the local model; a
//! CLI counts when the backend's own detection finds it new enough; and a fold run is a one-shot
//! structured completion at low effort, with no vault tools and no write grant.
#![cfg(unix)]

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use axum::http::StatusCode;
use memry_desktop::agent::backends::{AgyPaths, CliBackends, CliConfig, agent_workdir};
use memry_desktop::agent::mcp::{McpEndpoint, McpEndpoints};
use memry_desktop::ai::local_provider::AgentLocalProviderPreset;
use memry_desktop::fold::agent::{FoldAgentChoice, FoldAgentOption, FoldAgents};
use memry_desktop::fold::queue::FoldBackend;
use serde_json::json;

use crate::ai_local_agent::{agent, provider};
use crate::local_agent_server::{Fake, MODEL, json_reply, models, serve};

const VAULT_ID: &str = "0f6c7d0e-6a39-4f1e-9a57-3b8f3f0d9c11";

/// No vault MCP server runs: a fold run never needs one.
struct NoMcp;

impl McpEndpoints for NoMcp {
    fn endpoint(&self) -> Option<McpEndpoint> {
        None
    }
}

/// `bin/` (the PATH), what the fake CLIs record, `agent-workdirs/` and `gemini/`.
struct Clis {
    dir: tempfile::TempDir,
}

impl Clis {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("bin")).unwrap();
        Self { dir }
    }

    /// A fake `name` that reports `version`, records its arguments, folder, turn environment
    /// and stdin, then runs `body`.
    fn install(&self, name: &str, version: &str, body: &str) {
        use std::os::unix::fs::PermissionsExt as _;
        let out = self.dir.path().display();
        let script = format!(
            r#"#!/bin/sh
PATH=/bin:/usr/bin
if [ "$1" = "--version" ]; then echo "{version}"; exit 0; fi
printf '%s\n' "$@" > '{out}/{name}-argv'
pwd -P > '{out}/{name}-cwd'
printf '%s|%s|%s' "$MEMRY_AGENT_TURN" "$MEMRY_AGENT_TOKEN" "$MEMRY_MCP_URL" > '{out}/{name}-env'
cat > '{out}/{name}-stdin'
{body}
"#
        );
        let path = self.dir.path().join("bin").join(name);
        std::fs::write(&path, script).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn read(&self, name: &str) -> String {
        std::fs::read_to_string(self.dir.path().join(name)).unwrap()
    }

    fn workdirs(&self) -> PathBuf {
        self.dir.path().join("agent-workdirs")
    }

    fn backends(&self) -> Arc<CliBackends> {
        let config = CliConfig {
            workdirs: self.workdirs(),
            path: Some(self.dir.path().join("bin").into_os_string()),
            claude_config: None,
            agy: Some(AgyPaths {
                config_root: self.dir.path().join("gemini"),
                bridge: "/bin/true".into(),
            }),
        };
        Arc::new(CliBackends::new(config, Arc::new(NoMcp)))
    }
}

/// A local provider that lists [`MODEL`] when `up`, and answers 503 otherwise.
async fn local_server(up: bool) -> Fake {
    let up = Arc::new(AtomicBool::new(up));
    serve(move |_| {
        if up.load(std::sync::atomic::Ordering::SeqCst) {
            models(MODEL)
        } else {
            json_reply(
                StatusCode::SERVICE_UNAVAILABLE,
                json!({ "error": { "message": "down" } }),
            )
        }
    })
    .await
}

fn fold_agents(local: &Fake, clis: &Clis) -> FoldAgents {
    let agents = FoldAgents::new(agent(provider(
        AgentLocalProviderPreset::Custom,
        &local.base_url,
        MODEL,
    )));
    agents.attach_cli(clis.backends());
    agents
}

fn option(id: FoldAgentChoice, label: &str) -> FoldAgentOption {
    FoldAgentOption {
        id,
        label: label.into(),
    }
}

/// A fenced reply; `printf` keeps the `\n` escapes the JSON line carries, where `sh`'s `echo`
/// turns them into newlines.
const CLAUDE_REPLY: &str = r#"printf '%s\n' '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"```json\n{\"sectionTakeaway\": \"From Claude.\"}\n```"}}}'"#;
const CODEX_REPLY: &str = r#"echo '{"type":"item.completed","item":{"id":"m1","type":"agent_message","text":"Here: {\"sectionTakeaway\": \"From Codex.\"}"}}'"#;
const AGY_REPLY: &str = r#"echo '{"event":"step_update","step_update":{"step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"{\"sectionTakeaway\": \"From Antigravity.\"}"}}'
echo '{"event":"result","result":{"status":"SUCCESS","response":"done"}}'"#;

#[tokio::test]
async fn auto_takes_claude_then_codex_then_antigravity_then_the_local_model() {
    let local = local_server(true).await;
    let clis = Clis::new();
    clis.install("claude", "2.1.5 (Claude Code)", CLAUDE_REPLY);
    clis.install("codex", "codex-cli 0.130.0", CODEX_REPLY);
    clis.install("agy", "agy 1.2.7", AGY_REPLY);
    let agents = fold_agents(&local, &clis);

    let status = agents.status(FoldAgentChoice::Auto).await;
    assert_eq!(
        status.available,
        [
            option(FoldAgentChoice::ClaudeCli, "Claude"),
            option(FoldAgentChoice::CodexCli, "Codex"),
            option(FoldAgentChoice::AntigravityCli, "Antigravity"),
            option(FoldAgentChoice::LocalOpenaiCompatible, "Local model"),
        ]
    );
    assert_eq!(status.resolved.as_deref(), Some("Claude"));
    // A chosen agent that is detected is the one that runs.
    for (choice, label) in [
        (FoldAgentChoice::CodexCli, "Codex"),
        (FoldAgentChoice::AntigravityCli, "Antigravity"),
        (FoldAgentChoice::LocalOpenaiCompatible, "Local model"),
    ] {
        let status = agents.status(choice).await;
        assert_eq!(status.resolved.as_deref(), Some(label), "{choice:?}");
    }
    // A CLI's cache key names no model: the CLI runs its default.
    let writer = agents
        .writer(FoldAgentChoice::Auto)
        .await
        .expect("detected");
    assert_eq!(writer.id, FoldAgentChoice::ClaudeCli);
    assert_eq!(writer.label, "Claude");
    assert_eq!(writer.model_id, "claude_cli:default");
    assert_eq!(writer.model, None);
}

#[tokio::test]
async fn a_cli_that_is_missing_or_too_old_is_not_a_candidate() {
    let local = local_server(false).await;
    let clis = Clis::new();
    // Below Claude Code's minimum (2.1.0) and no `agy` at all.
    clis.install("claude", "2.0.9 (Claude Code)", CLAUDE_REPLY);
    clis.install("codex", "codex-cli 0.131.2", CODEX_REPLY);
    let agents = fold_agents(&local, &clis);

    let status = agents.status(FoldAgentChoice::Auto).await;
    assert_eq!(
        status.available,
        [option(FoldAgentChoice::CodexCli, "Codex")]
    );
    assert_eq!(status.resolved.as_deref(), Some("Codex"));
    // A chosen agent that is not detected resolves to none, never to another one.
    assert_eq!(agents.resolve(FoldAgentChoice::ClaudeCli).await, None);
    assert_eq!(agents.resolve(FoldAgentChoice::AntigravityCli).await, None);
}

fn lines(text: &str) -> Vec<&str> {
    text.lines().collect()
}

fn workdir(clis: &Clis) -> String {
    let dir = agent_workdir(&clis.workdirs(), VAULT_ID);
    std::fs::canonicalize(dir).unwrap().display().to_string()
}

#[tokio::test]
async fn a_claude_fold_run_is_a_low_effort_one_shot_with_no_tools() {
    let local = local_server(false).await;
    let clis = Clis::new();
    clis.install("claude", "2.1.5 (Claude Code)", CLAUDE_REPLY);
    let agents = fold_agents(&local, &clis);
    let writer = agents
        .writer(FoldAgentChoice::ClaudeCli)
        .await
        .expect("detected");

    let reply = agents
        .run(&writer, VAULT_ID, "Summarize the chunk")
        .await
        .expect("a reply");
    assert_eq!(reply, json!({ "sectionTakeaway": "From Claude." }));

    let argv = clis.read("claude-argv");
    let argv = lines(&argv);
    let tools = argv.iter().position(|arg| *arg == "--tools").unwrap();
    assert_eq!(argv[tools + 1], "", "no built-in tool");
    let effort = argv.iter().position(|arg| *arg == "--effort").unwrap();
    assert_eq!(argv[effort + 1], "low");
    assert!(
        argv.contains(&"--strict-mcp-config"),
        "skip personal MCP servers on one-shot runs: {argv:?}"
    );
    assert!(!argv.contains(&"--mcp-config"), "no vault tools: {argv:?}");
    assert!(!argv.contains(&"--allowed-tools"));
    assert!(!argv.contains(&"--model"));
    assert_eq!(clis.read("claude-stdin"), "Summarize the chunk");
    assert_eq!(clis.read("claude-env"), "||", "no write grant");
    assert_eq!(clis.read("claude-cwd").trim(), workdir(&clis));
}

#[tokio::test]
async fn a_codex_fold_run_is_a_low_effort_read_only_one_shot() {
    let local = local_server(false).await;
    let clis = Clis::new();
    clis.install("codex", "codex-cli 0.130.0", CODEX_REPLY);
    let agents = fold_agents(&local, &clis);
    let writer = agents
        .writer(FoldAgentChoice::Auto)
        .await
        .expect("detected");
    assert_eq!(writer.model_id, "codex_cli:default");

    let reply = agents
        .run(&writer, VAULT_ID, "Summarize the chunk")
        .await
        .expect("a reply");
    assert_eq!(reply, json!({ "sectionTakeaway": "From Codex." }));

    let argv = clis.read("codex-argv");
    let argv = lines(&argv);
    assert!(argv.contains(&"model_reasoning_effort=\"low\""), "{argv:?}");
    let sandbox = argv.iter().position(|arg| *arg == "--sandbox").unwrap();
    assert_eq!(argv[sandbox + 1], "read-only");
    assert!(
        argv.iter().all(|arg| !arg.contains("mcp_servers")),
        "no vault tools: {argv:?}"
    );
    assert_eq!(clis.read("codex-env"), "||", "no write grant");
    assert_eq!(clis.read("codex-cwd").trim(), workdir(&clis));
}

#[tokio::test]
async fn an_antigravity_fold_run_is_a_one_shot_with_no_turn() {
    let local = local_server(false).await;
    let clis = Clis::new();
    clis.install("agy", "agy 1.2.7", AGY_REPLY);
    let agents = fold_agents(&local, &clis);
    let writer = agents
        .writer(FoldAgentChoice::AntigravityCli)
        .await
        .expect("detected");
    assert_eq!(writer.model_id, "antigravity_cli:default");

    let reply = agents
        .run(&writer, VAULT_ID, "Summarize the chunk")
        .await
        .expect("a reply");
    assert_eq!(reply, json!({ "sectionTakeaway": "From Antigravity." }));
    assert_eq!(clis.read("agy-env"), "||", "no write grant");
    assert_eq!(clis.read("agy-cwd").trim(), workdir(&clis));
}

#[tokio::test]
async fn a_cli_that_fails_or_answers_no_json_fails_the_run() {
    let local = local_server(false).await;
    let clis = Clis::new();
    clis.install(
        "claude",
        "2.1.5 (Claude Code)",
        r#"echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"no json here"}}}'"#,
    );
    clis.install("codex", "codex-cli 0.130.0", "exit 3");
    let agents = fold_agents(&local, &clis);

    let claude = agents
        .writer(FoldAgentChoice::ClaudeCli)
        .await
        .expect("detected");
    let error = agents
        .run(&claude, VAULT_ID, "p")
        .await
        .expect_err("no JSON object");
    assert!(error.contains("no JSON object"), "{error}");

    let codex = agents
        .writer(FoldAgentChoice::CodexCli)
        .await
        .expect("detected");
    assert!(agents.run(&codex, VAULT_ID, "p").await.is_err());
}

#[tokio::test]
async fn claude_and_codex_limit_errors_surface_their_real_message() {
    let local = local_server(false).await;
    let clis = Clis::new();
    clis.install(
        "claude",
        "2.1.5 (Claude Code)",
        r#"echo '{"type":"result","is_error":true,"result":"You\u0027ve hit your limit · resets 5am"}'
exit 1"#,
    );
    clis.install(
        "codex",
        "codex-cli 0.130.0",
        r#"echo '{"type":"turn.failed","error":{"message":"usage limit reached"}}'
exit 1"#,
    );
    let agents = fold_agents(&local, &clis);

    let claude = agents
        .writer(FoldAgentChoice::ClaudeCli)
        .await
        .expect("detected");
    let err = agents
        .run(&claude, VAULT_ID, "p")
        .await
        .expect_err("limit error");
    assert!(err.contains("hit your limit"), "{err}");

    let codex = agents
        .writer(FoldAgentChoice::CodexCli)
        .await
        .expect("detected");
    let err = agents
        .run(&codex, VAULT_ID, "p")
        .await
        .expect_err("limit error");
    assert!(err.contains("usage limit reached"), "{err}");
}

/// Before the agent runtime attaches the CLIs, the fold finds the local model only.
#[tokio::test]
async fn without_the_clis_attached_only_the_local_model_is_found() {
    let local = local_server(true).await;
    let clis = Clis::new();
    clis.install("claude", "2.1.5 (Claude Code)", CLAUDE_REPLY);
    let agents = FoldAgents::new(agent(provider(
        AgentLocalProviderPreset::Custom,
        &local.base_url,
        MODEL,
    )));
    assert_eq!(
        agents
            .status(FoldAgentChoice::Auto)
            .await
            .resolved
            .as_deref(),
        Some("Local model")
    );

    // Attaching forgets the detection, so the CLIs show up at once.
    agents.attach_cli(clis.backends());
    assert_eq!(
        agents
            .status(FoldAgentChoice::Auto)
            .await
            .resolved
            .as_deref(),
        Some("Claude")
    );
}
