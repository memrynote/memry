//! Does the keychain's master key still belong to the account? Ported from Electron's
//! `sync/key-verification.ts` (`checkLocalKeyAgainstAccount`), `crypto/vault-key-error.ts`
//! (`classifyVaultKeyError`, `vaultRecoveryReason`) and the account step of the startup integrity
//! check (`ipc/sync-core-handlers.ts:163-180`).
//!
//! A master key that does not match the account can never decrypt its data, and sync with it
//! would brand every pulled item corrupt and push data no other device can read. A confirmed
//! mismatch sends the user to recovery (`SyncVaultRecoveryNeededEvent`) and signs out the
//! `integrity` way, which keeps the master key and the queue; an uncertain read never acts, and
//! never lets sync attach either (`account::sync_attach` holds it until the read can be made).
//!
//! Departure: Electron stands down for 2 minutes after a flow touched key material
//! (`KEY_MATERIAL_ACTIVITY_WINDOW_MS`). Here every key-changing flow holds `key_op` from its first
//! key write to its last, so `Transition` means that lock is held, and the integrity check waits
//! for it and then reads the final key.

use std::sync::{Arc, Mutex};

use memry_core::api::auth::EncryptionKeyState;
use memry_core::api::errors::AuthError;
use memry_core::crypto::keys;
use memry_core::seams::secure_store::SecureStoreKey;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use zeroize::Zeroizing;

use super::teardown::Reason;
use super::{AccountError, AccountService};
use crate::billing::entitlement::{ACCOUNT_KEY_CONFIRMED, EntitlementCache};
use crate::registry::config::{AppConfig, ConfigError};
use crate::session::Session;

/// `AccountKeyCheck`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccountKeyCheck {
    /// Verified against the account's verifier: safe to sync.
    Match,
    /// The local key can never decrypt this account's data: recovery, never sync.
    Mismatch,
    /// A key-changing flow runs now; its key may be mid-swap.
    Transition,
    /// The keychain did not answer the master key read: hold sync until it does. Electron's vault
    /// key read pauses the runtime the same way (`pauseForKeychain`, `sync/runtime.ts:457`).
    KeychainUnreadable,
    /// No cached verifier and the server's could not be read now (offline, a server error): hold
    /// sync until it can be. Electron proceeds here behind its vault verifier, which Tauri has not.
    VerifierUnreachable,
    /// Nothing to check against (no master key, no session, no verifier on the account): proceed,
    /// never act.
    Unknown,
}

/// What the device-key steps of `checkSyncIntegrity` (`ipc/sync-core-handlers.ts:106-160`) found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceKeyCheck {
    /// No registered device, or both keys are here and the signing key is the registered one (or
    /// no registered key was recorded: an install registered before it was recorded).
    Kept,
    /// A key read failed (`readKeyForIntegrity`), or the signing key is not 64 bytes (the throw of
    /// `getDevicePublicKey`): Electron skips the rest of the integrity check.
    Unreadable,
    /// Signed out the `integrity` way: the master key or the signing key is gone, or the signing
    /// key is not the one this device registered (#2218), so the device must register again.
    SignedOut,
}

/// `VaultKeyErrorKind`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VaultKeyErrorKind {
    /// The master key cannot decrypt this vault, or is gone while a verifier exists.
    RecoveryNeeded,
    /// A secret could not be read this run; a later read may succeed. Never a recovery case.
    Transient,
    Other,
}

/// `VaultRecoveryNeededEvent['reason']` (`packages/contracts/src/ipc-events.ts:250`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum VaultRecoveryReason {
    VaultKeyMismatch,
    MasterKeyMissing,
}

/// Told each time the user must recover the account's key.
pub type OnVaultRecoveryNeeded = Arc<dyn Fn(VaultRecoveryReason) + Send + Sync>;

/// The listener slot the shell fills (`broadcastToAllWindows(VAULT_RECOVERY_NEEDED)`).
#[derive(Default)]
pub(super) struct RecoveryListener(Mutex<Option<OnVaultRecoveryNeeded>>);

/// `classifyVaultKeyError` (`crypto/vault-key-error.ts:23-44`), over the error's message.
pub fn classify_vault_key_error(message: &str) -> VaultKeyErrorKind {
    if is_keychain_unreadable_error(message) {
        return VaultKeyErrorKind::Transient;
    }
    if message.contains("does not match this vault")
        || message.contains("verifier exists but master key is missing")
        || message.contains("cannot create a local vault key while sync credentials exist")
    {
        return VaultKeyErrorKind::RecoveryNeeded;
    }
    VaultKeyErrorKind::Other
}

