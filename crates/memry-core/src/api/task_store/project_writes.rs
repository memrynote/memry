//! The project commands of desktop's `tasks:project-*` handlers on [`TaskStore`]. Each write is
//! core's [`projects`] write: one transaction per project write with its outbox row and its field
//! clocks ticked. A write that changes linked markdown notes or the project's tasks writes each
//! of them through its own type's path, after or before the project as [`projects`] orders them.
//! A linked markdown note's `project` names are the exception: desktop writes them into the
//! note's file through its property writer, so these writes answer them as [`NoteNames`] and
//! leave the note's record to that writer.

use std::collections::HashMap;

use rusqlite::{Connection, params};

use super::TaskStore;
use crate::api::errors::StorageError;
use crate::api::tasks_write::{after, now_ms, source_notes};
use crate::domain::notes::{self, failed};
use crate::domain::projects::{
    self, LinkItemType, NameEdit, NewProject, Project, ProjectContents, ProjectEdit, ProjectLink,
    ProjectRef, ProjectSummary, ProjectsByName, Status, TaskDisposition,
};
use crate::domain::tasks::{self, Removed, TaskWrite};
use crate::storage::nested_tx;
use crate::storage::repositories::{StoredPayload, instants, sync_items};
use crate::sync::outbox::Durable;

/// `projects::create` or `projects::create_as_written`.
type CreateProject =
    fn(&Connection, &NewProject<'_>, &str, i64) -> Result<Durable<String>, StorageError>;

/// Why a project write did not land, answered by desktop as `{ success: false, error }`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProjectRefusal {
    /// No live project has the id (`Project not found`).
    NotFound,
    /// The Inbox cannot be archived or deleted (`archiveProject`, `deleteProject` throw).
    Inbox,
}

/// A project with the two stamps desktop's `Project` carries and core's [`Project`] does not.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredProject {
    pub project: Project,
    /// ISO 8601; `None` when the row carries no readable stamp.
    pub created_at: Option<String>,
    pub modified_at: Option<String>,
}

type Answer<T> = Result<Result<T, ProjectRefusal>, StorageError>;
type ProjectAndStatuses = (StoredProject, Vec<Status>);

/// The linked markdown notes a landed project write leaves for desktop's property writer, and
/// what it does to each note's `project` names (`writeNames`, `propagateProjectRename`,
/// `propagateProjectDelete`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoteNames {
    pub note_ids: Vec<String>,
    pub edit: NameEdit,
}

impl TaskStore {
    /// `tasks:project-list` (`getProjectsWithStats`): the projects that are not archived, in
    /// position order, each with its task counts on `today` (`YYYY-MM-DD`).
    pub fn projects(
        &self,
        today: &str,
    ) -> Result<Vec<(StoredProject, ProjectSummary)>, StorageError> {
        self.db.read_blocking(|conn| {
            let summaries = projects::summaries(conn, false, today)?;
            projects::list(conn, false)?
                .into_iter()
                .map(|project| {
                    let summary = summaries
                        .iter()
                        .find(|summary| summary.project_id == project.id)
                        .cloned()
                        .unwrap_or_else(|| ProjectSummary {
                            project_id: project.id.clone(),
                            task_count: 0,
                            completed_count: 0,
                            overdue_count: 0,
                        });
                    Ok((stored(conn, project)?, summary))
                })
                .collect()
        })
    }

    /// Every live project, archived ones included, in position order (`getProjects` with its
    /// archived rows), with no task counts.
    pub fn all_projects(&self) -> Result<Vec<StoredProject>, StorageError> {
        self.db.read_blocking(|conn| {
            projects::list(conn, true)?
                .into_iter()
                .map(|project| stored(conn, project))
                .collect()
        })
    }

    /// `tasks:project-get` (`getProjectWithStatuses`), archived or not.
    pub fn project(&self, id: &str) -> Result<Option<(StoredProject, Vec<Status>)>, StorageError> {
        self.db.read_blocking(|conn| with_statuses(conn, id))
    }

