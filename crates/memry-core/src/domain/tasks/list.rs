//! Desktop's task list reads: `tasks:list` (`listTasks` and `countTasks`,
//! `apps/desktop/src/main/database/queries/tasks.ts:97-231`, wrapped by
//! `createTasksQueries().listTasks`, `packages/domain-tasks/src/queries.ts:55`),
//! `tasks:get`, `tasks:get-subtasks` and `tasks:get-tags`.
//!
//! Filters and sorts run on the `tasks` projection columns, as desktop's run
//! on its table; the rows come back from the stored payload through
//! [`task_records::by_ids`]. Subtask counts for a whole page come from one
//! grouped query, never one per row (desktop's `enrichTask` counts per row).
//!
//! Kept from desktop on purpose:
//! - `total` counts with `projectId`, `includeCompleted` and
//!   `includeArchived` only (`countTasks`), so a page filtered by status,
//!   parent, due date or tags can report `hasMore` past its last match.
//! - `search` is accepted by `TaskListSchema` and read by nothing.
//! - "Completed" is a `completedAt` value, not the status type.
//!
//! Rows that tie on the sort key are ordered by id, so offset paging is stable;
//! desktop leaves the order of ties to SQLite.

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, params, params_from_iter};
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::domain::tags;
use crate::domain::task_records::{self, TaskRecord};
use crate::storage::tag_folds;

/// The live task rows: a projection row whose stored payload is not a
/// tombstone. Every query here filters this set.
///
/// `CROSS JOIN` keeps `tasks` the outer loop, so the filters and the order run
/// on its narrow rows and indexes and only the matching rows probe their wide
/// `sync_items` row by key. With a plain `JOIN` SQLite starts from every
/// `sync_items` row of type `task`, payloads included, then sorts.
///
/// `INDEXED BY sync_items_live` (migration 0054) answers the liveness probe
/// from the partial index alone. Without `ANALYZE` statistics SQLite picks
/// the primary key, which then reads each table row for `deleted_at` and
/// `payload` (#7585). Every `data.db` this build opens has run 0054.
pub(super) const LIVE: &str = "FROM tasks t
       CROSS JOIN sync_items s INDEXED BY sync_items_live
         ON s.item_type = 'task' AND s.item_id = t.id
      WHERE t.deleted_at IS NULL
        AND s.deleted_at IS NULL
        AND s.payload IS NOT NULL";

/// `TaskListSchema.sortBy`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum SortBy {
    #[default]
    Position,
    DueDate,
    Priority,
    Created,
    Modified,
}

impl SortBy {
    fn column(self) -> &'static str {
        match self {
            Self::Position => "t.position",
            Self::DueDate => "t.due_date",
            Self::Priority => "t.priority",
            Self::Created => "t.created_at",
            Self::Modified => "t.modified_at",
        }
    }
}

/// `statusId` and `parentId` of `TaskListSchema`: absent matches any value,
/// `null` matches no value.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum Match {
    #[default]
    Any,
    Null,
    Is(String),
}

/// `TaskListSchema` after its defaults. The caller validates `limit`
/// (1 to 1000) and `offset`; `search` has no field because desktop reads none.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListQuery {
    /// An empty id filters nothing, as desktop's `if (projectId)`.
    pub project_id: Option<String>,
    pub status_id: Match,
    pub parent_id: Match,
    pub include_completed: bool,
    pub include_archived: bool,
    /// Inclusive `YYYY-MM-DD` bounds on `dueDate`; empty filters nothing.
    pub due_before: Option<String>,
    pub due_after: Option<String>,
    /// A task matches when it carries every tag, by tag fold.
    pub tags: Vec<String>,
    pub sort_by: SortBy,
    pub descending: bool,
    pub limit: u32,
    pub offset: u32,
}

impl Default for ListQuery {
    fn default() -> Self {
        Self {
            project_id: None,
            status_id: Match::Any,
            parent_id: Match::Any,
            include_completed: false,
            include_archived: false,
            due_before: None,
            due_after: None,
            tags: Vec::new(),
            sort_by: SortBy::Position,
            descending: false,
            limit: 100,
            offset: 0,
        }
    }
}

