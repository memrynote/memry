//! The project hub's resolved contents and an item's projects: desktop's
//! `getProjectContents` and `getProjectsForItem`
//! (`apps/desktop/src/main/database/queries/projects.ts:720,869`).
//!
//! A link whose target is gone (a deleted note or event, or one this device
//! never received) resolves to nothing and is dropped, as desktop's inner join
//! drops it, so every entry is renderable. The links are read from the
//! verbatim payload ([`super::links`]) because `pinned` is a number on the
//! wire and the projected column only carries booleans; the targets are read
//! from the `notes`, `note_files` and `calendar_events` projections.

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, params, params_from_iter};

use crate::api::errors::StorageError;
use crate::storage::repositories::instants;

use super::super::notes::failed;
use super::get;
use super::links::{ProjectLink, links_of_live, links_of_live_many};

/// Maximum ids bound in one `IN (?, ...)` chunk, well below SQLite's variable cap.
const ID_CHUNK_SIZE: usize = 500;

/// A markdown note linked to a project (`ProjectLinkedNote`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkedNote {
    pub id: String,
    pub title: String,
    pub emoji: Option<String>,
    pub icon_color: Option<String>,
    /// Vault-relative path from `note_files`; `None` when this device has no file row for it.
    pub path: Option<String>,
    /// ISO 8601; `None` when the note carries no readable `modifiedAt`.
    pub modified_at: Option<String>,
    pub pinned: bool,
}

/// A note that is not markdown, linked to a project (`ProjectLinkedFile`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkedFile {
    pub id: String,
    pub title: String,
    pub file_type: String,
    pub mime_type: Option<String>,
    /// From the device-local `note_files` row; `None` where the vault tier
    /// has not read the file (every phone).
    pub file_size: Option<i64>,
    /// Vault-relative path from `note_files`; `None` when this device has no file row for it.
    pub path: Option<String>,
    pub modified_at: Option<String>,
}

/// A calendar event linked to a project (`ProjectLinkedEvent`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LinkedEvent {
    pub id: String,
    pub title: String,
    pub start_at: String,
    pub end_at: Option<String>,
    pub is_all_day: bool,
}

/// Everything a project links to (`ProjectContents`). Desktop's `counts` are
/// the three lengths.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProjectContents {
    pub notes: Vec<LinkedNote>,
    pub files: Vec<LinkedFile>,
    pub events: Vec<LinkedEvent>,
}

/// A project an item belongs to (`ProjectRef`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectRef {
    pub id: String,
    pub name: String,
    pub color: String,
    pub icon: Option<String>,
}

/// Resolves a project's links (`getProjectContents`).
///
/// A `note` or `file` link resolves against the note row and lands by the
/// row's `file_type`, never the link's `item_type`: markdown is a note,
/// anything else a file. Notes and files are ordered by link position then
/// title, events by start. An unknown or deleted project has no contents, as
/// desktop's queries return none for it.
pub fn contents(conn: &Connection, project_id: &str) -> Result<ProjectContents, StorageError> {
    if get(conn, project_id)?.is_none() {
        return Ok(ProjectContents::default());
    }
    let project_links = links_of_live(conn, project_id)?;
    let (note_ids, event_ids) = collect_target_ids(std::iter::once(project_links.as_slice()));
    let notes_map = note_rows_by_ids(conn, &note_ids)?;
    let events_map = events_by_ids(conn, &event_ids)?;
    Ok(assemble_contents(&project_links, &notes_map, &events_map))
}

/// Resolves links for every live project in `project_ids` in batched queries.
/// Unknown or deleted projects are omitted from the returned map.
pub fn contents_many(
    conn: &Connection,
    project_ids: &[&str],
) -> Result<HashMap<String, ProjectContents>, StorageError> {
    if project_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let mut seen = HashSet::with_capacity(project_ids.len());
    let unique: Vec<&str> = project_ids
        .iter()
        .copied()
        .filter(|id| seen.insert(*id))
        .collect();
    let links_by_project = links_of_live_many(conn, &unique)?;
    let (note_ids, event_ids) = collect_target_ids(links_by_project.values().map(Vec::as_slice));
    let notes_map = note_rows_by_ids(conn, &note_ids)?;
    let events_map = events_by_ids(conn, &event_ids)?;
    Ok(links_by_project
        .into_iter()
        .map(|(project_id, project_links)| {
            let resolved = assemble_contents(&project_links, &notes_map, &events_map);
            (project_id, resolved)
        })
        .collect())
}

