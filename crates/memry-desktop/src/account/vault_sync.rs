//! The open vault's sync, wired to the account: the [`SupervisorFactory`] the shell attaches
//! (`Session::attach_sync`) and the binding each supervisor's gate holds, ported from Electron's
//! runtime start (`sync/runtime.ts:194`) and `vault-account-binding.ts:141-227`.
//!
//! Each vault that opens gets its own gate. A task decides the vault's binding
//! ([`AccountService::apply_open_vault_binding`]), tells the gate, and retries an `Unknown` every
//! [`BINDING_RETRY`] while that gate lives. [`OpenVaultBinding`] holds the latest state next to
//! the gate for the binding commands; with no supervisor it reads `Bound`, Electron's neutral
//! state.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;

use memry_core::api::search::Search;
use memry_core::api::vault::Vault;
use memry_core::domain::canvas;
use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use memry_core::seams::secure_store::SecureStore;
use memry_core::sync::driver::ApplyObserver;
use tokio::sync::broadcast;

use super::binding::{Applied, BindingChoice, BindingState, read_binding};
use super::{AccountError, AccountKeyCheck, AccountService};
use crate::calendar_providers::pulled_push::{PulledMergePush, PushSoon};
use crate::canvas::asset_release::DesktopCanvasAssets;
use crate::canvas::asset_sync::CanvasHolds;
use crate::canvas::mirror::{CanvasMirror, CanvasSyncedHook};
use crate::canvas::service::CanvasService;
use crate::registry::VaultRegistry;
use crate::session::at_rest_key::KeyMismatch;
use crate::session::{OpenVault, SupervisorFactory, lock};
use crate::shell::power::PowerEvent;
use crate::sync::attachments::AttachmentSync;
use crate::sync::attachments::vault_files::DesktopVaultFiles;
use crate::sync::backend::{KeychainUnavailable, SyncBackend, VaultSyncBackend, read_auth_facts};
use crate::sync::disk::{DiskObserver, FolderPruneHook};
use crate::sync::events::OnSyncEvent;
use crate::sync::first_sync_running::FirstSyncRunning;
use crate::sync::gate::{self, GateDecision, SyncNotStartedReason, SyncStartGate};
use crate::sync::note_body_flush::NoteBodyFlush;
use crate::sync::signals::AuthSignals;
use crate::sync::status::SyncStatus;
use crate::sync::supervisor::{SupervisorParts, SyncSupervisor};
use crate::telemetry::Service;
use crate::vault::consumer::VaultTier;

/// `BINDING_RETRY_MS`: initial wait before an `Unknown` binding retries; doubles up to
/// [`MAX_BINDING_RETRY`] and resets when reachability returns online.
pub const BINDING_RETRY: Duration = Duration::from_secs(60);
/// Ceiling for exponential backoff when vault binding stays `Unknown`.
pub const MAX_BINDING_RETRY: Duration = Duration::from_secs(30 * 60);

pub(crate) fn binding_retry(attempt: u32) -> Duration {
    BINDING_RETRY
        .saturating_mul(1u32 << attempt.min(16))
        .min(MAX_BINDING_RETRY)
}

struct OnlineSignal(broadcast::Sender<()>);

impl ReachabilityObserver for OnlineSignal {
    fn on_change(&self, reachable: Reachable) {
        if reachable != Reachable::Offline {
            let _ = self.0.send(());
        }
    }
}

/// The open vault's binding and the gate it was told to.
#[derive(Default)]
pub struct OpenVaultBinding {
    slot: Mutex<Option<Slot>>,
    online: OnceLock<broadcast::Sender<()>>,
}

struct Slot {
    gate: Weak<SyncStartGate>,
    /// `None` until the first decision, which is always reported: the vault before may have
    /// been held, and the renderer still shows its binding.
    state: Option<BindingState>,
}

impl OpenVaultBinding {
    /// The binding of the vault sync runs for; `Bound` when none runs (`NEUTRAL_STATE`).
    pub fn state(&self) -> BindingState {
        match lock(&self.slot).as_ref() {
            Some(slot) if slot.gate.strong_count() > 0 => {
                slot.state.clone().unwrap_or(BindingState::Bound)
            }
            _ => BindingState::Bound,
        }
    }

