//! Wire JSON encoding/decoding and `cryptoVersion` validation for
//! [`RecordEnvelope`], split out of [`super`] at the line ceiling.

use std::collections::BTreeMap;

use serde_json::{Map as JsonMap, Value as Json};
use sha2::{Digest as _, Sha256};

use crate::sync::clock;

use super::{CRYPTO_VERSION, EnvelopeError, RecordEnvelope, SyncOperation};

/// Why a wire `cryptoVersion` field was rejected (chapter 00 §0.2.1).
///
/// Kept distinct from other malformed-envelope errors so the pull layer holds
/// the cursor on both invalid (`< 1` or non-integer) and unsupported (`> 1`)
/// versions instead of downgrading either into a per-item corrupt skip.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum CryptoVersionError {
    /// `< 1` or not a JSON integer.
    Invalid(String),
    /// An integer strictly greater than [`CRYPTO_VERSION`].
    Unsupported(u64),
}

impl From<CryptoVersionError> for EnvelopeError {
    fn from(error: CryptoVersionError) -> Self {
        match error {
            CryptoVersionError::Invalid(what) => Self::Malformed { what },
            CryptoVersionError::Unsupported(version) => Self::UnsupportedCryptoVersion { version },
        }
    }
}

/// Validates the optional wire `cryptoVersion` field on a JSON object
/// (chapter 00 §0.2.1).
///
/// Missing reads as `1`; `1` is valid; `< 1` or non-integer is
/// [`CryptoVersionError::Invalid`]; `> 1` is
/// [`CryptoVersionError::Unsupported`]. Non-object JSON values return `Ok(())`
/// here so [`from_json`] reports them as non-object envelopes.
pub(crate) fn validate_crypto_version(value: &Json) -> Result<(), CryptoVersionError> {
    let Some(fields) = value.as_object() else {
        return Ok(());
    };
    validate_crypto_version_fields(fields)
}

fn validate_crypto_version_fields(
    fields: &JsonMap<String, Json>,
) -> Result<(), CryptoVersionError> {
    let Some(value) = fields.get("cryptoVersion") else {
        return Ok(());
    };
    if let Some(version) = value.as_u64() {
        return match version {
            CRYPTO_VERSION => Ok(()),
            0 => Err(CryptoVersionError::Invalid(
                "invalid cryptoVersion 0: must be >= 1".to_owned(),
            )),
            version => Err(CryptoVersionError::Unsupported(version)),
        };
    }
    if let Some(version) = value.as_i64() {
        return Err(CryptoVersionError::Invalid(format!(
            "invalid cryptoVersion {version}: must be >= 1"
        )));
    }
    Err(CryptoVersionError::Invalid(
        "`cryptoVersion` is not an integer".to_owned(),
    ))
}

/// The general `PushItem` shape, chapter 04 §4.6.
///
/// Absent fields are **omitted**, never `null`.
pub fn to_json(envelope: &RecordEnvelope) -> Json {
    let mut item = JsonMap::new();
    item.insert("id".to_owned(), Json::String(envelope.id.clone()));
    item.insert("type".to_owned(), Json::String(envelope.item_type.clone()));
    item.insert(
        "operation".to_owned(),
        Json::String(envelope.operation.as_str().to_owned()),
    );
    item.insert(
        "encryptedKey".to_owned(),
        Json::String(envelope.encrypted_key.clone()),
    );
    item.insert(
        "keyNonce".to_owned(),
        Json::String(envelope.key_nonce.clone()),
    );
    item.insert(
        "encryptedData".to_owned(),
        Json::String(envelope.encrypted_data.clone()),
    );
    item.insert(
        "dataNonce".to_owned(),
        Json::String(envelope.data_nonce.clone()),
    );
    item.insert(
        "signature".to_owned(),
        Json::String(envelope.signature.clone()),
    );
    item.insert(
        "signerDeviceId".to_owned(),
        Json::String(envelope.signer_device_id.clone()),
    );
    if let Some(clock) = &envelope.clock {
        let ticks: JsonMap<String, Json> = clock
            .iter()
            .map(|(device, tick)| (device.clone(), Json::from(*tick)))
            .collect();
        item.insert("clock".to_owned(), Json::Object(ticks));
    }
    if let Some(state_vector) = &envelope.state_vector {
        item.insert("stateVector".to_owned(), Json::String(state_vector.clone()));
    }
    if let Some(deleted_at) = envelope.deleted_at {
        item.insert("deletedAt".to_owned(), Json::from(deleted_at));
    }
    Json::Object(item)
}

/// The `POST /sync/push` body for one record, chapter 04 §4.6.
///
/// [`to_json`] minus `stateVector`: `RecordPushItemSchema` omits the field
/// entirely, so a conforming client MUST NOT send it on a record push even
/// though it exists on the general shape and inside the signature payload.
pub fn to_record_push_json(envelope: &RecordEnvelope) -> Json {
    let mut item = to_json(envelope);
    if let Some(fields) = item.as_object_mut() {
        fields.remove("stateVector");
    }
    item
}

