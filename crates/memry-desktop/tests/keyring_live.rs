//! `KeyringStore` against the live OS keychain (`--features live-os-secrets`). CI runs them: macOS
//! (a throw-away default keychain on the runner), Windows (Credential Manager) and Linux under a
//! private session bus (`gnome-keyring-daemon --unlock`, a locked keyring, a restarted daemon, and
//! again with no Secret Service at all).
//!
//! Readwise uses a single UUID-scoped slot instead of the multi-entry cleanup below.
//! Other tests reach the keychain through a [`Live`], which is the isolation rule: a device
//! suffix and accounts no other test of any run uses (`e2e-live-...`, so `master-key-e2e-live-...`
//! under `com.memrynote.memry`, or accounts under `com.memrynote.memry.test`), one test on the
//! keychain at a time, and everything written removed when the test ends, pass or fail. The real
//! accounts of a developer's machine are never touched.
#![cfg(feature = "live-os-secrets")]

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use memry_core::api::errors::SecureStoreError;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::e2e::E2eGate;
use memry_desktop::launch_env::LaunchEnv;
use memry_desktop::seams::secure_store::{
    DeviceIdentityStore, GenericSecrets, KeyringStore, STORE_KEYS, SecureStoreHealth,
    keychain_absent,
};

/// A name no other test of any run uses. The tests run in parallel threads, and the Windows clock
/// ticks in 100 ns steps, so two calls can read the same time: the counter keeps them apart.
/// (Two tests once shared the account `e2e-live-account-<pid>-<nanos>` on windows-11-arm and one
/// read the other's value.)
fn unique(tag: &str) -> String {
    static COUNTER: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("e2e-live-{tag}-{}-{nanos}-{n}", std::process::id())
}

const TEST_SERVICE: &str = "com.memrynote.memry.test";

/// Warnings of the store (why the keychain answered `Locked`) show in a failing test's output.
fn store(suffix: &str) -> KeyringStore {
    let _ = tracing_subscriber::fmt()
        .with_env_filter("warn")
        .with_writer(std::io::stderr)
        .try_init();
    KeyringStore::new(
        Some(suffix.to_owned()),
        E2eGate::from_env(&LaunchEnv::default()),
        std::path::Path::new("."),
    )
}

/// One test's hold on the live keychain: its store, the accounts it wrote, and its turn.
///
/// Turns, because Credential Manager loses updates when writers overlap. A delete that answered
/// `Ok` left the item in the store, and a read in the same process found it again: the flake of
/// `the_device_key_file_of_an_earlier_build_moves_into_the_real_keychain` on windows-2022. On
/// Windows 11, 5 threads of 100 set, read, delete and read cycles each left 75 deleted items in
/// the store, and 16 threads made reads right after a write miss it; one cycle at a time left
/// none. The app makes every keychain call on one thread (`seams/secure_store/worker.rs`), so the
/// tests take turns the same way.
struct Live {
    store: Arc<KeyringStore>,
    /// The device suffix of [`Live::store`]: named in a cleanup failure, and the account of an
    /// item a Linux test writes with `secret-tool`.
    suffix: String,
    /// Accounts under [`TEST_SERVICE`] to remove at the end.
    generic: Vec<String>,
    /// Remove the store's entries at the end: off for a suffix CI prepared.
    clean: bool,
    _turn: MutexGuard<'static, ()>,
}

impl Live {
    fn turn() -> MutexGuard<'static, ()> {
        static TURN: Mutex<()> = Mutex::new(());
        TURN.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A store under a device suffix of its own; its entries go when the test ends.
    fn new(tag: &str) -> Self {
        let turn = Self::turn();
        let suffix = unique(tag);
        Self {
            store: Arc::new(store(&suffix)),
            suffix,
            generic: Vec::new(),
            clean: true,
            _turn: turn,
        }
    }

    /// The store of a suffix a CI step wrote before the test ran. Left as it is.
    #[cfg(target_os = "linux")]
    fn prepared(suffix: &str) -> Self {
        let turn = Self::turn();
        Self {
            store: Arc::new(store(suffix)),
            suffix: suffix.to_owned(),
            generic: Vec::new(),
            clean: false,
            _turn: turn,
        }
    }

