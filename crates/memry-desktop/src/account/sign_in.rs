//! Account sign-in branching, account summary, and encryption-state rules.
//!
//! Free accounts register a device without minting a master key or calling `POST /auth/setup`.
//! Paid accounts whose recovery key is still `Unconfigured` also register a device first and defer
//! key generation to the two-step encryption setup flow (`begin_encryption_setup` /
//! `complete_encryption_setup`).

use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use memry_core::api::auth::{AuthState, EncryptionKeyState};
use memry_core::seams::secure_store::SecureStoreKey;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{AccountError, AccountService};
use crate::billing::entitlement::{ACCOUNT_KEY_CONFIRMED, EntitlementCache};
use crate::registry::config::AppConfig;

/// Observer invoked whenever `AccountService` updates the account's `EncryptionKeyState`
/// (setup completion, 409 conflict, recovery link, QR link, or phrase confirmation).
pub type OnEncryptionKeyStateChanged = Arc<dyn Fn(EncryptionKeyState) + Send + Sync>;

#[derive(Default)]
pub(super) struct KeyStateListener(Mutex<Option<OnEncryptionKeyStateChanged>>);

/// Pure inputs to [`derive_encryption_state`], the single source of truth for the device's
/// encryption lifecycle state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct EncryptionStateFacts {
    pub signed_in: bool,
    pub is_paid: Option<bool>,
    pub key_state: Option<EncryptionKeyState>,
    pub recovery_confirmed: Option<bool>,
}

/// Derives the device's encryption lifecycle state from account, billing, and key facts.
pub(super) fn derive_encryption_state(
    facts: EncryptionStateFacts,
    has_master_key: impl FnOnce() -> bool,
) -> EncryptionState {
    if !facts.signed_in || facts.is_paid == Some(false) {
        return EncryptionState::NotRequired;
    }
    if facts.key_state == Some(EncryptionKeyState::Unconfigured)
        || facts.recovery_confirmed == Some(false)
    {
        return EncryptionState::SetupNeeded;
    }
    if has_master_key() {
        return EncryptionState::Ready;
    }
    if facts.is_paid == Some(true) || facts.key_state == Some(EncryptionKeyState::Configured) {
        EncryptionState::UnlockNeeded
    } else {
        EncryptionState::NotRequired
    }
}

/// The encryption lifecycle state of the signed-in account on this device.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum EncryptionState {
    NotRequired,
    SetupNeeded,
    UnlockNeeded,
    Ready,
}

/// What a verified email code leads to (Electron `ipc/auth-device-handlers.ts:333-339`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OtpVerified {
    pub is_new_user: bool,
    pub needs_setup: bool,
    pub needs_recovery_input: bool,
    /// Set when the device signed back in as a known device, or registered without encryption
    /// setup (free account or paid account awaiting recovery key setup).
    pub device_id: Option<String>,
    /// Whether the account currently holds an active paid entitlement; `None` from older servers.
    pub is_paid: Option<bool>,
    pub encryption_state: EncryptionState,
}

/// The account as the renderer shows it at launch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountInfo {
    pub signed_in: bool,
    pub email: Option<String>,
    pub device_id: Option<String>,
    pub needs_recovery_confirmation: bool,
    pub encryption_state: EncryptionState,
    pub plan: Option<String>,
}

/// A refresh the renderer asked for: `session_ended` only when the server refused the session,
/// never for an offline or waiting refresh (main `9e045ee615`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RefreshOutcome {
    pub success: bool,
    pub session_ended: bool,
}

pub(super) struct SignInAnswer {
    pub needs_setup: bool,
    pub known_device: bool,
    pub is_paid: Option<bool>,
    pub encryption_key_state: Option<EncryptionKeyState>,
}

