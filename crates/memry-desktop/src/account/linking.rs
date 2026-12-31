//! Device linking (`sync/linking-service.ts`): this desktop as the approver that shows the code,
//! and as the new device that scans one. Chapter 03's payloads, MACs and keys live in core
//! (`DeviceApprover`, `DeviceLink`); this file holds what Electron kept beside them: which session
//! is pending, the vault choice, and the order of the new device's finalize.
//!
//! The new device's master key never reaches the keychain before the device is registered and the
//! key is proven to be the account's: core's `DeviceLink` writes it into [`HeldKey`], an in-memory
//! store, and [`AccountService::finalize_link`] writes it to the keychain last, as Electron's
//! `persistKeysAndRegisterDevice` does (`device-registration.ts:115-205`).

use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use memry_core::api::auth::{AuthState, EncryptionKeyState};
use memry_core::api::errors::{ApiError, SecureStoreError};
use memry_core::api::linking::{DeviceLink, ProviderAuthOutcome};
use memry_core::api::linking_approver::DeviceApprover;
use memry_core::api::vault::Vault;
use memry_core::crypto::keys;
use memry_core::protocol::linking::LinkingError;
use memry_core::protocol::linking::transfer::{self, TransferredVault};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use serde_json::Value;
use zeroize::Zeroizing;

use super::linking_issuer::Issuer;
use super::recovery::setup_expired;
use super::{AccountError, AccountService};
use crate::calendar_providers::google_sync::GoogleRunner;
use crate::session::Session;

/// The approver's code, as the QR screen shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkingQr {
    pub qr_data: String,
    pub session_id: String,
    /// Epoch seconds.
    pub expires_at: i64,
}

/// A scanned code: the new device's half of the comparison.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkScanned {
    pub session_id: String,
    pub verification_code: String,
}

/// One poll of `POST /auth/linking/complete` (`completeLinkingQr`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinkPoll {
    /// Not approved yet (`409`), or the poll was refused for the rate limit: poll again.
    Waiting,
    RateLimited,
    /// Approved. The finalize runs in the background and reports through the callback, unless
    /// the account has two or more vaults: then `vaults` lists them, with the item count and
    /// creation time the picker shows, and [`AccountService::finalize_vault_choice`] finishes
    /// after the user picks.
    Linked {
        vaults: Option<Vec<TransferredVault>>,
    },
}

/// `finalizeVaultChoice`'s input.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VaultChoice {
    pub session_id: String,
    pub parent_folder: String,
    pub selected: Vec<String>,
    pub primary: String,
}

/// The master key `DeviceLink` opened, held in memory until the finalize writes it. Every other
/// key is refused: the link writes the master key and nothing else.
#[derive(Default)]
struct HeldKey(Mutex<Option<Zeroizing<Vec<u8>>>>);

impl HeldKey {
    fn take(&self) -> Option<Zeroizing<Vec<u8>>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).take()
    }
}

impl SecureStore for HeldKey {
    fn get(&self, _key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        Ok(None)
    }

    fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
        if key != SecureStoreKey::MasterKey {
            return Err(SecureStoreError::Denied {
                what: "a link stores only the master key".into(),
            });
        }
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(Zeroizing::new(value));
        Ok(())
    }

    fn delete(&self, _key: SecureStoreKey) -> Result<(), SecureStoreError> {
        self.clear()
    }

    fn clear(&self) -> Result<(), SecureStoreError> {
        self.take();
        Ok(())
    }
}

/// The new device's pending link (`pendingLinkCompletion`).
struct NewDevice {
    session_id: String,
    link: DeviceLink,
    key: Arc<HeldKey>,
    /// The server's `expiresAt`, epoch seconds; a vault choice ends with it.
    expires_at: i64,
    /// The answer to the poll that saw the approval, repeated to a poll already in flight then.
    done: Option<LinkPoll>,
}

/// The account's vaults waiting for the user's pick (`pendingVaultChoice`).
struct PendingChoice {
    session_id: String,
    master: Zeroizing<Vec<u8>>,
    /// The approver's Google tokens, imported with the finalize and dropped with the choice.
    provider_auth: Option<Zeroizing<Vec<u8>>>,
    vaults: Vec<String>,
    expires_at: i64,
}

