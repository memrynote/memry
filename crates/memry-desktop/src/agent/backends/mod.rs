//! The agent CLI backends (Step 28e, #3545): the port of `backends/registry.ts`, the CLI
//! backends and their spawn adapters in `bootstrap.ts:118-290`. Each run finds its CLI on PATH,
//! runs it in the vault's agent folder with the turn's capability for the vault MCP server, and
//! streams its parsed output to the turn. A turn's prompt, arguments and tool data are never
//! logged, and the bearer token never reaches a command line.

mod agy;
mod agy_bridge;
mod agy_config;
mod claude;
mod codex;
mod detect;
mod local;
pub mod login_shell;
mod memory;
mod model_discovery;
mod model_discovery_parse;
mod models;
mod process;
mod status;

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tokio_util::sync::CancellationToken;

pub use agy_bridge::run_mcp_bridge;
pub use agy_config::{AGY_COMPUTER_PROJECT_ID, AGY_VAULT_PROJECT_ID, AgyPaths, MCP_BRIDGE_ARG};
pub use detect::{AGY, BinaryStatus, CLAUDE, CODEX, Cli, probe};
pub use local::{LocalBackend, VAULT_TOOL_CALL_TIMEOUT, VaultTools};
pub use memory::{CLAUDE_PROJECT_KEY_MAX_LENGTH, claude_config_dir, claude_project_key};
pub use model_discovery::probe_cli_models;
pub use models::{
    AgentBackendModelList, AgentBackendModelOption, AgentCliBackendId, cli_model_options,
    is_model_rejected_error,
};
pub use process::{KILL_ESCALATION, KILL_REAP};
pub use status::{AgentBackendStatus, BackendStatuses, probe_cli_status};

use self::agy::AgyBackend;
use self::claude::{
    ClaudeParser, DEFAULT_CLAUDE_EFFORT, TurnMcp, allowed_agent_tools, claude_args, mcp_config,
};
pub use self::codex::ARGV_PROMPT_LIMIT;
use self::codex::CodexBackend;
use self::detect::Detector;
use self::model_discovery::ModelCatalog;
use self::process::{CliCommand, CliProcesses, LineParser};
use crate::agent::chat::{
    AgentBackendId, AgentTurnPermissions, BackendEvents, BackendRun, ChatBackend, ChatBackends,
    OneShotRun,
};
use crate::agent::mcp::{McpEndpoint, McpEndpoints};
use crate::electron_import::profile::vault_dir_name;
use crate::shell::shutdown::StepFn;

/// `getPublicStatus` without a URL or token (`bootstrap.ts:131-134`).
pub const MCP_NOT_RUNNING: &str = "Agent MCP server not running";

pub struct CliConfig {
    /// `<app data>/agent-workdirs` (`workdir.ts:31-37`).
    pub workdirs: PathBuf,
    /// The PATH the CLIs are found on and run with; `None` takes the app's with the login
    /// shell's merged in ([`login_shell::cli_path`]).
    pub path: Option<OsString>,
    /// Claude Code's config folder, which holds its project memory ([`claude_config_dir`]).
    pub claude_config: Option<PathBuf>,
    /// Antigravity's config folder and the bridge it runs ([`AgyPaths::from_process`]); `None`
    /// fails an Antigravity turn.
    pub agy: Option<AgyPaths>,
}

/// What every CLI backend shares: its config and the vault MCP server its turns reach.
struct CliEnv {
    config: CliConfig,
    mcp: Arc<dyn McpEndpoints>,
    processes: CliProcesses,
}

/// A run ready to spawn its CLI.
struct Prepared {
    program: PathBuf,
    path_var: OsString,
    cwd: PathBuf,
}

impl CliEnv {
    /// The PATH the CLIs are found on and spawned with.
    async fn path_var(&self) -> OsString {
        match &self.config.path {
            Some(path) => path.clone(),
            None => login_shell::cli_path().await,
        }
    }