/// `isKeychainUnreadableError` (`crypto/vault-key-error.ts:53-60`).
pub fn is_keychain_unreadable_error(message: &str) -> bool {
    message.contains("could not be read this run")
        || message.contains("OS keychain did not answer within")
        || message.contains("OS keychain is unavailable")
}

/// `vaultRecoveryReason` (`crypto/vault-key-error.ts:62-67`).
pub fn vault_recovery_reason(message: &str) -> VaultRecoveryReason {
    if message.contains("master key is missing") || message.contains("Master key not found") {
        VaultRecoveryReason::MasterKeyMissing
    } else {
        VaultRecoveryReason::VaultKeyMismatch
    }
}

impl AccountService {
    /// Sets the one listener [`Self::raise_vault_recovery_needed`] tells.
    pub fn on_vault_recovery_needed(&self, listener: OnVaultRecoveryNeeded) {
        *crate::session::lock(&self.recovery.0) = Some(listener);
    }

    /// Tells the listener when `error` (a vault key that failed to open) needs recovery, as
    /// `agent/bootstrap.ts:89` and `sync/runtime.ts:463` do; `true` when it did.
    pub fn raise_vault_recovery_needed(&self, error: &str) -> bool {
        if classify_vault_key_error(error) != VaultKeyErrorKind::RecoveryNeeded {
            return false;
        }
        self.emit_vault_recovery_needed(vault_recovery_reason(error));
        true
    }

    fn emit_vault_recovery_needed(&self, reason: VaultRecoveryReason) {
        let listener = crate::session::lock(&self.recovery.0).clone();
        match listener {
            Some(listener) => listener(reason),
            None => tracing::error!(
                scope = "Sync",
                ?reason,
                "vault recovery is needed and no window listens"
            ),
        }
    }

    /// `checkLocalKeyAgainstAccount`: `Transition` while a key-changing flow runs.
    pub async fn check_local_key_against_account(&self) -> AccountKeyCheck {
        let Ok(_op) = self.key_op.try_lock() else {
            return AccountKeyCheck::Transition;
        };
        self.compare_local_key().await
    }

    /// [`Self::check_local_key_against_account`] for a key the caller already holds, named by
    /// its account key verifier (`keys::account_key_verifier`): the keychain is not read again,
    /// so a key written since the caller's read is never the one confirmed.
    pub async fn check_key_against_account(&self, local: &str) -> AccountKeyCheck {
        let Ok(_op) = self.key_op.try_lock() else {
            return AccountKeyCheck::Transition;
        };
        self.compare_with_account(local).await
    }

    /// The account check of `startSyncRuntime` (`sync/runtime.ts:470-483`), run before sync
    /// attaches after a sign-in, a phrase, a link or a repair: after any key-changing flow in
    /// flight, a master key confirmed not the account's asks for recovery and keeps the session.
    pub async fn check_sync_start(&self) -> AccountKeyCheck {
        let _op = self.key_op.lock().await;
        let check = self.compare_local_key().await;
        if check == AccountKeyCheck::Mismatch {
            tracing::error!(
                scope = "Sync",
                "sync not started: the master key does not match the account, recovery required"
            );
            self.emit_vault_recovery_needed(VaultRecoveryReason::VaultKeyMismatch);
        }
        check
    }

    /// The account step of `checkSyncIntegrity` (launch only): after any key-changing flow in
    /// flight, a registered device whose master key is confirmed not the account's asks for
    /// recovery and signs out the `integrity` way. Without `sync.deviceId` Electron's integrity
    /// check returns (no current-device row) and its runtime check still runs: that is
    /// [`Self::check_sync_start`].
    pub async fn check_sync_integrity(
        &self,
        session: &Session,
    ) -> Result<AccountKeyCheck, AccountError> {
        if self.device_id().is_none() {
            return Ok(self.check_sync_start().await);
        }
        let op = self.key_op.lock().await;
        let check = self.compare_local_key().await;
        if check != AccountKeyCheck::Mismatch {
            return Ok(check);
        }
        tracing::error!(
            scope = "Sync",
            "master key does not match the account, signing out so recovery can restore it"
        );
        self.emit_vault_recovery_needed(VaultRecoveryReason::VaultKeyMismatch);
        self.integrity_sign_out(session).await?;
        drop(op);
        Ok(check)
    }

