//! Canvas `pdf_highlight_refs` extraction and incremental maintenance (#1726).

use std::collections::BTreeSet;

use rusqlite::{Connection, OptionalExtension as _, params};
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::pdf_highlights::extract_highlight_ids_from_text;
use crate::storage::nested_tx;

use super::failed;
use super::maintenance::{meta_number, meta_raw, meta_set};
use super::pdf_highlights::{clear_refs, replace_refs};
use super::watermarks::{CANVAS_HIGHLIGHT_REFS_TIE_KEY, CandidateSet, canvas_candidates_since};

/// `index_meta` key: the canvas `pdf_highlight_refs` watermark.
pub const CANVAS_HIGHLIGHT_REFS_WATERMARK_KEY: &str = "watermark.canvas_pdf_highlight_refs";

/// Extracts highlight references from an Excalidraw canvas scene JSON:
/// - non-deleted rectangles with `customData: { entityType: "pdf_highlight", entityId: "<id>" }`
/// - non-deleted elements with a `link`, `customData.memryHref`, or `text` containing `memry://pdf-highlight/<id>`
pub fn index_canvas_scene(
    index: &Connection,
    canvas_id: &str,
    scene: &str,
) -> Result<(), StorageError> {
    let ids = extract_canvas_highlight_ids(scene);
    replace_canvas_refs_if_changed(index, canvas_id, &ids)
}

/// Replaces `canvas_id`'s rows in `pdf_highlight_refs` only when the set differs
/// from what `index.db` already stores, avoiding write transactions on drawing-only saves.
pub fn replace_canvas_refs_if_changed(
    index: &Connection,
    canvas_id: &str,
    ids: &BTreeSet<String>,
) -> Result<(), StorageError> {
    if stored_canvas_refs_match(index, canvas_id, ids)? {
        return Ok(());
    }
    let tx = nested_tx::begin(index).map_err(failed)?;
    replace_refs(&tx, "canvas", canvas_id, ids)?;
    tx.commit().map_err(failed)
}

/// Extracts highlight references directly from an already-parsed Excalidraw `elements` array.
pub fn extract_canvas_highlight_ids_from_elements(elements: &[Value]) -> BTreeSet<String> {
    let mut ids = BTreeSet::new();
    for element in elements {
        let Some(obj) = element.as_object() else {
            continue;
        };
        if obj.get("isDeleted") == Some(&Value::Bool(true)) {
            continue;
        }
        if let Some(custom) = obj.get("customData").and_then(Value::as_object) {
            if custom.get("entityType").and_then(Value::as_str) == Some("pdf_highlight")
                && let Some(entity_id) = custom
                    .get("entityId")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
            {
                ids.insert(entity_id.to_owned());
            }
            if let Some(href) = custom.get("memryHref").and_then(Value::as_str) {
                ids.extend(extract_highlight_ids_from_text(href));
            }
        }
        if let Some(link) = obj.get("link").and_then(Value::as_str) {
            ids.extend(extract_highlight_ids_from_text(link));
        }
        if let Some(text) = obj.get("text").and_then(Value::as_str) {
            ids.extend(extract_highlight_ids_from_text(text));
        }
    }
    ids
}

pub(super) fn reindex_canvas_refs(
    data: &Connection,
    index: &Connection,
    full: bool,
    preplanned: Option<&CandidateSet>,
) -> Result<(), StorageError> {
    let existing = meta_number(index, CANVAS_HIGHLIGHT_REFS_WATERMARK_KEY)?;
    let (from, emptied) = match existing {
        Some(from) if !full => (from, false),
        _ => {
            index
                .execute(
                    "DELETE FROM pdf_highlight_refs WHERE source_kind = 'canvas'",
                    [],
                )
                .map_err(failed)?;
            (0, true)
        }
    };
    let scanned;
    let candidates = match preplanned {
        Some(planned) if !emptied => planned,
        _ => {
            let stored_tie = (!emptied)
                .then(|| meta_raw(index, CANVAS_HIGHLIGHT_REFS_TIE_KEY))
                .transpose()?
                .flatten();
            scanned = canvas_candidates_since(data, from, stored_tie.as_deref(), emptied)?;
            &scanned
        }
    };
    let mut stmt = data
        .prepare_cached(
            "SELECT s.payload
             FROM sync_items s
             JOIN canvases c ON c.id = s.item_id
             WHERE s.item_type = 'canvas' AND s.item_id = ?1
               AND s.payload IS NOT NULL
               AND s.deleted_at IS NULL AND c.deleted_at IS NULL",
        )
        .map_err(failed)?;
    for canvas_id in &candidates.ids {
        let payload_json: Option<String> = stmt
            .query_row(params![canvas_id], |row| row.get(0))
            .optional()
            .map_err(failed)?;
        match payload_json.as_deref().and_then(extract_scene_from_payload) {
            Some(scene) => {
                let ids = extract_canvas_highlight_ids(&scene);
                if emptied {
                    replace_refs(index, "canvas", canvas_id, &ids)?;
                } else {
                    replace_canvas_refs_if_changed(index, canvas_id, &ids)?;
                }
            }
            None if !emptied => clear_refs(index, "canvas", canvas_id)?,
            None => {}
        }
    }
    let next_watermark = candidates.high.max(from);
    if emptied || existing != Some(next_watermark) {
        meta_set(
            index,
            CANVAS_HIGHLIGHT_REFS_WATERMARK_KEY,
            &next_watermark.to_string(),
        )?;
    }
    candidates.tie.apply(index, CANVAS_HIGHLIGHT_REFS_TIE_KEY)
}

fn extract_scene_from_payload(payload_json: &str) -> Option<String> {
    let Value::Object(obj) = serde_json::from_str::<Value>(payload_json).ok()? else {
        return None;
    };
    obj.get("scene").and_then(Value::as_str).map(str::to_owned)
}

fn extract_canvas_highlight_ids(scene: &str) -> BTreeSet<String> {
    let Ok(Value::Object(root)) = serde_json::from_str::<Value>(scene) else {
        return BTreeSet::new();
    };
    let Some(elements) = root.get("elements").and_then(Value::as_array) else {
        return BTreeSet::new();
    };
    extract_canvas_highlight_ids_from_elements(elements)
}

fn stored_canvas_refs_match(
    index: &Connection,
    canvas_id: &str,
    want: &BTreeSet<String>,
) -> Result<bool, StorageError> {
    let mut stmt = index
        .prepare_cached(
            "SELECT highlight_id FROM pdf_highlight_refs
             WHERE source_kind = 'canvas' AND source_id = ?1",
        )
        .map_err(failed)?;
    let mut rows = stmt.query(params![canvas_id]).map_err(failed)?;
    let mut count = 0usize;
    while let Some(row) = rows.next().map_err(failed)? {
        let id =
            row.get_ref(0)
                .map_err(failed)?
                .as_str()
                .map_err(|error| StorageError::Failed {
                    what: error.to_string(),
                })?;
        if !want.contains(id) {
            return Ok(false);
        }
        count += 1;
    }
    Ok(count == want.len())
}
