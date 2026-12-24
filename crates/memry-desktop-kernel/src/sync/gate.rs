//! Whether sync may start for the open vault, ported from Electron's start checks and
//! `reasonSyncDidNotStart` (`device-registration.ts:396-409`).
//!
//! The binding and the entitlement have owners elsewhere (the vault binding, billing); they tell
//! the gate through [`SyncStartGate::set_binding`] and [`SyncStartGate::set_entitlement`], and
//! the supervisor re-evaluates on every change.

use std::sync::Mutex;

use serde::Serialize;
use tokio::sync::watch;

use crate::session::lock;

/// What the account says about the open vault (`VaultBindingState` in `ipc-sync-ops.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VaultBinding {
    Bound,
    LocalOnly,
    NeedsDecision,
    Foreign,
    /// The account's vault list could not be fetched yet: not a choice, retried.
    Unknown,
}

/// The account's plan, as billing last read it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Entitlement {
    Entitled,
    Unentitled,
    /// Not read yet. Electron blocks only on an explicit `isPaid === false`, and the server
    /// answers `402` to an unpaid account anyway (§11.7.1), so this starts.
    Unknown,
}

/// Whether the account's recovery key has been explicitly confirmed by the user.
///
/// `Unconfigured` and `Pending` hold sync closed even when a legacy free install still holds an
/// old forgotten master key and `recoveryPhraseConfirmed: true` in config. `Pending` represents a
/// cold cache or an unverified local key awaiting online confirmation. `Unknown` (from an older
/// server without `encryptionKeyState` after confirmation, or tests without billing state) behaves
/// like `Configured` so older servers are never falsely blocked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeySetupState {
    Unknown,
    Pending,
    Unconfigured,
    Configured,
}

/// The account side, read at each start attempt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AuthFacts {
    pub signed_in: bool,
    /// The master key is in the keychain and readable.
    pub key_verified: bool,
    /// `sync.recoveryPhraseConfirmed` is not `false`.
    pub recovery_confirmed: bool,
    /// The keychain did not answer the master-key read (locked, denied, failed), so whether the
    /// key is there is unknown. Retried along the keychain ladder.
    pub keychain_unavailable: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GateInputs {
    pub auth: AuthFacts,
    pub binding: VaultBinding,
    pub entitlement: Entitlement,
    pub key_setup: KeySetupState,
}

/// `SyncNotStartedReason` in `ipc-sync-ops.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum SyncNotStartedReason {
    VaultBinding,
    VaultForeign,
    Entitlement,
    EncryptionSetupRequired,
    Unavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GateDecision {
    Start,
    NotStarted(SyncNotStartedReason),
}