    /// `tasks:project-create` (`createProject`): the new project with its statuses.
    pub fn create_project(
        &self,
        project: NewProject<'_>,
    ) -> Result<(StoredProject, Vec<Status>), StorageError> {
        self.created_project(project, projects::create)
    }

    /// [`Self::create_project`] as Electron's importers call `createProject`: names past the
    /// command bounds land as written ([`projects::create_as_written`]).
    pub fn create_project_as_written(
        &self,
        project: NewProject<'_>,
    ) -> Result<(StoredProject, Vec<Status>), StorageError> {
        self.created_project(project, projects::create_as_written)
    }

    fn created_project(
        &self,
        project: NewProject<'_>,
        create: CreateProject,
    ) -> Result<(StoredProject, Vec<Status>), StorageError> {
        self.project_write(move |conn, device, now| {
            let id = create(conn, &project, device, now)?.acknowledge();
            with_statuses(conn, &id)?.ok_or_else(|| StorageError::Failed {
                what: format!("project {id} not found after create"),
            })
        })
    }

    /// `tasks:project-update` (`updateProject` with `reconcileProjectStatuses`); a rename
    /// answers the linked markdown notes it renames in ([`NoteNames`]).
    pub fn update_project(
        &self,
        id: &str,
        edit: ProjectEdit<'_>,
    ) -> Answer<(ProjectAndStatuses, Option<NoteNames>)> {
        let landed = self.live_write(id, move |conn, device, now| {
            let before = projects::targets(conn, id)?;
            projects::update_leaving_notes(conn, id, &edit, device, now)?
                .map(|written| written.acknowledge());
            Ok(Ok(before.and_then(|before| {
                let to = edit.name.filter(|name| *name != before.name)?;
                Some(NoteNames {
                    note_ids: before.note_ids,
                    edit: NameEdit::Rename {
                        from: before.name,
                        to: to.to_owned(),
                    },
                })
            })))
        })?;
        let notes = match landed {
            Ok(notes) => notes,
            Err(refusal) => return Ok(Err(refusal)),
        };
        Ok(self.then_read(id, Ok(()))?.map(|project| (project, notes)))
    }

    /// `tasks:project-archive` (`archiveProject`). Archiving an archived project keeps its first
    /// `archivedAt` and writes nothing.
    pub fn archive_project(&self, id: &str) -> Answer<()> {
        self.live_write(id, move |conn, device, now| {
            if projects::get(conn, id)?.is_some_and(|project| project.is_inbox) {
                return Ok(Err(ProjectRefusal::Inbox));
            }
            projects::set_archived(conn, id, true, device, now)?.map(|w| w.acknowledge());
            Ok(Ok(()))
        })
    }

    /// `unarchiveProject`. Unarchiving a project that is not archived writes nothing.
    pub fn unarchive_project(&self, id: &str) -> Answer<()> {
        self.live_write(id, move |conn, device, now| {
            projects::set_archived(conn, id, false, device, now)?.map(|w| w.acknowledge());
            Ok(Ok(()))
        })
    }

    /// `tasks:project-delete` (`deleteProject`): every live task of the project is deleted
    /// (parents first), then the project is tombstoned and its name leaves each linked markdown
    /// note ([`NoteNames`]). Answers the task deletions with their last payloads, after
    /// [`TaskStore::bookkeep`]'s bookkeeping. A project no vault holds deletes nothing and still
    /// succeeds, as desktop's does.
    pub fn delete_project(&self, id: &str) -> Answer<(TaskWrite, Option<NoteNames>)> {
        self.project_write(move |conn, device, now| {
            let (result, status_notes) = {
                let tx = nested_tx::begin(conn).map_err(failed)?;
                let Some(targets) = projects::targets(&tx, id)? else {
                    return Ok(Ok((TaskWrite::default(), None)));
                };
                if projects::get(&tx, id)?.is_some_and(|project| project.is_inbox) {
                    return Ok(Err(ProjectRefusal::Inbox));
                }
                let before = source_notes(&tx)?;
                let removed = live_tasks(&tx, id)?;
                projects::delete_leaving_notes(&tx, id, TaskDisposition::Delete, device, now)?
                    .acknowledge();
                let mut write = TaskWrite::default();
                for task in removed {
                    if !is_live(&tx, &task.task_id)? {
                        write.deleted.push(task.task_id.clone());
                        write.removed.push(task);
                    }
                }
                let (_, status_notes) = after(&tx, &write, &before, device, now);
                tx.commit().map_err(failed)?;
                let notes = NoteNames {
                    note_ids: targets.note_ids,
                    edit: NameEdit::Remove(targets.name),
                };
                ((write, Some(notes)), status_notes)
            };
            self.follow.reached(status_notes);
            Ok(Ok(result))
        })
    }

