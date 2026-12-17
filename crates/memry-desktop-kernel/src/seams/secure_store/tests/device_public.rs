//! `<profile>/device-id.pub`: each time the identity store serves the device key it leaves the
//! key's public half there, so a process without the keychain (the command line) writes under
//! this device (#3552, option b'). Real keychain worker over the fake credential store, real
//! files in a temp dir.

use std::path::PathBuf;
use std::sync::Arc;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use memry_core::api::auth::LocalDevice;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};

use super::fake::{Gate, Mode, Rig, rig};
use crate::seams::secure_store::{
    Adoption, DEVICE_PUBLIC_FILE, DeviceIdentityStore, DevicePublicError, read_device_public,
};

const DSK: SecureStoreKey = SecureStoreKey::DeviceSigningKey;
const OWN: &str = "com.memrynote.memry";
const ACCOUNT: &str = "device-signing-key";

/// A 64-byte secret whose public half (the tail) differs from its secret half.
fn key(byte: u8) -> Vec<u8> {
    let mut key = vec![0xEE; 32];
    key.extend_from_slice(&[byte; 32]);
    key
}

fn published(byte: u8) -> Vec<u8> {
    format!("{}\n", STANDARD.encode([byte; 32])).into_bytes()
}

struct World {
    rig: Rig,
    dir: tempfile::TempDir,
}

fn world() -> World {
    World {
        rig: rig(),
        dir: tempfile::tempdir().unwrap(),
    }
}

impl World {
    fn store(&self) -> DeviceIdentityStore {
        DeviceIdentityStore::with_probe(&self.rig.store, self.dir.path(), || false)
    }

    fn public_file(&self) -> PathBuf {
        self.dir.path().join(DEVICE_PUBLIC_FILE)
    }

    fn public(&self) -> Option<Vec<u8>> {
        std::fs::read(self.public_file()).ok()
    }

    fn put_keychain(&self, bytes: &[u8]) {
        self.rig.fake.put(OWN, ACCOUNT, bytes);
    }

    /// Every entry of the profile directory, so a leftover temp file shows.
    fn entries(&self) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(self.dir.path())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }
}

#[test]
fn serving_the_key_leaves_its_public_half_and_never_the_secret() {
    let w = world();
    w.put_keychain(&key(1));
    assert_eq!(w.public(), None);

    assert_eq!(w.store().get(DSK).unwrap(), Some(key(1)));
    let text = w.public().expect("device-id.pub is written");
    assert_eq!(text, published(1));
    assert!(
        !String::from_utf8_lossy(&text).contains(&STANDARD.encode(key(1))),
        "the secret key never reaches the file"
    );
    assert_eq!(
        w.entries(),
        [DEVICE_PUBLIC_FILE, "device-key.location"],
        "written atomically, no temp file left"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(w.public_file())
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }
}

#[test]
fn the_file_names_the_device_the_core_writes_under() {
    let w = world();
    w.put_keychain(&key(3));
    let store = w.store();
    store.get(DSK).unwrap();
    let text = String::from_utf8(w.public().unwrap()).unwrap();
    let public = STANDARD.decode(text.trim_end()).unwrap();
    assert_eq!(
        LocalDevice::from_public_key(&public).unwrap(),
        LocalDevice::from_store(&store).unwrap()
    );
}

#[test]
fn a_cached_read_rewrites_a_missing_file() {
    let w = world();
    w.put_keychain(&key(1));
    let store = w.store();
    store.get(DSK).unwrap();
    std::fs::remove_file(w.public_file()).unwrap();

    assert_eq!(store.get(DSK).unwrap(), Some(key(1)));
    assert_eq!(w.public(), Some(published(1)));
}

#[test]
fn a_stale_file_is_rewritten_on_the_next_read() {
    let w = world();
    w.put_keychain(&key(1));
    let store = w.store();
    store.get(DSK).unwrap();
    std::fs::write(w.public_file(), published(2)).unwrap();

    store.get(DSK).unwrap();
    assert_eq!(w.public(), Some(published(1)));
}

#[test]
fn a_key_served_from_the_file_of_an_earlier_build_is_published_too() {
    let w = world();
    std::fs::write(w.dir.path().join("device-key"), key(4)).unwrap();
    w.rig
        .fake
        .set_mode(super::fake::Mode::Fail(super::no_storage));

    assert_eq!(w.store().get(DSK).unwrap(), Some(key(4)));
    assert_eq!(w.public(), Some(published(4)));
}

