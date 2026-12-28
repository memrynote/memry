//! The project commands of `TasksService` (`tasks:project-*` of `ipc/tasks-handlers.ts`, other
//! than `capture-url` and `import-files`). Core decides each rule; this layer checks the zod
//! bounds core does not, answers Electron's envelopes and lists the events
//! `commands-projects.ts` publishes, in its order.

use std::collections::HashMap;
use std::path::Path;

use memry_core::api::errors::StorageError;
use memry_core::api::task_store::{NoteNames, ProjectRefusal};
use memry_core::api::vault::Vault;
use memry_core::domain::projects::{
    LinkItemType, NewProject, ProjectContents, ProjectEdit, StatusInput, StatusType,
};

use super::project_contract::{
    ProjectContentsView, ProjectCreateInput, ProjectLinkItemInput, ProjectLinkView,
    ProjectListForItemInput, ProjectListView, ProjectMutation, ProjectRefView, ProjectReorderInput,
    ProjectSetHomeNoteInput, ProjectSetLinkPinnedInput, ProjectStatusInput, ProjectUpdateInput,
    ProjectView, ProjectWithStatusesView,
};
use super::project_notes::{ProjectTurn, ProjectWrite};
use super::service::{TaskEvent, TaskWritten, TasksService, invalid};
use super::writes::deleted;
use crate::shell::file_open::Resolution;
use crate::vault::paths::resolve_vault_file;

/// The refusal of a write on a project no vault holds.
pub const PROJECT_NOT_FOUND: &str = "Project not found";
/// The message `archiveProject` throws for the Inbox, which `withDb` answers.
pub const INBOX_ARCHIVE: &str = "Cannot archive the inbox project";
/// The message `deleteProject` throws for the Inbox, which `withDb` answers.
pub const INBOX_DELETE: &str = "Cannot delete the inbox project";
/// `tasks:project-reorder`'s `withDb` fallback, for lists of different lengths.
pub const PROJECT_REORDER_FAILED: &str = "errors:project.reorderFailed";
/// `StatusInputSchema`'s colour default.
const STATUS_COLOR: &str = "#6b7280";

type ProjectWritten = TaskWritten<ProjectMutation>;

impl TasksService {
    /// `tasks:project-list`: the projects that are not archived, with their task counts.
    pub fn projects(&self) -> Result<ProjectListView, StorageError> {
        let today = (self.now)().date().to_string();
        let projects = self.store.projects(&today)?;
        Ok(ProjectListView {
            projects: projects.into_iter().map(Into::into).collect(),
        })
    }

    /// `getInboxProject`'s id; `None` when the vault has no Inbox.
    pub fn inbox_project_id(&self) -> Result<Option<String>, StorageError> {
        let today = (self.now)().date().to_string();
        Ok(self
            .store
            .projects(&today)?
            .into_iter()
            .find(|(stored, _)| stored.project.is_inbox)
            .map(|(stored, _)| stored.project.id))
    }

    /// The `tasks.nestedSubtasks` setting: whether a subtask may parent a task.
    pub fn nested_subtasks(&self) -> Result<bool, StorageError> {
        self.store.nested_subtasks()
    }

    /// `resolveImportTarget` ([`memry_core::api::task_store::TaskStore::import_target`]).
    pub fn import_target(&self) -> Result<Option<String>, StorageError> {
        self.store.import_target()
    }

    /// Every project, archived ones included, in position order, with no task counts.
    pub fn all_projects(&self) -> Result<Vec<ProjectView>, StorageError> {
        Ok(self
            .store
            .all_projects()?
            .into_iter()
            .map(Into::into)
            .collect())
    }

    /// `tasks:project-get`.
    pub fn project(&self, id: &str) -> Result<Option<ProjectWithStatusesView>, StorageError> {
        Ok(self.store.project(id)?.map(Into::into))
    }

