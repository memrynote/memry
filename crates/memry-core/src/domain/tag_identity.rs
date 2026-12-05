//! Chapter 13 §13.7.7: definitions whose ids fold equal are one tag. On vault open each group
//! keeps its survivor ([`tag_admin::survives`]), which takes the icon, category, views and
//! authored colour it lacks from the others, and the others are deleted and the deletes
//! synced, as Electron's `mergeDefinitions` does at every open
//! (`apps/desktop/src/main/tags/merge-definitions.ts`). Every device picks the same survivor
//! from the same rows, so devices converge on one id. A no-op once converged.

use std::collections::BTreeMap;

use rusqlite::Connection;
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::notes::{edit_in, failed, tombstone_local};
use crate::domain::tag_admin::{self, DEFINITION_TYPE, Definition};
use crate::domain::tags;
use crate::storage::nested_tx;
use crate::storage::repositories::Change;
use crate::sync::{outbox, versioned};

/// What [`merge_duplicate_definitions`] did: how many definitions it deleted, and each
/// survivor whose group would not merge, with the reason, for the caller to log. A group that
/// will not merge leaves the others to merge, and is tried at the next open.
#[derive(Debug, Default)]
pub struct Merged {
    pub deleted: usize,
    pub failed: Vec<(String, StorageError)>,
}

/// Merges every group of live definitions that are one tag.
pub fn merge_duplicate_definitions(
    conn: &Connection,
    device_id: &str,
    now_ms: i64,
) -> Result<Merged, StorageError> {
    let mut groups: BTreeMap<String, Vec<Definition>> = BTreeMap::new();
    for definition in tag_admin::live_definitions(conn)? {
        groups
            .entry(tags::tag_key(&definition.id))
            .or_default()
            .push(definition);
    }
    let mut merged = Merged::default();
    for mut rows in groups.into_values().filter(|rows| rows.len() > 1) {
        let mut at = 0;
        for index in 1..rows.len() {
            if tag_admin::survives(&rows[index], &rows[at]) {
                at = index;
            }
        }
        let survivor = rows.swap_remove(at);
        rows.sort_by(|a, b| a.id.encode_utf16().cmp(b.id.encode_utf16()));
        match merge_group(conn, &survivor.id, &rows, device_id, now_ms) {
            Ok(()) => merged.deleted += rows.len(),
            Err(error) => merged.failed.push((survivor.id, error)),
        }
    }
    Ok(merged)
}

/// Fills the survivor from `losers` in their order and deletes them, reading and writing in one
/// transaction.
fn merge_group(
    conn: &Connection,
    survivor: &str,
    losers: &[Definition],
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let payload = |id: &str| -> Result<Value, StorageError> {
        Ok(tag_admin::live_definition(&tx, id)?.unwrap_or_default())
    };
    let kept = payload(survivor)?;
    let mut fill: Vec<(&'static str, Change)> = Vec::new();
    for loser in losers {
        let loser = payload(&loser.id)?;
        for key in ["icon", "categoryId", "views"] {
            let lacks = kept.get(key).is_none_or(Value::is_null);
            if let Some(value) = loser.get(key).filter(|value| !value.is_null())
                && lacks
                && !fill.iter().any(|(filled, _)| *filled == key)
            {
                fill.push((key, Change::Set(value.clone())));
            }
        }
        if !authored(&kept)
            && authored(&loser)
            && !fill.iter().any(|(filled, _)| *filled == "color")
            && let Some(color) = loser.get("color")
        {
            fill.push(("color", Change::Set(color.clone())));
            fill.push(("colorAuthored", Change::Set(Value::Bool(true))));
        }
    }
    if !fill.is_empty() {
        edit_in(&tx, DEFINITION_TYPE, survivor, fill, device_id, now_ms)?;
        outbox::enqueue(
            &tx,
            &outbox::Change::upsert(DEFINITION_TYPE, survivor),
            now_ms,
        )?;
    }
    for loser in losers {
        tombstone_local(&tx, DEFINITION_TYPE, &loser.id, device_id, now_ms)?;
        outbox::enqueue(
            &tx,
            &outbox::Change::delete(DEFINITION_TYPE, &loser.id),
            now_ms,
        )?;
    }
    tx.commit().map_err(failed)
}

/// A colour someone picked. An absent flag is not, as Electron's column reads it
/// (`tag-definition-handler.ts:139`), so both clients fill the same colour.
fn authored(definition: &Value) -> bool {
    definition
        .get("colorAuthored")
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

/// The rank [`tag_admin::survives`] orders schemas by, as Electron's `schemaVersion`
/// (`merge-definitions.ts:16-26`, §13.7.7.1): -1 with no schema, else its version, where a
/// missing or invalid `t` reads as 0. `schema` is the payload's schema as JSON text, `None`
/// when absent or `null`.
pub(crate) fn schema_rank(schema: Option<String>) -> i64 {
    schema.map_or(-1, |schema| {
        let schema = serde_json::from_str(&schema).unwrap_or(Value::Null);
        i64::try_from(versioned::version_of(&schema)).unwrap_or(i64::MAX)
    })
}

#[cfg(test)]
#[path = "tag_identity_tests.rs"]
mod tests;
