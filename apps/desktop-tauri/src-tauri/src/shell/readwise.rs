//! The open vault's Readwise run service (`readwise::scheduler::ReadwiseRuns`): built with every
//! vault open and for the vault open at launch, stopped with every close, so a vault switch
//! rebuilds it over the new vault's token and run state. A sign-out cancels the run in flight;
//! the schedule goes on and the next run pulls with no claim, as a signed-out install does.
//! The run status reaches the renderer as `ImportReadwiseStatusChangedEvent`. A quit stops the
//! runs at its `stop-schedulers` step, before sync stops (Electron `index.ts:2243-2244`).

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use memry_desktop::account::AccountService;
use memry_desktop::attachments::RemoteImages;
use memry_desktop::editor::EditorHost;
use memry_desktop::launch_env::LaunchEnv;
use memry_desktop::notes::index::NoteIndex;
use memry_desktop::notes::service::NotesService;
use memry_desktop::paths::DEVICE_VAR;
use memry_desktop::readwise::client::ReadwiseClient;
use memry_desktop::readwise::engine::Engine;
use memry_desktop::readwise::library::Library;
use memry_desktop::readwise::pull_gate::{PullGate, SyncView};
use memry_desktop::readwise::run_types::{RunGate, system_time_zone};
use memry_desktop::readwise::scheduler::{ReadwiseRuns, RunsParts};
use memry_desktop::readwise::slot::ReadwiseSlot;
use memry_desktop::readwise::sync_view::SessionSyncView;
use memry_desktop::readwise::token::ReadwiseToken;
use memry_desktop::seams::reachability::DesktopReachability;
use memry_desktop::seams::secure_store::{DeviceIdentityStore, GenericSecrets, KeyringStore};
use memry_desktop::session::{OpenVault, Session};
use memry_desktop::shell::shutdown::StepFn;
use memry_desktop::vault::activity::ActivityLog;
use tauri::{AppHandle, Manager, Runtime, Wry};
use url::Url;

use crate::commands::error::CommandError;
use crate::events::{ImportReadwiseStatusChangedEvent, broadcast};
use crate::shell::services;
use crate::shutdown::ShutdownService;
use crate::startup::{self, Stage};

const SCOPE: &str = "Readwise:Shell";

/// The e2e switch that points the Readwise client at a spec's fake server (HOOKS.md).
pub const TEST_ORIGIN_VAR: &str = "MEMRY_TEST_READWISE_ORIGIN";

pub fn register_stages() {
    startup::register(Stage::Schedulers, "start Readwise runs", start);
}

/// After the account stage, which manages the reachability this reads.
fn start(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let slot = Arc::new(ReadwiseSlot::default());
    let session = app.state::<Session>().inner().clone();
    let builder = app.clone();
    slot.attach(&session, Arc::new(move |open| runs_for(&builder, open)));
    app.manage(Arc::clone(&slot));
    match app.try_state::<ShutdownService>() {
        Some(shutdown) => {
            if let Err(error) = shutdown.register("stop-schedulers", quit_step(&slot)) {
                tracing::error!(scope = SCOPE, %error, "a quit does not stop Readwise");
            }
        }
        None => tracing::error!(
            scope = SCOPE,
            "no shutdown service: a quit does not stop Readwise"
        ),
    }
    // The launch vault opened before the hooks existed. Off the setup thread: a build reads
    // the keychain.
    let launch = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(open) = session.current() {
            slot.settle(&session, &open, runs_for(&launch, &open));
        }
    });
    Ok(())
}

/// The quit's `stop-schedulers` step: cancels the run in flight, waits for it off the async
/// runtime, and starts no run after. The cursor keeps the last committed book.
pub fn quit_step(slot: &Arc<ReadwiseSlot>) -> StepFn {
    let slot = Arc::clone(slot);
    Arc::new(move |_, _| {
        let slot = Arc::clone(&slot);
        Box::pin(async move {
            tauri::async_runtime::spawn_blocking(move || slot.shut_down())
                .await
                .map_err(|error| error.to_string())
        })
    })
}

