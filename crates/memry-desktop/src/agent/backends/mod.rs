//! The agent CLI backends (Step 28e, #3545): the port of `backends/registry.ts`, the CLI
//! backends and their spawn adapters in `bootstrap.ts:118-290`. Each run finds its CLI on PATH,
//! runs it in the vault's agent folder with the turn's capability for the vault MCP server, and
//! streams its parsed output to the turn. A turn's prompt, arguments and tool data are never
//! logged, and the bearer token never reaches a command line.

mod claude;
mod detect;
mod process;

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub use detect::{AGY, BinaryStatus, CLAUDE, CODEX, Cli, probe};
pub use process::KILL_ESCALATION;

use self::claude::{
    ClaudeParser, DEFAULT_CLAUDE_EFFORT, TurnMcp, allowed_agent_tools, claude_args, mcp_config,
};
use self::detect::Detector;
use self::process::CliCommand;
use crate::agent::chat::{AgentBackendId, BackendEvents, BackendRun, ChatBackend, ChatBackends};
use crate::agent::mcp::McpEndpoints;
use crate::electron_import::profile::vault_dir_name;

/// `getPublicStatus` without a URL or token (`bootstrap.ts:131-134`).
pub const MCP_NOT_RUNNING: &str = "Agent MCP server not running";

pub struct CliConfig {
    /// `<app data>/agent-workdirs` (`workdir.ts:31-37`).
    pub workdirs: PathBuf,
    /// The PATH the CLIs are found on and run with; `None` takes the app's.
    pub path: Option<OsString>,
}

impl CliConfig {
    fn path_var(&self) -> OsString {
        self.path
            .clone()
            .or_else(|| std::env::var_os("PATH"))
            .unwrap_or_default()
    }
}

/// The folder every agent CLI runs in for one vault (`agentWorkdirPath`). It outlives the turn,
/// so Claude Code's project memory carries over, and sits outside the vault so the agent's
/// notes to itself never sync.
pub fn agent_workdir(workdirs: &Path, vault_id: &str) -> PathBuf {
    workdirs.join(vault_dir_name(vault_id))
}

/// `createAgentBackendRegistry`: Claude Code; Codex, Antigravity and the local engine join in
/// the next stages, and are unknown until then.
pub struct CliBackends {
    claude: Arc<ClaudeBackend>,
}

impl CliBackends {
    pub fn new(config: CliConfig, mcp: Arc<dyn McpEndpoints>) -> Self {
        Self {
            claude: Arc::new(ClaudeBackend {
                config,
                mcp,
                detector: Detector::new(CLAUDE),
            }),
        }
    }
}

impl ChatBackends for CliBackends {
    fn get(&self, backend: AgentBackendId) -> Option<Arc<dyn ChatBackend>> {
        match backend {
            AgentBackendId::ClaudeCli => Some(Arc::clone(&self.claude) as Arc<dyn ChatBackend>),
            AgentBackendId::CodexCli
            | AgentBackendId::AntigravityCli
            | AgentBackendId::LocalOpenaiCompatible => None,
        }
    }
}

/// `ClaudeCliBackend` with the `spawnClaudeAdapter` of `bootstrap.ts:118-173`.
struct ClaudeBackend {
    config: CliConfig,
    mcp: Arc<dyn McpEndpoints>,
    detector: Detector,
}

#[async_trait::async_trait]
impl ChatBackend for ClaudeBackend {
    async fn run_turn(&self, run: BackendRun) -> Result<BackendEvents, String> {
        let path_var = self.config.path_var();
        let status = self.detector.detect(path_var.clone()).await;
        let Some(program) = status.usable().map(Path::to_path_buf) else {
            return Err(CLAUDE.install_hint.to_owned());
        };
        let Some(endpoint) = self.mcp.endpoint() else {
            return Err(MCP_NOT_RUNNING.to_owned());
        };
        let failed = |error: std::io::Error| format!("{} failed to start: {error}", CLAUDE.label);
        let cwd = agent_workdir(&self.config.workdirs, &run.vault_id);
        tokio::fs::create_dir_all(&cwd).await.map_err(failed)?;
        // Per turn, because the config holds the bearer token (`spawn.ts:42-45`). The folder is
        // private to the user and removed once the CLI is gone.
        let scratch = tempfile::Builder::new()
            .prefix("memry-claude-")
            .tempdir()
            .map_err(failed)?;
        let config_path = scratch.path().join("mcp-config.json");
        let config = mcp_config(&TurnMcp {
            url: &format!("{}/mcp", endpoint.url),
            token: &endpoint.token,
            write_grant: &run.write_grant,
            window_id: &run.window_id,
        });
        tokio::fs::write(&config_path, config)
            .await
            .map_err(failed)?;
        let effort = run
            .options
            .claude_effort
            .as_deref()
            .unwrap_or(DEFAULT_CLAUDE_EFFORT);
        let args = claude_args(
            effort,
            run.options.model.as_deref(),
            run.permissions,
            Some((&config_path, &allowed_agent_tools())),
        );
        tracing::info!(scope = "AgentCli", "Spawning claude with strict MCP config");
        let command = CliCommand {
            program,
            args,
            env: Vec::new(),
            path_var,
            cwd,
            stdin: Some(run.prompt.into_bytes()),
            label: CLAUDE.label,
            backend: AgentBackendId::ClaudeCli,
            scratch: Some(scratch),
        };
        process::start(command, ClaudeParser::default(), run.cancel)
    }
}