    /// The device-key steps of `checkSyncIntegrity` (launch only), before its account step: a
    /// registered device whose master key or signing key is confirmed gone, or whose signing key is
    /// not the key it registered, signs out the `integrity` way, as Electron's
    /// `cleanupLocalSyncState` does. A key read that fails never acts. Like Electron these raise no
    /// recovery prompt: the next sign-in restores the keys (`master-key-missing` comes from the
    /// vault key read, which Tauri does not have).
    pub async fn check_device_keys(
        &self,
        session: &Session,
    ) -> Result<DeviceKeyCheck, AccountError> {
        let op = self.key_op.lock().await;
        if self.device_id().is_none() {
            return Ok(DeviceKeyCheck::Kept);
        }
        let registered = self.config.read(|config| {
            config
                .get("sync")
                .and_then(|sync| sync.get(SIGNING_PUBLIC_KEY))
                .and_then(Value::as_str)
                .map(str::to_owned)
        });
        let expect_master = self.expects_master_key();
        let store = Arc::clone(&self.store);
        // Off the async workers: the keychain can block on an access prompt.
        let unreadable = "the keychain did not answer";
        let lost = tokio::task::spawn_blocking(move || {
            if expect_master {
                let master = store
                    .get(SecureStoreKey::MasterKey)
                    .map_err(|_| unreadable)?;
                if master.map(Zeroizing::new).is_none() {
                    return Ok(Some(
                        "the master key is missing from the keychain but the device is registered",
                    ));
                }
            }
            let Some(signing) = store
                .get(SecureStoreKey::DeviceSigningKey)
                .map_err(|_| unreadable)?
            else {
                return Ok(Some(
                    "the signing key is missing from the keychain but the device is registered",
                ));
            };
            // `crypto_sign_ed25519_sk_to_pk` throws on a key that is not 64 bytes, and
            // `checkSyncIntegrity`'s catch ends the check there.
            let Some(held) = signing_public_key(&Zeroizing::new(signing)) else {
                return Err("the device signing key is malformed");
            };
            Ok(match registered {
                Some(registered) if registered != held => Some(
                    "the keychain's signing key is not the key this device is registered under",
                ),
                _ => None,
            })
        })
        .await;
        let lost = match lost.unwrap_or(Err(unreadable)) {
            Ok(lost) => lost,
            Err(reason) => {
                tracing::warn!(
                    scope = "Sync",
                    "integrity check skipped: {reason}, nothing is cleaned up"
                );
                return Ok(DeviceKeyCheck::Unreadable);
            }
        };
        let Some(lost) = lost else {
            return Ok(DeviceKeyCheck::Kept);
        };
        tracing::error!(
            scope = "Sync",
            "{lost}: signing out so the device registers again"
        );
        self.integrity_sign_out(session).await?;
        drop(op);
        Ok(DeviceKeyCheck::SignedOut)
    }

    /// `sync.signingPublicKey` from the keychain's signing key: the key the server now holds for
    /// this device, after a registration or a repair that found it listed. Best effort, as the
    /// device id beside it: a key that cannot be read or recorded only skips the mismatch check.
    pub(super) fn record_signing_key(&self) {
        let held = match self.store.get(SecureStoreKey::DeviceSigningKey) {
            Ok(Some(signing)) => signing_public_key(&Zeroizing::new(signing)),
            Ok(None) => None,
            Err(error) => {
                tracing::warn!(
                    scope = "Account",
                    "the signing key could not be read: {error}"
                );
                None
            }
        };
        let recorded = self.write_sync(|sync| match held {
            Some(held) => {
                sync.insert(SIGNING_PUBLIC_KEY.into(), Value::from(held));
            }
            None => {
                sync.remove(SIGNING_PUBLIC_KEY);
            }
        });
        if let Err(error) = recorded {
            tracing::warn!(
                scope = "Account",
                "the registered signing key could not be recorded: {error}"
            );
        }
    }

