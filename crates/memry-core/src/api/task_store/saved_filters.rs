//! The saved-filter writes of desktop's `saved-filters:*` handlers on [`TaskStore`]
//! ([`saved_filters`]). Each answers the filter as stored after its transaction committed. An
//! edit of a filter no vault holds answers `None` where desktop answers `savedFilter.notFound`.

use serde_json::{Map, Value};

use super::TaskStore;
use crate::api::errors::StorageError;
use crate::api::tasks_write::now_ms;
use crate::domain::notes::failed;
use crate::domain::saved_filters::{self, NewSavedFilter, SavedFilter};
use crate::storage::nested_tx;

/// One `saved-filters:update` (`SavedFilterUpdateSchema`). `None` leaves a part alone.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SavedFilterEdit {
    pub name: Option<String>,
    /// Merged into the stored config ([`saved_filters::update`]).
    pub config: Option<Value>,
    /// `config.starred`, written after `config` as desktop's `mergeSavedFilterConfig` does.
    pub starred: Option<bool>,
    /// `Some(None)` is the explicit clear (`expression: null`).
    pub expression: Option<Option<Value>>,
    pub position: Option<i64>,
}

impl TaskStore {
    /// `saved-filters:list`: every live filter in position order.
    pub fn saved_filters(&self) -> Result<Vec<SavedFilter>, StorageError> {
        self.db.read_blocking(saved_filters::list)
    }

    /// `saved-filters:create`: the new filter, at the end of the list.
    pub fn create_saved_filter(
        &self,
        name: &str,
        config: &Value,
        expression: Option<&Value>,
    ) -> Result<SavedFilter, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            let filter = NewSavedFilter {
                id: None,
                name,
                config,
                expression,
            };
            saved_filters::create(conn, &filter, &device_id, now_ms()).map(|d| d.acknowledge())
        })
    }

    /// `saved-filters:update`: every part of `edit` in one transaction, then the filter as
    /// stored. `None` when no live filter has `id`; nothing was written.
    pub fn update_saved_filter(
        &self,
        id: &str,
        edit: &SavedFilterEdit,
    ) -> Result<Option<SavedFilter>, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            // The check runs under the write lock, so a delete that lands first (a sync apply)
            // answers `None` here rather than failing the edit.
            let tx = nested_tx::begin(conn).map_err(failed)?;
            if saved_filters::get(&tx, id)?.is_none() {
                return Ok(None);
            }
            let now = now_ms();
            if let Some(config) = config_edit(edit) {
                saved_filters::update(
                    &tx,
                    id,
                    edit.name.as_deref(),
                    Some(&config),
                    &device_id,
                    now,
                )?;
            } else if let Some(name) = &edit.name {
                saved_filters::update(&tx, id, Some(name), None, &device_id, now)?;
            }
            if let Some(expression) = &edit.expression {
                saved_filters::set_expression(&tx, id, expression.as_ref(), &device_id, now)?;
            }
            if let Some(position) = edit.position {
                saved_filters::reorder(&tx, &[id.to_owned()], &[position], &device_id, now)?;
            }
            let filter = saved_filters::get(&tx, id)?;
            tx.commit().map_err(failed)?;
            Ok(filter)
        })
    }

    /// `saved-filters:delete`: `false` when no live filter has `id`; nothing was written.
    pub fn delete_saved_filter(&self, id: &str) -> Result<bool, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            // Checked under the write lock, as in `update_saved_filter`.
            let tx = nested_tx::begin(conn).map_err(failed)?;
            if saved_filters::get(&tx, id)?.is_none() {
                return Ok(false);
            }
            let deleted = saved_filters::delete(&tx, id, &device_id, now_ms())?;
            tx.commit().map_err(failed)?;
            deleted.acknowledge();
            Ok(true)
        })
    }

    /// `saved-filters:reorder`: `positions[i]` on `ids[i]`; an id no live filter has is passed
    /// over. Returns the ids that moved.
    pub fn reorder_saved_filters(
        &self,
        ids: &[String],
        positions: &[i64],
    ) -> Result<Vec<String>, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            saved_filters::reorder(conn, ids, positions, &device_id, now_ms())
        })
    }
}

/// The config edit of `edit`: its `config` with `starred` laid over it, or `None` when it sends
/// neither.
fn config_edit(edit: &SavedFilterEdit) -> Option<Value> {
    if edit.config.is_none() && edit.starred.is_none() {
        return None;
    }
    let mut config = edit
        .config
        .clone()
        .unwrap_or_else(|| Value::Object(Map::new()));
    if let (Some(starred), Value::Object(object)) = (edit.starred, &mut config) {
        object.insert("starred".to_owned(), Value::Bool(starred));
    }
    Some(config)
}