/// Reads a wire envelope, chapter 00 §0.2.1 and chapter 04 §4.6, §4.9.
///
/// `cryptoVersion` is checked first, before parsing v1 fields or verifying any
/// signature: missing reads as `1`, `1` is valid, `< 1` or non-integer fails
/// with [`EnvelopeError::Malformed`], and `> 1` fails with
/// [`EnvelopeError::UnsupportedCryptoVersion`]. Other unknown envelope keys
/// (such as `signedAt`, §4.8.2) are ignored per chapter 13 §13.2.2; payload
/// keys are never relaxed the same way.
pub fn from_json(value: &Json) -> Result<RecordEnvelope, EnvelopeError> {
    let fields = value.as_object().ok_or_else(|| EnvelopeError::Malformed {
        what: "not a JSON object".to_owned(),
    })?;
    validate_crypto_version_fields(fields)?;

    // **The read envelope is not the write envelope**, and nothing said so
    // until staging answered 500 corrupt items in a row. `POST /sync/push`
    // takes the four ciphertext fields flat (§4.8); `POST /sync/pull` returns
    // them nested under `blob`. Both spellings are accepted here, flat first,
    // because the vectors pin the flat form and the wire uses the nested one.
    // Chapter 05 §5.11.1 now carries the asymmetry.
    let blob = fields.get("blob").and_then(Json::as_object);
    let text = |key: &str| -> Result<String, EnvelopeError> {
        fields
            .get(key)
            .or_else(|| blob.and_then(|blob| blob.get(key)))
            .and_then(Json::as_str)
            .map(str::to_owned)
            .ok_or_else(|| EnvelopeError::Malformed {
                what: format!("missing string field `{key}`"),
            })
    };

    let clock = match fields.get("clock") {
        None | Some(Json::Null) => None,
        Some(Json::Object(ticks)) => {
            let mut parsed = BTreeMap::new();
            for (device, tick) in ticks {
                let tick = clock::read_tick(tick).ok_or_else(|| EnvelopeError::Malformed {
                    what: format!("clock tick for `{device}` is not a safe non-negative integer"),
                })?;
                parsed.insert(device.clone(), tick);
            }
            Some(parsed)
        }
        Some(_) => {
            return Err(EnvelopeError::Malformed {
                what: "`clock` is not an object".to_owned(),
            });
        }
    };

    let deleted_at = match fields.get("deletedAt") {
        None | Some(Json::Null) => None,
        Some(number) => Some(number.as_i64().ok_or_else(|| EnvelopeError::Malformed {
            what: "`deletedAt` is not an integer".to_owned(),
        })?),
    };

    Ok(RecordEnvelope {
        id: text("id")?,
        item_type: text("type")?,
        operation: SyncOperation::from_wire(fields.get("operation").and_then(Json::as_str))?,
        encrypted_key: text("encryptedKey")?,
        key_nonce: text("keyNonce")?,
        encrypted_data: text("encryptedData")?,
        data_nonce: text("dataNonce")?,
        signature: text("signature")?,
        signer_device_id: text("signerDeviceId")?,
        clock,
        state_vector: fields
            .get("stateVector")
            .and_then(Json::as_str)
            .map(str::to_owned),
        deleted_at,
    })
}

/// The server's canonical JSON over the four blob fields, chapter 05 §5.9 A.
///
/// `JSON.stringify(payload, Object.keys(payload).sort())` with no whitespace,
/// which gives `dataNonce, encryptedData, encryptedKey, keyNonce` — a
/// **different** order from the CBOR sort in §5.9 B over the same four fields.
/// These bytes are the R2 object itself.
///
/// No client needs this today. It is implemented so a future pack or manifest
/// consumer does not have to rediscover which of the two orders it is.
pub fn canonical_blob_json(envelope: &RecordEnvelope) -> String {
    format!(
        "{{\"dataNonce\":{},\"encryptedData\":{},\"encryptedKey\":{},\"keyNonce\":{}}}",
        json_string(&envelope.data_nonce),
        json_string(&envelope.encrypted_data),
        json_string(&envelope.encrypted_key),
        json_string(&envelope.key_nonce),
    )
}

/// `contentHash`: lowercase hex SHA-256 of [`canonical_blob_json`]'s bytes
/// (chapter 05 §5.9 A).
pub fn content_hash(envelope: &RecordEnvelope) -> String {
    hex::encode(Sha256::digest(canonical_blob_json(envelope).as_bytes()))
}

fn json_string(value: &str) -> String {
    Json::String(value.to_owned()).to_string()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn minimal_v1() -> Json {
        json!({
            "id": "n1",
            "type": "note",
            "operation": "create",
            "encryptedKey": "AAAA",
            "keyNonce": "AAAA",
            "encryptedData": "AAAA",
            "dataNonce": "AAAA",
            "signature": "AAAA",
            "signerDeviceId": "device-a",
        })
    }

    #[test]
    fn missing_and_v1_crypto_version_parse_and_future_versions_fail_before_v1_fields() {
        assert!(from_json(&minimal_v1()).is_ok());

        let mut explicit_v1 = minimal_v1();
        explicit_v1["cryptoVersion"] = json!(1);
        assert!(from_json(&explicit_v1).is_ok());

        for version in [2u64, 99] {
            let mut item = minimal_v1();
            item["cryptoVersion"] = json!(version);
            assert_eq!(
                from_json(&item),
                Err(EnvelopeError::UnsupportedCryptoVersion { version })
            );
            // Even when a future v2 envelope omits v1 fields, the version
            // error still wins over missing-field Malformed.
            assert_eq!(
                from_json(&json!({ "cryptoVersion": version })),
                Err(EnvelopeError::UnsupportedCryptoVersion { version })
            );
        }
    }

    #[test]
    fn zero_negative_and_non_integer_crypto_version_fail_as_malformed() {
        for bad in [
            json!(0),
            json!(-1),
            json!(1.5),
            json!(1.0),
            json!("1"),
            json!(true),
            json!(null),
            json!({}),
            json!([]),
        ] {
            let mut item = minimal_v1();
            item["cryptoVersion"] = bad.clone();
            assert!(
                matches!(from_json(&item), Err(EnvelopeError::Malformed { .. })),
                "expected Malformed for cryptoVersion={bad}"
            );
        }
    }
}
