//! The three account-scoped reads a client makes between registering a device
//! and pulling a vault, and the record cipher built out of two of them.
//!
//! | Route                  | Chapter          | What it answers                        |
//! | ---------------------- | ---------------- | -------------------------------------- |
//! | `GET /auth/key-verifier` | 02 §2.1, §2.1.1 | `{ kdfSalt, keyVerifier }` for unlock  |
//! | `GET /auth/recovery-info` | 02 §2.7        | the same, before a device is registered |
//! | `GET /sync/vaults`       | 05 §5.1         | the vault registry                     |
//! | `GET /auth/devices`      | 01 §1.4.0       | the signer key directory               |
//!
//! They live here rather than in [`crate::protocol::auth`] or
//! [`crate::sync::pull`] because none of them belongs to the session machine or
//! to one page of the feed, and because [`AccountCipher`] needs two of them at
//! once: chapter 01 §1.4.0 resolves `signerDeviceId` through `GET /auth/devices`
//! and §1.7 opens the record with the one vault key of the account.
//!
//! **Shapes no chapter writes out are read leniently.** Chapter 02 §2.1.1
//! writes `{ kdfSalt, keyVerifier }` out in full and the reader below takes
//! exactly that. Chapter 05 §5.1 names `/sync/vaults` in its route table
//! without a body, and chapter 01 §1.4.0 names `devices[].signingPublicKey`
//! "alongside the device id" without spelling the id's key, so those two
//! readers accept the spellings the prose leaves open and report a
//! `MalformedResponse` when they find none of them, rather than silently
//! returning an empty list that reads as "this account has no vaults".

use std::collections::HashMap;

use serde_json::Value as Json;
use zeroize::Zeroizing;

use crate::api::errors::ApiError;
use crate::crypto::keys;
use crate::protocol::account_admin::read_encryption_key_state;
use crate::protocol::envelope::{self, EnvelopeError, RecordEnvelope};
use crate::protocol::http::{ApiRequest, Auth, HttpClient};
use crate::sync::pull::RecordCipher;

pub use crate::protocol::account_admin::EncryptionKeyState;

mod seal;

pub use seal::{
    AccountSealer, DeviceSigner, MAX_UPDATE_BASE64_BYTES, MAX_UPDATE_BYTES, RandomEntropy,
    SIGNING_SECRET_KEY_BYTES, SealEntropy,
};

const KEY_VERIFIER_PATH: &str = "/auth/key-verifier";
const RECOVERY_INFO_PATH: &str = "/auth/recovery-info";
const SETUP_PATH: &str = "/auth/setup";
const VAULTS_PATH: &str = "/sync/vaults";
const DEVICES_PATH: &str = "/auth/devices";

/// How the text of an unresolvable signer ends, and so how the
/// `sync_items.corrupt_reason` of its record ends
/// ([`crate::storage::repositories::sync_items::unknown_signer_rows`] reads it
/// back). Persisted: rows written by older builds end with these exact words.
pub const UNKNOWN_SIGNER: &str = " is not in the directory from GET /auth/devices";

/// `{ kdfSalt, keyVerifier }`, chapter 02 §2.1.1: both required, and the salt
/// is base64 with the standard alphabet and padding (chapter 01 §1.1).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct KeyMaterial {
    pub kdf_salt: String,
    pub key_verifier: String,
    /// Whether the account's recovery key has been explicitly confirmed.
    /// Absent from older servers or unknown wire values read as `None`.
    #[uniffi(default = None)]
    pub encryption_key_state: Option<EncryptionKeyState>,
}

/// One row of the vault registry.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct VaultSummary {
    pub id: String,
    /// Absent rather than empty when the registry row carries no name.
    ///
    /// **Never the ciphertext.** The server holds a vault's name encrypted
    /// under the vault key (`vault-name-crypto.ts`), and until this was split
    /// out the encrypted base64 was reported here as the name and drawn on
    /// screen. The sealed form travels in [`Self::encrypted_name`] instead,
    /// and [`crate::api::crypto::decrypt_vault_name`] opens it.
    pub name: Option<String>,
    /// The name as the server holds it: XChaCha20-Poly1305 under the vault
    /// key, base64, with `vault-name-v1:<vaultUuid>` as associated data.
    #[uniffi(default = None)]
    pub encrypted_name: Option<String>,
    /// The nonce `encrypted_name` was sealed with, base64.
    #[uniffi(default = None)]
    pub name_nonce: Option<String>,
    /// The icon as the server holds it, sealed like the name under
    /// `vault-icon-v1:<vaultUuid>` (chapter 04 §4.16), and opened by
    /// [`crate::api::crypto::decrypt_vault_icon`]. Absent when the icon was
    /// never set or was reset, and from servers that predate vault icons.
    #[uniffi(default = None)]
    pub encrypted_icon: Option<String>,
    /// The nonce `encrypted_icon` was sealed with, base64.
    #[uniffi(default = None)]
    pub icon_nonce: Option<String>,
    /// The last icon change the server accepted, epoch ms; absent when none.
    #[uniffi(default = None)]
    pub icon_updated_at: Option<i64>,
}

