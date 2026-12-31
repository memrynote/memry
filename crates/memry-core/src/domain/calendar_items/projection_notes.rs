//! Note items in the calendar range projection (split from [`super::projection_sources`] to stay
//! under the 600-line ceiling): enabled date properties queried via the trigger-maintained
//! `note_date_properties` index (migration 0063), plus optional notes by `created_at` sought via
//! the partial covering index `idx_notes_live_md_created`.

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;
use crate::domain::calendar::CivilDate;
use crate::domain::notes::failed;
use crate::storage::repositories::instants;

use super::projection::{
    Editability, ProjectionItem, RangeInput, local_all_day_end, local_day_of, local_instant,
    matches_search, native_source,
};
use super::zone::{LocalZone, local_date};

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
            tags: Vec::new(),
            project_ids: Vec::new(),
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

fn load_property_items(
    conn: &Connection,
    collector: &mut NoteCollector<'_>,
) -> Result<(), StorageError> {
    // `CROSS JOIN` pins the trigger-maintained `note_date_properties` index
    // (migration 0063) as the outer loop before and after `ANALYZE`, seeking
    // `(name, value)` directly and excluding journal days via PK lookup.
    let mut stmt = conn
        .prepare_cached(
            "SELECT n.id, n.title, p.value
               FROM note_date_properties p
               CROSS JOIN notes n ON n.id = p.note_id
              WHERE p.name = ?1
                AND p.value >= ?2 AND p.value < ?3
                AND n.deleted_at IS NULL
                AND n.id NOT GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                AND NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.id = n.id)",
        )
        .map_err(failed)?;
    let start = collector.input.start_at.clone();
    let end = collector.input.end_at.clone();
    let names = collector.input.enabled_property_names.clone();
    for name in &names {
        let rows = stmt
            .query_map(params![name, &start, &end], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(failed)?;
        for row in rows {
            let (id, title, value) = row.map_err(failed)?;
            collector.push_property(&id, &title, name, &value);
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
        load_property_items(conn, &mut collector)?;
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
        // Covered by `idx_notes_live_md_created (created_at, id, title)
        // WHERE deleted_at IS NULL AND file_type = 'markdown'` (migration 0063).
        let mut stmt = conn
            .prepare_cached(
                "SELECT n.id, n.title, n.created_at
                   FROM notes n
                  WHERE n.deleted_at IS NULL
                    AND n.file_type = 'markdown'
                    AND n.created_at >= ?1 AND n.created_at < ?2
                    AND n.id NOT GLOB 'j[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                    AND NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.id = n.id)",
            )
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
                tags: Vec::new(),
                project_ids: Vec::new(),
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
