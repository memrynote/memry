//! The inbox: captures waiting to be filed, converted, snoozed or archived
//! (spec 006, the `inbox` sync type, `InboxSyncPayloadSchema`).
//!
//! Desktop is the reference (`apps/desktop/src/main/inbox/**`,
//! `apps/desktop/src/main/sync/item-handlers/inbox-handler.ts`):
//!
//! - one payload per capture, resolved **document-level** by its `clock`, and
//!   merged key by key on apply: an absent key keeps the local value, an
//!   explicit `null` clears it, and `title`/`type` never clear
//!   ([`merge::apply_remote`]);
//! - desktop pushes its whole row serialised, so a payload may carry the local
//!   columns (`viewedAt`, `transcription`, ...) too. They are read and written
//!   here the same way, and a peer that does not model them strips them;
//! - tags are device-local (`inbox_item_tags`), never on the wire.
//!
//! Instants in this module are epoch milliseconds; the payload carries them as
//! ISO strings, as desktop writes them.

use std::borrow::Cow;
use std::collections::HashMap;
use std::fmt;

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::de::{self, Deserialize, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use serde_json::Value;

use crate::api::errors::StorageError;

use crate::storage::repositories::instants;

use super::notes::failed;

pub mod archived;
pub mod attachments;
pub mod convert;
pub mod enrich;
pub mod feedback;
pub mod filing;
pub mod ingest;
pub mod jobs;
pub mod merge;
pub mod note_folders;
pub mod panel;
pub mod queries;
pub mod review;
pub mod states;
pub mod stats;
pub mod suggest;
pub mod suggest_history;
pub mod urls;
pub mod write;

pub use queries::*;

/// The `(type, _)` half of every key this module reads and writes.
pub const ITEM_TYPE: &str = "inbox";

/// The nine capture types desktop knows (`inboxItemType`,
/// `packages/db-schema/src/schema/inbox.ts`). A type a newer build adds is
/// carried verbatim; this list only orders the filter menu.
pub const ITEM_TYPES: [&str; 9] = [
    "link", "note", "image", "voice", "video", "clip", "pdf", "social", "reminder",
];

/// Types whose capture is a file (`isBinaryType`, `filing.ts`).
pub const BINARY_TYPES: [&str; 4] = ["image", "voice", "pdf", "video"];

/// Types that can only become a note (`isNoteOnlyType`, `filing.ts`): no
/// task, event or reminder.
pub const NOTE_ONLY_TYPES: [&str; 4] = ["image", "pdf", "video", "clip"];

/// One capture, read from the `inbox_items` projection.
#[derive(Debug, Clone, PartialEq)]
pub struct InboxItem {
    pub id: String,
    pub item_type: String,
    pub title: String,
    pub content: Option<String>,
    /// The payload's `metadata`, or `None` when absent or `null`.
    pub metadata: Option<Value>,
    pub filed_at: Option<i64>,
    pub filed_to: Option<String>,
    pub filed_action: Option<String>,
    pub snoozed_until: Option<i64>,
    pub snooze_reason: Option<String>,
    pub archived_at: Option<i64>,
    pub viewed_at: Option<i64>,
    pub source_url: Option<String>,
    pub source_title: Option<String>,
    pub capture_source: Option<String>,
    /// `pending | processing | complete | failed`; `None` reads as complete.
    pub processing_status: Option<String>,
    pub transcription: Option<String>,
    pub transcription_status: Option<String>,
    /// Why the last metadata or transcription job failed, as the job wrote it.
    pub processing_error: Option<String>,
    /// Vault-relative, as the capturing device stored it. The file reaches
    /// another device only once `attachment_id` names its upload (§14.7.2).
    pub attachment_path: Option<String>,
    pub thumbnail_path: Option<String>,
    /// The §14.7 id of the uploaded bytes at `attachment_path`; `None` until
    /// the capturing device has uploaded them.
    pub attachment_id: Option<String>,
    pub created_at: i64,
    pub modified_at: Option<i64>,
    /// Device-local tags.
    pub tags: Vec<String>,
}

impl InboxItem {
    /// Not filed, not archived, not snoozed: what the inbox list shows.
    pub fn is_active(&self) -> bool {
        self.filed_at.is_none() && self.archived_at.is_none() && self.snoozed_until.is_none()
    }

    /// A number from `metadata`, for `duration` and `pageCount`.
    pub fn metadata_number(&self, key: &str) -> Option<f64> {
        self.metadata.as_ref()?.get(key)?.as_f64()
    }

    /// A string from `metadata`.
    pub fn metadata_text(&self, key: &str) -> Option<&str> {
        self.metadata.as_ref()?.get(key)?.as_str()
    }
}

/// The columns [`item_row`] reads, selected from `inbox_view` (the projection
/// plus desktop's local keys read from the verbatim payload).
pub(crate) const COLUMNS: &str = "id, type, title, content, metadata, filed_at, filed_to, \
     filed_action, snoozed_until, snooze_reason, archived_at, viewed_at_raw, source_url, \
     source_title, capture_source, processing_status, transcription, transcription_status, \
     attachment_path, thumbnail_path, created_at, modified_at, attachment_id, processing_error";

/// A payload key outside the schema, read by `json_extract`: text, or `None`
/// for anything else.
fn loose_text(value: rusqlite::types::Value) -> Option<String> {
    match value {
        rusqlite::types::Value::Text(text) => Some(text),
        _ => None,
    }
}

/// `viewedAt` as desktop writes it (an ISO string), or epoch milliseconds.
fn loose_instant(value: rusqlite::types::Value) -> Option<i64> {
    match value {
        rusqlite::types::Value::Text(text) => instants::to_epoch_ms(&text),
        rusqlite::types::Value::Integer(ms) => Some(ms),
        rusqlite::types::Value::Real(ms) => Some(ms as i64),
        _ => None,
    }
}

pub(crate) fn item_row(row: &Row<'_>) -> rusqlite::Result<InboxItem> {
    let metadata: Option<String> = row.get(4)?;
    Ok(InboxItem {
        id: row.get(0)?,
        item_type: row.get(1)?,
        title: row.get(2)?,
        content: row.get(3)?,
        metadata: metadata.and_then(|text| serde_json::from_str(&text).ok()),
        filed_at: row.get(5)?,
        filed_to: row.get(6)?,
        filed_action: row.get(7)?,
        snoozed_until: row.get(8)?,
        snooze_reason: row.get(9)?,
        archived_at: row.get(10)?,
        viewed_at: loose_instant(row.get(11)?),
        source_url: row.get(12)?,
        source_title: row.get(13)?,
        capture_source: row.get(14)?,
        processing_status: loose_text(row.get(15)?),
        transcription: loose_text(row.get(16)?),
        transcription_status: loose_text(row.get(17)?),
        attachment_path: loose_text(row.get(18)?),
        thumbnail_path: loose_text(row.get(19)?),
        created_at: row.get::<_, Option<i64>>(20)?.unwrap_or(0),
        modified_at: row.get(21)?,
        attachment_id: loose_text(row.get(22)?),
        processing_error: loose_text(row.get(23)?),
        tags: Vec::new(),
    })
}

/// Projection columns from `inbox_items` (`i`) paired with raw `sync_items.payload` (`s`)
/// so [`select_items_raw`] extracts the eight desktop-only keys in one streaming Rust JSON pass
/// instead of nine SQLite `json_valid`/`json_extract` parses per row.
pub(crate) const RAW_COLUMNS: &str = "i.id, i.type, i.title, i.content, i.metadata, i.filed_at, \
     i.filed_to, i.filed_action, i.snoozed_until, i.snooze_reason, i.archived_at, i.source_url, \
     i.source_title, i.capture_source, i.created_at, i.modified_at, s.payload";

#[derive(Default)]
struct LooseText(Option<String>);

impl<'de> Deserialize<'de> for LooseText {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = LooseText;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
                Ok(LooseText(Some(v.to_owned())))
            }
            fn visit_string<E: de::Error>(self, v: String) -> Result<Self::Value, E> {
                Ok(LooseText(Some(v)))
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(LooseText(None))
            }
            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(LooseText(None))
            }
            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(LooseText(None))
            }
            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(LooseText(None))
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(LooseText(None))
            }
            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(LooseText(None))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(LooseText(None))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(LooseText(None))
            }
        }
        deserializer.deserialize_any(V)
    }
}