pub(super) struct Linking {
    pub(super) issuer: Arc<Issuer>,
    /// Polls run one at a time: two in flight would both read the approval.
    new_device: tokio::sync::Mutex<Option<NewDevice>>,
    choice: Arc<Mutex<Option<PendingChoice>>>,
}

impl Linking {
    pub(super) fn new(approver: Arc<DeviceApprover>) -> Self {
        Self {
            issuer: Arc::new(Issuer::new(approver)),
            new_device: tokio::sync::Mutex::new(None),
            choice: Arc::default(),
        }
    }

    /// Ends both halves of linking and the vault choice, with their keys.
    pub(super) async fn forget_pending(&self) {
        self.issuer.clear().await;
        *self.new_device.lock().await = None;
        lock(&self.choice).take();
    }
}

/// Puts back a choice a failed provisioning took, unless its session ran out meanwhile: its
/// timer already fired, so an expired choice would keep its key in memory for good
/// (VERIFY-4711 Low 2).
fn restore_choice(slot: &Arc<Mutex<Option<PendingChoice>>>, choice: PendingChoice) {
    if now_s() > choice.expires_at {
        tracing::info!(scope = "DeviceLinking", "the vault choice expired");
        return;
    }
    hold_choice(slot, choice);
}

/// Stores the choice, and forgets it (with its key) when its session expires, if the user never
/// picks: the key does not wait in memory for the process to end.
fn hold_choice(slot: &Arc<Mutex<Option<PendingChoice>>>, choice: PendingChoice) {
    let session_id = choice.session_id.clone();
    let left = u64::try_from(choice.expires_at.saturating_sub(now_s())).unwrap_or(0);
    *lock(slot) = Some(choice);
    let slot: Weak<Mutex<Option<PendingChoice>>> = Arc::downgrade(slot);
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(left.saturating_add(1))).await;
        if let Some(slot) = slot.upgrade()
            && lock(&slot)
                .take_if(|p| p.session_id == session_id)
                .is_some()
        {
            tracing::info!(scope = "DeviceLinking", "the vault choice expired");
        }
    });
}

/// `<parent>/memry-vault-<id>`, refused for an id that is not one: the id comes from the server,
/// and a name like `memry-vault-../../..` would leave the folder the user picked. Clients mint
/// vault ids as UUIDs; this is core's id rule (`account_admin::segment`).
fn vault_folder(parent: &Path, vault_id: &str) -> Result<PathBuf, AccountError> {
    let refused = || AccountError::VaultChoice("The account vault's id is not valid".into());
    if !is_vault_id(vault_id) {
        return Err(refused());
    }
    let name = dormant_vault_folder_name(vault_id);
    let mut components = Path::new(&name).components();
    if !matches!(
        (components.next(), components.next()),
        (Some(Component::Normal(_)), None)
    ) {
        return Err(refused());
    }
    let folder = parent.join(&name);
    if folder.parent() != Some(parent) {
        return Err(refused());
    }
    Ok(folder)
}

/// Core's id rule (`account_admin::segment`): the server's vault ids become folder names, so one
/// like `../..` is refused before it can leave the parent folder.
pub(super) fn is_vault_id(vault_id: &str) -> bool {
    !vault_id.is_empty()
        && vault_id.len() <= 128
        && vault_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// `dormantVaultFolderName` (`sync/vault-provisioning.ts:16-18`).
pub fn dormant_vault_folder_name(vault_id: &str) -> String {
    let prefix: String = vault_id.chars().take(8).collect();
    format!("memry-vault-{prefix}")
}

pub(super) fn now_s() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
}