/// Desktop's `TaskListItem`: the task and its direct subtasks' counts.
#[derive(Debug, Clone, PartialEq)]
pub struct TaskListItem {
    pub task: TaskRecord,
    /// Live direct subtasks, archived and completed ones included.
    pub subtask_count: i64,
    /// Those with a `completedAt`.
    pub completed_subtask_count: i64,
}

impl TaskListItem {
    pub fn has_subtasks(&self) -> bool {
        self.subtask_count > 0
    }
}

/// `TaskListResult`.
#[derive(Debug, Clone, PartialEq)]
pub struct TaskPage {
    pub tasks: Vec<TaskListItem>,
    pub total: i64,
    pub has_more: bool,
}

/// One tag across every live task, `getAllTaskTags`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TagCount {
    /// The smallest spelling by code unit among the tag's spellings
    /// (SQLite's `min`).
    pub tag: String,
    pub count: i64,
}

/// `tasks:list`. An ordered scan of the counted rows reads the page and stops
/// at its last row; each row carries whether the page's own filters match it.
/// `total` is one `COUNT(*)` over the counted rows (`countTasks`), which scans
/// `tasks` in table order: the ordered scan pays an index-to-row hop per row,
/// so counting through it cost a third more over a whole vault (#7585).
pub fn page(conn: &Connection, query: &ListQuery) -> Result<TaskPage, StorageError> {
    let mut counted = Filter::default();
    counted.counted(query);
    let mut matched = Filter::default();
    match &query.status_id {
        Match::Any => {}
        Match::Null => matched.and("t.status_id IS NULL", None),
        Match::Is(id) => matched.and("t.status_id = ?", Some(id.clone())),
    }
    match &query.parent_id {
        Match::Any => {}
        Match::Null => matched.and("t.parent_id IS NULL", None),
        Match::Is(id) => matched.and("t.parent_id = ?", Some(id.clone())),
    }
    if let Some(day) = non_empty(&query.due_before) {
        matched.and("t.due_date <= ?", Some(day));
    }
    if let Some(day) = non_empty(&query.due_after) {
        matched.and("t.due_date >= ?", Some(day));
    }
    let direction = if query.descending { "DESC" } else { "ASC" };
    let order = format!("{} {direction}, t.id", query.sort_by.column());
    let wanted: HashSet<String> = query.tags.iter().map(|tag| tags::fold(tag)).collect();
    let use_folded_tags = !wanted.is_empty() && !tag_folds::has_owed(conn)?;
    let limit = query.limit as usize;
    let offset = query.offset as usize;
    let mut tag_filter_sql = String::new();
    let mut tag_filter_args: Vec<SqlValue> = Vec::new();
    if use_folded_tags {
        // Choose between `IN` (materializes matching task ids and sorts — fastest for
        // rare tags) and `EXISTS` (walks `tasks_position` in order and stops at `limit`
        // — fastest for common tags on early pages sorted by position).
        let use_exists = query.sort_by == SortBy::Position
            && offset.saturating_add(limit) <= 200
            && wanted.iter().all(|fold| {
                conn.prepare_cached(
                    "SELECT COUNT(*) FROM (SELECT 1 FROM task_tags WHERE tag_folded = ?1 LIMIT 201)",
                )
                .and_then(|mut s| s.query_row([fold], |row| row.get::<_, i64>(0)))
                .unwrap_or(0)
                    > 200
            });
        for fold in &wanted {
            if use_exists {
                tag_filter_sql.push_str(
                    " AND EXISTS (SELECT 1 FROM task_tags tt WHERE tt.tag_folded = ? AND tt.task_id = t.id)",
                );
            } else {
                tag_filter_sql
                    .push_str(" AND t.id IN (SELECT task_id FROM task_tags WHERE tag_folded = ?)");
            }
            tag_filter_args.push(SqlValue::from(fold.clone()));
        }
    }
    // A row is its id, then whether the page's own filters match it (when the
    // query has any), then its stored tags (when filtering tags in Rust).
    let mut select = String::from("t.id");
    let hit_at = (!matched.sql.is_empty()).then(|| {
        select.push_str(&format!(", COALESCE(1{}, 0)", matched.sql));
        1
    });
    let tags_at = (!wanted.is_empty() && !use_folded_tags).then(|| {
        select.push_str(", t.tags");
        hit_at.map_or(1, |_| 2)
    });
    let mut args = matched.args;
    args.extend(counted.args.iter().cloned());
    args.extend(tag_filter_args);
    let mut statement = conn
        .prepare(&format!(
            "SELECT {select} {LIVE}{}{tag_filter_sql} ORDER BY {order}",
            counted.sql
        ))
        .map_err(failed)?;
    let mut rows = statement.query(params_from_iter(args)).map_err(failed)?;
    let mut matches = 0_usize;
    let mut ids = Vec::new();
    while ids.len() < limit
        && let Some(row) = rows.next().map_err(failed)?
    {
        if let Some(at) = hit_at
            && !row.get::<_, bool>(at).map_err(failed)?
        {
            continue;
        }
        if let Some(at) = tags_at {
            let folds: HashSet<String> = row
                .get::<_, Option<String>>(at)
                .map_err(failed)?
                .map(|text| tag_list(&text).iter().map(|tag| tags::fold(tag)).collect())
                .unwrap_or_default();
            if !wanted.is_subset(&folds) {
                continue;
            }
        }
        if matches >= offset {
            ids.push(row.get::<_, String>(0).map_err(failed)?);
        }
        matches += 1;
    }
    let total = conn
        .query_row(
            &format!("SELECT COUNT(*) {LIVE}{}", counted.sql),
            params_from_iter(counted.args),
            |row| row.get::<_, i64>(0),
        )
        .map_err(failed)?;
    let tasks = items(conn, &ids)?;
    let has_more = i64::try_from(offset + tasks.len()).unwrap_or(i64::MAX) < total;
    Ok(TaskPage {
        tasks,
        total,
        has_more,
    })
}

