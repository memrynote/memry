//! The saved-filter commands (`saved-filters:*` of `ipc/saved-filters-handlers.ts`) over core's
//! [`TaskStore`] saved-filter writes, with the shapes of `saved-filters-api.ts`. The core decides
//! every rule; this layer checks the zod bounds the core does not and maps a missing filter to
//! Electron's `{ success: false, error }` envelope.

use chrono::{DateTime, SecondsFormat};
use memry_core::api::errors::StorageError;
use memry_core::api::task_store::SavedFilterEdit;
use memry_core::domain::saved_filters::SavedFilter;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::service::TasksService;

/// The refusal of an update or delete of a filter no vault holds (`errors:savedFilter.notFound`).
pub const SAVED_FILTER_NOT_FOUND: &str = "errors:savedFilter.notFound";

/// `SavedFilter`. `config` and `expression` are the stored JSON, verbatim; `createdAt` is empty
/// for a filter that carries none.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedFilterView {
    pub id: String,
    pub name: String,
    pub config: Value,
    pub expression: Option<Value>,
    pub position: i64,
    pub created_at: String,
}

impl From<SavedFilter> for SavedFilterView {
    fn from(filter: SavedFilter) -> Self {
        Self {
            created_at: filter
                .created_at_ms
                .and_then(DateTime::from_timestamp_millis)
                .map(|at| at.to_rfc3339_opts(SecondsFormat::Millis, true))
                .unwrap_or_default(),
            id: filter.id,
            name: filter.name,
            config: filter.config,
            expression: filter.expression,
            position: filter.position,
        }
    }
}

/// `SavedFilterListResponse`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedFilterListView {
    pub saved_filters: Vec<SavedFilterView>,
}

/// `SavedFilterCreateSchema`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedFilterCreateInput {
    pub name: String,
    pub config: Value,
    #[serde(default)]
    #[specta(optional)]
    pub expression: Option<Value>,
}

/// `SavedFilterUpdateSchema`. A JSON `null` `expression` clears the advanced rules; an absent
/// one leaves them alone.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedFilterUpdateInput {
    pub id: String,
    #[serde(default)]
    #[specta(optional)]
    pub name: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub config: Option<Value>,
    #[serde(default)]
    #[specta(optional)]
    pub starred: Option<bool>,
    #[serde(default, deserialize_with = "present")]
    #[specta(optional, type = Option<Value>)]
    pub expression: Option<Option<Value>>,
    #[serde(default)]
    #[specta(optional)]
    pub position: Option<i64>,
}

/// A present field, `null` included, is `Some`; serde leaves an absent one at `None`.
fn present<'de, D: serde::Deserializer<'de>>(de: D) -> Result<Option<Option<Value>>, D::Error> {
    Option::<Value>::deserialize(de).map(Some)
}

/// `SavedFilterReorderSchema`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedFilterReorderInput {
    pub ids: Vec<String>,
    pub positions: Vec<i64>,
}

/// The envelope of a create or update: `{ success, savedFilter, error? }`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedFilterMutation {
    pub success: bool,
    pub saved_filter: Option<SavedFilterView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub error: Option<String>,
}

/// The envelope of a delete or reorder: `{ success, error? }`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SavedFilterResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub error: Option<String>,
}

impl SavedFilterResult {
    fn ok() -> Self {
        Self {
            success: true,
            error: None,
        }
    }
}

impl TasksService {
    /// `saved-filters:list`.
    pub fn saved_filters(&self) -> Result<SavedFilterListView, StorageError> {
        Ok(SavedFilterListView {
            saved_filters: self
                .store
                .saved_filters()?
                .into_iter()
                .map(Into::into)
                .collect(),
        })
    }

    /// `saved-filters:create`; a `SavedFilterCreateSchema` bound it breaks is `Invalid`.
    pub fn create_saved_filter(
        &self,
        input: SavedFilterCreateInput,
    ) -> Result<SavedFilterMutation, StorageError> {
        valid_config(&input.config)?;
        let filter = self.store.create_saved_filter(
            &input.name,
            &input.config,
            input.expression.as_ref(),
        )?;
        Ok(SavedFilterMutation {
            success: true,
            saved_filter: Some(filter.into()),
            error: None,
        })
    }

    /// `saved-filters:update`; a missing filter is the `notFound` envelope.
    pub fn update_saved_filter(
        &self,
        input: SavedFilterUpdateInput,
    ) -> Result<SavedFilterMutation, StorageError> {
        if let Some(config) = &input.config {
            valid_config(config)?;
        }
        if input.position.is_some_and(|position| position < 0) {
            return Err(invalid("a saved filter's position is not negative"));
        }
        let edit = SavedFilterEdit {
            name: input.name,
            config: input.config,
            starred: input.starred,
            expression: input.expression,
            position: input.position,
        };
        Ok(match self.store.update_saved_filter(&input.id, &edit)? {
            Some(filter) => SavedFilterMutation {
                success: true,
                saved_filter: Some(filter.into()),
                error: None,
            },
            None => SavedFilterMutation {
                success: false,
                saved_filter: None,
                error: Some(SAVED_FILTER_NOT_FOUND.to_owned()),
            },
        })
    }

    /// `saved-filters:delete`; a missing filter is the `notFound` envelope.
    pub fn delete_saved_filter(&self, id: &str) -> Result<SavedFilterResult, StorageError> {
        Ok(if self.store.delete_saved_filter(id)? {
            SavedFilterResult::ok()
        } else {
            SavedFilterResult {
                success: false,
                error: Some(SAVED_FILTER_NOT_FOUND.to_owned()),
            }
        })
    }

    /// `saved-filters:reorder`.
    pub fn reorder_saved_filters(
        &self,
        input: SavedFilterReorderInput,
    ) -> Result<SavedFilterResult, StorageError> {
        self.store
            .reorder_saved_filters(&input.ids, &input.positions)?;
        Ok(SavedFilterResult::ok())
    }
}

/// `SavedFilterConfigSchema`'s outer shape: an object whose `filters` is an object. The core
/// keeps the config as opaque JSON so a newer build's keys survive.
fn valid_config(config: &Value) -> Result<(), StorageError> {
    if config.get("filters").is_some_and(Value::is_object) {
        Ok(())
    } else {
        Err(invalid("a saved filter's config needs a `filters` object"))
    }
}

fn invalid(what: &str) -> StorageError {
    StorageError::Invalid {
        what: what.to_owned(),
    }
}
