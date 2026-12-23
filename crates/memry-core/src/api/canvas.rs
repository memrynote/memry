//! `Canvases`: whiteboard reads and writes for one opened vault.
//!
//! One object for both, like [`crate::api::tasks::Tasks`], because every write
//! ticks this device's clock and a canvas carries the vault's id
//! ([`crate::domain::canvas`]). The rules live in the domain; this file is the
//! FFI shape.

use std::sync::Arc;

use crate::api::auth::LocalDevice;
use crate::api::errors::{AuthError, StorageError};
use crate::domain::canvas::{self, CanvasEdit, NewCanvas, SceneWrite, Updated};
use crate::seams::secure_store::SecureStore;
use crate::storage::Db;

/// One live canvas.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct CanvasRecord {
    pub id: String,
    pub title: Option<String>,
    /// The note whose whiteboard block embeds this canvas.
    pub owner_note_id: Option<String>,
    #[uniffi(default = None)]
    pub icon: Option<String>,
    #[uniffi(default = None)]
    pub icon_color: Option<String>,
    /// Excalidraw JSON in desktop's canonical form.
    pub scene: String,
    /// The scene's size in bytes when it is over the sync cap: the canvas is
    /// saved on this device and held back from sync until it shrinks. `nil`
    /// when it syncs.
    #[uniffi(default = None)]
    pub sync_held_bytes: Option<u64>,
}

impl From<canvas::Canvas> for CanvasRecord {
    fn from(canvas: canvas::Canvas) -> Self {
        let sync_held_bytes = match canvas::sync_hold(&canvas.scene) {
            canvas::SyncHold::Queued => None,
            canvas::SyncHold::TooLarge { bytes } => Some(bytes as u64),
        };
        Self {
            id: canvas.id,
            title: canvas.title,
            owner_note_id: canvas.owner_note_id,
            icon: canvas.icon,
            icon_color: canvas.icon_color,
            scene: canvas.scene,
            sync_held_bytes,
        }
    }
}

/// What [`Canvases::set_scene_expecting`] did.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum CanvasSceneWrite {
    /// The new scene is stored.
    Written { canvas: CanvasRecord },
    /// The stored scene changed since `expected` was read (a pull landed), so
    /// nothing was written. Re-apply the edit to `current` and write again.
    Stale { current: CanvasRecord },
}

impl From<SceneWrite> for CanvasSceneWrite {
    fn from(write: SceneWrite) -> Self {
        match write {
            SceneWrite::Written(canvas) => Self::Written {
                canvas: canvas.into(),
            },
            SceneWrite::Stale(current) => Self::Stale {
                current: current.into(),
            },
        }
    }
}

/// The canvas surface over one opened vault.
#[derive(uniffi::Object)]
pub struct Canvases {
    db: Db,
    vault_id: String,
    device_id: String,
}

impl Canvases {
    /// Built by [`crate::api::vault::Vault::canvases`]. The device id is
    /// derived from the keychain's signing key exactly as `NotesWriter` does.
    pub(crate) fn over(
        db: Db,
        vault_id: String,
        store: &Arc<dyn SecureStore>,
    ) -> Result<Self, AuthError> {
        Ok(Self::for_device(
            db,
            vault_id,
            &LocalDevice::from_store(store.as_ref())?,
        ))
    }

    /// Built by [`crate::api::vault::Vault::canvases_for`], for a process that holds only the
    /// public half of the device key.
    pub(crate) fn for_device(db: Db, vault_id: String, device: &LocalDevice) -> Self {
        Self {
            db,
            vault_id,
            device_id: device.device_id().to_owned(),
        }
    }
}

/// Desktop's file service writes through [`crate::domain::canvas`] with these,
/// so the `.excalidraw` file and the record change in one writer call.
impl Canvases {
    pub fn db(&self) -> &Db {
        &self.db
    }

    pub fn vault_id(&self) -> &str {
        &self.vault_id
    }

    pub fn device_id(&self) -> &str {
        &self.device_id
    }
}

