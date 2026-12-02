//! The open's repair of markdown notes' project links (#5348.3). A note's file owns its
//! `project` property; the record holds a copy, and the projects' links are projected from
//! that copy ([`memry_core::domain::projects::sync_links_from_property`]).
//!
//! A property edit writes the file, then the row's hashes, then the record, under the rows'
//! lane (`vault::app_edit`, "the document first, then the file, then the row", and the
//! caller's mirror after it). A crash after the row and before the record leaves a file that
//! its row names, so no later walk takes it, and a record and links that never heard of the
//! edit: the link is lost for good. Electron also writes the file before its rows and links
//! (`apps/desktop/src/main/vault/notes-crud.ts:841`, then `:866`;
//! `notes/entity-properties.ts:73-76`), and has no repair of a lost link (#5348.3).
//!
//! Once each open's index build ended, the index holds every note file's `project` as read
//! ([`NoteIndex::wait_built`]). A markdown note whose file names other projects than the ones
//! it is linked to is a candidate, and only candidates are read. Each one's file is taken again
//! under the rows' lane, as an outside edit is: the record takes what the file changed since
//! it last took it ([`memry_core::domain::properties::taken`]), and its links follow. So a
//! value a pull brought in that the write-back has not written yet stays: the file did not
//! change it. Nothing writes a note file. A name that resolves to no live project (a deleted
//! one, or one never made) links nothing and is reported: the repair never makes a project. A
//! second run finds the record already holding what the file says, and writes nothing.

use std::cell::{Cell, RefCell};
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use memry_core::api::note_files::NoteFiles;
use memry_core::api::task_store::TaskStore;
use memry_core::domain::projects::{PROJECT_PROPERTY_KEY, project_names};
use serde_json::{Map, Value};

use super::error::NotesError;
use super::index::NoteIndex;
use super::properties::{definition_types, text_values};
use super::write_order::WriteOrder;
use crate::session::{OpenVault, Session};
use crate::vault::app_edit::{AppEdit, Edited, Precondition};
use crate::vault::consumer::{ChangeSource, VaultTier};

const SCOPE: &str = "project_links";

/// What one repair did. Counts only: note titles and project names are user content.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Repaired {
    /// Markdown notes whose file names other projects than their links.
    pub candidates: usize,
    /// Notes whose record took a `project` value from its file again, and whose links followed.
    pub retaken: usize,
    /// Notes whose file names a project no live project has: reported, never made.
    pub unresolved: usize,
    /// Notes the lane kept for now (an edit of the file not taken yet, a document ahead of its
    /// file): the next open checks them again.
    pub kept: usize,
}

/// Runs [`repair`] in the background of every open, once the open's index build ended.
pub(super) fn register(index: &Arc<NoteIndex>, tier: &Arc<VaultTier>, session: &Session) {
    let (index, tier) = (index.clone(), tier.clone());
    session.on_background(
        "project-link-repair",
        Arc::new(move |open, cancel| {
            if cancel.is_cancelled() || !index.wait_built(&|| cancel.is_cancelled()) {
                return Ok(());
            }
            let tasks = open
                .vault
                .task_store(&tier.store())
                .map_err(|error| format!("project links were not checked: {error}"))?;
            let done = repair(&tier, open, &tasks, &|| cancel.is_cancelled())
                .map_err(|error| format!("project links were not repaired: {error}"))?;
            if done != Repaired::default() {
                tracing::info!(
                    scope = SCOPE,
                    ?done,
                    "project links checked against note files"
                );
            }
            Ok(())
        }),
    );
}

