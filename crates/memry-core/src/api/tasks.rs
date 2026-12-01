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
//! core's UTC clock, as desktop writes them. A page query's `now` also carries
//! the shell's UTC offset, which reads `completedAt` on the local day (#6189).

use std::borrow::Cow;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::Arc;

use rusqlite::{Connection, params};
use serde_json::Value;

use crate::api::errors::{AuthError, StorageError};
use crate::api::task_records::{ProjectItem, TaskGroupItem, TaskItem};
use crate::crypto::keys;
use crate::domain::calendar::LocalDateTime;
use crate::domain::notes::failed;
use crate::domain::task_filter::{
    self, CompletionFilter, FilterProject, FilterStatus, SortDirection, SortField, StatusType,
    TaskFilters, TaskNoteInfo, TaskSort,
};
use crate::domain::task_records::{self, TaskRecord};
use crate::domain::task_tree::TaskTree;
use crate::domain::task_views::{self, DueWindow, Selection, TabCounts, ViewTask};
use crate::domain::{journal, projects};
use crate::seams::secure_store::{SecureStore, SecureStoreKey};
use crate::storage::Db;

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
        let secret =
            store
                .get(SecureStoreKey::DeviceSigningKey)?
                .ok_or(AuthError::MalformedToken {
                    what: "this device has no signing key, so it has no identity to write under"
                        .to_string(),
                })?;
        let public = secret
            .get(32..64)
            .ok_or(AuthError::MalformedToken {
                what: "device signing key is not 64 bytes".to_string(),
            })?
            .to_vec();
        Ok(Self {
            db,
            device_id: keys::local_device_id_hex(&public)?,
        })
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
    /// The shell's local wall clock and UTC offset,
    /// `YYYY-MM-DDTHH:MM:SS±HH:MM`. Without an offset the clock reads as UTC.
    pub now: String,
    /// 0 Sunday, 1 Monday (the Calendar `weekStartDay` setting).
    pub week_starts_on: u32,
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
        self.db.call_blocking(|conn| {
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
            .call_blocking(move |conn| Ok(task_records::get(conn, &id)?.map(TaskItem::from)))
    }

    /// Every project with its statuses; archived ones only when asked.
    pub fn projects(&self, include_archived: bool) -> Result<Vec<ProjectItem>, StorageError> {
        self.db.call_blocking(move |conn| {
            let mut items = Vec::new();
            for project in projects::list(conn, include_archived)? {
                let statuses = projects::statuses(conn, &project.id)?;
                items.push(ProjectItem::new(project, statuses));
            }
            Ok(items)
        })
    }

    /// One Tasks-page query, answered with desktop's rules end to end.
    pub fn view(&self, query: TaskViewQuery) -> Result<TaskViewResult, StorageError> {
        self.db
            .call_blocking(move |conn| PageTasks::load(conn)?.view(&query))
    }

    /// Many Tasks-page queries over one read of the vault, each answered as
    /// [`Self::view`] answers it, in order; one bad query fails them all. The
    /// widget export asks a hundred at once (#4924), and a read per query
    /// made that seconds long.
    pub fn views(&self, queries: Vec<TaskViewQuery>) -> Result<Vec<TaskViewResult>, StorageError> {
        self.db.call_blocking(move |conn| {
            let page = PageTasks::load(conn)?;
            queries.iter().map(|query| page.view(query)).collect()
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
        self.db.call_blocking(move |conn| {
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

/// A query's `now`: the local wall clock and its UTC offset in milliseconds.
fn parse_now(now: &str) -> Result<(LocalDateTime, i64), StorageError> {
    let (clock, offset_ms) = split_offset(now).unwrap_or((now, Some(0)));
    offset_ms
        .and_then(|offset_ms| Some((LocalDateTime::parse(clock)?, offset_ms)))
        .ok_or_else(|| StorageError::Invalid {
            what: format!("`{now}` is not a local YYYY-MM-DDTHH:MM:SS[±HH:MM] instant"),
        })
}

/// Splits a trailing `±HH:MM` off `now`; `None` when there is none, and a
/// `None` offset when it does not read.
fn split_offset(now: &str) -> Option<(&str, Option<i64>)> {
    let at = now.len().checked_sub(6)?;
    let (clock, offset) = (now.get(..at)?, now.get(at..)?);
    let sign = match offset.as_bytes()[0] {
        b'+' => 1,
        b'-' => -1,
        _ => return None,
    };
    let (hours, minutes) = offset[1..].split_once(':')?;
    let field = |text: &str| {
        (text.len() == 2 && text.bytes().all(|b| b.is_ascii_digit()))
            .then(|| text.parse::<i64>().ok())
            .flatten()
    };
    let offset_ms = field(hours)
        .zip(field(minutes))
        .map(|(hours, minutes)| sign * (hours * 60 + minutes) * 60_000);
    Some((clock, offset_ms))
}

fn json_or(text: Option<&str>) -> Value {
    text.and_then(|text| serde_json::from_str(text).ok())
        .unwrap_or(Value::Object(Default::default()))
}

/// What a page query reads from the vault, read once for any number of
/// queries.
struct PageTasks {
    records: Vec<TaskRecord>,
    /// Index into `records` by task id.
    by_id: HashMap<String, usize>,
    /// Each record as the views read it, in `records` order.
    view_tasks: Vec<ViewTask>,
    /// Each record as the filters read it, in `records` order.
    filter_tasks: Vec<task_filter::FilterTask>,
    projects: Vec<FilterProject>,
    notes: HashMap<String, TaskNoteInfo>,
    /// The work queries with the same scope and `now` share, done once per
    /// batch: a widget export asks a hundred questions over seven days.
    shared: RefCell<HashMap<SharedKey, Rc<Shared>>>,
}

/// The archived scope, the project picker and `now`.
type SharedKey = (bool, Option<String>, LocalDateTime);

/// The rows a page query starts from, and the tab badges.
struct Shared {
    base: Vec<task_filter::FilterTask>,
    counts: TabCounts,
}

impl PageTasks {
    fn load(conn: &Connection) -> Result<Self, StorageError> {
        let records = task_records::all(conn)?;
        Ok(Self {
            by_id: records
                .iter()
                .enumerate()
                .map(|(index, task)| (task.id.clone(), index))
                .collect(),
            view_tasks: records.iter().map(TaskRecord::view_task).collect(),
            filter_tasks: records.iter().map(TaskRecord::filter_task).collect(),
            records,
            projects: filter_projects(conn)?,
            notes: note_index(conn)?,
            shared: RefCell::default(),
        })
    }

    fn shared(&self, archived_scope: bool, scope: Option<&str>, now: LocalDateTime) -> Rc<Shared> {
        let key = (archived_scope, scope.map(str::to_owned), now);
        if let Some(hit) = self.shared.borrow().get(&key) {
            return Rc::clone(hit);
        }
        // `getFilteredTasks(tasks, 'all')` — or, for the archived scope, the
        // raw list — narrowed by the project picker.
        let open: Option<HashSet<&str>> = (!archived_scope).then(|| {
            task_views::filtered(&self.view_tasks, &Selection::View("all".into()), now)
                .into_iter()
                .map(|task| task.id.as_str())
                .collect()
        });
        let base = self
            .filter_tasks
            .iter()
            .filter(|task| {
                open.as_ref()
                    .is_none_or(|ids| ids.contains(task.id.as_str()))
            })
            .filter(|task| scope.is_none_or(|project| task.project_id == project))
            .cloned()
            .collect();
        let shared = Rc::new(Shared {
            base,
            counts: task_views::tab_counts(&self.view_tasks, scope, now),
        });
        self.shared.borrow_mut().insert(key, Rc::clone(&shared));
        shared
    }

    fn view(&self, query: &TaskViewQuery) -> Result<TaskViewResult, StorageError> {
        let (now, utc_offset_ms) = parse_now(&query.now)?;
        let PageTasks {
            records,
            by_id,
            view_tasks,
            projects,
            notes,
            ..
        } = self;

        let mut filters = TaskFilters::from_json(&json_or(query.filters_json.as_deref()));
        if query.tab == "archived" {
            filters.completion = CompletionFilter::Archived;
        }
        let sort = query
            .sort_json
            .as_deref()
            .and_then(|text| serde_json::from_str::<Value>(text).ok())
            .and_then(|value| TaskSort::from_json(&value))
            .unwrap_or(TaskSort {
                field: SortField::DueDate,
                direction: SortDirection::Asc,
            });
        let archived_scope = filters.completion == CompletionFilter::Archived;
        let scope = query.project_id.as_deref();
        let shared = self.shared(archived_scope, scope, now);
        let base = &shared.base;
        let record = |id: &str| by_id.get(id).map(|&index| &records[index]);
        let filtered: Vec<&task_filter::FilterTask> = task_filter::apply_filters_and_sort(
            base,
            &filters,
            &sort,
            projects,
            now,
            query.week_starts_on,
            Some(notes),
        );

        let window = match query.tab.as_str() {
            "today" if !archived_scope => Some(DueWindow::Today),
            "tomorrow" if !archived_scope => Some(DueWindow::Tomorrow),
            "next7" if !archived_scope => Some(DueWindow::Next7),
            _ => None,
        };
        let task_ids: Vec<String> = match window {
            Some(window) => {
                let in_order: Vec<ViewTask> = filtered
                    .iter()
                    .filter_map(|task| record(&task.id))
                    .map(|task| task.view_task())
                    .collect();
                task_views::in_due_window(&in_order, window, now)
                    .into_iter()
                    .map(|task| task.id.clone())
                    .collect()
            }
            None => filtered.iter().map(|task| task.id.clone()).collect(),
        };

        let filtered_by_id: HashMap<&str, &task_filter::FilterTask> = filtered
            .iter()
            .map(|task| (task.id.as_str(), *task))
            .collect();
        let visible: Vec<&task_filter::FilterTask> = task_ids
            .iter()
            .filter_map(|id| filtered_by_id.get(id.as_str()).copied())
            .filter(|task| window.is_some() || task.parent_id.is_none())
            .collect();
        let groups = task_filter::group_tasks_for_sort(
            &visible,
            &sort.field,
            &sort.direction,
            projects,
            now,
            Some(notes),
        )
        .into_iter()
        .map(TaskGroupItem::from)
        .collect();

        let scoped_views: Cow<[ViewTask]> = match scope {
            None => Cow::Borrowed(view_tasks),
            Some(_) => Cow::Owned(task_views::scoped(view_tasks, scope)),
        };
        let done: Vec<&ViewTask> = if archived_scope {
            Vec::new()
        } else {
            match query.tab.as_str() {
                "today" => task_views::completed_today(&scoped_views, now, utc_offset_ms),
                "tomorrow" => {
                    task_views::completed_in_due_window(&scoped_views, DueWindow::Tomorrow, now)
                }
                "next7" => {
                    task_views::completed_in_due_window(&scoped_views, DueWindow::Next7, now)
                }
                _ => task_views::completed_all(&scoped_views),
            }
        };
        let matching = if done.is_empty() {
            None
        } else {
            self.matching(&filters, &sort, scope, now, query.week_starts_on)
        };
        let done_ids: Vec<String> = done
            .into_iter()
            .filter(|task| matching.as_ref().is_none_or(|ids| ids.contains(&task.id)))
            .map(|task| task.id.clone())
            .collect();
        let mut seen = HashSet::new();
        let board: Vec<ViewTask> = task_ids
            .iter()
            .chain(&done_ids)
            .filter(|id| seen.insert(id.as_str()))
            .filter_map(|id| record(id))
            .map(|task| task.view_task())
            .collect();
        let tree = TaskTree::build(&board);
        let card_ids = board
            .iter()
            .filter(|task| tree.is_root(&task.id))
            .map(|task| task.id.clone())
            .collect();
        let counts = shared.counts;
        let count = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);

        Ok(TaskViewResult {
            filtered_count: count(filtered.len()),
            rule_count: task_filter::count_rules(filters.expression.as_ref()),
            total_count: count(base.len()),
            task_ids,
            groups,
            done_ids,
            card_ids,
            counts: TaskTabCounts {
                all: counts.all,
                archived: counts.archived,
                today: counts.today,
                tomorrow: counts.tomorrow,
                next7: counts.next7,
            },
        })
    }

    /// The tasks `filters` picks in `scope`, completed ones included, which a
    /// filtered list's Done section is held to (#4924; desktop shows every
    /// completed task there). An ancestor that joins a deeper match only as
    /// context does not count. `None` when the filters pick everything.
    fn matching(
        &self,
        filters: &TaskFilters,
        sort: &TaskSort,
        scope: Option<&str>,
        now: LocalDateTime,
        week_starts_on: u32,
    ) -> Option<HashSet<String>> {
        let filters = TaskFilters {
            completion: CompletionFilter::All,
            ..filters.clone()
        };
        if filters
            == (TaskFilters {
                completion: CompletionFilter::All,
                ..TaskFilters::default()
            })
        {
            return None;
        }
        let scoped: Vec<task_filter::FilterTask>;
        let candidates = match scope {
            None => &self.filter_tasks,
            Some(project) => {
                scoped = self
                    .filter_tasks
                    .iter()
                    .filter(|task| task.project_id == project)
                    .cloned()
                    .collect();
                &scoped
            }
        };
        let (matched, context) = task_filter::apply_filters_and_sort_with_context(
            candidates,
            &filters,
            sort,
            &self.projects,
            now,
            week_starts_on,
            Some(&self.notes),
        );
        Some(
            matched
                .into_iter()
                .filter(|task| !context.contains(task.id.as_str()))
                .map(|task| task.id.clone())
                .collect(),
        )
    }
}

/// Every project as the filters read it, archived ones included (a task in an
/// archived project still sorts and groups by it).
pub(crate) fn filter_projects(conn: &Connection) -> Result<Vec<FilterProject>, StorageError> {
    let mut out = Vec::new();
    for project in projects::list(conn, true)? {
        let statuses = projects::statuses(conn, &project.id)?
            .into_iter()
            .map(|status| FilterStatus {
                status_type: StatusType::from_name(status.status_type().as_str())
                    .unwrap_or(StatusType::InProgress),
                id: status.id,
                color: status.color,
                order: status.position,
            })
            .collect();
        out.push(FilterProject {
            id: project.id,
            name: project.name,
            color: project.color,
            statuses,
        });
    }
    Ok(out)
}

/// The note index the folder and note groupings resolve source notes with.
fn note_index(conn: &Connection) -> Result<HashMap<String, TaskNoteInfo>, StorageError> {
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
