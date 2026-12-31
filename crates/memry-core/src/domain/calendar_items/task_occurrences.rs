//! `loadTaskOccurrenceItems` (`apps/desktop/src/main/calendar/projection.ts`):
//! the dates an open repeating task will next be due, from today on, as
//! read-only items. Only the current occurrence is a task row; completing it
//! creates the next one, which then projects as a real task.

use rusqlite::Connection;
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::calendar::CivilDate;
use crate::domain::notes::failed;
use crate::domain::recurrence::upcoming_due_dates;
use crate::domain::repeat_config::RepeatConfig;
use crate::storage::repositories::instants;

use super::projection::{
    Editability, ProjectionItem, RangeInput, description_preview, iso, local_all_day_end,
    local_due_range, local_instant, matches_search, native_source,
};
use super::zone::{LocalZone, local_date};

/// One open repeating task row.
struct SeriesRow {
    id: String,
    title: String,
    description: Option<String>,
    due_date: String,
    due_time: Option<String>,
    repeat_config: String,
    project_id: String,
    repeat_from: Option<String>,
    /// `durationMinutes`, which has no column: read from the record's payload.
    duration_minutes: Option<f64>,
}

pub(crate) fn task_occurrences(
    conn: &Connection,
    zone: &dyn LocalZone,
    input: &RangeInput,
    search_needle: Option<&str>,
) -> Result<Vec<ProjectionItem>, StorageError> {
    if !input.include_task_occurrences {
        return Ok(Vec::new());
    }
    let Some((start_date, end_date)) = local_due_range(zone, input) else {
        return Ok(Vec::new());
    };
    let today = local_date(zone, input.now_ms).key();
    let from = if today > start_date {
        today
    } else {
        start_date
    };
    let mut stmt = conn
        .prepare(
            "SELECT t.id, t.title, t.description, t.due_date, t.due_time, t.repeat_config,
                    t.repeat_from, json_extract(s.payload, '$.durationMinutes'), t.project_id
               FROM tasks t
               LEFT JOIN sync_items s ON s.item_type = 'task' AND s.item_id = t.id
              WHERE t.deleted_at IS NULL AND t.repeat_config IS NOT NULL
                AND t.due_date IS NOT NULL AND t.due_date < ?1
                AND t.completed_at IS NULL AND t.archived_at IS NULL",
        )
        .map_err(failed)?;
    let rows: Vec<SeriesRow> = stmt
        .query_map([&end_date], |row| {
            Ok(SeriesRow {
                id: row.get(0)?,
                title: row.get(1)?,
                description: row.get(2)?,
                due_date: row.get(3)?,
                due_time: row.get(4)?,
                repeat_config: row.get(5)?,
                repeat_from: row.get(6)?,
                project_id: row.get(8)?,
                duration_minutes: row.get::<_, Option<f64>>(7).unwrap_or(None),
            })
        })
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)?;
    let mut items = Vec::new();
    for row in rows {
        let preview = description_preview(row.description.as_deref());
        if let Some(needle) = search_needle
            && !matches_search(&row.title, preview.as_deref(), needle)
        {
            continue;
        }
        let config = serde_json::from_str::<Value>(&row.repeat_config)
            .ok()
            .and_then(|wire| RepeatConfig::from_wire(&wire));
        let due = row.due_date.get(..10).and_then(CivilDate::parse_key);
        let (Some(config), Some(due)) = (config, due) else {
            continue;
        };
        let due_time = row.due_time.filter(|t| !t.is_empty());
        let is_all_day = due_time.is_none();
        let block_minutes = row.duration_minutes.filter(|_| !is_all_day);
        let walk = upcoming_due_dates(due, &config, row.repeat_from.as_deref(), &from, &end_date);
        if walk.truncated {
            tracing::warn!(
                scope = "Calendar:Projection",
                taskId = %row.id,
                "repeating task previews stopped at the step limit"
            );
        }
        for date in walk.dates {
            let start_at = local_instant(zone, date, due_time.as_deref());
            items.push(ProjectionItem {
                projection_id: format!("task:{}:{}", row.id, date.key()),
                source_type: "task".to_owned(),
                source_id: row.id.clone(),
                title: row.title.clone(),
                description_preview: preview.clone(),
                end_at: task_end_at(zone, date, &start_at, is_all_day, block_minutes),
                start_at,
                is_all_day,
                timezone: input.local_timezone.clone(),
                visual_type: "task".to_owned(),
                editability: Editability::NONE,
                source: native_source("memrynote Tasks"),
                binding: None,
                snooze_offset_minutes: None,
                color: None,
                display_color: None,
                tags: Vec::new(),
                project_ids: vec![row.project_id.clone()],
                response_status: None,
                note_id: None,
                anchor_id: None,
                is_triggered: None,
                is_occurrence: true,
                task: None,
                occurrence: None,
            });
        }
    }
    Ok(items)
}

/// A task item's end: the next local midnight when all-day, else the start
/// plus its block (`blockMinutes ? start + minutes : null`: zero is no block).
pub(crate) fn task_end_at(
    zone: &dyn LocalZone,
    date: CivilDate,
    start_at: &str,
    is_all_day: bool,
    block_minutes: Option<f64>,
) -> Option<String> {
    if is_all_day {
        return Some(local_all_day_end(zone, date));
    }
    block_minutes
        .filter(|minutes| *minutes != 0.0 && minutes.is_finite())
        .and_then(|minutes| {
            let start = instants::to_epoch_ms(start_at)?;
            #[allow(clippy::cast_possible_truncation)]
            let span = (minutes * 60_000.0) as i64;
            Some(iso(start.checked_add(span)?))
        })
}