#[test]
fn a_profile_that_refuses_the_file_still_serves_the_key() {
    let w = world();
    w.put_keychain(&key(1));
    std::fs::create_dir(w.public_file()).unwrap();

    assert_eq!(w.store().get(DSK).unwrap(), Some(key(1)));
}

#[test]
fn no_key_leaves_no_file() {
    let w = world();
    assert_eq!(w.store().get(DSK).unwrap(), None);
    assert_eq!(w.public(), None);
}

#[test]
fn deleting_the_key_removes_its_public_half() {
    let w = world();
    w.put_keychain(&key(1));
    let store = w.store();
    store.get(DSK).unwrap();
    assert!(w.public().is_some());

    store.delete(DSK).unwrap();
    assert_eq!(w.public(), None);
}

#[test]
fn setting_a_new_key_publishes_it_before_any_read() {
    let w = world();
    w.put_keychain(&key(1));
    let store = w.store();
    store.get(DSK).unwrap();

    store.set(DSK, key(2)).unwrap();
    assert_eq!(
        w.public(),
        Some(published(2)),
        "the command line never signs as the replaced key"
    );
}

#[test]
fn adopting_electron_s_key_publishes_it_before_any_read() {
    let w = world();
    assert_eq!(w.store().adopt_electron(&key(6)), Ok(Adoption::Adopted));
    assert_eq!(w.public(), Some(published(6)));

    std::fs::remove_file(w.public_file()).unwrap();
    assert_eq!(w.store().adopt_electron(&key(6)), Ok(Adoption::AlreadyHeld));
    assert_eq!(
        w.public(),
        Some(published(6)),
        "a run that finds the key already held publishes it too"
    );
}

#[test]
fn a_read_after_a_sign_out_leaves_no_file() {
    let w = world();
    w.put_keychain(&key(1));
    let store = w.store();
    store.get(DSK).unwrap();

    store.delete(DSK).unwrap();
    assert_eq!(store.get(DSK).unwrap(), None);
    assert_eq!(w.public(), None);
}

/// A cached read beside a keychain call holding the work lock: it is served without waiting, and
/// leaves the file to the call that holds the lock, so it never writes a key that call replaces
/// or deletes.
#[test]
fn a_cached_read_beside_a_set_serves_without_waiting_and_publishes_nothing() {
    let w = world();
    w.put_keychain(&key(1));
    let store = Arc::new(w.store());
    store.get(DSK).unwrap();
    std::fs::remove_file(w.public_file()).unwrap();
    let gate = Arc::new(Gate::default());
    w.rig.fake.set_mode(Mode::Block(gate.clone()));
    let setter = {
        let store = store.clone();
        std::thread::spawn(move || store.set(DSK, key(2)))
    };
    gate.wait_entered(1);

    assert_eq!(store.get(DSK).unwrap(), Some(key(1)));
    assert_eq!(w.public(), None);
    gate.release();
    setter.join().unwrap().unwrap();
    assert_eq!(w.public(), Some(published(2)));
}

#[test]
fn the_file_reads_back_as_the_device_the_store_serves() {
    let w = world();
    w.put_keychain(&key(5));
    let store = w.store();
    store.get(DSK).unwrap();

    assert_eq!(
        read_device_public(w.dir.path()).unwrap(),
        LocalDevice::from_store(&store).unwrap()
    );
}

#[test]
fn reading_a_profile_with_no_file_is_missing_and_writes_nothing() {
    let w = world();
    assert!(matches!(
        read_device_public(w.dir.path()),
        Err(DevicePublicError::Missing)
    ));
    assert!(w.entries().is_empty(), "the reader never mints or writes");
}

#[test]
fn a_file_that_holds_no_key_is_malformed() {
    let w = world();
    for text in [
        &b"not base64!\n"[..],
        format!("{}\n", STANDARD.encode([1u8; 31])).as_bytes(),
        &[0xFF, 0xFE][..],
        b"",
        format!("{}\n", STANDARD.encode([1u8; 32]))
            .repeat(10)
            .as_bytes(),
    ] {
        std::fs::write(w.public_file(), text).unwrap();
        assert!(
            matches!(
                read_device_public(w.dir.path()),
                Err(DevicePublicError::Malformed)
            ),
            "{text:?}"
        );
    }
}
