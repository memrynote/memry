//! The agent backends as Settings and the composer see them (Step 28, #3545): the
//! `agent:listBackendModels`, `agent:getBackendStatuses` and `agent:clearMemory` channels of
//! Electron's `ipc/agent-handlers.ts:307-316`. Without an open vault the status and clear
//! commands answer as Electron's `registerUnavailableAgentHandlers` (`:363-395`); the model lists
//! need no runtime, as in Electron.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use memry_desktop::agent::backends::{
    AgentBackendModelList, AgentBackendStatus, AgentCliBackendId, BackendStatuses, CliBackends,
    cli_model_options,
};
use memry_desktop::agent::chat::AgentBackendId;
use memry_desktop::agent::runtime::{AgentService, VaultAgent};
use memry_desktop::ai::catalog::ProbeClient;
use memry_desktop::ai::local_provider::LocalProviderStore;
use memry_desktop::ai::local_provider::probe;
use memry_desktop::session::Session;
use memry_desktop::telemetry::main_warning::Level;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};

use super::agent_chat::{AgentOk, UNAVAILABLE, unavailable};
use super::blocking;
use super::error::{CommandError, ErrorKind, log_failure};
use crate::shell::services::telemetry;

/// `AgentBackendModelListRequestSchema` plus a Tauri-only optional `refresh` cache-bypass flag.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentBackendModelListRequest {
    pub backend: AgentCliBackendId,
    #[serde(default)]
    #[specta(optional)]
    pub refresh: Option<bool>,
}

/// `agent:listBackendModels`: live account-aware model catalogue from the installed CLI (cached
/// with single-flight deduplication), falling back to the built-in frontier list when the CLI
/// is absent or offline. Answered with or without an open vault.
#[tauri::command]
#[specta::specta]
pub async fn agent_list_backend_models<R: Runtime>(
    app: AppHandle<R>,
    input: AgentBackendModelListRequest,
) -> Result<AgentBackendModelList, CommandError> {
    let Some(backends) = app
        .try_state::<Arc<CliBackends>>()
        .map(|state| Arc::clone(state.inner()))
    else {
        return Ok(cli_model_options(input.backend));
    };
    Ok(backends
        .list_models(input.backend, input.refresh.unwrap_or(false))
        .await)
}

/// The CLI backends and the open vault's agent, started on the first use; `None` without a
/// vault or a running agent service.
async fn open_backends<R: Runtime>(
    app: &AppHandle<R>,
    command: &'static str,
) -> Result<Option<(Arc<CliBackends>, Arc<VaultAgent>)>, CommandError> {
    let app = app.clone();
    blocking(command, move || {
        let (Some(backends), Some(service)) = (
            app.try_state::<Arc<CliBackends>>(),
            app.try_state::<Arc<AgentService>>(),
        ) else {
            return Ok(None);
        };
        Ok(service
            .ensure_started(&app.state::<Session>())
            .map(|agent| (backends.inner().clone(), agent)))
    })
    .await
}

/// A missed CLI probe is otherwise invisible in telemetry, so each CLI's first miss in a
/// session is reported once (`reportedUndetectedClis`, `agent-handlers.ts:459-474`).
static REPORTED_UNDETECTED: [AtomicBool; 3] = [const { AtomicBool::new(false) }; 3];

fn report_undetected<R: Runtime>(app: &AppHandle<R>, statuses: &BackendStatuses) {
    let clis = [
        &statuses.claude_cli,
        &statuses.codex_cli,
        &statuses.antigravity_cli,
    ];
    for (status, reported) in clis.into_iter().zip(&REPORTED_UNDETECTED) {
        if status.available || reported.swap(true, Ordering::SeqCst) {
            continue;
        }
        let action = format!("{}_undetected", status.backend.as_str());
        tracing::warn!(scope = "AgentBackendStatus", "{action}");
        if let Some(service) = telemetry(app) {
            service.track_main_log(Level::Warn, "AgentBackendStatus", &action, None, None, None);
        }
    }
}

/// The local provider's status, from a live `GET /models` on its server. A keychain that
/// cannot answer sends the request without the key.
async fn local_status<R: Runtime>(app: AppHandle<R>) -> AgentBackendStatus {
    let provider = blocking("agent_get_backend_statuses", move || {
        let Some(store) = app.try_state::<Arc<LocalProviderStore>>() else {
            return Err(unavailable());
        };
        let (provider, error) = store.read();
        if let Some(error) = error {
            tracing::warn!(
                scope = "AgentLocalProvider",
                "the local provider key could not be read: {error}"
            );
        }
        Ok(provider)
    })
    .await;
    match provider {
        Ok(provider) => {
            let client = ProbeClient::new(memry_desktop::http::builder());
            AgentBackendStatus::of_local(probe::test_connection(&client, &provider).await)
        }
        Err(error) => {
            AgentBackendStatus::unavailable(AgentBackendId::LocalOpenaiCompatible, &error.message)
        }
    }
}

/// `agent:getBackendStatuses`: each backend checked now (a usable CLI from the cache its turns
/// share), and whether this vault's transcript is kept on disk.
#[tauri::command]
#[specta::specta]
pub async fn agent_get_backend_statuses<R: Runtime>(
    app: AppHandle<R>,
) -> Result<BackendStatuses, CommandError> {
    let Some((backends, agent)) = open_backends(&app, "agent_get_backend_statuses").await? else {
        return Ok(BackendStatuses::unavailable(UNAVAILABLE));
    };
    let history_persisted = agent.store().is_none_or(|store| store.history_persisted());
    let statuses = backends
        .statuses(local_status(app.clone()), history_persisted)
        .await;
    backends.prefetch_models(&statuses);
    report_undetected(&app, &statuses);
    Ok(statuses)
}

/// `agent:clearMemory`: deletes what the agent CLIs remember about the open vault.
#[tauri::command]
#[specta::specta]
pub async fn agent_clear_memory<R: Runtime>(app: AppHandle<R>) -> Result<AgentOk, CommandError> {
    let Some((backends, agent)) = open_backends(&app, "agent_clear_memory").await? else {
        let error = unavailable();
        log_failure("agent_clear_memory", &error);
        return Err(error);
    };
    backends
        .clear_memory(agent.vault_id())
        .await
        .map_err(|error| {
            let error =
                CommandError::new(ErrorKind::Storage, "agent_clear_memory", error.to_string());
            log_failure("agent_clear_memory", &error);
            error
        })?;
    Ok(AgentOk { ok: true })
}
