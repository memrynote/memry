//! Bulk hydration of `tags` and `icon_color` for a [`super::NoteListPage`],
//! replacing per-row correlated `TAGS_COLUMN` and `ICON_COLOR_COLUMN` subqueries.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, params_from_iter};

use super::ListedNote;
use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::domain::tags;

/// Minimum page size before switching from chunked primary-key `IN (...)`
/// probes to a single sequential scan per companion table.
const BULK_SCAN_MIN_ROWS: usize = 512;
/// Maximum `note_id`s per `IN (?1, ...)` chunk (stays well below SQLite's
/// default variable limit while keeping statement counts tiny).
const ID_CHUNK_SIZE: usize = 500;

/// ASCII case-insensitive comparison matching SQLite's `COLLATE NOCASE` so
/// equal-position `note_tags` tie-break identically whether fetched by PK
/// lookup or sequential table scan.
fn ascii_nocase_cmp(a: &str, b: &str) -> Ordering {
    a.bytes()
        .map(|c| c.to_ascii_lowercase())
        .cmp(b.bytes().map(|c| c.to_ascii_lowercase()))
}

fn placeholder_list(count: usize) -> String {
    let mut out = String::with_capacity(count * 2);
    for i in 0..count {
        if i > 0 {
            out.push(',');
        }
        out.push('?');
    }
    out
}

/// Hydrates `tags` and `icon_color` for every note in `notes` in bulk queries
/// instead of running `TAGS_COLUMN` and `ICON_COLOR_COLUMN` per row.
pub(super) fn hydrate_page_extras(
    conn: &Connection,
    notes: &mut [ListedNote],
    total_matches: usize,
) -> Result<(), StorageError> {
    if notes.is_empty() {
        return Ok(());
    }
    let mut header_tags: Vec<Vec<(String, i64)>> = vec![Vec::new(); notes.len()];
    let mut body_tags: Vec<Vec<(String, i64)>> = vec![Vec::new(); notes.len()];
    let mut icon_colors: Vec<Option<String>> = vec![None; notes.len()];
    let mut dup_slots: Vec<(usize, usize)> = Vec::new();

    {
        let mut index_by_id: HashMap<&str, usize> = HashMap::with_capacity(notes.len());
        let mut unique_ids: Vec<&str> = Vec::with_capacity(notes.len());
        for (i, note) in notes.iter().enumerate() {
            if let Some(&first) = index_by_id.get(note.id.as_str()) {
                dup_slots.push((first, i));
            } else {
                index_by_id.insert(note.id.as_str(), i);
                unique_ids.push(note.id.as_str());
            }
        }

        let use_bulk_scan = unique_ids.len() >= BULK_SCAN_MIN_ROWS
            && unique_ids.len().saturating_mul(3) >= total_matches;

        if use_bulk_scan {
            hydrate_by_scan(
                conn,
                &index_by_id,
                &mut header_tags,
                &mut body_tags,
                &mut icon_colors,
            )?;
        } else {
            hydrate_by_keys(
                conn,
                &unique_ids,
                &index_by_id,
                &mut header_tags,
                &mut body_tags,
                &mut icon_colors,
            )?;
        }
    }

    for (i, note) in notes.iter_mut().enumerate() {
        let mut headers = std::mem::take(&mut header_tags[i]);
        if headers.len() > 1 {
            headers
                .sort_unstable_by(|a, b| a.1.cmp(&b.1).then_with(|| ascii_nocase_cmp(&a.0, &b.0)));
        }
        let mut bodies = std::mem::take(&mut body_tags[i]);
        if bodies.len() > 1 {
            bodies.sort_unstable_by_key(|(_, rowid)| *rowid);
        }
        note.tags = merge_tags(headers, bodies);
        note.icon_color = icon_colors[i].take();
    }

    for (first, dup) in dup_slots {
        notes[dup].tags = notes[first].tags.clone();
        notes[dup].icon_color = notes[first].icon_color.clone();
    }
    Ok(())
}

fn merge_tags(headers: Vec<(String, i64)>, bodies: Vec<(String, i64)>) -> Vec<String> {
    if bodies.is_empty() {
        return headers.into_iter().map(|(tag, _)| tag).collect();
    }
    if headers.is_empty() {
        return bodies.into_iter().map(|(tag, _)| tag).collect();
    }
    let mut merged = Vec::with_capacity(headers.len() + bodies.len());
    if headers.len() <= 8 {
        let folded: Vec<String> = headers.iter().map(|(t, _)| tags::fold(t)).collect();
        merged.extend(headers.into_iter().map(|(tag, _)| tag));
        for (tag, _) in bodies {
            let f = tags::fold(&tag);
            if !folded.iter().any(|h| h == &f) {
                merged.push(tag);
            }
        }
    } else {
        let folded: HashSet<String> = headers.iter().map(|(t, _)| tags::fold(t)).collect();
        merged.extend(headers.into_iter().map(|(tag, _)| tag));
        for (tag, _) in bodies {
            if !folded.contains(&tags::fold(&tag)) {
                merged.push(tag);
            }
        }
    }
    merged
}