    /// The checks every spawn adapter of `bootstrap.ts` makes before it spawns: the CLI found
    /// and new enough (else its install hint) and the vault's agent folder in place. A turn
    /// also needs [`Self::endpoint`]; a one-shot run reaches no MCP server
    /// (`bootstrap.ts:132-135`).
    async fn prepare(
        &self,
        detector: &Detector,
        cli: Cli,
        vault_id: &str,
    ) -> Result<Prepared, String> {
        let path_var = self.path_var().await;
        let status = detector.detect(path_var.clone()).await;
        let Some(program) = status.usable().map(Path::to_path_buf) else {
            return Err(cli.install_hint.to_owned());
        };
        let cwd = agent_workdir(&self.config.workdirs, vault_id);
        tokio::fs::create_dir_all(&cwd)
            .await
            .map_err(|error| format!("{} failed to start: {error}", cli.label))?;
        Ok(Prepared {
            program,
            path_var,
            cwd,
        })
    }

    /// Spawns the CLI where quit's kill-all reaches it.
    fn start(
        &self,
        cli: CliCommand,
        parser: impl LineParser,
        cancel: CancellationToken,
    ) -> Result<BackendEvents, String> {
        process::start(cli, parser, cancel, &self.processes)
    }

    /// The vault MCP server a turn's CLI reaches.
    fn endpoint(&self) -> Result<McpEndpoint, String> {
        self.mcp
            .endpoint()
            .ok_or_else(|| MCP_NOT_RUNNING.to_owned())
    }
}

/// The folder every agent CLI runs in for one vault (`agentWorkdirPath`). It outlives the turn,
/// so Claude Code's project memory carries over, and sits outside the vault so the agent's
/// notes to itself never sync.
pub fn agent_workdir(workdirs: &Path, vault_id: &str) -> PathBuf {
    workdirs.join(vault_dir_name(vault_id))
}

/// `createAgentBackendRegistry`: Claude Code, Codex, Antigravity and, once [`Self::with_local`]
/// adds it, the local engine (`bootstrap.ts:289-300`).
pub struct CliBackends {
    env: Arc<CliEnv>,
    claude: Arc<ClaudeBackend>,
    codex: Arc<CodexBackend>,
    agy: Arc<AgyBackend>,
    local: Option<Arc<LocalBackend>>,
    models: ModelCatalog,
}

impl CliBackends {
    pub fn new(config: CliConfig, mcp: Arc<dyn McpEndpoints>) -> Self {
        let env = Arc::new(CliEnv {
            config,
            mcp,
            processes: CliProcesses::default(),
        });
        Self {
            claude: Arc::new(ClaudeBackend {
                env: Arc::clone(&env),
                detector: Detector::new(CLAUDE),
            }),
            codex: Arc::new(CodexBackend {
                env: Arc::clone(&env),
                detector: Detector::new(CODEX),
            }),
            agy: Arc::new(AgyBackend {
                env: Arc::clone(&env),
                detector: Detector::new(AGY),
            }),
            env,
            local: None,
            models: ModelCatalog::default(),
        }
    }

    pub fn with_local(mut self, local: LocalBackend) -> Self {
        self.local = Some(Arc::new(local));
        self
    }

    /// Live model list for `backend` from the installed CLI (cached with single-flight
    /// deduplication), falling back to [`cli_model_options`] when absent or unreachable.
    pub async fn list_models(
        &self,
        backend: AgentCliBackendId,
        refresh: bool,
    ) -> AgentBackendModelList {
        let path_var = self.env.path_var().await;
        let detector = match backend {
            AgentCliBackendId::ClaudeCli => &self.claude.detector,
            AgentCliBackendId::CodexCli => &self.codex.detector,
            AgentCliBackendId::AntigravityCli => &self.agy.detector,
        };
        self.models
            .list(backend, detector, path_var, refresh, &self.env.processes)
            .await
    }

    /// Drops the cached model list for `backend` so the next picker open re-queries the CLI.
    pub fn invalidate_models(&self, backend: AgentCliBackendId) {
        self.models.invalidate(backend);
    }

    /// Warms the model cache in the background for every CLI detected as available.
    pub fn prefetch_models(self: &Arc<Self>, statuses: &BackendStatuses) {
        let candidates = [
            (AgentCliBackendId::ClaudeCli, statuses.claude_cli.available),
            (AgentCliBackendId::CodexCli, statuses.codex_cli.available),
            (
                AgentCliBackendId::AntigravityCli,
                statuses.antigravity_cli.available,
            ),
        ];
        for (backend, available) in candidates {
            if !available {
                continue;
            }
            let this = Arc::clone(self);
            tokio::spawn(async move {
                let _ = this.list_models(backend, false).await;
            });
        }
    }
}

