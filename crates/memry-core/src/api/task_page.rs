//! `PageTasks`: answers one or many [`TaskViewQuery`] calls over one read of
//! the vault, caching task trees, scope subsets, tab counts, and static filter
//! sorts across a batch (such as a 7-day widget export).

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use rusqlite::Connection;
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::api::task_page_tree::{
    IndexTree, ParentLink, board_root_ids, compute_open_all_mask, in_due_window_indices,
    resolve_parent_links,
};
use crate::api::task_records::TaskGroupItem;
use crate::api::tasks::{
    TaskTabCounts, TaskViewQuery, TaskViewResult, load_filter_projects, note_index,
};
use crate::domain::calendar::{CivilDate, LocalDateTime};
use crate::domain::task_filter::{
    self, CompletionFilter, DueDateKind, ExpressionContext, FilterProject, FilterTask,
    SortDirection, SortField, TaskFilters, TaskNoteInfo, TaskSort,
};
use crate::domain::task_records::{self, TaskRecord};
use crate::domain::task_views::{self, DueWindow, TabCounts, ViewTask};

/// Precomputed per-scope view slices independent of `now`.
pub(crate) struct ScopeViews {
    /// Record indices of `filtered(scoped, "all")`, all of which are placed.
    open_placed: Vec<usize>,
    archived_top_count: u32,
    /// Record indices of `placed(scoped)` with `completed_at.is_some()`.
    placed_completed: Vec<usize>,
    /// Record indices of `completed_all(scoped)`.
    completed_all: Vec<usize>,
}

type BaseSetCache = RefCell<HashMap<(bool, Option<String>), Rc<IndexTree>>>;
type ScopeViewsCache = RefCell<HashMap<Option<String>, Rc<ScopeViews>>>;
type StaticFilterKey = (bool, Option<String>, Option<String>, Option<String>, u32);
type StaticMatchingKey = (Option<String>, Option<String>, u32);

/// What a page query reads from the vault, read once for any number of queries.
pub(crate) struct PageTasks {
    records: Vec<TaskRecord>,
    by_id: HashMap<String, usize>,
    parent_links: Vec<ParentLink>,
    view_tasks: Vec<ViewTask>,
    filter_tasks: Vec<FilterTask>,
    projects: Vec<FilterProject>,
    pub(crate) notes: Option<HashMap<String, TaskNoteInfo>>,
    /// Which records pass `task_views::filtered(view_tasks, Selection::View("all"))`.
    open_all_mask: Vec<bool>,
    pub(crate) base_sets: BaseSetCache,
    pub(crate) scope_views: ScopeViewsCache,
    tab_counts: RefCell<HashMap<(Option<String>, CivilDate), TabCounts>>,
    pub(crate) static_filtered: RefCell<HashMap<StaticFilterKey, Rc<Vec<usize>>>>,
    static_matching: RefCell<HashMap<StaticMatchingKey, Rc<Option<Vec<bool>>>>>,
}

impl PageTasks {
    pub(crate) fn load(conn: &Connection, needs_notes: bool) -> Result<Self, StorageError> {
        let (projects, status_types) = load_filter_projects(conn)?;
        let records = task_records::all_with_status_types(conn, &status_types)?;
        let notes = needs_notes.then(|| note_index(conn)).transpose()?;
        Ok(Self::from_loaded(records, projects, notes))
    }

    pub(crate) fn from_loaded(
        records: Vec<TaskRecord>,
        projects: Vec<FilterProject>,
        notes: Option<HashMap<String, TaskNoteInfo>>,
    ) -> Self {
        let mut by_id = HashMap::with_capacity(records.len());
        for (index, task) in records.iter().enumerate() {
            by_id.insert(task.id.clone(), index);
        }
        let parent_links = resolve_parent_links(&records, &by_id);
        let view_tasks: Vec<ViewTask> = records.iter().map(TaskRecord::view_task).collect();
        let filter_tasks: Vec<FilterTask> = records.iter().map(TaskRecord::filter_task).collect();
        let open_all_mask = compute_open_all_mask(&records, &view_tasks, &parent_links);
        Self {
            records,
            by_id,
            parent_links,
            view_tasks,
            filter_tasks,
            projects,
            notes,
            open_all_mask,
            base_sets: RefCell::default(),
            scope_views: RefCell::default(),
            tab_counts: RefCell::default(),
            static_filtered: RefCell::default(),
            static_matching: RefCell::default(),
        }
    }

