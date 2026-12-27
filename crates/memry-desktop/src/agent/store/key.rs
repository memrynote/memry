//! Opening the store on the vault key. The key comes from the session's owner
//! ([`crate::session::at_rest_key`]), which derives it from the keychain's master key and refuses
//! one that does not match the vault's verifier; this module never mints one. A keychain that does
//! not answer (`Locked`, a timeout) is retried when it recovers, and the store then moves to disk
//! with what it kept in memory. An absent master key or a refused key leaves the store in memory
//! until a new master key becomes available (`AtRestKeys::subscribe_key_changed`). The retry holds
//! neither the store nor the vault, and ends with the store.
//! A key the account's recovery phrase can restore asks for recovery, as Electron's agent does
//! (`agent/bootstrap.ts:82-93`): Agent Chat can be the only part of a session that reads the key.

use std::sync::{Arc, Weak};

use memry_core::api::vault::Vault;
use tokio::sync::broadcast;
use tokio::sync::broadcast::error::RecvError;

use super::ephemeral::Ephemeral;
use super::gate::{self, EntitlementGate};
use super::sealed::Sealed;
use super::{AgentStore, Records};
use crate::session::at_rest_key::{AtRestKeyGuard, AtRestKeys, KeyError};
use crate::sync::backend::RaiseVaultRecovery;

/// The error Electron's `getOrInitializeLocalVaultKey` throws for a keychain with no master key
/// while sync credentials remain (`crypto/vault-key-state.ts:87-93`), which asks for recovery.
const MASTER_KEY_NOT_FOUND: &str = "Master key not found in keychain — cannot create a local vault key while sync credentials exist";

/// What [`AgentStore::open`] is built from.
pub struct StoreParts {
    pub vault: Arc<Vault>,
    /// The id the agent's conversations are written under, which the backfill queues.
    pub vault_id: String,
    pub keys: Arc<AtRestKeys>,
    /// This device's id, the clock key of its writes.
    pub device_id: String,
    pub gate: EntitlementGate,
    /// Fired by `KeyringStore::subscribe_recovered`.
    pub keychain_recovered: broadcast::Receiver<()>,
    /// Told the message of a key that failed (`AccountService::raise_vault_recovery_needed`).
    pub vault_recovery: RaiseVaultRecovery,
}

impl AgentStore {
    /// Opens the store. Blocking: reading the keychain can wait on a prompt. `runtime` runs the
    /// backfill for the store's life, and the retry after a keychain that did not answer.
    pub fn open(parts: StoreParts, runtime: &tokio::runtime::Handle) -> Arc<Self> {
        let StoreParts {
            vault,
            vault_id,
            keys,
            device_id,
            gate,
            keychain_recovered,
            vault_recovery,
        } = parts;
        // Holds the vault's database no longer than the store holds it: the store's drop aborts it.
        let backfill = runtime
            .spawn(gate::run_backfill(
                gate.subscribe(),
                vault.db_handle(),
                vault_id,
            ))
            .abort_handle();
        let sealed = SealedParts {
            vault: Arc::downgrade(&vault),
            device_id,
            gate,
        };
        // Subscribe before `acquire` so a concurrent master-key installation cannot notify
        // between a failed acquire and starting the retry task.
        let key_changed = keys.subscribe_key_changed();
        let error = match keys.acquire(&vault) {
            Ok(guard) => {
                let disk = Records::Disk(sealed.with(&vault, guard));
                return Arc::new(Self::over(disk, backfill));
            }
            Err(error) => error,
        };
        raise_if_recoverable(&keys, &error, &vault_recovery);
        let store = Arc::new(Self::over(Records::Memory(Ephemeral::default()), backfill));
        match error {
            KeyError::SecureStore(_) => {
                tracing::warn!(%error, "agent chat history kept in memory until the keychain answers");
                let retry = runtime.spawn(retry_on_recovery(
                    Arc::downgrade(&store),
                    keys,
                    Arc::new(sealed),
                    Some(keychain_recovered),
                    Some(key_changed),
                    vault_recovery,
                ));
                // Set once, here, before anyone else sees the store.
                let _ = store.retry.set(retry.abort_handle());
            }
            KeyError::Absent | KeyError::Storage(_) => {
                tracing::warn!(%error, "agent chat history kept in memory: no usable vault key");
                let retry = runtime.spawn(retry_on_recovery(
                    Arc::downgrade(&store),
                    keys,
                    Arc::new(sealed),
                    None,
                    Some(key_changed),
                    vault_recovery,
                ));
                let _ = store.retry.set(retry.abort_handle());
            }
            _ => {
                tracing::warn!(%error, "agent chat history kept in memory: no usable vault key");
            }
        }
        store
    }
}