    /// `tasks:project-reorder` (`reorderProjects`): each live project takes its position, one
    /// write per project; an id no vault holds is skipped, as desktop's update matches no row.
    /// Answers the ids that are live, in the order given.
    pub fn reorder_projects(
        &self,
        ids: &[String],
        positions: &[i64],
    ) -> Result<Vec<String>, StorageError> {
        self.project_write(move |conn, device, now| {
            let mut live = Vec::new();
            for (id, position) in ids.iter().zip(positions) {
                if projects::get(conn, id)?.is_some() {
                    live.push((id.as_str(), *position));
                }
            }
            for written in projects::reorder(conn, &live, device, now)? {
                written.acknowledge();
            }
            Ok(live.into_iter().map(|(id, _)| id.to_owned()).collect())
        })
    }

    /// `tasks:project-link-item` (`linkProjectItem`): a markdown note is answered as the
    /// [`NoteNames`] its `project` property takes (its file is its membership, and its links
    /// follow the property), unless the property already names the project
    /// ([`names_or_links`]); anything else is linked through `links` alone.
    pub fn link_project_item(
        &self,
        id: &str,
        item_type: LinkItemType,
        item_id: &str,
    ) -> Answer<Option<NoteNames>> {
        self.live_write(id, move |conn, device, now| {
            if let Some(notes) = markdown_names(conn, id, item_id, NameEdit::Add)? {
                return names_or_links(conn, notes, device, now);
            }
            projects::link(conn, id, item_type, item_id, device, now)?.map(|w| w.acknowledge());
            Ok(Ok(None))
        })
    }

    /// `tasks:project-unlink-item` (`unlinkProjectItem`), a markdown note as in
    /// [`Self::link_project_item`].
    pub fn unlink_project_item(
        &self,
        id: &str,
        item_type: LinkItemType,
        item_id: &str,
    ) -> Answer<Option<NoteNames>> {
        self.live_write(id, move |conn, device, now| {
            if let Some(notes) = markdown_names(conn, id, item_id, NameEdit::Remove)? {
                return names_or_links(conn, notes, device, now);
            }
            projects::unlink(conn, id, item_type, item_id, device, now)?.map(|w| w.acknowledge());
            Ok(Ok(None))
        })
    }

    /// `tasks:project-set-link-pinned` (`setProjectLinkPinned`). An item the project does not
    /// link writes nothing and succeeds, as desktop's update matches no row.
    pub fn set_project_link_pinned(&self, id: &str, item_id: &str, pinned: bool) -> Answer<()> {
        self.live_write(id, move |conn, device, now| {
            match projects::set_link_pinned(conn, id, item_id, pinned, device, now) {
                Ok(written) => drop(written.map(|w| w.acknowledge())),
                Err(StorageError::NotFound { .. }) => {}
                Err(error) => return Err(error),
            }
            Ok(Ok(()))
        })
    }

    /// `tasks:project-set-home-note` (`setProjectHomeNote`); `None` clears it.
    pub fn set_project_home_note(
        &self,
        id: &str,
        note_id: Option<&str>,
    ) -> Answer<(StoredProject, Vec<Status>)> {
        self.live_write(id, move |conn, device, now| {
            projects::set_home_note(conn, id, note_id, device, now)?.map(|w| w.acknowledge());
            Ok(Ok(()))
        })
        .and_then(|landed| self.then_read(id, landed))
    }