/// `tasks:get`: the live task with its subtask counts, or `None`.
pub fn get(conn: &Connection, id: &str) -> Result<Option<TaskListItem>, StorageError> {
    Ok(items(conn, &[id.to_owned()])?.into_iter().next())
}

/// Live task titles for `ids` (matching [`LIVE`]), in chunked `IN (...)` queries.
pub fn titles_by_ids(
    conn: &Connection,
    ids: &[&str],
) -> Result<HashMap<String, String>, StorageError> {
    let mut out = HashMap::new();
    if ids.is_empty() {
        return Ok(out);
    }
    for chunk in ids.chunks(500) {
        let ph = vec!["?"; chunk.len()].join(",");
        let mut statement = conn
            .prepare(&format!("SELECT t.id, t.title {LIVE} AND t.id IN ({ph})"))
            .map_err(failed)?;
        let rows = statement
            .query_map(params_from_iter(chunk.iter()), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(failed)?;
        for row in rows {
            let (id, title) = row.map_err(failed)?;
            out.insert(id, title);
        }
    }
    Ok(out)
}

/// `tasks:get-subtasks` (`getSubtasks`): every live direct subtask, completed
/// and archived ones included, by position.
pub fn subtasks(conn: &Connection, parent_id: &str) -> Result<Vec<TaskListItem>, StorageError> {
    let ids = ids_where(
        conn,
        "AND t.parent_id = ?",
        vec![SqlValue::from(parent_id.to_owned())],
        "t.position, t.id",
    )?;
    items(conn, &ids)
}

/// `tasks:get-tags` (`getAllTaskTags`): one row per tag fold over every live
/// task, archived and completed ones included, most used first; ties by tag.
pub fn tag_counts(conn: &Connection) -> Result<Vec<TagCount>, StorageError> {
    if !tag_folds::has_owed(conn)? {
        let mut statement = conn
            .prepare_cached(
                "SELECT MIN(tag), SUM(occ)
                   FROM task_tags
                  WHERE sync_live = 1
                  GROUP BY tag_folded
                  ORDER BY SUM(occ) DESC, MIN(tag)",
            )
            .map_err(failed)?;
        let rows = statement
            .query_map([], |row| {
                Ok(TagCount {
                    tag: row.get(0)?,
                    count: row.get(1)?,
                })
            })
            .map_err(failed)?;
        return rows.collect::<Result<Vec<_>, _>>().map_err(failed);
    }
    let mut statement = conn
        .prepare(&format!("SELECT t.tags {LIVE} AND t.tags IS NOT NULL"))
        .map_err(failed)?;
    let rows = statement
        .query_map(params![], |row| row.get::<_, String>(0))
        .map_err(failed)?;
    let mut by_fold: BTreeMap<String, TagCount> = BTreeMap::new();
    for row in rows {
        for tag in tag_list(&row.map_err(failed)?) {
            let entry = by_fold.entry(tags::fold(&tag)).or_insert_with(|| TagCount {
                tag: tag.clone(),
                count: 0,
            });
            entry.count += 1;
            if tag < entry.tag {
                entry.tag = tag;
            }
        }
    }
    let mut counts: Vec<TagCount> = by_fold.into_values().collect();
    counts.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.tag.cmp(&b.tag)));
    Ok(counts)
}

