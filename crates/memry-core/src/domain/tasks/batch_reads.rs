//! Batched task read helpers over `tasks`, `sync_items_live`, and `note_files`:
//! - [`next_project_position`]: `MAX(position) + 1` for one project (`tasks move`)
//! - [`existing_ids`]: chunked live-task existence check (`tasks bulk-*`, desktop `TasksService::bulk`)
//! - [`note_refs_for_tasks`]: batched source/linked note refs with optional subtask BFS (`tasks::held`)
//! - [`filter_carried_tasks`]: live tasks from `found_ids` not linked to any surviving `note_files` row
//!   (`note_carried::carried_task_ids`)

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, params, params_from_iter};
use serde_json::Value;

use super::list::LIVE;
use crate::api::errors::StorageError;
use crate::domain::notes::failed;

const CHUNK: usize = 500;

/// One past the largest `position` among live tasks in `project_id` (completed, archived, and
/// subtasks included), or `0` when the project holds no live tasks.
pub fn next_project_position(conn: &Connection, project_id: &str) -> Result<i64, StorageError> {
    conn.query_row(
        &format!("SELECT COALESCE(MAX(t.position) + 1, 0) {LIVE} AND t.project_id = ?1"),
        params![project_id],
        |row| row.get(0),
    )
    .map_err(failed)
}

/// Which ids among `ids` name a live task (matching [`LIVE`]), in chunked `IN (...)` queries.
pub fn existing_ids(conn: &Connection, ids: &[&str]) -> Result<HashSet<String>, StorageError> {
    let mut out = HashSet::new();
    if ids.is_empty() {
        return Ok(out);
    }
    for chunk in ids.chunks(CHUNK) {
        let ph = placeholders(chunk.len());
        let mut statement = conn
            .prepare(&format!("SELECT t.id {LIVE} AND t.id IN ({ph})"))
            .map_err(failed)?;
        let rows = statement
            .query_map(params_from_iter(chunk.iter()), |row| {
                row.get::<_, String>(0)
            })
            .map_err(failed)?;
        for row in rows {
            out.insert(row.map_err(failed)?);
        }
    }
    Ok(out)
}

/// Distinct note ids referenced (`source_note_id` then `linked_note_ids`) by live tasks in
/// `root_ids`, optionally following live subtasks breadth-first in `(position, id)` order.
/// Preserves the traversal order of `tasks::held`.
pub fn note_refs_for_tasks(
    conn: &Connection,
    root_ids: &[&str],
    include_subtasks: bool,
) -> Result<Vec<String>, StorageError> {
    if root_ids.is_empty() {
        return Ok(Vec::new());
    }

    let mut unique_roots: Vec<&str> = Vec::with_capacity(root_ids.len());
    let mut seen_input: HashSet<&str> = HashSet::with_capacity(root_ids.len());
    for &id in root_ids {
        if seen_input.insert(id) {
            unique_roots.push(id);
        }
    }

    let mut root_rows: HashMap<String, (Option<String>, Option<String>)> = HashMap::new();
    for chunk in unique_roots.chunks(CHUNK) {
        let ph = placeholders(chunk.len());
        let mut statement = conn
            .prepare(&format!(
                "SELECT t.id, t.source_note_id, t.linked_note_ids {LIVE} AND t.id IN ({ph})"
            ))
            .map_err(failed)?;
        let rows = statement
            .query_map(params_from_iter(chunk.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })
            .map_err(failed)?;
        for row in rows {
            let (id, source, linked) = row.map_err(failed)?;
            root_rows.insert(id, (source, linked));
        }
    }

    let mut notes = Vec::new();
    let mut seen_notes: HashSet<String> = HashSet::new();
    let mut seen_tasks: HashSet<String> = HashSet::new();
    let mut frontier: Vec<String> = Vec::new();

    for &id in root_ids {
        let Some((source, linked)) = root_rows.get(id) else {
            continue;
        };
        if !seen_tasks.insert(id.to_owned()) {
            continue;
        }
        push_note_refs(
            source.as_deref(),
            linked.as_deref(),
            &mut seen_notes,
            &mut notes,
        );
        if include_subtasks {
            frontier.push(id.to_owned());
        }
    }

    while include_subtasks && !frontier.is_empty() {
        struct ChildRef {
            id: String,
            source: Option<String>,
            linked: Option<String>,
        }
        let mut by_parent: HashMap<String, Vec<ChildRef>> = HashMap::new();
        for chunk in frontier.chunks(CHUNK) {
            let ph = placeholders(chunk.len());
            let mut statement = conn
                .prepare(&format!(
                    "SELECT t.parent_id, t.id, t.source_note_id, t.linked_note_ids
                     {LIVE} AND t.parent_id IN ({ph})
                     ORDER BY t.parent_id, t.position, t.id"
                ))
                .map_err(failed)?;
            let rows = statement
                .query_map(params_from_iter(chunk.iter()), |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        ChildRef {
                            id: row.get(1)?,
                            source: row.get(2)?,
                            linked: row.get(3)?,
                        },
                    ))
                })
                .map_err(failed)?;
            for row in rows {
                let (parent, child) = row.map_err(failed)?;
                by_parent.entry(parent).or_default().push(child);
            }
        }
        let mut next_frontier = Vec::new();
        for parent in &frontier {
            if let Some(children) = by_parent.remove(parent) {
                for child in children {
                    if seen_tasks.insert(child.id.clone()) {
                        push_note_refs(
                            child.source.as_deref(),
                            child.linked.as_deref(),
                            &mut seen_notes,
                            &mut notes,
                        );
                        next_frontier.push(child.id);
                    }
                }
            }
        }
        frontier = next_frontier;
    }

    Ok(notes)
}

