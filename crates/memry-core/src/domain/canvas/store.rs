//! Canvas reads and writes: the record half of Electron's `canvas/store.ts`
//! with its sync calls from `canvas/sync-bridge.ts` and
//! `ipc/canvas-handlers.ts:80-215`. The file half (`.excalidraw` documents,
//! paths, trash) is the shell's, which writes the file before it calls here.
//!
//! **The sync cap.** Electron saves every scene locally and enqueues a push
//! only when the scene fits [`CANVAS_SCENE_SYNC_CAP_BYTES`]; an update over it
//! still ticks the clock (`bumpCanvasClockLocalOnly`), so a later remote edit
//! resolves as concurrent instead of overwriting the unsynced drawing. Here the
//! payload is the local copy (iOS has no file), so a write over the cap commits
//! the payload, clock tick included, with no outbox row, and reports
//! [`SyncHold::TooLarge`]. The cap is measured on the scene the payload holds
//! after the write, the one a push would carry: a title edit to an over-cap
//! canvas is held back too, where Electron would push it and fail.

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde_json::{Value, json};

use crate::api::errors::StorageError;
use crate::domain::desktop_records::{live, tombstone};
use crate::domain::notes::{failed, insert_local, next_clock, object};
use crate::domain::saved_filters::mint_id;
use crate::storage::nested_tx;
use crate::storage::repositories::schema::Object;
use crate::storage::repositories::{Change, StoredPayload, sync_items};
use crate::sync::attachments::store::releases::{self, ItemType};
use crate::sync::outbox;
use crate::sync::server_vault::RecordVault;

use super::folder_paths::normalize_folder;
use super::scene_assets::record_scene_assets;
use super::{CANVAS_SCENE_SYNC_CAP_BYTES, Canvas, ITEM_TYPE, NewCanvas, canonical_scene};

mod patch;
pub use patch::{RecordStamp, record_stamp};

/// Whether a saved canvas was queued for push.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncHold {
    Queued,
    /// Saved locally and held back from sync: its scene is `bytes` long, over
    /// the cap. The shell tells the user (`canvas:too-large`).
    TooLarge {
        bytes: usize,
    },
}

/// Whether a canvas whose payload holds `scene` is pushed: the one rule every
/// write and every record follows.
pub fn sync_hold(scene: &str) -> SyncHold {
    if scene.len() > CANVAS_SCENE_SYNC_CAP_BYTES {
        SyncHold::TooLarge { bytes: scene.len() }
    } else {
        SyncHold::Queued
    }
}

/// A committed canvas write.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Saved {
    pub canvas: Canvas,
    pub sync: SyncHold,
}

/// An edit of a live canvas. `None` leaves a field as it is; `Some(None)`
/// clears it.
#[derive(Debug, Clone, Copy, Default)]
pub struct CanvasEdit<'a> {
    pub title: Option<Option<&'a str>>,
    /// The on-disk spelling, refused past the depth cap. `Some(None)` is the
    /// root.
    pub folder: Option<Option<&'a str>>,
    pub icon: Option<Option<&'a str>>,
    pub icon_color: Option<Option<&'a str>>,
    pub owner_note_id: Option<Option<&'a str>>,
    pub scene: Option<&'a str>,
    /// Refuse the edit when the canvas changed since this `updated_at` was read.
    pub expected_updated_at: Option<i64>,
}

/// What a copy carries besides the source's folder and icon.
#[derive(Debug, Clone, Copy, Default)]
pub struct CanvasCopy<'a> {
    pub title: Option<&'a str>,
    /// The id to create it under; `None` mints one (see [`NewCanvas::id`]).
    pub id: Option<&'a str>,
    /// The scene to copy; `None` copies the source's. Desktop copies its
    /// file's scene, which can be newer than the payload's.
    pub scene: Option<&'a str>,
}

/// A new canvas id, the shape every canvas id has (`generateId`).
pub fn new_id() -> String {
    mint_id()
}

/// The outcome of [`update`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Updated {
    Saved(Saved),
    /// `expected_updated_at` no longer matches; nothing was written.
    Conflict,
}