#[derive(Default)]
struct LooseInstant(Option<i64>);

impl<'de> Deserialize<'de> for LooseInstant {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = LooseInstant;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("any JSON value")
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Self::Value, E> {
                Ok(LooseInstant(instants::to_epoch_ms(v)))
            }
            fn visit_i64<E: de::Error>(self, v: i64) -> Result<Self::Value, E> {
                Ok(LooseInstant(Some(v)))
            }
            fn visit_u64<E: de::Error>(self, v: u64) -> Result<Self::Value, E> {
                Ok(LooseInstant(Some(v as i64)))
            }
            fn visit_f64<E: de::Error>(self, v: f64) -> Result<Self::Value, E> {
                Ok(LooseInstant(Some(v as i64)))
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(LooseInstant(None))
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(LooseInstant(None))
            }
            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(LooseInstant(None))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(LooseInstant(None))
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
                Ok(LooseInstant(None))
            }
        }
        deserializer.deserialize_any(V)
    }
}

#[derive(Default)]
struct PayloadExtras {
    viewed_at: Option<i64>,
    processing_status: Option<String>,
    transcription: Option<String>,
    transcription_status: Option<String>,
    attachment_path: Option<String>,
    thumbnail_path: Option<String>,
    attachment_id: Option<String>,
    processing_error: Option<String>,
}

