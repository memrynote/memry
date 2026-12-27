//! Full-text search (`fts_pdf_highlights`) and `used_in` backlink tracking
//! (`pdf_highlight_refs`) for canonical PDF highlights (#1726, #8040).
//!
//! Both tables live in `index.db` (migration `0017`) and are rebuildable from
//! `data.db`. All reads respect [`ExcludedPaths`]: excluded sources never leak
//! titles, quotes, or comments into search or `used_in` results.

use std::collections::BTreeSet;

use rusqlite::{Connection, OptionalExtension as _, params};
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::api::excluded_paths::ExcludedPaths;
use crate::crdt::blocks::Block;
use crate::domain::note_files;
use crate::domain::pdf_highlights::{
    HighlightColor, HighlightKind, ITEM_TYPE, PdfSourcePrivacy, SourceKind,
    extract_highlight_ids_from_text, parse_highlight_uri, resolve_source_privacy,
};
use crate::storage::nested_tx;

use super::failed;
use super::maintenance::{meta_number, meta_raw, meta_set};
use super::pdf_highlights_canvas;
use super::query;
use super::watermarks::{CandidateSet, PDF_HIGHLIGHTS_TIE_KEY, pdf_highlight_candidates_since};

pub use super::pdf_highlights_canvas::{
    CANVAS_HIGHLIGHT_REFS_WATERMARK_KEY, extract_canvas_highlight_ids_from_elements,
    index_canvas_scene, replace_canvas_refs_if_changed,
};

/// `index_meta` key: the `fts_pdf_highlights` watermark.
pub const PDF_HIGHLIGHTS_WATERMARK_KEY: &str = "watermark.fts_pdf_highlights";
/// Ranking expression for `fts_pdf_highlights`: quote > comment > source title.
pub const PDF_HIGHLIGHTS_RANK: &str = "bm25(fts_pdf_highlights, 0.0, 2.0, 1.5, 1.0)";

#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct PdfHighlightSearchHit {
    pub id: String,
    pub source_kind: SourceKind,
    pub source_id: String,
    pub owner_note_id: Option<String>,
    pub source_filename: String,
    pub page: u32,
    pub kind: HighlightKind,
    pub color: HighlightColor,
    pub quote: Option<String>,
    pub comment: Option<String>,
    pub score: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct PdfHighlightNoteRef {
    pub note_id: String,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct PdfHighlightCanvasRef {
    pub canvas_id: String,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, uniffi::Record)]
pub struct PdfHighlightUsage {
    pub notes: Vec<PdfHighlightNoteRef>,
    pub canvases: Vec<PdfHighlightCanvasRef>,
    pub total_count: u32,
    pub redacted: bool,
}

/// Brings `fts_pdf_highlights` and canvas highlight refs up to date with `data.db`.
pub(crate) fn reindex(
    data: &Connection,
    index: &Connection,
    full: bool,
) -> Result<(), StorageError> {
    reindex_preplanned(data, index, full, None, None)
}

/// Brings `fts_pdf_highlights` and canvas highlight refs up to date using preplanned
/// incremental candidates when available.
pub(super) fn reindex_preplanned(
    data: &Connection,
    index: &Connection,
    full: bool,
    preplanned_highlights: Option<&CandidateSet>,
    preplanned_canvases: Option<&CandidateSet>,
) -> Result<(), StorageError> {
    let existing = meta_number(index, PDF_HIGHLIGHTS_WATERMARK_KEY)?;
    let (from, emptied) = match existing {
        Some(from) if !full => (from, false),
        _ => {
            index
                .execute_batch("DELETE FROM fts_pdf_highlights;")
                .map_err(failed)?;
            (0, true)
        }
    };
    let scanned;
    let candidates = match preplanned_highlights {
        Some(planned) if !emptied => planned,
        _ => {
            let stored_tie = (!emptied)
                .then(|| meta_raw(index, PDF_HIGHLIGHTS_TIE_KEY))
                .transpose()?
                .flatten();
            scanned = pdf_highlight_candidates_since(data, from, stored_tie.as_deref(), emptied)?;
            &scanned
        }
    };
    for id in &candidates.ids {
        index_item(data, index, id, !emptied)?;
    }
    let next_watermark = candidates.high.max(from);
    if emptied || existing != Some(next_watermark) {
        meta_set(
            index,
            PDF_HIGHLIGHTS_WATERMARK_KEY,
            &next_watermark.to_string(),
        )?;
    }
    candidates.tie.apply(index, PDF_HIGHLIGHTS_TIE_KEY)?;
    pdf_highlights_canvas::reindex_canvas_refs(data, index, full, preplanned_canvases)
}

