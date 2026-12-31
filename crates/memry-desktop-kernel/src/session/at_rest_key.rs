//! The one owner of the open vault's at-rest key (Step 28, #3545, D3): the vault key the agent
//! conversation and message records are sealed under (`Vault::set_at_rest_key`, chapter 04
//! §4.17). Sync and the agent each hold an [`AtRestKeyGuard`] while they need the key. The first
//! guard installs it, and the key is removed when the last guard drops, the vault closes, or the
//! account signs out. Before this owner, sync removed the key whenever it stopped, which would
//! strip it from an agent in the middle of a session. A closed vault gets no key again, and a
//! vault never takes the key from another one that still has guards out.
//!
//! Sign-out removes the key but keeps the guards out as holders. The next acquire, after the next
//! sign-in, reads the keychain again and installs the key for all of them, so the key of the
//! account that signed out never outlives it. The agent's store (28d) acquires again on sign-in:
//! sync never acquires for an account it does not start for.
//!
//! It never mints a key: the vault key is derived from the master key in the keychain, and
//! `Vault::set_at_rest_key` refuses one that does not match the vault's stored verifier, so
//! another key never opens this vault's records. A verifier no one can restore the key of is
//! rebound first, as Electron's `getOrInitializeLocalVaultKey` does
//! (`crypto/vault-key-state.ts:136-174`): with no account on this device, or once the vault's owner
//! confirms this key and has not reset its cloud data ([`AtRestKeys::confirm_with`]). After a
//! reset, the new phrase cannot open the old history, so keep it without asking for recovery.

use std::sync::{Arc, Mutex, Weak};
use std::time::{SystemTime, UNIX_EPOCH};

use futures_util::future::BoxFuture;
use memry_core::api::errors::{CryptoError, SecureStoreError, StorageError, SyncError};
use memry_core::api::vault::Vault;
use memry_core::crypto::keys::{account_key_verifier, derive_vault_key, local_vault_key_verifier};
use memry_core::domain::agent_records;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use tokio::runtime::Handle;
use tokio::sync::broadcast;
use zeroize::Zeroizing;