/// The tasks among `ids`, in that order, each with its subtask counts: one
/// query for the rows, one for the counts.
pub(super) fn items(conn: &Connection, ids: &[String]) -> Result<Vec<TaskListItem>, StorageError> {
    let records = task_records::by_ids(conn, ids)?;
    if records.is_empty() {
        return Ok(Vec::new());
    }
    let parents: Vec<&str> = records.iter().map(|task| task.id.as_str()).collect();
    let mut statement = conn
        .prepare(&format!(
            "SELECT t.parent_id, COUNT(*), SUM(t.completed_at IS NOT NULL)
             {LIVE} AND t.parent_id IN (SELECT value FROM json_each(?1))
             GROUP BY t.parent_id"
        ))
        .map_err(failed)?;
    let rows = statement
        .query_map(params![json_list(&parents)?], |row| {
            Ok((
                row.get::<_, String>(0)?,
                (row.get::<_, i64>(1)?, row.get::<_, i64>(2)?),
            ))
        })
        .map_err(failed)?;
    let mut counts = HashMap::new();
    for row in rows {
        let (parent, pair) = row.map_err(failed)?;
        counts.insert(parent, pair);
    }
    Ok(records
        .into_iter()
        .map(|task| {
            let (subtask_count, completed_subtask_count) =
                counts.get(&task.id).copied().unwrap_or((0, 0));
            TaskListItem {
                task,
                subtask_count,
                completed_subtask_count,
            }
        })
        .collect())
}

/// Ids of the live tasks that match `filter` (SQL starting with `AND`, or
/// empty), in `order`.
pub(super) fn ids_where(
    conn: &Connection,
    filter: &str,
    args: Vec<SqlValue>,
    order: &str,
) -> Result<Vec<String>, StorageError> {
    let mut statement = conn
        .prepare(&format!("SELECT t.id {LIVE} {filter} ORDER BY {order}"))
        .map_err(failed)?;
    let rows = statement
        .query_map(params_from_iter(args), |row| row.get::<_, String>(0))
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}

/// An `AND`-joined SQL filter and its positional arguments.
#[derive(Default)]
struct Filter {
    sql: String,
    args: Vec<SqlValue>,
}

impl Filter {
    fn and(&mut self, clause: &str, arg: Option<String>) {
        self.sql.push_str(" AND ");
        self.sql.push_str(clause);
        if let Some(arg) = arg {
            self.args.push(SqlValue::from(arg));
        }
    }

    /// The filters `countTasks` shares with `listTasks`: `total` counts the
    /// rows these match.
    fn counted(&mut self, query: &ListQuery) {
        if let Some(project_id) = non_empty(&query.project_id) {
            self.and("t.project_id = ?", Some(project_id));
        }
        if !query.include_completed {
            self.and("t.completed_at IS NULL", None);
        }
        if !query.include_archived {
            self.and("t.archived_at IS NULL", None);
        }
    }
}

fn non_empty(value: &Option<String>) -> Option<String> {
    value.clone().filter(|text| !text.is_empty())
}

/// The string entries of a stored `tags` JSON array; anything else is none.
fn tag_list(stored: &str) -> Vec<String> {
    match serde_json::from_str::<Value>(stored) {
        Ok(Value::Array(items)) => items
            .into_iter()
            .filter_map(|item| match item {
                Value::String(tag) => Some(tag),
                _ => None,
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn json_list(ids: &[&str]) -> Result<String, StorageError> {
    serde_json::to_string(ids).map_err(|error| StorageError::Failed {
        what: format!("task ids will not encode: {error}"),
    })
}

#[cfg(test)]
#[path = "list_plan_tests.rs"]
mod plan_tests;