    /// Sets the running supervisor's binding and entitlement as the binding task and billing
    /// would (e2e `e2e_set_gate_inputs`, until Steps 19 and 20 own both). `false` with no
    /// supervisor running.
    pub fn set_gate_inputs(
        &self,
        binding: crate::sync::gate::VaultBinding,
        entitlement: crate::sync::gate::Entitlement,
    ) -> bool {
        let Some(gate) = self.gate() else {
            return false;
        };
        gate.set_binding(binding);
        gate.set_entitlement(entitlement);
        true
    }

    /// The gate of the running supervisor.
    fn gate(&self) -> Option<Arc<SyncStartGate>> {
        lock(&self.slot)
            .as_ref()
            .and_then(|slot| slot.gate.upgrade())
    }

    fn track(&self, gate: &Arc<SyncStartGate>) {
        // Reads as Electron's neutral `Bound` until the first decision, as with no supervisor: a
        // read right after sign-in is not `unknown`.
        *lock(&self.slot) = Some(Slot {
            gate: Arc::downgrade(gate),
            state: None,
        });
    }

    fn subscribe_online(&self, reachability: &dyn Reachability) -> broadcast::Receiver<()> {
        self.online
            .get_or_init(|| {
                let tx = broadcast::Sender::new(4);
                reachability.observe(Arc::new(OnlineSignal(tx.clone())));
                tx
            })
            .subscribe()
    }

    /// Records `state` for `gate` and tells it; `false` when `gate` is no longer the open
    /// vault's or the state did not change.
    fn publish(&self, gate: &Arc<SyncStartGate>, state: &BindingState) -> bool {
        let mut slot = lock(&self.slot);
        let Some(current) = slot
            .as_mut()
            .filter(|s| Weak::ptr_eq(&s.gate, &Arc::downgrade(gate)))
        else {
            return false;
        };
        gate.set_binding(state.gate());
        if current.state.as_ref() == Some(state) {
            return false;
        }
        current.state = Some(state.clone());
        true
    }
}

/// Told each new gate before its supervisor starts.
pub type GateHook = Arc<dyn Fn(&Arc<SyncStartGate>) + Send + Sync>;

/// What a supervisor of the app is built from, beyond the open vault.
pub struct SyncWiring {
    pub runtime: tokio::runtime::Handle,
    pub account: Arc<AccountService>,
    pub registry: VaultRegistry,
    /// The app's keychain store (the device identity store).
    pub store: Arc<dyn SecureStore>,
    pub reachability: Arc<dyn Reachability>,
    pub power: Option<broadcast::Sender<PowerEvent>>,
    /// Fired by `KeyringStore::subscribe_recovered`.
    pub keychain_recovered: broadcast::Sender<()>,
    /// `KeyringStore::health` is `Unavailable`.
    pub keychain_unavailable: KeychainUnavailable,
    pub telemetry: Option<Arc<Service>>,
    pub on_status: Arc<dyn Fn(&SyncStatus) + Send + Sync>,
    pub on_event: OnSyncEvent,
    pub bindings: Arc<OpenVaultBinding>,
    /// Each binding change of the open vault (`sync:vault-binding-changed`).
    pub on_binding: Arc<dyn Fn(&BindingState) + Send + Sync>,
    /// A vault directory refresh changed a vault's icon (`vault:list-changed`).
    pub on_vault_list_changed: Arc<dyn Fn() + Send + Sync>,
    /// The vault tier pulled bodies and locks reach the disk through (`sync::disk`); `None` in a
    /// test that serves no vault files.
    pub tier: Option<Arc<VaultTier>>,
    /// Each canvas a sync pull created, changed or deleted (`canvas:created`, `canvas:updated`,
    /// `canvas:deleted`).
    pub on_canvas: CanvasSyncedHook,
    /// Each folder a pulled delete may have emptied, for the shell to prune (`sync::disk`).
    pub on_folder_prune: FolderPruneHook,
    /// Each new gate, before its supervisor starts: billing tells it the plan
    /// (`BillingService::attach_gate`).
    pub on_gate: GateHook,
    /// A pulled page queued calendar pushes (`GoogleRunner::push_soon`).
    pub on_calendar_push: PushSoon,
}

/// Synced canvases reach their documents and images ([`CanvasMirror`]), and a canvas holds the
/// chunks of its images before it pushes ([`CanvasHolds`]). With no canvas store neither runs,
/// and the next open's reconcile catches the documents up.
fn with_canvases(
    backend: VaultSyncBackend,
    open: &OpenVault,
    store: &Arc<dyn SecureStore>,
    synced: &CanvasSyncedHook,
) -> VaultSyncBackend {
    match CanvasService::open(open, Arc::clone(store)) {
        Ok(service) => {
            let service = Arc::new(service);
            let mirror = CanvasMirror {
                service: Arc::clone(&service),
                synced: Arc::clone(synced),
            };
            let holds = CanvasHolds::new(service, Arc::clone(store));
            backend
                .with_observer(Arc::new(mirror))
                .with_pre_push_hook(canvas::ITEM_TYPE, Arc::new(holds))
        }
        Err(error) => {
            tracing::error!(scope = "CanvasMirror", %error, "synced canvases will not reach their documents");
            backend
        }
    }
}