    /// An account under [`TEST_SERVICE`] no other test uses, removed at the end.
    fn account(&mut self) -> String {
        let account = unique("account");
        self.generic.push(account.clone());
        account
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        if !self.clean {
            return;
        }
        let report = |what: &str, error: &dyn std::fmt::Display| {
            eprintln!("live cleanup of {}: {what}: {error}", self.suffix);
        };
        if let Err(error) = self.store.clear() {
            report("the store's entries", &error);
        }
        match tempfile::tempdir() {
            Ok(dir) => {
                if let Err(error) = DeviceIdentityStore::new(self.store.clone(), dir.path())
                    .delete(SecureStoreKey::DeviceSigningKey)
                {
                    report("the device key", &error);
                }
            }
            Err(error) => report("a directory for the device key delete", &error),
        }
        for account in &self.generic {
            if let Err(error) = self.store.delete_secret(TEST_SERVICE, account) {
                report(account, &error);
            }
        }
    }
}

fn no_secret_service() -> bool {
    std::env::var("MEMRY_LIVE_NO_SECRET_SERVICE").is_ok_and(|v| v == "1")
}

/// The macOS rows write to the default keychain: they run on CI (`CI` is set) and nowhere else.
fn skip_on_a_developer_mac() -> bool {
    cfg!(target_os = "macos") && std::env::var_os("CI").is_none()
}

#[test]
fn the_five_sync_secrets_round_trip_in_the_real_keychain() {
    if no_secret_service() || skip_on_a_developer_mac() {
        return;
    }
    let live = Live::new("sync");
    let store = &live.store;
    for (n, key) in STORE_KEYS.into_iter().enumerate() {
        let n = u8::try_from(n).unwrap();
        for value in [vec![n; 32], (0..64_u8).map(|b| b ^ n).collect::<Vec<_>>()] {
            store.set(key, value.clone()).unwrap();
            assert_eq!(store.get(key).unwrap(), Some(value));
        }
    }
    store.delete(SecureStoreKey::MasterKey).unwrap();
    assert_eq!(store.get(SecureStoreKey::MasterKey).unwrap(), None);
    store.clear().unwrap();
    for key in STORE_KEYS {
        assert_eq!(store.get(key).unwrap(), None);
    }
    assert_eq!(store.health(), SecureStoreHealth::Ready);
}

#[cfg(target_os = "macos")]
mod readwise {
    use super::{Arc, GenericSecrets, KeyringStore, Live, SecureStoreError, TEST_SERVICE, store};
    use memry_desktop::readwise::token::{ReadwiseToken, token_account};
    use uuid::Uuid;
    use zeroize::Zeroizing;

    // Validate the production address, but never forward a caller-supplied address to macOS.
    struct Slot {
        ring: KeyringStore,
        service: String,
        account: String,
        dummy: String,
    }

    impl Slot {
        fn check(&self, service: &str, account: &str) {
            assert!(service == "com.memrynote.memry.readwise" && account == self.account);
        }

        fn raw(&self) -> Result<Option<Vec<u8>>, SecureStoreError> {
            self.ring.get_secret(&self.service, &self.account)
        }
    }

    impl GenericSecrets for Slot {
        fn get_secret(
            &self,
            service: &str,
            account: &str,
        ) -> Result<Option<Vec<u8>>, SecureStoreError> {
            self.check(service, account);
            self.raw()
        }

        fn set_secret(
            &self,
            service: &str,
            account: &str,
            value: &[u8],
        ) -> Result<(), SecureStoreError> {
            self.check(service, account);
            assert!(value == self.dummy.as_bytes());
            self.ring.set_secret(&self.service, &self.account, value)
        }

        fn delete_secret(&self, service: &str, account: &str) -> Result<(), SecureStoreError> {
            self.check(service, account);
            assert!(matches!(self.raw(), Ok(Some(v)) if v == self.dummy.as_bytes()));
            self.ring.delete_secret(&self.service, &self.account)
        }
    }