impl AccountService {
    /// `LINK_VIA_QR` (`linking-service.ts:214-303`): accepts both a device waiting on setup
    /// (`SetupPending`, carrying its setup token) and an already-registered device unlocking its
    /// recovery key (`Registered | Refreshing | SessionExpired`, authenticating with its session
    /// token). Signed-out or mid-OTP states are refused with `SetupSessionExpired`.
    pub async fn link_via_qr(&self, qr_data: String) -> Result<LinkScanned, AccountError> {
        let registered = self.is_registered_session();
        if !registered {
            self.ensure_live_setup_token().await?;
            if self.session.state() != AuthState::SetupPending {
                return Err(AccountError::SetupSessionExpired);
            }
        }
        let mut pending = self.linking.new_device.lock().await;
        *pending = None;
        *lock(&self.linking.choice) = None;
        let key = Arc::new(HeldKey::default());
        let link = DeviceLink::new(
            self.transport.clone(),
            key.clone(),
            self.base_url.clone(),
            "desktop".to_owned(),
            self.device.app_version.clone(),
            self.device.name.clone(),
            self.device.platform,
            Some(Arc::clone(&self.session)),
        )?;
        link.accept_provider_auth();
        let scan = link.scan(qr_data).await.map_err(|error| match error {
            // #6319: on `SetupPending`, a setup token that lapsed inside the safety margin is
            // refused with 401, mapped to `SetupSessionExpired` as on the recovery path.
            LinkingError::Api {
                source: ApiError::Unauthorized { .. },
            } if !registered => AccountError::SetupSessionExpired,
            other => other.into(),
        })?;
        tracing::info!(scope = "DeviceLinking", "code scanned, awaiting approval");
        *pending = Some(NewDevice {
            session_id: scan.session_id.clone(),
            link,
            key,
            expires_at: scan.expires_at,
            done: None,
        });
        Ok(LinkScanned {
            session_id: scan.session_id,
            verification_code: scan.sas_code,
        })
    }

    /// `COMPLETE_LINKING_QR` (`linking-service.ts:309-552`), one poll. With no vault open the
    /// device registers on its own; with one account vault the open vault is bound to it first;
    /// with two or more the key waits in memory for the user's pick. The approver's Google tokens
    /// are imported through `google`'s keychain once the device is registered, and its runner
    /// starts on them, before `on_finalized`, which gets the background finalize's device id or
    /// error (`sync:linking-finalized`).
    pub async fn complete_linking_qr(
        self: &Arc<Self>,
        session: &Session,
        session_id: &str,
        google: Option<Arc<GoogleRunner>>,
        on_finalized: impl FnOnce(Result<String, AccountError>) + Send + 'static,
    ) -> Result<LinkPoll, AccountError> {
        let mut guard = self.linking.new_device.lock().await;
        let pending = guard
            .as_mut()
            .filter(|p| p.session_id == session_id)
            .ok_or(AccountError::NoPendingLink)?;
        if let Some(done) = &pending.done {
            return Ok(done.clone());
        }
        let mut vaults = match pending.link.poll_transfer().await {
            Ok(None) => return Ok(LinkPoll::Waiting),
            Ok(Some(vaults)) => vaults,
            // The poll cadence is the retry: never retried here (`linking-service.ts:349-354`).
            Err(
                LinkingError::PollBudgetExhausted { .. }
                | LinkingError::Api {
                    source: ApiError::RateLimited { .. },
                },
            ) => return Ok(LinkPoll::RateLimited),
            Err(LinkingError::Api {
                source: ApiError::Transport { source },
            }) => {
                tracing::warn!(scope = "DeviceLinking", "linking poll failed: {source}");
                return Ok(LinkPoll::Waiting);
            }
            Err(error) => {
                *guard = None;
                return Err(error.into());
            }
        };
        let master = pending.key.take().ok_or(AccountError::Derive)?;
        let provider_auth = received_provider_auth(pending.link.take_provider_auth());
        let ids: Vec<String> = vaults.iter().map(|v| v.summary.id.clone()).collect();
        let open = session.current();
        // Before the choice: a wrong key must not provision, bind or open a vault.
        let checked = self.check_linked_key(&master).await;
        // A single remote vault is not consent to upload an existing local folder.
        let needs_folder =
            if let Some(current) = open.as_ref().filter(|_| ids.len() == 1 && checked.is_ok()) {
                let path = current.path.clone();
                let vault = current.vault.clone();
                let target = ids[0].clone();
                tokio::task::spawn_blocking(move || match vault.server_vault_id() {
                    Ok(Some(bound)) => bound != target,
                    Ok(None) => {
                        vault.has_local_rows().unwrap_or(true)
                            || super::binding::folder_has_files(&path)
                    }
                    Err(_) => true,
                })
                .await
                .unwrap_or(true)
            } else {
                false
            };
        let outcome = if checked.is_ok() && open.is_some() && (ids.len() >= 2 || needs_folder) {
            // The approver's sealed names, opened with the checked key (§3.10).
            let unreadable = transfer::open_names(&mut vaults, &master);
            if !unreadable.is_empty() {
                tracing::warn!(
                    scope = "DeviceLinking",
                    ?unreadable,
                    "vault names did not open"
                );
            }
            hold_choice(
                &self.linking.choice,
                PendingChoice {
                    session_id: session_id.to_owned(),
                    master,
                    provider_auth,
                    vaults: ids,
                    expires_at: pending.expires_at,
                },
            );
            tracing::info!(
                scope = "DeviceLinking",
                count = vaults.len(),
                "waiting for the user's vault choice"
            );
            LinkPoll::Linked {
                vaults: Some(vaults),
            }
        } else {
            let adopt = open
                .map(|current| current.vault)
                .zip(ids.into_iter().next());
            let service = self.clone();
            tokio::spawn(async move {
                let outcome = match checked {
                    Ok(_) => {
                        service
                            .finalize_link(master, adopt, provider_auth, google)
                            .await
                    }
                    Err(error) => {
                        tracing::error!(
                            scope = "DeviceLinking",
                            "linking finalization failed: {error}"
                        );
                        Err(error)
                    }
                };
                on_finalized(outcome);
            });
            LinkPoll::Linked { vaults: None }
        };
        pending.done = Some(outcome.clone());
        Ok(outcome)
    }