    /// `tasks:project-create`: default statuses unless a list is given.
    pub fn create_project(
        &self,
        input: ProjectCreateInput,
    ) -> Result<ProjectWritten, StorageError> {
        let statuses = input.statuses.as_deref().map(status_inputs).transpose()?;
        let created = self
            .store
            .create_project(new_project(&input, statuses.as_deref()))?;
        Ok(project_created(created))
    }

    /// The domain's `createProject` as Electron's importers call it: a list, file or kanban
    /// column name past the command bounds lands as the export wrote it.
    pub fn create_project_unchecked(
        &self,
        input: ProjectCreateInput,
    ) -> Result<ProjectWritten, StorageError> {
        let statuses = input.statuses.as_deref().map(status_inputs).transpose()?;
        let created = self
            .store
            .create_project_as_written(new_project(&input, statuses.as_deref()))?;
        Ok(project_created(created))
    }

    /// `tasks:project-update`: metadata and statuses in one write; a rename then reaches every
    /// linked markdown note's file ([`ProjectWrite::finish`]).
    pub fn update_project(&self, input: ProjectUpdateInput) -> Result<ProjectWrite, StorageError> {
        let statuses = input.statuses.as_deref().map(status_inputs).transpose()?;
        let edit = ProjectEdit {
            name: input.name.as_deref(),
            description: input.description.as_ref().map(Option::as_deref),
            color: input.color.as_deref(),
            icon: input.icon.as_ref().map(Option::as_deref),
            statuses: statuses.as_deref(),
        };
        let turn = ProjectTurn::begin(&input.id);
        Ok(match self.store.update_project(&input.id, edit)? {
            Ok((project, notes)) => {
                ProjectWrite::propagation(updated(&input.id, Some(project.into())), notes, turn)
            }
            Err(refusal) => {
                ProjectWrite::without_notes(TaskWritten::quiet(refused(refusal, INBOX_ARCHIVE)))
            }
        })
    }

    /// `tasks:project-delete`: the project's tasks go with it. `tasks:project-deleted`, then a
    /// `tasks:deleted` (and its tags-changed) for each task, as `deleteProject` publishes them.
    /// The name then leaves every linked markdown note's file ([`ProjectWrite::finish`]).
    pub fn delete_project(&self, id: &str) -> Result<ProjectWrite, StorageError> {
        let turn = ProjectTurn::begin(id);
        Ok(match self.store.delete_project(id)? {
            Ok((write, notes)) => {
                let mut events = vec![TaskEvent::ProjectDeleted(id.to_owned())];
                events.extend(deleted(&write, &[]));
                ProjectWrite::propagation(
                    TaskWritten {
                        mutation: ProjectMutation::ok(None),
                        events,
                    },
                    notes,
                    turn,
                )
            }
            Err(refusal) => {
                ProjectWrite::without_notes(TaskWritten::quiet(refused(refusal, INBOX_DELETE)))
            }
        })
    }

    /// `tasks:project-archive`.
    pub fn archive_project(&self, id: &str) -> Result<ProjectWritten, StorageError> {
        Ok(match self.store.archive_project(id)? {
            Ok(()) => updated(id, None),
            Err(refusal) => TaskWritten::quiet(refused(refusal, INBOX_ARCHIVE)),
        })
    }

    /// `unarchiveProject` (`apps/desktop/src/main/database/queries/projects.ts:198`).
    pub fn unarchive_project(&self, id: &str) -> Result<ProjectWritten, StorageError> {
        let landed = self.store.unarchive_project(id)?;
        Ok(acked(id, landed))
    }

    /// `tasks:project-reorder`: a `tasks:project-updated` for each live project, in the order
    /// given. Lists of different lengths write nothing.
    pub fn reorder_projects(
        &self,
        input: ProjectReorderInput,
    ) -> Result<ProjectWritten, StorageError> {
        if input.project_ids.len() != input.positions.len() {
            return Ok(TaskWritten::quiet(ProjectMutation::refused(
                PROJECT_REORDER_FAILED,
            )));
        }
        let live = self
            .store
            .reorder_projects(&input.project_ids, &input.positions)?;
        Ok(TaskWritten {
            mutation: ProjectMutation::ok(None),
            events: live.into_iter().map(TaskEvent::ProjectUpdated).collect(),
        })
    }

