//! Desktop's Home boards (`home-pages:*`), Step 30c (#3547): one object for
//! reads and writes, because every write ticks this device's clock. The rules
//! are [`crate::domain::home_page`]'s. Not on the FFI surface: the phone has
//! no Home boards.

use std::sync::Arc;

use serde_json::Value;

use crate::api::auth::LocalDevice;
use crate::api::errors::{AuthError, StorageError};
use crate::domain::home_page::cover::{self, FramingChanges};
use crate::domain::home_page::{self, HomePage, HomePagePatch, NewHomePage};
use crate::domain::notes::failed;
use crate::seams::secure_store::SecureStore;
use crate::storage::{Db, nested_tx};

/// What [`HomePages::update`] changes; `None` keeps a field. `cover:
/// Some(None)` removes the cover.
#[derive(Debug, Clone, Default)]
pub struct BoardChanges {
    pub name: Option<String>,
    pub icon: Option<String>,
    pub position: Option<f64>,
    /// JSON array text.
    pub widgets: Option<String>,
    pub cover: Option<Option<Value>>,
}

/// Home board reads and writes over one opened vault.
pub struct HomePages {
    db: Db,
    device_id: String,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
        })
}

impl HomePages {
    /// Built by [`crate::api::vault::Vault::home_pages`]. The device id is
    /// derived from the keychain's signing key exactly as `NotesWriter` does.
    pub(crate) fn over(db: Db, store: &Arc<dyn SecureStore>) -> Result<Self, AuthError> {
        Ok(Self::for_device(
            db,
            &LocalDevice::from_store(store.as_ref())?,
        ))
    }

    /// Built by [`crate::api::vault::Vault`]'s `_for` accessors, for a process that holds only
    /// the public half of the device key.
    pub(crate) fn for_device(db: Db, device: &LocalDevice) -> Self {
        Self {
            db,
            device_id: device.device_id().to_owned(),
        }
    }

    /// Every live board in the order every device agrees on.
    pub fn list(&self) -> Result<Vec<HomePage>, StorageError> {
        self.db.read_blocking(home_page::list)
    }

    pub fn get(&self, id: String) -> Result<Option<HomePage>, StorageError> {
        self.db.read_blocking(move |conn| home_page::get(conn, &id))
    }

    /// Creates a board with no cover.
    pub fn create(
        &self,
        name: String,
        icon: Option<String>,
        position: f64,
        widgets: String,
    ) -> Result<HomePage, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            let board = NewHomePage {
                name: &name,
                icon: icon.as_deref(),
                position,
                widgets: &widgets,
                cover: None,
            };
            home_page::create(conn, &board, &device_id, now_ms())
        })
    }

    /// Only the pane that creates the first live board receives an id.
    pub fn seed_if_empty(
        &self,
        name: String,
        widgets: String,
    ) -> Result<Option<String>, StorageError> {
        self.db.call_blocking(|conn| {
            // Lock before reading. Create's outbox commit nests under this transaction.
            let tx = nested_tx::begin(conn).map_err(failed)?;
            let created = if home_page::list(&tx)?.is_empty() {
                let board = NewHomePage {
                    name: &name,
                    icon: None,
                    position: 0.0,
                    widgets: &widgets,
                    cover: None,
                };
                Some(home_page::create(&tx, &board, &self.device_id, now_ms())?.id)
            } else {
                None
            };
            tx.commit().map_err(failed)?;
            Ok(created)
        })
    }

    pub fn update(&self, id: String, changes: BoardChanges) -> Result<HomePage, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            let patch = HomePagePatch {
                name: changes.name.as_deref(),
                icon: changes.icon.as_deref().map(Some),
                position: changes.position,
                widgets: changes.widgets.as_deref(),
                cover: changes.cover.as_ref().map(Option::as_ref),
            };
            home_page::update(conn, &id, &patch, &device_id, now_ms())
        })
    }

    /// `false` when no live board had the id.
    pub fn delete(&self, id: String) -> Result<bool, StorageError> {
        let device_id = self.device_id.clone();
        self.db
            .call_blocking(move |conn| home_page::delete(conn, &id, &device_id, now_ms()))
    }

    /// The ids of the boards that moved.
    pub fn reorder(&self, ids: Vec<String>) -> Result<Vec<String>, StorageError> {
        let device_id = self.device_id.clone();
        self.db
            .call_blocking(move |conn| home_page::reorder(conn, &ids, &device_id, now_ms()))
    }

    pub fn set_cover_framing(
        &self,
        id: String,
        changes: FramingChanges,
    ) -> Result<HomePage, StorageError> {
        let device_id = self.device_id.clone();
        self.db
            .call_blocking(move |conn| cover::set_framing(conn, &id, changes, &device_id, now_ms()))
    }
}
