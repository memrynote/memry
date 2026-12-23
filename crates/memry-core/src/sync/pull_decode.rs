//! Per-item validation of one pulled envelope (chapter 05 §5.12, §5.14),
//! split out of [`super::pull`] to keep it under the line ceiling.
//!
//! Opening a record is an Ed25519 verify, two AEAD decrypts and an inflate. A
//! page's worth runs on the blocking pool (`PullLoop::start_items`), never on
//! the async runtime's worker threads (#5231).

use serde_json::Value as Json;

use crate::protocol::envelope::{self, CryptoVersionError, EnvelopeError, SyncOperation};
use crate::protocol::types::{ArrivingItemType, Declaration};
use crate::storage::repositories::sync_items::InboundRecord;

use super::apply::{DOCUMENT_TYPES, Pending};
use super::pull::{PullError, RecordCipher, now_ms};

/// Why one pulled item did not decode: **one** corrupt item (§5.14).
#[derive(Debug)]
pub(super) struct Undecodable {
    pub reason: String,
    /// The record's signature did not verify: the quarantine's input
    /// ([`super::hardening::quarantine`]).
    pub signature_invalid: bool,
}

impl From<String> for Undecodable {
    fn from(reason: String) -> Self {
        Self {
            reason,
            signature_invalid: false,
        }
    }
}

/// Outcome of decoding one pulled envelope.
///
/// Chapter 00 §0.2.1 separates a `cryptoVersion` rejection from per-item
/// corruption: both unsupported (`> 1`) and invalid (`< 1` or non-integer)
/// versions are hard errors that hold the cursor and never mark the item
/// corrupt or applied.
#[derive(Debug)]
pub(super) enum DecodeError {
    Corrupt(Undecodable),
    CryptoVersion(CryptoVersionError),
}

impl DecodeError {
    /// Returns the per-item corrupt detail, or escalates a `cryptoVersion`
    /// rejection into a hard [`PullError`].
    pub(super) fn into_corrupt(self) -> Result<Undecodable, PullError> {
        match self {
            Self::Corrupt(corrupt) => Ok(corrupt),
            Self::CryptoVersion(error) => Err(error.into()),
        }
    }
}

/// Per-item validation. A `cryptoVersion` violation is a hard refusal; every
/// other failure is **one** corrupt item (§5.14).
pub(super) fn decode(
    declaration: &Declaration,
    cipher: &dyn RecordCipher,
    item: &Json,
) -> Result<Pending, DecodeError> {
    envelope::validate_crypto_version(item).map_err(DecodeError::CryptoVersion)?;
    let envelope = envelope::from_json(item)
        .map_err(|error| DecodeError::Corrupt(format!("malformed envelope: {error}").into()))?;

    // §5.3.1: a type this client did not declare is recorded, not applied.
    // The record feed cannot produce it today; the rule is defensive.
    if declaration.classify(&envelope.item_type) == ArrivingItemType::Undeclared {
        return Err(DecodeError::Corrupt(
            format!("undeclared item type `{}`", envelope.item_type).into(),
        ));
    }

    // §5.14: every item opens before it applies, a delete included. The
    // server is untrusted, so a delete it could forge (no signature, a signer
    // with no key, a signature over other bytes) is one corrupt item and
    // deletes nothing, as Electron's `decryptPullBatch` refuses it
    // (`apps/desktop/src/main/sync/decrypt.ts:79`).
    let plaintext = cipher.open(&envelope).map_err(|error| match error {
        EnvelopeError::UnsupportedCryptoVersion { version } => {
            DecodeError::CryptoVersion(CryptoVersionError::Unsupported(version))
        }
        other => DecodeError::Corrupt(Undecodable {
            signature_invalid: matches!(other, EnvelopeError::SignatureInvalid),
            reason: format!("could not open the record: {other}"),
        }),
    })?;

    // §5.12: a present `deletedAt` overrides the declared operation, and
    // the body is never applied, only read for `bodyStateVector` (§5.8).
    let deleted_at = envelope
        .deleted_at
        .or_else(|| (envelope.operation == SyncOperation::Delete).then(now_ms));
    if let Some(deleted_at) = deleted_at {
        return Ok(Pending::Tombstone {
            body_state_vector: tombstone_body_state_vector(&envelope.item_type, &plaintext),
            item_type: envelope.item_type.clone(),
            item_id: envelope.id.clone(),
            deleted_at,
            server_cursor: server_cursor(item),
            clock: envelope.clock.clone(),
        });
    }

    let payload_json = String::from_utf8(plaintext).map_err(|_| {
        DecodeError::Corrupt("the decrypted payload is not UTF-8".to_owned().into())
    })?;

    Ok(Pending::Record(InboundRecord {
        item_type: envelope.item_type,
        item_id: envelope.id,
        payload_json,
        server_cursor: server_cursor(item),
        signer_device_id: Some(envelope.signer_device_id),
        updated_at: now_ms(),
        deleted_at: None,
    }))
}

/// A note or journal tombstone's `bodyStateVector` (§5.8, #3037). `None`
/// for other types and for a payload without one (an older build's delete
/// seals an empty payload): the keep rule then decides as before.
fn tombstone_body_state_vector(item_type: &str, plaintext: &[u8]) -> Option<String> {
    if !DOCUMENT_TYPES.contains(&item_type) {
        return None;
    }
    let payload: Json = serde_json::from_slice(plaintext).ok()?;
    payload
        .get("bodyStateVector")
        .and_then(Json::as_str)
        .map(str::to_owned)
}

pub(super) fn server_cursor(item: &Json) -> Option<i64> {
    item.get("serverCursor").and_then(Json::as_i64)
}