/// One live canvas by id.
pub fn get(conn: &Connection, canvas_id: &str) -> Result<Option<Canvas>, StorageError> {
    let row = conn
        .query_row(
            &format!(
                "SELECT {COLUMNS}, s.payload FROM canvases c
                 LEFT JOIN item_icon_colors ic ON ic.item_type = 'canvas' AND ic.item_id = c.id
                 JOIN sync_items s ON s.item_type = ?1 AND s.item_id = c.id
                 WHERE c.id = ?2 AND c.deleted_at IS NULL AND s.deleted_at IS NULL"
            ),
            params![ITEM_TYPE, canvas_id],
            |row| Ok((read_row(row)?, row.get::<_, Option<String>>(8)?)),
        )
        .optional()
        .map_err(failed)?;
    let Some((mut canvas, payload)) = row else {
        return Ok(None);
    };
    let stored = StoredPayload::parse(payload.as_deref().unwrap_or_default()).map_err(|error| {
        StorageError::Failed {
            what: format!("canvas {canvas_id}: {error}"),
        }
    })?;
    canvas.scene = scene_of(stored.object()).to_owned();
    Ok(Some(canvas))
}

/// Every live canvas of the vault whose local id is `vault_id`, most recently
/// changed first, without scenes (`listCanvases`): every one once the vault is
/// bound ([`RecordVault::lists_every_record`]), else those stating its local id.
/// A payload that named no vault lists in every one.
pub fn list(conn: &Connection, vault_id: &str) -> Result<Vec<Canvas>, StorageError> {
    let vault = RecordVault::read(conn, vault_id)?;
    let mut statement = conn
        .prepare_cached(&format!(
            "SELECT {COLUMNS} FROM canvases c
             LEFT JOIN item_icon_colors ic ON ic.item_type = 'canvas' AND ic.item_id = c.id
             WHERE (?3 OR c.vault_id IN (?1, ?2, '')) AND c.deleted_at IS NULL
             ORDER BY c.updated_at DESC, c.id"
        ))
        .map_err(failed)?;
    statement
        .query_map(
            params![vault.stamp(), vault.local(), vault.lists_every_record()],
            read_row,
        )
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

/// Creates a canvas, queued for push unless its scene is over the cap. It
/// states the [`RecordVault`] stamp of the vault whose local id is `vault_id`.
/// The scene's asset sidecar is recorded for the new id: an adopted document and a
/// conflict copy arrive with one (`reconcile.ts:593`).
pub fn create(
    conn: &Connection,
    canvas: &NewCanvas<'_>,
    vault_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Saved, StorageError> {
    if canvas.owner_note_id == Some("") {
        return Err(StorageError::Invalid {
            what: "a canvas owner is a note id, not an empty string".to_owned(),
        });
    }
    let id = chosen_id(canvas.id)?;
    let folder = normalize_folder(canvas.folder)?;
    let scene = canonical_scene(canvas.scene.unwrap_or(""))?;
    let vault = RecordVault::read(conn, vault_id)?;
    let mut payload = object(json!({
        "id": id,
        "vaultId": vault.stamp(),
        "title": canvas.title,
        "scene": scene,
        "folder": folder,
        "icon": canvas.icon,
        "ownerNoteId": canvas.owner_note_id,
        "clock": next_clock(&Object::new(), device_id)?,
        "deletedAt": null,
    }));
    if let Some(icon_color) = canvas.icon_color.filter(|c| !c.is_empty()) {
        payload.insert("iconColor".to_owned(), json!(icon_color));
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    insert_local(&tx, ITEM_TYPE, &id, payload, now_ms)?;
    record_scene_assets(&tx, vault_id, &id, &scene, now_ms)?;
    commit(tx, &id, scene, now_ms)
}

/// Edits a live canvas and ticks its clock; `NotFound` for a deleted one.
pub fn update(
    conn: &Connection,
    canvas_id: &str,
    edit: &CanvasEdit<'_>,
    device_id: &str,
    now_ms: i64,
) -> Result<Updated, StorageError> {
    let scene = edit.scene.map(canonical_scene).transpose()?;
    update_with_scene(conn, canvas_id, edit, scene, device_id, now_ms)
}

/// [`update`] when `edit.scene` is already canonical, skipping a redundant
/// parse and re-serialization.
pub fn update_canonical(
    conn: &Connection,
    canvas_id: &str,
    edit: &CanvasEdit<'_>,
    device_id: &str,
    now_ms: i64,
) -> Result<Updated, StorageError> {
    let scene = edit.scene.map(str::to_owned);
    update_with_scene(conn, canvas_id, edit, scene, device_id, now_ms)
}

fn update_with_scene(
    conn: &Connection,
    canvas_id: &str,
    edit: &CanvasEdit<'_>,
    scene: Option<String>,
    device_id: &str,
    now_ms: i64,
) -> Result<Updated, StorageError> {
    let folder = edit.folder.map(normalize_folder).transpose()?;
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let stored = if scene.is_some() {
        StoredPayload::from_object(patch::load_live_without_scene(&tx, canvas_id)?)
    } else {
        live(&tx, ITEM_TYPE, canvas_id, "canvas")?
    };
    if let Some(expected) = edit.expected_updated_at {
        let updated_at: Option<i64> = tx
            .prepare_cached("SELECT updated_at FROM canvases WHERE id = ?1")
            .and_then(|mut stmt| stmt.query_row([canvas_id], |row| row.get(0)))
            .map_err(failed)?;
        if updated_at != Some(expected) {
            return Ok(Updated::Conflict);
        }
    }
    let mut changes: Vec<(&str, Change)> = Vec::new();
    if let Some(title) = edit.title {
        changes.push(("title", Change::Set(json!(title))));
    }
    if let Some(folder) = folder {
        changes.push(("folder", Change::Set(json!(folder))));
    }
    if let Some(icon) = edit.icon {
        changes.push(("icon", Change::Set(json!(icon))));
        if icon.is_none() && edit.icon_color.is_none() {
            changes.push(("iconColor", Change::Set(Value::Null)));
        }
    }
    if let Some(icon_color) = edit.icon_color {
        let icon_color = icon_color.filter(|_| edit.icon != Some(None));
        changes.push((
            "iconColor",
            Change::Set(json!(
                icon_color.filter(|c| !c.is_empty() && *c != "default")
            )),
        ));
    }
    if let Some(owner_note_id) = edit.owner_note_id {
        if owner_note_id == Some("") {
            return Err(StorageError::Invalid {
                what: "a canvas owner is a note id, not an empty string".to_owned(),
            });
        }
        changes.push(("ownerNoteId", Change::Set(json!(owner_note_id))));
    }
    let final_scene = match scene {
        Some(scene) => {
            changes.push(("scene", Change::set(scene.clone())));
            scene
        }
        None => scene_of(stored.object()).to_owned(),
    };
    changes.push((
        "clock",
        Change::Set(next_clock(stored.object(), device_id)?),
    ));
    sync_items::apply_local_edit_with_stored_in(
        &tx, ITEM_TYPE, canvas_id, stored, None, &changes, now_ms,
    )?;
    commit(tx, canvas_id, final_scene, now_ms).map(Updated::Saved)
}

/// Tombstones a live canvas and queues the delete; `false` when there was
/// none. Its asset rows and file record stay: the shell releases the file once
/// it is gone from disk, and asset GC decides the rest.
///
/// The tombstone drops the scene. No peer reads a deleted canvas's scene
/// (Electron's `applyDelete` takes only the clock, and a revive carries its
/// own), and a scene over the item limit would fail to seal, so the push would
/// retire the delete unsent and the next remote edit would revive the canvas
/// here.
pub fn delete(
    conn: &Connection,
    canvas_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<bool, StorageError> {
    if get(conn, canvas_id)?.is_none() {
        return Ok(false);
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    tombstone_in(&tx, canvas_id, device_id, now_ms)?;
    tx.commit().map_err(failed)?;
    Ok(true)
}

/// Copies a live canvas beside the original (`duplicateCanvas`): same scene,
/// folder and icon, never owned by a note, titled `copy.title` (the shell
/// names it after the file it allocates). Its `canvas_assets` rows are copied in the
/// same transaction: asset GC frees content no other canvas references, so a
/// copy without them would lose its images when the original next saves.
/// `None` when the source is gone.
pub fn duplicate(
    conn: &Connection,
    source_id: &str,
    copy: &CanvasCopy<'_>,
    vault_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Option<Saved>, StorageError> {
    let id = chosen_id(copy.id)?;
    let scene = copy.scene.map(canonical_scene).transpose()?;
    let Some(source) = get(conn, source_id)? else {
        return Ok(None);
    };
    let scene = scene.unwrap_or(source.scene);
    let vault = RecordVault::read(conn, vault_id)?;
    let mut payload = object(json!({
        "id": id,
        "vaultId": vault.stamp(),
        "title": copy.title,
        "scene": scene,
        "folder": source.folder,
        "icon": source.icon,
        "ownerNoteId": null,
        "clock": next_clock(&Object::new(), device_id)?,
        "deletedAt": null,
    }));
    if let Some(icon_color) = source.icon_color.as_deref().filter(|c| !c.is_empty()) {
        payload.insert("iconColor".to_owned(), json!(icon_color));
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    insert_local(&tx, ITEM_TYPE, &id, payload, now_ms)?;
    tx.execute(
        "INSERT OR IGNORE INTO canvas_assets (
             vault_id, canvas_id, content_hash, attachment_id, file_id, filename, mime_type,
             size_bytes, chunk_hashes, created_at
         )
         SELECT vault_id, ?2, content_hash, attachment_id, file_id, filename, mime_type,
                size_bytes, chunk_hashes, created_at
         FROM canvas_assets WHERE canvas_id = ?1",
        params![source_id, id],
    )
    .map_err(failed)?;
    commit(tx, &id, scene, now_ms).map(Some)
}

/// The id the shell picked, or a new one.
fn chosen_id(id: Option<&str>) -> Result<String, StorageError> {
    match id {
        Some("") => Err(StorageError::Invalid {
            what: "a canvas id is not an empty string".to_owned(),
        }),
        Some(id) => Ok(id.to_owned()),
        None => Ok(mint_id()),
    }
}

/// Files a live canvas under `folder` (already canonical, `None` the root)
/// inside a transaction the caller holds: ticks its clock and queues it
/// unless its scene is over the cap. A folder move or rename does this for
/// each canvas it carries (`relocateFolder`).
pub(crate) fn set_folder_in(
    tx: &Connection,
    canvas_id: &str,
    folder: Option<&str>,
    device_id: &str,
    now_ms: i64,
) -> Result<SyncHold, StorageError> {
    let stored = live(tx, ITEM_TYPE, canvas_id, "canvas")?;
    let changes = [
        ("folder", Change::Set(json!(folder))),
        (
            "clock",
            Change::Set(next_clock(stored.object(), device_id)?),
        ),
    ];
    sync_items::apply_local_edit_in(tx, ITEM_TYPE, canvas_id, &changes, now_ms)?;
    let sync = sync_hold(scene_of(stored.object()));
    if sync == SyncHold::Queued {
        outbox::enqueue(tx, &outbox::Change::upsert(ITEM_TYPE, canvas_id), now_ms)?;
    }
    Ok(sync)
}

/// [`delete`] of a canvas known to be live, inside a transaction the caller
/// holds, with its outbox row and its asset release record.
pub(crate) fn tombstone_in(
    tx: &Connection,
    canvas_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    let stored = live(tx, ITEM_TYPE, canvas_id, "canvas")?;
    let changes = vec![
        ("deletedAt", Change::set(now_ms)),
        ("scene", Change::Remove),
    ];
    tombstone(
        tx, ITEM_TYPE, canvas_id, &stored, changes, device_id, now_ms,
    )?;
    record_asset_release(tx, ItemType::Canvas, canvas_id, now_ms)?;
    outbox::enqueue(tx, &outbox::Change::delete(ITEM_TYPE, canvas_id), now_ms)?;
    Ok(())
}

/// Starts the grace period of a canvas delete applied from a peer when the
/// canvas holds asset rows (#6721). The deleter may be iOS, which frees
/// nothing, so this device frees the holds and its own uploads once the grace
/// period expires.
pub(crate) fn record_peer_delete_asset_release(
    tx: &Connection,
    canvas_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    record_asset_release(tx, ItemType::PeerCanvas, canvas_id, now_ms)
}

/// Starts the grace period of a canvas delete when the canvas holds asset rows
/// (`recordDeletedItemAssets`, `deleted-asset-release.ts`). The rows stay
/// after the tombstone and say what it holds, so the record names no ids.
fn record_asset_release(
    tx: &Connection,
    item_type: ItemType,
    canvas_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    let holds_assets: bool = tx
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM canvas_assets WHERE canvas_id = ?1)",
            params![canvas_id],
            |row| row.get(0),
        )
        .map_err(failed)?;
    if holds_assets {
        releases::record(tx, item_type, canvas_id, None, now_ms)?;
    }
    Ok(())
}

/// The id and folder of every live canvas of the vault, read without scenes:
/// the canvases [`list`] lists.
pub(crate) fn placements(
    conn: &Connection,
    vault_id: &str,
) -> Result<Vec<(String, Option<String>)>, StorageError> {
    let vault = RecordVault::read(conn, vault_id)?;
    let mut statement = conn
        .prepare_cached(
            "SELECT id, folder FROM canvases
             WHERE (?3 OR vault_id IN (?1, ?2, '')) AND deleted_at IS NULL ORDER BY id",
        )
        .map_err(failed)?;
    statement
        .query_map(
            params![vault.stamp(), vault.local(), vault.lists_every_record()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

/// Queues the canvas when `scene` fits the cap, commits, and reads its metadata
/// back without re-reading or re-parsing `sync_items.payload`.
fn commit(
    tx: nested_tx::NestedTx<'_>,
    canvas_id: &str,
    scene: String,
    now_ms: i64,
) -> Result<Saved, StorageError> {
    let sync = sync_hold(&scene);
    if sync == SyncHold::Queued {
        outbox::enqueue(&tx, &outbox::Change::upsert(ITEM_TYPE, canvas_id), now_ms)?;
    }
    let mut canvas = get_meta(&tx, canvas_id)?.ok_or_else(|| StorageError::Failed {
        what: format!("canvas {canvas_id} did not read back"),
    })?;
    canvas.scene = scene;
    tx.commit().map_err(failed)?;
    Ok(Saved { canvas, sync })
}

/// Reads a live canvas's metadata columns without fetching `sync_items.payload`.
pub fn get_meta(conn: &Connection, canvas_id: &str) -> Result<Option<Canvas>, StorageError> {
    conn.prepare_cached(&format!(
        "SELECT {COLUMNS} FROM canvases c
         LEFT JOIN item_icon_colors ic ON ic.item_type = 'canvas' AND ic.item_id = c.id
         JOIN sync_items s ON s.item_type = ?1 AND s.item_id = c.id
         WHERE c.id = ?2 AND c.deleted_at IS NULL AND s.deleted_at IS NULL"
    ))
    .and_then(|mut stmt| {
        stmt.query_row(params![ITEM_TYPE, canvas_id], read_row)
            .optional()
    })
    .map_err(failed)
}

pub(super) const COLUMNS: &str = "c.id, c.title, c.folder, c.icon, ic.icon_color, c.owner_note_id,
     COALESCE(c.created_at, 0), COALESCE(c.updated_at, 0)";

pub(super) fn read_row(row: &Row<'_>) -> rusqlite::Result<Canvas> {
    Ok(Canvas {
        id: row.get(0)?,
        title: row.get(1)?,
        folder: row.get(2)?,
        icon: row.get(3)?,
        icon_color: row.get(4)?,
        owner_note_id: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
        scene: String::new(),
    })
}

pub(super) fn scene_of(payload: &Object) -> &str {
    payload
        .get("scene")
        .and_then(Value::as_str)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod shell_tests;

#[cfg(test)]
mod release_tests;
