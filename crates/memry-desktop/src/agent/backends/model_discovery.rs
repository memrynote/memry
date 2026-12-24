//! Live, account-aware model discovery for the agent CLIs (`claude`, `codex`, `agy`).
//!
//! Each CLI already knows which models the user's current login and subscription plan accept:
//! - Codex (`codex app-server`): JSON-RPC `initialize` -> `initialized` -> `model/list`, which
//!   filters to the active ChatGPT or API-key login and marks the account default.
//! - Antigravity (`agy models`): stdout `<id>\t<label>` TSV of the models on the Google account.
//! - Claude Code (`claude -p --input-format stream-json ...`): `initialize` control request,
//!   whose live `displayName` entries enrich the rolling aliases (`fable`, `opus`, `sonnet`,
//!   `haiku`) without dropping any alias if headless discovery omits gated tiers.
//!
//! Probes run inside tracked Tokio tasks tied to [`CliProcesses`] (so app quit kills and reaps
//! any in-flight discovery subprocess, and cancelling a caller never strands an unpolled child),
//! bound stdout reads to [`MAX_DISCOVERY_BYTES`], and fall back to [`cli_model_options`] whenever
//! a CLI is missing, offline, or changes output format.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use futures_util::FutureExt as _;
use futures_util::future::{BoxFuture, Shared};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

use super::detect::{AGY, CLAUDE, CODEX, Cli, Detector, probe};
use super::model_discovery_parse::{
    merge_claude_live_models, parse_agy_models_output, parse_codex_model_list,
};
use super::models::{
    AgentBackendModelList, AgentBackendModelOption, AgentCliBackendId, cli_model_options,
};
use super::process::{self, CliProcesses};

const SCOPE: &str = "AgentCli:Models";

/// How long a live model list is reused before re-probing the CLI.
pub const MODEL_CATALOG_TTL: Duration = Duration::from_secs(15 * 60);

/// How long a failed live probe backs off before retrying (unless explicitly refreshed or
/// invalidated after a model rejection), so opening the menu offline does not stall every click.
pub const MODEL_FAILURE_COOLDOWN: Duration = Duration::from_secs(60);

/// Upper bound for any single CLI model discovery subprocess.
pub const MODEL_DISCOVERY_TIMEOUT: Duration = Duration::from_secs(8);

/// Maximum lines read from a JSON-RPC / stream-json discovery subprocess before giving up.
const MAX_DISCOVERY_LINES: usize = 512;

/// Maximum stdout bytes read from any single CLI discovery subprocess.
const MAX_DISCOVERY_BYTES: u64 = 2 * 1024 * 1024;

type InFlight = Shared<BoxFuture<'static, AgentBackendModelList>>;

#[derive(Default)]
struct CatalogSlot {
    generation: u64,
    cached: Option<(AgentBackendModelList, Instant, Duration)>,
    in_flight: Option<(u64, InFlight)>,
}

/// Per-backend cache with single-flight deduplication for live CLI model discovery.
#[derive(Clone, Default)]
pub(super) struct ModelCatalog {
    slots: Arc<[Mutex<CatalogSlot>; 3]>,
}

impl ModelCatalog {
    fn slot(&self, backend: AgentCliBackendId) -> MutexGuard<'_, CatalogSlot> {
        self.slots[backend.index()]
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Drops the cached list for `backend` so the next request probes the CLI again.
    pub(super) fn invalidate(&self, backend: AgentCliBackendId) {
        let mut slot = self.slot(backend);
        slot.generation = slot.generation.wrapping_add(1);
        slot.cached = None;
        slot.in_flight = None;
    }

    /// Returns the live model list for `backend` (cached for [`MODEL_CATALOG_TTL`]), or the
    /// static fallback from [`cli_model_options`] when the CLI is absent or fails to answer.
    pub(super) async fn list(
        &self,
        backend: AgentCliBackendId,
        detector: &Detector,
        path_var: OsString,
        force_refresh: bool,
        processes: &CliProcesses,
    ) -> AgentBackendModelList {
        let quit = processes.quit();
        if quit.is_cancelled() {
            return cli_model_options(backend);
        }

        let (base_gen, existing) = {
            let mut slot = self.slot(backend);
            if force_refresh {
                slot.generation = slot.generation.wrapping_add(1);
                slot.cached = None;
                slot.in_flight = None;
                (slot.generation, None)
            } else if let Some((list, at, ttl)) = &slot.cached
                && at.elapsed() < *ttl
            {
                return list.clone();
            } else {
                (slot.generation, slot.in_flight.clone().map(|(_, fut)| fut))
            }
        };

        if let Some(pending) = existing {
            return pending.await;
        }

        let status = detector.detect(path_var.clone()).await;
        if quit.is_cancelled() {
            return cli_model_options(backend);
        }
        let Some(program) = status.usable().map(Path::to_path_buf) else {
            // Do not cache missing-CLI fallbacks: installing the CLI mid-session should
            // pick up live models immediately on the next open.
            return cli_model_options(backend);
        };

        let work = {
            let mut slot = self.slot(backend);
            // If another caller populated the cache or started a probe while we ran `detect`,
            // join it rather than spawning a duplicate subprocess.
            if !force_refresh || slot.generation != base_gen {
                if let Some((list, at, ttl)) = &slot.cached
                    && at.elapsed() < *ttl
                {
                    return list.clone();
                }
                if let Some((_, pending)) = &slot.in_flight {
                    pending.clone()
                } else {
                    self.spawn_probe(&mut slot, backend, program, path_var, processes)
                }
            } else {
                self.spawn_probe(&mut slot, backend, program, path_var, processes)
            }
        };

        work.await
    }