    /// The `integrity` teardown (`cleanupLocalSyncState`). The caller holds `key_op`.
    async fn integrity_sign_out(&self, session: &Session) -> Result<(), AccountError> {
        let _term = self.epoch.end();
        let signed_out = self.teardown(session, Reason::Integrity).await?;
        if let Some(warning) = signed_out.keychain_warning() {
            tracing::error!(scope = "Sync", "{warning}");
        }
        Ok(())
    }

    /// The keychain's master key against the account verifier. The caller holds `key_op`.
    async fn compare_local_key(&self) -> AccountKeyCheck {
        let store = Arc::clone(&self.store);
        // The keychain can block on an access prompt: off the async workers. A failed read is
        // never an absent key.
        let local = tokio::task::spawn_blocking(move || {
            let key = store.get(SecureStoreKey::MasterKey).map_err(|_| ())?;
            Ok(key.and_then(|key| keys::account_key_verifier(&Zeroizing::new(key)).ok()))
        })
        .await;
        let local = match local {
            Ok(Ok(Some(local))) => local,
            Ok(Ok(None)) => return AccountKeyCheck::Unknown,
            Ok(Err(())) | Err(_) => return AccountKeyCheck::KeychainUnreadable,
        };
        self.compare_with_account(&local).await
    }

    /// The local key's account verifier against the account's.
    async fn compare_with_account(&self, local: &str) -> AccountKeyCheck {
        // Stand down while encryption key setup is unconfigured: a legacy free user still holds an
        // old forgotten master key, and `SyncStartGate` holds sync closed via
        // `KeySetupState::Unconfigured` until setup finishes.
        if EntitlementCache::new(self.config.clone()).encryption_key_state()
            == Some(EncryptionKeyState::Unconfigured)
        {
            return AccountKeyCheck::Unknown;
        }
        match self.account_key_verifier().await {
            Verifier::Cached(account) => {
                if keys::account_key_verifier_matches(local, &account) {
                    AccountKeyCheck::Match
                } else {
                    AccountKeyCheck::Mismatch
                }
            }
            Verifier::Live { term, verifier } => {
                if keys::account_key_verifier_matches(local, &verifier) {
                    if let Some(Err(error)) = self.write_in_term(term, || {
                        self.write_sync(|sync| {
                            sync.insert(
                                "accountKeyVerifier".into(),
                                Value::from(verifier.as_str()),
                            );
                            sync.insert(ACCOUNT_KEY_CONFIRMED.into(), Value::Bool(true));
                        })
                    }) {
                        tracing::warn!(
                            scope = "Sync",
                            "the account key confirmation could not be cached: {error}"
                        );
                    }
                    AccountKeyCheck::Match
                } else {
                    AccountKeyCheck::Mismatch
                }
            }
            Verifier::None => AccountKeyCheck::Unknown,
            Verifier::Unreachable => AccountKeyCheck::VerifierUnreachable,
        }
    }

    /// `resolveAccountKeyVerifier`: trusts cached `sync.accountKeyVerifier` ONLY when
    /// `sync.accountKeyConfirmed == Some(true)`; otherwise queries live `GET /auth/key-verifier`
    /// via `key_material_if_configured()`.
    async fn account_key_verifier(&self) -> Verifier {
        let cached = self.config.read(|config| {
            let sync = config.get("sync")?;
            let confirmed = sync.get(ACCOUNT_KEY_CONFIRMED).and_then(Value::as_bool) == Some(true);
            if !confirmed {
                return None;
            }
            sync.get("accountKeyVerifier")
                .and_then(Value::as_str)
                .filter(|verifier| !verifier.is_empty())
                .map(str::to_owned)
        });
        if let Some(cached) = cached {
            return Verifier::Cached(cached);
        }
        let Some(term) = self.term() else {
            return Verifier::None;
        };
        match self.fetch_live_key_verifier(term, true).await {
            LiveVerifier::Known(verifier) => Verifier::Live { term, verifier },
            LiveVerifier::Unconfigured | LiveVerifier::NoSession => Verifier::None,
            LiveVerifier::Unreachable => Verifier::Unreachable,
        }
    }