fn hydrate_by_scan(
    conn: &Connection,
    index_by_id: &HashMap<&str, usize>,
    header_tags: &mut [Vec<(String, i64)>],
    body_tags: &mut [Vec<(String, i64)>],
    icon_colors: &mut [Option<String>],
) -> Result<(), StorageError> {
    let mut stmt = conn
        .prepare_cached("SELECT note_id, tag, position FROM note_tags WHERE deleted_at IS NULL")
        .map_err(failed)?;
    let mut rows = stmt.query([]).map_err(failed)?;
    while let Some(row) = rows.next().map_err(failed)? {
        let note_id = row
            .get_ref(0)
            .and_then(|v| Ok(v.as_str()?))
            .map_err(failed)?;
        if let Some(&slot) = index_by_id.get(note_id) {
            header_tags[slot].push((row.get(1).map_err(failed)?, row.get(2).map_err(failed)?));
        }
    }

    let mut stmt = conn
        .prepare_cached("SELECT note_id, tag, rowid FROM note_body_tags")
        .map_err(failed)?;
    let mut rows = stmt.query([]).map_err(failed)?;
    while let Some(row) = rows.next().map_err(failed)? {
        let note_id = row
            .get_ref(0)
            .and_then(|v| Ok(v.as_str()?))
            .map_err(failed)?;
        if let Some(&slot) = index_by_id.get(note_id) {
            body_tags[slot].push((row.get(1).map_err(failed)?, row.get(2).map_err(failed)?));
        }
    }

    let mut stmt = conn
        .prepare_cached("SELECT item_id, icon_color FROM item_icon_colors WHERE item_type = 'note'")
        .map_err(failed)?;
    let mut rows = stmt.query([]).map_err(failed)?;
    while let Some(row) = rows.next().map_err(failed)? {
        let item_id = row
            .get_ref(0)
            .and_then(|v| Ok(v.as_str()?))
            .map_err(failed)?;
        if let Some(&slot) = index_by_id.get(item_id) {
            icon_colors[slot] = Some(row.get(1).map_err(failed)?);
        }
    }
    Ok(())
}

fn hydrate_by_keys(
    conn: &Connection,
    unique_ids: &[&str],
    index_by_id: &HashMap<&str, usize>,
    header_tags: &mut [Vec<(String, i64)>],
    body_tags: &mut [Vec<(String, i64)>],
    icon_colors: &mut [Option<String>],
) -> Result<(), StorageError> {
    for chunk in unique_ids.chunks(ID_CHUNK_SIZE) {
        let ph = placeholder_list(chunk.len());
        let mut stmt = conn
            .prepare(&format!(
                "SELECT note_id, tag, position FROM note_tags \
                 WHERE deleted_at IS NULL AND note_id IN ({ph})"
            ))
            .map_err(failed)?;
        let mut rows = stmt.query(params_from_iter(chunk.iter())).map_err(failed)?;
        while let Some(row) = rows.next().map_err(failed)? {
            let note_id = row
                .get_ref(0)
                .and_then(|v| Ok(v.as_str()?))
                .map_err(failed)?;
            if let Some(&slot) = index_by_id.get(note_id) {
                header_tags[slot].push((row.get(1).map_err(failed)?, row.get(2).map_err(failed)?));
            }
        }

        let mut stmt = conn
            .prepare(&format!(
                "SELECT note_id, tag, rowid FROM note_body_tags WHERE note_id IN ({ph})"
            ))
            .map_err(failed)?;
        let mut rows = stmt.query(params_from_iter(chunk.iter())).map_err(failed)?;
        while let Some(row) = rows.next().map_err(failed)? {
            let note_id = row
                .get_ref(0)
                .and_then(|v| Ok(v.as_str()?))
                .map_err(failed)?;
            if let Some(&slot) = index_by_id.get(note_id) {
                body_tags[slot].push((row.get(1).map_err(failed)?, row.get(2).map_err(failed)?));
            }
        }

        let mut stmt = conn
            .prepare(&format!(
                "SELECT item_id, icon_color FROM item_icon_colors \
                 WHERE item_type = 'note' AND item_id IN ({ph})"
            ))
            .map_err(failed)?;
        let mut rows = stmt.query(params_from_iter(chunk.iter())).map_err(failed)?;
        while let Some(row) = rows.next().map_err(failed)? {
            let item_id = row
                .get_ref(0)
                .and_then(|v| Ok(v.as_str()?))
                .map_err(failed)?;
            if let Some(&slot) = index_by_id.get(item_id) {
                icon_colors[slot] = Some(row.get(1).map_err(failed)?);
            }
        }
    }
    Ok(())
}