    // Only on failure, once, and never for a missing, unreadable or foreign value.
    struct Cleanup<'a>(&'a Slot);

    impl Drop for Cleanup<'_> {
        fn drop(&mut self) {
            let slot = self.0;
            if std::thread::panicking()
                && matches!(slot.raw(), Ok(Some(v)) if v == slot.dummy.as_bytes())
                && slot
                    .ring
                    .delete_secret(&slot.service, &slot.account)
                    .is_err()
            {
                eprintln!("Readwise CI slot cleanup failed");
            }
        }
    }

    #[test]
    #[ignore = "requires the isolated macOS CI keychain"]
    fn stored_token_is_absent_after_disconnect() {
        let _turn = Live::turn();
        for flag in ["GITHUB_ACTIONS", "LIVE_SEAMS"] {
            assert!(
                std::env::var(flag).is_ok_and(|v| v == "true"),
                "requires {flag}"
            );
        }
        let temp = std::path::PathBuf::from(std::env::var_os("RUNNER_TEMP").unwrap());
        let kc = temp.join("memry-ci.keychain-db");
        assert!(kc.is_absolute() && kc.is_file() && !kc.is_symlink());
        let expected = format!("\"{}\"", kc.to_str().unwrap());
        for query in ["default-keychain", "list-keychains"] {
            let result = std::process::Command::new("/usr/bin/security")
                .args([query, "-d", "user"])
                .output()
                .unwrap();
            assert!(result.status.success(), "{query} failed");
            assert!(
                std::str::from_utf8(&result.stdout).unwrap().trim() == expected,
                "{query} not isolated"
            );
        }
        let id = Uuid::new_v4();
        let device = format!("e2e-live-readwise-{id}");
        let vault = std::path::Path::new("/ci/readwise").join(id.to_string());
        let account = token_account(&vault, Some(&device)).unwrap();
        assert!(account.ends_with(&format!("-{device}")));
        let slot = Arc::new(Slot {
            ring: store(&device),
            service: format!("{TEST_SERVICE}.readwise.{id}"),
            account,
            dummy: format!("synthetic-{}", Uuid::new_v4()),
        });
        let token = ReadwiseToken::new(slot.clone(), &vault, Some(&device)).unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        assert!(
            matches!(slot.raw(), Ok(None)),
            "CI slot not empty or unavailable"
        );
        let _cleanup = Cleanup(&slot);
        let dummy = Zeroizing::new(slot.dummy.clone());
        assert!(runtime.block_on(token.store(dummy)).is_ok());
        assert!(matches!(token.read(), Ok(Some(value)) if value == slot.dummy));
        assert!(token.disconnect().is_ok());
        assert!(matches!(token.read(), Ok(None)));
        assert!(matches!(slot.raw(), Ok(None)));
    }
}

#[test]
fn a_generic_secret_of_forty_raw_bytes_round_trips() {
    if no_secret_service() || skip_on_a_developer_mac() {
        return;
    }
    let mut live = Live::new("generic");
    let account = live.account();
    let store = &live.store;
    let value: Vec<u8> = (0..40).map(|b| b * 5 + 1).collect();
    assert_eq!(store.get_secret(TEST_SERVICE, &account).unwrap(), None);
    store.set_secret(TEST_SERVICE, &account, &value).unwrap();
    let read = store.get_secret(TEST_SERVICE, &account).unwrap();
    store.delete_secret(TEST_SERVICE, &account).unwrap();
    assert_eq!(read, Some(value));
    assert_eq!(store.get_secret(TEST_SERVICE, &account).unwrap(), None);
}

/// Credential Manager holds a blob of at most 2560 bytes. The five real values are at most 90.
#[cfg(windows)]
#[test]
fn a_big_generic_value_is_failed_not_locked_on_windows() {
    let mut live = Live::new("blob");
    let account = live.account();
    let store = &live.store;
    let fits = vec![7_u8; 1500];
    store.set_secret(TEST_SERVICE, &account, &fits).unwrap();
    assert_eq!(
        store.get_secret(TEST_SERVICE, &account).unwrap(),
        Some(fits)
    );
    let too_big = vec![7_u8; 3000];
    let result = store.set_secret(TEST_SERVICE, &account, &too_big);
    store.delete_secret(TEST_SERVICE, &account).unwrap();
    assert!(
        matches!(result, Err(SecureStoreError::Failed { .. })),
        "a refused write is Failed, got {result:?}"
    );
}

/// `MEMRY_LIVE_NO_SECRET_SERVICE=1`: the session bus has no Secret Service and none is started.
#[test]
fn with_no_secret_service_every_call_is_locked_and_nothing_is_stored() {
    if !no_secret_service() {
        return;
    }
    let live = Live::new("none");
    let store = &live.store;
    for key in STORE_KEYS {
        assert_eq!(store.get(key), Err(SecureStoreError::Locked));
        assert_eq!(store.set(key, vec![1; 32]), Err(SecureStoreError::Locked));
    }
    assert_eq!(
        store.get_secret(TEST_SERVICE, "a"),
        Err(SecureStoreError::Locked)
    );
    assert_eq!(store.health(), SecureStoreHealth::Unavailable);
}

