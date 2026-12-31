//! Atomic note and folder icon appearance writes for desktop and iOS.

use super::{NotesWriter, now_ms};
use crate::api::errors::StorageError;
#[cfg(feature = "markdown")]
use crate::domain::notes::NewNote;
#[cfg(feature = "markdown")]
use crate::domain::projects;
use crate::domain::{folders, notes};
#[cfg(feature = "markdown")]
use crate::storage::nested_tx;
#[cfg(feature = "markdown")]
use crate::storage::repositories::schema::Object;
#[cfg(feature = "markdown")]
use crate::sync::outbox;

#[uniffi::export]
impl NotesWriter {
    pub fn set_icon_color(
        &self,
        id: String,
        icon_color: Option<String>,
    ) -> Result<(), StorageError> {
        self.set_icon_and_color(id, None, Some(icon_color))
    }

    pub fn set_folder_icon_color(
        &self,
        path: String,
        icon_color: Option<String>,
    ) -> Result<(), StorageError> {
        self.set_folder_icon_and_color(path, None, Some(icon_color))
    }

    /// Replace both fields; `None` clears the respective field, rather than keeping it.
    pub fn set_icon_with_color(
        &self,
        id: String,
        icon: Option<String>,
        icon_color: Option<String>,
    ) -> Result<(), StorageError> {
        self.set_icon_and_color(id, Some(icon), Some(icon_color))
    }

    /// Replace the folder's icon and background together.
    pub fn set_folder_icon_with_color(
        &self,
        path: String,
        icon: Option<String>,
        icon_color: Option<String>,
    ) -> Result<(), StorageError> {
        self.set_folder_icon_and_color(path, Some(icon), Some(icon_color))
    }
}

impl NotesWriter {
    /// [`Self::create_with_id`] carrying an optional `icon_color` alongside `emoji`.
    #[cfg(feature = "markdown")]
    #[allow(clippy::too_many_arguments)]
    pub fn create_with_id_and_color(
        &self,
        id: String,
        title: &str,
        folder_path: Option<&str>,
        tags: &[String],
        properties: Option<&Object>,
        emoji: Option<&str>,
        icon_color: Option<&str>,
        dates: Option<(i64, i64)>,
    ) -> Result<String, StorageError> {
        let device_id = self.device_id.clone();
        let note = NewNote {
            id: &id,
            title,
            folder_path,
            content: "",
            tags,
            properties,
            emoji,
        };
        let now = now_ms();
        self.db.call_blocking(|conn| {
            let dates = dates.unwrap_or((now, now));
            let change = outbox::Change::upsert(notes::ITEM_TYPE, &id);
            outbox::commit(conn, &change, now, |tx| {
                notes::create_dated_in_with_icon_color(
                    tx,
                    &note,
                    icon_color,
                    Some(&[]),
                    &device_id,
                    now,
                    dates,
                )?;
                crate::domain::properties::file_written(
                    tx,
                    &id,
                    properties.cloned().unwrap_or_default(),
                )?;
                notes::file_cover::written(tx, &id, None)?;
                let key = projects::PROJECT_PROPERTY_KEY;
                let names = projects::project_names(properties.and_then(|values| values.get(key)));
                if !names.is_empty() {
                    projects::sync_links_from_property(tx, &id, &names, &device_id, now)?;
                }
                Ok(())
            })?
            .acknowledge();
            Ok(())
        })?;
        Ok(id)
    }

    /// Sets or clears a note's `emoji` and/or `iconColor` in one transaction and clock tick.
    /// Clearing `emoji` (`Some(None)`) without an explicit `icon_color` also clears `iconColor`.
    pub fn set_icon_and_color(
        &self,
        id: String,
        icon: Option<Option<String>>,
        icon_color: Option<Option<String>>,
    ) -> Result<(), StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            notes::set_icon_and_color(
                conn,
                &id,
                icon.as_ref().map(|v| v.as_deref()),
                icon_color.as_ref().map(|v| v.as_deref()),
                &device_id,
                now_ms(),
            )?;
            Ok(())
        })
    }

    /// Records a directory created by desktop. Discovery may already have recorded it
    /// while desktop read the device key. Only an explicit create replaces a tombstone.
    #[cfg(feature = "markdown")]
    pub fn create_folder_with_color(
        &self,
        path: String,
        icon: Option<String>,
        icon_color: Option<String>,
    ) -> Result<(), StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            let tx = nested_tx::begin(conn).map_err(notes::failed)?;
            let live: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM folders WHERE path = ?1 AND deleted_at IS NULL)",
                    [&path],
                    |row| row.get(0),
                )
                .map_err(notes::failed)?;
            if !live {
                folders::create_with_color(
                    &tx,
                    &path,
                    icon.as_deref(),
                    icon_color.as_deref(),
                    &device_id,
                    now_ms(),
                )?;
            }
            tx.commit().map_err(notes::failed)
        })
    }

    /// Sets or clears a folder's `icon` and/or `iconColor` in one transaction and clock tick.
    pub fn set_folder_icon_and_color(
        &self,
        path: String,
        icon: Option<Option<String>>,
        icon_color: Option<Option<String>>,
    ) -> Result<(), StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            folders::set_icon_and_color(
                conn,
                &path,
                icon.as_ref().map(|v| v.as_deref()),
                icon_color.as_ref().map(|v| v.as_deref()),
                &device_id,
                now_ms(),
            )?;
            Ok(())
        })
    }

    /// [`Self::record_found_folder`] carrying an optional `iconColor` from `.folder.md`.
    #[cfg(feature = "markdown")]
    pub fn record_found_folder_with_color(
        &self,
        path: &str,
        icon: Option<&str>,
        icon_color: Option<&str>,
    ) -> Result<bool, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(|conn| {
            folders::create_unless_deleted_with_color(
                conn,
                path,
                icon,
                icon_color,
                &device_id,
                now_ms(),
            )
        })
    }

    /// [`Self::record_found_folders`] carrying `(path, icon, icon_color)` tuples.
    #[cfg(feature = "markdown")]
    pub fn record_found_folders_with_color(
        &self,
        found: &[(String, Option<String>, Option<String>)],
    ) -> Result<Vec<bool>, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(|conn| {
            folders::create_all_unless_deleted_with_color(conn, found, &device_id, now_ms())
        })
    }
}