/// One row of `GET /sync/vaults` as desktop's account vault directory reads it: the summary,
/// plus the item count and creation time the switcher shows. Not part of the FFI surface.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VaultDirectoryRow {
    pub summary: VaultSummary,
    /// `itemCount`; absent reads as 0.
    pub item_count: i64,
    /// `createdAt` as the server sends it; absent or null reads as `None`.
    pub created_at: Option<i64>,
}

/// The signer key directory of chapter 01 §1.4.0.
///
/// A snapshot, not a live view: a `signerDeviceId` it cannot resolve means the
/// list is older than the device that signed, and the caller refetches.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DeviceDirectory {
    keys: HashMap<String, Vec<u8>>,
}

impl DeviceDirectory {
    pub fn signing_key(&self, device_id: &str) -> Option<&[u8]> {
        self.keys.get(device_id).map(Vec::as_slice)
    }

    pub fn device_ids(&self) -> Vec<String> {
        self.keys.keys().cloned().collect()
    }

    pub fn len(&self) -> usize {
        self.keys.len()
    }

    pub fn is_empty(&self) -> bool {
        self.keys.is_empty()
    }
}

/// The account's key material, for a client that already has a session.
///
/// Chapter 02 §2.7.1: on this route the account is known, so a verifier
/// mismatch does mean "wrong recovery phrase" — unlike `GET /auth/recovery`,
/// where a dummy answer makes a wrong email indistinguishable from one.
pub async fn key_material(http: &HttpClient) -> Result<KeyMaterial, ApiError> {
    let body: Json = http
        .send_json(ApiRequest::get(KEY_VERIFIER_PATH).auth(Auth::Session))
        .await?;
    read_key_material(&body).ok_or_else(|| ApiError::MalformedResponse {
        path: KEY_VERIFIER_PATH.to_string(),
        what: "expected { kdfSalt, keyVerifier }".to_string(),
    })
}

/// The same `{ kdfSalt, keyVerifier }` for a client that holds only a setup
/// token, chapter 02 §2.7: the read a reinstall makes before it registers,
/// with the setup token as the bearer (Electron:
/// `apps/desktop/src/main/sync/device-registration.ts:294`,
/// `ipc/auth-device-handlers.ts:446`, `sync/linking-service.ts:516`).
///
/// Both fields are required, as `RecoveryDataResponseSchema` requires them
/// (`packages/contracts/src/auth-api.ts:140`): an account with a salt and no
/// verifier answers `keyVerifier: null`, and that is a malformed response
/// rather than a verifier nothing matches. An account with no keys at all is
/// the route's `400`, which crosses unchanged.
pub async fn recovery_info(http: &HttpClient, setup_token: &str) -> Result<KeyMaterial, ApiError> {
    let body: Json = http
        .send_json(ApiRequest::get(RECOVERY_INFO_PATH).auth(Auth::Bearer(setup_token.to_string())))
        .await?;
    read_key_material(&body).ok_or_else(|| ApiError::MalformedResponse {
        path: RECOVERY_INFO_PATH.to_string(),
        what: "expected { kdfSalt, keyVerifier }".to_string(),
    })
}

/// The same read, with "this account has no keys yet" as an **answer** rather
/// than an error.
///
/// Chapter 02 §2.1.1 describes the route for an established account. An account
/// that has never completed first-device setup has no `kdfSalt` at all, and the
/// route answers `400` for that and for nothing else — a missing user is `404`
/// and an unusable token is `401`, and both still cross as errors.
///
/// A separate function rather than a changed [`key_material`], because the two
/// callers want opposite things: a device about to unlock wants the failure,
/// and a device deciding *which screen to show* wants the answer. Folding them
/// would make "this account has no keys" indistinguishable from "the request
/// failed", which is how a phone with a bad connection ends up being offered a
/// brand-new recovery phrase for an account that already has one.
pub async fn key_material_if_configured(
    http: &HttpClient,
) -> Result<Option<KeyMaterial>, ApiError> {
    match key_material(http).await {
        Ok(material) => Ok(Some(material)),
        Err(ApiError::Status { status: 400, .. }) => Ok(None),
        Err(other) => Err(other),
    }
}