    pub(crate) fn into_records(self) -> Vec<TaskRecord> {
        self.records
    }

    fn base_set(&self, archived_scope: bool, scope: Option<&str>) -> Rc<IndexTree> {
        let key = (archived_scope, scope.map(str::to_owned));
        if let Some(hit) = self.base_sets.borrow().get(&key) {
            return Rc::clone(hit);
        }
        let indices: Vec<usize> = (0..self.records.len())
            .filter(|&i| archived_scope || self.open_all_mask[i])
            .filter(|&i| scope.is_none_or(|project| self.filter_tasks[i].project_id == project))
            .collect();
        let tree = Rc::new(IndexTree::build(indices, &self.records, &self.parent_links));
        self.base_sets.borrow_mut().insert(key, Rc::clone(&tree));
        tree
    }

    fn scope_views(&self, scope: Option<&str>) -> Rc<ScopeViews> {
        let key = scope.map(str::to_owned);
        if let Some(hit) = self.scope_views.borrow().get(&key) {
            return Rc::clone(hit);
        }
        let mut live_scoped = Vec::new();
        let mut archived_top_count = 0u32;
        let mut completed_all = Vec::new();
        for (i, task) in self.view_tasks.iter().enumerate() {
            if scope.is_some_and(|project| task.project_id != project) {
                continue;
            }
            if task.archived_at.is_some() {
                if task.parent_id.is_none() {
                    archived_top_count = archived_top_count.saturating_add(1);
                }
            } else {
                live_scoped.push(i);
                if task.completed_at.is_some() && task.parent_id.is_none() {
                    completed_all.push(i);
                }
            }
        }
        let live_tree = IndexTree::build(live_scoped, &self.records, &self.parent_links);
        let placed_mask = live_tree.placed_mask();
        let placed_completed: Vec<usize> = live_tree
            .indices
            .iter()
            .enumerate()
            .filter(|&(pos, &rec)| placed_mask[pos] && self.view_tasks[rec].completed_at.is_some())
            .map(|(_, &rec)| rec)
            .collect();
        let mut open_mask = vec![false; live_tree.indices.len()];
        let mut descendants = Vec::new();
        for &root in &live_tree.roots {
            if !self.view_tasks[live_tree.indices[root]].done {
                open_mask[root] = true;
                descendants.clear();
                live_tree.descendants(root, &mut descendants);
                for &d in &descendants {
                    open_mask[d] = true;
                }
            }
        }
        let open_placed: Vec<usize> = live_tree
            .indices
            .iter()
            .enumerate()
            .filter(|&(pos, _)| open_mask[pos])
            .map(|(_, &rec)| rec)
            .collect();
        let views = Rc::new(ScopeViews {
            open_placed,
            archived_top_count,
            placed_completed,
            completed_all,
        });
        self.scope_views.borrow_mut().insert(key, Rc::clone(&views));
        views
    }