/// Account first (nothing syncs signed out or without keys), then the vault's binding (a vault
/// another account synced never syncs with this one; an unknown binding could be that, so it
/// waits), then the plan, then explicit encryption key confirmation.
pub fn evaluate(inputs: &GateInputs) -> GateDecision {
    use SyncNotStartedReason as R;
    let auth = inputs.auth;
    if !(auth.signed_in && auth.key_verified && auth.recovery_confirmed) {
        return GateDecision::NotStarted(R::Unavailable);
    }
    match inputs.binding {
        VaultBinding::Foreign => return GateDecision::NotStarted(R::VaultForeign),
        VaultBinding::LocalOnly | VaultBinding::NeedsDecision => {
            return GateDecision::NotStarted(R::VaultBinding);
        }
        VaultBinding::Unknown => return GateDecision::NotStarted(R::Unavailable),
        VaultBinding::Bound => {}
    }
    if inputs.entitlement == Entitlement::Unentitled {
        return GateDecision::NotStarted(R::Entitlement);
    }
    if matches!(
        inputs.key_setup,
        KeySetupState::Unconfigured | KeySetupState::Pending
    ) {
        return GateDecision::NotStarted(R::EncryptionSetupRequired);
    }
    GateDecision::Start
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct GateFacts {
    binding: VaultBinding,
    entitlement: Entitlement,
    key_setup: KeySetupState,
}

/// The binding, entitlement, and encryption key setup state the supervisor gates on, with a
/// change signal.
pub struct SyncStartGate {
    facts: Mutex<GateFacts>,
    changed: watch::Sender<u64>,
}

impl Default for SyncStartGate {
    fn default() -> Self {
        Self {
            facts: Mutex::new(GateFacts {
                binding: VaultBinding::Unknown,
                entitlement: Entitlement::Unknown,
                key_setup: KeySetupState::Unknown,
            }),
            changed: watch::Sender::new(0),
        }
    }
}

impl SyncStartGate {
    pub fn set_binding(&self, binding: VaultBinding) {
        let changed = {
            let mut facts = lock(&self.facts);
            std::mem::replace(&mut facts.binding, binding) != binding
        };
        if changed {
            self.changed.send_modify(|n| *n += 1);
        }
    }

    /// A repeated `Entitled` signals too: billing's paid answer is the only way out of the
    /// driver's `Unentitled` after a `402` (§11.7.1), and the gate may already say `Entitled`.
    pub fn set_entitlement(&self, entitlement: Entitlement) {
        let changed = {
            let mut facts = lock(&self.facts);
            std::mem::replace(&mut facts.entitlement, entitlement) != entitlement
        };
        if changed || entitlement == Entitlement::Entitled {
            self.changed.send_modify(|n| *n += 1);
        }
    }

    /// Updates both entitlement and key setup state under one lock so a subscriber never observes
    /// an intermediate combination (for example `(Entitled, Unknown)` before `Unconfigured` lands).
    /// A repeated start-eligible `Entitled` or `Configured` still signals so the supervisor
    /// re-evaluates after a `402` (§11.7.1) or a newly stored master key.
    pub fn set_billing(&self, entitlement: Entitlement, key_setup: KeySetupState) {
        let changed = {
            let mut facts = lock(&self.facts);
            let ent_changed = std::mem::replace(&mut facts.entitlement, entitlement) != entitlement;
            let key_changed = std::mem::replace(&mut facts.key_setup, key_setup) != key_setup;
            ent_changed || key_changed
        };
        let wakes_on_repeat = (entitlement != Entitlement::Unentitled
            && key_setup == KeySetupState::Configured)
            || (entitlement == Entitlement::Entitled && key_setup == KeySetupState::Unknown);
        if changed || wakes_on_repeat {
            self.changed.send_modify(|n| *n += 1);
        }
    }

    /// Updates whether the account's recovery key has been confirmed. A repeated `Configured`
    /// signals too so a supervisor re-reads the newly stored master key from the keychain.
    pub fn set_key_setup_state(&self, key_setup: KeySetupState) {
        let changed = {
            let mut facts = lock(&self.facts);
            std::mem::replace(&mut facts.key_setup, key_setup) != key_setup
        };
        if changed || key_setup == KeySetupState::Configured {
            self.changed.send_modify(|n| *n += 1);
        }
    }

    pub fn binding(&self) -> VaultBinding {
        lock(&self.facts).binding
    }

    pub fn entitlement(&self) -> Entitlement {
        lock(&self.facts).entitlement
    }

    pub fn key_setup_state(&self) -> KeySetupState {
        lock(&self.facts).key_setup
    }

    pub fn inputs(&self, auth: AuthFacts) -> GateInputs {
        let facts = *lock(&self.facts);
        GateInputs {
            auth,
            binding: facts.binding,
            entitlement: facts.entitlement,
            key_setup: facts.key_setup,
        }
    }

    /// Wakes on every change from now on.
    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.changed.subscribe()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BINDINGS: [VaultBinding; 5] = [
        VaultBinding::Bound,
        VaultBinding::LocalOnly,
        VaultBinding::NeedsDecision,
        VaultBinding::Foreign,
        VaultBinding::Unknown,
    ];
    const PLANS: [Entitlement; 3] = [
        Entitlement::Entitled,
        Entitlement::Unentitled,
        Entitlement::Unknown,
    ];
    const KEY_SETUPS: [KeySetupState; 4] = [
        KeySetupState::Unknown,
        KeySetupState::Pending,
        KeySetupState::Unconfigured,
        KeySetupState::Configured,
    ];

    /// The expected answer, written as a table rather than as the order `evaluate` checks in.
    fn expected(inputs: &GateInputs) -> GateDecision {
        use SyncNotStartedReason as R;
        let a = inputs.auth;
        let account_ready = a.signed_in && a.key_verified && a.recovery_confirmed;
        match (
            account_ready,
            inputs.binding,
            inputs.entitlement,
            inputs.key_setup,
        ) {
            (false, _, _, _) => GateDecision::NotStarted(R::Unavailable),
            (true, VaultBinding::Foreign, _, _) => GateDecision::NotStarted(R::VaultForeign),
            (true, VaultBinding::LocalOnly | VaultBinding::NeedsDecision, _, _) => {
                GateDecision::NotStarted(R::VaultBinding)
            }
            (true, VaultBinding::Unknown, _, _) => GateDecision::NotStarted(R::Unavailable),
            (true, VaultBinding::Bound, Entitlement::Unentitled, _) => {
                GateDecision::NotStarted(R::Entitlement)
            }
            (
                true,
                VaultBinding::Bound,
                Entitlement::Entitled | Entitlement::Unknown,
                KeySetupState::Unconfigured | KeySetupState::Pending,
            ) => GateDecision::NotStarted(R::EncryptionSetupRequired),
            (
                true,
                VaultBinding::Bound,
                Entitlement::Entitled | Entitlement::Unknown,
                KeySetupState::Configured | KeySetupState::Unknown,
            ) => GateDecision::Start,
        }
    }

    #[test]
    fn every_combination_of_inputs() {
        let mut starts = 0;
        for bits in 0..8u8 {
            let auth = AuthFacts {
                signed_in: bits & 1 != 0,
                key_verified: bits & 2 != 0,
                recovery_confirmed: bits & 4 != 0,
                keychain_unavailable: false,
            };
            for binding in BINDINGS {
                for entitlement in PLANS {
                    for key_setup in KEY_SETUPS {
                        let inputs = GateInputs {
                            auth,
                            binding,
                            entitlement,
                            key_setup,
                        };
                        let decision = evaluate(&inputs);
                        assert_eq!(decision, expected(&inputs), "{inputs:?}");
                        if matches!(
                            key_setup,
                            KeySetupState::Unconfigured | KeySetupState::Pending
                        ) {
                            assert_ne!(
                                decision,
                                GateDecision::Start,
                                "unconfigured/pending key setup must never start sync: {inputs:?}"
                            );
                        }
                        starts += usize::from(decision == GateDecision::Start);
                    }
                }
            }
        }
        assert_eq!(
            starts, 4,
            "only a ready account on a bound vault with entitled/unknown plan and configured/unknown key setup"
        );
    }

    #[test]
    fn set_billing_updates_entitlement_and_key_setup_atomically_in_one_signal() {
        let gate = SyncStartGate::default();
        gate.set_binding(VaultBinding::Bound);
        let mut changes = gate.subscribe();
        let auth = AuthFacts {
            signed_in: true,
            key_verified: true,
            recovery_confirmed: true,
            keychain_unavailable: false,
        };
        let before = *changes.borrow_and_update();

        gate.set_billing(Entitlement::Entitled, KeySetupState::Unconfigured);
        assert_eq!(*changes.borrow_and_update(), before + 1);
        assert_eq!(
            evaluate(&gate.inputs(auth)),
            GateDecision::NotStarted(SyncNotStartedReason::EncryptionSetupRequired)
        );

        gate.set_billing(Entitlement::Entitled, KeySetupState::Unconfigured);
        assert!(
            !changes.has_changed().unwrap(),
            "repeating the same blocked billing state wakes no one"
        );

        gate.set_billing(Entitlement::Entitled, KeySetupState::Pending);
        assert!(changes.has_changed().unwrap());
        changes.mark_unchanged();
        assert_eq!(
            evaluate(&gate.inputs(auth)),
            GateDecision::NotStarted(SyncNotStartedReason::EncryptionSetupRequired)
        );

        gate.set_billing(Entitlement::Entitled, KeySetupState::Configured);
        assert!(changes.has_changed().unwrap());
        changes.mark_unchanged();
        assert_eq!(evaluate(&gate.inputs(auth)), GateDecision::Start);

        gate.set_billing(Entitlement::Entitled, KeySetupState::Configured);
        assert!(
            changes.has_changed().unwrap(),
            "repeated start-eligible Entitled/Configured still signals for 402 recovery"
        );
    }

    #[test]
    fn legacy_free_user_with_old_master_key_cannot_start_while_unconfigured() {
        let gate = SyncStartGate::default();
        gate.set_binding(VaultBinding::Bound);
        gate.set_entitlement(Entitlement::Entitled);
        gate.set_key_setup_state(KeySetupState::Unconfigured);
        let legacy_auth = AuthFacts {
            signed_in: true,
            key_verified: true,
            recovery_confirmed: true,
            keychain_unavailable: false,
        };
        assert_eq!(
            evaluate(&gate.inputs(legacy_auth)),
            GateDecision::NotStarted(SyncNotStartedReason::EncryptionSetupRequired)
        );
        gate.set_key_setup_state(KeySetupState::Configured);
        assert_eq!(evaluate(&gate.inputs(legacy_auth)), GateDecision::Start);
    }

    #[test]
    fn a_change_wakes_subscribers_and_a_repeat_does_not() {
        let gate = SyncStartGate::default();
        assert_eq!(gate.key_setup_state(), KeySetupState::Unknown);
        let mut changes = gate.subscribe();
        gate.set_binding(VaultBinding::Bound);
        assert!(changes.has_changed().unwrap());
        changes.mark_unchanged();
        gate.set_binding(VaultBinding::Bound);
        assert!(!changes.has_changed().unwrap());
        gate.set_entitlement(Entitlement::Unentitled);
        assert!(changes.has_changed().unwrap());
        assert_eq!(gate.entitlement(), Entitlement::Unentitled);
        changes.mark_unchanged();
        gate.set_key_setup_state(KeySetupState::Unconfigured);
        assert!(changes.has_changed().unwrap());
        assert_eq!(gate.key_setup_state(), KeySetupState::Unconfigured);
        changes.mark_unchanged();
        gate.set_key_setup_state(KeySetupState::Unconfigured);
        assert!(!changes.has_changed().unwrap());
        gate.set_key_setup_state(KeySetupState::Configured);
        assert!(changes.has_changed().unwrap());
        assert_eq!(gate.key_setup_state(), KeySetupState::Configured);
    }

    #[test]
    fn reasons_serialize_as_the_contract_spells_them() {
        let names: Vec<_> = [
            SyncNotStartedReason::VaultBinding,
            SyncNotStartedReason::VaultForeign,
            SyncNotStartedReason::Entitlement,
            SyncNotStartedReason::EncryptionSetupRequired,
            SyncNotStartedReason::Unavailable,
        ]
        .iter()
        .map(|r| serde_json::to_value(r).unwrap())
        .collect();
        assert_eq!(
            names,
            [
                "vault-binding",
                "vault-foreign",
                "entitlement",
                "encryption-setup-required",
                "unavailable"
            ]
        );
    }
}
