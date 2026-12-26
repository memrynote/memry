//! `pdf_highlight`: canonical PDF highlight records (`PdfHighlightSyncPayloadSchema`,
//! `packages/contracts/src/pdf-highlights-api.ts`, migration `0060`).
//!
//! Field-merged via `fieldClocks`, like `task` and `project`. Every optional
//! field is `opt_null` so null substitutes cleanly and unknown fields written
//! by newer builds survive verbatim in `sync_items.payload`.

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;

use super::super::schema::{Field, Kind, Object, ProjectionError, read_fields};
use super::{
    ItemContext, clock_text, failed, field_clocks_text, instant, json, number_or_default, text,
    text_or_default,
};

const KINDS: &[&str] = &["text", "area"];
const COLORS: &[&str] = &["yellow", "green", "blue", "rose", "lavender"];
const SOURCE_KINDS: &[&str] = &["file_note", "attachment"];
const ANCHOR_STATES: &[&str] = &["anchored", "ambiguous", "unplaced"];

const PDF_HIGHLIGHT_FIELDS: &[Field] = &[
    Field::opt_null("kind", Kind::Enum(KINDS)),
    Field::opt_null("color", Kind::Enum(COLORS)),
    Field::opt_null("sourceKind", Kind::Enum(SOURCE_KINDS)),
    Field::opt_null("sourceId", Kind::Text),
    Field::opt_null("ownerNoteId", Kind::Text),
    Field::opt_null("sourceHash", Kind::Text),
    Field::opt_null("sourceFilename", Kind::Text),
    Field::opt_null("page", Kind::Number),
    Field::opt_null("quote", Kind::Text),
    Field::opt_null("prefix", Kind::Text),
    Field::opt_null("suffix", Kind::Text),
    Field::opt_null("rects", Kind::Array),
    Field::opt_null("anchorState", Kind::Enum(ANCHOR_STATES)),
    Field::opt_null("comment", Kind::Text),
    Field::opt_null("commentUpdatedAt", Kind::SyncTimestamp),
    Field::opt_null("deletedAt", Kind::SyncTimestamp),
    Field::opt_null("clock", Kind::Clock),
    Field::opt_null("fieldClocks", Kind::ClockMap),
    Field::opt_null("createdAt", Kind::SyncTimestamp),
    Field::opt_null("modifiedAt", Kind::SyncTimestamp),
];

pub fn read_pdf_highlight(parsed: &Object) -> Result<Object, ProjectionError> {
    read_fields("pdf_highlight", parsed, PDF_HIGHLIGHT_FIELDS)
}

pub fn project_pdf_highlight(
    conn: &Connection,
    item: ItemContext<'_>,
    view: &Object,
) -> Result<(), StorageError> {
    let page = number_or_default(view, "page", 1).max(1);
    let rects = json(view, "rects").unwrap_or_else(|| "[]".to_owned());
    conn.execute(
        "INSERT INTO pdf_highlights (
             id, kind, color, source_kind, source_id, owner_note_id,
             source_hash, source_filename, page, quote, prefix, suffix,
             rects, anchor_state, comment, comment_updated_at,
             soft_deleted_at, created_at, modified_at, clock, field_clocks,
             deleted_at, synced_at
         ) VALUES (
             ?1, ?2, ?3, ?4, ?5, ?6,
             ?7, ?8, ?9, ?10, ?11, ?12,
             ?13, ?14, ?15, ?16,
             ?17, ?18, ?19, ?20, ?21,
             ?22, ?23
         )
         ON CONFLICT(id) DO UPDATE SET
             kind = excluded.kind,
             color = excluded.color,
             source_kind = excluded.source_kind,
             source_id = excluded.source_id,
             owner_note_id = excluded.owner_note_id,
             source_hash = excluded.source_hash,
             source_filename = excluded.source_filename,
             page = excluded.page,
             quote = excluded.quote,
             prefix = excluded.prefix,
             suffix = excluded.suffix,
             rects = excluded.rects,
             anchor_state = excluded.anchor_state,
             comment = excluded.comment,
             comment_updated_at = excluded.comment_updated_at,
             soft_deleted_at = excluded.soft_deleted_at,
             created_at = COALESCE(pdf_highlights.created_at, excluded.created_at),
             modified_at = excluded.modified_at,
             clock = excluded.clock,
             field_clocks = excluded.field_clocks,
             deleted_at = excluded.deleted_at,
             synced_at = excluded.synced_at",
        params![
            item.item_id,
            text_or_default(view, "kind", "text"),
            text_or_default(view, "color", "yellow"),
            text_or_default(view, "sourceKind", "file_note"),
            text_or_default(view, "sourceId", ""),
            text(view, "ownerNoteId"),
            text(view, "sourceHash"),
            text_or_default(view, "sourceFilename", ""),
            page,
            text(view, "quote"),
            text(view, "prefix"),
            text(view, "suffix"),
            rects,
            text_or_default(view, "anchorState", "anchored"),
            text(view, "comment"),
            instant(view, "commentUpdatedAt"),
            instant(view, "deletedAt"),
            instant(view, "createdAt").unwrap_or(item.synced_at),
            instant(view, "modifiedAt").unwrap_or(item.synced_at),
            clock_text(view),
            field_clocks_text(view),
            item.deleted_at,
            item.synced_at,
        ],
    )
    .map_err(failed)?;
    Ok(())
}
