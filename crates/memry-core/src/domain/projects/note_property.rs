//! A markdown note's `project` property, projected onto its projects' `links`
//! (desktop's `reconcileNoteLinks`,
//! `apps/desktop/src/main/projections/projectors/note-project-links-projector.ts`).
//!
//! The property is the source of truth for a markdown note's membership
//! ([`super::links`] says why). Desktop re-derives the note's link rows from
//! it on every note write; here the property writer of
//! [`crate::domain::properties`] calls [`sync_links_from_property`] inside the
//! transaction of each note property write, so the note and the project
//! payloads it changes commit together.
//!
//! There is no synced-link memo: desktop keeps one because its link rows and
//! the project payload it pushes are two copies, while here the payload's
//! `links` array is the only copy. A project whose `links` already agree with
//! the property is not written, so an unchanged membership queues nothing.

use std::collections::HashMap;

use rusqlite::{Connection, params};
use serde_json::{Value, json};

use crate::api::errors::StorageError;
use crate::storage::repositories::Change;
use crate::sync::field_merge::PROJECT_SYNCABLE_FIELDS;
use crate::sync::outbox;

use super::super::notes::{failed, iso};
use super::super::tasks::edit_merged_in;
use super::ITEM_TYPE;
use super::links::{is_markdown_note, stored_links};
use super::write::mint_id;

/// Brings every project's `links` in line with `names`, the note's `project`
/// property as [`super::project_names`] reads it, and returns the projects it
/// wrote, each with its own outbox row. Runs inside the caller's transaction.
///
/// A name resolves case-insensitively to the oldest live project of that name,
/// archived ones included, folding case as desktop does ([`resolve`]); a name
/// that resolves to nothing links nothing. A
/// project gaining the note gets a `note` entry (position 0, unpinned); a
/// project losing it drops every entry for the note, whatever its item type (a
/// hub import may hold a markdown note as `file`). An entry that stays is left
/// as it is, so its `position` and `pinned` survive. A note that is not a live
/// markdown note changes nothing. A project whose payload this build cannot
/// read or edit is rolled back to its savepoint and logged, never an error,
/// so the note's own write still commits.
pub fn sync_links_from_property(
    tx: &Connection,
    note_id: &str,
    names: &[String],
    device_id: &str,
    now_ms: i64,
) -> Result<Vec<String>, StorageError> {
    if !is_markdown_note(tx, note_id)? {
        return Ok(Vec::new());
    }
    let desired = resolve(tx, names)?;
    let mut candidates = desired.clone();
    for project_id in linked_projects(tx, note_id)? {
        if !candidates.contains(&project_id) {
            candidates.push(project_id);
        }
    }

    let mut written = Vec::new();
    for project_id in candidates {
        tx.execute_batch("SAVEPOINT note_project_links")
            .map_err(failed)?;
        let outcome = sync_project(tx, &project_id, note_id, &desired, device_id, now_ms);
        let end = match &outcome {
            Ok(_) => "RELEASE note_project_links",
            Err(_) => "ROLLBACK TO note_project_links; RELEASE note_project_links",
        };
        tx.execute_batch(end).map_err(failed)?;
        match outcome {
            Ok(true) => written.push(project_id),
            Ok(false) => {}
            // Desktop's projector catches and logs a failed reconcile
            // (`note-project-links-projector.ts`): a project this build cannot
            // read or edit must not fail the note's own write, and the other
            // projects still follow the property.
            Err(error) => eprintln!(
                "memry-core: project links of {project_id} not synced from note {note_id}'s \
                 project property: {error}"
            ),
        }
    }
    Ok(written)
}

/// Adds or drops the note's entries in one project's `links` when they
/// disagree with `desired`; `Ok(true)` when it wrote the project.
fn sync_project(
    tx: &Connection,
    project_id: &str,
    note_id: &str,
    desired: &[String],
    device_id: &str,
    now_ms: i64,
) -> Result<bool, StorageError> {
    let mut entries = stored_links(tx, project_id)?;
    let names_note = |entry: &Value| entry.get("itemId").and_then(Value::as_str) == Some(note_id);
    let linked = entries.iter().any(names_note);
    let wanted = desired.iter().any(|id| id == project_id);
    if wanted == linked {
        return Ok(false);
    }
    if wanted {
        entries.push(json!({
            "id": mint_id(),
            "projectId": project_id,
            "itemType": "note",
            "itemId": note_id,
            "position": 0,
            "pinned": 0,
            "createdAt": iso(now_ms)?,
        }));
    } else {
        entries.retain(|entry| !names_note(entry));
    }
    edit_merged_in(
        tx,
        ITEM_TYPE,
        &PROJECT_SYNCABLE_FIELDS,
        project_id,
        vec![("links", Change::Set(Value::Array(entries)))],
        device_id,
        now_ms,
    )?;
    outbox::enqueue(tx, &outbox::Change::upsert(ITEM_TYPE, project_id), now_ms)?;
    Ok(true)
}

/// The project ids `names` resolve to, in name order, each once
/// ([`ProjectsByName::resolve`]).
fn resolve(conn: &Connection, names: &[String]) -> Result<Vec<String>, StorageError> {
    if names.is_empty() {
        return Ok(Vec::new());
    }
    Ok(ProjectsByName::read(conn)?.resolve(names))
}

/// The live projects, archived ones included, as a `project` name resolves to
/// them: one read for any number of notes (desktop's open-time link repair).
pub struct ProjectsByName(HashMap<String, String>);

impl ProjectsByName {
    pub fn read(conn: &Connection) -> Result<Self, StorageError> {
        let mut statement = conn
            .prepare(
                "SELECT id, name FROM projects WHERE deleted_at IS NULL
                  ORDER BY created_at, id",
            )
            .map_err(failed)?;
        let rows = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(failed)?;
        let mut by_name = HashMap::new();
        for row in rows {
            let (id, name) = row.map_err(failed)?;
            by_name.entry(name.to_ascii_lowercase()).or_insert(id);
        }
        Ok(Self(by_name))
    }

    /// The project ids `names` resolve to, in name order, each once
    /// (`resolveNamedProjects`: oldest first, so a later duplicate name loses).
    ///
    /// Desktop's `listProjectsByNames` (`queries/projects.ts:917`) matches SQLite's
    /// `lower(name)`, which folds ASCII only, against each name JavaScript's
    /// `toLowerCase` folded. So a project named with a non-ASCII capital ("Über")
    /// never matches, and "über" matches "Über" in the property.
    pub fn resolve(&self, names: &[String]) -> Vec<String> {
        let mut ids: Vec<String> = Vec::new();
        for name in names {
            if let Some(id) = self.0.get(&name.to_lowercase())
                && !ids.contains(id)
            {
                ids.push(id.clone());
            }
        }
        ids
    }
}

/// The live projects with a projected link to `note_id`, of any item type.
fn linked_projects(conn: &Connection, note_id: &str) -> Result<Vec<String>, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT DISTINCT l.project_id
               FROM project_links l
               JOIN projects p ON p.id = l.project_id
              WHERE l.item_id = ?1 AND l.deleted_at IS NULL AND p.deleted_at IS NULL
              ORDER BY l.project_id",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![note_id], |row| row.get(0))
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}
