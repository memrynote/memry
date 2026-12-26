//! An in-memory keyring behind [`KeyringStore`], for this crate's tests and, through
//! `test-hooks`, the tests of the features that stand on it (`electron_import`).

use std::any::Any;
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use keyring_core::api::{CredentialApi, CredentialStoreApi};
use keyring_core::{Credential, Entry, Error};

use super::{KeyringStore, Store, StoreFactory, StoreLockGuard};

pub type BuildError = Arc<Mutex<Option<fn() -> Error>>>;
pub type Data = Arc<Mutex<HashMap<(String, String), Vec<u8>>>>;

/// Blocks `get_secret` until opened.
#[derive(Default)]
pub struct Gate {
    pub open: Mutex<bool>,
    pub changed: Condvar,
    /// Calls that reached the gate: the keychain thread is blocked once this moves.
    pub entered: AtomicUsize,
    /// What a call blocked here answers once released: an error, or (unset) success. A blocked
    /// call read the mode before it waited, so switching the mode does not change its answer.
    failure: Mutex<Option<fn() -> Error>>,
}

impl Gate {
    /// Blocks until released, then answers as [`Gate::release_failing`] chose.
    pub fn wait(&self) -> keyring_core::Result<()> {
        self.entered.fetch_add(1, Ordering::SeqCst);
        let mut open = self.open.lock().unwrap();
        while !*open {
            open = self.changed.wait(open).unwrap();
        }
        match *self.failure.lock().unwrap() {
            Some(error) => Err(error()),
            None => Ok(()),
        }
    }

    /// Returns once `n` calls are blocked at the gate.
    pub fn wait_entered(&self, n: usize) {
        while self.entered.load(Ordering::SeqCst) < n {
            std::thread::yield_now();
        }
    }

    pub fn release(&self) {
        *self.open.lock().unwrap() = true;
        self.changed.notify_all();
    }

    /// Releases the blocked calls, which then fail with `error`: a stuck call that ends in an error.
    pub fn release_failing(&self, error: fn() -> Error) {
        *self.failure.lock().unwrap() = Some(error);
        self.release();
    }
}

#[derive(Clone)]
pub enum Mode {
    Normal,
    Fail(fn() -> Error),
    Block(Arc<Gate>),
    /// Answers after this long, as a keychain that is slow, not stuck.
    Sleep(Duration),
    Panic,
}

/// A credential store with a switch for how its calls behave.
pub struct Fake {
    pub data: Data,
    pub mode: Arc<Mutex<Mode>>,
    pub reads: Arc<AtomicUsize>,
    pub reader_threads: Arc<Mutex<Vec<Option<String>>>>,
    pub targets: Arc<Mutex<Vec<Option<String>>>>,
    /// Fails every write with this error, while reads and deletes answer.
    pub fail_writes: BuildError,
    /// Fails every read with this error, while writes and deletes answer.
    pub fail_reads: BuildError,
    pub writes: Arc<AtomicUsize>,
    /// Refuses a longer value with `TooLong`, as Windows Credential Manager does over 2560 bytes.
    pub max_blob: Arc<Mutex<Option<usize>>>,
    /// Fails every write to this account with `NoStorageAccess`, while every other call answers.
    pub locked_account: Arc<Mutex<Option<String>>>,
    /// Stores every write to this account, then fails it with `TooLong`: a write whose outcome
    /// the caller cannot tell from the answer.
    pub lost_ack_account: Arc<Mutex<Option<String>>>,
    /// Stores these bytes in place of every written value.
    pub replace_writes: Arc<Mutex<Option<Vec<u8>>>>,
    /// Fails every delete with this error.
    pub fail_deletes: BuildError,
    /// Counts every `delete_credential()` call reaching `FakeCred`.
    pub deletes: Arc<AtomicUsize>,
    /// Per `(service, account)`, silently returns `Ok(())` without removing from `data` for `N`
    /// calls (`usize::MAX` for a persistent leftover).
    pub drop_deletes: Arc<Mutex<HashMap<(String, String), usize>>>,
    /// Fails every read with this error once any write was made.
    pub fail_reads_after_a_write: BuildError,
}

pub struct FakeCred {
    pub key: (String, String),
    pub fake: Fake,
}

#[allow(clippy::new_without_default)] // A test fixture: `new()` is its one constructor.
impl Fake {
    pub fn new() -> Self {
        Self {
            data: Data::default(),
            mode: Arc::new(Mutex::new(Mode::Normal)),
            reads: Arc::default(),
            reader_threads: Arc::default(),
            targets: Arc::default(),
            fail_writes: Arc::default(),
            fail_reads: Arc::default(),
            writes: Arc::default(),
            max_blob: Arc::default(),
            locked_account: Arc::default(),
            lost_ack_account: Arc::default(),
            replace_writes: Arc::default(),
            fail_deletes: Arc::default(),
            deletes: Arc::default(),
            drop_deletes: Arc::default(),
            fail_reads_after_a_write: Arc::default(),
        }
    }