    fn tab_counts(&self, scope: Option<&str>, now: LocalDateTime) -> TabCounts {
        let day = now.date();
        let key = (scope.map(str::to_owned), day);
        if let Some(&hit) = self.tab_counts.borrow().get(&key) {
            return hit;
        }
        let sv = self.scope_views(scope);
        let today_start = day.start_ms();
        let today_end = day.end_ms();
        let tomorrow_start = day.add_days(1).start_ms();
        let tomorrow_end = day.add_days(1).end_ms();
        let next7_end = day.add_days(6).end_ms();
        let mut today_count = 0u32;
        let mut tomorrow_count = 0u32;
        let mut next7_count = 0u32;
        for &rec in &sv.open_placed {
            let task = &self.view_tasks[rec];
            if task.done {
                continue;
            }
            let due_day = task.due.map(LocalDateTime::date);
            let started = task.start.is_some_and(|start| start.date() <= day);
            if started && due_day.is_none_or(|d| d >= day) {
                today_count += 1;
            } else if let (Some(due), Some(d)) = (task.due, due_day)
                && (d < day || (today_start..=today_end).contains(&due.ms()))
            {
                today_count += 1;
            }
            if let (Some(due), Some(d)) = (task.due, due_day) {
                if d >= day && (tomorrow_start..=tomorrow_end).contains(&due.ms()) {
                    tomorrow_count += 1;
                }
                if d < day || (today_start..=next7_end).contains(&due.ms()) {
                    next7_count += 1;
                }
            }
        }
        let counts = TabCounts {
            all: u32::try_from(sv.open_placed.len()).unwrap_or(u32::MAX),
            archived: sv.archived_top_count,
            today: today_count,
            tomorrow: tomorrow_count,
            next7: next7_count,
        };
        self.tab_counts.borrow_mut().insert(key, counts);
        counts
    }

    fn filter_and_sort(
        &self,
        tree: &IndexTree,
        filters: &TaskFilters,
        sort: Option<&TaskSort>,
        now: LocalDateTime,
        week_starts_on: u32,
    ) -> (Vec<usize>, Vec<bool>) {
        let ctx = ExpressionContext {
            now,
            week_starts_on,
            note_index: self.notes.as_ref(),
        };
        let n = tree.indices.len();
        let root_refs: Vec<&FilterTask> = tree
            .roots
            .iter()
            .map(|&pos| &self.filter_tasks[tree.indices[pos]])
            .collect();
        let mut included = vec![false; n];
        let mut context = vec![false; n];
        let mut desc = Vec::new();
        let mut include_branch = |pos: usize, included: &mut [bool], context: &mut [bool]| {
            included[pos] = true;
            context[pos] = false;
            desc.clear();
            tree.descendants(pos, &mut desc);
            for &d in &desc {
                included[d] = true;
                context[d] = false;
            }
        };
        for matched in task_filter::apply_filter_chain(&root_refs, filters, &self.projects, &ctx) {
            if let Some(&rec) = self.by_id.get(&matched.id)
                && let Some(pos) = tree.pos_of[rec]
            {
                include_branch(pos, &mut included, &mut context);
            }
        }
        if task_filter::has_narrowing_filter(filters) {
            let deeper: Vec<&FilterTask> = (0..n)
                .filter(|&pos| !tree.is_root[pos] && !included[pos])
                .map(|pos| &self.filter_tasks[tree.indices[pos]])
                .collect();
            for matched in task_filter::apply_filter_chain(&deeper, filters, &self.projects, &ctx) {
                let Some(&rec) = self.by_id.get(&matched.id) else {
                    continue;
                };
                let Some(pos) = tree.pos_of[rec] else {
                    continue;
                };
                if included[pos] && !context[pos] {
                    continue;
                }
                let ancestors = tree.ancestors(pos);
                if !ancestors.last().is_some_and(|&top| tree.is_root[top]) {
                    continue;
                }
                for ancestor in ancestors {
                    if !included[ancestor] {
                        included[ancestor] = true;
                        context[ancestor] = true;
                    }
                }
                include_branch(pos, &mut included, &mut context);
            }
        }
        let mut ordered_refs: Vec<&FilterTask> = Vec::new();
        for &pos in &tree.roots {
            if included[pos] {
                ordered_refs.push(&self.filter_tasks[tree.indices[pos]]);
            }
        }
        for (pos, &rec) in tree.indices.iter().enumerate() {
            if !tree.is_root[pos] && included[pos] {
                ordered_refs.push(&self.filter_tasks[rec]);
            }
        }
        let final_refs = match sort {
            Some(sort) => task_filter::sort_tasks_advanced(&ordered_refs, sort, &self.projects),
            None => ordered_refs,
        };
        let ordered_indices: Vec<usize> = final_refs
            .into_iter()
            .filter_map(|task| self.by_id.get(&task.id).copied())
            .collect();
        let mut context_by_rec = vec![false; self.records.len()];
        for (pos, &rec) in tree.indices.iter().enumerate() {
            if context[pos] {
                context_by_rec[rec] = true;
            }
        }
        (ordered_indices, context_by_rec)
    }