pub(super) struct SignInOutcome {
    pub needs_setup: bool,
    pub needs_recovery_input: bool,
    pub device_id: Option<String>,
    pub is_paid: Option<bool>,
    pub encryption_state: EncryptionState,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// Reads persisted `sync` facts describing whether this device previously held a confirmed key:
/// `(has_device_id, recovery_phrase_confirmed, had_local_key)`.
fn persisted_key_facts(config: &AppConfig) -> (bool, Option<bool>, bool) {
    config.read(|cfg| {
        let sync = cfg.get("sync");
        let has_device_id = sync
            .and_then(|s| s.get("deviceId"))
            .and_then(Value::as_str)
            .is_some_and(|id| !id.is_empty());
        let recovery_confirmed = sync
            .and_then(|s| s.get("recoveryPhraseConfirmed"))
            .and_then(Value::as_bool);
        let has_verifier = sync
            .and_then(|s| s.get("accountKeyVerifier"))
            .and_then(Value::as_str)
            .is_some_and(|v| !v.is_empty());
        let key_confirmed = sync
            .and_then(|s| s.get(ACCOUNT_KEY_CONFIRMED))
            .and_then(Value::as_bool)
            == Some(true);
        let had_local_key = has_verifier || key_confirmed || recovery_confirmed == Some(true);
        (has_device_id, recovery_confirmed, had_local_key)
    })
}

/// Whether the open vault's agent store (and launch device-key check) should treat an absent
/// master key as a recoverable key loss (`VAULT_RECOVERY_NEEDED`). Returns `true` ONLY when
/// [`derive_encryption_state`] evaluates to `EncryptionState::Ready`, so free, `SetupNeeded`, and
/// `UnlockNeeded` devices stay silent without a spurious recovery prompt.
pub(super) fn account_expects_master_key_with_cache(
    config: &AppConfig,
    cache: &EntitlementCache,
) -> bool {
    let (signed_in, recovery_confirmed, had_local_key) = persisted_key_facts(config);
    let facts = EncryptionStateFacts {
        signed_in,
        is_paid: cache.get().map(|c| c.is_paid),
        key_state: cache.encryption_key_state(),
        recovery_confirmed,
    };
    derive_encryption_state(facts, || had_local_key) == EncryptionState::Ready
}

impl AccountService {
    /// Registers the observer notified whenever `AccountService` updates `EncryptionKeyState`.
    pub fn set_on_encryption_key_state_changed(&self, listener: OnEncryptionKeyStateChanged) {
        *crate::session::lock(&self.on_key_state_changed.0) = Some(listener);
    }

    /// Publishes an `EncryptionKeyState` transition through the registered observer (which updates
    /// `EntitlementCache`, `SyncStartGate`, `last_status`, and emits `BillingStatusChangedEvent`),
    /// falling back to a direct `EntitlementCache` write when no `BillingService` is attached.
    pub(super) fn publish_encryption_key_state(&self, state: EncryptionKeyState) {
        let observer = crate::session::lock(&self.on_key_state_changed.0).clone();
        if let Some(observer) = observer {
            observer(state);
        } else if let Err(error) =
            EntitlementCache::new(self.config.clone()).set_encryption_key_state(state)
        {
            tracing::warn!(
                scope = "Account",
                "could not cache encryption key state: {error}"
            );
        }
    }

    /// Whether this device's local `MasterKey` has been verified against a confirmed server key.
    pub fn is_account_key_confirmed(&self) -> bool {
        self.config.read(|cfg| {
            cfg.get("sync")
                .and_then(|sync| sync.get(ACCOUNT_KEY_CONFIRMED))
                .and_then(Value::as_bool)
                == Some(true)
        })
    }

    /// Whether this device is signed in and holds a ready encryption key.
    pub fn is_encryption_ready(&self) -> bool {
        self.info().encryption_state == EncryptionState::Ready
    }

    /// Whether the auth session is already registered on the server.
    pub(super) fn is_registered_session(&self) -> bool {
        matches!(
            self.session.state(),
            AuthState::Registered | AuthState::Refreshing | AuthState::SessionExpired
        )
    }