/// The device key a build before Step 15 kept in `<profile>/device-key` moves into the real
/// keychain, the file goes, and a restart reads the same key from the keychain.
#[test]
fn the_device_key_file_of_an_earlier_build_moves_into_the_real_keychain() {
    if no_secret_service() || skip_on_a_developer_mac() {
        return;
    }
    assert!(!keychain_absent(), "this system has a keychain");
    let live = Live::new("identity");
    let store = &live.store;
    let profile = tempfile::tempdir().unwrap();
    let key: Vec<u8> = (0..64).collect();
    std::fs::write(profile.path().join("device-key"), &key).unwrap();
    let identity = DeviceIdentityStore::new(store.clone(), profile.path());
    let moved = identity.get(SecureStoreKey::DeviceSigningKey);
    // A profile with no file reads the key from the keychain alone.
    let elsewhere = tempfile::tempdir().unwrap();
    let in_keychain = DeviceIdentityStore::new(store.clone(), elsewhere.path())
        .get(SecureStoreKey::DeviceSigningKey);
    let file_left = profile.path().join("device-key").exists();
    let deleted = identity.delete(SecureStoreKey::DeviceSigningKey);
    let after = DeviceIdentityStore::new(store.clone(), elsewhere.path())
        .get(SecureStoreKey::DeviceSigningKey);
    assert_eq!(moved.unwrap(), Some(key.clone()));
    assert_eq!(in_keychain.unwrap(), Some(key));
    assert!(!file_left);
    deleted.unwrap();
    assert!(
        matches!(after, Err(SecureStoreError::Failed { .. })),
        "{after:?}"
    );
}