/// Why the at-rest key could not be installed.
#[derive(Debug, thiserror::Error)]
pub enum KeyError {
    /// The keychain holds no master key: the device is not set up for this account.
    #[error("the keychain holds no master key")]
    Absent,
    /// The keychain did not answer, or refused (`Locked` while a prompt is open).
    #[error(transparent)]
    SecureStore(#[from] SecureStoreError),
    #[error(transparent)]
    Crypto(#[from] CryptoError),
    /// The vault refused the key (its verifier differs) or could not seal pending records.
    #[error(transparent)]
    Storage(#[from] StorageError),
    /// The vault closed; a caller that comes late gets no key for it.
    #[error("the vault is closed")]
    Closed,
    /// Another vault holds the key and has guards out.
    #[error("another vault holds the at-rest key")]
    Busy,
}

impl From<KeyError> for SyncError {
    fn from(error: KeyError) -> Self {
        match error {
            KeyError::Absent => SyncError::Locked,
            KeyError::SecureStore(error) => error.into(),
            KeyError::Crypto(error) => error.into(),
            KeyError::Storage(error) => error.into(),
            // The vault is closing or another one is open: this sync session has ended, as the
            // backend's own closed-generation check reports.
            KeyError::Closed | KeyError::Busy => SyncError::Locked,
        }
    }
}

/// What to do when the device key differs from a vault's stored verifier.
pub enum KeyMismatch {
    Recover,
    Rebind,
    Preserve,
}

pub type ConfirmKey = Arc<dyn Fn(&Vault, String) -> BoxFuture<'_, KeyMismatch> + Send + Sync>;

/// Whether the last sign-out was the `integrity` one (`account::teardown::SIGNED_OUT_BY_INTEGRITY`).
pub type IntegrityMark = Arc<dyn Fn() -> bool + Send + Sync>;

/// Whether the signed-in account on this device expects to hold a master key (false for free
/// accounts and paid accounts that have not completed initial encryption setup).
pub type AccountKeyExpected = Arc<dyn Fn() -> bool + Send + Sync>;

/// The session's at-rest key owner, shared by sync and the agent.
pub struct AtRestKeys {
    store: Arc<dyn SecureStore>,
    slot: Mutex<Slot>,
    confirm: Mutex<Option<(Handle, ConfirmKey)>>,
    integrity_signed_out: IntegrityMark,
    account_key_expected: Mutex<AccountKeyExpected>,
    key_changed: broadcast::Sender<()>,
}

/// The vault the key is for, how many guards hold it, and whether it is installed (sign-out
/// removes it under its guards). `generation` changes when the vault changes or closes, so a
/// guard of an earlier one releases nothing. `closed` names the vaults that closed while
/// something still holds them.
#[derive(Default)]
struct Slot {
    vault: Weak<Vault>,
    holders: usize,
    installed: bool,
    generation: u64,
    closed: Vec<Weak<Vault>>,
}

impl Slot {
    /// Forgets the vault and invalidates every guard out.
    fn reset(&mut self) {
        self.vault = Weak::new();
        self.holders = 0;
        self.installed = false;
        self.generation += 1;
    }

    /// Removes the key from the vault, leaving the guards out.
    fn uninstall(&mut self) {
        if std::mem::take(&mut self.installed)
            && let Some(vault) = self.vault.upgrade()
        {
            remove(&vault);
        }
    }
}

/// Holds the key installed in its vault. Dropping the last one removes it.
pub struct AtRestKeyGuard {
    keys: Arc<AtRestKeys>,
    generation: u64,
}

impl AtRestKeys {
    pub fn new(store: Arc<dyn SecureStore>) -> Arc<Self> {
        Self::with_integrity_mark(store, Arc::new(|| false))
    }

    /// [`Self::new`] reading the integrity sign-out mark through `signed_out`.
    pub fn with_integrity_mark(
        store: Arc<dyn SecureStore>,
        signed_out: IntegrityMark,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            slot: Mutex::default(),
            confirm: Mutex::default(),
            integrity_signed_out: signed_out,
            account_key_expected: Mutex::new(Arc::new(|| true)),
            key_changed: broadcast::Sender::new(4),
        })
    }

    /// Subscribes to master-key availability notifications (e.g. encryption setup, recovery unlock,
    /// or device linking completing after a vault is already open).
    pub fn subscribe_key_changed(&self) -> broadcast::Receiver<()> {
        self.key_changed.subscribe()
    }

    /// Notifies listeners (such as an open vault's ephemeral `AgentStore`) that a master key is
    /// now available in the keychain.
    pub fn notify_key_changed(&self) {
        let _ = self.key_changed.send(());
    }

    /// Tells the key owner whether the signed-in account expects to hold a master key in the
    /// keychain. Free and `SetupNeeded` accounts answer `false`, so the agent store keeps history
    /// in memory without raising a vault-recovery prompt.
    pub fn set_account_key_expected(&self, expected: AccountKeyExpected) {
        *crate::session::lock(&self.account_key_expected) = expected;
    }

    /// Whether the signed-in account expects to hold a master key in the keychain.
    pub fn expects_account_key(&self) -> bool {
        let check = crate::session::lock(&self.account_key_expected).clone();
        check()
    }

    /// How the account confirms a master key, run on `runtime`. Until it is set, a device
    /// with an account never rebinds a vault's verifier.
    pub fn confirm_with(&self, runtime: Handle, confirm: ConfirmKey) {
        *crate::session::lock(&self.confirm) = Some((runtime, confirm));
    }

    /// Installs the key in `vault` unless it is installed there. Blocking: the keychain
    /// can wait on an access prompt, and installing seals the records a pull stored without a key.
    /// Installs run one at a time, so two callers never read the keychain twice for one vault.
    pub fn acquire(self: &Arc<Self>, vault: &Arc<Vault>) -> Result<AtRestKeyGuard, KeyError> {
        let mut slot = crate::session::lock(&self.slot);
        // A dropped vault can never be acquired again, so its entry is no longer needed.
        slot.closed.retain(|closed| closed.strong_count() > 0);
        let target = Arc::downgrade(vault);
        if slot.closed.iter().any(|closed| closed.ptr_eq(&target)) {
            return Err(KeyError::Closed);
        }
        if !slot.vault.ptr_eq(&target) {
            if slot.holders > 0 && slot.vault.strong_count() > 0 {
                return Err(KeyError::Busy);
            }
            slot.uninstall();
            slot.reset();
            slot.vault = target;
        }
        if !slot.installed {
            self.install(vault)?;
            slot.installed = true;
        }
        slot.holders += 1;
        Ok(AtRestKeyGuard {
            keys: Arc::clone(self),
            generation: slot.generation,
        })
    }

    /// The vault closes: its key goes now, whatever guards are still out, and it gets no key
    /// again. Those guards release nothing.
    pub fn close(&self, vault: &Arc<Vault>) {
        let mut slot = crate::session::lock(&self.slot);
        let closed = Arc::downgrade(vault);
        if slot.vault.ptr_eq(&closed) {
            slot.uninstall();
            slot.reset();
        }
        slot.closed.push(closed);
    }

    /// Sign-out: the key goes now, whatever guards are still out. Those stay holders: the vault
    /// stays open, and the next [`acquire`](Self::acquire) reads the keychain again and installs
    /// the key for every holder.
    pub fn clear(&self) {
        crate::session::lock(&self.slot).uninstall();
    }

    fn install(&self, vault: &Vault) -> Result<(), KeyError> {
        let master = Zeroizing::new(
            self.store
                .get(SecureStoreKey::MasterKey)?
                .ok_or(KeyError::Absent)?,
        );
        let vault_key = derive_vault_key(&master)?;
        let key: [u8; 32] = vault_key.as_slice().try_into().map_err(|_| {
            KeyError::Crypto(CryptoError::InvalidLength {
                what: "vault key".to_owned(),
                expected: 32,
                actual: vault_key.len() as u64,
            })
        })?;
        self.rebind_if_unrestorable(vault, &master, &key)?;
        let sealed = vault.set_at_rest_key(Some(Zeroizing::new(key)))?;
        if sealed.wal_kept {
            tracing::info!(
                records = sealed.records,
                "sealed pending agent records; the WAL keeps their old pages until a checkpoint"
            );
        }
        Ok(())
    }
}

impl AtRestKeys {
    /// `hasSyncCredentials` (`crypto/vault-key-state.ts:230-240`): whether an account is on this
    /// device, so a recovery phrase can restore its master key. Reads both credentials, so either
    /// one that does not answer is an error.
    pub fn has_sync_credentials(&self) -> Result<bool, SecureStoreError> {
        let credential = |key| {
            self.store
                .get(key)
                .map(|value| value.map(Zeroizing::new).is_some())
        };
        let refresh = credential(SecureStoreKey::RefreshToken);
        let signing = credential(SecureStoreKey::DeviceSigningKey);
        Ok(refresh? | signing?)
    }

