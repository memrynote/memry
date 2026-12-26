//! Field-level vector clock merge for `pdf_highlight` (#1726, #8040).
//!
//! Uses [`crate::domain::task_merge::apply_remote_merged`] so concurrent edits
//! to disjoint fields (e.g. recoloring on iPad while adding a comment on
//! desktop) merge cleanly without clobbering each other, pending local deletes
//! survive older and concurrent updates, and unknown fields survive verbatim.

use rusqlite::Connection;

use crate::api::errors::StorageError;
use crate::domain::task_merge::{self, Carry};
use crate::domain::tasks::Inbound;
use crate::storage::nested_tx;
use crate::storage::repositories::sync_items::{self, InboundRecord};
use crate::storage::repositories::{Change, StoredPayload};

/// Fields arbitrated individually by `fieldClocks`.
pub const PDF_HIGHLIGHT_SYNCABLE_FIELDS: &[&str] = &[
    "kind",
    "color",
    "sourceKind",
    "sourceId",
    "ownerNoteId",
    "sourceHash",
    "sourceFilename",
    "page",
    "quote",
    "prefix",
    "suffix",
    "rects",
    "anchorState",
    "comment",
    "commentUpdatedAt",
    "deletedAt",
];

const KNOWN_META_FIELDS: &[&str] = &["clock", "fieldClocks", "createdAt", "modifiedAt"];

fn is_known_field(key: &str) -> bool {
    PDF_HIGHLIGHT_SYNCABLE_FIELDS.contains(&key) || KNOWN_META_FIELDS.contains(&key)
}

/// Applies one inbound `pdf_highlight` record using §6.3.1's document gate and
/// §6.3's per-field clock merge, carrying unknown forward-compatible fields
/// from remote payloads across concurrent merges.
pub fn apply_remote(
    conn: &Connection,
    record: &InboundRecord,
    now_ms: i64,
    clock_device: Option<&str>,
) -> Result<Inbound, StorageError> {
    let tx = nested_tx::begin(conn).map_err(|e| StorageError::Failed {
        what: e.to_string(),
    })?;
    let outcome = task_merge::apply_remote_merged(
        &tx,
        record,
        PDF_HIGHLIGHT_SYNCABLE_FIELDS,
        &[],
        Carry::Remote,
        now_ms,
        clock_device,
    )?;
    if matches!(outcome, Inbound::Merged { .. })
        && let Ok(remote) = StoredPayload::parse(&record.payload_json)
        && let Some(local_raw) =
            sync_items::load(&tx, &record.item_type, &record.item_id)?.and_then(|r| r.payload)
        && let Ok(local) = StoredPayload::parse(&local_raw)
    {
        let extra: Vec<(String, Change)> = remote
            .object()
            .iter()
            .filter(|(k, _)| !is_known_field(k) && !local.object().contains_key(k.as_str()))
            .map(|(k, v)| (k.clone(), Change::Set(v.clone())))
            .collect();
        if !extra.is_empty() {
            let borrowed: Vec<(&str, Change)> =
                extra.iter().map(|(k, c)| (k.as_str(), c.clone())).collect();
            sync_items::apply_local_edit_in(
                &tx,
                &record.item_type,
                &record.item_id,
                &borrowed,
                now_ms,
            )?;
        }
    }
    tx.commit().map_err(|e| StorageError::Failed {
        what: e.to_string(),
    })?;
    Ok(outcome)
}
