//! First-device setup, the recovery phrase and the two ways back in: the phrase
//! (`LINK_VIA_RECOVERY`) and the known device (`signInKnownDevice`).

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use memry_core::api::auth::{AuthState, EncryptionKeyState};
use memry_core::api::errors::{ApiError, AuthError};
use memry_core::crypto::{keys, recovery};
use memry_core::seams::secure_store::SecureStoreKey;
use serde_json::Value;
use zeroize::Zeroizing;

use super::{AccountError, AccountService, CloudResetStatus};
use crate::billing::entitlement::{ACCOUNT_KEY_CONFIRMED, EntitlementCache};

#[derive(Clone, Copy)]
pub(super) enum RecoveryMethod {
    Phrase,
    Qr,
}

pub(super) struct DeferredRecovery {
    term: u64,
    verifier: String,
    method: RecoveryMethod,
}

impl AccountService {
    /// Step 1 of delayed paid-time encryption setup: generates a fresh 24-word recovery phrase,
    /// holds it in memory only, and touches neither the keychain nor the server.
    pub fn begin_encryption_setup(&self) -> Result<String, AccountError> {
        let phrase = recovery::generate_phrase();
        let text = phrase.as_str().to_owned();
        *self.phrase.lock().unwrap_or_else(|e| e.into_inner()) = Some(phrase);
        Ok(text)
    }

    /// Step 2 of delayed paid-time encryption setup: derives the master key from the pending
    /// phrase, publishes `{ kdfSalt, keyVerifier, confirmed: true }` to `POST /auth/setup` FIRST,
    /// and only on success persists the new master key (overwriting any legacy free key), sets
    /// `recoveryPhraseConfirmed: true`, updates cached `encryptionKeyState` to `"configured"`,
    /// clears the in-memory phrase, and clears `AtRestKeys` so the open vault rebinds cleanly.
    ///
    /// On `409` (another device published first or cloud data already exists), clears the pending
    /// phrase, updates cached `encryptionKeyState` to `"configured"`, and returns
    /// `AccountError::SetupConflict`. On transient errors, leaves the pending phrase intact so
    /// the user can retry without losing the words they already recorded.
    pub async fn complete_encryption_setup(&self) -> Result<String, AccountError> {
        let _key_op = self.key_op.lock().await;
        let phrase = self
            .phrase
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .ok_or(AccountError::InvalidPhrase)?;
        let salt = keys::generate_kdf_salt();
        let master = derive(phrase.to_string(), salt.clone()).await?;
        let verifier = keys::account_key_verifier(&master).map_err(|_| AccountError::Derive)?;
        let cache = EntitlementCache::new(self.config.clone());
        let was_configured = cache.encryption_key_state() == Some(EncryptionKeyState::Configured);
        match self
            .session
            .complete_account_setup(BASE64.encode(&salt), verifier.clone())
            .await
        {
            Ok(()) => {}
            Err(ApiError::Status { status: 409, .. }) => {
                *self.phrase.lock().unwrap_or_else(|e| e.into_inner()) = None;
                // Another device confirmed a new key (or cloud data already exists): any stale
                // legacy free master key left in this keychain cannot match it and must not make
                // `info()` report `Ready` once `encryptionKeyState` flips to `configured`.
                if !was_configured {
                    match self.store.delete(SecureStoreKey::MasterKey) {
                        Ok(()) => self.forget_unpublished_setup(),
                        Err(error) => {
                            tracing::error!(
                                scope = "Account",
                                "the stale master key could not be deleted after 409: {error}"
                            );
                            if let Err(cfg_err) = self.write_sync(|sync| {
                                sync.insert("recoveryPhraseConfirmed".into(), Value::Bool(false));
                                sync.remove("accountKeyVerifier");
                                sync.remove(ACCOUNT_KEY_CONFIRMED);
                            }) {
                                tracing::warn!(
                                    scope = "Account",
                                    "could not hold sync closed after failed stale key delete: {cfg_err}"
                                );
                            }
                        }
                    }
                    self.at_rest_keys.clear();
                }
                self.publish_encryption_key_state(EncryptionKeyState::Configured);
                return Err(AccountError::SetupConflict);
            }
            Err(error) => return Err(error.into()),
        }
        let device_id = self.session.registered_device_id()?;
        self.keep_master_key(&master, &verifier, &device_id, true)?;
        if let Err(error) = self.write_sync(|sync| {
            sync.insert("recoveryPhraseConfirmed".into(), Value::Bool(true));
        }) {
            tracing::warn!(
                scope = "Account",
                "could not record recoveryPhraseConfirmed after setup: {error}"
            );
        }
        *self.phrase.lock().unwrap_or_else(|e| e.into_inner()) = None;
        self.at_rest_keys.clear();
        self.at_rest_keys.notify_key_changed();
        self.publish_encryption_key_state(EncryptionKeyState::Configured);
        Ok(device_id)
    }

