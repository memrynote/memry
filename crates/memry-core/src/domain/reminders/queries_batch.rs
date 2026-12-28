//! Batched target and fire-history hydration for [`super::due_unless`],
//! replacing N+1 per-reminder `target_of` and correlated `reminder_fires` JSON
//! subqueries with O(1) chunked queries.

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, Row, params_from_iter};

use crate::api::errors::StorageError;
use crate::storage::repositories::instants;

use super::{Reminder, Target, failed, fire_at_ms};

const BATCH_CHUNK: usize = 500;

pub(super) const BASE_COLUMNS: &str = "r.id, r.target_type, r.target_id, r.remind_at, r.title, \
    r.note, r.highlight_text, r.status, r.dismissed_at, r.snoozed_until, r.anchor_id, \
    r.highlight_start, r.highlight_end, r.created_at, r.modified_at";

pub(super) fn base_reminder_row(row: &Row<'_>) -> rusqlite::Result<Reminder> {
    Ok(Reminder {
        id: row.get(0)?,
        target_type: row.get(1)?,
        target_id: row.get(2)?,
        remind_at: row.get(3)?,
        title: row.get(4)?,
        note: row.get(5)?,
        highlight_text: row.get(6)?,
        status: row.get(7)?,
        dismissed_at: row.get(8)?,
        snoozed_until: row.get(9)?,
        anchor_id: row.get(10)?,
        highlight_start: row.get(11)?,
        highlight_end: row.get(12)?,
        created_at_ms: row.get(13)?,
        modified_at_ms: row.get(14)?,
        fired_at_ms: None,
        triggered_at_ms: None,
    })
}

pub(super) fn apply_fires(reminder: &mut Reminder, fires: &[(i64, i64)]) {
    let fired_for = |instant: Option<i64>| {
        fires
            .iter()
            .filter(|(fired_for, _)| Some(*fired_for) == instant)
            .map(|(_, fired_at)| *fired_at)
            .max()
    };
    reminder.fired_at_ms = fired_for(fire_at_ms(reminder));
    let remind_at = instants::to_epoch_ms(&reminder.remind_at);
    let snoozed_until = reminder
        .snoozed_until
        .as_deref()
        .and_then(instants::to_epoch_ms);
    reminder.triggered_at_ms = fired_for(remind_at).max(fired_for(snoozed_until));
}

pub(super) fn batch_fires(
    conn: &Connection,
    ids: &[&str],
) -> Result<HashMap<String, Vec<(i64, i64)>>, StorageError> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let has_any: bool = conn
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM reminder_fires)")
        .and_then(|mut s| s.query_row([], |r| r.get(0)))
        .map_err(failed)?;
    if !has_any {
        return Ok(HashMap::new());
    }
    let mut out: HashMap<String, Vec<(i64, i64)>> = HashMap::new();
    for chunk in ids.chunks(BATCH_CHUNK) {
        let placeholders = vec!["?"; chunk.len()].join(",");
        let sql = format!(
            "SELECT reminder_id, fired_for_ms, fired_at_ms \
             FROM reminder_fires WHERE reminder_id IN ({placeholders})"
        );
        let mut stmt = conn.prepare(&sql).map_err(failed)?;
        let rows = stmt
            .query_map(params_from_iter(chunk.iter()), |row| {
                Ok((row.get::<_, String>(0)?, row.get(1)?, row.get(2)?))
            })
            .map_err(failed)?;
        for row in rows {
            let (id, fired_for_ms, fired_at_ms) = row.map_err(failed)?;
            out.entry(id).or_default().push((fired_for_ms, fired_at_ms));
        }
    }
    Ok(out)
}

pub(super) fn batch_note_titles(
    conn: &Connection,
    ids: &HashSet<String>,
) -> Result<HashMap<String, String>, StorageError> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let list: Vec<&str> = ids.iter().map(String::as_str).collect();
    let mut out = HashMap::with_capacity(list.len());
    for chunk in list.chunks(BATCH_CHUNK) {
        let placeholders = vec!["?"; chunk.len()].join(",");
        let sql = format!(
            "SELECT id, title FROM notes WHERE deleted_at IS NULL AND id IN ({placeholders})"
        );
        let mut stmt = conn.prepare(&sql).map_err(failed)?;
        let rows = stmt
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

pub(super) fn batch_task_targets(
    conn: &Connection,
    ids: &HashSet<String>,
) -> Result<HashMap<String, Target>, StorageError> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let list: Vec<&str> = ids.iter().map(String::as_str).collect();
    let mut out = HashMap::with_capacity(list.len());
    for chunk in list.chunks(BATCH_CHUNK) {
        let placeholders = vec!["?"; chunk.len()].join(",");
        let sql = format!(
            "SELECT t.id, t.title, t.completed_at, t.project_id, t.due_date, t.due_time, p.name \
             FROM tasks t \
             LEFT JOIN projects p ON p.id = t.project_id AND p.deleted_at IS NULL \
             WHERE t.deleted_at IS NULL AND t.id IN ({placeholders})"
        );
        let mut stmt = conn.prepare(&sql).map_err(failed)?;
        let rows = stmt
            .query_map(params_from_iter(chunk.iter()), |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    Target {
                        title: Some(row.get(1)?),
                        exists: true,
                        completed: row.get::<_, Option<String>>(2)?.is_some(),
                        project_id: row.get(3)?,
                        due_date: row.get(4)?,
                        due_time: row.get(5)?,
                        project_name: row.get(6)?,
                    },
                ))
            })
            .map_err(failed)?;
        for row in rows {
            let (id, target) = row.map_err(failed)?;
            out.insert(id, target);
        }
    }
    Ok(out)
}