    /// `FINALIZE_VAULT_CHOICE` (`linking-service.ts:579-647`): provisions the primary vault in
    /// `<parent>/memry-vault-<id>` without touching the open vault, opens it, then registers the
    /// device. A failed provisioning or open keeps the choice for another try (the outer error);
    /// the other selected vaults stay in the account for the vault switcher. The inner result is
    /// the finalize's, which Electron reports through `sync:linking-finalized`.
    pub async fn finalize_vault_choice(
        &self,
        session: &Session,
        choice: VaultChoice,
        google: Option<Arc<GoogleRunner>>,
    ) -> Result<Result<String, AccountError>, AccountError> {
        let pending = {
            let mut slot = lock(&self.linking.choice);
            let pending = slot
                .take_if(|p| p.session_id == choice.session_id)
                .ok_or(AccountError::NoPendingLink)?;
            if now_s() > pending.expires_at {
                return Err(AccountError::LinkSessionExpired);
            }
            if !choice.selected.contains(&choice.primary)
                || !pending.vaults.contains(&choice.primary)
            {
                *slot = Some(pending);
                return Err(AccountError::VaultChoice(
                    "Primary vault must be among the selected vaults".into(),
                ));
            }
            pending
        };
        let folder = match vault_folder(Path::new(&choice.parent_folder), &choice.primary) {
            Ok(folder) => folder,
            Err(error) => {
                restore_choice(&self.linking.choice, pending);
                return Err(error);
            }
        };
        let opened = {
            let session = session.clone();
            let primary = choice.primary.clone();
            tokio::task::spawn_blocking(move || {
                let folder =
                    super::vault_directory::provision_download(&session, &folder, &primary, None)?;
                session.switch(&folder)
            })
            .await
            .map_err(|e| e.to_string())
            .and_then(|opened| opened.map_err(|e| e.to_string()))
        };
        let opened = match opened {
            Ok(opened) => opened,
            Err(error) => {
                tracing::error!(
                    scope = "DeviceLinking",
                    "finalizeVaultChoice failed: {error}"
                );
                restore_choice(&self.linking.choice, pending);
                return Err(AccountError::VaultChoice(error));
            }
        };
        let PendingChoice {
            master,
            provider_auth,
            ..
        } = pending;
        Ok(self
            .finalize_link(
                master,
                Some((opened.vault.vault, choice.primary)),
                provider_auth,
                google,
            )
            .await)
    }

