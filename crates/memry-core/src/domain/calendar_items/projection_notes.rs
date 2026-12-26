//! Note items in the calendar range projection (split from [`super::projection_sources`] to stay
//! under the 600-line ceiling): enabled date properties filtered in SQL via JSON1, plus optional
//! notes by `created_at` queried directly over the date range.

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, params, params_from_iter};
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::calendar::CivilDate;
use crate::domain::journal;
use crate::domain::notes::failed;
use crate::storage::repositories::instants;

use super::projection::{
    Editability, ProjectionItem, RangeInput, local_all_day_end, local_day_of, local_instant,
    matches_search, native_source,
};
use super::zone::{LocalZone, local_date};

const MAX_SQL_JSON_PROPS: usize = 32;

fn is_safe_sql_json_key(name: &str) -> bool {
    !name.is_empty() && !name.bytes().any(|b| b < 0x20 || b == b'"' || b == b'\\')
}

struct NoteCollector<'a> {
    zone: &'a dyn LocalZone,
    input: &'a RangeInput,
    search_needle: Option<&'a str>,
    by_day: HashMap<CivilDate, (String, String)>,
    out: Vec<ProjectionItem>,
}

impl<'a> NoteCollector<'a> {
    fn new(zone: &'a dyn LocalZone, input: &'a RangeInput, search_needle: Option<&'a str>) -> Self {
        Self {
            zone,
            input,
            search_needle,
            by_day: HashMap::new(),
            out: Vec::new(),
        }
    }

    fn span(&mut self, date: CivilDate) -> (String, String) {
        if let Some(cached) = self.by_day.get(&date) {
            return cached.clone();
        }
        let start = local_instant(self.zone, date, None);
        let end = local_all_day_end(self.zone, date);
        self.by_day.insert(date, (start.clone(), end.clone()));
        (start, end)
    }

    fn push_property(&mut self, id: &str, title: &str, name: &str, value: &str) {
        if value < self.input.start_at.as_str() || value >= self.input.end_at.as_str() {
            return;
        }
        if let Some(needle) = self.search_needle
            && !matches_search(title, Some(name), needle)
        {
            return;
        }
        let Some(date) = local_day_of(self.zone, value) else {
            return;
        };
        let (start_at, end_at) = self.span(date);
        self.out.push(ProjectionItem {
            projection_id: format!("note:{id}:{name}"),
            source_type: "note".to_owned(),
            source_id: id.to_owned(),
            title: title.to_owned(),
            description_preview: Some(name.to_owned()),
            start_at,
            end_at: Some(end_at),
            is_all_day: true,
            timezone: self.input.local_timezone.clone(),
            visual_type: "note".to_owned(),
            editability: Editability::NONE,
            source: native_source("memrynote Notes"),
            binding: None,
            snooze_offset_minutes: None,
            color: None,
            display_color: None,
            response_status: None,
            note_id: None,
            anchor_id: None,
            is_triggered: None,
            is_occurrence: false,
            task: None,
            occurrence: None,
        });
    }
}

fn load_property_items_sql(
    conn: &Connection,
    collector: &mut NoteCollector<'_>,
) -> Result<(), StorageError> {
    let names = &collector.input.enabled_property_names;
    // Parameter layout:
    // ?1 = start_at, ?2 = end_at,
    // ?3..?(3+k-1) = JSON paths `$."<name>"`,
    // ?(3+k)..?(3+2k-1) = literal quoted key substrings `"<name>"` for fast C `instr` prefilter.
    let k = names.len();
    let mut select_cols = String::new();
    let mut instr_preds = Vec::with_capacity(k + 1);
    let mut range_preds = Vec::with_capacity(k);
    let mut bound: Vec<String> = Vec::with_capacity(2 + 2 * k);
    bound.push(collector.input.start_at.clone());
    bound.push(collector.input.end_at.clone());
    for (idx, name) in names.iter().enumerate() {
        let p = 3 + idx;
        bound.push(format!("$.\"{name}\""));
        select_cols.push_str(&format!(
            ", CASE WHEN json_type(properties, ?{p}) = 'text' THEN json_extract(properties, ?{p}) END"
        ));
        range_preds.push(format!(
            "(json_type(properties, ?{p}) = 'text' AND json_extract(properties, ?{p}) >= ?1 AND json_extract(properties, ?{p}) < ?2)"
        ));
    }
    for (idx, name) in names.iter().enumerate() {
        let q = 3 + k + idx;
        bound.push(format!("\"{name}\""));
        instr_preds.push(format!("instr(properties, ?{q}) > 0"));
    }
    // Keep RFC 8259 `\uXXXX` and `\/` key escapes sound under the literal `instr` prefilter.
    instr_preds.push("instr(properties, '\\u') > 0".to_owned());
    if names.iter().any(|name| name.contains('/')) {
        instr_preds.push("instr(properties, '\\/') > 0".to_owned());
    }

    let sql = format!(
        "SELECT id, title{select_cols} FROM notes
          WHERE deleted_at IS NULL
            AND {}
            AND properties IS NOT NULL AND properties != '{{}}' AND properties != ''
            AND ({})
            AND CASE WHEN json_valid(properties) THEN ({}) ELSE 0 END",
        journal::not_a_journal_day("id"),
        instr_preds.join(" OR "),
        range_preds.join(" OR "),
    );
    let mut stmt = conn.prepare(&sql).map_err(failed)?;
    let rows = stmt
        .query_map(params_from_iter(bound.iter()), |row| {
            let id: String = row.get(0)?;
            let title: String = row.get(1)?;
            let mut vals = Vec::with_capacity(k);
            for idx in 0..k {
                vals.push(row.get::<_, Option<String>>(2 + idx)?);
            }
            Ok((id, title, vals))
        })
        .map_err(failed)?;
    for row in rows {
        let (id, title, vals) = row.map_err(failed)?;
        for (name, val) in names.iter().zip(vals.iter()) {
            if let Some(value) = val.as_deref() {
                collector.push_property(&id, &title, name, value);
            }
        }
    }
    Ok(())
}