impl<'de> Deserialize<'de> for PayloadExtras {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = PayloadExtras;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a valid JSON payload")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut out = PayloadExtras::default();
                while let Some(key) = map.next_key::<Cow<'de, str>>()? {
                    match key.as_ref() {
                        "viewedAt" => out.viewed_at = map.next_value::<LooseInstant>()?.0,
                        "processingStatus" => {
                            out.processing_status = map.next_value::<LooseText>()?.0;
                        }
                        "transcription" => out.transcription = map.next_value::<LooseText>()?.0,
                        "transcriptionStatus" => {
                            out.transcription_status = map.next_value::<LooseText>()?.0;
                        }
                        "attachmentPath" => {
                            out.attachment_path = map.next_value::<LooseText>()?.0;
                        }
                        "thumbnailPath" => {
                            out.thumbnail_path = map.next_value::<LooseText>()?.0;
                        }
                        "attachmentId" => out.attachment_id = map.next_value::<LooseText>()?.0,
                        "processingError" => {
                            out.processing_error = map.next_value::<LooseText>()?.0;
                        }
                        _ => {
                            let _ = map.next_value::<IgnoredAny>()?;
                        }
                    }
                }
                Ok(out)
            }
            fn visit_bool<E: de::Error>(self, _: bool) -> Result<Self::Value, E> {
                Ok(PayloadExtras::default())
            }
            fn visit_i64<E: de::Error>(self, _: i64) -> Result<Self::Value, E> {
                Ok(PayloadExtras::default())
            }
            fn visit_u64<E: de::Error>(self, _: u64) -> Result<Self::Value, E> {
                Ok(PayloadExtras::default())
            }
            fn visit_f64<E: de::Error>(self, _: f64) -> Result<Self::Value, E> {
                Ok(PayloadExtras::default())
            }
            fn visit_str<E: de::Error>(self, _: &str) -> Result<Self::Value, E> {
                Ok(PayloadExtras::default())
            }
            fn visit_unit<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(PayloadExtras::default())
            }
            fn visit_none<E: de::Error>(self) -> Result<Self::Value, E> {
                Ok(PayloadExtras::default())
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                while seq.next_element::<IgnoredAny>()?.is_some() {}
                Ok(PayloadExtras::default())
            }
        }
        deserializer.deserialize_any(V)
    }
}

fn raw_item_row(row: &Row<'_>) -> rusqlite::Result<Option<InboxItem>> {
    let payload: Option<String> = row.get(16)?;
    let Some(payload) = payload else {
        return Ok(None);
    };
    let Ok(extras) = serde_json::from_str::<PayloadExtras>(&payload) else {
        return Ok(None);
    };
    let metadata: Option<String> = row.get(4)?;
    Ok(Some(InboxItem {
        id: row.get(0)?,
        item_type: row.get(1)?,
        title: row.get(2)?,
        content: row.get(3)?,
        metadata: metadata.and_then(|text| serde_json::from_str(&text).ok()),
        filed_at: row.get(5)?,
        filed_to: row.get(6)?,
        filed_action: row.get(7)?,
        snoozed_until: row.get(8)?,
        snooze_reason: row.get(9)?,
        archived_at: row.get(10)?,
        viewed_at: extras.viewed_at,
        source_url: row.get(11)?,
        source_title: row.get(12)?,
        capture_source: row.get(13)?,
        processing_status: extras.processing_status,
        transcription: extras.transcription,
        transcription_status: extras.transcription_status,
        attachment_path: extras.attachment_path,
        thumbnail_path: extras.thumbnail_path,
        created_at: row.get::<_, Option<i64>>(14)?.unwrap_or(0),
        modified_at: row.get(15)?,
        attachment_id: extras.attachment_id,
        processing_error: extras.processing_error,
        tags: Vec::new(),
    }))
}