    pub fn share(&self) -> Self {
        Self {
            data: self.data.clone(),
            mode: self.mode.clone(),
            reads: self.reads.clone(),
            reader_threads: self.reader_threads.clone(),
            targets: self.targets.clone(),
            fail_writes: self.fail_writes.clone(),
            fail_reads: self.fail_reads.clone(),
            writes: self.writes.clone(),
            max_blob: self.max_blob.clone(),
            locked_account: self.locked_account.clone(),
            lost_ack_account: self.lost_ack_account.clone(),
            replace_writes: self.replace_writes.clone(),
            fail_deletes: self.fail_deletes.clone(),
            deletes: self.deletes.clone(),
            drop_deletes: self.drop_deletes.clone(),
            fail_reads_after_a_write: self.fail_reads_after_a_write.clone(),
        }
    }

    pub fn set_mode(&self, mode: Mode) {
        *self.mode.lock().unwrap() = mode;
    }

    pub fn stored(&self, service: &str, account: &str) -> Option<Vec<u8>> {
        self.data
            .lock()
            .unwrap()
            .get(&(service.to_owned(), account.to_owned()))
            .cloned()
    }

    pub fn put(&self, service: &str, account: &str, value: &[u8]) {
        self.data
            .lock()
            .unwrap()
            .insert((service.to_owned(), account.to_owned()), value.to_vec());
    }

    /// Silently returns `Ok(())` from `delete_credential` without removing `(service, account)`
    /// for `count` calls (`usize::MAX` for a persistent leftover).
    pub fn drop_deletes(&self, service: &str, account: &str, count: usize) {
        self.drop_deletes
            .lock()
            .unwrap()
            .insert((service.to_owned(), account.to_owned()), count);
    }

    pub fn act(&self) -> keyring_core::Result<()> {
        let mode = self.mode.lock().unwrap().clone();
        match mode {
            Mode::Normal => Ok(()),
            Mode::Fail(error) => Err(error()),
            Mode::Block(gate) => gate.wait(),
            Mode::Sleep(pause) => {
                std::thread::sleep(pause);
                Ok(())
            }
            Mode::Panic => panic!("a store that panics"),
        }
    }
}

impl std::fmt::Debug for FakeCred {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("FakeCred")
    }
}

impl CredentialApi for FakeCred {
    fn set_secret(&self, secret: &[u8]) -> keyring_core::Result<()> {
        self.fake.act()?;
        self.fake.writes.fetch_add(1, Ordering::SeqCst);
        if let Some(error) = *self.fake.fail_writes.lock().unwrap() {
            return Err(error());
        }
        if self.fake.locked_account.lock().unwrap().as_deref() == Some(self.key.1.as_str()) {
            return Err(Error::NoStorageAccess("locked".into()));
        }
        if let Some(max) = *self.fake.max_blob.lock().unwrap()
            && secret.len() > max
        {
            return Err(Error::TooLong("password".to_owned(), max as u32));
        }
        let stored = match &*self.fake.replace_writes.lock().unwrap() {
            Some(replacement) => replacement.clone(),
            None => secret.to_vec(),
        };
        self.fake
            .data
            .lock()
            .unwrap()
            .insert(self.key.clone(), stored);
        if self.fake.lost_ack_account.lock().unwrap().as_deref() == Some(self.key.1.as_str()) {
            return Err(Error::TooLong("password".to_owned(), 0));
        }
        Ok(())
    }

    fn get_secret(&self) -> keyring_core::Result<Vec<u8>> {
        self.fake.reads.fetch_add(1, Ordering::SeqCst);
        self.fake
            .reader_threads
            .lock()
            .unwrap()
            .push(std::thread::current().name().map(str::to_owned));
        self.fake.act()?;
        if let Some(error) = *self.fake.fail_reads.lock().unwrap() {
            return Err(error());
        }
        if let Some(error) = *self.fake.fail_reads_after_a_write.lock().unwrap()
            && self.fake.writes.load(Ordering::SeqCst) > 0
        {
            return Err(error());
        }
        self.fake
            .data
            .lock()
            .unwrap()
            .get(&self.key)
            .cloned()
            .ok_or(Error::NoEntry)
    }

    fn delete_credential(&self) -> keyring_core::Result<()> {
        self.fake.act()?;
        self.fake.deletes.fetch_add(1, Ordering::SeqCst);
        if let Some(error) = *self.fake.fail_deletes.lock().unwrap() {
            return Err(error());
        }
        let dropped = {
            let mut drops = self.fake.drop_deletes.lock().unwrap();
            match drops.get_mut(&self.key) {
                Some(remaining) if *remaining == usize::MAX => true,
                Some(remaining) if *remaining > 0 => {
                    *remaining -= 1;
                    true
                }
                _ => false,
            }
        };
        if dropped {
            return Ok(());
        }
        match self.fake.data.lock().unwrap().remove(&self.key) {
            Some(_) => Ok(()),
            None => Err(Error::NoEntry),
        }
    }