    fn filtered_indices(
        &self,
        archived_scope: bool,
        scope: Option<&str>,
        query: &TaskViewQuery,
        filters: &TaskFilters,
        sort: &TaskSort,
        now: LocalDateTime,
    ) -> (usize, Rc<Vec<usize>>) {
        let base = self.base_set(archived_scope, scope);
        let total = base.indices.len();
        if !filters_depend_on_now(filters) {
            let key = (
                archived_scope,
                scope.map(str::to_owned),
                query.filters_json.clone(),
                query.sort_json.clone(),
                query.week_starts_on,
            );
            if let Some(hit) = self.static_filtered.borrow().get(&key) {
                return (total, Rc::clone(hit));
            }
            let (indices, _) =
                self.filter_and_sort(&base, filters, Some(sort), now, query.week_starts_on);
            let rc = Rc::new(indices);
            self.static_filtered
                .borrow_mut()
                .insert(key, Rc::clone(&rc));
            return (total, rc);
        }
        let (indices, _) =
            self.filter_and_sort(&base, filters, Some(sort), now, query.week_starts_on);
        (total, Rc::new(indices))
    }

    fn matching_done_mask(
        &self,
        query: &TaskViewQuery,
        filters: &TaskFilters,
        scope: Option<&str>,
        now: LocalDateTime,
    ) -> Rc<Option<Vec<bool>>> {
        let done_filters = TaskFilters {
            completion: CompletionFilter::All,
            ..filters.clone()
        };
        if done_filters
            == (TaskFilters {
                completion: CompletionFilter::All,
                ..TaskFilters::default()
            })
        {
            return Rc::new(None);
        }
        let is_static = !filters_depend_on_now(&done_filters);
        let key = (
            scope.map(str::to_owned),
            query.filters_json.clone(),
            query.week_starts_on,
        );
        if is_static && let Some(hit) = self.static_matching.borrow().get(&key) {
            return Rc::clone(hit);
        }
        // `base_set(true, scope)` holds every record in `scope`, archived included.
        let all_in_scope = self.base_set(true, scope);
        let (matched, context) = self.filter_and_sort(
            &all_in_scope,
            &done_filters,
            None,
            now,
            query.week_starts_on,
        );
        let mut mask = vec![false; self.records.len()];
        for rec in matched {
            if !context[rec] {
                mask[rec] = true;
            }
        }
        let rc = Rc::new(Some(mask));
        if is_static {
            self.static_matching
                .borrow_mut()
                .insert(key, Rc::clone(&rc));
        }
        rc
    }

