//! The account's side of sync: the session's auth signals reach the renderer as events, and the
//! open vault's supervisor runs while the account is signed in. Built once, after the vault boot
//! (the `Session` exists from `VaultOpen`).

use std::sync::Arc;

use memry_desktop::account::AccountService;
use memry_desktop::account::binding::BindingState;
use memry_desktop::account::session_events::{self, AccountEvent};
use memry_desktop::account::sync_attach::{AttachTrigger, SyncAttach};
use memry_desktop::account::vault_sync::{OpenVaultBinding, SyncWiring};
use memry_desktop::calendar_providers::google_sync::GoogleRunner;
use memry_desktop::canvas::mirror::CanvasSynced;
use memry_desktop::seams::reachability::DesktopReachability;
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore, SecureStoreHealth};
use memry_desktop::services::file_text::service::FileText;
use memry_desktop::session::Session;
use memry_desktop::shell::power::PowerEvent;
use memry_desktop::sync::disk::FolderPrune;
use memry_desktop::sync::signals::SessionEndReason;
use memry_desktop::vault::consumer::VaultTier;
use tauri::{AppHandle, Manager, Wry};
use tokio::sync::broadcast;
use tokio::sync::broadcast::error::RecvError;

use crate::commands::error::CommandError;
use crate::events::{
    AuthSessionExpiredEvent, CanvasCreatedEvent, SessionExpiredReason, SyncDeviceRemovedEvent,
    SyncLinkingApprovedEvent, SyncLinkingRequestedEvent, SyncStatusChangedEvent,
    SyncVaultBindingChangedEvent, SyncVaultRecoveryNeededEvent, VaultListChangedEvent,
    announce_canvas_deleted, announce_canvas_updated, broadcast, broadcast_sync_event,
    pulls_sticky_drafts,
};
use crate::power::PowerMonitor;
use crate::shell::{billing, folder_sync, services};
use crate::startup::{self, Stage};
use crate::windows::edge_tab;

pub fn register_stages() {
    startup::register(Stage::Schedulers, "start account sync", start);
}