    fn get_credential(&self) -> keyring_core::Result<Option<Arc<Credential>>> {
        Ok(None)
    }

    fn get_specifiers(&self) -> Option<(String, String)> {
        Some(self.key.clone())
    }

    fn as_any(&self) -> &dyn Any {
        self
    }
}

impl std::fmt::Debug for Fake {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Fake")
    }
}

impl CredentialStoreApi for Fake {
    fn vendor(&self) -> String {
        "fake".to_owned()
    }

    fn id(&self) -> String {
        "fake".to_owned()
    }

    fn build(
        &self,
        service: &str,
        user: &str,
        modifiers: Option<&HashMap<&str, &str>>,
    ) -> keyring_core::Result<Entry> {
        self.targets.lock().unwrap().push(
            modifiers
                .and_then(|m| m.get("target"))
                .map(|t| (*t).to_owned()),
        );
        Ok(Entry::new_with_credential(Arc::new(FakeCred {
            key: (service.to_owned(), user.to_owned()),
            fake: self.share(),
        })))
    }

    fn as_any(&self) -> &dyn Any {
        self
    }
}

/// Builds the fake, counts builds, and can fail them.
pub struct Factory {
    pub fake: Fake,
    pub builds: Arc<AtomicUsize>,
    pub build_error: BuildError,
    pub names_target: bool,
    /// The platform's answer when the store found nothing: an item may be hidden (a locked
    /// collection on Linux).
    pub hidden: BuildError,
    pub delete_retry_delay: Arc<Mutex<Duration>>,
    pub delete_retries: Arc<AtomicUsize>,
    pub lock_error: BuildError,
    pub lock_acquisitions: Arc<AtomicUsize>,
}

impl StoreFactory for Factory {
    fn build(&self) -> keyring_core::Result<Store> {
        self.builds.fetch_add(1, Ordering::SeqCst);
        if let Some(error) = *self.build_error.lock().unwrap() {
            return Err(error());
        }
        Ok(Arc::new(self.fake.share()))
    }

    fn names_target(&self) -> bool {
        self.names_target
    }

    fn confirm_absent(&self) -> keyring_core::Result<()> {
        match *self.hidden.lock().unwrap() {
            Some(error) => Err(error()),
            None => Ok(()),
        }
    }

    fn acquire_lock(&self, _wait: Duration) -> keyring_core::Result<Option<StoreLockGuard>> {
        self.lock_acquisitions.fetch_add(1, Ordering::SeqCst);
        if let Some(error) = *self.lock_error.lock().unwrap() {
            return Err(error());
        }
        Ok(Some(StoreLockGuard::dummy()))
    }

    fn delete_retry_delay(&self, _retry_index: usize) -> Duration {
        self.delete_retries.fetch_add(1, Ordering::SeqCst);
        *self.delete_retry_delay.lock().unwrap()
    }
}

pub struct Rig {
    pub store: Arc<KeyringStore>,
    pub fake: Fake,
    pub builds: Arc<AtomicUsize>,
    pub build_error: BuildError,
    pub hidden: BuildError,
    pub delete_retry_delay: Arc<Mutex<Duration>>,
    pub delete_retries: Arc<AtomicUsize>,
    pub lock_error: BuildError,
    pub lock_acquisitions: Arc<AtomicUsize>,
}

pub fn rig_with(suffix: Option<&str>, deadline: Duration, names_target: bool) -> Rig {
    let fake = Fake::new();
    let builds = Arc::new(AtomicUsize::new(0));
    let build_error = Arc::new(Mutex::new(None));
    let hidden: BuildError = Arc::default();
    let delete_retry_delay = Arc::new(Mutex::new(Duration::ZERO));
    let delete_retries = Arc::new(AtomicUsize::new(0));
    let lock_error: BuildError = Arc::default();
    let lock_acquisitions = Arc::new(AtomicUsize::new(0));
    let factory = Factory {
        fake: fake.share(),
        builds: builds.clone(),
        build_error: build_error.clone(),
        names_target,
        hidden: hidden.clone(),
        delete_retry_delay: delete_retry_delay.clone(),
        delete_retries: delete_retries.clone(),
        lock_error: lock_error.clone(),
        lock_acquisitions: lock_acquisitions.clone(),
    };
    Rig {
        store: Arc::new(KeyringStore::with_factory(
            factory,
            suffix.map(str::to_owned),
            deadline,
        )),
        fake,
        builds,
        build_error,
        hidden,
        delete_retry_delay,
        delete_retries,
        lock_error,
        lock_acquisitions,
    }
}

pub fn rig() -> Rig {
    rig_with(None, Duration::from_secs(5), false)
}
