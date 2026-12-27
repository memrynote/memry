//! The agent of the open vault (Step 28d, #3545): the first use builds its tool registry with the
//! write gate installed over the production gate host and its MCP server
//! (`AgentService::ensure_started`), and every close, switch and quit (`stop-chat-server`) shuts
//! both down. Attached after account sync,
//! which owns the at-rest key and its close hook: the agent's close hook then runs first and lets
//! go of the key.

use std::sync::Arc;

use memry_desktop::account::vault_sync::SyncWiring;
use memry_desktop::agent::backends::{
    AgyPaths, CliBackends, CliConfig, LocalBackend, claude_config_dir, login_shell,
};
use memry_desktop::agent::chat::{ChatBackends, StreamTargets};
use memry_desktop::agent::mcp::ToolRegistry;
use memry_desktop::agent::runtime::{AgentService, HostParts, VaultAgent, VaultGateHost};
use memry_desktop::agent::store::gate::EntitlementGate;
use memry_desktop::agent::store::{AgentStore, StoreParts};
use memry_desktop::agent::tools::{DesktopToolHost, FileViewer};
use memry_desktop::ai::local_agent::LocalAgent;
use memry_desktop::billing::BillingService;
use memry_desktop::fold::agent::FoldAgents;
use memry_desktop::paths::AppPaths;
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::services::file_text::{PdfReader, WorkerHandle};
use memry_desktop::services::image_processing::ImageService;
use memry_desktop::session::at_rest_key::AtRestKeys;
use memry_desktop::session::{OpenVault, Session};
use tauri::{AppHandle, Manager, Wry};

use crate::commands::error::CommandError;
use crate::events::{AgentConversationsChangedEvent, AgentEventEmittedEvent, broadcast};
use crate::shell::{agent_tools, services};
use crate::startup::{self, Stage};

pub fn register_stages() {
    startup::register(
        Stage::Handlers,
        "read the login shell PATH",
        read_login_shell_path,
    );
    startup::register(Stage::Schedulers, "start the vault agent", start);
}

/// Electron's `startLoginShellPathAugmentation({ packaged: app.isPackaged })` (`index.ts:435`):
/// the read runs alongside boot, and the agent CLIs' detection and spawns await it. A debug
/// build (`pnpm dev`, E2E) is Electron's unpackaged app, launched with the full PATH.
fn read_login_shell_path(_: &AppHandle<Wry>) -> Result<(), CommandError> {
    login_shell::start(
        tauri::async_runtime::handle().inner(),
        !cfg!(debug_assertions),
    );
    Ok(())
}

fn start(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let Some(wiring) = app.try_state::<Arc<SyncWiring>>() else {
        tracing::warn!(
            scope = "AgentRuntime",
            "no account wiring; the vault agent stays off"
        );
        return Ok(());
    };
    let runtime = tauri::async_runtime::handle().inner().clone();
    let mcp_runtime = runtime.clone();
    let keys = app.state::<Arc<AtRestKeys>>().inner().clone();
    let identity = app.state::<Arc<DeviceIdentityStore>>().inner().clone();
    // Managed by account sync with the wiring above.
    let billing = app.state::<Arc<BillingService>>().inner().clone();
    let recovered = wiring.keychain_recovered.clone();
    let account = Arc::clone(&wiring.account);
    let session = app.state::<Session>().inner().clone();
    let config = session.registry().config().clone();
    let tools_session = session.clone();
    let tools_app = app.clone();
    let events_app = app.clone();
    let telemetry = services::telemetry(app);
    // `vault_view_file` renders PDF pages with the worker the file text runner reads with.
    let viewer = FileViewer {
        images: Arc::new(ImageService::new()),
        pdf: app
            .try_state::<Arc<WorkerHandle>>()
            .map(|worker| -> Arc<dyn PdfReader> { worker.inner().clone() }),
    };
    let build = move |open: &OpenVault| -> Option<VaultAgent> {
        let device_id = match open.vault.notes_writer(identity.clone()) {
            Ok(writer) => writer.device_id(),
            Err(error) => {
                tracing::warn!(scope = "AgentRuntime", %error, "no device identity; no vault agent");
                return None;
            }
        };
        // Agent records sync while the account is paid; the store queues what was written
        // meanwhile when it turns paid (#3545 28g).
        let store = AgentStore::open(
            StoreParts {
                vault: open.vault.clone(),
                vault_id: open.vault_id.clone(),
                keys: keys.clone(),
                device_id,
                gate: EntitlementGate::new(billing.subscribe_entitlement()),
                keychain_recovered: recovered.subscribe(),
                vault_recovery: {
                    let account = Arc::clone(&account);
                    Arc::new(move |error| {
                        account.raise_vault_recovery_needed(error);
                    })
                },
            },
            &runtime,
        );
        // Subscribe before checking `history_persisted()` so a background transition that
        // finishes between the check and the subscribe cannot be missed.
        let mut persisted = store.subscribe_persisted();
        if !store.history_persisted() {
            let persisted_app = events_app.clone();
            runtime.spawn(async move {
                if persisted.recv().await.is_ok() {
                    broadcast(
                        &persisted_app,
                        AgentConversationsChangedEvent {
                            conversation_id: String::new(),
                        },
                    );
                }
            });
        }
        let events_app = events_app.clone();
        let telemetry = telemetry.clone();
        let host = VaultGateHost::new(HostParts {
            vault_id: open.vault_id.clone(),
            config: config.clone(),
            store: Arc::clone(&store),
            events: Arc::new(move |event| {
                broadcast(&events_app, AgentEventEmittedEvent(event));
            }),
            track: Arc::new(move |event| {
                if let Some(telemetry) = &telemetry {
                    telemetry.track_main_event(event);
                }
            }),
        });
        let tools = DesktopToolHost::new(
            tools_session.clone(),
            open.vault_id.clone(),
            identity.clone(),
        );
        let tools = agent_tools::with_app_tools(
            &tools_app,
            tools,
            viewer.clone(),
            Some(agent_tools::wry_pdf_printer(&tools_app)),
        );
        let registry = Arc::new(ToolRegistry::new(Arc::new(tools)));
        Some(VaultAgent::new(open.vault_id.clone(), registry, Arc::new(host)).with_store(store))
    };
    let service = AgentService::new(Arc::new(build));
    service.attach(&session);
    // Each agent serves its vault on a loopback MCP server, which the CLI backends reach the
    // vault through; the local engine calls the same registry in process.
    service.serve_mcp(mcp_runtime);
    let agy = AgyPaths::from_process()
        .inspect_err(|error| {
            tracing::warn!(scope = "Agent", %error, "Antigravity config paths unavailable");
        })
        .ok();
    let config = CliConfig {
        workdirs: app.state::<AppPaths>().data_dir.join("agent-workdirs"),
        path: None,
        claude_config: claude_config_dir(),
        agy,
    };
    let local = LocalBackend::new(app.state::<LocalAgent>().inner().clone(), service.clone());
    let backends = Arc::new(CliBackends::new(config, service.clone()).with_local(local));
    // The note fold writes summaries with the same CLIs (`note-fold/agent.ts:15-24`).
    if let Some(fold) = app.try_state::<Arc<FoldAgents>>() {
        fold.attach_cli(backends.clone());
    }
    app.manage(service);
    app.manage(Arc::new(StreamTargets::default()));
    app.manage::<Arc<dyn ChatBackends>>(backends.clone());
    // Settings reads the CLIs' statuses and clears their memory through the same backends.
    app.manage(backends);
    Ok(())
}