/// Pulled calendar merges queue their provider push; with no calendar store they wait for the
/// item's next local change.
fn calendar_push(
    open: &OpenVault,
    store: &Arc<dyn SecureStore>,
    push_soon: &PushSoon,
) -> Option<Arc<dyn ApplyObserver>> {
    match open.vault.calendar(Arc::clone(store)) {
        Ok(calendar) => Some(Arc::new(PulledMergePush::new(
            calendar,
            Arc::clone(push_soon),
        ))),
        Err(error) => {
            tracing::error!(scope = "PulledMergePush", %error, "pulled calendar merges will not queue a push");
            None
        }
    }
}

/// The open vault without keeping it open: a closed vault ends the binding task.
struct HeldOpen {
    path: PathBuf,
    vault_id: String,
    name: String,
    vault: Weak<Vault>,
    search: Weak<Search>,
    first_sync: FirstSyncRunning,
}

impl HeldOpen {
    fn new(open: &OpenVault) -> Self {
        Self {
            path: open.path.clone(),
            vault_id: open.vault_id.clone(),
            name: open.name.clone(),
            vault: Arc::downgrade(&open.vault),
            search: Arc::downgrade(&open.search),
            first_sync: open.first_sync.clone(),
        }
    }

    fn get(&self) -> Option<OpenVault> {
        Some(OpenVault {
            path: self.path.clone(),
            vault_id: self.vault_id.clone(),
            name: self.name.clone(),
            vault: self.vault.upgrade()?,
            search: self.search.upgrade()?,
            first_sync: self.first_sync.clone(),
        })
    }
}

impl SyncWiring {
    /// What the open vault's gate decides now, read off its binding and entitlement and the
    /// account's facts; `Unavailable` with no supervisor (blocking: reads the master key).
    pub fn start_decision(&self) -> GateDecision {
        let Some(gate) = self.bindings.gate() else {
            return GateDecision::NotStarted(SyncNotStartedReason::Unavailable);
        };
        let (signed_in, recovery_confirmed) = self.account.sync_facts();
        let facts = read_auth_facts(signed_in, recovery_confirmed, self.store.as_ref());
        gate::evaluate(&gate.inputs(facts))
    }

    /// The factory `Session::attach_sync` takes. It also lets the session's key owner ask this
    /// account to confirm the key it read before it rebinds a stale vault verifier.
    pub fn factory(self: Arc<Self>) -> SupervisorFactory {
        let account = Arc::downgrade(&self.account);
        self.account.at_rest_keys().confirm_with(
            self.runtime.clone(),
            Arc::new(move |vault, local| {
                let account = account.clone();
                Box::pin(async move {
                    let Some(account) = account.upgrade() else {
                        return KeyMismatch::Recover;
                    };
                    // Agent Chat can open even when the sync gate holds a foreign vault.
                    let (Some(epoch), Ok(Some(binding))) =
                        (account.signed_in_epoch(), read_binding(vault))
                    else {
                        return KeyMismatch::Preserve;
                    };
                    if account.session.account_user_id().as_ref() != Some(&binding.user_id) {
                        return KeyMismatch::Preserve;
                    }
                    if account.check_key_against_account(&local).await != AccountKeyCheck::Match {
                        return KeyMismatch::Recover;
                    }
                    // Rebinding deletes sealed records. After a reset there is no cloud copy to pull.
                    match account.session.mobile_vaults(None).await {
                        Ok(directory)
                            if !directory.after_reset
                                && directory.history.is_some()
                                && account.signed_in_epoch() == Some(epoch)
                                && account.session.account_user_id().as_ref() == Some(&binding.user_id)
                                && matches!(read_binding(vault), Ok(Some(current)) if current == binding) =>
                        {
                            KeyMismatch::Rebind
                        }
                        Ok(_) => KeyMismatch::Preserve,
                        Err(error) => {
                            tracing::warn!(%error, "cannot check reset history; preserving local records");
                            KeyMismatch::Preserve
                        }
                    }
                })
            }),
        );
        Arc::new(move |open: &OpenVault, signals: &AuthSignals| Some(self.start(open, signals)))
    }