/// `POST /auth/setup`: publish `{ kdfSalt, keyVerifier, confirmed: true }`.
///
/// Sending `confirmed: true` marks the key as user-confirmed and permits
/// replacing an unused legacy free key with zero cloud data. Once confirmed
/// (or once cloud data exists), the server refuses a second setup with `409`,
/// which crosses unchanged so a racing device never holds a divergent key.
pub async fn complete_setup(
    http: &HttpClient,
    kdf_salt_base64: &str,
    key_verifier: &str,
) -> Result<(), ApiError> {
    let request = serde_json::json!({
        "kdfSalt": kdf_salt_base64,
        "keyVerifier": key_verifier,
        "confirmed": true,
    });
    let _: Json = http
        .send_json(
            ApiRequest::post(SETUP_PATH)
                .auth(Auth::Session)
                .json(&request),
        )
        .await?;
    Ok(())
}

/// The vault registry. FR-021's "choose one and route to it" is this plus the
/// `X-Memry-Vault-Id` header (chapter 01 §1.7).
pub async fn vaults(http: &HttpClient) -> Result<Vec<VaultSummary>, ApiError> {
    Ok(vault_directory(http)
        .await?
        .into_iter()
        .map(|row| row.summary)
        .collect())
}

/// The same list with the counts the desktop vault switcher shows (`vault-directory.ts:42-52`).
pub async fn vault_directory(http: &HttpClient) -> Result<Vec<VaultDirectoryRow>, ApiError> {
    let body: Json = http
        .send_json(ApiRequest::get(VAULTS_PATH).auth(Auth::Session))
        .await?;
    read_vault_rows(&body).ok_or_else(|| ApiError::MalformedResponse {
        path: VAULTS_PATH.to_string(),
        what: "expected an array of vaults, or an object carrying one".to_string(),
    })
}

/// The signer key directory, chapter 01 §1.4.0. "That list is the only source."
pub async fn device_directory(http: &HttpClient) -> Result<DeviceDirectory, ApiError> {
    let body: Json = http
        .send_json(ApiRequest::get(DEVICES_PATH).auth(Auth::Session))
        .await?;
    read_directory(&body).ok_or_else(|| ApiError::MalformedResponse {
        path: DEVICES_PATH.to_string(),
        what: "expected an array of devices, or an object carrying one".to_string(),
    })
}

/// The id of the device the server lists, not revoked, under `public_key`; `None` when no live
/// device holds that key (`DeviceKeySchema`, `revokedAt` null, `sync/device-registration.ts:419-428`).
pub async fn active_device_with_key(
    http: &HttpClient,
    public_key: &[u8],
) -> Result<Option<String>, ApiError> {
    let body: Json = http
        .send_json(ApiRequest::get(DEVICES_PATH).auth(Auth::Session))
        .await?;
    let rows = rows(&body, "devices").ok_or_else(|| ApiError::MalformedResponse {
        path: DEVICES_PATH.to_string(),
        what: "expected an array of devices, or an object carrying one".to_string(),
    })?;
    let Some(row) = rows
        .iter()
        .filter(|row| row.get("revokedAt").is_none_or(Json::is_null))
        .find(|row| {
            text(row, &["signingPublicKey"])
                .and_then(|encoded| keys::base64_decode(&encoded).ok())
                .is_some_and(|key| key == public_key)
        })
    else {
        return Ok(None);
    };
    text(row, &["id", "deviceId"])
        .map(Some)
        .ok_or_else(|| ApiError::MalformedResponse {
            path: DEVICES_PATH.to_string(),
            what: "the device holding this key has no id".to_string(),
        })
}

fn read_key_material(body: &Json) -> Option<KeyMaterial> {
    Some(KeyMaterial {
        kdf_salt: body.get("kdfSalt")?.as_str()?.to_string(),
        key_verifier: body.get("keyVerifier")?.as_str()?.to_string(),
        encryption_key_state: read_encryption_key_state(body),
    })
}

/// The rows of a list response, whether the body is the array itself or an
/// object carrying it under `key`.
fn rows<'a>(body: &'a Json, key: &str) -> Option<&'a Vec<Json>> {
    body.as_array()
        .or_else(|| body.get(key).and_then(Json::as_array))
}

#[cfg(test)]
fn read_vaults(body: &Json) -> Option<Vec<VaultSummary>> {
    Some(
        read_vault_rows(body)?
            .into_iter()
            .map(|row| row.summary)
            .collect(),
    )
}

