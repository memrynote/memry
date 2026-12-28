//! `Tasks`: every task, project, saved-filter, reminder and activity read and
//! write for one opened vault (spec 004 TP028).
//!
//! One object rather than one per noun, because every write needs the same two
//! things — the vault's database and this device's identity — and every read
//! the shell makes is followed by a write on the same screen. The methods are
//! split over four files (`tasks.rs` reads, `tasks_write.rs`, `projects.rs`,
//! `task_extras.rs`) purely for the 600-line ceiling.
//!
//! **Every method blocks** (spec-defect 90): local SQLite only. The shell runs
//! them on its serial core queue. Nothing here touches the network; a write is
//! durable locally and in the outbox when it returns, and reaches other devices
//! on the next [`crate::api::sync::VaultSync::sync_now`].
//!
//! **Dates are the caller's.** "Now" for anything calendar-shaped (today, a
//! completion's anchor day) is the shell's local wall clock as
//! `YYYY-MM-DDTHH:MM:SS`; stored instants (`completedAt`, `createdAt`) are the
//! core's UTC clock, as desktop writes them. The Today query also carries the
//! shell's local day as UTC bounds so the core can compare completion stamps.

use std::collections::HashMap;
use std::sync::Arc;

use rusqlite::{Connection, params};

use crate::api::auth::LocalDevice;
use crate::api::errors::{AuthError, StorageError};
use crate::api::projects::{SavedFilterItem, TaskSettingsItem};
use crate::api::task_page::{PageTasks, query_needs_notes};
use crate::api::task_records::{ProjectItem, TaskGroupItem, TaskItem};
use crate::api::task_tree::{self, TaskTreeEntry};
use crate::domain::notes::failed;
use crate::domain::task_filter::{self, FilterProject, FilterStatus, StatusType, TaskNoteInfo};
use crate::domain::task_records::{self, TaskRecord};
use crate::domain::{journal, projects, saved_filters, task_settings};
use crate::seams::secure_store::SecureStore;
use crate::storage::{Db, nested_tx};

/// The task surface over one opened vault.
#[derive(uniffi::Object)]
pub struct Tasks {
    pub(crate) db: Db,
    pub(crate) device_id: String,
}

impl Tasks {
    /// Built by [`crate::api::vault::Vault::tasks`]. The device id is derived
    /// from the keychain's signing key exactly as `NotesWriter` does, so both
    /// write surfaces tick the same clock entry.
    pub(crate) fn over(db: Db, store: &Arc<dyn SecureStore>) -> Result<Self, AuthError> {
        Ok(Self::for_device(
            db,
            &LocalDevice::from_store(store.as_ref())?,
        ))
    }

    /// Built by [`crate::api::vault::Vault`]'s `_for` accessors, for a process that holds only
    /// the public half of the device key.
    pub(crate) fn for_device(db: Db, device: &LocalDevice) -> Self {
        Self {
            db,
            device_id: device.device_id().to_owned(),
        }
    }
}

/// One Tasks-page query: the tab, the project picker, the filter bar and the
/// sort, exactly the inputs desktop's `pages/tasks.tsx` combines.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TaskViewQuery {
    /// `all`, `today`, `tomorrow`, `next7` or `archived`.
    pub tab: String,
    /// The project picker's scope; `None` is every project.
    pub project_id: Option<String>,
    /// The saved-filter `filters` object as JSON; `None` is desktop's defaults.
    pub filters_json: Option<String>,
    /// `{field, direction}` as JSON; `None` is due date ascending.
    pub sort_json: Option<String>,
    /// The shell's local wall clock, `YYYY-MM-DDTHH:MM:SS`.
    pub now: String,
    /// The local day for the Today tab. `None` interprets `now`'s date as UTC.
    pub today_bounds: Option<TaskDayBounds>,
    /// 0 Sunday, 1 Monday (the Calendar `weekStartDay` setting).
    pub week_starts_on: u32,
}

/// A calendar day as UTC epoch milliseconds, inclusive start and exclusive end.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct TaskDayBounds {
    pub start_ms: i64,
    pub end_ms: i64,
}

/// What a Tasks-page query shows.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TaskViewResult {
    /// The list, in order: filtered and sorted, then (on a window tab) the
    /// window's overdue-first order. On a window tab every id is its own row,
    /// at any depth; elsewhere subtasks ride with their parents.
    pub task_ids: Vec<String>,
    /// The groups the sort field produces over the rows (top-level ones off a
    /// window tab); empty for
    /// `title`, `completedAt` and an unknown field.
    pub groups: Vec<TaskGroupItem>,
    /// The Done section under the list.
    pub done_ids: Vec<String>,
    /// The kanban cards: the tree's roots over the rows and the Done section,
    /// in that order (desktop `buildTaskTree(tasks).roots`). A subtask rides
    /// on its parent's card; one under a parent outside the set shows nowhere.
    pub card_ids: Vec<String>,
    pub counts: TaskTabCounts,
    /// Rows before the filter bar, and after it (for the "filters hid
    /// everything" empty state).
    pub total_count: u32,
    pub filtered_count: u32,
    /// The advanced rules this build evaluates in the filters' `expression`
    /// (`countTaskFilterRules`); 0 without one.
    pub rule_count: u32,
}

