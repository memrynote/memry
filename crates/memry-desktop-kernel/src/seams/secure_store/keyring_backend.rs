//! The OS credential store behind the worker: one `StoreFactory` per platform, and the one place
//! that turns a (service, account) pair into a keyring-core `Entry`.

use std::collections::HashMap;
use std::marker::PhantomData;
use std::sync::Arc;
use std::time::Duration;

use keyring_core::{CredentialStore, Entry};

pub type Store = Arc<CredentialStore>;

/// Total attempts for a security-critical verified delete (1 initial + 4 retries).
pub(crate) const DELETE_VERIFY_ATTEMPTS: usize = 5;
/// Backoff delays between retries when a verified delete still reads back present (total 325 ms).
pub(crate) const DEFAULT_DELETE_RETRY_DELAYS: [Duration; 4] = [
    Duration::from_millis(25),
    Duration::from_millis(50),
    Duration::from_millis(100),
    Duration::from_millis(150),
];

/// Held across one Credential Manager operation so two processes never overlap on Windows.
/// `!Send` via `PhantomData<*mut ()>` so `ReleaseMutex` runs on the thread that acquired it.
pub struct StoreLockGuard {
    #[cfg(windows)]
    _inner: Option<super::win_mutex::HeldMutex>,
    _not_send: PhantomData<*mut ()>,
}

impl StoreLockGuard {
    #[cfg(windows)]
    pub(crate) fn from_win_mutex(guard: super::win_mutex::HeldMutex) -> Self {
        Self {
            _inner: Some(guard),
            _not_send: PhantomData,
        }
    }

    #[cfg(any(test, feature = "test-hooks"))]
    pub(crate) fn dummy() -> Self {
        Self {
            #[cfg(windows)]
            _inner: None,
            _not_send: PhantomData,
        }
    }
}

/// Builds the credential store. Called again after any failure, so a Secret Service that starts
/// after the app is found by the next attempt (it opens its D-Bus session at `Store::new`).
pub trait StoreFactory: Send + Sync + 'static {
    fn build(&self) -> keyring_core::Result<Store>;

    /// Whether an entry needs the explicit Credential Manager `target` (see [`entry`]).
    fn names_target(&self) -> bool {
        false
    }

    /// Asked when the store found no entry, before a read answers "absent" or a delete answers
    /// done. An error of the "could not reach" class (mapped to `Locked`) means the item may
    /// exist but cannot be seen. The default trusts the store.
    fn confirm_absent(&self) -> keyring_core::Result<()> {
        Ok(())
    }

    /// Acquires the platform cross-process credential store lock for up to `wait`.
    fn acquire_lock(&self, _wait: Duration) -> keyring_core::Result<Option<StoreLockGuard>> {
        Ok(None)
    }

    /// Backoff before retry `retry_index` (0-based) when a verified delete still reads back
    /// present on a fresh store handle.
    fn delete_retry_delay(&self, retry_index: usize) -> Duration {
        DEFAULT_DELETE_RETRY_DELAYS
            .get(retry_index)
            .copied()
            .unwrap_or(Duration::from_millis(150))
    }
}

/// The store of the running OS.
#[derive(Default)]
pub struct Native {
    /// The Secret Service connection of the locked-collection check, kept between calls.
    #[cfg(target_os = "linux")]
    session: super::linux_absent::Session,
    /// Cross-process named mutex serializing Windows Credential Manager calls (#3716).
    #[cfg(windows)]
    mutex: super::win_mutex::WinMutex,
}

impl StoreFactory for Native {
    fn names_target(&self) -> bool {
        cfg!(windows)
    }

    #[cfg(target_os = "linux")]
    fn confirm_absent(&self) -> keyring_core::Result<()> {
        super::linux_absent::confirm_absent(&self.session)
    }

    #[cfg(windows)]
    fn acquire_lock(&self, wait: Duration) -> keyring_core::Result<Option<StoreLockGuard>> {
        self.mutex
            .acquire(wait)
            .map(|guard| Some(StoreLockGuard::from_win_mutex(guard)))
            .map_err(super::win_mutex::into_keyring_error)
    }

    #[cfg(target_os = "macos")]
    fn build(&self) -> keyring_core::Result<Store> {
        apple_native_keyring_store::keychain::Store::new().map(|store| store as Store)
    }

    #[cfg(windows)]
    fn build(&self) -> keyring_core::Result<Store> {
        windows_native_keyring_store::Store::new().map(|store| store as Store)
    }

    #[cfg(target_os = "linux")]
    fn build(&self) -> keyring_core::Result<Store> {
        zbus_secret_service_keyring_store::Store::new().map(|store| store as Store)
    }

    #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
    fn build(&self) -> keyring_core::Result<Store> {
        Err(keyring_core::Error::NoDefaultStore)
    }
}

/// The entry of `service`/`account`. Windows names the credential `<service>/<account>`, the
/// target `cmdkey /list` shows and the e2e keychain cleanup matches; macOS and Linux key on
/// service and account.
pub fn entry(
    store: &Store,
    names_target: bool,
    service: &str,
    account: &str,
) -> keyring_core::Result<Entry> {
    if names_target {
        let target = format!("{service}/{account}");
        store.build(
            service,
            account,
            Some(&HashMap::from([("target", target.as_str())])),
        )
    } else {
        store.build(service, account, None)
    }
}