    /// `tasks:project-list-links` (`getProjectLinks`); empty for a project no vault holds.
    pub fn project_links(&self, id: &str) -> Result<Vec<ProjectLink>, StorageError> {
        self.db
            .read_blocking(|conn| match projects::get(conn, id)? {
                Some(_) => projects::links(conn, id),
                None => Ok(Vec::new()),
            })
    }

    /// `tasks:project-list-contents` (`getProjectContents`).
    pub fn project_contents(&self, id: &str) -> Result<ProjectContents, StorageError> {
        self.db.read_blocking(|conn| projects::contents(conn, id))
    }

    /// Batched [`Self::project_contents`] across multiple projects in one read.
    pub fn project_contents_many(
        &self,
        ids: &[String],
    ) -> Result<HashMap<String, ProjectContents>, StorageError> {
        let refs: Vec<&str> = ids.iter().map(String::as_str).collect();
        self.db
            .read_blocking(|conn| projects::contents_many(conn, &refs))
    }

    /// Live project names for `ids` (archived included), in one batched read.
    pub fn project_names(&self, ids: &[String]) -> Result<HashMap<String, String>, StorageError> {
        let refs: Vec<&str> = ids.iter().map(String::as_str).collect();
        self.db
            .read_blocking(|conn| projects::names_by_ids(conn, &refs))
    }

    /// `tasks:project-list-for-item` (`getProjectsForItem`).
    pub fn projects_for_item(
        &self,
        item_type: &str,
        item_id: &str,
    ) -> Result<Vec<ProjectRef>, StorageError> {
        self.db
            .read_blocking(|conn| projects::projects_for_item(conn, item_type, item_id))
    }

    /// The live projects as a `project` name resolves to them, and each live markdown note's
    /// links to them as `(note id, project id)` ([`projects::markdown_note_links`]), in one
    /// read.
    pub fn note_project_links(
        &self,
    ) -> Result<(ProjectsByName, Vec<(String, String)>), StorageError> {
        self.db.read_blocking(|conn| {
            Ok((
                ProjectsByName::read(conn)?,
                projects::markdown_note_links(conn)?,
            ))
        })
    }

    /// One project write on the vault's writer.
    fn project_write<T, F>(&self, work: F) -> Result<T, StorageError>
    where
        F: FnOnce(&Connection, &str, i64) -> Result<T, StorageError>,
    {
        let device_id = self.device_id.clone();
        self.db
            .call_blocking(move |conn| work(conn, &device_id, now_ms()))
    }

    /// [`Self::project_write`] on a live project; `NotFound` when no vault holds it.
    fn live_write<T, F>(&self, id: &str, work: F) -> Answer<T>
    where
        F: FnOnce(&Connection, &str, i64) -> Answer<T>,
    {
        self.project_write(move |conn, device, now| {
            if projects::get(conn, id)?.is_none() {
                return Ok(Err(ProjectRefusal::NotFound));
            }
            work(conn, device, now)
        })
    }

    /// The project as it reads after a write that landed.
    fn then_read(
        &self,
        id: &str,
        landed: Result<(), ProjectRefusal>,
    ) -> Answer<(StoredProject, Vec<Status>)> {
        if let Err(refusal) = landed {
            return Ok(Err(refusal));
        }
        Ok(self.project(id)?.ok_or(ProjectRefusal::NotFound))
    }
}

/// The names a link or unlink gives `item_id` when it is a markdown note (`isMarkdownNote`),
/// whatever `item_type` the caller named it by: `linkProjectItem` decides by the note itself, so
/// a markdown note a project import names a `file` still joins through its file (#7535).
fn markdown_names(
    conn: &Connection,
    project_id: &str,
    item_id: &str,
    edit: fn(String) -> NameEdit,
) -> Result<Option<NoteNames>, StorageError> {
    if !projects::is_markdown_note(conn, item_id)? {
        return Ok(None);
    }
    let Some(project) = projects::get(conn, project_id)? else {
        return Ok(None);
    };
    Ok(Some(NoteNames {
        note_ids: vec![item_id.to_owned()],
        edit: edit(project.name),
    }))
}