fn read_vault_rows(body: &Json) -> Option<Vec<VaultDirectoryRow>> {
    let mut vaults = Vec::new();
    for row in rows(body, "vaults")? {
        // `vaultUuid` first, because that is what the server actually sends
        // (chapter 05 §5.11.1). The other two are tolerated rather than
        // expected.
        //
        // A row whose id cannot be read is a **malformed response**, not a
        // vault that does not exist: returning `None` here propagates to
        // `ApiError::MalformedResponse`. Filtering it out instead — which this
        // function used to do — turned a field-name mismatch into "this
        // account has no vaults" against an account holding four of them, and
        // the CLI reported it as cheerfully as if it were true. It is the same
        // rule FR-032 states for a zero-row first page: an empty result on an
        // account known to hold data is a failure to report, never an empty
        // account.
        vaults.push(VaultDirectoryRow {
            summary: VaultSummary {
                id: text(row, &["vaultUuid", "vaultId", "id"])?,
                name: text(row, &["name"]),
                encrypted_name: text(row, &["encryptedName"]),
                name_nonce: text(row, &["nameNonce"]),
                encrypted_icon: text(row, &["encryptedIcon"]),
                icon_nonce: text(row, &["iconNonce"]),
                icon_updated_at: row.get("iconUpdatedAt").and_then(Json::as_i64),
            },
            item_count: row.get("itemCount").and_then(Json::as_i64).unwrap_or(0),
            created_at: row.get("createdAt").and_then(Json::as_i64),
        });
    }
    Some(vaults)
}

fn read_directory(body: &Json) -> Option<DeviceDirectory> {
    let mut keys = HashMap::new();
    for row in rows(body, "devices")? {
        let (Some(id), Some(encoded)) = (
            text(row, &["id", "deviceId"]),
            text(row, &["signingPublicKey"]),
        ) else {
            continue;
        };
        // A key that is not base64 is one unusable device, not an unusable
        // directory: the other devices' records still verify.
        if let Ok(public_key) = keys::base64_decode(&encoded) {
            keys.insert(id, public_key);
        }
    }
    Some(DeviceDirectory { keys })
}

fn text(row: &Json, names: &[&str]) -> Option<String> {
    names
        .iter()
        .find_map(|name| row.get(*name).and_then(Json::as_str))
        .map(str::to_string)
}

/// Opens pulled records with the account's vault key and this directory.
///
/// Chapter 01 §1.7: one key opens every vault on the account, so a successful
/// decrypt proves nothing about routing — the pull loop checks that separately.
pub struct AccountCipher {
    vault_key: Zeroizing<Vec<u8>>,
    directory: DeviceDirectory,
}

impl AccountCipher {
    pub fn new(vault_key: Vec<u8>, directory: DeviceDirectory) -> Self {
        Self {
            vault_key: Zeroizing::new(vault_key),
            directory,
        }
    }
}

impl RecordCipher for AccountCipher {
    fn open(&self, envelope: &RecordEnvelope) -> Result<Vec<u8>, EnvelopeError> {
        // Chapter 01 §1.4.0: a signer that cannot be resolved leaves the record
        // **unverified, not invalid**. The caller records it unapplied and
        // refetches the directory; it is never dropped and never treated as an
        // attack, because a device registered since the last fetch is the
        // ordinary case.
        let signer = self
            .directory
            .signing_key(&envelope.signer_device_id)
            .ok_or_else(|| EnvelopeError::Malformed {
                what: format!(
                    "signer device `{}`{UNKNOWN_SIGNER}",
                    envelope.signer_device_id
                ),
            })?;
        envelope::decrypt(envelope, &self.vault_key, signer)
    }

    fn signing_key(&self, device_id: &str) -> Option<Vec<u8>> {
        self.directory.signing_key(device_id).map(<[u8]>::to_vec)
    }
}

impl crate::sync::body_pull::CrdtCipher for AccountCipher {
    fn open(
        &self,
        update: &crate::sync::body_pull::PackedUpdate<'_>,
    ) -> Result<Vec<u8>, EnvelopeError> {
        // Same directory, same §1.4.0 rule as the record path: an
        // unresolvable signer is unverified, not invalid.
        let device_id = update
            .signer_device_id
            .ok_or_else(|| EnvelopeError::Malformed {
                what: format!("update for `{}` advertised no signer", update.doc_id),
            })?;
        let signer =
            self.directory
                .signing_key(device_id)
                .ok_or_else(|| EnvelopeError::Malformed {
                    what: format!("signer device `{device_id}`{UNKNOWN_SIGNER}"),
                })?;
        crate::protocol::crdt_envelope::unpack(
            update.packed,
            update.doc_id,
            &self.vault_key,
            signer,
        )
    }

    fn signer_candidates(&self) -> Vec<String> {
        self.directory.device_ids()
    }
}

#[cfg(test)]
mod tests {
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
}