fn collect_target_ids<'a>(
    link_sets: impl Iterator<Item = &'a [ProjectLink]>,
) -> (Vec<&'a str>, Vec<&'a str>) {
    let mut note_seen = HashSet::new();
    let mut event_seen = HashSet::new();
    let mut note_ids = Vec::new();
    let mut event_ids = Vec::new();
    for set in link_sets {
        for link in set {
            match link.item_type.as_str() {
                "note" | "file" if note_seen.insert(link.item_id.as_str()) => {
                    note_ids.push(link.item_id.as_str());
                }
                "calendar_event" if event_seen.insert(link.item_id.as_str()) => {
                    event_ids.push(link.item_id.as_str());
                }
                _ => {}
            }
        }
    }
    (note_ids, event_ids)
}

fn assemble_contents(
    project_links: &[ProjectLink],
    notes_map: &HashMap<String, NoteRow>,
    events_map: &HashMap<String, LinkedEvent>,
) -> ProjectContents {
    let mut note_rows: Vec<(i64, bool, &NoteRow)> = Vec::new();
    let mut events: Vec<LinkedEvent> = Vec::new();
    for link in project_links {
        match link.item_type.as_str() {
            "note" | "file" => {
                if let Some(row) = notes_map.get(&link.item_id) {
                    note_rows.push((link.position, link.pinned, row));
                }
            }
            "calendar_event" => {
                if let Some(ev) = events_map.get(&link.item_id) {
                    events.push(ev.clone());
                }
            }
            _ => {}
        }
    }
    // Stable sorts: equal keys keep the links' order.
    note_rows.sort_by(|a, b| (a.0, &a.2.title).cmp(&(b.0, &b.2.title)));
    events.sort_by(|a, b| a.start_at.cmp(&b.start_at));

    let mut contents = ProjectContents {
        events,
        ..ProjectContents::default()
    };
    for (_, pinned, row) in note_rows {
        if row.file_type == "markdown" {
            contents.notes.push(LinkedNote {
                id: row.id.clone(),
                title: row.title.clone(),
                emoji: row.emoji.clone(),
                icon_color: row.icon_color.clone(),
                path: row.path.clone(),
                modified_at: row.modified_at.clone(),
                pinned,
            });
        } else {
            contents.files.push(LinkedFile {
                id: row.id.clone(),
                title: row.title.clone(),
                file_type: row.file_type.clone(),
                mime_type: row.mime_type.clone(),
                file_size: row.file_size,
                path: row.path.clone(),
                modified_at: row.modified_at.clone(),
            });
        }
    }
    contents
}

/// The live projects an item is linked to (`getProjectsForItem`), oldest link
/// first with the link id as the tiebreak: a caller showing one project
/// treats the first as the item's, so the order must not move. The item type
/// matches exactly, as desktop matches it.
pub fn projects_for_item(
    conn: &Connection,
    item_type: &str,
    item_id: &str,
) -> Result<Vec<ProjectRef>, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT p.id, p.name, p.color, p.icon
               FROM project_links l
               JOIN projects p ON p.id = l.project_id AND p.deleted_at IS NULL
              WHERE l.item_type = ?1 AND l.item_id = ?2 AND l.deleted_at IS NULL
              ORDER BY l.created_at, l.id",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![item_type, item_id], |row| {
            Ok(ProjectRef {
                id: row.get(0)?,
                name: row.get(1)?,
                color: row.get(2)?,
                icon: row.get(3)?,
            })
        })
        .map_err(failed)?;
    let mut projects = Vec::new();
    for row in rows {
        projects.push(row.map_err(failed)?);
    }
    Ok(projects)
}