#[uniffi::export]
impl Canvases {
    /// Creates a canvas and returns it. `scene` is Excalidraw JSON, or `nil`
    /// for an empty board; it is stored in desktop's canonical form.
    pub fn create(
        &self,
        title: Option<String>,
        owner_note_id: Option<String>,
        scene: Option<String>,
    ) -> Result<CanvasRecord, StorageError> {
        let vault_id = self.vault_id.clone();
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            let canvas = NewCanvas {
                title: title.as_deref(),
                owner_note_id: owner_note_id.as_deref(),
                scene: scene.as_deref(),
                ..NewCanvas::default()
            };
            Ok(
                canvas::create(conn, &canvas, &vault_id, &device_id, now_ms())?
                    .canvas
                    .into(),
            )
        })
    }

    pub fn set_icon(
        &self,
        id: String,
        icon: Option<String>,
        icon_color: Option<String>,
    ) -> Result<CanvasRecord, StorageError> {
        self.edit_icon(id, Some(icon), icon_color)
    }

    pub fn set_icon_color(
        &self,
        id: String,
        icon_color: Option<String>,
    ) -> Result<CanvasRecord, StorageError> {
        self.edit_icon(id, None, icon_color)
    }

    /// Replaces a canvas's scene. Fails with `NotFound` for a deleted canvas.
    /// A scene over the sync cap is saved here and held back from sync, and
    /// the record names its size (`sync_held_bytes`).
    pub fn set_scene(&self, id: String, scene: String) -> Result<CanvasRecord, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            let edit = CanvasEdit {
                scene: Some(&scene),
                ..CanvasEdit::default()
            };
            match canvas::update(conn, &id, &edit, &device_id, now_ms())? {
                Updated::Saved(saved) => Ok(saved.canvas.into()),
                // Unreachable: the edit names no `expected_updated_at`.
                Updated::Conflict => Err(StorageError::Failed {
                    what: format!("canvas {id} reported a conflict it was not asked to check"),
                }),
            }
        })
    }

    /// Replaces a canvas's scene only if the stored scene is still `expected`,
    /// the `scene` of the record the edit was built on. Checked and written in
    /// one transaction, so a pull between the caller's read and this write is
    /// reported as `Stale` instead of being overwritten. Fails with `NotFound`
    /// for a deleted canvas.
    pub fn set_scene_expecting(
        &self,
        id: String,
        scene: String,
        expected: String,
    ) -> Result<CanvasSceneWrite, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            Ok(
                canvas::set_scene_expecting(conn, &id, &scene, &expected, &device_id, now_ms())?
                    .into(),
            )
        })
    }

    /// Every live canvas owned by the note `owner_note_id`, ordered by id: its
    /// whiteboard and any "(conflict copy)" a pull made of it, which keeps the
    /// owner. Empty when the note owns none.
    pub fn list(&self, owner_note_id: String) -> Result<Vec<CanvasRecord>, StorageError> {
        self.db.call_blocking(move |conn| {
            Ok(canvas::list_owned_by(conn, &owner_note_id)?
                .into_iter()
                .map(CanvasRecord::from)
                .collect())
        })
    }

    /// Deletes a canvas: a tombstone that syncs to every device. Fails with
    /// `NotFound` for a canvas that is already deleted.
    pub fn delete(&self, id: String) -> Result<(), StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            if !canvas::delete(conn, &id, &device_id, now_ms())? {
                return Err(StorageError::NotFound {
                    what: format!("no canvas {id}"),
                });
            }
            Ok(())
        })
    }

    /// One live canvas, or `nil` when it is deleted or has not synced yet.
    pub fn canvas(&self, id: String) -> Result<Option<CanvasRecord>, StorageError> {
        self.db
            .read_blocking(move |conn| Ok(canvas::get(conn, &id)?.map(CanvasRecord::from)))
    }
}

/// Wall clock, in epoch milliseconds (data-model §A.6).
impl Canvases {
    fn edit_icon(
        &self,
        id: String,
        icon: Option<Option<String>>,
        icon_color: Option<String>,
    ) -> Result<CanvasRecord, StorageError> {
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            let edit = CanvasEdit {
                icon: icon.as_ref().map(|value| value.as_deref()),
                icon_color: Some(icon_color.as_deref()),
                ..CanvasEdit::default()
            };
            match canvas::update(conn, &id, &edit, &device_id, now_ms())? {
                Updated::Saved(saved) => Ok(saved.canvas.into()),
                Updated::Conflict => Err(StorageError::Failed {
                    what: format!("canvas {id} reported a conflict it was not asked to check"),
                }),
            }
        })
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::canvas::CANVAS_SCENE_SYNC_CAP_BYTES;

    fn record(scene_len: usize) -> CanvasRecord {
        CanvasRecord::from(canvas::Canvas {
            id: "c1".to_owned(),
            title: None,
            folder: None,
            icon: None,
            icon_color: None,
            owner_note_id: None,
            created_at: 0,
            updated_at: 0,
            scene: "x".repeat(scene_len),
        })
    }

    /// The shell learns a canvas stopped syncing from the record it gets back.
    #[test]
    fn a_record_names_the_size_of_a_scene_held_back_from_sync() {
        assert_eq!(record(CANVAS_SCENE_SYNC_CAP_BYTES).sync_held_bytes, None);
        assert_eq!(
            record(CANVAS_SCENE_SYNC_CAP_BYTES + 1).sync_held_bytes,
            Some(CANVAS_SCENE_SYNC_CAP_BYTES as u64 + 1)
        );
    }
}
