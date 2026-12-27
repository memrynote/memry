//! The advisory index of what each canvas points at, in index.db (migration
//! `0012`): Electron's `canvas/edge-index.ts`, the ref writes of `store.ts` and
//! `canvas-handler.ts`, and the reads of `database/queries/canvas-edges.ts`.
//!
//! Both tables are rewritten from a canvas's scene ([`super::scene_refs`]) on
//! every save, sync apply and vault-open reconcile, so a lost index.db rebuilds
//! from the scenes. Electron's local save took the refs the renderer sent; here
//! they come from the scene, under the same card rule, so no caller is trusted
//! for either table. `canvases` lives in data.db, so every read keeps the rows
//! of live canvases there instead of joining.

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::storage::nested_tx;

use super::scene_refs::{CanvasEntityEdge, CanvasEntityRef, refs_and_edges};

/// One connection: an arrow between two cards on a live canvas.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CanvasEdge {
    pub canvas_id: String,
    pub canvas_title: Option<String>,
    pub source: CanvasEntityRef,
    pub target: CanvasEntityRef,
}

/// Replaces the canvas's refs and edges with those its scene draws.
pub fn rewrite(index: &Connection, canvas_id: &str, scene: &str) -> Result<(), StorageError> {
    let (refs, edges) = refs_and_edges(scene);
    rewrite_extracted(index, canvas_id, &refs, &edges)
}