/// Names of every live project (archived included) among `ids`, in chunked `IN (...)` queries.
pub fn names_by_ids(
    conn: &Connection,
    ids: &[&str],
) -> Result<HashMap<String, String>, StorageError> {
    let mut out = HashMap::new();
    if ids.is_empty() {
        return Ok(out);
    }
    for chunk in ids.chunks(ID_CHUNK_SIZE) {
        let ph = placeholder_list(chunk.len());
        let mut statement = conn
            .prepare(&format!(
                "SELECT id, name FROM projects WHERE id IN ({ph}) AND deleted_at IS NULL"
            ))
            .map_err(failed)?;
        let rows = statement
            .query_map(params_from_iter(chunk.iter()), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(failed)?;
        for row in rows {
            let (id, name) = row.map_err(failed)?;
            out.insert(id, name);
        }
    }
    Ok(out)
}

struct NoteRow {
    id: String,
    title: String,
    emoji: Option<String>,
    icon_color: Option<String>,
    file_type: String,
    mime_type: Option<String>,
    file_size: Option<i64>,
    modified_at: Option<String>,
    path: Option<String>,
}

fn note_rows_by_ids(
    conn: &Connection,
    note_ids: &[&str],
) -> Result<HashMap<String, NoteRow>, StorageError> {
    let mut out = HashMap::with_capacity(note_ids.len());
    if note_ids.is_empty() {
        return Ok(out);
    }
    for chunk in note_ids.chunks(ID_CHUNK_SIZE) {
        let ph = placeholder_list(chunk.len());
        let mut statement = conn
            .prepare(&format!(
                "SELECT n.id, n.title, n.emoji, ic.icon_color, n.file_type, n.mime_type,
                        f.file_size, n.modified_at, f.path
                   FROM notes n
                   LEFT JOIN item_icon_colors ic ON ic.item_type = 'note' AND ic.item_id = n.id
                   LEFT JOIN note_files f ON f.note_id = n.id
                  WHERE n.id IN ({ph}) AND n.deleted_at IS NULL"
            ))
            .map_err(failed)?;
        let rows = statement
            .query_map(params_from_iter(chunk.iter()), |row| {
                Ok(NoteRow {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    emoji: row.get(2)?,
                    icon_color: row
                        .get::<_, Option<String>>(3)?
                        .filter(|color| !color.is_empty()),
                    file_type: row.get(4)?,
                    mime_type: row.get(5)?,
                    file_size: row.get(6)?,
                    modified_at: row.get::<_, Option<i64>>(7)?.and_then(instants::to_iso8601),
                    path: row.get(8)?,
                })
            })
            .map_err(failed)?;
        for row in rows {
            let row = row.map_err(failed)?;
            out.insert(row.id.clone(), row);
        }
    }
    Ok(out)
}

fn events_by_ids(
    conn: &Connection,
    event_ids: &[&str],
) -> Result<HashMap<String, LinkedEvent>, StorageError> {
    let mut out = HashMap::with_capacity(event_ids.len());
    if event_ids.is_empty() {
        return Ok(out);
    }
    for chunk in event_ids.chunks(ID_CHUNK_SIZE) {
        let ph = placeholder_list(chunk.len());
        let mut statement = conn
            .prepare(&format!(
                "SELECT id, title, start_at, end_at, is_all_day
                   FROM calendar_events
                  WHERE id IN ({ph}) AND deleted_at IS NULL"
            ))
            .map_err(failed)?;
        let rows = statement
            .query_map(params_from_iter(chunk.iter()), |row| {
                Ok(LinkedEvent {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    start_at: row.get(2)?,
                    end_at: row.get(3)?,
                    is_all_day: row.get::<_, i64>(4)? != 0,
                })
            })
            .map_err(failed)?;
        for row in rows {
            let ev = row.map_err(failed)?;
            out.insert(ev.id.clone(), ev);
        }
    }
    Ok(out)
}

fn placeholder_list(count: usize) -> String {
    let mut out = String::with_capacity(count.saturating_mul(2));
    for i in 0..count {
        if i > 0 {
            out.push(',');
        }
        out.push('?');
    }
    out
}
