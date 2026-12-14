//! Group persisted failures by closed categories. Never export raw reasons or ids.
use crate::api::errors::StorageError;
use crate::protocol::{account::UNKNOWN_SIGNER, envelope::EnvelopeError};
use crate::seams::diagnostics::{CoreDiagnostic, DiagnosticItemType, UnopenedCause};
use crate::storage::repositories::projectors::failed;
use rusqlite::Connection;
use std::collections::BTreeMap;

fn item_kind(value: &str) -> DiagnosticItemType {
    match value {
        "note" => DiagnosticItemType::Note,
        "journal" => DiagnosticItemType::Journal,
        "folder_config" => DiagnosticItemType::FolderConfig,
        "custom_icon" => DiagnosticItemType::CustomIcon,
        "tag_definition" => DiagnosticItemType::TagDefinition,
        "tag_category" => DiagnosticItemType::TagCategory,
        "property_definition" => DiagnosticItemType::PropertyDefinition,
        "template" => DiagnosticItemType::Template,
        "task" => DiagnosticItemType::Task,
        "project" => DiagnosticItemType::Project,
        "task_activity" => DiagnosticItemType::TaskActivity,
        "reminder" => DiagnosticItemType::Reminder,
        "settings" => DiagnosticItemType::Settings,
        "filter" => DiagnosticItemType::Filter,
        "inbox" => DiagnosticItemType::Inbox,
        "calendar_source" => DiagnosticItemType::CalendarSource,
        "calendar_event" => DiagnosticItemType::CalendarEvent,
        "calendar_external_event" => DiagnosticItemType::CalendarExternalEvent,
        "calendar_binding" => DiagnosticItemType::CalendarBinding,
        "bookmark" => DiagnosticItemType::Bookmark,
        "canvas" => DiagnosticItemType::Canvas,
        _ => DiagnosticItemType::Other,
    }
}

impl UnopenedCause {
    pub(crate) fn body(error: EnvelopeError, signer: Option<&str>) -> Self {
        match error {
            EnvelopeError::Malformed { what } if what.ends_with(UNKNOWN_SIGNER) => {
                Self::UnknownSigner
            }
            EnvelopeError::Malformed { .. } if signer.is_none() => Self::MissingSigner,
            EnvelopeError::Malformed { .. } => Self::MalformedEnvelope,
            EnvelopeError::SignatureInvalid => Self::SignatureInvalid,
            EnvelopeError::VaultMismatch { .. } => Self::VaultMismatch,
            EnvelopeError::ItemTooLarge { .. } => Self::TooLarge,
            EnvelopeError::Crypto { .. } => Self::Decrypt,
            EnvelopeError::Compress { .. } => Self::Decompress,
            EnvelopeError::Cbor { .. } => Self::Other,
        }
    }
}

/// What `pull_decode` writes in front of an envelope that would not open.
const OPEN_FAILED: &str = "could not open the record: ";

fn cause(reason: &str) -> UnopenedCause {
    if reason.ends_with(UNKNOWN_SIGNER) {
        return UnopenedCause::UnknownSigner;
    }
    if reason.starts_with("malformed envelope:") {
        return UnopenedCause::MalformedEnvelope;
    }
    if reason.starts_with("undeclared item type") {
        return UnopenedCause::UndeclaredType;
    }
    if reason == "the decrypted payload is not UTF-8" {
        return UnopenedCause::NotUtf8;
    }
    let Some(open) = reason.strip_prefix(OPEN_FAILED) else {
        return if reason.starts_with("payload is not ") {
            UnopenedCause::InvalidJson
        } else if reason.contains(": required field `") {
            UnopenedCause::MissingField
        } else if reason.contains(": field `") {
            UnopenedCause::WrongType
        } else {
            UnopenedCause::Other
        };
    };
    if open.starts_with("record signature did not verify") {
        UnopenedCause::SignatureInvalid
    } else if open.starts_with("record was routed to vault") {
        UnopenedCause::VaultMismatch
    } else if open.starts_with("item is ") {
        UnopenedCause::TooLarge
    } else if open.starts_with("malformed record envelope:") {
        UnopenedCause::MalformedEnvelope
    } else if open.starts_with("Failed to decompress payload:") {
        UnopenedCause::Decompress
    } else if open == "invalid base64 input" {
        UnopenedCause::InvalidBase64
    } else if open == "decryption failed" {
        UnopenedCause::Decrypt
    } else {
        UnopenedCause::Other
    }
}

/// One [`CoreDiagnostic::UnopenedItems`] per (cause, item type) present, in a
/// stable order. Empty when every row opened.
pub(crate) fn inventory(conn: &Connection) -> Result<Vec<CoreDiagnostic>, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT item_type, corrupt_reason FROM sync_items
             WHERE corrupt_reason IS NOT NULL",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(failed)?;
    let mut counts = BTreeMap::new();
    for row in rows {
        let (item_type, reason) = row.map_err(failed)?;
        let key = (cause(&reason), item_kind(&item_type));
        let count = counts.entry(key).or_insert(0u32);
        *count = count.saturating_add(1);
    }
    Ok(counts
        .into_iter()
        .map(
            |((cause, item_type), count)| CoreDiagnostic::UnopenedItems {
                cause,
                item_type,
                count,
            },
        )
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_reason_the_pull_writes_has_its_cause() {
        let cases = [
            (
                "could not open the record: malformed record envelope: signer device `d1` is not in the directory from GET /auth/devices",
                UnopenedCause::UnknownSigner,
            ),
            (
                "malformed envelope: missing `id`",
                UnopenedCause::MalformedEnvelope,
            ),
            ("undeclared item type `x`", UnopenedCause::UndeclaredType),
            ("the decrypted payload is not UTF-8", UnopenedCause::NotUtf8),
            (
                "could not open the record: record signature did not verify",
                UnopenedCause::SignatureInvalid,
            ),
            (
                "could not open the record: record was routed to vault a, not b",
                UnopenedCause::VaultMismatch,
            ),
            (
                "could not open the record: item is 9 bytes, over the 8 byte ceiling",
                UnopenedCause::TooLarge,
            ),
            (
                "could not open the record: malformed record envelope: bad nonce",
                UnopenedCause::MalformedEnvelope,
            ),
            (
                "could not open the record: decryption failed",
                UnopenedCause::Decrypt,
            ),
            ("field `title` is not a string", UnopenedCause::Other),
        ];
        for (reason, expected) in cases {
            assert_eq!(cause(reason), expected, "{reason}");
        }
    }
}
