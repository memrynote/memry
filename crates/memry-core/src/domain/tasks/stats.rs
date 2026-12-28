//! Desktop's dated task reads: `tasks:get-stats`, `tasks:get-today`,
//! `tasks:get-upcoming` and `tasks:get-overdue`
//! (`apps/desktop/src/main/database/queries/tasks.ts:295-410,802-836`).
//!
//! "Today" is the device's local date, which the caller passes in. Due dates
//! compare as `YYYY-MM-DD` text, as desktop's do. "Open" means no
//! `completedAt`; archived tasks never count.

use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, params, params_from_iter};

use super::list::{LIVE, TaskListItem, ids_where, items};
use crate::api::errors::StorageError;
use crate::domain::calendar::CivilDate;
use crate::domain::notes::failed;
use crate::domain::task_records::{self, TaskRecord};

/// `getTaskStats` over the live, unarchived tasks.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TaskStats {
    /// Completed ones included.
    pub total: i64,
    pub completed: i64,
    /// Open, due before today.
    pub overdue: i64,
    /// Open, due today.
    pub due_today: i64,
    /// Open, due from today through today plus 7 days.
    pub due_this_week: i64,
}

/// Counts over every live task — completed and archived included — against an
/// arbitrary `YYYY-MM-DD` reference date (CLI `tasks stats`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AllTaskStats {
    pub total: i64,
    pub completed: i64,
    pub archived: i64,
    /// Uncompleted (including archived) with non-empty `due_date < date`.
    pub overdue: i64,
    /// Uncompleted (including archived) with non-empty `due_date = date`.
    pub due_today: i64,
}

/// Single-query SQL aggregate for CLI `tasks stats`.
pub fn all_stats(conn: &Connection, date: &str) -> Result<AllTaskStats, StorageError> {
    conn.query_row(
        &format!(
            "SELECT COUNT(*),
                    COALESCE(SUM(t.completed_at IS NOT NULL AND t.completed_at <> ''), 0),
                    COALESCE(SUM(t.archived_at IS NOT NULL AND t.archived_at <> ''), 0),
                    COALESCE(SUM(COALESCE(t.completed_at, '') = ''
                                 AND t.due_date IS NOT NULL
                                 AND t.due_date <> ''
                                 AND t.due_date < ?1), 0),
                    COALESCE(SUM(COALESCE(t.completed_at, '') = ''
                                 AND t.due_date IS NOT NULL
                                 AND t.due_date <> ''
                                 AND t.due_date = ?1), 0)
             {LIVE}"
        ),
        params![date],
        |row| {
            Ok(AllTaskStats {
                total: row.get(0)?,
                completed: row.get(1)?,
                archived: row.get(2)?,
                overdue: row.get(3)?,
                due_today: row.get(4)?,
            })
        },
    )
    .map_err(failed)
}

/// Open, unarchived live tasks with `due_date = date`, in `(position, id)` order.
/// Uses `idx_tasks_due_date` + `sync_items_live` and sorts the matched records in Rust
/// so SQLite never scans `tasks_position`.
pub fn open_due_on(conn: &Connection, date: &str) -> Result<Vec<TaskRecord>, StorageError> {
    if date.is_empty() {
        return Ok(Vec::new());
    }
    open_due_records(
        conn,
        "AND t.due_date = ?",
        vec![SqlValue::from(date.to_owned())],
    )
}

/// Open, unarchived live tasks with `from <= due_date <= until`, in `(position, id)` order.
pub fn open_due_between(
    conn: &Connection,
    from: &str,
    until: &str,
) -> Result<Vec<TaskRecord>, StorageError> {
    if from.is_empty() || until < from {
        return Ok(Vec::new());
    }
    open_due_records(
        conn,
        "AND t.due_date >= ? AND t.due_date <= ?",
        vec![
            SqlValue::from(from.to_owned()),
            SqlValue::from(until.to_owned()),
        ],
    )
}

/// Open, unarchived live tasks with non-empty `due_date < date`, in `(position, id)` order.
pub fn open_overdue(conn: &Connection, date: &str) -> Result<Vec<TaskRecord>, StorageError> {
    if date.is_empty() {
        return Ok(Vec::new());
    }
    open_due_records(
        conn,
        "AND t.due_date > '' AND t.due_date < ?",
        vec![SqlValue::from(date.to_owned())],
    )
}