/// The tab badges.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct TaskTabCounts {
    pub all: u32,
    pub archived: u32,
    pub today: u32,
    pub tomorrow: u32,
    pub next7: u32,
}

/// Everything a Tasks screen needs to load or refresh in one read snapshot,
/// scanning and parsing `sync_items` once instead of separately for `all`,
/// `tree`, and `view`.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct TasksPageSnapshot {
    pub tasks: Vec<TaskItem>,
    pub projects: Vec<ProjectItem>,
    pub saved_filters: Vec<SavedFilterItem>,
    pub settings: TaskSettingsItem,
    pub tree: Vec<TaskTreeEntry>,
    pub view: TaskViewResult,
}

/// One row of the Location filter's picker: a folder or a note that holds
/// tasks (desktop's `buildTaskLocationOptions`).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TaskLocationOption {
    /// `folder` or `note`.
    pub kind: String,
    /// The folder path or note id the filter stores.
    pub value: String,
    pub label: String,
    /// The folder a note sits in, or a folder's parent path.
    pub context: String,
    /// Nesting below the vault root, for the tree indent; 0 while searching.
    pub depth: u32,
    /// Top-level tasks the row would select.
    pub count: u32,
}

#[uniffi::export]
impl Tasks {
    /// Every live task, archived ones included, in `position` order.
    pub fn all(&self) -> Result<Vec<TaskItem>, StorageError> {
        self.db.read_blocking(|conn| {
            Ok(task_records::all(conn)?
                .into_iter()
                .map(TaskItem::from)
                .collect())
        })
    }

    /// One live task, or `nil` when this vault holds none by that id (deleted
    /// elsewhere, or not pulled yet).
    pub fn get(&self, id: String) -> Result<Option<TaskItem>, StorageError> {
        self.db
            .read_blocking(move |conn| Ok(task_records::get(conn, &id)?.map(TaskItem::from)))
    }

    /// Every project with its statuses; archived ones only when asked.
    pub fn projects(&self, include_archived: bool) -> Result<Vec<ProjectItem>, StorageError> {
        self.db.read_blocking(move |conn| {
            let mut by_project = projects::statuses_by_project(conn, include_archived)?;
            Ok(projects::list(conn, include_archived)?
                .into_iter()
                .map(|project| {
                    let statuses = by_project.remove(&project.id).unwrap_or_default();
                    ProjectItem::new(project, statuses)
                })
                .collect())
        })
    }

    /// One Tasks-page query, answered with desktop's rules end to end.
    pub fn view(&self, query: TaskViewQuery) -> Result<TaskViewResult, StorageError> {
        let needs_notes = query_needs_notes(&query);
        self.db
            .read_blocking(move |conn| PageTasks::load(conn, needs_notes)?.view(&query))
    }

    /// Many Tasks-page queries over one read of the vault, each answered as
    /// [`Self::view`] answers it, in order; one bad query fails them all. The
    /// widget export asks a hundred at once (#4924), and a read per query
    /// made that seconds long.
    pub fn views(&self, queries: Vec<TaskViewQuery>) -> Result<Vec<TaskViewResult>, StorageError> {
        let needs_notes = queries.iter().any(query_needs_notes);
        self.db.read_blocking(move |conn| {
            let page = PageTasks::load(conn, needs_notes)?;
            queries.iter().map(|query| page.view(query)).collect()
        })
    }