    /// `finalizeLinking` (`linking-service.ts:494-552`): the key is checked against the account's
    /// verifier before anything is registered (Electron trusts the SAS alone; a key of another
    /// account fails here instead of being stored under this one), the open vault is bound to the
    /// account's vault, the device registered, and the key stored. Then the approver's Google
    /// tokens go into the keychain (`linking-service.ts:537-546`), before the caller attaches sync,
    /// and the Google runner starts on them (`device-registration.ts:272`); a failed finalize
    /// imports none.
    async fn finalize_link(
        &self,
        master: Zeroizing<Vec<u8>>,
        adopt: Option<(Arc<Vault>, String)>,
        provider_auth: Option<Zeroizing<Vec<u8>>>,
        google: Option<Arc<GoogleRunner>>,
    ) -> Result<String, AccountError> {
        let result = async {
            let _key_op = self.key_op.lock().await;
            let (verifier, pending_reset_id) = self.check_linked_key(&master).await?;
            if let Some(request_id) = pending_reset_id {
                self.session.cancel_cloud_reset(request_id).await?;
            }
            if let Some((vault, server_id)) = adopt {
                bind(vault, server_id).await;
            }
            let device_id = if self.is_registered_session() {
                self.session.registered_device_id()?
            } else {
                self.register().await?
            };
            self.keep_master_key(&master, &verifier, &device_id, true)?;
            if let Err(error) = self.write_sync(|sync| {
                sync.insert("recoveryPhraseConfirmed".into(), Value::Bool(true));
            }) {
                tracing::warn!(
                    scope = "DeviceLinking",
                    "could not record recoveryPhraseConfirmed after link: {error}"
                );
            }
            self.at_rest_keys.clear();
            self.at_rest_keys.notify_key_changed();
            self.publish_encryption_key_state(EncryptionKeyState::Configured);
            match (provider_auth, google) {
                (Some(plaintext), Some(google)) => {
                    google.import_linked(&plaintext).await;
                }
                (Some(_), None) => tracing::warn!(
                    scope = "DeviceLinking",
                    "Google Calendar auth arrived with no calendar providers to keep it; dropped"
                ),
                (None, _) => {}
            }
            Ok(device_id)
        }
        .await;
        match &result {
            Ok(_) => tracing::info!(scope = "DeviceLinking", "device linking finalized"),
            Err(error) => tracing::error!(
                scope = "DeviceLinking",
                "linking finalization failed: {error}"
            ),
        }
        result
    }

    /// The linked key against the account's verifier (`/auth/key-verifier` when already
    /// registered, `/auth/recovery-info` during setup); returns the key's verifier. Electron
    /// trusts the SAS alone, which proves the channel, not the key.
    async fn check_linked_key(
        &self,
        master: &[u8],
    ) -> Result<(String, Option<String>), AccountError> {
        let material = if self.is_registered_session() {
            self.session.key_material().await?
        } else {
            self.ensure_live_setup_token().await?;
            self.session.recovery_info().await.map_err(setup_expired)?
        };
        let verifier = keys::account_key_verifier(master).map_err(|_| AccountError::Derive)?;
        if !keys::account_key_verifier_matches(&verifier, &material.key_verifier) {
            return Err(AccountError::LinkedKeyMismatch);
        }
        Ok((verifier, material.pending_reset_id))
    }
}

/// `adoptVaultLocally` on the open vault. A vault already bound to another server vault keeps
/// its binding (the account binding decides about it, lane A4); the device still registers.
async fn bind(vault: Arc<Vault>, server_id: String) {
    match tokio::task::spawn_blocking(move || vault.bind_server_vault(&server_id)).await {
        Ok(Ok(())) => {}
        Ok(Err(error)) => tracing::warn!(
            scope = "DeviceLinking",
            "the open vault was not bound to the account's vault: {error}"
        ),
        Err(error) => tracing::warn!(scope = "DeviceLinking", "vault bind task failed: {error}"),
    }
}

/// The provider-auth block the approval carried: a block the core could not open is dropped with
/// a warning, and the link goes on (§3.10, `linking-service.ts:384-404`).
fn received_provider_auth(outcome: Option<ProviderAuthOutcome>) -> Option<Zeroizing<Vec<u8>>> {
    match outcome? {
        Ok(plaintext) => Some(plaintext),
        Err(error) => {
            tracing::warn!(
                scope = "DeviceLinking",
                "Google Calendar auth transfer could not be restored during linking: {error}"
            );
            None
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
#[path = "linking_tests.rs"]
mod tests;