    fn spawn_probe(
        &self,
        slot: &mut CatalogSlot,
        backend: AgentCliBackendId,
        program: PathBuf,
        path_var: OsString,
        processes: &CliProcesses,
    ) -> InFlight {
        slot.generation = slot.generation.wrapping_add(1);
        let generation = slot.generation;
        let catalog = self.clone();
        let quit = processes.quit();
        let live_token = processes.track();

        let handle = tokio::spawn(async move {
            let _live = live_token;
            let (list, live) = discover_with_fallback(backend, program, path_var, quit).await;
            let ttl = if live {
                MODEL_CATALOG_TTL
            } else {
                MODEL_FAILURE_COOLDOWN
            };
            let mut slot = catalog.slot(backend);
            if slot.generation == generation {
                slot.in_flight = None;
                slot.cached = Some((list.clone(), Instant::now(), ttl));
            }
            list
        });

        let shared = async move { handle.await.unwrap_or_else(|_| cli_model_options(backend)) }
            .boxed()
            .shared();
        slot.in_flight = Some((generation, shared.clone()));
        shared
    }
}

/// Uncached live probe for `backend` on `path_var`, falling back to [`cli_model_options`]. Used
/// by `memrynote agent models <backend>`.
pub async fn probe_cli_models(
    backend: AgentCliBackendId,
    path_var: OsString,
) -> AgentBackendModelList {
    let cli = cli_of(backend);
    let status = probe(cli, path_var.clone()).await;
    let Some(program) = status.usable().map(Path::to_path_buf) else {
        return cli_model_options(backend);
    };
    discover_with_fallback(backend, program, path_var, CancellationToken::new())
        .await
        .0
}

fn cli_of(backend: AgentCliBackendId) -> Cli {
    match backend {
        AgentCliBackendId::ClaudeCli => CLAUDE,
        AgentCliBackendId::CodexCli => CODEX,
        AgentCliBackendId::AntigravityCli => AGY,
    }
}

async fn discover_with_fallback(
    backend: AgentCliBackendId,
    program: PathBuf,
    path_var: OsString,
    quit: CancellationToken,
) -> (AgentBackendModelList, bool) {
    if quit.is_cancelled() {
        return (cli_model_options(backend), false);
    }
    let live = match backend {
        AgentCliBackendId::CodexCli => discover_codex_models(&program, &path_var, &quit).await,
        AgentCliBackendId::AntigravityCli => discover_agy_models(&program, &path_var, &quit).await,
        AgentCliBackendId::ClaudeCli => discover_claude_models(&program, &path_var, &quit).await,
    };
    match live {
        Some(models) if !models.is_empty() => (
            AgentBackendModelList {
                backend,
                supports_custom_model: true,
                models,
            },
            true,
        ),
        _ => (cli_model_options(backend), false),
    }
}

/// Runs `codex app-server` over stdio JSON-RPC and asks `model/list`.
async fn discover_codex_models(
    program: &Path,
    path_var: &OsString,
    quit: &CancellationToken,
) -> Option<Vec<AgentBackendModelOption>> {
    let mut command = Command::new(program);
    command
        .arg("app-server")
        .env("PATH", path_var)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let (mut child, mut tree) = process::spawn_tree(&mut command).ok()?;
    let mut stdin = child.stdin.take()?;
    let stdout = child.stdout.take()?;

    let exchange = async {
        let init = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "clientInfo": { "name": "memry", "version": "1.0.0" } }
        });
        write_json_line(&mut stdin, &init).await?;

        let mut reader = BufReader::new(stdout.take(MAX_DISCOVERY_BYTES));
        let mut buf = Vec::new();
        let mut initialized = false;
        for _ in 0..MAX_DISCOVERY_LINES {
            buf.clear();
            let read = reader.read_until(b'\n', &mut buf).await.ok()?;
            if read == 0 {
                break;
            }
            let Ok(value) = serde_json::from_slice::<Value>(&buf) else {
                continue;
            };
            // Skip notifications and server-initiated requests.
            if value.get("method").is_some() {
                continue;
            }
            if !initialized && value.get("id") == Some(&json!(1)) {
                if has_jsonrpc_error(&value) {
                    return None;
                }
                initialized = true;
                write_json_line(
                    &mut stdin,
                    &json!({ "jsonrpc": "2.0", "method": "initialized" }),
                )
                .await?;
                write_json_line(
                    &mut stdin,
                    &json!({
                        "jsonrpc": "2.0",
                        "id": 2,
                        "method": "model/list",
                        "params": { "limit": 100 }
                    }),
                )
                .await?;
                continue;
            }
            if value.get("id") == Some(&json!(2)) {
                if has_jsonrpc_error(&value) {
                    return None;
                }
                return Some(parse_codex_model_list(&value));
            }
        }
        None
    };

    let result = race_discovery(quit, exchange).await;
    tree.force();
    let _ = child.wait().await;
    tree.exited();
    if result.as_ref().is_none_or(Vec::is_empty) {
        tracing::debug!(
            scope = SCOPE,
            "codex live model discovery fell back to built-in list"
        );
    }
    result
}