/// One live capture by id, with its tags.
pub fn get(conn: &Connection, item_id: &str) -> Result<Option<InboxItem>, StorageError> {
    let item = conn
        .query_row(
            &format!(
                "SELECT {RAW_COLUMNS} FROM inbox_items i \
                 JOIN sync_items s ON s.item_type = 'inbox' AND s.item_id = i.id \
                 WHERE i.id = ?1 AND i.deleted_at IS NULL"
            ),
            params![item_id],
            raw_item_row,
        )
        .optional()
        .map_err(failed)?
        .flatten();
    item.map(|mut item| {
        item.tags = tags_of(conn, &item.id)?;
        Ok(item)
    })
    .transpose()
}

/// Runs `sql` (which selects [`COLUMNS`]) and attaches each row's tags in one
/// cached `json_each` query instead of one `tags_of` query per item.
pub(crate) fn select_items(
    conn: &Connection,
    sql: &str,
    args: &[&dyn rusqlite::ToSql],
) -> Result<Vec<InboxItem>, StorageError> {
    let mut statement = conn.prepare_cached(sql).map_err(failed)?;
    let rows = statement.query_map(args, item_row).map_err(failed)?;
    let mut items: Vec<InboxItem> = rows.collect::<Result<_, _>>().map_err(failed)?;
    attach_tags(conn, &mut items)?;
    Ok(items)
}

/// Runs `sql` (which selects [`RAW_COLUMNS`]), parses each payload's extra keys
/// in a single streaming Rust pass, and attaches tags in one cached query.
pub(crate) fn select_items_raw(
    conn: &Connection,
    sql: &str,
    args: &[&dyn rusqlite::ToSql],
) -> Result<Vec<InboxItem>, StorageError> {
    let mut statement = conn.prepare_cached(sql).map_err(failed)?;
    let rows = statement.query_map(args, raw_item_row).map_err(failed)?;
    let mut items = Vec::new();
    for row in rows {
        if let Some(item) = row.map_err(failed)? {
            items.push(item);
        }
    }
    attach_tags(conn, &mut items)?;
    Ok(items)
}

fn attach_tags(conn: &Connection, items: &mut [InboxItem]) -> Result<(), StorageError> {
    if items.is_empty() {
        return Ok(());
    }
    let ids: Vec<&str> = items.iter().map(|i| i.id.as_str()).collect();
    let ids_json = serde_json::to_string(&ids).map_err(|error| StorageError::Failed {
        what: error.to_string(),
    })?;
    let mut by_id: HashMap<String, Vec<String>> = HashMap::new();
    {
        let mut statement = conn
            .prepare_cached(
                "SELECT item_id, tag FROM inbox_item_tags \
                 WHERE item_id IN (SELECT value FROM json_each(?1)) \
                 ORDER BY item_id, created_at, tag",
            )
            .map_err(failed)?;
        let rows = statement
            .query_map(params![ids_json], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(failed)?;
        for row in rows {
            let (item_id, tag) = row.map_err(failed)?;
            by_id.entry(item_id).or_default().push(tag);
        }
    }
    for item in items {
        if let Some(tags) = by_id.remove(&item.id) {
            item.tags = tags;
        }
    }
    Ok(())
}

/// A capture's device-local tags, in the order they were added.
pub fn tags_of(conn: &Connection, item_id: &str) -> Result<Vec<String>, StorageError> {
    let mut statement = conn
        .prepare_cached(
            "SELECT tag FROM inbox_item_tags WHERE item_id = ?1 ORDER BY created_at, tag",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![item_id], |row| row.get::<_, String>(0))
        .map_err(failed)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(failed)
}

/// Every tag on a live capture with its use count, most used first
/// (`handleGetTags`). Grouped by `tag_fold` (§13.7.7), not `NOCASE`, which
/// folds ASCII only; the smallest spelling is shown.
pub fn all_tags(conn: &Connection) -> Result<Vec<(String, i64)>, StorageError> {
    let sql = if !crate::storage::tag_folds::has_owed(conn)? {
        "SELECT MIN(t.tag), count(DISTINCT t.item_id) FROM inbox_item_tags_folded t
           CROSS JOIN inbox_items i ON i.id = t.item_id AND i.deleted_at IS NULL
          GROUP BY t.tag_folded
          ORDER BY count(DISTINCT t.item_id) DESC, MIN(t.tag)"
    } else {
        "SELECT MIN(t.tag), count(DISTINCT t.item_id) FROM inbox_item_tags t
           JOIN inbox_items i ON i.id = t.item_id AND i.deleted_at IS NULL
          GROUP BY tag_fold(t.tag)
          ORDER BY count(DISTINCT t.item_id) DESC, MIN(t.tag)"
    };
    let mut statement = conn.prepare_cached(sql).map_err(failed)?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(failed)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(failed)
}