    /// `tasks:project-link-item`; a markdown note through its file ([`NoteWrite::Membership`]).
    pub fn link_project_item(
        &self,
        input: ProjectLinkItemInput,
    ) -> Result<ProjectWrite, StorageError> {
        let kind = link_type(&input.item_type)?;
        let landed = self
            .store
            .link_project_item(&input.project_id, kind, &input.item_id)?;
        Ok(membership(&input.project_id, landed))
    }

    /// `tasks:project-unlink-item`, a markdown note as in [`Self::link_project_item`].
    pub fn unlink_project_item(
        &self,
        input: ProjectLinkItemInput,
    ) -> Result<ProjectWrite, StorageError> {
        let kind = link_type(&input.item_type)?;
        let landed = self
            .store
            .unlink_project_item(&input.project_id, kind, &input.item_id)?;
        Ok(membership(&input.project_id, landed))
    }

    /// `tasks:project-set-link-pinned`.
    pub fn set_project_link_pinned(
        &self,
        input: ProjectSetLinkPinnedInput,
    ) -> Result<ProjectWritten, StorageError> {
        let landed =
            self.store
                .set_project_link_pinned(&input.project_id, &input.item_id, input.pinned)?;
        Ok(acked(&input.project_id, landed))
    }

    /// `tasks:project-set-home-note`: answers the project.
    pub fn set_project_home_note(
        &self,
        input: ProjectSetHomeNoteInput,
    ) -> Result<ProjectWritten, StorageError> {
        let id = &input.project_id;
        Ok(
            match self
                .store
                .set_project_home_note(id, input.note_id.as_deref())?
            {
                Ok(project) => updated(id, Some(project.into())),
                Err(refusal) => TaskWritten::quiet(refused(refusal, INBOX_ARCHIVE)),
            },
        )
    }

    /// `tasks:project-list-links`.
    pub fn project_links(&self, id: &str) -> Result<Vec<ProjectLinkView>, StorageError> {
        Ok(self
            .store
            .project_links(id)?
            .into_iter()
            .map(Into::into)
            .collect())
    }

    /// `tasks:project-list-contents`, with Electron's `withoutMissingVaultItems`: a note or file
    /// the vault cannot open (no listed file row, or its file gone from under `root`) is left
    /// out and the counts follow, so the hub lists only what it can open.
    pub fn project_contents(
        &self,
        id: &str,
        _vault: &Vault,
        root: &Path,
    ) -> Result<ProjectContentsView, StorageError> {
        let contents = self.store.project_contents(id)?;
        filter_openable_contents(contents, root)
    }

    /// Batched [`Self::project_contents`] across multiple projects in one database read.
    pub fn project_contents_many(
        &self,
        ids: &[String],
        root: &Path,
    ) -> Result<HashMap<String, ProjectContentsView>, StorageError> {
        let by_id = self.store.project_contents_many(ids)?;
        let mut views = HashMap::with_capacity(by_id.len());
        for (project_id, contents) in by_id {
            views.insert(project_id, filter_openable_contents(contents, root)?);
        }
        Ok(views)
    }

    /// Live project names for `ids` (archived included), in one batched read.
    pub fn project_names(&self, ids: &[String]) -> Result<HashMap<String, String>, StorageError> {
        self.store.project_names(ids)
    }

    /// `tasks:project-list-for-item`.
    pub fn projects_for_item(
        &self,
        input: ProjectListForItemInput,
    ) -> Result<Vec<ProjectRefView>, StorageError> {
        link_type(&input.item_type)?;
        Ok(self
            .store
            .projects_for_item(&input.item_type, &input.item_id)?
            .into_iter()
            .map(Into::into)
            .collect())
    }
}

/// A landed write announced as `tasks:project-updated`.
fn updated(id: &str, project: Option<ProjectWithStatusesView>) -> ProjectWritten {
    TaskWritten {
        mutation: ProjectMutation::ok(project),
        events: vec![TaskEvent::ProjectUpdated(id.to_owned())],
    }
}