    fn start(self: &Arc<Self>, open: &OpenVault, signals: &AuthSignals) -> SyncSupervisor {
        let gate = Arc::new(SyncStartGate::default());
        self.bindings.track(&gate);
        (self.on_gate)(&gate);
        let account = Arc::clone(&self.account);
        let attachments = self.attachments(open);
        let body_flush = NoteBodyFlush::new(self.runtime.clone());
        let backend = VaultSyncBackend::new(
            Arc::clone(&open.vault),
            account.shared_session(),
            Arc::clone(&self.store),
            Arc::clone(&self.reachability),
            Vec::new(),
            Arc::new(move || account.sync_facts()),
            self.account.at_rest_keys(),
        )
        .with_vault_root(open.path.clone())
        .with_first_sync(open.first_sync.clone())
        .with_body_flush(Arc::clone(&body_flush))
        .with_attachments(attachments)
        .with_keychain_health(Arc::clone(&self.keychain_unavailable))
        .with_vault_recovery({
            let account = Arc::clone(&self.account);
            Arc::new(move |error| {
                account.raise_vault_recovery_needed(error);
            })
        });
        let backend = match &self.tier {
            Some(tier) => backend
                .with_own_writes(tier.own_files())
                .with_observer(Arc::new(
                    DiskObserver::new(Arc::clone(tier), open.path.clone(), Arc::clone(&open.vault))
                        .with_folders(Arc::clone(&self.on_folder_prune)),
                )),
            None => backend,
        };
        let backend = with_canvases(backend, open, &self.store, &self.on_canvas);
        let backend = match calendar_push(open, &self.store, &self.on_calendar_push) {
            Some(push) => backend.with_observer(push),
            None => backend,
        };
        let supervisor = SyncSupervisor::start(
            &self.runtime,
            SupervisorParts {
                backend: Arc::new(backend) as Arc<dyn SyncBackend>,
                gate: Arc::clone(&gate),
                reachability: Arc::clone(&self.reachability),
                power: self.power.as_ref().map(broadcast::Sender::subscribe),
                keychain_recovered: Some(self.keychain_recovered.subscribe()),
                db: open.vault.db_handle(),
                telemetry: self.telemetry.clone(),
                signals: signals.clone(),
                on_status: Arc::clone(&self.on_status),
                on_event: Arc::clone(&self.on_event),
            },
        )
        .with_body_flush(body_flush);
        self.runtime
            .spawn(Arc::clone(self).bind(HeldOpen::new(open), Arc::downgrade(&gate)));
        supervisor
    }

    /// The vault's attachment drivers. Background downloads follow
    /// `sync.attachmentAutoDownload`, read at each request; an unreadable setting keeps its
    /// default, on.
    fn attachments(&self, open: &OpenVault) -> AttachmentSync {
        let (vault, store) = (Arc::clone(&open.vault), Arc::clone(&self.store));
        let auto_download = Arc::new(move || {
            let value = vault
                .app_settings(Arc::clone(&store))
                .map_err(|error| error.to_string())
                .and_then(|settings| {
                    settings
                        .get_path("sync.attachmentAutoDownload")
                        .map_err(|error| error.to_string())
                });
            match value {
                Ok(Some(serde_json::Value::Bool(on))) => on,
                Ok(_) => true,
                Err(error) => {
                    tracing::warn!(%error, "could not read sync.attachmentAutoDownload; downloading");
                    true
                }
            }
        });
        let sync = AttachmentSync::new(
            open.vault.db_handle(),
            Arc::new(DesktopVaultFiles::new(open.path.clone())),
            auto_download,
            Arc::clone(&self.on_event),
            self.reachability.as_ref(),
            self.runtime.clone(),
        )
        .with_canvas_assets(Arc::new(DesktopCanvasAssets::new(open.path.clone())));
        match &self.tier {
            Some(tier) => {
                sync.watch_notes(tier.subscribe());
                sync.watch_file_notes(tier.subscribe());
                let (tier, vault) = (Arc::clone(tier), Arc::clone(&open.vault));
                sync.with_file_note_rows(Arc::new(move |note_id| {
                    tier.place_file_note(&vault, note_id);
                }))
            }
            None => sync,
        }
    }