    /// Cancels an in-progress delayed encryption setup. Nothing was persisted to the server or
    /// keychain, so clearing the in-memory phrase leaves the account cleanly unconfigured.
    pub fn cancel_encryption_setup(&self) {
        *self.phrase.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    /// `SETUP_NEW_ACCOUNT` (`ipc/auth-device-handlers.ts:144-178,349-364`): a new phrase and
    /// salt, the master key derived from them, the device registered, the account's key material
    /// published, and the master key stored. Returns the server's device id; the phrase waits
    /// for [`Self::recovery_phrase`].
    pub async fn setup_new_account(&self) -> Result<String, AccountError> {
        let _key_op = self.key_op.lock().await;
        let phrase = recovery::generate_phrase();
        let salt = keys::generate_kdf_salt();
        let master = derive(phrase.to_string(), salt.clone()).await?;
        let verifier = keys::account_key_verifier(&master).map_err(|_| AccountError::Derive)?;
        // A new account owns no master key yet. One left in the keychain is the last account's
        // (the integrity sign-out keeps it), and a setup the server refuses would leave this
        // device registered and signed in with it. Only a device that needs setup drops it: any
        // other state is refused by `register` below, with its key in place.
        if matches!(
            self.session.state(),
            AuthState::SetupPending | AuthState::SetupExpired
        ) {
            self.store
                .delete(SecureStoreKey::MasterKey)
                .map_err(AuthError::from)?;
        }
        let awaiting_setup = EntitlementCache::new(self.config.clone()).encryption_key_state()
            == Some(EncryptionKeyState::Unconfigured);
        let device_id = if self.is_registered_session() && awaiting_setup {
            self.session.registered_device_id()?
        } else {
            self.register().await?
        };
        // Held before any local write: a failed write must not take the only copy of the phrase.
        *self.phrase.lock().unwrap_or_else(|e| e.into_inner()) = Some(phrase);
        // The unconfirmed phrase and the master key are kept before the keys are published, the
        // flag first. Electron keeps both after `/auth/setup` answers
        // (`auth-device-handlers.ts:166-178`), so a crash while the server accepts the keys leaves
        // an account whose phrase nobody saw and nothing that asks for it. Here the next launch
        // finds a signed-in device with `recoveryPhraseConfirmed: false` and opens the recovery
        // step (`CHECK_RECOVERY_PENDING`), as Electron does for a phrase a restart lost.
        // The flag is what keeps sync closed while the key is unpublished, so a failed write
        // stops the setup before anything is stored or published.
        if let Err(error) = self.write_sync(|sync| {
            sync.insert("recoveryPhraseConfirmed".into(), Value::Bool(false));
        }) {
            *self.phrase.lock().unwrap_or_else(|e| e.into_inner()) = None;
            tracing::error!(
                scope = "Account",
                "the unconfirmed phrase could not be recorded: {error}"
            );
            return Err(error.into());
        }
        if let Err(error) = self.keep_master_key(&master, &verifier, &device_id, false) {
            self.forget_unpublished_setup();
            return Err(error);
        }
        // Electron logs a failed `/auth/setup` and goes on (`device-registration.ts:160-171`).
        // A 409 is the one answer that is not "retry later": another device published first,
        // so this phrase is not the account's and is never shown. The device is registered with
        // no master key; the account's phrase links it (`link_via_recovery`).
        match self
            .session
            .complete_account_setup(BASE64.encode(&salt), verifier.clone())
            .await
        {
            Err(ApiError::Status { status: 409, .. }) => {
                *self.phrase.lock().unwrap_or_else(|e| e.into_inner()) = None;
                // A master key that cannot be deleted keeps the flag, so sync stays closed and
                // the account's phrase still links the device.
                match self.store.delete(SecureStoreKey::MasterKey) {
                    Ok(()) => self.forget_unpublished_setup(),
                    Err(error) => tracing::error!(
                        scope = "Account",
                        "the refused setup's master key could not be deleted: {error}"
                    ),
                }
                self.publish_encryption_key_state(EncryptionKeyState::Configured);
                return Err(AccountError::SetupConflict);
            }
            Err(error) => {
                tracing::error!(
                    scope = "Account",
                    "publishing the account keys failed: {error}"
                );
            }
            Ok(()) => {
                self.at_rest_keys.notify_key_changed();
            }
        }
        Ok(device_id)
    }

    /// A setup that ends before its keys are published leaves no unconfirmed phrase and no
    /// verifier of its unpublished key behind: a later link of this device would otherwise open
    /// a recovery step with no phrase.
    fn forget_unpublished_setup(&self) {
        if let Err(error) = self.write_sync(|sync| {
            sync.remove("recoveryPhraseConfirmed");
            sync.remove("accountKeyVerifier");
            sync.remove(ACCOUNT_KEY_CONFIRMED);
        }) {
            tracing::warn!(
                scope = "Account",
                "the abandoned setup's phrase flag could not be removed: {error}"
            );
        }
    }

    /// `GET_RECOVERY_PHRASE` (`ipc/auth-oauth-handlers.ts:305-307`).
    pub fn recovery_phrase(&self) -> Option<Zeroizing<String>> {
        self.phrase
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// `CONFIRM_RECOVERY_PHRASE` (`ipc/auth-oauth-handlers.ts:279-301`).
    pub fn confirm_recovery_phrase(&self, confirmed: bool) -> Result<(), AccountError> {
        if confirmed {
            self.write_sync(|sync| {
                sync.insert("recoveryPhraseConfirmed".into(), Value::Bool(true));
                sync.insert(ACCOUNT_KEY_CONFIRMED.into(), Value::Bool(true));
            })?;
            *self.phrase.lock().unwrap_or_else(|e| e.into_inner()) = None;
            self.publish_encryption_key_state(EncryptionKeyState::Configured);
        }
        Ok(())
    }

    /// `LINK_VIA_RECOVERY` (`ipc/auth-device-handlers.ts:427-489`): the phrase must derive the
    /// account's verifier before anything is registered or stored. A device already registered
    /// without a master key (a setup another device finished first) reads the account's key
    /// material over its session and is not registered twice.
    pub async fn link_via_recovery(&self, phrase: String) -> Result<String, AccountError> {
        let phrase = Zeroizing::new(phrase);
        let mut deferred = self.key_op.lock().await;
        let canonical = Zeroizing::new(
            recovery::validate_phrase(&phrase).map_err(|_| AccountError::InvalidPhrase)?,
        );
        let registered = if self.is_registered_session() {
            Some(self.session.registered_device_id()?)
        } else {
            None
        };
        let material = if registered.is_some() {
            self.session.key_material().await?
        } else {
            self.ensure_live_setup_token().await?;
            self.session.recovery_info().await.map_err(setup_expired)?
        };
        let salt = BASE64
            .decode(&material.kdf_salt)
            .map_err(|_| AccountError::Derive)?;
        let master = derive(canonical.to_string(), salt).await?;
        let verifier = keys::account_key_verifier(&master).map_err(|_| AccountError::Derive)?;
        if !keys::account_key_verifier_matches(&verifier, &material.key_verifier) {
            return Err(AccountError::PhraseMismatch);
        }
        // A reset can be scheduled while the phrase is being derived. Never
        // replace an already observed request with a different cancellation.
        let current = if material.pending_reset_id.is_some() {
            material
        } else if registered.is_some() {
            self.session.key_material().await?
        } else {
            self.session.recovery_info().await.map_err(setup_expired)?
        };
        if !keys::account_key_verifier_matches(&verifier, &current.key_verifier) {
            return Err(AccountError::PhraseMismatch);
        }
        let (device_id, pending) = self
            .recovery_device(&verifier, registered, current.pending_reset_id)
            .await?;
        self.keep_recovered_key(
            &master,
            &verifier,
            &device_id,
            pending,
            RecoveryMethod::Phrase,
            &mut deferred,
        )
        .await?;
        Ok(device_id)
    }

    pub(super) async fn recovery_device(
        &self,
        verifier: &str,
        registered: Option<String>,
        pending_reset_id: Option<String>,
    ) -> Result<(String, Option<String>), AccountError> {
        if let Some(device_id) = registered {
            return Ok((device_id, pending_reset_id));
        }
        let device_id = self.register().await?;
        // Registration can overlap a new reset. Never substitute a later
        // request for one the user already observed.
        if pending_reset_id.is_some() {
            return Ok((device_id, pending_reset_id));
        }
        let current = self.session.key_material().await?;
        if !keys::account_key_verifier_matches(verifier, &current.key_verifier) {
            return Err(AccountError::LinkedKeyMismatch);
        }
        Ok((device_id, current.pending_reset_id))
    }

    pub(super) async fn keep_recovered_key(
        &self,
        master: &[u8],
        verifier: &str,
        device_id: &str,
        pending_reset_id: Option<String>,
        method: RecoveryMethod,
        deferred: &mut Option<DeferredRecovery>,
    ) -> Result<(), AccountError> {
        self.keep_master_key(master, verifier, device_id, true)?;
        *deferred = None;
        if let Some(request_id) = pending_reset_id {
            *deferred = Some(DeferredRecovery {
                term: self.term().ok_or(AccountError::SetupSessionExpired)?,
                verifier: verifier.to_owned(),
                method,
            });
            match self.session.cancel_cloud_reset(request_id).await {
                Ok(CloudResetStatus::None) => {}
                Ok(_) => return Err(AccountError::ResetCancellationUnconfirmed),
                Err(error) => {
                    tracing::warn!(
                        scope = "Account",
                        "reset cancellation after recovery failed: {error}"
                    );
                    return Err(AccountError::ResetCancellationUnconfirmed);
                }
            }
        }
        self.finish_recovery(method);
        *deferred = None;
        Ok(())
    }

    pub async fn resolve_cloud_reset(
        &self,
        cancel_request: Option<String>,
    ) -> Result<(CloudResetStatus, Option<String>), AccountError> {
        let mut pending = self.key_op.lock().await;
        let status = match cancel_request {
            Some(id) => self.session.cancel_cloud_reset(id).await?,
            None => self.session.cloud_reset_status().await?,
        };
        let Some(recovery) = pending.as_ref() else {
            return Ok((status, None));
        };
        if self.term() != Some(recovery.term) || matches!(status, CloudResetStatus::Completed) {
            *pending = None;
            return Ok((status, None));
        }
        if !matches!(
            status,
            CloudResetStatus::None | CloudResetStatus::NeedsVault
        ) {
            return Ok((status, None));
        }
        let master = Zeroizing::new(
            self.store
                .get(SecureStoreKey::MasterKey)?
                .ok_or(AccountError::LinkedKeyMismatch)?,
        );
        let verifier = keys::account_key_verifier(&master).map_err(|_| AccountError::Derive)?;
        let current = self.session.key_material().await?;
        if current.pending_reset_id.is_some()
            || !keys::account_key_verifier_matches(&verifier, &current.key_verifier)
            || verifier != recovery.verifier
            || self.term() != Some(recovery.term)
        {
            return Err(AccountError::ResetCancellationUnconfirmed);
        }
        let device_id = self.session.registered_device_id()?;
        self.finish_recovery(recovery.method);
        *pending = None;
        Ok((status, Some(device_id)))
    }

    fn finish_recovery(&self, method: RecoveryMethod) {
        if let Err(error) = self.write_sync(|sync| {
            match method {
                RecoveryMethod::Phrase => sync.remove("recoveryPhraseConfirmed"),
                RecoveryMethod::Qr => {
                    sync.insert("recoveryPhraseConfirmed".into(), Value::Bool(true))
                }
            };
        }) {
            tracing::warn!(
                scope = "Account",
                "could not update recoveryPhraseConfirmed: {error}"
            );
        }
        self.at_rest_keys.clear();
        self.at_rest_keys.notify_key_changed();
        self.publish_encryption_key_state(EncryptionKeyState::Configured);
    }

    /// `signInKnownDevice` (`sync/device-registration.ts:285-327`): the device keeps its keys and
    /// gets new tokens when it still holds both keys and its master key is the account's. `None`
    /// sends the user to the phrase. A locked keychain is an error, never a phrase prompt.
    pub(super) async fn sign_in_known_device(&self) -> Result<Option<String>, AccountError> {
        let _key_op = self.key_op.lock().await;
        let master = self
            .store
            .get(SecureStoreKey::MasterKey)?
            .map(Zeroizing::new);
        let signing = self.store.get(SecureStoreKey::DeviceSigningKey)?;
        let Some(master) = master.filter(|_| signing.is_some()) else {
            tracing::info!(
                scope = "Account",
                "recovery phrase needed: the device keys are gone"
            );
            return Ok(None);
        };
        let material = match self.session.recovery_info().await {
            Ok(material)
                if material.encryption_key_state != Some(EncryptionKeyState::Unconfigured) =>
            {
                material
            }
            Ok(_) => {
                tracing::info!(
                    scope = "Account",
                    "known-device skipped: account key is unconfigured"
                );
                return Ok(None);
            }
            Err(error) => {
                tracing::warn!(scope = "Account", "known-device check failed: {error}");
                return Ok(None);
            }
        };
        let verifier = keys::account_key_verifier(&master).map_err(|_| AccountError::Derive)?;
        if !keys::account_key_verifier_matches(&verifier, &material.key_verifier) {
            tracing::info!(
                scope = "Account",
                "recovery phrase needed: not the account's key"
            );
            return Ok(None);
        }
        match self.register().await {
            Ok(device_id) => {
                self.keep_master_key(&master, &verifier, &device_id, true)?;
                self.at_rest_keys.notify_key_changed();
                tracing::info!(scope = "Account", "signed a known device back in");
                Ok(Some(device_id))
            }
            Err(AccountError::KeychainUnavailable) => Err(AccountError::KeychainUnavailable),
            Err(error) => {
                tracing::warn!(
                    scope = "Account",
                    "known-device registration failed: {error}"
                );
                Ok(None)
            }
        }
    }

    /// `POST /auth/devices`, then the server's id; the signing key it registered is recorded for
    /// the launch check (`check_device_keys`). A failed registration keeps the device key:
    /// it exists before any account and names this device in offline clocks (difference 9 of the
    /// plan; Electron deletes it, `device-registration.ts:142`).
    pub(super) async fn register(&self) -> Result<String, AccountError> {
        self.ensure_live_setup_token().await?;
        self.session
            .register_device()
            .await
            .map_err(setup_expired)?;
        self.record_signing_key();
        let device_id = self.session.registered_device_id()?;
        if let Err(error) = self.write_sync(|sync| {
            sync.insert("deviceId".into(), Value::from(device_id.as_str()));
            sync.remove(super::teardown::SIGNED_OUT_BY_INTEGRITY);
        }) {
            tracing::warn!(
                scope = "Account",
                "the device id and integrity sign-out mark could not be updated: {error}"
            );
        }
        Ok(device_id)
    }

    /// Electron's `ensureLiveSetupToken` (`sync/setup-token.ts:109-113`): a setup token that
    /// aged out, by the server's `401` or by its own `exp`, is renewed in place; one that cannot
    /// be is "sign in again".
    pub(super) async fn ensure_live_setup_token(&self) -> Result<(), AccountError> {
        self.session.live_setup_token().await.map_err(|error| {
            tracing::warn!(
                scope = "Account",
                "the setup token could not be renewed: {error}"
            );
            AccountError::SetupSessionExpired
        })?;
        Ok(())
    }

    /// The master key and what names it: `sync.accountKeyVerifier` (offline key checks),
    /// `sync.accountKeyConfirmed` (when verified against a confirmed server key), and
    /// `sync.deviceId`, the server's id (`device-registration.ts:174-205`). The config write is a
    /// cache Electron writes best-effort (`device-registration.ts:178-187`): a failure is logged
    /// and the key stays.
    pub(super) fn keep_master_key(
        &self,
        master: &[u8],
        verifier: &str,
        device_id: &str,
        confirmed: bool,
    ) -> Result<(), AccountError> {
        self.store.set(SecureStoreKey::MasterKey, master.to_vec())?;
        if let Err(error) = self.write_sync(|sync| {
            sync.insert("accountKeyVerifier".into(), Value::from(verifier));
            sync.insert("deviceId".into(), Value::from(device_id));
            if confirmed {
                sync.insert(ACCOUNT_KEY_CONFIRMED.into(), Value::Bool(true));
            } else {
                sync.remove(ACCOUNT_KEY_CONFIRMED);
            }
        }) {
            tracing::warn!(
                scope = "Account",
                "the account key verifier could not be cached: {error}"
            );
        }
        Ok(())
    }
}

/// A `401` on the setup token is Electron's "sign in again" (`auth-device-handlers.ts:200-202`).
pub(super) fn setup_expired(error: AuthError) -> AccountError {
    match error {
        AuthError::Api {
            source: ApiError::Unauthorized { .. },
        }
        | AuthError::NoSetupToken => AccountError::SetupSessionExpired,
        other => other.into(),
    }
}

/// Argon2id (64 MiB, three passes) off the async workers.
async fn derive(phrase: String, salt: Vec<u8>) -> Result<Zeroizing<Vec<u8>>, AccountError> {
    let phrase = Zeroizing::new(phrase);
    tokio::task::spawn_blocking(move || {
        let seed = recovery::phrase_to_seed(&phrase).map_err(|_| AccountError::InvalidPhrase)?;
        keys::derive_master_key(seed.as_slice(), &salt).map_err(|_| AccountError::Derive)
    })
    .await
    .map_err(|_| AccountError::Derive)?
}

#[cfg(test)]
mod tests {
    use super::*;

    /// #3536 Acceptance (B102): the Argon2id pass never holds an async worker. On a one-thread
    /// runtime another task runs while the derivation is in flight; a derivation on the worker
    /// itself would finish inside its first poll, before the other task could start.
    #[tokio::test(flavor = "current_thread")]
    async fn derive_leaves_the_async_worker_free() {
        let derivation = derive(
            recovery::generate_phrase().to_string(),
            keys::generate_kdf_salt(),
        );
        tokio::pin!(derivation);
        let other_task = tokio::spawn(async {});
        tokio::select! {
            biased;
            _ = &mut derivation => panic!("the derivation finished before another task ran"),
            ran = other_task => ran.expect("the other task"),
        }
        assert_eq!(derivation.await.expect("derived").len(), 32);
    }
}
