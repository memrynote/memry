use super::*;
use serde_json::json;

#[test]
fn key_material_reads_the_chapter_02_shape() {
    let body = json!({ "kdfSalt": "c2FsdA==", "keyVerifier": "dmVyaWZpZXI=" });
    assert_eq!(
        read_key_material(&body),
        Some(KeyMaterial {
            kdf_salt: "c2FsdA==".to_string(),
            key_verifier: "dmVyaWZpZXI=".to_string(),
            pending_reset_id: None,
            encryption_key_state: None,
        })
    );
    for (state, expected) in [
        (
            json!("unconfigured"),
            Some(EncryptionKeyState::Unconfigured),
        ),
        (json!("configured"), Some(EncryptionKeyState::Configured)),
        (json!("unknown"), None),
    ] {
        let read = read_key_material(&json!({
            "kdfSalt": "c2FsdA==", "keyVerifier": "dmVyaWZpZXI=", "encryptionKeyState": state
        }))
        .expect("key material");
        assert_eq!(read.encryption_key_state, expected);
    }
    // Both are required, so a half-answer is not a key material.
    assert_eq!(read_key_material(&json!({ "kdfSalt": "c2FsdA==" })), None);
}

#[test]
fn the_vault_registry_is_read_as_an_array_or_as_a_wrapper() {
    let bare = json!([{ "id": "v1", "name": "Work" }, { "vaultId": "v2" }]);
    let wrapped = json!({ "vaults": [{ "id": "v1", "name": "Work" }, { "vaultId": "v2" }] });
    let expected = vec![
        VaultSummary {
            id: "v1".to_string(),
            name: Some("Work".to_string()),
            encrypted_name: None,
            name_nonce: None,
            encrypted_icon: None,
            icon_nonce: None,
            icon_updated_at: None,
        },
        VaultSummary {
            id: "v2".to_string(),
            name: None,
            encrypted_name: None,
            name_nonce: None,
            encrypted_icon: None,
            icon_nonce: None,
            icon_updated_at: None,
        },
    ];
    assert_eq!(read_vaults(&bare).as_deref(), Some(expected.as_slice()));
    assert_eq!(read_vaults(&wrapped).as_deref(), Some(expected.as_slice()));
    // A body that is neither is a malformed response, not an empty account.
    assert_eq!(read_vaults(&json!({ "ok": true })), None);
}

/// `vault-directory.ts:42-52`: the switcher's item count and creation time; absent reads as
/// 0 and `None`.
#[test]
fn the_directory_rows_carry_the_item_count_and_creation_time() {
    let body = json!({ "vaults": [
        { "vaultUuid": "v1", "itemCount": 12, "createdAt": 1000 },
        { "vaultUuid": "v2", "createdAt": null }
    ]});
    let rows = read_vault_rows(&body).expect("rows");
    assert_eq!((rows[0].item_count, rows[0].created_at), (12, Some(1000)));
    assert_eq!((rows[1].item_count, rows[1].created_at), (0, None));
}

/// Chapter 05 §5.11.1: servers that predate vault icons omit the three
/// fields, and a reader treats absent as null.
#[test]
fn the_icon_fields_are_read_and_absent_reads_as_none() {
    let body = json!({ "vaults": [
        { "vaultUuid": "v1", "encryptedIcon": "Y2lwaGVy", "iconNonce": "bm9uY2U=", "iconUpdatedAt": 1_700_000_000_000_i64 },
        { "vaultUuid": "v2", "encryptedIcon": null, "iconNonce": null, "iconUpdatedAt": null },
        { "vaultUuid": "v3" }
    ]});
    let rows = read_vaults(&body).expect("rows");
    assert_eq!(rows[0].encrypted_icon.as_deref(), Some("Y2lwaGVy"));
    assert_eq!(rows[0].icon_nonce.as_deref(), Some("bm9uY2U="));
    assert_eq!(rows[0].icon_updated_at, Some(1_700_000_000_000));
    for row in &rows[1..] {
        assert_eq!(
            (&row.encrypted_icon, &row.icon_nonce, row.icon_updated_at),
            (&None, &None, None),
            "{}",
            row.id
        );
    }
}

#[test]
fn the_directory_keeps_the_decodable_keys_and_skips_the_rest() {
    let body = json!({
        "devices": [
            { "id": "device-a", "signingPublicKey": "AAEC" },
            { "deviceId": "device-b", "signingPublicKey": "not base64!" },
            { "id": "device-c" },
        ]
    });
    let directory = read_directory(&body).expect("a directory");
    assert_eq!(
        directory.signing_key("device-a"),
        Some([0, 1, 2].as_slice())
    );
    assert_eq!(directory.signing_key("device-b"), None);
    assert_eq!(directory.len(), 1);
}

#[test]
fn an_unresolvable_signer_is_reported_as_such_and_never_as_a_bad_signature() {
    let cipher = AccountCipher::new(vec![0u8; 32], DeviceDirectory::default());
    let envelope = RecordEnvelope {
        id: "note-1".to_string(),
        item_type: "note".to_string(),
        operation: envelope::SyncOperation::Update,
        encrypted_key: String::new(),
        key_nonce: String::new(),
        encrypted_data: String::new(),
        data_nonce: String::new(),
        signature: String::new(),
        signer_device_id: "device-z".to_string(),
        clock: None,
        state_vector: None,
        deleted_at: None,
    };
    match cipher.open(&envelope) {
        Err(EnvelopeError::Malformed { what }) => {
            assert!(what.contains("device-z"));
            assert!(what.ends_with(UNKNOWN_SIGNER));
        }
        other => panic!("expected an unresolved signer, got {other:?}"),
    }
}
