//! Cross-platform unit tests for security-critical delete read-back verification (`Op::DeleteVerified`)
//! and platform lock error handling (#3716).

use std::sync::Arc;
use std::sync::atomic::Ordering;

use keyring_core::Error;
use memry_core::api::errors::SecureStoreError;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};

use super::fake::rig;
use super::{OWN, SECRET, no_storage};
use crate::seams::secure_store::keyring_backend::DELETE_VERIFY_ATTEMPTS;
use crate::seams::secure_store::{
    DEVICE_PUBLIC_FILE, DeviceIdentityStore, GenericSecrets, STORE_KEYS, SecureStoreHealth, account,
};

const DSK: SecureStoreKey = SecureStoreKey::DeviceSigningKey;

#[test]
fn verified_delete_reads_back_from_a_fresh_store() {
    let rig = rig();
    rig.store
        .set(SecureStoreKey::MasterKey, vec![7; 32])
        .unwrap();
    let builds_before = rig.builds.load(Ordering::SeqCst);
    let reads_before = rig.fake.reads.load(Ordering::SeqCst);
    let locks_before = rig.lock_acquisitions.load(Ordering::SeqCst);

    rig.store.delete(SecureStoreKey::MasterKey).unwrap();

    assert!(
        rig.builds.load(Ordering::SeqCst) > builds_before,
        "read-back verification must build a fresh store handle"
    );
    assert!(
        rig.fake.reads.load(Ordering::SeqCst) > reads_before,
        "read-back verification must read back from the fresh store"
    );
    assert_eq!(rig.fake.deletes.load(Ordering::SeqCst), 1);
    assert_eq!(rig.delete_retries.load(Ordering::SeqCst), 0);
    assert!(rig.lock_acquisitions.load(Ordering::SeqCst) > locks_before);
    assert_eq!(rig.fake.stored(OWN, "master-key"), None);
}

#[test]
fn verified_delete_retries_silently_dropped_deletes_and_succeeds() {
    let rig = rig();
    rig.store
        .set(SecureStoreKey::MasterKey, vec![7; 32])
        .unwrap();
    rig.fake.drop_deletes(OWN, "master-key", 2);
    let builds_before = rig.builds.load(Ordering::SeqCst);

    rig.store.delete(SecureStoreKey::MasterKey).unwrap();

    assert_eq!(rig.fake.deletes.load(Ordering::SeqCst), 3);
    assert_eq!(rig.delete_retries.load(Ordering::SeqCst), 2);
    assert_eq!(rig.fake.stored(OWN, "master-key"), None);
    // Attempt 0 reuses the cached store and builds 1 fresh verification store;
    // attempts 1 and 2 each build a delete store and a fresh verification store (+5 total).
    assert_eq!(
        rig.builds.load(Ordering::SeqCst) - builds_before,
        5,
        "every retry and read-back must use a fresh store"
    );
    assert_eq!(rig.store.health(), SecureStoreHealth::Ready);
}

#[test]
fn verified_delete_fails_visibly_when_item_persists_past_max_retries() {
    let rig = rig();
    rig.store
        .set(SecureStoreKey::MasterKey, SECRET.to_vec())
        .unwrap();
    rig.fake.drop_deletes(OWN, "master-key", usize::MAX);

    let Err(SecureStoreError::Failed { what }) = rig.store.delete(SecureStoreKey::MasterKey) else {
        panic!("a persistent leftover must fail with SecureStoreError::Failed");
    };

    assert!(what.contains("remained present"), "{what}");
    assert!(!what.contains("super-secret"), "secret leaked: {what}");
    assert_eq!(
        rig.fake.deletes.load(Ordering::SeqCst),
        DELETE_VERIFY_ATTEMPTS
    );
    assert_eq!(
        rig.delete_retries.load(Ordering::SeqCst),
        DELETE_VERIFY_ATTEMPTS - 1
    );
    assert_eq!(
        rig.store.health(),
        SecureStoreHealth::Ready,
        "a persistent leftover must not falsely latch worker health as Unavailable"
    );
    assert!(rig.fake.stored(OWN, "master-key").is_some());
}

#[test]
fn verified_delete_of_device_signing_key_bypasses_cache_and_keeps_marker_on_leftover() {
    let rig = rig();
    let dir = tempfile::tempdir().unwrap();
    let marker = dir.path().join("device-key.location");
    let pub_file = dir.path().join(DEVICE_PUBLIC_FILE);
    let identity = DeviceIdentityStore::with_probe(&rig.store, dir.path(), || false);
    let key = vec![0x42; 64];

    // Transiently dropped deletes succeed on retry, bypass the in-memory cache, and clean markers.
    identity.set(DSK, key.clone()).unwrap();
    assert_eq!(identity.get(DSK).unwrap(), Some(key.clone()));
    assert!(marker.exists());
    assert!(pub_file.exists());

    rig.fake.drop_deletes(OWN, "device-signing-key", 2);
    identity.delete(DSK).unwrap();

    assert_eq!(rig.fake.deletes.load(Ordering::SeqCst), 3);
    assert_eq!(rig.delete_retries.load(Ordering::SeqCst), 2);
    assert_eq!(rig.fake.stored(OWN, "device-signing-key"), None);
    assert!(!marker.exists());
    assert!(!pub_file.exists());
    assert_eq!(identity.get(DSK).unwrap(), None);

    // Persistent leftover fails visibly and keeps `device-key.location` so no new key is minted.
    identity.set(DSK, key.clone()).unwrap();
    assert_eq!(identity.get(DSK).unwrap(), Some(key.clone()));
    assert!(marker.exists());

    let deletes_before = rig.fake.deletes.load(Ordering::SeqCst);
    rig.fake.drop_deletes(OWN, "device-signing-key", usize::MAX);
    let Err(SecureStoreError::Failed { what }) = identity.delete(DSK) else {
        panic!("persistent device-signing-key leftover must fail");
    };

    assert!(what.contains("remained present"), "{what}");
    assert_eq!(
        rig.fake.deletes.load(Ordering::SeqCst) - deletes_before,
        DELETE_VERIFY_ATTEMPTS
    );
    assert!(
        marker.exists(),
        "device-key.location must stay while the keychain still holds the key"
    );
    assert!(rig.fake.stored(OWN, "device-signing-key").is_some());
    assert_eq!(identity.get(DSK).unwrap(), Some(key));
}