    pub(crate) fn view(&self, query: &TaskViewQuery) -> Result<TaskViewResult, StorageError> {
        let now = parse_now(&query.now)?;
        let (filters, sort) = parse_query_options(query);
        let archived_scope = filters.completion == CompletionFilter::Archived;
        let scope = query.project_id.as_deref();
        let (total_len, filtered) =
            self.filtered_indices(archived_scope, scope, query, &filters, &sort, now);

        let window = match query.tab.as_str() {
            "today" if !archived_scope => Some(DueWindow::Today),
            "tomorrow" if !archived_scope => Some(DueWindow::Tomorrow),
            "next7" if !archived_scope => Some(DueWindow::Next7),
            _ => None,
        };
        let task_indices: Vec<usize> = match window {
            Some(window) => in_due_window_indices(
                &filtered,
                &self.records,
                &self.view_tasks,
                &self.parent_links,
                window,
                now,
            ),
            None => filtered.as_ref().clone(),
        };
        let task_ids: Vec<String> = task_indices
            .iter()
            .map(|&rec| self.records[rec].id.clone())
            .collect();

        let visible: Vec<&FilterTask> = task_indices
            .iter()
            .map(|&rec| &self.filter_tasks[rec])
            .filter(|task| window.is_some() || task.parent_id.is_none())
            .collect();
        let groups = task_filter::group_tasks_for_sort(
            &visible,
            &sort.field,
            &sort.direction,
            &self.projects,
            now,
            self.notes.as_ref(),
        )
        .into_iter()
        .map(TaskGroupItem::from)
        .collect();

        let done_candidates: Vec<usize> = if archived_scope {
            Vec::new()
        } else {
            let sv = self.scope_views(scope);
            match query.tab.as_str() {
                "today" => {
                    let day = query.today_bounds.map_or_else(
                        || task_views::utc_day(now),
                        |bounds| bounds.start_ms..bounds.end_ms,
                    );
                    sv.placed_completed
                        .iter()
                        .copied()
                        .filter(|&rec| {
                            self.view_tasks[rec]
                                .completed_at
                                .is_some_and(|at| day.contains(&at.ms()))
                        })
                        .collect()
                }
                "tomorrow" => {
                    let today = now.date();
                    let start = today.add_days(1).start_ms();
                    let end = today.add_days(1).end_ms();
                    sv.placed_completed
                        .iter()
                        .copied()
                        .filter(|&rec| {
                            self.view_tasks[rec]
                                .due
                                .is_some_and(|due| (start..=end).contains(&due.ms()))
                        })
                        .collect()
                }
                "next7" => {
                    let today = now.date();
                    let start = today.start_ms();
                    let end = today.add_days(6).end_ms();
                    sv.placed_completed
                        .iter()
                        .copied()
                        .filter(|&rec| {
                            self.view_tasks[rec]
                                .due
                                .is_some_and(|due| (start..=end).contains(&due.ms()))
                        })
                        .collect()
                }
                _ => sv.completed_all.clone(),
            }
        };
        let done_indices: Vec<usize> = if done_candidates.is_empty() {
            Vec::new()
        } else {
            let matching = self.matching_done_mask(query, &filters, scope, now);
            match matching.as_ref() {
                None => done_candidates,
                Some(mask) => done_candidates
                    .into_iter()
                    .filter(|&rec| mask[rec])
                    .collect(),
            }
        };
        let done_ids: Vec<String> = done_indices
            .iter()
            .map(|&rec| self.records[rec].id.clone())
            .collect();

        let mut seen = vec![false; self.records.len()];
        let mut board_indices = Vec::with_capacity(task_indices.len() + done_indices.len());
        for &rec in task_indices.iter().chain(&done_indices) {
            if !seen[rec] {
                seen[rec] = true;
                board_indices.push(rec);
            }
        }
        let card_ids = board_root_ids(&board_indices, &self.records, &self.parent_links);
        let counts = self.tab_counts(scope, now);
        let count = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);

        Ok(TaskViewResult {
            filtered_count: count(filtered.len()),
            rule_count: task_filter::count_rules(filters.expression.as_ref()),
            total_count: count(total_len),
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
}

pub(crate) fn query_needs_notes(query: &TaskViewQuery) -> bool {
    let (filters, sort) = parse_query_options(query);
    matches!(sort.field, SortField::Folder | SortField::Note)
        || !filters.folder_paths.is_empty()
        || !filters.note_ids.is_empty()
        || task_filter::expression_uses_location(filters.expression.as_ref())
}

fn filters_depend_on_now(filters: &TaskFilters) -> bool {
    !matches!(
        filters.due_date.kind,
        DueDateKind::Any | DueDateKind::None | DueDateKind::Custom | DueDateKind::Other(_)
    ) || task_filter::expression_uses_due(filters.expression.as_ref())
}

fn parse_query_options(query: &TaskViewQuery) -> (TaskFilters, TaskSort) {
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
    (filters, sort)
}

fn parse_now(now: &str) -> Result<LocalDateTime, StorageError> {
    LocalDateTime::parse(now).ok_or_else(|| StorageError::Invalid {
        what: format!("`{now}` is not a local YYYY-MM-DDTHH:MM:SS instant"),
    })
}

fn json_or(text: Option<&str>) -> Value {
    text.and_then(|text| serde_json::from_str(text).ok())
        .unwrap_or(Value::Object(Default::default()))
}
