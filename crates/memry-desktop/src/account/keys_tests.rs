//! Unit tests for vault key error classification and recovery reason mapping.

use super::*;

const MISMATCH: &str = "Current master key does not match this vault";
const MISSING: &str = "Vault key verifier exists but master key is missing";

/// `vault-key-error.test.ts`, message for message.
#[test]
fn classifies_every_message_as_electron_does() {
    use VaultKeyErrorKind::*;
    assert_eq!(classify_vault_key_error(MISMATCH), RecoveryNeeded);
    assert_eq!(classify_vault_key_error(MISSING), RecoveryNeeded);
    assert_eq!(
        classify_vault_key_error(
            "Secret com.memry.sync/master-key exists in the secret store but could not be read this run; refusing to report it as absent"
        ),
        Transient
    );
    for unreadable in [
        "Failed to retrieve key from keychain (master-key): OS keychain did not answer within 5000ms for com.memry.sync/master-key",
        "Failed to retrieve key from keychain (refresh-token): OS keychain is unavailable until it answers an earlier request (com.memry.sync/refresh-token)",
        "Failed to retrieve key from keychain (refresh-token): OS keychain is unavailable for the rest of this run (com.memry.sync/refresh-token)",
    ] {
        assert!(is_keychain_unreadable_error(unreadable));
        assert_eq!(classify_vault_key_error(unreadable), Transient);
    }
    for readable in [MISMATCH, MISSING, "network down"] {
        assert!(!is_keychain_unreadable_error(readable));
    }
    assert_eq!(classify_vault_key_error("network down"), Other);
    assert_eq!(classify_vault_key_error("not an error object"), Other);
}

#[test]
fn maps_the_reason_for_the_renderer_event() {
    assert_eq!(
        vault_recovery_reason(MISMATCH),
        VaultRecoveryReason::VaultKeyMismatch
    );
    assert_eq!(
        vault_recovery_reason(MISSING),
        VaultRecoveryReason::MasterKeyMissing
    );
    let restorable = "Master key not found in keychain \u{2014} cannot create a local vault key while sync credentials exist";
    assert_eq!(
        classify_vault_key_error(restorable),
        VaultKeyErrorKind::RecoveryNeeded
    );
    assert_eq!(
        vault_recovery_reason(restorable),
        VaultRecoveryReason::MasterKeyMissing
    );
    assert_eq!(
        serde_json::to_value(VaultRecoveryReason::MasterKeyMissing).unwrap(),
        "master-key-missing"
    );
}
