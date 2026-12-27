//! Fast payload reader for canvas scene replacement: deserializes every
//! top-level key (including unknown keys for FR-033) while skipping the old
//! `"scene"` string with [`IgnoredAny`], avoiding allocating and unescaping a
//! multi-megabyte JSON string that is about to be overwritten.

use rusqlite::{Connection, OptionalExtension as _, params};
use serde::de::{Deserialize, Deserializer, IgnoredAny, MapAccess, Visitor};
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::storage::repositories::schema::{Object, ProjectionError};
use crate::storage::repositories::sync_items;

use super::ITEM_TYPE;

/// Lightweight change-detection stamp for a live canvas row in `sync_items`,
/// read without fetching its `payload` blob.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordStamp {
    pub clock: Option<String>,
    pub updated_at: i64,
    pub server_cursor: Option<i64>,
    pub payload_len: i64,
}

/// Reads the live canvas's change-detection stamp without loading its payload.
pub fn record_stamp(
    conn: &Connection,
    canvas_id: &str,
) -> Result<Option<RecordStamp>, StorageError> {
    conn.prepare_cached(
        "SELECT clock, updated_at, server_cursor, COALESCE(length(payload), 0)
         FROM sync_items
         WHERE item_type = ?1 AND item_id = ?2 AND deleted_at IS NULL",
    )
    .and_then(|mut stmt| {
        stmt.query_row(params![ITEM_TYPE, canvas_id], |row| {
            Ok(RecordStamp {
                clock: row.get(0)?,
                updated_at: row.get(1)?,
                server_cursor: row.get(2)?,
                payload_len: row.get(3)?,
            })
        })
        .optional()
    })
    .map_err(failed)
}

struct ObjectWithoutScene(Object);

impl<'de> Deserialize<'de> for ObjectWithoutScene {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct MapVisitor;
        impl<'de> Visitor<'de> for MapVisitor {
            type Value = ObjectWithoutScene;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a JSON object")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut out = Object::new();
                while let Some(key) = map.next_key::<String>()? {
                    if key == "scene" {
                        let _ = map.next_value::<IgnoredAny>()?;
                        // Preserve `"scene"`'s key slot so `preserve_order` emits
                        // identical key order once the new scene replaces it.
                        out.insert(key, Value::Null);
                    } else {
                        let value = map.next_value::<Value>()?;
                        out.insert(key, value);
                    }
                }
                Ok(ObjectWithoutScene(out))
            }
        }
        deserializer.deserialize_any(MapVisitor)
    }
}

/// Loads a live canvas's stored payload object without allocating/unescaping
/// its old `"scene"` string, matching [`crate::domain::desktop_records::live`]
/// on missing, deleted, null-payload, or non-object rows.
pub(super) fn load_live_without_scene(
    tx: &Connection,
    canvas_id: &str,
) -> Result<Object, StorageError> {
    let Some(row) = sync_items::load(tx, ITEM_TYPE, canvas_id)? else {
        return Err(StorageError::NotFound {
            what: format!("no canvas {canvas_id}"),
        });
    };
    if row.deleted_at.is_some() {
        return Err(StorageError::NotFound {
            what: format!("no canvas {canvas_id}"),
        });
    }
    let Some(raw) = row.payload else {
        return Err(StorageError::Failed {
            what: format!("{ITEM_TYPE}/{canvas_id} has no payload"),
        });
    };
    parse_without_scene(&raw).map_err(|error| StorageError::Failed {
        what: format!("{ITEM_TYPE}/{canvas_id}: {error}"),
    })
}

fn parse_without_scene(raw: &str) -> Result<Object, ProjectionError> {
    match serde_json::from_str::<ObjectWithoutScene>(raw) {
        Ok(ObjectWithoutScene(obj)) => Ok(obj),
        Err(error) => {
            // Distinguish valid non-object JSON from syntax errors, matching StoredPayload::parse.
            if serde_json::from_str::<Value>(raw).is_ok() {
                Err(ProjectionError::NotAnObject)
            } else {
                Err(ProjectionError::NotJson {
                    what: error.to_string(),
                })
            }
        }
    }
}