    /// Rebinds the vault to `key` when its stored verifier is another key's that nobody can
    /// restore (`bindOrVerifyVaultKey`, `vault-key-state.ts:136-163`): the agent records sealed
    /// under the old key and the key-scoped sync state go ([`agent_records::rebind_verifier`]).
    /// When the account may restore the old key, nothing changes and the install refuses `key`.
    fn rebind_if_unrestorable(
        &self,
        vault: &Vault,
        master: &[u8],
        key: &[u8; 32],
    ) -> Result<(), KeyError> {
        let candidate = local_vault_key_verifier(key, &vault.id())?;
        let db = vault.db_handle();
        let stored = candidate.clone();
        if !db.read_blocking(move |conn| agent_records::verifier_differs(conn, &stored))? {
            return Ok(());
        }
        match self.key_mismatch(vault, master) {
            KeyMismatch::Recover => return Ok(()),
            KeyMismatch::Preserve => {
                return Err(StorageError::Invalid {
                    what: "keeping local agent history sealed under its previous key".into(),
                }
                .into());
            }
            KeyMismatch::Rebind => {}
        }
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| {
                i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
            });
        db.call_blocking(move |conn| agent_records::rebind_verifier(conn, &candidate, now_ms))?;
        tracing::warn!(
            scope = "Sync",
            "the vault key verifier named a key no one can restore: rebound to this key, its sealed \
             agent records dropped and the record feed read again"
        );
        Ok(())
    }

    /// `mismatchIsRecoverable` (`vault-key-state.ts:171-174`): the account may restore the key
    /// that bound the vault unless no account is on this device or the account confirms
    /// `master`, the key this install derived from. A keychain that does not answer, no confirmer
    /// and every answer but a match count as restorable, so an uncertain read never rebinds.
    ///
    /// No credentials after an integrity sign-out is not "no account": that sign-out deleted
    /// them and kept a master key the account may not confirm, so the phrase can still restore
    /// the vault's key. Electron treats it as no account and rebinds (`vault-key-state.ts:172`).
    ///
    /// The account checks `master` itself, never a second keychain read: Electron's
    /// `checkLocalKeyAgainstAccount` reads the keychain again (`sync/key-verification.ts:112`) after
    /// `getOrInitializeLocalVaultKey` read it (`crypto/vault-key-state.ts:85`), so a recovery phrase
    /// saved between the two reads confirms the new key while the stale one rebinds the vault,
    /// deleting the agent records that phrase restores.
    fn key_mismatch(&self, vault: &Vault, master: &[u8]) -> KeyMismatch {
        match self.has_sync_credentials() {
            Ok(false) if !(self.integrity_signed_out)() => return KeyMismatch::Rebind,
            Ok(true) => {}
            Ok(false) | Err(_) => return KeyMismatch::Recover,
        }
        let Some((runtime, confirm)) = crate::session::lock(&self.confirm).clone() else {
            return KeyMismatch::Recover;
        };
        let Ok(local) = account_key_verifier(master) else {
            return KeyMismatch::Recover;
        };
        // On a thread of its own: `block_on` panics on a thread that runs async tasks, and an
        // acquire may come from one. The account check reads the keychain and may ask the server.
        std::thread::scope(|scope| {
            scope
                .spawn(|| runtime.block_on(confirm(vault, local)))
                .join()
                .unwrap_or(KeyMismatch::Recover)
        })
    }
}

impl Drop for AtRestKeyGuard {
    fn drop(&mut self) {
        let mut slot = crate::session::lock(&self.keys.slot);
        if slot.generation != self.generation {
            return;
        }
        slot.holders = slot.holders.saturating_sub(1);
        if slot.holders == 0 {
            slot.uninstall();
        }
    }
}

fn remove(vault: &Vault) {
    if let Err(error) = vault.set_at_rest_key(None) {
        tracing::warn!(%error, "could not clear the at-rest key");
    }
}