/// Replaces the canvas's refs and edges with pre-extracted `refs` and `edges`.
/// Skips opening a write transaction on `index.db` when the stored ref and edge
/// sets are already identical (the common case on drawing-only canvas saves).
pub fn rewrite_extracted(
    index: &Connection,
    canvas_id: &str,
    refs: &[CanvasEntityRef],
    edges: &[CanvasEntityEdge],
) -> Result<(), StorageError> {
    if stored_matches(index, canvas_id, refs, edges)? {
        return Ok(());
    }
    let tx = nested_tx::begin(index).map_err(failed)?;
    clear_in(&tx, canvas_id)?;
    if !refs.is_empty() {
        let mut insert_ref = tx
            .prepare_cached(
                "INSERT OR IGNORE INTO canvas_entity_refs (canvas_id, entity_type, entity_id)
                 VALUES (?1, ?2, ?3)",
            )
            .map_err(failed)?;
        for card in refs {
            insert_ref
                .execute(params![canvas_id, card.entity_type, card.entity_id])
                .map_err(failed)?;
        }
    }
    if !edges.is_empty() {
        let mut insert_edge = tx
            .prepare_cached(
                "INSERT OR IGNORE INTO canvas_entity_edges
                     (canvas_id, arrow_id, source_type, source_id, target_type, target_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )
            .map_err(failed)?;
        for edge in edges {
            insert_edge
                .execute(params![
                    canvas_id,
                    edge.arrow_id,
                    edge.source.entity_type,
                    edge.source.entity_id,
                    edge.target.entity_type,
                    edge.target.entity_id
                ])
                .map_err(failed)?;
        }
    }
    tx.commit().map_err(failed)
}

/// Whether `canvas_entity_refs` and `canvas_entity_edges` for `canvas_id`
/// already hold the exact rows `rewrite_extracted` would write.
fn stored_matches(
    index: &Connection,
    canvas_id: &str,
    refs: &[CanvasEntityRef],
    edges: &[CanvasEntityEdge],
) -> Result<bool, StorageError> {
    let want_refs: HashSet<(&str, &str)> = refs
        .iter()
        .map(|r| (r.entity_type.as_str(), r.entity_id.as_str()))
        .collect();
    {
        let mut stmt = index
            .prepare_cached(
                "SELECT entity_type, entity_id FROM canvas_entity_refs WHERE canvas_id = ?1",
            )
            .map_err(failed)?;
        let mut rows = stmt.query([canvas_id]).map_err(failed)?;
        let mut count = 0usize;
        while let Some(row) = rows.next().map_err(failed)? {
            let et = col_str(row, 0)?;
            let ei = col_str(row, 1)?;
            if !want_refs.contains(&(et, ei)) {
                return Ok(false);
            }
            count += 1;
        }
        if count != want_refs.len() {
            return Ok(false);
        }
    }

    // `INSERT OR IGNORE` with PK `(canvas_id, arrow_id)` keeps the first edge per arrow_id.
    let mut want_edges: HashMap<&str, (&str, &str, &str, &str)> =
        HashMap::with_capacity(edges.len());
    for edge in edges {
        want_edges.entry(edge.arrow_id.as_str()).or_insert((
            edge.source.entity_type.as_str(),
            edge.source.entity_id.as_str(),
            edge.target.entity_type.as_str(),
            edge.target.entity_id.as_str(),
        ));
    }
    let mut stmt = index
        .prepare_cached(
            "SELECT arrow_id, source_type, source_id, target_type, target_id
             FROM canvas_entity_edges WHERE canvas_id = ?1",
        )
        .map_err(failed)?;
    let mut rows = stmt.query([canvas_id]).map_err(failed)?;
    let mut count = 0usize;
    while let Some(row) = rows.next().map_err(failed)? {
        let arrow = col_str(row, 0)?;
        let val = (
            col_str(row, 1)?,
            col_str(row, 2)?,
            col_str(row, 3)?,
            col_str(row, 4)?,
        );
        if want_edges.get(arrow) != Some(&val) {
            return Ok(false);
        }
        count += 1;
    }
    Ok(count == want_edges.len())
}

fn col_str<'a>(row: &'a rusqlite::Row<'_>, idx: usize) -> Result<&'a str, StorageError> {
    row.get_ref(idx)
        .map_err(failed)?
        .as_str()
        .map_err(|error| StorageError::Failed {
            what: error.to_string(),
        })
}

/// Drops the canvas's refs and edges, for a deleted canvas.
pub fn clear(index: &Connection, canvas_id: &str) -> Result<(), StorageError> {
    let tx = nested_tx::begin(index).map_err(failed)?;
    clear_in(&tx, canvas_id)?;
    tx.commit().map_err(failed)
}

/// Every edge on a live canvas (`listCanvasEdges`).
pub fn list(data: &Connection, index: &Connection) -> Result<Vec<CanvasEdge>, StorageError> {
    edges_where(data, index, "", params![])
}

/// Edges on a live canvas that start or end at this entity
/// (`getCanvasEdgesForEntity`).
pub fn for_entity(
    data: &Connection,
    index: &Connection,
    entity_type: &str,
    entity_id: &str,
) -> Result<Vec<CanvasEdge>, StorageError> {
    edges_where(
        data,
        index,
        "WHERE (source_type = ?1 AND source_id = ?2) OR (target_type = ?1 AND target_id = ?2)",
        params![entity_type, entity_id],
    )
}

/// Edges on a live canvas with a note, task or project card at either end whose id is in
/// `ids`, a JSON array (`getCanvasEdgesTouching` with the graph's card types). The type is
/// part of the filter so both lookups use the `(type, id)` indexes.
pub fn touching(
    data: &Connection,
    index: &Connection,
    ids: &str,
) -> Result<Vec<CanvasEdge>, StorageError> {
    edges_where(
        data,
        index,
        "WHERE (source_type IN ('note', 'task', 'project') \
           AND source_id IN (SELECT value FROM json_each(?1))) \
         OR (target_type IN ('note', 'task', 'project') \
           AND target_id IN (SELECT value FROM json_each(?1)))",
        params![ids],
    )
}

/// Live canvas ids, for callers that only filter by canvas liveness and do not need titles.
pub(crate) fn live_ids(data: &Connection) -> Result<HashSet<String>, StorageError> {
    let mut statement = data
        .prepare_cached("SELECT id FROM canvases WHERE deleted_at IS NULL")
        .map_err(failed)?;
    statement
        .query_map([], |row| row.get(0))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

/// Unique `(source_id, target_id)` pairs on live canvases touching a note, task or project
/// card whose id is in the JSON array `ids`. Skips re-reading `canvases` per hop and omits
/// ordering that the graph deduplication discards.
pub(crate) fn touching_pairs(
    index: &Connection,
    live: &HashSet<String>,
    ids: &str,
) -> Result<HashSet<(String, String)>, StorageError> {
    if live.is_empty() {
        return Ok(HashSet::new());
    }
    let mut statement = index
        .prepare_cached(
            "SELECT canvas_id, source_id, target_id
             FROM canvas_entity_edges
             WHERE (source_type IN ('note', 'task', 'project')
               AND source_id IN (SELECT value FROM json_each(?1)))
             OR (target_type IN ('note', 'task', 'project')
               AND target_id IN (SELECT value FROM json_each(?1)))",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![ids], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(failed)?;
    let mut pairs = HashSet::new();
    for row in rows {
        let (canvas_id, source_id, target_id) = row.map_err(failed)?;
        if live.contains(&canvas_id) {
            pairs.insert((source_id, target_id));
        }
    }
    Ok(pairs)
}

/// Unique `(source_id, target_id)` pairs across all live canvases, skipping `ORDER BY`
/// and title lookups for the whole-vault graph fallback.
pub(crate) fn all_pairs(
    index: &Connection,
    live: &HashSet<String>,
) -> Result<HashSet<(String, String)>, StorageError> {
    if live.is_empty() {
        return Ok(HashSet::new());
    }
    let mut statement = index
        .prepare_cached("SELECT canvas_id, source_id, target_id FROM canvas_entity_edges")
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(failed)?;
    let mut pairs = HashSet::new();
    for row in rows {
        let (canvas_id, source_id, target_id) = row.map_err(failed)?;
        if live.contains(&canvas_id) {
            pairs.insert((source_id, target_id));
        }
    }
    Ok(pairs)
}

/// How many entities each canvas holds, from the refs rather than the scenes
/// (`listCanvasesWithCounts`). A canvas with none is absent.
pub fn item_counts(index: &Connection) -> Result<HashMap<String, usize>, StorageError> {
    let mut statement = index
        .prepare_cached("SELECT canvas_id, COUNT(*) FROM canvas_entity_refs GROUP BY canvas_id")
        .map_err(failed)?;
    statement
        .query_map([], |row| Ok((row.get(0)?, row.get::<_, i64>(1)? as usize)))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

fn clear_in(tx: &Connection, canvas_id: &str) -> Result<(), StorageError> {
    for table in ["canvas_entity_refs", "canvas_entity_edges"] {
        tx.execute(
            &format!("DELETE FROM {table} WHERE canvas_id = ?1"),
            [canvas_id],
        )
        .map_err(failed)?;
    }
    Ok(())
}

/// Edges matching `filter` on a live canvas. Several arrows joining the same
/// two cards on one canvas are one connection; the same pair on two canvases
/// stays two.
fn edges_where(
    data: &Connection,
    index: &Connection,
    filter: &str,
    filter_params: &[&dyn rusqlite::ToSql],
) -> Result<Vec<CanvasEdge>, StorageError> {
    let live = live_titles(data)?;
    if live.is_empty() {
        return Ok(Vec::new());
    }
    let mut statement = index
        .prepare_cached(&format!(
            "SELECT canvas_id, source_type, source_id, target_type, target_id
             FROM canvas_entity_edges {filter} ORDER BY canvas_id, arrow_id"
        ))
        .map_err(failed)?;
    let rows = statement
        .query_map(filter_params, |row| {
            let entity = |kind: usize, id: usize| -> rusqlite::Result<CanvasEntityRef> {
                Ok(CanvasEntityRef {
                    entity_type: row.get(kind)?,
                    entity_id: row.get(id)?,
                })
            };
            Ok((row.get::<_, String>(0)?, entity(1, 2)?, entity(3, 4)?))
        })
        .map_err(failed)?;
    let mut seen = HashSet::new();
    let mut edges = Vec::new();
    for row in rows {
        let (canvas_id, source, target) = row.map_err(failed)?;
        let Some(title) = live.get(&canvas_id) else {
            continue;
        };
        if seen.insert((canvas_id.clone(), source.clone(), target.clone())) {
            edges.push(CanvasEdge {
                canvas_title: title.clone(),
                canvas_id,
                source,
                target,
            });
        }
    }
    Ok(edges)
}

fn live_titles(data: &Connection) -> Result<HashMap<String, Option<String>>, StorageError> {
    let mut statement = data
        .prepare_cached("SELECT id, title FROM canvases WHERE deleted_at IS NULL")
        .map_err(failed)?;
    statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

#[cfg(test)]
mod tests;