#[test]
fn verified_delete_fails_closed_if_readback_reports_locked() {
    let rig = rig();
    rig.store
        .set(SecureStoreKey::MasterKey, vec![7; 32])
        .unwrap();
    *rig.fake.fail_reads_after_a_write.lock().unwrap() = Some(no_storage);

    assert_eq!(
        rig.store.delete(SecureStoreKey::MasterKey),
        Err(SecureStoreError::Locked)
    );
    assert_eq!(rig.store.health(), SecureStoreHealth::Unavailable);
    assert_eq!(rig.delete_retries.load(Ordering::SeqCst), 0);
}

#[test]
fn verified_delete_treats_malformed_or_ambiguous_readback_as_still_present() {
    for error in [
        (|| Error::BadEncoding(SECRET.to_vec())) as fn() -> Error,
        || Error::BadDataFormat(SECRET.to_vec(), "corrupt".into()),
        || Error::Ambiguous(Vec::new()),
    ] {
        let rig = rig();
        rig.store
            .set(SecureStoreKey::MasterKey, SECRET.to_vec())
            .unwrap();
        *rig.fake.fail_reads.lock().unwrap() = Some(error);

        let Err(SecureStoreError::Failed { what }) = rig.store.delete(SecureStoreKey::MasterKey)
        else {
            panic!("malformed or ambiguous read-back must fail after retries");
        };

        assert!(what.contains("remained present"), "{what}");
        assert!(!what.contains("super-secret"), "secret leaked: {what}");
        assert_eq!(
            rig.fake.deletes.load(Ordering::SeqCst),
            DELETE_VERIFY_ATTEMPTS
        );
        assert_eq!(
            rig.delete_retries.load(Ordering::SeqCst),
            DELETE_VERIFY_ATTEMPTS - 1
        );
        assert_eq!(rig.store.health(), SecureStoreHealth::Ready);
    }
}

#[test]
fn lock_acquisition_timeout_maps_to_locked_without_latching_worker() {
    let rig = rig();
    rig.store
        .set(SecureStoreKey::MasterKey, vec![5; 32])
        .unwrap();
    *rig.lock_error.lock().unwrap() = Some(no_storage);

    assert_eq!(
        rig.store.get(SecureStoreKey::MasterKey),
        Err(SecureStoreError::Locked)
    );
    assert_eq!(
        rig.store.set(SecureStoreKey::MasterKey, vec![6; 32]),
        Err(SecureStoreError::Locked)
    );
    assert_eq!(
        rig.store.delete(SecureStoreKey::MasterKey),
        Err(SecureStoreError::Locked)
    );
    assert_eq!(rig.store.health(), SecureStoreHealth::Unavailable);

    *rig.lock_error.lock().unwrap() = None;
    assert_eq!(
        rig.store.get(SecureStoreKey::MasterKey).unwrap(),
        Some(vec![5; 32])
    );
    assert_eq!(rig.store.health(), SecureStoreHealth::Ready);
}

#[test]
fn clear_still_deletes_remaining_keys_when_one_persists() {
    let rig = rig();
    for key in STORE_KEYS {
        rig.store.set(key, vec![3; 32]).unwrap();
    }
    rig.fake.drop_deletes(OWN, "master-key", usize::MAX);

    let Err(SecureStoreError::Failed { what }) = rig.store.clear() else {
        panic!("clear must return Failed when master-key persists");
    };

    assert!(what.contains("remained present"), "{what}");
    assert!(rig.fake.stored(OWN, "master-key").is_some());
    for key in STORE_KEYS
        .into_iter()
        .filter(|key| *key != SecureStoreKey::MasterKey)
    {
        assert_eq!(
            rig.fake.stored(OWN, &account(key, None)),
            None,
            "{key:?} must still be deleted"
        );
    }
}

#[test]
fn generic_delete_secret_acquires_lock_without_verified_retry() {
    let rig = rig();
    let service = "com.memrynote.memry.test";
    rig.store.set_secret(service, "k", b"val").unwrap();
    rig.fake.drop_deletes(service, "k", usize::MAX);

    let locks_before = rig.lock_acquisitions.load(Ordering::SeqCst);
    let deletes_before = rig.fake.deletes.load(Ordering::SeqCst);
    let retries_before = rig.delete_retries.load(Ordering::SeqCst);
    let reads_before = rig.fake.reads.load(Ordering::SeqCst);

    rig.store.delete_secret(service, "k").unwrap();

    assert_eq!(
        rig.lock_acquisitions.load(Ordering::SeqCst),
        locks_before + 1
    );
    assert_eq!(rig.fake.deletes.load(Ordering::SeqCst), deletes_before + 1);
    assert_eq!(rig.delete_retries.load(Ordering::SeqCst), retries_before);
    assert_eq!(rig.fake.reads.load(Ordering::SeqCst), reads_before);
    // Still present only because `drop_deletes` simulated a dropped delete and `delete_secret`
    // intentionally stays on mutex-only `Op::Delete`.
    let store: Arc<_> = rig.store;
    assert_eq!(
        store.get_secret(service, "k").unwrap(),
        Some(b"val".to_vec())
    );
}
