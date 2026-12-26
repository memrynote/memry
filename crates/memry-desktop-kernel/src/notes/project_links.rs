//! The open's repair of markdown notes' project links (#5348.3). A note's file owns its
//! `project` property. The record holds a copy, and the projects' links are projected from
//! that copy ([`memry_core::domain::projects::sync_links_from_property`]).
//!
//! An app edit stamps the note's row before its record mirror (`vault::app_edit`, "the document
//! first, then the file, then the row", then the caller's `landed`), so a crash between the two
//! leaves a file its row names, which no later walk reads again, and a record and links that
//! never heard of the edit: the link is lost for good. Electron has the same window: it writes
//! the file and its rows (`apps/desktop/src/main/vault/notes-crud.ts:841`, `:866`) before the
//! links follow (`apps/desktop/src/main/notes/entity-properties.ts:73-76`), with no repair, so
//! vaults it damaged come to this app damaged too.
//!
//! Once each open's index build ended, the index holds every note file's `project` as read
//! ([`NoteIndex::wait_built`]). Each note's names are resolved to projects as the projection
//! resolves them ([`memry_core::domain::projects::ProjectsByName`]), so a name no live project has
//! (a deleted one, or free text that never named one) drops out and costs nothing. A markdown note
//! whose resolved projects differ from its links is a candidate, and only candidates are read. Each
//! one's file is taken again under the rows' lane, as an outside edit is, measured against its
//! baseline ([`memry_core::domain::properties::retaken`]): the record takes what the file changed
//! since it last took it, and its links follow. A value a pull brought in that the write-back has
//! not written yet stays, because the file did not change it. A note with no baseline is skipped
//! and counted: taking its whole file would put back a key a pull removed. Nothing writes a note
//! file, and nothing makes a project. A second run finds the record already holding what the file
//! says, and writes nothing.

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
    /// Markdown notes whose file names other live projects than their links.
    pub candidates: usize,
    /// Notes whose record took a `project` value from its file again, and whose links followed.
    pub retaken: usize,
    /// Candidates with no property baseline, left as they are.
    pub no_baseline: usize,
    /// Candidates the lane kept for now (an edit of the file not taken yet, a document ahead of
    /// its file): the next open checks them again.
    pub kept: usize,
    /// Notes whose file names a project no live project has: never made, never read.
    pub unresolved: usize,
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

/// Takes again the file of each markdown note whose links differ from the live projects the
/// index's reading of its file resolves to. `cancelled` is checked between notes.
pub fn repair(
    tier: &Arc<VaultTier>,
    open: &OpenVault,
    tasks: &TaskStore,
    cancelled: &dyn Fn() -> bool,
) -> Result<Repaired, NotesError> {
    let mut done = Repaired::default();
    let (by_name, links) = tasks.note_project_links()?;
    let mut read: HashMap<String, BTreeSet<String>> = HashMap::new();
    for (id, text) in open.search.property_values(PROJECT_PROPERTY_KEY)? {
        let names = project_names(Some(&Value::String(text)));
        let resolved = by_name.resolve(&names);
        if resolved.len() < names.len() {
            done.unresolved += 1;
        }
        if !resolved.is_empty() {
            read.insert(id, resolved.into_iter().collect());
        }
    }
    let mut linked: HashMap<String, BTreeSet<String>> = HashMap::new();
    for (id, project_id) in links {
        linked.entry(id).or_default().insert(project_id);
    }
    let candidates: BTreeSet<&String> = read
        .keys()
        .chain(linked.keys())
        .filter(|id| read.get(*id) != linked.get(*id))
        .collect();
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
        let (retaken, no_baseline) = (Cell::new(false), Cell::new(false));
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
                    no_baseline.set(writer.file_properties_retaken(id, after)?.is_none());
                    retaken.set(record_project(&notes, id)? != before);
                    // A note event when the record changed, so a window showing it reads again.
                    Ok(retaken.get())
                },
                &mut || {},
            )
        })?;
        done.retaken += usize::from(retaken.get());
        done.no_baseline += usize::from(no_baseline.get());
        match (edited, file.into_inner()) {
            (Edited::Kept(kept), _) => {
                done.kept += 1;
                tracing::info!(scope = SCOPE, note_id = %id, ?kept, "left to the next open");
            }
            (_, None) => tracing::info!(
                scope = SCOPE,
                note_id = %id,
                "the file's frontmatter does not read as a map; its record and links stay"
            ),
            (_, Some(_)) => {}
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