/// Takes the file of each markdown note whose links disagree with what the index read of its
/// file again, then reports the notes whose file still names a project no live project has.
/// `cancelled` is checked between notes.
pub fn repair(
    tier: &Arc<VaultTier>,
    open: &OpenVault,
    tasks: &TaskStore,
    cancelled: &dyn Fn() -> bool,
) -> Result<Repaired, NotesError> {
    let read = by_note(
        open.search
            .property_values(PROJECT_PROPERTY_KEY)?
            .into_iter()
            .map(|(id, text)| (id, project_names(Some(&Value::String(text))))),
    );
    let linked = by_note(grouped(tasks.markdown_note_project_names()?));
    let candidates: BTreeSet<&String> = read
        .keys()
        .chain(linked.keys())
        .filter(|id| read.get(*id) != linked.get(*id))
        .collect();
    let mut done = Repaired::default();
    if candidates.is_empty() {
        return Ok(done);
    }
    let edit = AppEdit::new(tier, open)?;
    let writer = tier.device().notes_writer(&open.vault)?;
    let types = definition_types(&open.path, &open.vault, tier.device());
    let notes = open.vault.note_files();
    // The rows' lane, which `run_then` holds from the read to the take, keeps the app's edits
    // and the consumer's takes of the same file out: this turn only orders the repair's own.
    let order = WriteOrder::default();
    let mut taken = HashMap::new();
    for id in candidates {
        if cancelled() {
            break;
        }
        // A journal day, or a note gone since: nothing to link.
        if !notes
            .listed_by_id(id)?
            .is_some_and(|note| note.file_type == "markdown")
        {
            continue;
        }
        done.candidates += 1;
        let file = RefCell::new(None::<Map<String, Value>>);
        let retaken = Cell::new(false);
        let edited = order.run(id, |turn| {
            edit.run_then(
                turn,
                Precondition::Held,
                ChangeSource::AppEdit,
                |text| {
                    *file.borrow_mut() = text_values(text, &types);
                    Ok::<_, NotesError>(None)
                },
                || {
                    let Some(after) = file.borrow().clone() else {
                        return Ok(false);
                    };
                    let before = record_project(&notes, id)?;
                    writer.file_properties_taken(id, None, after)?;
                    retaken.set(record_project(&notes, id)? != before);
                    // A note event when the record changed, so a window showing it reads again.
                    Ok(retaken.get())
                },
                &mut || {},
            )
        })?;
        if retaken.get() {
            done.retaken += 1;
        }
        match (edited, file.into_inner()) {
            (Edited::Kept(kept), _) => {
                done.kept += 1;
                tracing::info!(scope = SCOPE, note_id = %id, ?kept, "left to the next open");
            }
            (_, Some(values)) => {
                taken.insert(
                    id.clone(),
                    folded(project_names(values.get(PROJECT_PROPERTY_KEY))),
                );
            }
            (_, None) => tracing::info!(
                scope = SCOPE,
                note_id = %id,
                "the file's frontmatter does not read as a map; its record and links stay"
            ),
        }
    }
    let linked = by_note(grouped(tasks.markdown_note_project_names()?));
    for (id, names) in taken {
        if linked.get(&id).cloned().unwrap_or_default() != names {
            done.unresolved += 1;
            tracing::warn!(
                scope = SCOPE,
                note_id = %id,
                "the note's links still differ from its file: a name no live project has links nothing"
            );
        }
    }
    Ok(done)
}

/// The record's `project` value of the live note `id`.
fn record_project(notes: &NoteFiles, id: &str) -> Result<Option<Value>, NotesError> {
    Ok(notes
        .listed_by_id(id)?
        .and_then(|note| note.properties.get(PROJECT_PROPERTY_KEY).cloned()))
}

/// `(note id, project name)` rows as each note's names.
fn grouped(rows: Vec<(String, String)>) -> impl Iterator<Item = (String, Vec<String>)> {
    let mut by_note: HashMap<String, Vec<String>> = HashMap::new();
    for (id, name) in rows {
        by_note.entry(id).or_default().push(name);
    }
    by_note.into_iter()
}

/// Each note's names, folded as the projection matches them; a note naming none is left out,
/// so it compares equal to a note with no row.
fn by_note(
    notes: impl Iterator<Item = (String, Vec<String>)>,
) -> HashMap<String, BTreeSet<String>> {
    notes
        .map(|(id, names)| (id, folded(names)))
        .filter(|(_, names)| !names.is_empty())
        .collect()
}

fn folded(names: Vec<String>) -> BTreeSet<String> {
    names
        .iter()
        .map(|name| name.trim().to_lowercase())
        .collect()
}