/// Refreshes one highlight's FTS row immediately without moving watermarks.
pub fn upsert(data: &Connection, index: &Connection, id: &str) -> Result<(), StorageError> {
    let tx = nested_tx::begin(index).map_err(failed)?;
    index_item(data, &tx, id, true)?;
    tx.commit().map_err(failed)
}

/// Removes one highlight's FTS row.
pub fn delete(index: &Connection, id: &str) -> Result<(), StorageError> {
    index
        .execute("DELETE FROM fts_pdf_highlights WHERE id = ?1", params![id])
        .map(drop)
        .map_err(failed)
}

/// Extracts every `memry://pdf-highlight/<id>` reference from a note's blocks
/// and replaces that note's rows in `pdf_highlight_refs`.
pub fn index_note_blocks(
    index: &Connection,
    note_id: &str,
    blocks: &[Block],
) -> Result<(), StorageError> {
    let mut ids = BTreeSet::new();
    for block in blocks {
        for prop in &block.props {
            if let Some(id) = parse_highlight_uri(&prop.value) {
                ids.insert(id.to_owned());
            } else {
                for id in extract_highlight_ids_from_text(&prop.value) {
                    ids.insert(id);
                }
            }
        }
        for run in &block.inline {
            if let Some(target) = &run.target {
                if let Some(id) = parse_highlight_uri(target) {
                    ids.insert(id.to_owned());
                } else {
                    for id in extract_highlight_ids_from_text(target) {
                        ids.insert(id);
                    }
                }
            }
            for id in extract_highlight_ids_from_text(&run.text) {
                ids.insert(id);
            }
        }
    }
    replace_refs(index, "note", note_id, &ids)
}

/// Extracts `memry://pdf-highlight/<id>` references from a note's fallback
/// `content` string in `sync_items.payload` when no CRDT body document exists yet.
pub fn index_note_payload_refs(
    data: &Connection,
    index: &Connection,
    note_id: &str,
) -> Result<(), StorageError> {
    let content = crate::storage::repositories::sync_items::load(data, "note", note_id)?
        .and_then(|row| row.payload)
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.get("content").and_then(Value::as_str).map(str::to_owned));
    let ids: BTreeSet<String> = content
        .as_deref()
        .map(|s| extract_highlight_ids_from_text(s).into_iter().collect())
        .unwrap_or_default();
    replace_refs(index, "note", note_id, &ids)
}

/// Clears all highlight references owned by `source_kind` / `source_id`.
pub fn clear_refs(
    index: &Connection,
    source_kind: &str,
    source_id: &str,
) -> Result<(), StorageError> {
    index
        .execute(
            "DELETE FROM pdf_highlight_refs WHERE source_kind = ?1 AND source_id = ?2",
            params![source_kind, source_id],
        )
        .map(drop)
        .map_err(failed)
}