/// A sign-out stops the run in flight; the next tick runs signed out.
pub fn cancel_run<R: Runtime>(app: &AppHandle<R>) {
    if let Some(runs) = app
        .try_state::<Arc<ReadwiseSlot>>()
        .and_then(|slot| slot.current())
    {
        runs.cancel();
    }
}

fn runs_for(app: &AppHandle<Wry>, open: &OpenVault) -> Option<Arc<ReadwiseRuns>> {
    match build(app, open) {
        Ok(runs) => {
            let notify = app.clone();
            runs.status()
                .on_change(move || broadcast(&notify, ImportReadwiseStatusChangedEvent));
            Some(runs)
        }
        Err(error) => {
            tracing::error!(scope = SCOPE, %error, "Readwise does not run for this vault");
            None
        }
    }
}

fn managed<T: Send + Sync + 'static + Clone>(
    app: &AppHandle<Wry>,
    what: &str,
) -> Result<T, String> {
    app.try_state::<T>()
        .map(|state| state.inner().clone())
        .ok_or_else(|| format!("no {what}"))
}

fn now_ms() -> i64 {
    let since = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
}

fn build(app: &AppHandle<Wry>, open: &OpenVault) -> Result<Arc<ReadwiseRuns>, String> {
    let notes: Arc<NotesService> = managed(app, "notes service")?;
    let index: Arc<NoteIndex> = managed(app, "note index")?;
    let account: Arc<AccountService> = managed(app, "account")?;
    let keyring: Arc<KeyringStore> = managed(app, "keychain")?;
    let runtime = tauri::async_runtime::handle().inner().clone();
    let indexed = Arc::clone(&index);
    let library = Library::new(
        open.clone(),
        notes,
        managed::<Arc<EditorHost>>(app, "editor host")?,
        managed::<Arc<RemoteImages>>(app, "remote images")?,
        Arc::new(move || indexed.indexing().is_some()),
        runtime.clone(),
        managed::<Arc<ActivityLog>>(app, "activity log")?,
    );
    let device = app.state::<LaunchEnv>().get(DEVICE_VAR).map(str::to_owned);
    let token = || {
        let secrets: Arc<dyn GenericSecrets> = keyring.clone();
        ReadwiseToken::new(secrets, &open.path, device.as_deref()).map_err(|e| e.to_string())
    };
    let (ids, names, signed) = (
        Arc::clone(&account),
        Arc::clone(&account),
        Arc::clone(&account),
    );
    let sync: Arc<dyn SyncView> = Arc::new(SessionSyncView::new(
        app.state::<Session>().inner().clone(),
        index,
        runtime,
        Arc::new(move || ids.device_id()),
        Arc::new(move || names.device_name()),
        Arc::new(move || signed.sync_facts().0),
    ));
    let identity: Arc<DeviceIdentityStore> = managed(app, "device identity store")?;
    let settings = (open.vault).settings(identity).map_err(|e| e.to_string())?;
    let gate = Arc::new(PullGate::new(
        library.store(),
        settings,
        token()?,
        Arc::clone(&sync),
    ));
    let clock = Arc::new(now_ms);
    let client = test_origin(&app.state::<LaunchEnv>())
        .map_or_else(ReadwiseClient::new, ReadwiseClient::at_origin);
    let engine = Engine::new(
        client.clone(),
        Arc::clone(&gate) as Arc<dyn RunGate>,
        clock.clone(),
        Arc::new(system_time_zone),
    );
    let reachability = app
        .try_state::<Arc<DesktopReachability>>()
        .map(|state| state.inner().clone());
    let telemetry = services::telemetry(app);
    Ok(Arc::new(ReadwiseRuns::new(RunsParts {
        library,
        engine,
        gate,
        token: token()?,
        client,
        sync,
        online: Arc::new(move || reachability.as_ref().is_none_or(|r| r.is_online())),
        clock,
        track: Arc::new(move |event| {
            if let Some(telemetry) = &telemetry {
                telemetry.track(event);
            }
        }),
    })))
}

/// The origin `MEMRY_TEST_READWISE_ORIGIN` names under an e2e build's open gate, so a spec runs
/// against its fake Readwise server; `None` everywhere else.
pub fn test_origin(env: &LaunchEnv) -> Option<Url> {
    crate::shell::test_origin::read(env, TEST_ORIGIN_VAR)
}
