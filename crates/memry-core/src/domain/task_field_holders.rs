//! Projected implementation of [`super::task_records::field_holders`], using
//! `task_field_names` and `task_unreadable_payloads` (migration 0061) to avoid
//! reading and JSON-parsing every task's `sync_items.payload`.

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, params};
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::domain::task_records::{FieldHolders, TaskFieldHolder};

pub(crate) fn load(conn: &Connection) -> Result<FieldHolders, StorageError> {
    let mut out = FieldHolders::default();
    let mut unreadable_set: HashSet<String> = HashSet::new();
    {
        let mut stmt = conn
            .prepare_cached(
                "SELECT u.task_id
                   FROM task_unreadable_payloads u
                   JOIN tasks t ON t.id = u.task_id
                  CROSS JOIN sync_items s INDEXED BY sync_items_live
                     ON s.item_type = 'task' AND s.item_id = u.task_id
                  WHERE t.deleted_at IS NULL
                    AND s.deleted_at IS NULL
                    AND s.payload IS NOT NULL
                  ORDER BY t.position, t.id",
            )
            .map_err(failed)?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(failed)?;
        for row in rows {
            let id = row.map_err(failed)?;
            unreadable_set.insert(id.clone());
            out.unreadable.push(id);
        }
    }

    let mut corrupt_tags: HashMap<String, Vec<String>> = HashMap::new();
    let has_corrupt: bool = conn
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM sync_items WHERE corrupt_at IS NOT NULL)")
        .and_then(|mut s| s.query_row([], |row| row.get(0)))
        .map_err(failed)?;
    if has_corrupt {
        let mut stmt = conn
            .prepare_cached(
                "SELECT s.item_id, s.payload
                   FROM sync_items s
                   JOIN tasks t ON t.id = s.item_id
                  WHERE s.corrupt_at IS NOT NULL
                    AND s.item_type = 'task'
                    AND s.deleted_at IS NULL
                    AND t.deleted_at IS NULL
                    AND s.payload IS NOT NULL",
            )
            .map_err(failed)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(failed)?;
        for row in rows {
            let (id, payload) = row.map_err(failed)?;
            if unreadable_set.contains(&id) {
                continue;
            }
            if let Ok(Value::Object(object)) = serde_json::from_str::<Value>(&payload) {
                let tags = object
                    .get("tags")
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(Value::as_str)
                            .map(str::to_owned)
                            .collect()
                    })
                    .unwrap_or_default();
                corrupt_tags.insert(id, tags);
            }
        }
    }

    let mut fields_by_task: HashMap<String, Vec<String>> = HashMap::new();
    {
        let mut stmt = conn
            .prepare_cached("SELECT task_id, field_name FROM task_field_names")
            .map_err(failed)?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(failed)?;
        for row in rows {
            let (task_id, field_name) = row.map_err(failed)?;
            fields_by_task.entry(task_id).or_default().push(field_name);
        }
    }

    let mut statement = conn
        .prepare_cached(
            "SELECT t.id, t.tags
               FROM tasks t
              CROSS JOIN sync_items s INDEXED BY sync_items_live
                 ON s.item_type = 'task' AND s.item_id = t.id
              WHERE t.deleted_at IS NULL
                AND s.deleted_at IS NULL
                AND s.payload IS NOT NULL
              ORDER BY t.position, t.id",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })
        .map_err(failed)?;
    for row in rows {
        let (id, raw_tags) = row.map_err(failed)?;
        if unreadable_set.contains(&id) {
            continue;
        }
        let tags = if let Some(override_tags) = corrupt_tags.remove(&id) {
            override_tags
        } else {
            parse_task_tags(raw_tags.as_deref())
        };
        let fields = fields_by_task.remove(&id).unwrap_or_default();
        out.holders.push(TaskFieldHolder { id, tags, fields });
    }
    Ok(out)
}

fn parse_task_tags(raw: Option<&str>) -> Vec<String> {
    match raw {
        None | Some("") | Some("[]") => Vec::new(),
        Some(text) => serde_json::from_str::<Vec<String>>(text).unwrap_or_else(|_| {
            serde_json::from_str::<Value>(text)
                .ok()
                .and_then(|value| value.as_array().cloned())
                .map(|items| {
                    items
                        .into_iter()
                        .filter_map(|v| v.as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default()
        }),
    }
}