impl ChatBackends for CliBackends {
    fn get(&self, backend: AgentBackendId) -> Option<Arc<dyn ChatBackend>> {
        match backend {
            AgentBackendId::ClaudeCli => Some(Arc::clone(&self.claude) as Arc<dyn ChatBackend>),
            AgentBackendId::CodexCli => Some(Arc::clone(&self.codex) as Arc<dyn ChatBackend>),
            AgentBackendId::AntigravityCli => Some(Arc::clone(&self.agy) as Arc<dyn ChatBackend>),
            AgentBackendId::LocalOpenaiCompatible => self
                .local
                .as_ref()
                .map(|local| Arc::clone(local) as Arc<dyn ChatBackend>),
        }
    }

    fn on_model_rejected(&self, backend: AgentBackendId) {
        let cli = match backend {
            AgentBackendId::ClaudeCli => AgentCliBackendId::ClaudeCli,
            AgentBackendId::CodexCli => AgentCliBackendId::CodexCli,
            AgentBackendId::AntigravityCli => AgentCliBackendId::AntigravityCli,
            AgentBackendId::LocalOpenaiCompatible => return,
        };
        self.invalidate_models(cli);
    }
}

/// `ClaudeCliBackend` with the `spawnClaudeAdapter` of `bootstrap.ts:118-173`.
struct ClaudeBackend {
    env: Arc<CliEnv>,
    detector: Detector,
}

#[async_trait::async_trait]
impl ChatBackend for ClaudeBackend {
    async fn run_turn(&self, run: BackendRun) -> Result<BackendEvents, String> {
        let Prepared {
            program,
            path_var,
            cwd,
        } = self
            .env
            .prepare(&self.detector, CLAUDE, &run.vault_id)
            .await?;
        let endpoint = self.env.endpoint()?;
        let failed = |error: std::io::Error| format!("{} failed to start: {error}", CLAUDE.label);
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
        self.env.start(command, ClaudeParser::default(), run.cancel)
    }

    /// `generateTitle` and `summarize`: no MCP config, the default permissions, so no tool at
    /// all (`--tools ""`).
    async fn run_oneshot(&self, run: OneShotRun) -> Result<BackendEvents, String> {
        let Prepared {
            program,
            path_var,
            cwd,
        } = self
            .env
            .prepare(&self.detector, CLAUDE, &run.vault_id)
            .await?;
        let effort = run
            .options
            .claude_effort
            .as_deref()
            .unwrap_or(DEFAULT_CLAUDE_EFFORT);
        let args = claude_args(
            effort,
            run.options.model.as_deref(),
            AgentTurnPermissions::default(),
            None,
        );
        tracing::info!(
            scope = "AgentCli",
            mode = "oneshot",
            "Spawning claude without MCP config"
        );
        let command = CliCommand {
            program,
            args,
            env: Vec::new(),
            path_var,
            cwd,
            stdin: Some(run.prompt.into_bytes()),
            label: CLAUDE.label,
            backend: AgentBackendId::ClaudeCli,
            scratch: None,
        };
        self.env.start(command, ClaudeParser::default(), run.cancel)
    }
}

/// The agent CLI kill-all of quit's `stop-utility-processes`: every CLI `backends` started, the
/// fold's included, is killed and reaped before the vault closes, so none outlives the app
/// (`killAll`, `runtime.ts:338-361`). `stop-chat-server` has already stopped every turn, and
/// killing a CLI twice changes nothing.
pub fn stop_agent_clis(backends: Arc<CliBackends>) -> StepFn {
    Arc::new(move |_, deadline| {
        let backends = Arc::clone(&backends);
        Box::pin(async move {
            let processes = &backends.env.processes;
            if !processes.kill_all(deadline.cap(KILL_REAP)).await {
                tracing::warn!(
                    scope = "AgentCli",
                    alive = processes.alive(),
                    "agent CLI still alive after kill at quit"
                );
            }
            Ok(())
        })
    })
}