    /// Shared post-auth routing for email OTP and Google OAuth sign-in.
    pub(super) async fn finish_sign_in(
        &self,
        answer: SignInAnswer,
    ) -> Result<SignInOutcome, AccountError> {
        let cache = EntitlementCache::new(self.config.clone());
        // Branch A — Free account: register device immediately with no recovery key or `/auth/setup`.
        if answer.is_paid == Some(false) {
            let device_id = self.register().await?;
            cache.set_free_sign_in(answer.encryption_key_state, now_ms())?;
            let drop_verifier =
                answer.encryption_key_state == Some(EncryptionKeyState::Unconfigured);
            self.write_sync(|sync| {
                sync.remove("recoveryPhraseConfirmed");
                sync.remove(ACCOUNT_KEY_CONFIRMED);
                if drop_verifier {
                    sync.remove("accountKeyVerifier");
                }
            })?;
            return Ok(SignInOutcome {
                needs_setup: false,
                needs_recovery_input: false,
                device_id: Some(device_id),
                is_paid: Some(false),
                encryption_state: EncryptionState::NotRequired,
            });
        }

        // Branch B — Paid (or unknown `is_paid`) and encryption key still unconfigured: register
        // device immediately without minting a master key or calling `POST /auth/setup`; the
        // renderer opens the two-step recovery key setup flow.
        let unconfigured = answer.encryption_key_state == Some(EncryptionKeyState::Unconfigured)
            || (answer.encryption_key_state.is_none() && answer.needs_setup);
        if unconfigured {
            let device_id = self.register().await?;
            cache.set_sign_in_key_state(
                answer.is_paid.filter(|&paid| paid),
                EncryptionKeyState::Unconfigured,
            )?;
            self.write_sync(|sync| {
                sync.remove("recoveryPhraseConfirmed");
                sync.remove("accountKeyVerifier");
                sync.remove(ACCOUNT_KEY_CONFIRMED);
            })?;
            return Ok(SignInOutcome {
                needs_setup: true,
                needs_recovery_input: false,
                device_id: Some(device_id),
                is_paid: answer.is_paid,
                encryption_state: EncryptionState::SetupNeeded,
            });
        }

        // Branch C — Paid (or unknown `is_paid`) and configured: try known-device sign-in, else
        // ask for the recovery phrase.
        if answer.known_device
            && let Some(device_id) = self.sign_in_known_device().await?
        {
            if (answer.is_paid == Some(true)
                || answer.encryption_key_state == Some(EncryptionKeyState::Configured))
                && let Err(error) = cache.set_sign_in_key_state(
                    answer.is_paid.filter(|&paid| paid),
                    EncryptionKeyState::Configured,
                )
            {
                tracing::warn!(
                    scope = "Account",
                    "could not cache configured encryption key state on sign-in: {error}"
                );
            }
            return Ok(SignInOutcome {
                needs_setup: false,
                needs_recovery_input: false,
                device_id: Some(device_id),
                is_paid: answer.is_paid,
                encryption_state: EncryptionState::Ready,
            });
        }

        Ok(SignInOutcome {
            needs_setup: false,
            needs_recovery_input: true,
            device_id: None,
            is_paid: answer.is_paid,
            encryption_state: EncryptionState::UnlockNeeded,
        })
    }

    /// Signed in is determined by the live auth session, without requiring a `MasterKey` (free
    /// accounts and paid accounts awaiting recovery key setup are signed in without one). A locked
    /// keychain never signs the account out and never falsely reports `UnlockNeeded` (#7112).
    pub fn info(&self) -> AccountInfo {
        self.restore();
        let (email, device_id, confirmed) = self.sync_fields();
        let signed_in = match self.session.state() {
            AuthState::Registered | AuthState::Refreshing => true,
            AuthState::SessionExpired => !self.session.refresh_refused(),
            AuthState::SignedOut => {
                device_id.is_some() && self.restore_unreadable.load(Ordering::Acquire)
            }
            _ => false,
        };
        let cache = EntitlementCache::new(self.config.clone());
        let cached = cache.get();
        let cached_key_state = cache.encryption_key_state();
        let plan = cached
            .as_ref()
            .and_then(|c| (!c.plan.is_empty()).then(|| c.plan.clone()));
        let facts = EncryptionStateFacts {
            signed_in,
            is_paid: cached.as_ref().map(|c| c.is_paid),
            key_state: cached_key_state,
            recovery_confirmed: confirmed,
        };
        let encryption_state = derive_encryption_state(facts, || {
            !matches!(self.store.get(SecureStoreKey::MasterKey), Ok(None))
        });
        AccountInfo {
            signed_in,
            email,
            device_id,
            needs_recovery_confirmation: signed_in && confirmed == Some(false),
            encryption_state,
            plan,
        }
    }

    /// Whether this registered device previously configured and expects to hold a `MasterKey` in
    /// the keychain. Free, `SetupNeeded`, and `UnlockNeeded` devices legitimately hold no master
    /// key and must not be signed out at launch by `check_device_keys`.
    pub(super) fn expects_master_key(&self) -> bool {
        let cache = EntitlementCache::new(self.config.clone());
        account_expects_master_key_with_cache(&self.config, &cache)
    }
}