    /// Loads tasks, projects, saved filters, settings, hierarchy tree, and one
    /// page view in a single read snapshot, parsing task payloads once.
    pub fn snapshot(&self, query: TaskViewQuery) -> Result<TasksPageSnapshot, StorageError> {
        let needs_notes = query_needs_notes(&query);
        self.db.read_blocking(move |conn| {
            let tx = if conn.is_autocommit() {
                Some(nested_tx::begin_read(conn).map_err(failed)?)
            } else {
                None
            };
            let mut by_project = projects::statuses_by_project(conn, true)?;
            let project_list = projects::list(conn, true)?;
            let mut status_types = HashMap::new();
            let mut filter_projects = Vec::with_capacity(project_list.len());
            let mut project_items = Vec::with_capacity(project_list.len());
            for project in project_list {
                let raw_statuses = by_project.remove(&project.id).unwrap_or_default();
                let filter_statuses = raw_statuses
                    .iter()
                    .map(|status| {
                        let kind = status.status_type();
                        status_types.insert((project.id.clone(), status.id.clone()), kind);
                        FilterStatus {
                            status_type: StatusType::from_name(kind.as_str())
                                .unwrap_or(StatusType::InProgress),
                            id: status.id.clone(),
                            color: status.color.clone(),
                            order: status.position,
                        }
                    })
                    .collect();
                filter_projects.push(FilterProject {
                    id: project.id.clone(),
                    name: project.name.clone(),
                    color: project.color.clone(),
                    statuses: filter_statuses,
                });
                project_items.push(ProjectItem::new(project, raw_statuses));
            }
            let records = task_records::all_with_status_types(conn, &status_types)?;
            let filters = saved_filters::list(conn)?
                .into_iter()
                .map(SavedFilterItem::from)
                .collect();
            let settings = task_settings::read(conn)?;
            let tree = task_tree::tree_entries(&records, settings.nested_subtasks);
            let notes = needs_notes.then(|| note_index(conn)).transpose()?;
            let page = PageTasks::from_loaded(records, filter_projects, notes);
            let view = page.view(&query)?;
            let tasks = page
                .into_records()
                .into_iter()
                .map(TaskItem::from)
                .collect();
            drop(tx);
            Ok(TasksPageSnapshot {
                tasks,
                projects: project_items,
                saved_filters: filters,
                settings: settings.into(),
                tree,
                view,
            })
        })
    }

    /// The Location filter's folders and notes, with their task counts, in
    /// tree order; flattened to the name matches for a non-blank `query`.
    /// Selected folders and notes stay listed even when they hold nothing.
    ///
    /// Desktop counts the Tasks page's rows before its chip filters. Here the
    /// rows are every live task (completed and archived ones included), so a
    /// count does not change with the tab or the other filters.
    pub fn location_options(
        &self,
        selected_folder_paths: Vec<String>,
        selected_note_ids: Vec<String>,
        query: String,
    ) -> Result<Vec<TaskLocationOption>, StorageError> {
        self.db.read_blocking(move |conn| {
            let records = task_records::all(conn)?;
            let tasks: Vec<task_filter::FilterTask> =
                records.iter().map(TaskRecord::filter_task).collect();
            let refs: Vec<&task_filter::FilterTask> = tasks.iter().collect();
            let rows = task_filter::location_options(
                &refs,
                &note_index(conn)?,
                &selected_folder_paths,
                &selected_note_ids,
                &query,
            );
            Ok(rows
                .into_iter()
                .map(|row| TaskLocationOption {
                    kind: row.kind.name().to_owned(),
                    value: row.value,
                    label: row.label,
                    context: row.context,
                    depth: row.depth,
                    count: row.count,
                })
                .collect())
        })
    }
}

pub(crate) type FilterProjects = (
    Vec<FilterProject>,
    HashMap<(String, String), projects::StatusType>,
);

/// Every project as the filters read it (archived included), plus the status-type
/// lookup map built from the same single read of `project_statuses`.
pub(crate) fn load_filter_projects(conn: &Connection) -> Result<FilterProjects, StorageError> {
    let mut by_project = projects::statuses_by_project(conn, true)?;
    let mut types = HashMap::new();
    let mut out = Vec::new();
    for project in projects::list(conn, true)? {
        let statuses = by_project
            .remove(&project.id)
            .unwrap_or_default()
            .into_iter()
            .map(|status| {
                let kind = status.status_type();
                types.insert((project.id.clone(), status.id.clone()), kind);
                FilterStatus {
                    status_type: StatusType::from_name(kind.as_str())
                        .unwrap_or(StatusType::InProgress),
                    id: status.id,
                    color: status.color,
                    order: status.position,
                }
            })
            .collect();
        out.push(FilterProject {
            id: project.id,
            name: project.name,
            color: project.color,
            statuses,
        });
    }
    Ok((out, types))
}

/// The note index the folder and note groupings resolve source notes with.
pub(crate) fn note_index(conn: &Connection) -> Result<HashMap<String, TaskNoteInfo>, StorageError> {
    let mut statement = conn
        .prepare(&format!(
            "SELECT id, COALESCE(title, ''), COALESCE(folder_path, '')
                   FROM notes WHERE deleted_at IS NULL AND {}",
            journal::not_a_journal_day("id")
        ))
        .map_err(failed)?;
    let rows = statement
        .query_map(params![], |row| {
            Ok(TaskNoteInfo {
                id: row.get(0)?,
                title: row.get(1)?,
                folder_path: row.get(2)?,
            })
        })
        .map_err(failed)?;
    let mut index = HashMap::new();
    for row in rows {
        let info = row.map_err(failed)?;
        index.insert(info.id.clone(), info);
    }
    Ok(index)
}