fn acked(id: &str, landed: Result<(), ProjectRefusal>) -> ProjectWritten {
    match landed {
        Ok(()) => updated(id, None),
        Err(refusal) => TaskWritten::quiet(refused(refusal, INBOX_ARCHIVE)),
    }
}

fn membership(id: &str, landed: Result<Option<NoteNames>, ProjectRefusal>) -> ProjectWrite {
    match landed {
        Ok(notes) => ProjectWrite::membership(updated(id, None), notes),
        Err(refusal) => {
            ProjectWrite::without_notes(TaskWritten::quiet(refused(refusal, INBOX_ARCHIVE)))
        }
    }
}

/// The envelope of a refusal; `inbox` is the message the command throws for the Inbox.
fn refused(refusal: ProjectRefusal, inbox: &str) -> ProjectMutation {
    ProjectMutation::refused(match refusal {
        ProjectRefusal::NotFound => PROJECT_NOT_FOUND,
        ProjectRefusal::Inbox => inbox,
    })
}

/// `ProjectLinkItemSchema`'s `itemType` enum.
fn link_type(item_type: &str) -> Result<LinkItemType, StorageError> {
    LinkItemType::parse(item_type)
        .ok_or_else(|| invalid("itemType must be note, calendar_event or file"))
}

fn new_project<'a>(
    input: &'a ProjectCreateInput,
    statuses: Option<&'a [StatusInput<'a>]>,
) -> NewProject<'a> {
    NewProject {
        id: None,
        name: &input.name,
        description: input.description.as_deref(),
        color: input.color.as_deref(),
        icon: input.icon.as_deref(),
        statuses,
    }
}

fn project_created(created: impl Into<ProjectWithStatusesView>) -> ProjectWritten {
    let project: ProjectWithStatusesView = created.into();
    TaskWritten {
        events: vec![TaskEvent::ProjectCreated(project.project.id.clone())],
        mutation: ProjectMutation::ok(Some(project)),
    }
}

/// `StatusInputSchema` / `StatusUpsertSchema`: the type enum, `order` at least 0 and the colour
/// default. Core checks the name, the colour and the list's length.
fn status_inputs(inputs: &[ProjectStatusInput]) -> Result<Vec<StatusInput<'_>>, StorageError> {
    inputs
        .iter()
        .map(|input| {
            if input.order < 0 {
                return Err(invalid("status order must be at least 0"));
            }
            Ok(StatusInput {
                id: input.id.as_deref(),
                name: &input.name,
                color: input.color.as_deref().unwrap_or(STATUS_COLOR),
                status_type: StatusType::parse(&input.status_type)
                    .ok_or_else(|| invalid("status type must be todo, in_progress or done"))?,
                order: input.order,
            })
        })
        .collect()
}

fn filter_openable_contents(
    mut contents: ProjectContents,
    root: &Path,
) -> Result<ProjectContentsView, StorageError> {
    let openable = |note_id: &str, path: Option<&str>| -> Result<bool, StorageError> {
        let Some(path) = path else {
            return Ok(false);
        };
        match resolve_vault_file(root, path) {
            Ok(Resolution::Inside(_)) => Ok(true),
            Ok(Resolution::Missing | Resolution::Outside) => Ok(false),
            Err(error) => Err(StorageError::Failed {
                what: format!("note {note_id} file: {error}"),
            }),
        }
    };
    contents.notes = keep(contents.notes, |note| {
        openable(&note.id, note.path.as_deref())
    })?;
    contents.files = keep(contents.files, |file| {
        openable(&file.id, file.path.as_deref())
    })?;
    Ok(contents.into())
}

fn keep<T>(
    items: Vec<T>,
    mut openable: impl FnMut(&T) -> Result<bool, StorageError>,
) -> Result<Vec<T>, StorageError> {
    let mut kept = Vec::with_capacity(items.len());
    for item in items {
        if openable(&item)? {
            kept.push(item);
        }
    }
    Ok(kept)
}
