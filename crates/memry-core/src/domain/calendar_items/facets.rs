//! Project membership and private calendar annotations. Provider mirrors never
//! own tags: synced records carry them in the encrypted payload, while ICS and
//! EventKit use the vault's device-local meta store.
use std::collections::HashMap;

use rusqlite::{Connection, params};
use serde_json::json;

use crate::api::errors::StorageError;
use crate::domain::notes::{failed, next_clock};
use crate::domain::tags;
use crate::storage::nested_tx;
use crate::storage::repositories::{Change, sync_items};
use crate::sync::{clock, outbox};

use super::projection::ProjectionItem;
use super::{EVENT_TYPE, EXTERNAL_TYPE, merge, write};

const PREFIX: &str = "calendar.localTags:";

pub(crate) fn device_tags(
    conn: &Connection,
    ids: Vec<String>,
) -> Result<HashMap<String, Vec<String>>, StorageError> {
    let mut stmt = conn
        .prepare_cached(
            "SELECT i.value, m.value FROM json_each(?1) i JOIN meta m ON m.key = ?2 || i.value",
        )
        .map_err(failed)?;
    let mut result = HashMap::new();
    let mut rows = stmt
        .query(params![json!(ids).to_string(), PREFIX])
        .map_err(failed)?;
    while let Some(row) = rows.next().map_err(failed)? {
        let encoded: String = row.get(1).map_err(failed)?;
        let tags = serde_json::from_str(&encoded).map_err(|e| StorageError::Failed {
            what: format!("invalid local calendar tags: {e}"),
        })?;
        result.insert(row.get(0).map_err(failed)?, tags);
    }
    Ok(result)
}

pub fn set_tags(
    conn: &Connection,
    id: &str,
    external: bool,
    values: Vec<String>,
    device: &str,
    now: i64,
) -> Result<(), StorageError> {
    let values = tags::dedupe(
        values
            .into_iter()
            .map(|s| s.trim().trim_start_matches('#').trim().to_owned()),
    );
    if values.len() > 100
        || values
            .iter()
            .any(|s| s.is_empty() || s.chars().count() > 128 || s.chars().any(char::is_control))
    {
        return Err(StorageError::Invalid {
            what: "invalid calendar tags".to_owned(),
        });
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    write_tags(&tx, id, external, &values, device, now)?;
    if !external && super::series_push::is_series(&tx, id)? {
        for (child, _) in super::series_write::overrides(&tx, id)? {
            write_tags(&tx, &child, false, &values, device, now)?;
        }
    }
    tx.commit().map_err(failed)
}

fn write_tags(
    tx: &Connection,
    id: &str,
    external: bool,
    values: &[String],
    device: &str,
    now: i64,
) -> Result<(), StorageError> {
    let kind = if external { EXTERNAL_TYPE } else { EVENT_TYPE };
    if external
        && (id.starts_with("eventkit:")
            || tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM calendar_local_events WHERE id=?1)",
                    [id],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(failed)?)
    {
        let key = format!("{PREFIX}{id}");
        if values.is_empty() {
            tx.execute("DELETE FROM meta WHERE key=?1", [key])
                .map_err(failed)?;
        } else {
            tx.execute(
                "INSERT INTO meta(key, value) VALUES(?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, json!(values).to_string()],
            )
            .map_err(failed)?;
        }
    } else {
        let stored = write::live_payload(tx, kind, id)?.ok_or_else(|| StorageError::NotFound {
            what: "calendar event".to_owned(),
        })?;
        let value = json!(values);
        if stored.get("tags") == Some(&value) || (values.is_empty() && !stored.contains_key("tags"))
        {
            return Ok(());
        }
        let mut clocks = if external && !stored.contains_key("fieldClocks") {
            Default::default()
        } else {
            merge::field_clocks_or_seed(&stored, "stored")?
        };
        let tick = clock::increment(&clocks.get("tags").cloned().unwrap_or_default(), device);
        clocks.insert("tags".to_owned(), tick);
        let changes = [
            ("tags", Change::Set(value)),
            ("clock", Change::Set(next_clock(&stored, device)?)),
            ("fieldClocks", Change::Set(json!(clocks))),
        ];
        sync_items::apply_local_edit_in(tx, kind, id, &changes, now)?;
        outbox::enqueue_without_provider(tx, kind, id, now)?;
    }
    Ok(())
}

pub(super) fn populate(
    conn: &Connection,
    items: &mut [ProjectionItem],
) -> Result<(), StorageError> {
    if items.is_empty() {
        return Ok(());
    }
    let keys: Vec<_> = items
        .iter_mut()
        .map(|item| {
            if let Some(task) = &item.task {
                item.project_ids.push(task.project_id.clone());
            }
            match item.source_type.as_str() {
                "event" => (EVENT_TYPE, item.source_id.as_str()),
                "external_event" => (EXTERNAL_TYPE, item.source_id.as_str()),
                "note_date" => ("note", item.note_id.as_deref().unwrap_or_default()),
                kind => (kind, item.source_id.as_str()),
            }
        })
        .collect();
    let keys = json!(keys).to_string();
    // Drive each indexed lookup from json_each, without building and rescanning a temp table.
    let mut stmt = conn.prepare_cached(
        "WITH page AS NOT MATERIALIZED (
            SELECT key AS idx,value->>0 AS kind,value->>1 AS id FROM json_each(?1)
        )
        SELECT p.idx,0,t.tag FROM page p CROSS JOIN task_tags t ON t.task_id=p.id WHERE p.kind='task'
        UNION ALL
        SELECT p.idx,0,t.tag FROM page p CROSS JOIN note_tag_index t ON t.note_id=p.id WHERE p.kind='note'
        UNION ALL
        SELECT p.idx,0,t.value FROM page p CROSS JOIN sync_items s ON s.item_type=p.kind AND s.item_id=p.id
          CROSS JOIN json_each(s.payload,'$.tags') t
          WHERE p.kind IN ('calendar_event','calendar_external_event') AND s.deleted_at IS NULL AND t.type='text'
        UNION ALL
        SELECT p.idx,0,t.value FROM page p CROSS JOIN meta m ON m.key=?2 || p.id
          CROSS JOIN json_each(m.value) t WHERE p.kind='calendar_external_event'
        UNION ALL
        SELECT p.idx,1,l.project_id FROM page p
          LEFT JOIN calendar_events e ON p.kind='calendar_event' AND e.id=p.id
          CROSS JOIN project_links l ON l.item_type=p.kind AND l.item_id IN (p.id,e.parent_event_id)
          CROSS JOIN projects pr ON pr.id=l.project_id
          WHERE p.kind IN ('calendar_event','note') AND l.deleted_at IS NULL AND pr.deleted_at IS NULL"
    ).map_err(failed)?;
    let mut rows = stmt.query(params![keys, PREFIX]).map_err(failed)?;
    while let Some(row) = rows.next().map_err(failed)? {
        let item = &mut items[row.get::<_, u32>(0).map_err(failed)? as usize];
        let value: String = row.get(2).map_err(failed)?;
        if row.get::<_, bool>(1).map_err(failed)? {
            if !item.project_ids.contains(&value) {
                item.project_ids.push(value);
            }
        } else if !item.tags.iter().any(|s| tags::same_tag(s, &value)) {
            item.tags.push(value);
        }
    }
    Ok(())
}
