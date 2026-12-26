//! The device signing key, in this app's own keychain namespace, moved there once from the file
//! of earlier builds. Every device-key operation of the app goes through this store:
//! [`KeyringStore`] refuses the key.
//!
//! Settings clocks name this device by the id derived from its signing key, and the core reads
//! the key on every writer it builds (`Tasks::over`, `NotesWriter`, journal, canvas, inbox,
//! calendar, `AppSettings::over`). Builds before Step 15 kept the key in `<profile>/device-key`
//! (64 bytes, mode 0600). Minting a new key instead of moving that one would leave every clock
//! written so far naming a device that no longer exists, so this store moves the key and never
//! mints over one that may exist.
//!
//! **Namespace.** The key lives under [`SERVICE`] (raw bytes), not Electron's
//! `com.memry.sync/device-signing-key`. Electron moves that item into its own encrypted file
//! (`secure-secrets.json`) and deletes it, and reads it back when the file is unreadable, so a key
//! shared there could be deleted under this app or taken over by an Electron run. A profile that
//! has never held a key here mints its own, even when Electron holds an identity on the same
//! machine: Step 37 (#3554) adopts Electron's identity explicitly, before a migrated profile
//! writes anything. Until then only dev and internal builds run, and the clocks they write name
//! this app's own device.
//!
//! **Move.** Keychain write, read back and compare, marker `<profile>/device-key.location`, then
//! the file is removed. Every crash point leaves a state the next read finishes: the keychain and
//! the file hold the same key, so the file is removed (with or without the marker). A keychain
//! key that differs from the file wins, and the file is kept: a key that differs is never deleted.
//! A keychain that refuses the write leaves the file serving the key, and the move is tried again
//! on the next read.
//!
//! **Marker.** Written once the key is known to be in the keychain. From then on the key is never
//! minted: an empty keychain takes a file still on disk back, and with no file the answer is
//! `Failed` ("missing"), so a key deleted outside this app is reported, not replaced. A locked
//! keychain is `Locked`, never the file: a file kept beside a different keychain key would be the
//! wrong identity.
//!
//! **Locked keychain, no marker.** With a file, the file serves the key (it is on disk either way)
//! and the move is tried again on the next read. With no file it is `Locked`, so the core never
//! mints over a key it could not read: an unanswered macOS access prompt is the common case.
//!
//! **No keychain on the system** (Linux with no Secret Service running or activatable, and no
//! marker): the file holds the key, so the app can still write locally, as Electron could. Sign-in
//! is impossible without a keychain, so that key is not registered while it lives in the file;
//! the first read after a keychain appears moves it.
//!
//! **Cache.** A key read from or written to the keychain is kept in memory (zeroized on drop), so
//! a keychain that locks later does not stop writes. A key served from the file is not cached,
//! so the move is retried. Cached reads never wait behind a keychain call.
//!
//! **Adopt** ([`DeviceIdentityStore::adopt_electron`]) takes Electron's key, for the Step 37
//! (#3554) import only. It writes only into a profile that has never held a key of its own (no
//! keychain item, no file, no marker, nothing served this run): holding a key is what every write
//! of a clock needs, and nothing tells a profile that held one but wrote nothing from one that
//! wrote, so a profile that held one is refused and keeps its key. The same key already in the
//! keychain is a finished earlier run (a crash before the import's marker) and answers
//! [`Adoption::AlreadyHeld`]. Write, read back and compare, then the marker.
//!
//! **Delete** removes the file, then the keychain item, then the marker. A keychain that cannot
//! be reached fails the delete and keeps the marker, so nothing is minted while the key may still
//! be there; only a key that never moved (no marker, no keychain on the system) is deleted with
//! its file alone. A crash after the keychain delete leaves the marker: the next read reports the
//! key missing instead of minting one.
//!
//! **Public half.** Every read that serves the key, and every `set` or adopt that writes one,
//! leaves its public half in `<profile>/device-id.pub` ([`super::device_public`]), for the command
//! line, which never reads the keychain; a delete removes it first. All of these hold the work
//! lock, so a delete is never followed by a late write of the key it removed, and a new key
//! replaces the file before the next read. A cached read publishes only when the lock is free and
//! the cache still holds its key: it never waits, and the holder of the lock writes or removes the
//! file itself (or, for [`DeviceIdentityStore::adoptable`], the next read does).
//!
//! The first read of a launch waits for the keychain (at most its 5 s deadline, then `Locked`),
//! and that read happens before the first paint (`startup_state` reads the general settings).

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, TryLockError};

