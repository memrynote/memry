//! The saved-filter events (`saved-filters:created`, `saved-filters:updated`,
//! `saved-filters:deleted`), sent after the write committed. As in Electron they carry the
//! filter itself, so the list updates without a refetch.

use memry_desktop::tasks::saved_filters::SavedFilterView;
use serde::Serialize;

/// A saved filter was made (`saved-filters:created`).
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SavedFilterCreatedEvent {
    pub saved_filter: SavedFilterView,
}

/// A saved filter's name, config, star, rules or position changed (`saved-filters:updated`).
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SavedFilterUpdatedEvent {
    pub id: String,
    pub saved_filter: SavedFilterView,
}

/// A saved filter was deleted (`saved-filters:deleted`).
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event)]
pub struct SavedFilterDeletedEvent {
    pub id: String,
}