    /// Decides the vault's binding, tells its gate, and retries `Unknown` with capped exponential
    /// backoff while the gate lives (retrying immediately when reachability returns online).
    async fn bind(self: Arc<Self>, held: HeldOpen, gate: Weak<SyncStartGate>) {
        let mut attempt: u32 = 0;
        loop {
            let mut online = self.bindings.subscribe_online(self.reachability.as_ref());
            // A closed vault or a stopped sync (a sign-out detaches it) decides nothing.
            if gate.upgrade().is_none() {
                return;
            }
            let Some(open) = held.get() else { return };
            let state = match self
                .account
                .apply_open_vault_binding(&open, &self.registry)
                .await
            {
                Ok(Applied::Start) => BindingState::Bound,
                Ok(Applied::Held(state)) => state,
                Err(error) => {
                    tracing::warn!(scope = "Binding", "vault ownership check failed: {error}");
                    BindingState::Unknown
                }
            };
            drop(open);
            let Some(live) = gate.upgrade() else { return };
            if self.bindings.publish(&live, &state) {
                (self.on_binding)(&state);
            }
            if state == BindingState::Bound {
                // Sync starts for this vault: register it with the account (`runtime.ts:897`).
                self.refresh_vault_directory();
            }
            drop(live);
            if state != BindingState::Unknown {
                return;
            }
            let retry = binding_retry(attempt);
            attempt = attempt.saturating_add(1);
            tokio::select! {
                _ = online.recv() => { attempt = 0; }
                () = tokio::time::sleep(retry) => {}
            }
        }
    }

    /// `resolveOpenVaultBinding`: the user's answer for the open vault, then its gate.
    pub fn resolve(
        &self,
        open: &OpenVault,
        choice: BindingChoice,
    ) -> Result<BindingState, AccountError> {
        let current = self.bindings.state();
        let state =
            self.account
                .resolve_open_vault_binding(open, &self.registry, &current, choice)?;
        if let Some(gate) = self.bindings.gate()
            && self.bindings.publish(&gate, &state)
        {
            (self.on_binding)(&state);
        }
        if state == BindingState::Bound {
            // `vault-binding-resolve.ts:54`.
            self.refresh_vault_directory();
        }
        Ok(state)
    }

    /// A forced vault directory refresh in the background; an icon it changes is announced.
    pub fn refresh_vault_directory(&self) {
        let account = Arc::clone(&self.account);
        let registry = self.registry.clone();
        let on_changed = Arc::clone(&self.on_vault_list_changed);
        self.runtime.spawn(async move {
            if account.refresh_vault_directory(&registry, true).await {
                on_changed();
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A switch rebuilds the supervisor: a late answer for the closed vault's gate never
    /// replaces the open vault's state, and with no supervisor the state is neutral.
    #[test]
    fn only_the_open_vaults_gate_takes_a_state_and_none_reads_bound() {
        let bindings = OpenVaultBinding::default();
        let closed = Arc::new(SyncStartGate::default());
        bindings.track(&closed);
        let open = Arc::new(SyncStartGate::default());
        bindings.track(&open);

        assert_eq!(bindings.state(), BindingState::Bound, "before any decision");
        assert!(!bindings.publish(&closed, &BindingState::Foreign));
        assert_eq!(bindings.state(), BindingState::Bound);
        assert!(bindings.publish(&open, &BindingState::LocalOnly));
        assert!(
            !bindings.publish(&open, &BindingState::LocalOnly),
            "unchanged"
        );
        assert_eq!(bindings.state(), BindingState::LocalOnly);

        drop(open);
        assert_eq!(bindings.state(), BindingState::Bound);
        assert!(bindings.gate().is_none());
    }

    /// A switch from a held vault to a bound one reports `Bound`, so the renderer leaves the
    /// held vault's binding prompt.
    #[test]
    fn a_switch_from_a_held_vault_to_a_bound_one_is_reported() {
        let bindings = OpenVaultBinding::default();
        let held = Arc::new(SyncStartGate::default());
        bindings.track(&held);
        assert!(bindings.publish(&held, &BindingState::LocalOnly));

        let bound = Arc::new(SyncStartGate::default());
        bindings.track(&bound);

        assert!(bindings.publish(&bound, &BindingState::Bound));
        assert_eq!(bindings.state(), BindingState::Bound);
    }

    #[test]
    fn binding_retry_backs_off_exponentially_to_thirty_minute_cap() {
        let secs: Vec<u64> = (0..8).map(|n| binding_retry(n).as_secs()).collect();
        assert_eq!(secs, [60, 120, 240, 480, 960, 1800, 1800, 1800]);
    }
}