/// Filters `found_ids` (in exact input order) to the live tasks (`LIVE`) that have NO linked
/// note surviving outside `deleting_notes` in `note_files`.
pub fn filter_carried_tasks(
    conn: &Connection,
    found_ids: &[&str],
    deleting_notes: &HashSet<String>,
) -> Result<Vec<String>, StorageError> {
    if found_ids.is_empty() {
        return Ok(Vec::new());
    }

    let mut live_links: HashMap<String, Vec<String>> = HashMap::with_capacity(found_ids.len());
    let mut candidate_notes: Vec<String> = Vec::new();
    let mut seen_candidates: HashSet<String> = HashSet::new();

    for chunk in found_ids.chunks(CHUNK) {
        let ph = placeholders(chunk.len());
        let mut statement = conn
            .prepare(&format!(
                "SELECT t.id, t.linked_note_ids {LIVE} AND t.id IN ({ph})"
            ))
            .map_err(failed)?;
        let rows = statement
            .query_map(params_from_iter(chunk.iter()), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
            })
            .map_err(failed)?;
        for row in rows {
            let (id, raw_linked) = row.map_err(failed)?;
            let linked = parse_string_array(raw_linked.as_deref());
            for note_id in &linked {
                if !deleting_notes.contains(note_id) && seen_candidates.insert(note_id.clone()) {
                    candidate_notes.push(note_id.clone());
                }
            }
            live_links.insert(id, linked);
        }
    }

    let mut surviving_notes: HashSet<String> = HashSet::new();
    if !candidate_notes.is_empty() {
        for chunk in candidate_notes.chunks(CHUNK) {
            let ph = placeholders(chunk.len());
            let mut statement = conn
                .prepare(&format!(
                    "SELECT note_id FROM note_files WHERE note_id IN ({ph})"
                ))
                .map_err(failed)?;
            let rows = statement
                .query_map(params_from_iter(chunk.iter()), |row| {
                    row.get::<_, String>(0)
                })
                .map_err(failed)?;
            for row in rows {
                surviving_notes.insert(row.map_err(failed)?);
            }
        }
    }

    let mut out = Vec::with_capacity(live_links.len());
    for &task_id in found_ids {
        let Some(linked) = live_links.get(task_id) else {
            continue;
        };
        let homed = linked
            .iter()
            .any(|note_id| !deleting_notes.contains(note_id) && surviving_notes.contains(note_id));
        if !homed {
            out.push(task_id.to_owned());
        }
    }
    Ok(out)
}

fn push_note_refs(
    source_note_id: Option<&str>,
    linked_note_ids: Option<&str>,
    seen: &mut HashSet<String>,
    out: &mut Vec<String>,
) {
    if let Some(source) = source_note_id.filter(|s| !s.is_empty())
        && seen.insert(source.to_owned())
    {
        out.push(source.to_owned());
    }
    for note_id in parse_string_array(linked_note_ids) {
        if seen.insert(note_id.clone()) {
            out.push(note_id);
        }
    }
}

fn parse_string_array(raw: Option<&str>) -> Vec<String> {
    let Some(raw) = raw else {
        return Vec::new();
    };
    if raw.is_empty() || raw == "[]" {
        return Vec::new();
    }
    match serde_json::from_str::<Value>(raw) {
        Ok(Value::Array(items)) => items
            .into_iter()
            .filter_map(|item| match item {
                Value::String(s) => Some(s),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn placeholders(count: usize) -> String {
    let mut s = String::with_capacity(count.saturating_mul(2));
    for i in 0..count {
        if i > 0 {
            s.push(',');
        }
        s.push('?');
    }
    s
}