fn open_due_records(
    conn: &Connection,
    due_clause: &str,
    args: Vec<SqlValue>,
) -> Result<Vec<TaskRecord>, StorageError> {
    let mut statement = conn
        .prepare(&format!(
            "SELECT t.id {LIVE}
                AND t.archived_at IS NULL
                AND t.completed_at IS NULL
                AND t.due_date IS NOT NULL
                {due_clause}"
        ))
        .map_err(failed)?;
    let ids = statement
        .query_map(params_from_iter(args), |row| row.get::<_, String>(0))
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    let mut records = task_records::by_ids(conn, &ids)?;
    records.sort_by(|a, b| a.position.cmp(&b.position).then_with(|| a.id.cmp(&b.id)));
    Ok(records)
}

/// `getTaskStats`.
pub fn stats(conn: &Connection, today: CivilDate) -> Result<TaskStats, StorageError> {
    let week = today.add_days(7).key();
    conn.query_row(
        &format!(
            "SELECT COUNT(*),
                    COALESCE(SUM(t.completed_at IS NOT NULL), 0),
                    COALESCE(SUM(t.due_date < ?1 AND t.completed_at IS NULL), 0),
                    COALESCE(SUM(t.due_date = ?1 AND t.completed_at IS NULL), 0),
                    COALESCE(SUM(t.due_date >= ?1 AND t.due_date <= ?2
                                 AND t.completed_at IS NULL), 0)
             {LIVE} AND t.archived_at IS NULL"
        ),
        params![today.key(), week],
        |row| {
            Ok(TaskStats {
                total: row.get(0)?,
                completed: row.get(1)?,
                overdue: row.get(2)?,
                due_today: row.get(3)?,
                due_this_week: row.get(4)?,
            })
        },
    )
    .map_err(failed)
}

/// `getTodayTasks`: open tasks due today, by due time then position.
pub fn today(conn: &Connection, today: CivilDate) -> Result<Vec<TaskListItem>, StorageError> {
    open_due(
        conn,
        "AND t.due_date = ?",
        vec![today.key()],
        "t.due_time, t.position, t.id",
    )
}

/// `getUpcomingTasks`: open tasks due from today through today plus `days`,
/// by due date, due time, then position.
pub fn upcoming(
    conn: &Connection,
    today: CivilDate,
    days: i64,
) -> Result<Vec<TaskListItem>, StorageError> {
    open_due(
        conn,
        "AND t.due_date >= ? AND t.due_date <= ?",
        vec![today.key(), today.add_days(days).key()],
        "t.due_date, t.due_time, t.position, t.id",
    )
}

/// `getOverdueTasks`: open tasks due before today, by due date then position.
pub fn overdue(conn: &Connection, today: CivilDate) -> Result<Vec<TaskListItem>, StorageError> {
    open_due(
        conn,
        "AND t.due_date < ?",
        vec![today.key()],
        "t.due_date, t.position, t.id",
    )
}

/// Open tasks due on a journal day (in `position, id` order) and the count of
/// open unarchived tasks due strictly before that date.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct DayTaskContext {
    pub due: Vec<TaskRecord>,
    pub overdue_count: i64,
}

/// `journal context`: open, unarchived tasks due on `date` (in `position, id`
/// order) plus the count of open, unarchived tasks with non-empty `due_date < date`.
/// Both queries seek `idx_tasks_due_date` and probe `sync_items_live`.
pub fn day_context(conn: &Connection, date: &str) -> Result<DayTaskContext, StorageError> {
    let overdue_count: i64 = conn
        .query_row(
            &format!(
                "SELECT COUNT(*) {LIVE}
                    AND t.archived_at IS NULL
                    AND t.completed_at IS NULL
                    AND t.due_date IS NOT NULL
                    AND t.due_date > ''
                    AND t.due_date < ?1"
            ),
            params![date],
            |row| row.get(0),
        )
        .map_err(failed)?;
    let ids = ids_where(
        conn,
        "AND t.archived_at IS NULL AND t.completed_at IS NULL AND t.due_date IS NOT NULL AND t.due_date = ?",
        vec![SqlValue::from(date.to_owned())],
        "t.position, t.id",
    )?;
    let mut due = task_records::by_ids(conn, &ids)?;
    due.retain(|task| {
        task.completed_at.is_none()
            && task.archived_at.is_none()
            && task.due_date.as_deref() == Some(date)
    });
    Ok(DayTaskContext { due, overdue_count })
}

fn open_due(
    conn: &Connection,
    due: &str,
    days: Vec<String>,
    order: &str,
) -> Result<Vec<TaskListItem>, StorageError> {
    let filter = format!(
        "AND t.due_date IS NOT NULL AND t.completed_at IS NULL AND t.archived_at IS NULL {due}"
    );
    let args = days.into_iter().map(SqlValue::from).collect();
    let ids = ids_where(conn, &filter, args, order)?;
    items(conn, &ids)
}