fn start(app: &AppHandle<Wry>) -> Result<(), CommandError> {
    let runtime = tauri::async_runtime::handle().inner().clone();
    let account = app.state::<Arc<AccountService>>().inner().clone();
    let session = app.state::<Session>().inner().clone();

    // Subscribed before the first `attach_sync`, so the first supervisor's signals are heard.
    let emitter = app.clone();
    session_events::listen(
        &runtime,
        account.clone(),
        session.clone(),
        session.subscribe_auth_signals(),
        move |event| emit(&emitter, event),
    );

    let reachability = Arc::new(DesktopReachability::start(&runtime));
    // The e2e network switch (`e2e_set_network_online`) reaches it here.
    app.manage(reachability.clone());
    if let Some(online) = app.try_state::<services::TelemetryOnline>() {
        memry_desktop::telemetry::flush_loop::observe_reachability(
            reachability.as_ref(),
            online.0.clone(),
        );
    }
    let power = app.state::<PowerMonitor>().sender();
    let power_app = app.clone();
    forward_power(
        &runtime,
        power.subscribe(),
        Arc::new(PowerBridge {
            reachability: reachability.clone(),
            on_resume: Arc::new(move || {
                broadcast(&power_app, crate::events::AccountResumedEvent {});
                billing::on_focus(&power_app);
            }),
        }),
    );
    let recovery_app = app.clone();
    account.on_vault_recovery_needed(Arc::new(move |reason| {
        broadcast(&recovery_app, SyncVaultRecoveryNeededEvent { reason });
    }));
    let keychain_recovered = broadcast::Sender::new(4);
    let recovered = keychain_recovered.clone();
    let keyring = app.state::<Arc<KeyringStore>>().inner().clone();
    keyring.subscribe_recovered(move || {
        let _ = recovered.send(());
    });

    // One owner of the open vault's at-rest key, shared by sync and the agent (#3545 D3). Its
    // close hook is registered before sync's and the agent's, so it runs after both let go.
    let store = app.state::<Arc<DeviceIdentityStore>>().inner().clone();
    let at_rest_keys = account.at_rest_keys();
    let closing = Arc::clone(&at_rest_keys);
    session.on_close(
        "at-rest-key",
        Arc::new(move |open| closing.close(&open.vault)),
    );
    app.manage(at_rest_keys);

    app.manage(Arc::new(SyncAttach::new(
        account.clone(),
        keychain_recovered.clone(),
        reachability.as_ref(),
        Arc::new({
            let app = app.clone();
            move |status| broadcast(&app, SyncStatusChangedEvent(status.clone()))
        }),
    )));

    let billing = billing::manage(app, runtime.clone(), account.clone(), session.clone());
    let bindings = Arc::new(OpenVaultBinding::default());
    let binding_app = app.clone();
    let status_app = app.clone();
    let event_app = app.clone();
    let list_app = app.clone();
    let canvas_app = app.clone();
    let folder_app = app.clone();
    let calendar_app = app.clone();
    // Managed by the vault boot, a stage before this one.
    let tier = app
        .try_state::<Arc<VaultTier>>()
        .map(|tier| tier.inner().clone());
    let activity = tier.as_ref().map(|tier| tier.activity());
    let event_activity = activity.clone();
    let wiring = Arc::new(SyncWiring {
        runtime,
        account,
        registry: session.registry().clone(),
        store,
        reachability,
        power: Some(power),
        keychain_recovered,
        keychain_unavailable: Arc::new(move || keyring.health() == SecureStoreHealth::Unavailable),
        telemetry: services::telemetry(app),
        on_status: Arc::new(move |status| {
            // `runtime.ts:212`: the activity log keeps a note too large to sync.
            if let Some(activity) = &activity {
                activity.record_sync_status(status);
            }
            if let Some(telemetry) = services::telemetry(&status_app) {
                telemetry.set_sync_state(if status.sync_eligible {
                    "enabled"
                } else {
                    "disabled"
                });
            }
            broadcast(&status_app, SyncStatusChangedEvent(status.clone()));
        }),
        on_event: Arc::new(move |event| {
            // `sync-attachment-handlers.ts:756,997`: the activity log keeps failed transfers.
            if let Some(activity) = &event_activity {
                activity.record_sync_event(event);
            }
            // Read at each event: `ml_worker::register` manages it only when the PDF worker exists.
            if let Some(file_text) = event_app.try_state::<Arc<FileText>>() {
                file_text.sync_event(event);
            }
            // A pulled Google account starts its runner (#7378).
            if let Some(runner) = event_app.try_state::<Arc<GoogleRunner>>() {
                runner.sync_applied(event);
            }
            broadcast_sync_event(&event_app, event);
            // The windows heard `sticky:drafts-changed` above; the tab shows, updates or hides.
            if pulls_sticky_drafts(event) {
                edge_tab::refresh(&event_app);
            }
        }),
        bindings: bindings.clone(),
        on_binding: Arc::new(move |state: &BindingState| {
            broadcast(&binding_app, SyncVaultBindingChangedEvent(state.into()));
        }),
        on_vault_list_changed: Arc::new(move || broadcast(&list_app, VaultListChangedEvent)),
        tier,
        on_canvas: Arc::new(move |synced| match synced {
            CanvasSynced::Created(canvas) => broadcast(&canvas_app, CanvasCreatedEvent { canvas }),
            CanvasSynced::Updated(canvas) => announce_canvas_updated(&canvas_app, canvas),
            CanvasSynced::Deleted(id) => announce_canvas_deleted(&canvas_app, id),
        }),
        // Spawned, never awaited: a prune waits for the folder to be left alone.
        on_folder_prune: Arc::new(move |prune| {
            let app = folder_app.clone();
            match prune {
                FolderPrune::Deleted(path) => {
                    tauri::async_runtime::spawn(folder_sync::remote_folder_deleted(app, path));
                }
                FolderPrune::Left(path) => {
                    tauri::async_runtime::spawn(folder_sync::prune_deleted_folders(app, path));
                }
            }
        }),
        on_gate: Arc::new(move |gate| billing.attach_gate(gate)),
        // Read at each page: `calendar_google::register` manages the runner.
        on_calendar_push: Arc::new(move || {
            if let Some(runner) = calendar_app.try_state::<Arc<GoogleRunner>>() {
                runner.push_soon();
            }
        }),
    });
    app.manage(bindings);
    app.manage(wiring);
    attach(app.clone(), AttachTrigger::Launch);
    Ok(())
}

/// Runs the open vault's supervisor when the account is signed in, after each sign-in that ends
/// with the master key in the keychain. A supervisor already running is rebuilt, so it reads the
/// new account. The account check runs first (`SyncAttach`): a master key confirmed not the
/// account's never syncs, and one that cannot be checked now holds the attach until it can.
/// The Google runner hears the sign-in at once, so its push channels register now (#7393).
pub fn attach_if_signed_in(app: AppHandle<Wry>) {
    if let (Some(service), Some(account)) = (
        services::telemetry(&app),
        app.try_state::<Arc<AccountService>>(),
    ) {
        service.set_auth_state(if account.is_signed_in() {
            "signed_in"
        } else {
            "anonymous"
        });
    }
    if let Some(runner) = app.try_state::<Arc<GoogleRunner>>() {
        runner.signed_in();
    }
    attach(app, AttachTrigger::Flow);
}