/// A markdown note's [`NoteNames`], or `None` when its stored `project` names already read as
/// the edit leaves them (#6866). Desktop's file writer writes nothing for such an edit, so
/// nothing would bring the projects' `links` in line with the names: a note whose file names a
/// project created or synced after it never joined its hub, and a stale entry for a note whose
/// file no longer names the project never left. Here the links follow the names, through
/// [`projects::sync_links_from_property`] with its outbox rows, in one transaction. A note
/// whose stored names cannot be read keeps the file path.
fn names_or_links(
    conn: &Connection,
    notes: NoteNames,
    device_id: &str,
    now_ms: i64,
) -> Answer<Option<NoteNames>> {
    let [note_id] = notes.note_ids.as_slice() else {
        return Ok(Ok(Some(notes)));
    };
    let Some(names) = stored_project_names(conn, note_id)? else {
        return Ok(Ok(Some(notes)));
    };
    if notes.edit.apply(names.clone()) != names {
        return Ok(Ok(Some(notes)));
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    projects::sync_links_from_property(&tx, note_id, &names, device_id, now_ms)?;
    tx.commit().map_err(failed)?;
    Ok(Ok(None))
}

/// The `project` names of a note's stored payload, the values its property writer last wrote
/// from the file; `None` when there is no payload or it will not parse.
fn stored_project_names(
    conn: &Connection,
    note_id: &str,
) -> Result<Option<Vec<String>>, StorageError> {
    let Some(raw) = sync_items::load(conn, notes::ITEM_TYPE, note_id)?.and_then(|row| row.payload)
    else {
        return Ok(None);
    };
    let Ok(payload) = StoredPayload::parse(&raw) else {
        return Ok(None);
    };
    let property = payload
        .object()
        .get("properties")
        .and_then(|properties| properties.get(projects::PROJECT_PROPERTY_KEY));
    Ok(Some(projects::project_names(property)))
}

fn with_statuses(
    conn: &Connection,
    id: &str,
) -> Result<Option<(StoredProject, Vec<Status>)>, StorageError> {
    let Some(project) = projects::get(conn, id)? else {
        return Ok(None);
    };
    let statuses = projects::statuses(conn, id)?;
    Ok(Some((stored(conn, project)?, statuses)))
}

fn stored(conn: &Connection, project: Project) -> Result<StoredProject, StorageError> {
    let (created, modified): (Option<i64>, Option<i64>) = conn
        .query_row(
            "SELECT created_at, modified_at FROM projects WHERE id = ?1",
            params![project.id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(failed)?;
    Ok(StoredProject {
        project,
        created_at: created.and_then(instants::to_iso8601),
        modified_at: modified.and_then(instants::to_iso8601),
    })
}

/// The project's live tasks with their payloads, in the order core's delete takes them.
fn live_tasks(conn: &Connection, project_id: &str) -> Result<Vec<Removed>, StorageError> {
    let ids: Vec<String> = conn
        .prepare(
            "SELECT id FROM tasks
              WHERE project_id = ?1 AND deleted_at IS NULL
              ORDER BY parent_id IS NOT NULL, position, id",
        )
        .and_then(|mut statement| {
            statement
                .query_map(params![project_id], |row| row.get(0))?
                .collect()
        })
        .map_err(failed)?;
    ids.into_iter()
        .map(|task_id| {
            let raw = sync_items::load(conn, tasks::ITEM_TYPE, &task_id)?
                .and_then(|row| row.payload)
                .unwrap_or_else(|| "{}".to_owned());
            let payload = StoredPayload::parse(&raw).map_err(|error| StorageError::Failed {
                what: format!("task {task_id} payload will not parse: {error}"),
            })?;
            Ok(Removed {
                payload: payload.object().clone(),
                task_id,
            })
        })
        .collect()
}

fn is_live(conn: &Connection, task_id: &str) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM tasks WHERE id = ?1 AND deleted_at IS NULL)",
        params![task_id],
        |row| row.get(0),
    )
    .map_err(failed)
}