/// Searches indexed PDF highlights by quote, comment, and source title/filename
/// while filtering out deleted and excluded sources.
pub fn search(
    data: &Connection,
    index: &Connection,
    excluded: &ExcludedPaths,
    raw_query: &str,
    limit: usize,
) -> Result<Vec<PdfHighlightSearchHit>, StorageError> {
    let Some(parsed) = query::parse(raw_query) else {
        return Ok(Vec::new());
    };
    if limit == 0 {
        return Ok(Vec::new());
    }
    let fetch_limit = (limit.saturating_mul(4)).max(20) as i64;
    let sql = format!(
        "SELECT id, {PDF_HIGHLIGHTS_RANK} AS score
         FROM fts_pdf_highlights
         WHERE fts_pdf_highlights MATCH ?1
         ORDER BY score ASC, id ASC
         LIMIT ?2"
    );
    let mut statement = index.prepare(&sql).map_err(failed)?;
    let rows: Vec<(String, f64)> = statement
        .query_map(params![parsed.expression, fetch_limit], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, f64>(1)?))
        })
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)?;

    let mut hits = Vec::new();
    for (id, score) in rows {
        if hits.len() >= limit {
            break;
        }
        let Some(hl) = crate::domain::pdf_highlights::get(data, &id)? else {
            continue;
        };
        let privacy = resolve_source_privacy(
            data,
            excluded,
            hl.source_kind,
            &hl.source_id,
            hl.owner_note_id.as_deref(),
        )?;
        if privacy == PdfSourcePrivacy::Excluded {
            continue;
        }
        hits.push(PdfHighlightSearchHit {
            id: hl.id,
            source_kind: hl.source_kind,
            source_id: hl.source_id,
            owner_note_id: hl.owner_note_id,
            source_filename: hl.source_filename,
            page: hl.page,
            kind: hl.kind,
            color: hl.color,
            quote: hl.quote,
            comment: hl.comment,
            score,
        });
    }
    Ok(hits)
}