/// What the on-disk records are built from once a key is held.
struct SealedParts {
    vault: Weak<Vault>,
    device_id: String,
    gate: EntitlementGate,
}

impl SealedParts {
    fn with(&self, vault: &Vault, guard: AtRestKeyGuard) -> Sealed {
        Sealed {
            db: vault.db_handle(),
            key: vault.at_rest_key(),
            device_id: self.device_id.clone(),
            gate: self.gate.clone(),
            _guard: guard,
        }
    }
}

#[derive(Clone, Copy)]
enum Wake {
    KeychainRecovered,
    KeyChanged,
}

enum RetryNext {
    Stop,
    KeepWaiting,
    WaitKeyChangeOnly,
}

/// Waits for the keychain to recover or a master key to arrive, then moves the store to disk.
/// Ends when the store or the vault is gone, the store is on disk, or both channels close.
async fn retry_on_recovery(
    store: Weak<AgentStore>,
    keys: Arc<AtRestKeys>,
    sealed: Arc<SealedParts>,
    mut recovered: Option<broadcast::Receiver<()>>,
    mut key_changed: Option<broadcast::Receiver<()>>,
    vault_recovery: RaiseVaultRecovery,
) {
    loop {
        if recovered.is_none() && key_changed.is_none() {
            return;
        }
        let wake = tokio::select! {
            result = async {
                match recovered.as_mut() {
                    Some(rx) => rx.recv().await,
                    None => std::future::pending().await,
                }
            } => match result {
                Ok(()) | Err(RecvError::Lagged(_)) => Wake::KeychainRecovered,
                Err(RecvError::Closed) => {
                    recovered = None;
                    continue;
                }
            },
            result = async {
                match key_changed.as_mut() {
                    Some(rx) => rx.recv().await,
                    None => std::future::pending().await,
                }
            } => match result {
                Ok(()) | Err(RecvError::Lagged(_)) => Wake::KeyChanged,
                Err(RecvError::Closed) => {
                    key_changed = None;
                    continue;
                }
            },
        };
        let Some(store) = store.upgrade() else {
            return;
        };
        let (keys, sealed, raise) = (
            Arc::clone(&keys),
            Arc::clone(&sealed),
            Arc::clone(&vault_recovery),
        );
        match tokio::task::spawn_blocking(move || {
            move_to_disk(&store, &keys, &sealed, &raise, wake)
        })
        .await
        {
            Ok(RetryNext::KeepWaiting) => {}
            Ok(RetryNext::WaitKeyChangeOnly) => recovered = None,
            Ok(RetryNext::Stop) => return,
            Err(error) => {
                tracing::warn!(%error, "the at-rest key task failed");
                return;
            }
        }
    }
}

/// One attempt to move the store to disk.
fn move_to_disk(
    store: &AgentStore,
    keys: &Arc<AtRestKeys>,
    sealed: &SealedParts,
    raise: &RaiseVaultRecovery,
    wake: Wake,
) -> RetryNext {
    let Some(vault) = sealed.vault.upgrade() else {
        return RetryNext::Stop;
    };
    match keys.acquire(&vault) {
        Ok(guard) => match store.persist(sealed.with(&vault, guard)) {
            Ok(()) => tracing::info!("agent chat history persists again"),
            Err(error) => {
                tracing::warn!(%error, "agent chat history stays in memory: it could not be written");
            }
        },
        Err(KeyError::SecureStore(error)) => {
            tracing::warn!(%error, "the keychain still does not give the vault key");
            return RetryNext::KeepWaiting;
        }
        Err(KeyError::Closed | KeyError::Busy) => {
            tracing::warn!("agent chat history stays in memory: the vault is closed or busy");
            return RetryNext::Stop;
        }
        Err(error) => {
            tracing::warn!(%error, "agent chat history stays in memory");
            if matches!(wake, Wake::KeychainRecovered) {
                raise_if_recoverable(keys, &error, raise);
            }
            return RetryNext::WaitKeyChangeOnly;
        }
    }
    RetryNext::Stop
}

/// Hands `raise` the message of a key `error`, which asks for recovery only for the errors
/// Electron does. With no master key that is when an account is on this device and expects a
/// configured master key to restore; free and `SetupNeeded` accounts stay in memory silently.
fn raise_if_recoverable(keys: &AtRestKeys, error: &KeyError, raise: &RaiseVaultRecovery) {
    match error {
        KeyError::Absent => {
            if !keys.expects_account_key() {
                return;
            }
            match keys.has_sync_credentials() {
                Ok(true) => raise(MASTER_KEY_NOT_FOUND),
                Ok(false) => {}
                Err(error) => tracing::warn!(
                    %error,
                    "no master key, and the keychain did not tell whether an account can restore it"
                ),
            }
        }
        error => raise(&error.to_string()),
    }
}