/// Runs `agy models` and parses its `<id>\t<label>` stdout table. Keeps `child` outside the
/// timed read so timeout and cancellation always kill and reap the process tree before `tree`
/// drops (`process.rs` PGID invariant).
async fn discover_agy_models(
    program: &Path,
    path_var: &OsString,
    quit: &CancellationToken,
) -> Option<Vec<AgentBackendModelOption>> {
    let mut command = Command::new(program);
    command
        .arg("models")
        .env("PATH", path_var)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let (mut child, mut tree) = process::spawn_tree(&mut command).ok()?;
    let stdout = child.stdout.take()?;

    let read_stdout = async {
        let mut bytes = Vec::new();
        stdout
            .take(MAX_DISCOVERY_BYTES)
            .read_to_end(&mut bytes)
            .await
            .ok()?;
        Some(bytes)
    };

    let bytes = race_discovery(quit, read_stdout).await;
    let status = if bytes.is_some() {
        race_discovery(quit, async { child.wait().await.ok() }).await
    } else {
        None
    };
    let success = match status {
        Some(exit) => {
            tree.exited();
            exit.success()
        }
        None => {
            tree.force();
            let _ = child.wait().await;
            tree.exited();
            tracing::debug!(scope = SCOPE, "agy models timed out; using built-in list");
            return None;
        }
    };
    if !success {
        return None;
    }
    let bytes = bytes?;
    let stdout = String::from_utf8_lossy(&bytes);
    let models = parse_agy_models_output(&stdout);
    if models.is_empty() {
        tracing::debug!(
            scope = SCOPE,
            "agy models returned no rows; using built-in list"
        );
        return None;
    }
    Some(models)
}

/// Asks `claude` stream-json `initialize` for live model display names and merges them into the
/// rolling Claude alias list.
async fn discover_claude_models(
    program: &Path,
    path_var: &OsString,
    quit: &CancellationToken,
) -> Option<Vec<AgentBackendModelOption>> {
    let mut command = Command::new(program);
    command
        .args([
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--no-session-persistence",
            "--tools",
            "",
            "--setting-sources",
            "user",
        ])
        .env("PATH", path_var)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let (mut child, mut tree) = process::spawn_tree(&mut command).ok()?;
    let mut stdin = child.stdin.take()?;
    let stdout = child.stdout.take()?;

    let exchange = async {
        let req = json!({
            "type": "control_request",
            "request_id": "memry-models",
            "request": { "subtype": "initialize" }
        });
        write_json_line(&mut stdin, &req).await?;

        let mut reader = BufReader::new(stdout.take(MAX_DISCOVERY_BYTES));
        let mut buf = Vec::new();
        for _ in 0..MAX_DISCOVERY_LINES {
            buf.clear();
            let read = reader.read_until(b'\n', &mut buf).await.ok()?;
            if read == 0 {
                break;
            }
            let Ok(value) = serde_json::from_slice::<Value>(&buf) else {
                continue;
            };
            if value.get("type").and_then(Value::as_str) == Some("control_response") {
                return merge_claude_live_models(&value);
            }
        }
        None
    };

    let result = race_discovery(quit, exchange).await;
    tree.force();
    let _ = child.wait().await;
    tree.exited();
    result
}

async fn race_discovery<T, F>(quit: &CancellationToken, future: F) -> Option<T>
where
    F: std::future::Future<Output = Option<T>>,
{
    tokio::select! {
        biased;
        () = quit.cancelled() => None,
        outcome = tokio::time::timeout(MODEL_DISCOVERY_TIMEOUT, future) => outcome.ok().flatten(),
    }
}

fn has_jsonrpc_error(value: &Value) -> bool {
    value.get("error").is_some_and(|error| !error.is_null())
}

async fn write_json_line(stdin: &mut tokio::process::ChildStdin, value: &Value) -> Option<()> {
    let mut line = value.to_string();
    line.push('\n');
    stdin.write_all(line.as_bytes()).await.ok()?;
    stdin.flush().await.ok()
}

#[cfg(test)]
#[path = "model_discovery_tests.rs"]
mod tests;