/// Returns every live note and canvas referencing `memry://pdf-highlight/<id>`
/// (or holding a `pdf_highlight` canvas card). Returns an empty redacted result
/// when the highlight's source is excluded.
pub fn used_in(
    data: &Connection,
    index: &Connection,
    excluded: &ExcludedPaths,
    highlight_id: &str,
) -> Result<PdfHighlightUsage, StorageError> {
    if let Some((raw, _)) = crate::domain::pdf_highlights::load_row_raw(data, highlight_id)? {
        let source_kind = SourceKind::parse(&raw.source_kind)?;
        let privacy = resolve_source_privacy(
            data,
            excluded,
            source_kind,
            &raw.source_id,
            raw.owner_note_id.as_deref(),
        )?;
        if privacy == PdfSourcePrivacy::Excluded {
            return Ok(PdfHighlightUsage {
                notes: Vec::new(),
                canvases: Vec::new(),
                total_count: 0,
                redacted: true,
            });
        }
    }

    let mut note_ids = BTreeSet::new();
    let mut canvas_ids = BTreeSet::new();

    {
        let mut statement = index
            .prepare_cached(
                "SELECT source_kind, source_id FROM pdf_highlight_refs WHERE highlight_id = ?1",
            )
            .map_err(failed)?;
        let rows = statement
            .query_map(params![highlight_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(failed)?;
        for row in rows {
            let (kind, source_id) = row.map_err(failed)?;
            match kind.as_str() {
                "note" => {
                    note_ids.insert(source_id);
                }
                "canvas" => {
                    canvas_ids.insert(source_id);
                }
                _ => {}
            }
        }
    }

    {
        let mut statement = index
            .prepare_cached(
                "SELECT canvas_id FROM canvas_entity_refs
                 WHERE entity_type = 'pdf_highlight' AND entity_id = ?1",
            )
            .map_err(failed)?;
        let rows = statement
            .query_map(params![highlight_id], |row| row.get::<_, String>(0))
            .map_err(failed)?;
        for row in rows {
            canvas_ids.insert(row.map_err(failed)?);
        }
    }

    let mut notes = Vec::new();
    for note_id in note_ids {
        if let Some(file) = note_files::by_id(data, &note_id)?
            && excluded.covers(&file.path)
        {
            continue;
        }
        let title: Option<String> = data
            .query_row(
                "SELECT title FROM notes WHERE id = ?1 AND deleted_at IS NULL",
                params![note_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(failed)?;
        if let Some(title) = title {
            notes.push(PdfHighlightNoteRef { note_id, title });
        }
    }

    let mut canvases = Vec::new();
    for canvas_id in canvas_ids {
        let row: Option<Option<String>> = data
            .query_row(
                "SELECT title FROM canvases WHERE id = ?1 AND deleted_at IS NULL",
                params![canvas_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(failed)?;
        if let Some(title) = row {
            canvases.push(PdfHighlightCanvasRef { canvas_id, title });
        }
    }

    let total_count = (notes.len() + canvases.len()) as u32;
    Ok(PdfHighlightUsage {
        notes,
        canvases,
        total_count,
        redacted: false,
    })
}

fn index_item(
    data: &Connection,
    index: &Connection,
    id: &str,
    indexed: bool,
) -> Result<(), StorageError> {
    if indexed {
        index
            .execute("DELETE FROM fts_pdf_highlights WHERE id = ?1", params![id])
            .map_err(failed)?;
    }

    let record: Option<(Option<i64>, Option<String>)> = data
        .query_row(
            "SELECT deleted_at, corrupt_reason FROM sync_items
             WHERE item_type = ?1 AND item_id = ?2",
            params![ITEM_TYPE, id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(failed)?;
    if matches!(record, None | Some((Some(_), _)) | Some((None, Some(_)))) {
        return Ok(());
    }

    struct IndexedHighlightRow {
        source_kind: String,
        source_id: String,
        quote: Option<String>,
        comment: Option<String>,
        source_filename: String,
    }

    let row: Option<IndexedHighlightRow> = data
        .query_row(
            "SELECT source_kind, source_id, quote, comment, source_filename
             FROM pdf_highlights
             WHERE id = ?1 AND deleted_at IS NULL AND soft_deleted_at IS NULL",
            params![id],
            |row| {
                Ok(IndexedHighlightRow {
                    source_kind: row.get(0)?,
                    source_id: row.get(1)?,
                    quote: row.get(2)?,
                    comment: row.get(3)?,
                    source_filename: row.get(4)?,
                })
            },
        )
        .optional()
        .map_err(failed)?;
    let Some(IndexedHighlightRow {
        source_kind,
        source_id,
        quote,
        comment,
        source_filename,
    }) = row
    else {
        return Ok(());
    };

    let note_title = if source_kind == "file_note" {
        data.query_row(
            "SELECT title FROM notes WHERE id = ?1 AND deleted_at IS NULL",
            params![source_id],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(failed)?
    } else {
        None
    };
    let source_title = match note_title {
        Some(title) if !title.is_empty() && title != source_filename => {
            format!("{title} {source_filename}")
        }
        Some(title) if !title.is_empty() => title,
        _ => source_filename,
    };

    index
        .execute(
            "INSERT INTO fts_pdf_highlights (id, quote, comment, source_title)
             VALUES (?1, ?2, ?3, ?4)",
            params![
                id,
                quote.unwrap_or_default(),
                comment.unwrap_or_default(),
                source_title
            ],
        )
        .map_err(failed)?;
    Ok(())
}

pub(super) fn replace_refs(
    index: &Connection,
    source_kind: &str,
    source_id: &str,
    ids: &BTreeSet<String>,
) -> Result<(), StorageError> {
    clear_refs(index, source_kind, source_id)?;
    for highlight_id in ids {
        index
            .execute(
                "INSERT OR IGNORE INTO pdf_highlight_refs (source_kind, source_id, highlight_id)
                 VALUES (?1, ?2, ?3)",
                params![source_kind, source_id, highlight_id],
            )
            .map_err(failed)?;
    }
    Ok(())
}