/// `MEMRY_LIVE_NO_SECRET_SERVICE=1` (Linux): with no Secret Service on the bus the system has no
/// keychain, so a fresh profile's device key is minted into a 0600 file and the app can write.
#[cfg(target_os = "linux")]
#[test]
fn with_no_secret_service_the_device_key_lives_in_a_private_file() {
    use std::os::unix::fs::PermissionsExt;

    if !no_secret_service() {
        return;
    }
    assert!(keychain_absent());
    let profile = tempfile::tempdir().unwrap();
    let live = Live::new("nokeychain");
    let identity = Arc::new(DeviceIdentityStore::new(live.store.clone(), profile.path()));
    memry_core::api::auth::ensure_device_identity(identity.clone()).unwrap();
    let file = profile.path().join("device-key");
    assert_eq!(std::fs::read(&file).unwrap().len(), 64);
    assert_eq!(
        std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert!(
        identity
            .get(SecureStoreKey::DeviceSigningKey)
            .unwrap()
            .is_some()
    );
}

/// `MEMRY_LIVE_LATE_SERVICE=1` (Linux): no Secret Service at first; the test starts
/// `gnome-keyring-daemon` and the next call finds it, and the recovery listener fires.
#[cfg(target_os = "linux")]
#[test]
fn a_secret_service_that_starts_late_is_found_by_the_next_call() {
    use std::io::Write;
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{Duration, Instant};

    if std::env::var("MEMRY_LIVE_LATE_SERVICE").is_ok_and(|v| v == "1") {
        let live = Live::new("late");
        let store = &live.store;
        let fired = Arc::new(AtomicUsize::new(0));
        let counter = fired.clone();
        store.subscribe_recovered(move || {
            counter.fetch_add(1, Ordering::SeqCst);
        });
        assert_eq!(
            store.get(SecureStoreKey::MasterKey),
            Err(SecureStoreError::Locked)
        );
        assert_eq!(store.health(), SecureStoreHealth::Unavailable);

        // The daemon outlives this test on purpose: the next call must find it running.
        #[allow(clippy::zombie_processes)]
        let mut daemon = Command::new("gnome-keyring-daemon")
            .args(["--unlock", "--components=secrets"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        daemon.stdin.take().unwrap().write_all(b"ci").unwrap();

        let start = Instant::now();
        loop {
            match store.set(SecureStoreKey::MasterKey, vec![4; 32]) {
                Ok(()) => break,
                Err(SecureStoreError::Locked) if start.elapsed() < Duration::from_secs(20) => {
                    std::thread::sleep(Duration::from_millis(200));
                }
                Err(error) => panic!("the late service was not found: {error:?}"),
            }
        }
        assert_eq!(
            store.get(SecureStoreKey::MasterKey).unwrap(),
            Some(vec![4; 32])
        );
        assert_eq!(store.health(), SecureStoreHealth::Ready);
        let start = Instant::now();
        while fired.load(Ordering::SeqCst) == 0 && start.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(fired.load(Ordering::SeqCst), 1);
    }
}

/// An item the store wrote, made with libsecret's tool: the zbus store's attributes `service` and
/// `username`.
#[cfg(target_os = "linux")]
fn secret_tool_store(account: &str, text: &str) {
    use std::io::Write;
    use std::process::{Command, Stdio};

    let mut child = Command::new("secret-tool")
        .args([
            "store",
            "--label",
            "memry-live",
            "service",
            memry_desktop::seams::secure_store::SERVICE,
            "username",
            account,
        ])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(text.as_bytes())
        .unwrap();
    assert!(child.wait().unwrap().success(), "secret-tool store");
}

/// A keyring that holds the store's item but is locked in this session hides the item from every
/// search. The store must say `Locked`, never "no key" (`MEMRY_LIVE_LOCKED_KEYRING=1` with
/// `MEMRY_LIVE_LOCKED_SUFFIX`: CI writes the item, then restarts gnome-keyring without a password
/// and with no prompter to unlock it).
#[cfg(target_os = "linux")]
#[test]
fn a_locked_keyring_is_locked_never_absent() {
    if std::env::var("MEMRY_LIVE_LOCKED_KEYRING").is_ok_and(|v| v == "1") {
        let suffix = std::env::var("MEMRY_LIVE_LOCKED_SUFFIX").unwrap();
        // The check alone: a locked keyring could hide anything, so it never confirms "absent".
        let checked = memry_desktop::seams::secure_store::linux_confirm_absent();
        assert!(
            matches!(checked, Err(keyring_core::Error::NoStorageAccess(_))),
            "{checked:?}"
        );
        let live = Live::prepared(&suffix);
        let store = &live.store;
        assert_eq!(
            store.get(SecureStoreKey::MasterKey),
            Err(SecureStoreError::Locked)
        );
        assert_eq!(
            store.delete(SecureStoreKey::MasterKey),
            Err(SecureStoreError::Locked)
        );
    }
}

/// The store's item, shown by the search as locked (its collection was locked after the item was
/// written, `MEMRY_LIVE_LOCKED_ITEM=1` with `MEMRY_LIVE_LOCKED_SUFFIX`): the store asks the service
/// to unlock it, nobody can answer the prompt in this session, and get and delete are `Locked`,
/// never "absent" and never a reported delete.
#[cfg(target_os = "linux")]
#[test]
fn an_item_that_cannot_be_unlocked_is_locked_for_every_call() {
    if std::env::var("MEMRY_LIVE_LOCKED_ITEM").is_ok_and(|v| v == "1") {
        let suffix = std::env::var("MEMRY_LIVE_LOCKED_SUFFIX").unwrap();
        let live = Live::prepared(&suffix);
        let store = &live.store;
        assert_eq!(
            store.get(SecureStoreKey::MasterKey),
            Err(SecureStoreError::Locked)
        );
        assert_eq!(
            store.delete(SecureStoreKey::MasterKey),
            Err(SecureStoreError::Locked)
        );
    }
}

/// The keyring daemon restarts while the app runs (`MEMRY_LIVE_RESTART_DAEMON=1`, alone in its
/// session: it kills the daemon). The kept Secret Service session of the locked-collection check is
/// gone with it, and the next check runs again on a new connection instead of answering `Locked`.
/// The store's own session is stale too: a read of an item answers `Locked` once (never "absent"),
/// and the store built for the next call reads it.
#[cfg(target_os = "linux")]
#[test]
fn a_keyring_daemon_that_restarts_is_found_by_the_next_call() {
    use std::io::Write;
    use std::process::{Command, Stdio};

    if std::env::var("MEMRY_LIVE_RESTART_DAEMON").is_ok_and(|v| v == "1") {
        let live = Live::new("restart");
        let store = &live.store;
        // Nothing stored: the check runs and its connection is kept.
        assert_eq!(store.get(SecureStoreKey::MasterKey).unwrap(), None);
        let _ = Command::new("pkill")
            .args(["-x", "gnome-keyring-d"])
            .status();
        std::thread::sleep(std::time::Duration::from_secs(1));
        let mut daemon = Command::new("gnome-keyring-daemon")
            .args(["--unlock", "--components=secrets"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        daemon.stdin.take().unwrap().write_all(b"ci").unwrap();
        assert!(daemon.wait().unwrap().success(), "gnome-keyring-daemon");
        assert_eq!(store.get(SecureStoreKey::MasterKey).unwrap(), None);
        secret_tool_store(
            &format!("master-key-{}", live.suffix),
            "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
        );
        let first = store.get(SecureStoreKey::MasterKey);
        assert!(
            matches!(first, Ok(Some(_)) | Err(SecureStoreError::Locked)),
            "{first:?}"
        );
        assert_eq!(
            store.get(SecureStoreKey::MasterKey).unwrap(),
            Some((0..32).collect::<Vec<u8>>())
        );
    }
}

/// Verified deletes (`Op::DeleteVerified`) remove both sync secrets (`KeyringStore::delete` /
/// `clear`) and the device signing key (`DeviceIdentityStore::delete`) cleanly in the real OS
/// keychain, with fresh-store read-back verification passing on the first attempt.
#[test]
fn verified_delete_round_trips_sync_and_device_keys_in_real_keychain() {
    if no_secret_service() || skip_on_a_developer_mac() {
        return;
    }
    let live = Live::new("verified-delete");
    let store = &live.store;
    for (n, key) in STORE_KEYS.into_iter().enumerate() {
        let byte = u8::try_from(n + 1).unwrap();
        store.set(key, vec![byte; 32]).unwrap();
        assert_eq!(store.get(key).unwrap(), Some(vec![byte; 32]));
    }
    store.delete(SecureStoreKey::MasterKey).unwrap();
    assert_eq!(store.get(SecureStoreKey::MasterKey).unwrap(), None);
    store.clear().unwrap();
    for key in STORE_KEYS {
        assert_eq!(store.get(key).unwrap(), None);
    }

    let profile = tempfile::tempdir().unwrap();
    let identity = DeviceIdentityStore::new(store.clone(), profile.path());
    let key: Vec<u8> = (0..64).collect();
    identity
        .set(SecureStoreKey::DeviceSigningKey, key.clone())
        .unwrap();
    assert_eq!(
        identity.get(SecureStoreKey::DeviceSigningKey).unwrap(),
        Some(key)
    );
    assert!(profile.path().join("device-key.location").exists());
    assert!(
        profile
            .path()
            .join(memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE)
            .exists()
    );

    identity.delete(SecureStoreKey::DeviceSigningKey).unwrap();
    assert!(!profile.path().join("device-key.location").exists());
    assert!(
        !profile
            .path()
            .join(memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE)
            .exists()
    );
    assert_eq!(
        DeviceIdentityStore::new(store.clone(), profile.path())
            .get(SecureStoreKey::DeviceSigningKey)
            .unwrap(),
        None
    );
    assert_eq!(store.health(), SecureStoreHealth::Ready);
}

#[cfg(windows)]
mod windows_xproc {
    use windows::Win32::Security::Credentials::{
        CRED_TYPE_GENERIC, CREDENTIALW, CredDeleteW, CredEnumerateW, CredFree,
    };
    use windows::core::HSTRING;

    use memry_desktop::seams::secure_store::{DEADLINE, acquire_credential_manager_lock};

    use super::TEST_SERVICE;

    /// HRESULT_FROM_WIN32(ERROR_NOT_FOUND).
    const NOT_FOUND: i32 = 0x8007_0490_u32 as i32;

    pub(super) const CHILD_ENV: &str = "MEMRY_LIVE_XPROC_CHILD";
    pub(super) const READY_MARKER: &str = "MEMRY_XPROC_READY";
    pub(super) const WORKERS: usize = 5;
    pub(super) const CYCLES: usize = 100;

    pub(super) fn enumerate_prefix(prefix: &str) -> Result<Vec<String>, String> {
        let _lock = acquire_credential_manager_lock(DEADLINE)
            .map_err(|error| format!("acquire_credential_manager_lock: {error}"))?;
        let filter = format!("{TEST_SERVICE}/{prefix}*");
        let mut count = 0_u32;
        let mut creds: *mut *mut CREDENTIALW = std::ptr::null_mut();
        // SAFETY: `CredEnumerateW` fills `count` and `creds` on success; every pointer read stays
        // within `count` entries and `CredFree` releases the buffer below.
        unsafe {
            if let Err(error) = CredEnumerateW(&HSTRING::from(filter), None, &mut count, &mut creds)
            {
                return if error.code().0 == NOT_FOUND {
                    Ok(Vec::new())
                } else {
                    Err(format!("CredEnumerateW: {error}"))
                };
            }
            let mut targets = Vec::with_capacity(count as usize);
            for i in 0..count as usize {
                let cred = &**creds.add(i);
                if let Ok(target) = cred.TargetName.to_string() {
                    targets.push(target);
                }
                if !cred.CredentialBlob.is_null() {
                    std::slice::from_raw_parts_mut(
                        cred.CredentialBlob,
                        cred.CredentialBlobSize as usize,
                    )
                    .fill(0);
                }
            }
            CredFree(creds.cast());
            Ok(targets)
        }
    }

    pub(super) struct PrefixCleanup(pub(super) String);

    impl Drop for PrefixCleanup {
        fn drop(&mut self) {
            let targets = match enumerate_prefix(&self.0) {
                Ok(targets) => targets,
                Err(error) => {
                    eprintln!("live xproc cleanup enumerate {}: {error}", self.0);
                    return;
                }
            };
            let _lock = acquire_credential_manager_lock(DEADLINE);
            for target in targets {
                // SAFETY: `HSTRING` outlives the `CredDeleteW` call.
                if let Err(error) =
                    unsafe { CredDeleteW(&HSTRING::from(&target), CRED_TYPE_GENERIC, None) }
                {
                    eprintln!("live xproc cleanup delete {target}: {error}");
                }
            }
        }
    }

    pub(super) struct ChildrenGuard(pub(super) Vec<std::process::Child>);

    impl Drop for ChildrenGuard {
        fn drop(&mut self) {
            for child in &mut self.0 {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

/// Child worker spawned by [`five_concurrent_processes_leave_zero_leftovers`]; returns immediately
/// when `MEMRY_LIVE_XPROC_CHILD` is unset so normal nextest runs finish in <1 ms.
#[cfg(windows)]
#[test]
fn concurrent_processes_child_worker() {
    use std::io::{Read, Write};

    let Some(spec) = std::env::var_os(windows_xproc::CHILD_ENV) else {
        return;
    };
    let spec = spec.into_string().expect("utf-8 child spec");
    let mut parts = spec.split('|');
    let run_id = parts.next().expect("run_id");
    let worker_idx: usize = parts.next().expect("worker_idx").parse().expect("usize");
    let cycles: usize = parts.next().expect("cycles").parse().expect("usize");

    // Leading newline separates the marker from libtest's unterminated
    // `test concurrent_processes_child_worker ... ` prefix under `--test-threads=1 --nocapture`.
    println!("\n{}", windows_xproc::READY_MARKER);
    std::io::stdout().flush().expect("flush ready");

    // Block on stdin until the parent closes all pipes simultaneously so all 5 processes collide.
    let mut barrier = Vec::new();
    std::io::stdin()
        .read_to_end(&mut barrier)
        .expect("stdin barrier");

    let ring = store(&format!("{run_id}-w{worker_idx}"));
    for cycle in 0..cycles {
        let account = format!("{run_id}-p{worker_idx}-c{cycle}");
        let payload = format!("payload-{worker_idx}-{cycle}").into_bytes();
        ring.set_secret(TEST_SERVICE, &account, &payload)
            .unwrap_or_else(|e| panic!("set_secret failed for {account}: {e}"));
        assert_eq!(
            ring.get_secret(TEST_SERVICE, &account)
                .unwrap_or_else(|e| panic!("get_secret failed for {account}: {e}")),
            Some(payload),
            "read right after write missed {account}"
        );
        // Uses `Op::Delete` (mutex only, no retry loop) to prove the named mutex alone eliminates
        // the 17/500 lost deletes measured in #3716.
        ring.delete_secret(TEST_SERVICE, &account)
            .unwrap_or_else(|e| panic!("delete_secret failed for {account}: {e}"));
        assert_eq!(
            ring.get_secret(TEST_SERVICE, &account)
                .unwrap_or_else(|e| panic!("post-delete get_secret failed for {account}: {e}")),
            None,
            "leftover immediately after delete for {account}"
        );
    }
}

/// Proves the cross-process Windows named mutex (`Local\MemryNoteCredentialManager`) eliminates
/// Credential Manager's silent delete loss across 5 concurrent processes × 100 cycles (500 total
/// cycles) without retry loops masking mutex failures (#3716).
#[cfg(windows)]
#[test]
fn five_concurrent_processes_leave_zero_leftovers() {
    use std::io::{BufRead, BufReader, Read};
    use std::process::{Command, Stdio};

    let _turn = Live::turn();
    let run_id = unique("xproc");
    let prefix = format!("{run_id}-");
    // Drop order: `children` drops before `_cleanup` so any straggler exits before cleanup runs.
    let _cleanup = windows_xproc::PrefixCleanup(prefix.clone());
    let mut children = windows_xproc::ChildrenGuard(Vec::with_capacity(windows_xproc::WORKERS));
    let mut stdins = Vec::with_capacity(windows_xproc::WORKERS);
    let mut raw_stdouts = Vec::with_capacity(windows_xproc::WORKERS);
    let mut stdout_drains = Vec::with_capacity(windows_xproc::WORKERS);
    let mut stderr_drains = Vec::with_capacity(windows_xproc::WORKERS);

    let exe = std::env::current_exe().expect("test binary path");
    for idx in 0..windows_xproc::WORKERS {
        let mut child = Command::new(&exe)
            .args([
                "--exact",
                "concurrent_processes_child_worker",
                "--test-threads=1",
                "--nocapture",
            ])
            .env(
                windows_xproc::CHILD_ENV,
                format!("{run_id}|{idx}|{}", windows_xproc::CYCLES),
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap_or_else(|e| panic!("spawn child {idx}: {e}"));
        let stdin = child.stdin.take().expect("child stdin");
        let stdout = child.stdout.take().expect("child stdout");
        let stderr = child.stderr.take().expect("child stderr");
        let stderr_handle = std::thread::spawn(move || {
            let mut text = String::new();
            let mut reader = stderr;
            let _ = reader.read_to_string(&mut text);
            text
        });
        stdins.push(stdin);
        raw_stdouts.push(stdout);
        stderr_drains.push(stderr_handle);
        children.0.push(child);
    }

    for (idx, stdout) in raw_stdouts.into_iter().enumerate() {
        let mut reader = BufReader::new(stdout);
        let mut seen_ready = false;
        let mut buffered = String::new();
        loop {
            let mut line = String::new();
            let n = reader
                .read_line(&mut line)
                .unwrap_or_else(|e| panic!("read child {idx} stdout: {e}"));
            if n == 0 {
                break;
            }
            buffered.push_str(&line);
            if line.trim() == windows_xproc::READY_MARKER {
                seen_ready = true;
                break;
            }
        }
        if !seen_ready {
            let stderr = stderr_drains.remove(idx).join().unwrap_or_default();
            panic!(
                "child {idx} exited before printing {}; stdout:\n{buffered}\nstderr:\n{stderr}",
                windows_xproc::READY_MARKER
            );
        }
        stdout_drains.push(std::thread::spawn(move || {
            let _ = reader.read_to_string(&mut buffered);
            buffered
        }));
    }

    // Release all 5 child processes at the same instant.
    drop(stdins);

    let mut statuses = Vec::with_capacity(windows_xproc::WORKERS);
    for mut child in children.0.drain(..) {
        statuses.push(child.wait().expect("wait child"));
    }
    for (idx, ((status, stdout_drain), stderr_drain)) in statuses
        .into_iter()
        .zip(stdout_drains)
        .zip(stderr_drains)
        .enumerate()
    {
        let stdout = stdout_drain.join().expect("join stdout reader");
        let stderr = stderr_drain.join().expect("join stderr reader");
        assert!(
            status.success(),
            "child {idx} failed with {status}\nstdout:\n{stdout}\nstderr:\n{stderr}"
        );
    }

    // Verify from a fresh 6th process (the parent) that 0 of 500 credentials remain in Credential Manager.
    let leftovers = windows_xproc::enumerate_prefix(&prefix).expect("enumerate leftovers");
    assert!(
        leftovers.is_empty(),
        "expected 0 leftovers across {} concurrent cycles, found {}: {:?}",
        windows_xproc::WORKERS * windows_xproc::CYCLES,
        leftovers.len(),
        leftovers
    );
}