    /// Queries live `GET /auth/key-verifier` via `key_material_if_configured()`:
    /// - HTTP 400 (`Ok(None)`) or `encryptionKeyState == "unconfigured"` clears cached
    ///   verifier/confirmation and returns `LiveVerifier::Unconfigured`.
    /// - Confirmed verifier optionally caches `accountKeyVerifier` in `term` (never stamps
    ///   `accountKeyConfirmed` until compared against the local key).
    pub(super) async fn fetch_live_key_verifier(
        &self,
        term: u64,
        cache_verifier: bool,
    ) -> LiveVerifier {
        match self.session.valid_access_token().await {
            Ok(Some(_)) => {}
            Ok(None) | Err(AuthError::SessionExpired) => return LiveVerifier::NoSession,
            Err(error) => {
                tracing::debug!(scope = "Sync", "no token for the key verifier: {error}");
                return LiveVerifier::Unreachable;
            }
        }
        let material = match self.session.key_material_if_configured().await {
            Ok(Some(material)) => material,
            Ok(None) => {
                self.clear_key_confirmation_in_term(term);
                return LiveVerifier::Unconfigured;
            }
            Err(error) => {
                tracing::debug!(scope = "Sync", "account key verifier unavailable: {error}");
                return LiveVerifier::Unreachable;
            }
        };
        if material.encryption_key_state == Some(EncryptionKeyState::Unconfigured)
            || material.key_verifier.is_empty()
        {
            self.clear_key_confirmation_in_term(term);
            return LiveVerifier::Unconfigured;
        }
        if cache_verifier {
            let cache = self.write_in_term(term, || {
                self.write_sync(|sync| {
                    sync.insert(
                        "accountKeyVerifier".into(),
                        Value::from(material.key_verifier.as_str()),
                    );
                })
            });
            match cache {
                // Signed out meanwhile: the verifier belongs to an account this install left, and
                // nothing may attach on it.
                None => return LiveVerifier::Unreachable,
                Some(Err(error)) => tracing::warn!(
                    scope = "Sync",
                    "the account key verifier could not be cached: {error}"
                ),
                Some(Ok(())) => {}
            }
        }
        LiveVerifier::Known(material.key_verifier)
    }

    fn clear_key_confirmation_in_term(&self, term: u64) {
        if let Some(Err(error)) = self.write_in_term(term, || {
            self.write_sync(|sync| {
                sync.remove("accountKeyVerifier");
                sync.remove(ACCOUNT_KEY_CONFIRMED);
            })
        }) {
            tracing::warn!(
                scope = "Sync",
                "could not clear stale key verifier cache: {error}"
            );
        }
    }
}

/// `memry-config.json` `sync` key for the public half of the signing key this device registered
/// with, base64 as Electron's `sync_devices.signing_public_key` (data migration 0012, NOT NULL
/// since 0013). Recorded at registration and from the row an Electron import read; absent on
/// installs registered before it was recorded, which skip the mismatch check.
const SIGNING_PUBLIC_KEY: &str = "signingPublicKey";

/// Records the registered signing key an Electron import read from the vault's current-device
/// row, after the import matched it with the keychain's key. Best effort, as
/// [`AccountService::record_signing_key`]: a key that cannot be recorded only skips the check.
pub fn record_imported_signing_key(config: &AppConfig, key: &str) {
    let recorded = config.update(|config| {
        let sync = config
            .entry("sync")
            .or_insert_with(|| Value::Object(Map::new()));
        if let Value::Object(sync) = sync {
            sync.insert(SIGNING_PUBLIC_KEY.into(), Value::from(key));
        }
        Ok::<_, ConfigError>(())
    });
    if let Err(error) = recorded {
        tracing::warn!(
            scope = "ElectronImport",
            "the registered signing key could not be recorded: {error}"
        );
    }
}

/// `getDevicePublicKey`: libsodium keeps the public key in the tail of the 64-byte secret key.
fn signing_public_key(secret: &[u8]) -> Option<String> {
    (secret.len() == 64).then(|| keys::base64_encode(&secret[32..]))
}

/// The account's verifier, or why it is not known.
enum Verifier {
    /// Trusted from local cache (`sync.accountKeyConfirmed == Some(true)`).
    Cached(String),
    /// Read live from `GET /auth/key-verifier` with a confirmed server key.
    Live { term: u64, verifier: String },
    /// The account has none to read (no session, HTTP 400, `unconfigured`, empty verifier).
    None,
    /// It exists or may, and cannot be read now.
    Unreachable,
}

pub(super) enum LiveVerifier {
    Known(String),
    Unconfigured,
    NoSession,
    Unreachable,
}

#[cfg(test)]
#[path = "keys_tests.rs"]
mod tests;