fn load_property_items_fallback(
    conn: &Connection,
    collector: &mut NoteCollector<'_>,
) -> Result<(), StorageError> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT id, title, properties FROM notes
              WHERE deleted_at IS NULL
                AND properties IS NOT NULL AND properties != '{{}}' AND properties != ''
                AND {}",
            journal::not_a_journal_day("id")
        ))
        .map_err(failed)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(failed)?;
    for row in rows {
        let (id, title, properties) = row.map_err(failed)?;
        let Ok(props) = serde_json::from_str::<Value>(&properties) else {
            continue;
        };
        for name in &collector.input.enabled_property_names {
            let Some(value) = props.get(name).and_then(Value::as_str) else {
                continue;
            };
            collector.push_property(&id, &title, name, value);
        }
    }
    Ok(())
}

pub(crate) fn note_items(
    conn: &Connection,
    zone: &dyn LocalZone,
    input: &RangeInput,
    search_needle: Option<&str>,
) -> Result<Vec<ProjectionItem>, StorageError> {
    if input.enabled_property_names.is_empty() && !input.show_notes_by_created {
        return Ok(Vec::new());
    }
    let mut collector = NoteCollector::new(zone, input, search_needle);
    if !input.enabled_property_names.is_empty() {
        let can_use_sql = input.enabled_property_names.len() <= MAX_SQL_JSON_PROPS
            && input
                .enabled_property_names
                .iter()
                .all(|name| is_safe_sql_json_key(name));
        if can_use_sql {
            load_property_items_sql(conn, &mut collector)?;
        } else {
            load_property_items_fallback(conn, &mut collector)?;
        }
    }

    if input.show_notes_by_created
        && let (Some(start), Some(end)) = (
            instants::to_epoch_ms(&input.start_at),
            instants::to_epoch_ms(&input.end_at),
        )
    {
        let taken: HashSet<(String, String)> = collector
            .out
            .iter()
            .map(|item| (item.source_id.clone(), item.start_at.clone()))
            .collect();
        let mut stmt = conn
            .prepare(&format!(
                "SELECT id, title, created_at FROM notes
                  WHERE deleted_at IS NULL
                    AND file_type = 'markdown'
                    AND created_at >= ?1 AND created_at < ?2
                    AND {}",
                journal::not_a_journal_day("id")
            ))
            .map_err(failed)?;
        let rows = stmt
            .query_map(params![start, end], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            })
            .map_err(failed)?;
        for row in rows {
            let (id, title, created) = row.map_err(failed)?;
            if let Some(needle) = search_needle
                && !matches_search(&title, None, needle)
            {
                continue;
            }
            let date = local_date(zone, created);
            let (start_at, end_at) = collector.span(date);
            if !taken.is_empty() && taken.contains(&(id.clone(), start_at.clone())) {
                continue;
            }
            collector.out.push(ProjectionItem {
                projection_id: format!("note-created:{id}"),
                source_type: "note".to_owned(),
                source_id: id,
                title,
                description_preview: None,
                start_at,
                end_at: Some(end_at),
                is_all_day: true,
                timezone: input.local_timezone.clone(),
                visual_type: "note".to_owned(),
                editability: Editability::NONE,
                source: native_source("memrynote Notes"),
                binding: None,
                snooze_offset_minutes: None,
                color: None,
                display_color: None,
                response_status: None,
                note_id: None,
                anchor_id: None,
                is_triggered: None,
                is_occurrence: false,
                task: None,
                occurrence: None,
            });
        }
    }

    Ok(collector.out)
}
