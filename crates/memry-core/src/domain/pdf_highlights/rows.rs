//! SQLite projection row mapping and payload serialization helpers for
//! `pdf_highlights` (#1726, #8040).

use std::collections::BTreeMap;

use rusqlite::{Connection, OptionalExtension as _, Row, params};
use serde_json::{Map, Value};

use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::storage::repositories::instants::to_iso8601;
use crate::sync::clock::VectorClock;

use super::types::{
    AnchorState, HighlightColor, HighlightKind, NewHighlight, NormalizedRect, PdfHighlight,
    SourceKind,
};

pub(crate) const SELECT_COLUMNS: &str = "id, kind, color, source_kind, source_id, owner_note_id,
    source_hash, source_filename, page, quote, prefix, suffix, rects, anchor_state,
    comment, comment_updated_at, soft_deleted_at, created_at, modified_at";

#[derive(Debug)]
pub(crate) struct RawRow {
    pub id: String,
    pub kind: String,
    pub color: String,
    pub source_kind: String,
    pub source_id: String,
    pub owner_note_id: Option<String>,
    pub source_hash: Option<String>,
    pub source_filename: String,
    pub page: i64,
    pub quote: Option<String>,
    pub prefix: Option<String>,
    pub suffix: Option<String>,
    pub rects: String,
    pub anchor_state: String,
    pub comment: Option<String>,
    pub comment_updated_at: Option<i64>,
    pub soft_deleted_at: Option<i64>,
    pub created_at: Option<i64>,
    pub modified_at: Option<i64>,
}

pub(crate) fn map_raw(row: &Row<'_>) -> rusqlite::Result<RawRow> {
    Ok(RawRow {
        id: row.get(0)?,
        kind: row.get(1)?,
        color: row.get(2)?,
        source_kind: row.get(3)?,
        source_id: row.get(4)?,
        owner_note_id: row.get(5)?,
        source_hash: row.get(6)?,
        source_filename: row.get(7)?,
        page: row.get(8)?,
        quote: row.get(9)?,
        prefix: row.get(10)?,
        suffix: row.get(11)?,
        rects: row.get(12)?,
        anchor_state: row.get(13)?,
        comment: row.get(14)?,
        comment_updated_at: row.get(15)?,
        soft_deleted_at: row.get(16)?,
        created_at: row.get(17)?,
        modified_at: row.get(18)?,
    })
}

pub(crate) fn load_row_raw(
    conn: &Connection,
    id: &str,
) -> Result<Option<(RawRow, Option<i64>)>, StorageError> {
    conn.query_row(
        &format!("SELECT {SELECT_COLUMNS}, deleted_at FROM pdf_highlights WHERE id = ?1"),
        params![id],
        |row| Ok((map_raw(row)?, row.get::<_, Option<i64>>(19)?)),
    )
    .optional()
    .map_err(failed)
}

pub(crate) fn row_to_highlight(raw: RawRow) -> Result<PdfHighlight, StorageError> {
    let rects: Vec<NormalizedRect> =
        serde_json::from_str(&raw.rects).map_err(|error| StorageError::Failed {
            what: format!("corrupt rects JSON for pdf_highlight `{}`: {error}", raw.id),
        })?;
    Ok(PdfHighlight {
        id: raw.id,
        kind: HighlightKind::parse(&raw.kind)?,
        color: HighlightColor::parse(&raw.color)?,
        source_kind: SourceKind::parse(&raw.source_kind)?,
        source_id: raw.source_id,
        owner_note_id: raw.owner_note_id,
        source_hash: raw.source_hash,
        source_filename: raw.source_filename,
        page: raw.page.max(1) as u32,
        quote: raw.quote,
        prefix: raw.prefix,
        suffix: raw.suffix,
        rects,
        anchor_state: AnchorState::parse(&raw.anchor_state)?,
        comment: raw.comment,
        comment_updated_at: raw.comment_updated_at,
        deleted_at: raw.soft_deleted_at,
        created_at: raw.created_at.unwrap_or(0),
        modified_at: raw.modified_at.unwrap_or(0),
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_create_payload(
    input: &NewHighlight,
    owner_note_id: Option<&str>,
    quote: Option<&str>,
    comment: Option<&str>,
    comment_updated_at: Option<i64>,
    doc_clock: &VectorClock,
    field_clocks: &BTreeMap<String, VectorClock>,
    now_ms: i64,
) -> Result<Map<String, Value>, StorageError> {
    let now_iso = iso_string(now_ms);
    let mut payload = Map::new();
    payload.insert("kind".into(), Value::String(input.kind.as_str().to_owned()));
    payload.insert(
        "color".into(),
        Value::String(input.color.as_str().to_owned()),
    );
    payload.insert(
        "sourceKind".into(),
        Value::String(input.source_kind.as_str().to_owned()),
    );
    payload.insert("sourceId".into(), Value::String(input.source_id.clone()));
    payload.insert(
        "ownerNoteId".into(),
        owner_note_id.map_or(Value::Null, |id| Value::String(id.to_owned())),
    );
    payload.insert(
        "sourceHash".into(),
        input.source_hash.clone().map_or(Value::Null, Value::String),
    );
    payload.insert(
        "sourceFilename".into(),
        Value::String(input.source_filename.clone()),
    );
    payload.insert("page".into(), Value::from(input.page));
    payload.insert(
        "quote".into(),
        quote.map_or(Value::Null, |q| Value::String(q.to_owned())),
    );
    payload.insert(
        "prefix".into(),
        input.prefix.clone().map_or(Value::Null, Value::String),
    );
    payload.insert(
        "suffix".into(),
        input.suffix.clone().map_or(Value::Null, Value::String),
    );
    payload.insert(
        "rects".into(),
        serde_json::to_value(&input.rects).map_err(|error| StorageError::Failed {
            what: error.to_string(),
        })?,
    );
    payload.insert(
        "anchorState".into(),
        Value::String(input.anchor_state.as_str().to_owned()),
    );
    payload.insert(
        "comment".into(),
        comment.map_or(Value::Null, |c| Value::String(c.to_owned())),
    );
    payload.insert(
        "commentUpdatedAt".into(),
        comment_updated_at.map_or(Value::Null, |ts| Value::String(iso_string(ts))),
    );
    payload.insert("deletedAt".into(), Value::Null);
    payload.insert("clock".into(), to_json_value(doc_clock)?);
    payload.insert("fieldClocks".into(), to_json_value(field_clocks)?);
    payload.insert("createdAt".into(), Value::String(now_iso.clone()));
    payload.insert("modifiedAt".into(), Value::String(now_iso));
    Ok(payload)
}

pub(crate) fn iso_string(millis: i64) -> String {
    to_iso8601(millis).unwrap_or_else(|| "1970-01-01T00:00:00.000Z".to_owned())
}

pub(crate) fn to_json_value<T: serde::Serialize>(value: &T) -> Result<Value, StorageError> {
    serde_json::to_value(value).map_err(|error| StorageError::Failed {
        what: format!("clock will not serialise: {error}"),
    })
}
