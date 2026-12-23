//! Group persisted failures by closed categories. Never export raw reasons or ids.
use crate::api::errors::StorageError;
use crate::protocol::{account::UNKNOWN_SIGNER, envelope::EnvelopeError};
use crate::seams::diagnostics::{CoreDiagnostic, DiagnosticItemType, UnopenedCause};
use crate::storage::{Db, repositories::projectors::failed};
use crate::sync::body_pull::BodyPullReport;
use crate::sync::diagnostics::RunDiagnostics;
use rusqlite::Connection;
use std::collections::BTreeMap;
use std::sync::Arc;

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
            EnvelopeError::UnsupportedCryptoVersion { .. } | EnvelopeError::Cbor { .. } => {
                Self::Other
            }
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

pub(super) fn report(db: &Db, diagnostics: &Arc<RunDiagnostics>, bodies: &BodyPullReport) {
    if !diagnostics.has_sink() {
        return;
    }
    // Read the same open vault, never reopen by path or retain the sync session.
    // Reader checkout and aggregation must not hold the pass gate. The query
    // samples metadata when a reader is available, not at first-sync completion;
    // a later pass may have changed the inventory. Body counts are from this run.
    let db = db.clone();
    let sink = Arc::clone(diagnostics);
    tokio::spawn(async move {
        let result = db.read(inventory).await;
        drop(db);
        match result {
            Ok(events) => {
                for event in events {
                    sink.emit(event);
                }
            }
            Err(_) => sink.emit(CoreDiagnostic::UnopenedInventoryFailed),
        }
    });
    for (&(item_type, cause), &count) in &bodies.causes {
        diagnostics.emit(CoreDiagnostic::UnopenedItems {
            item_type,
            cause,
            count,
        });
    }
}

/// One [`CoreDiagnostic::UnopenedItems`] per (cause, item type) present, in a
/// stable order. Empty when every row opened.
fn inventory(conn: &Connection) -> Result<Vec<CoreDiagnostic>, StorageError> {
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
