//! The handlers of Electron's `sync_state` ledgers: `quarantinedItems`, `schemaInvalidItems` and
//! `declinedSyncRefs`, each parsed as Electron reads it into the plan ([`super::sync_state`]).

use std::collections::BTreeMap;

use memry_core::storage::import::{ImportQuarantined, ImportRefused};
use serde::Deserialize;
use serde_json::Value;

use super::sync_state::{Carried, SyncStatePlan};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct QuarantineEntry {
    item_id: String,
    item_type: String,
    signer_device_id: String,
    failed_at: i64,
    attempt_count: i64,
    last_error: String,
}

/// `QuarantineManager.loadState`: `{v, entries}`; the id-keyed v1 array is discarded. A later
/// entry of the same `(type, id)` replaces an earlier one, as the map does. Expired entries are
/// carried: the core expires them by `failed_at` as Electron's load does.
pub(super) fn quarantined_items(plan: &mut SyncStatePlan, value: &str) -> Carried {
    let entries = match serde_json::from_str::<Value>(value) {
        Ok(Value::Array(_)) => return Carried::Dropped("legacyQuarantineState"),
        Ok(Value::Object(mut state)) => match state.remove("entries") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(entries)) => entries,
            Some(_) => return Carried::Dropped("unreadableQuarantineState"),
        },
        _ => return Carried::Dropped("unreadableQuarantineState"),
    };
    let mut kept = BTreeMap::new();
    let mut unreadable: u64 = 0;
    for entry in entries {
        match serde_json::from_value::<QuarantineEntry>(entry) {
            Ok(e) => {
                kept.insert(
                    (e.item_type.clone(), e.item_id.clone()),
                    ImportQuarantined {
                        item_type: e.item_type,
                        item_id: e.item_id,
                        signer_device_id: e.signer_device_id,
                        failed_at: e.failed_at,
                        attempt_count: e.attempt_count,
                        last_error: e.last_error,
                    },
                );
            }
            Err(_) => unreadable += 1,
        }
    }
    if unreadable > 0 {
        plan.stats
            .notices
            .push(("unreadableQuarantineEntries", unreadable));
    }
    plan.state.quarantined = kept.into_values().collect();
    Carried::Written
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LedgerEntry {
    id: String,
    #[serde(rename = "type")]
    item_type: String,
    #[serde(default)]
    kind: Value,
    last_refused_by_version: String,
    /// Required, as Electron's schema requires it; the core's cooldown does not read it.
    #[serde(rename = "failedAt")]
    _failed_at: i64,
}

/// `SchemaInvalidLedger.read`: a JSON object of entries; one that does not parse is dropped, and
/// a kind it does not know reads as `payload`. The refusing version names Electron's app and the
/// kind, so the core build never matches it. `refused_at` is 0, so the core's cooldown never
/// holds an entry back: the first pull refetches every one before the first push, as
/// Electron's `retryable` does at the next pull start for entries another app version wrote.
/// A `note_body` entry is dropped: Electron's `refuse` also owes the note a body debt
/// (`note-body-feed.ts`), imported with `crdt_body_debts`, and the core refetches records only.
pub(super) fn schema_invalid_items(plan: &mut SyncStatePlan, value: &str) -> Carried {
    let Ok(Value::Object(entries)) = serde_json::from_str::<Value>(value) else {
        return Carried::Dropped("unreadableSchemaInvalidState");
    };
    let mut kept = BTreeMap::new();
    let (mut unreadable, mut note_bodies): (u64, u64) = (0, 0);
    for (_, entry) in entries {
        let Ok(e) = serde_json::from_value::<LedgerEntry>(entry) else {
            unreadable += 1;
            continue;
        };
        if e.item_type == "note_body" {
            note_bodies += 1;
            continue;
        }
        let kind = e
            .kind
            .as_str()
            .filter(|kind| ["payload", "envelope", "blob_missing", "pending_intent"].contains(kind))
            .unwrap_or("payload");
        kept.insert(
            (e.item_type.clone(), e.id.clone()),
            ImportRefused {
                item_type: e.item_type,
                item_id: e.id,
                refused_by_version: format!("electron {} {kind}", e.last_refused_by_version),
                refused_at: 0,
            },
        );
    }
    for (notice, count) in [
        ("unreadableSchemaInvalidEntries", unreadable),
        ("schemaInvalidNoteBodies", note_bodies),
    ] {
        if count > 0 {
            plan.stats.notices.push((notice, count));
        }
    }
    plan.state.refused = kept.into_values().collect();
    Carried::Written
}

/// `listDeclinedRefs` (`declined-refs.ts:31-44`): a JSON array whose `{type, id}` string entries
/// count; anything else reads as no ref. Only `calendar_source` refs carry (#3553 n34): Electron
/// declines a note, journal or project for reasons the core's apply handles its own way, so those
/// are counted and pulled again.
pub(super) fn declined_sync_refs(plan: &mut SyncStatePlan, value: &str) -> Carried {
    let Ok(Value::Array(entries)) = serde_json::from_str::<Value>(value) else {
        return Carried::Dropped("unreadableDeclinedSyncRefs");
    };
    let mut other_types: u64 = 0;
    for entry in &entries {
        let field = |name: &str| entry.get(name).and_then(Value::as_str);
        match (field("type"), field("id")) {
            (Some("calendar_source"), Some(id)) => {
                plan.state
                    .declined
                    .insert(("calendar_source".to_owned(), id.to_owned()));
            }
            (Some(_), Some(_)) => other_types += 1,
            _ => {}
        }
    }
    if other_types > 0 {
        plan.stats
            .notices
            .push(("declinedSyncRefsPulledAgain", other_types));
    }
    Carried::Written
}