fn attach(app: AppHandle<Wry>, trigger: AttachTrigger) {
    tauri::async_runtime::spawn(async move {
        let (Some(wiring), Some(gate)) = (
            app.try_state::<Arc<SyncWiring>>()
                .map(|w| w.inner().clone()),
            app.try_state::<Arc<SyncAttach>>()
                .map(|g| g.inner().clone()),
        ) else {
            return;
        };
        let session = app.state::<Session>().inner().clone();
        let attaching = session.clone();
        gate.run(&session, trigger, move || {
            attaching.attach_sync(wiring.factory());
        })
        .await;
    });
}

/// After a sign-in registered this device: an empty open vault joins the account's vault
/// (`adoptAccountVaultIfAbsent`, before its first push), then sync attaches.
pub fn after_sign_in(app: AppHandle<Wry>) {
    tauri::async_runtime::spawn(async move {
        if let Some(open) = app.state::<Session>().current() {
            let account = app.state::<Arc<AccountService>>().inner().clone();
            if let Err(error) = account.adopt_account_vault_if_absent(&open).await {
                tracing::warn!(scope = "Binding", "account vault adoption failed: {error}");
            }
        }
        attach_if_signed_in(app);
    });
}

fn emit(app: &AppHandle<Wry>, event: AccountEvent) {
    match event {
        AccountEvent::SessionExpired { reason } => broadcast(
            app,
            AuthSessionExpiredEvent {
                reason: match reason {
                    SessionEndReason::RefreshRejected => SessionExpiredReason::RefreshRejected,
                },
            },
        ),
        AccountEvent::DeviceRevoked { unsynced_count } => {
            if let Some(service) = services::telemetry(app) {
                service.set_auth_state("anonymous");
            }
            broadcast(
                app,
                SyncDeviceRemovedEvent {
                    unsynced_count: u32::try_from(unsynced_count).unwrap_or(u32::MAX),
                },
            );
        }
        AccountEvent::LinkingRequest {
            session_id,
            new_device_name,
            new_device_platform,
        } => broadcast(
            app,
            SyncLinkingRequestedEvent {
                session_id,
                new_device_name,
                new_device_platform,
            },
        ),
        AccountEvent::LinkingApproved { session_id } => {
            broadcast(app, SyncLinkingApprovedEvent { session_id });
        }
    }
}

/// What a sleep and a wake change.
trait PowerSink {
    fn on_power_suspend(&self);
    fn on_power_resume(&self);
}

struct PowerBridge {
    reachability: Arc<DesktopReachability>,
    on_resume: Arc<dyn Fn() + Send + Sync>,
}

impl PowerSink for PowerBridge {
    fn on_power_suspend(&self) {
        self.reachability.on_power_suspend();
    }

    fn on_power_resume(&self) {
        self.reachability.on_power_resume();
        (self.on_resume)();
    }
}

/// Sleep takes the network offline at once and wake reads it again (`network.ts`) plus triggers a
/// throttled billing refresh for accounts awaiting upgrade or encryption setup.
fn forward_power(
    runtime: &tokio::runtime::Handle,
    events: broadcast::Receiver<PowerEvent>,
    sink: Arc<impl PowerSink + Send + Sync + 'static>,
) {
    runtime.spawn(relay_power(events, sink));
}

async fn relay_power(mut events: broadcast::Receiver<PowerEvent>, sink: Arc<impl PowerSink>) {
    loop {
        match events.recv().await {
            Ok(PowerEvent::Suspend) => sink.on_power_suspend(),
            Ok(PowerEvent::Resume) => sink.on_power_resume(),
            Ok(PowerEvent::SessionEnding) => {}
            Err(RecvError::Lagged(missed)) => {
                // A missed `Resume` would leave sync offline until the next address event, and
                // reading the addresses again while awake changes nothing.
                tracing::warn!(
                    scope = "Power",
                    "missed {missed} power events; reading reachability again"
                );
                sink.on_power_resume();
            }
            Err(RecvError::Closed) => return,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use memry_desktop::shell::power::PowerEvent;
    use tokio::sync::broadcast;

    use super::{PowerSink, relay_power};

    #[derive(Default)]
    struct Seen(Mutex<Vec<PowerEvent>>);

    impl PowerSink for Seen {
        fn on_power_suspend(&self) {
            self.0.lock().unwrap().push(PowerEvent::Suspend);
        }

        fn on_power_resume(&self) {
            self.0.lock().unwrap().push(PowerEvent::Resume);
        }
    }

    #[test]
    fn a_lagged_receiver_that_missed_the_wake_reads_reachability_again() {
        let (sender, events) = broadcast::channel(2);
        // The two kept events are not a wake: the dropped `Resume` is the only one.
        for event in [
            PowerEvent::Suspend,
            PowerEvent::Resume,
            PowerEvent::SessionEnding,
            PowerEvent::SessionEnding,
        ] {
            sender.send(event).unwrap();
        }
        drop(sender);
        let seen = Arc::new(Seen::default());

        tauri::async_runtime::block_on(relay_power(events, seen.clone()));

        assert_eq!(*seen.0.lock().unwrap(), [PowerEvent::Resume]);
    }
}