use memry_core::api::errors::SecureStoreError;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use zeroize::Zeroizing;

use super::device_public::{publish, unpublish};
use super::worker::Op;
use super::{KeyringStore, SERVICE};
use crate::vault::fs_atomic::atomic_write;

const DSK: SecureStoreKey = SecureStoreKey::DeviceSigningKey;
/// The file of the builds before Step 15 (`profile_store.rs`, removed).
const LEGACY_FILE: &str = "device-key";
const MARKER_FILE: &str = "device-key.location";
const MARKER: &[u8] = b"keychain\n";
/// A libsodium Ed25519 secret key, the shape Electron and the core both store.
const KEY_LEN: usize = 64;
const MISSING: &str = "This device's identity key is missing from the system keychain, where \
     Memry moved it. Memry does not create a new one, so restoring the keychain item brings this \
     device back as it was.";

/// The answer of a read whose key moved into the keychain and is gone from it. Callers that can
/// tell the user ([`is_device_identity_missing`]) report it as its own error.
pub fn device_identity_missing() -> SecureStoreError {
    failed(MISSING)
}

pub fn is_device_identity_missing(error: &SecureStoreError) -> bool {
    matches!(error, SecureStoreError::Failed { what } if what == MISSING)
}

/// What [`DeviceIdentityStore::adopt_electron`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Adoption {
    /// The key is now this profile's, written by this call.
    Adopted,
    /// The keychain already held this key: nothing was written.
    AlreadyHeld,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum AdoptError {
    /// This profile holds, or held, a device key of its own; it is kept.
    #[error("this profile already has a device identity of its own; Electron's is not adopted")]
    Taken,
    #[error(transparent)]
    Store(#[from] SecureStoreError),
}

type Key = Zeroizing<Vec<u8>>;
type Probe = Box<dyn Fn() -> bool + Send + Sync>;

enum Legacy {
    Absent,
    Key(Key),
    Unusable(String),
}

pub struct DeviceIdentityStore {
    keyring: Arc<KeyringStore>,
    account: String,
    keychain_absent: Probe,
    dir: PathBuf,
    /// The key read from or written to the keychain.
    cache: Mutex<Option<Key>>,
    /// Serializes the device key's keychain and file work, so two first reads never move the
    /// file at once. Never held by a cached read.
    work: Mutex<()>,
    /// The keychain refused the move for a reason other than a lock: not tried again this run.
    move_refused: AtomicBool,
    /// `device-id.pub` could not be written and that was logged.
    public_warned: AtomicBool,
}

fn failed(what: impl Into<String>) -> SecureStoreError {
    SecureStoreError::Failed { what: what.into() }
}

fn checked(key: Vec<u8>, source: &str) -> Result<Key, SecureStoreError> {
    let key = Zeroizing::new(key);
    if key.len() == KEY_LEN {
        Ok(key)
    } else {
        Err(failed(format!(
            "the device key in the {source} holds {} bytes, expected {KEY_LEN}",
            key.len()
        )))
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn remove(path: &Path) -> std::io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

impl DeviceIdentityStore {
    /// `data_dir` is the profile directory that held `device-key`.
    pub fn new(keyring: Arc<KeyringStore>, data_dir: &Path) -> Self {
        Self::with_probe(&keyring, data_dir, super::keychain_absent)
    }

    /// A store with a chosen "no keychain on this system" answer. For tests.
    #[doc(hidden)]
    pub fn with_probe(
        keyring: &Arc<KeyringStore>,
        data_dir: &Path,
        keychain_absent: impl Fn() -> bool + Send + Sync + 'static,
    ) -> Self {
        Self {
            account: keyring.identity_account(),
            keyring: keyring.clone(),
            keychain_absent: Box::new(keychain_absent),
            dir: data_dir.to_owned(),
            cache: Mutex::new(None),
            work: Mutex::new(()),
            move_refused: AtomicBool::new(false),
            public_warned: AtomicBool::new(false),
        }
    }

    pub(crate) fn subscribe_recovered(&self, listener: impl Fn() + Send + Sync + 'static) {
        self.keyring.subscribe_recovered(listener);
    }

    fn keychain_get(&self) -> Result<Option<Key>, SecureStoreError> {
        self.keyring
            .raw(SERVICE, &self.account, Op::Get)?
            .map(|key| checked(key.to_vec(), "keychain"))
            .transpose()
    }

    fn keychain_set(&self, key: &[u8]) -> Result<(), SecureStoreError> {
        self.keyring
            .raw(
                SERVICE,
                &self.account,
                Op::Set(Zeroizing::new(key.to_vec())),
            )
            .map(|_| ())
    }

    fn keychain_delete(&self) -> Result<(), SecureStoreError> {
        self.keyring
            .raw(SERVICE, &self.account, Op::DeleteVerified)
            .map(|_| ())
    }

    fn legacy_path(&self) -> PathBuf {
        self.dir.join(LEGACY_FILE)
    }

    fn marker_path(&self) -> PathBuf {
        self.dir.join(MARKER_FILE)
    }

    fn legacy(&self) -> Legacy {
        match fs::read(self.legacy_path()) {
            Ok(bytes) => match checked(bytes, "file `device-key`") {
                Ok(key) => Legacy::Key(key),
                Err(error) => Legacy::Unusable(error.to_string()),
            },
            Err(error) if error.kind() == ErrorKind::NotFound => Legacy::Absent,
            Err(error) => Legacy::Unusable(format!("the file `device-key` is unreadable: {error}")),
        }
    }

    /// An unreadable marker counts as present: nothing is then minted.
    fn marked(&self) -> bool {
        match fs::metadata(self.marker_path()) {
            Ok(_) => true,
            Err(error) => error.kind() != ErrorKind::NotFound,
        }
    }

    fn mark(&self) -> Result<(), SecureStoreError> {
        if self.marked() {
            return Ok(());
        }
        atomic_write(&self.marker_path(), MARKER).map_err(|error| {
            failed(format!(
                "the device key marker could not be written: {}",
                error.source
            ))
        })
    }

    /// The keychain holds `key`: mark it, then drop a file that holds the same key.
    fn settle(&self, key: &Key) {
        if let Err(error) = self.mark() {
            tracing::warn!(scope = "DeviceIdentity", "{error}; `device-key` is kept");
            return;
        }
        match self.legacy() {
            Legacy::Key(file) if file == *key => match remove(&self.legacy_path()) {
                Ok(()) => tracing::info!(
                    scope = "DeviceIdentity",
                    "the device key now lives only in the keychain; removed `device-key`"
                ),
                Err(error) => tracing::warn!(
                    scope = "DeviceIdentity",
                    "the device key is in the keychain, but `device-key` could not be removed: {error}"
                ),
            },
            Legacy::Key(_) => tracing::warn!(
                scope = "DeviceIdentity",
                "`device-key` holds another key than the keychain; the keychain's is used and the file is kept"
            ),
            Legacy::Unusable(what) => {
                tracing::warn!(scope = "DeviceIdentity", "{what}; the file is kept");
            }
            Legacy::Absent => {}
        }
    }

    /// Copies the file's key into the keychain and removes the file once it reads back. Whatever
    /// keeps the keychain from taking it, the file keeps serving the key.
    fn migrate(&self, key: Key) -> Result<(Key, bool), SecureStoreError> {
        if self.move_refused.load(Ordering::Acquire) {
            return Ok((key, false));
        }
        if let Err(error) = self.keychain_set(&key) {
            // A write that timed out may still land; the next read finds it equal and settles.
            // Any other refusal will not change this run, so it is logged once and not retried.
            if error != SecureStoreError::Locked {
                self.move_refused.store(true, Ordering::Release);
            }
            tracing::warn!(
                scope = "DeviceIdentity",
                "the device key could not move into the keychain ({error}); `device-key` keeps it"
            );
            return Ok((key, false));
        }
        match self.keychain_get() {
            Ok(Some(back)) if back == key => {
                self.settle(&key);
                Ok((key, self.marked()))
            }
            Ok(_) => Err(failed(
                "the device key written to the keychain did not read back; `device-key` is kept",
            )),
            Err(error) => {
                tracing::warn!(
                    scope = "DeviceIdentity",
                    "the moved device key could not be read back yet ({error}); `device-key` keeps it"
                );
                Ok((key, false))
            }
        }
    }

    /// The key and whether it may be cached (it is known to be in the keychain).
    fn read(&self) -> Result<Option<(Key, bool)>, SecureStoreError> {
        match self.keychain_get() {
            Ok(Some(key)) => {
                self.settle(&key);
                Ok(Some((key, true)))
            }
            Ok(None) => match self.legacy() {
                Legacy::Key(key) => self.migrate(key).map(Some),
                Legacy::Absent if self.marked() => Err(failed(MISSING)),
                Legacy::Absent => Ok(None),
                Legacy::Unusable(what) => Err(failed(what)),
            },
            Err(SecureStoreError::Locked) if self.marked() => Err(SecureStoreError::Locked),
            Err(SecureStoreError::Locked) => match self.legacy() {
                Legacy::Key(key) => Ok(Some((key, false))),
                Legacy::Absent if (self.keychain_absent)() => Ok(None),
                Legacy::Absent => Err(SecureStoreError::Locked),
                Legacy::Unusable(what) => Err(failed(what)),
            },
            Err(error) => Err(error),
        }
    }

    fn cached(&self) -> Option<Key> {
        lock(&self.cache).clone()
    }

    /// The key a read serves: the cache, else the keychain or the file. Its public half is left
    /// in `device-id.pub` (module doc, **Public half**).
    fn serve(&self) -> Result<Option<Key>, SecureStoreError> {
        if let Some(known) = self.cached() {
            self.republish(&known);
            return Ok(Some(known));
        }
        let _work = lock(&self.work);
        if let Some(known) = self.cached() {
            self.leave_public(&known);
            return Ok(Some(known));
        }
        let Some((key, in_keychain)) = self.read()? else {
            return Ok(None);
        };
        if in_keychain {
            self.remember(Some(key.clone()));
        }
        self.leave_public(&key);
        Ok(Some(key))
    }

    /// Under the work lock only, so no delete runs between the caller's key and the write.
    fn leave_public(&self, key: &Key) {
        publish(&self.dir, key, &self.public_warned);
    }

    /// A cached read's publish: skipped while the work lock is held, and when a `set` or delete
    /// replaced the cache since `key` was read.
    fn republish(&self, key: &Key) {
        let _work = match self.work.try_lock() {
            Ok(guard) => guard,
            Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
            Err(TryLockError::WouldBlock) => return,
        };
        if self.cached().as_ref() == Some(key) {
            self.leave_public(key);
        }
    }

    fn remember(&self, key: Option<Key>) {
        *lock(&self.cache) = key;
    }

    /// What [`Self::adopt_electron`] would answer now, from reads only: `Adopted` means it would
    /// write. Under the work lock, like every device-key operation.
    fn adoption(&self, key: &Key) -> Result<Adoption, AdoptError> {
        if let Some(known) = self.cached() {
            return if known == *key {
                Ok(Adoption::AlreadyHeld)
            } else {
                Err(AdoptError::Taken)
            };
        }
        match self.keychain_get()? {
            Some(held) if held == *key => Ok(Adoption::AlreadyHeld),
            Some(_) => Err(AdoptError::Taken),
            None if self.marked() || !matches!(self.legacy(), Legacy::Absent) => {
                Err(AdoptError::Taken)
            }
            None => Ok(Adoption::Adopted),
        }
    }

    /// The answer of [`Self::adopt_electron`] for `key` without writing anything, so the import
    /// refuses a profile that holds its own key before its first write.
    pub fn adoptable(&self, key: &[u8]) -> Result<Adoption, AdoptError> {
        let key = checked(key.to_vec(), "Electron profile")?;
        let _work = lock(&self.work);
        self.adoption(&key)
    }

    /// Makes `key` (Electron's 64-byte device signing key) this profile's identity. See the module
    /// doc (**Adopt**). A keychain that cannot be reached is `Store(Locked)` with nothing written;
    /// a written key that does not read back is `Store(Failed)` and is left in place, so the next
    /// call finds it and settles, and nothing that may be a key is deleted.
    pub fn adopt_electron(&self, key: &[u8]) -> Result<Adoption, AdoptError> {
        let key = checked(key.to_vec(), "Electron profile")?;
        let _work = lock(&self.work);
        if self.adoption(&key)? == Adoption::AlreadyHeld {
            self.settle(&key);
            self.leave_public(&key);
            self.remember(Some(key));
            return Ok(Adoption::AlreadyHeld);
        }
        self.keychain_set(&key)?;
        match self.keychain_get()? {
            Some(back) if back == key => {}
            _ => {
                return Err(AdoptError::Store(failed(
                    "the adopted device key did not read back from the keychain",
                )));
            }
        }
        self.mark()?;
        self.leave_public(&key);
        self.remember(Some(key));
        Ok(Adoption::Adopted)
    }
}

impl SecureStore for DeviceIdentityStore {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        if key != DSK {
            return self.keyring.get(key);
        }
        Ok(self.serve()?.map(|key| key.to_vec()))
    }

    fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
        if key != DSK {
            return self.keyring.set(key, value);
        }
        let _work = lock(&self.work);
        let value = Zeroizing::new(value);
        match self.keychain_set(&value) {
            Ok(()) => {
                if let Err(error) = self.mark() {
                    tracing::warn!(scope = "DeviceIdentity", "{error}");
                }
                self.leave_public(&value);
                self.remember(Some(value));
                Ok(())
            }
            Err(SecureStoreError::Locked)
                if !self.marked()
                    && matches!(self.legacy(), Legacy::Absent)
                    && (self.keychain_absent)() =>
            {
                tracing::warn!(
                    scope = "DeviceIdentity",
                    "this system has no keychain; the device key is kept in `device-key` until one appears"
                );
                atomic_write(&self.legacy_path(), &value).map_err(|error| {
                    failed(format!(
                        "the device key could not be written: {}",
                        error.source
                    ))
                })?;
                self.leave_public(&value);
                Ok(())
            }
            Err(error) => Err(error),
        }
    }

    fn delete(&self, key: SecureStoreKey) -> Result<(), SecureStoreError> {
        if key != DSK {
            return self.keyring.delete(key);
        }
        let _work = lock(&self.work);
        self.remember(None);
        let was_marked = self.marked();
        let local = |path: PathBuf, what: &str| {
            remove(&path).map_err(|error| failed(format!("{what} could not be removed: {error}")))
        };
        unpublish(&self.dir)
            .map_err(|error| failed(format!("`device-id.pub` could not be removed: {error}")))?;
        local(self.legacy_path(), "`device-key`")?;
        match self.keychain_delete() {
            Ok(()) => {}
            // Only a key that never moved can live without a keychain: the file was it.
            Err(SecureStoreError::Locked) if !was_marked && (self.keychain_absent)() => {}
            // The marker stays, so nothing is minted while the key may still be in the keychain.
            Err(error) => return Err(error),
        }
        local(self.marker_path(), "the device key marker")
    }

    fn clear(&self) -> Result<(), SecureStoreError> {
        let device = self.delete(DSK);
        let rest = self.keyring.clear();
        device.and(rest)
    }
}
