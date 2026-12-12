//! Stage 36f: `canvases` and `canvas_assets`. Each canvas becomes the record Electron's handler
//! pushes (`canvas-handler.ts:410-451`): `{id, vaultId, title, scene, folder, icon, ownerNoteId,
//! clock, deletedAt}`, the scene read from its `.excalidraw` document (`readCanvasScene`,
//! `canvas/store.ts:130-142`) with each `memryAssets` descriptor pointed at the attachment this
//! device's asset row names (`sceneWithCurrentAssetRows`, `canvas/assets/memry-assets.ts:101-113`),
//! in the core form ([`canonical_scene`]).
//!
//! - A live canvas whose document is not at its path takes, path and folder included, the
//!   document under `canvases/` that no row names and that carries its id, as Electron's
//!   reconcile re-points the row (`canvas/reconcile.ts:522-541`). Left without one, the first
//!   reconcile would adopt that document as a new create under the same id, with a fresh clock
//!   and its icon and owner note cleared on every device.
//! - A document with more than one hard link is read as Electron reads it
//!   (`lib/paths.ts:254-306`), so its canvas imports with its fields. The core's reconcile refuses
//!   that file while the extra link exists, and finds it settled once the link is gone.
//! - A live canvas with no document anywhere, or one that never reads (a link out of the vault,
//!   a file past V8's string limit), is dropped and counted: Electron never pushes it either
//!   (`canvas-handler.ts:421-433`), the core's reconcile never adopts it, and nothing is deleted.
//!   Any other read error fails the import
//!   ([`ImportError::UnreadableCanvas`]), and the next start tries again. A document that is no
//!   drawing is dropped and counted too: the core refuses such a scene, and its reconcile leaves
//!   the file.
//! - A deleted canvas keeps its tombstone without a scene, as the core's own delete stores it
//!   (`domain/canvas/store.rs` `tombstone_in`).
//! - A scene over the sync cap
//!   ([`CANVAS_SCENE_SYNC_CAP_BYTES`](memry_core::domain::canvas::CANVAS_SCENE_SYNC_CAP_BYTES)) is
//!   imported and counted, and queues no push, as the core saves one ([`held_from_sync`]).
//! - `canvas_files` and `canvas_scene_marks` record each document the scene came from, so the
//!   first reconcile finds document and record in agreement instead of adopting the file again or
//!   filing a conflict copy (`canvas/settle.rs`).
//!
//! An unclocked canvas is Electron's to seed after a pull (`canvas-handler.ts:457-480`): with a
//! sync device the import refuses it ([`refuse_unsynced`]); without one [`never_synced`] queues it.
//! Electron has no dirty sweep for canvases (`dirty-recovery.ts:575`).
//!
//! [`never_synced`]: super::replay::never_synced

use std::collections::{HashMap, HashSet};
use std::io;
use std::path::Path;

use memry_core::domain::canvas::file_format::{read_file_meta, strip_file_meta};
use memry_core::domain::canvas::folder_paths::canvas_path_key;
use memry_core::domain::canvas::{ITEM_TYPE, SyncHold, canonical_scene, sync_hold};
use memry_core::storage::import::{
    ImportCanvasAsset, ImportCanvasFile, ImportRecord, ImportWriter,
};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Map, Value};

use super::attachments::get;
use super::records::{parse_clock, text};
use super::{SourceDb, TableStats, js_json};
use crate::canvas::files::scene_sha256;
use crate::canvas::scene_file::{
    CanvasDocument, ReadError, folder_of_canvas_path, list_canvas_files, read_canvas_file_with,
};
use crate::electron_import::vault_db::source::source_error;
use crate::electron_import::vault_db::{ImportError, TableCtx, read_source_id};
use crate::shell::file_open::{LinkPolicy, OpenError};

const TABLE: &str = "canvases";
const ASSETS: &str = "canvas_assets";

/// One `canvases` row as the import stages it.
struct Canvas {
    record: ImportRecord,
    clocked: bool,
    document: Document,
}

enum Document {
    /// A live canvas: the document its scene was read from, whether that document moved away
    /// from the row's path, and whether the scene is over the sync cap.
    Read {
        file: ImportCanvasFile,
        moved: bool,
        held: bool,
    },
    /// A deleted canvas, and its document when one is still on disk.
    Deleted(Option<ImportCanvasFile>),
    /// Not staged, for the named reason.
    Dropped(&'static str),
}

pub fn canvases(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    let canvases = read(ctx.source, ctx.vault_dir)?;
    let mut stats = TableStats::default();
    let mut dropped: HashMap<&'static str, u64> = HashMap::new();
    let (mut records, mut files, mut over_cap, mut owed) = (Vec::new(), Vec::new(), 0, false);
    let mut moved = 0;
    for mut canvas in canvases {
        match canvas.document {
            Document::Dropped(reason) => {
                *dropped.entry(reason).or_default() += 1;
                continue;
            }
            Document::Read {
                file,
                moved: was_moved,
                held,
            } => {
                moved += u64::from(was_moved);
                over_cap += u64::from(held);
                owed |= !held && !canvas.clocked;
                files.push(file);
            }
            Document::Deleted(file) => files.extend(file),
        }
        super::unknown_fields::merge_into(ctx.source, &mut canvas.record)?;
        records.push(canvas.record);
    }
    refuse_unsynced(ctx, owed)?;
    ctx.writer.put_records(&records, ctx.now_ms)?;
    ctx.writer.put_canvas_files(&files, ctx.now_ms)?;
    stats.written = records.len() as u64;
    stats.dropped = dropped.into_iter().collect();
    stats.dropped.sort();
    for (notice, count) in [
        ("canvasesOverSyncCap", over_cap),
        ("canvasDocumentsMoved", moved),
    ] {
        if count > 0 {
            stats.notices.push((notice, count));
        }
    }
    Ok(stats)
}

/// `never_synced.rs` `refuse_if_owed` for canvases: Electron's seed queues every live unclocked
/// row, but pushes only one whose document reads and whose scene fits the cap, so only such a
/// canvas refuses a vault with a sync device.
fn refuse_unsynced(ctx: &TableCtx<'_>, owed: bool) -> Result<(), ImportError> {
    if !owed || ctx.electron_device_id.is_none() {
        return Ok(());
    }
    tracing::warn!(
        table = TABLE,
        "electron import refused: rows the previous app has not synced yet"
    );
    Err(ImportError::UnsyncedChanges { table: TABLE })
}

/// Whether the staged record `(item_type, item_id)` is a canvas whose scene is over the sync cap,
/// so no push may be queued for it: the core push would fail to seal it.
pub(super) fn held_from_sync(
    writer: &ImportWriter,
    item_type: &str,
    item_id: &str,
) -> Result<bool, ImportError> {
    #[derive(Deserialize)]
    struct Scene {
        scene: Option<String>,
    }
    if item_type != ITEM_TYPE {
        return Ok(false);
    }
    let scene = writer
        .record_payload(item_type, item_id)?
        .and_then(|payload| serde_json::from_str::<Scene>(&payload).ok())
        .and_then(|payload| payload.scene)
        .unwrap_or_default();
    Ok(sync_hold(&scene) != SyncHold::Queued)
}

fn read(source: &Connection, vault: &Path) -> Result<Vec<Canvas>, ImportError> {
    let assets = asset_rows(source)?;
    let mut unnamed = None;
    let mut stmt = source
        .prepare(
            "SELECT rowid, id, vault_id, title, file_path, folder, icon, owner_note_id, deleted_at,
                    clock, last_synced_at
               FROM canvases ORDER BY rowid",
        )
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let mut canvases = Vec::new();
    while let Some(row) = rows.next().map_err(|e| source_error(SourceDb::Data, e))? {
        let rowid: i64 = get(row, TABLE, -1, "rowid")?;
        let id = read_source_id(row, SourceDb::Data, TABLE, "id")?;
        let deleted_at: Option<i64> = get(row, TABLE, rowid, "deleted_at")?;
        let path = text(row, "file_path")?;
        let mut folder = text(row, "folder")?;
        let at_path = match path.as_deref() {
            Some(path) => read_document(vault, path)?,
            None => Ok(None),
        };
        let mut scene = None;
        let document = match (deleted_at, at_path) {
            (Some(_), at_path) => Document::Deleted(
                at_path
                    .ok()
                    .flatten()
                    .map(|doc| canvas_file(&id, path.clone().unwrap_or_default(), &doc, None)),
            ),
            (None, Err(cause)) => {
                tracing::warn!(
                    %id,
                    %cause,
                    "a canvas document never reads; the canvas is not imported"
                );
                Document::Dropped("canvasDocumentsUnreadable")
            }
            (None, Ok(found)) => {
                let found = match (found, path.clone()) {
                    (Some(doc), Some(path)) => Some((path, doc, false)),
                    _ => moved_document(source, vault, &mut unnamed, &id)?,
                };
                match found {
                    None => Document::Dropped("canvasesWithoutDocument"),
                    Some((path, doc, moved)) => match self::scene(&doc.text, assets.get(&id)) {
                        None => Document::Dropped("canvasesNotADrawing"),
                        Some(read) => {
                            if moved {
                                folder = folder_of_canvas_path(&path);
                            }
                            let file = canvas_file(&id, path, &doc, Some(scene_sha256(&read)));
                            let held = sync_hold(&read) != SyncHold::Queued;
                            scene = Some(read);
                            Document::Read { file, moved, held }
                        }
                    },
                }
            }
        };
        let mut payload = Map::new();
        payload.insert("id".into(), Value::from(id.clone()));
        payload.insert("vaultId".into(), Value::from(text(row, "vault_id")?));
        payload.insert("title".into(), Value::from(text(row, "title")?));
        if let Some(scene) = scene {
            payload.insert("scene".into(), Value::from(scene));
        }
        payload.insert("folder".into(), Value::from(folder));
        payload.insert("icon".into(), Value::from(text(row, "icon")?));
        payload.insert(
            "ownerNoteId".into(),
            Value::from(text(row, "owner_note_id")?),
        );
        let clock = parse_clock(text(row, "clock")?.as_deref(), TABLE, rowid)?;
        let clocked = clock.is_some();
        payload.insert("clock".into(), clock.unwrap_or(Value::Null));
        payload.insert("deletedAt".into(), Value::from(deleted_at));
        canvases.push(Canvas {
            record: ImportRecord {
                item_type: ITEM_TYPE,
                item_id: id,
                payload: js_json::stringify(&Value::Object(payload)),
                synced_at: get(row, TABLE, rowid, "last_synced_at")?,
            },
            clocked,
            document,
        });
    }
    Ok(canvases)
}

fn canvas_file(
    id: &str,
    file_path: String,
    document: &CanvasDocument,
    record_sha256: Option<String>,
) -> ImportCanvasFile {
    ImportCanvasFile {
        canvas_id: id.to_owned(),
        file_path,
        file_sha256: document.sha256.clone(),
        record_sha256,
    }
}

/// The document at `path`, `None` where there is none, or the cause for one that will never
/// read: a link out of the vault (refused by Electron too) or a file past V8's string limit (on
/// which Electron's read throws). The core's reconcile skips such a document on every open, so
/// it never comes back as a new canvas. A document with more than one hard link is read, as
/// Electron reads it: this read never writes the file. Any other read error may pass, and
/// dropping the canvas then would let that reconcile recreate it, so it fails the import
/// instead.
fn read_document(
    vault: &Path,
    path: &str,
) -> Result<Result<Option<CanvasDocument>, String>, ImportError> {
    match read_canvas_file_with(vault, path, LinkPolicy::Allow) {
        Ok(document) => Ok(Ok(document)),
        Err(error @ (ReadError::Outside | ReadError::Unreadable(OpenError::Outside))) => {
            Ok(Err(error.to_string()))
        }
        Err(ReadError::Unreadable(OpenError::Io(error)))
            if error.kind() == io::ErrorKind::FileTooLarge =>
        {
            Ok(Err(error.to_string()))
        }
        Err(error) => Err(ImportError::UnreadableCanvas {
            path: path.to_owned(),
            cause: error.to_string(),
        }),
    }
}

/// The document of live canvas `id` moved away from its path (`canvas/reconcile.ts:522-541`):
/// the first under `canvases/`, in listing order, that no row names and whose file meta carries
/// `id`. The index of such documents is built once, at the first canvas that needs it.
fn moved_document(
    source: &Connection,
    vault: &Path,
    unnamed: &mut Option<HashMap<String, String>>,
    id: &str,
) -> Result<Option<(String, CanvasDocument, bool)>, ImportError> {
    if unnamed.is_none() {
        *unnamed = Some(unnamed_documents(source, vault)?);
    }
    let Some(path) = unnamed.as_ref().and_then(|unnamed| unnamed.get(id)) else {
        return Ok(None);
    };
    Ok(match read_document(vault, path)? {
        Ok(Some(document)) => Some((path.clone(), document, true)),
        _ => None,
    })
}

/// The documents under `canvases/` that no row names (tombstones included), by the canvas id in
/// their file meta.
fn unnamed_documents(
    source: &Connection,
    vault: &Path,
) -> Result<HashMap<String, String>, ImportError> {
    let mut stmt = source
        .prepare("SELECT file_path FROM canvases WHERE file_path IS NOT NULL")
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let named = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .and_then(|rows| {
            rows.map(|path| path.map(|path| canvas_path_key(&path)))
                .collect::<Result<HashSet<_>, _>>()
        })
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let mut unnamed = HashMap::new();
    for path in list_canvas_files(vault) {
        if named.contains(&canvas_path_key(&path)) {
            continue;
        }
        let document = match read_document(vault, &path)? {
            Ok(Some(document)) => document,
            Ok(None) => continue,
            Err(cause) => {
                tracing::warn!(%cause, "an unnamed canvas document does not read; it is skipped");
                continue;
            }
        };
        if let Some(meta) = read_file_meta(&document.text, 0) {
            unnamed.entry(meta.id).or_insert(path);
        }
    }
    Ok(unnamed)
}

/// The record scene of document `text`: `stripCanvasMeta`, then `sceneWithCurrentAssetRows`
/// over `rows` (content hash to attachment id and chunk hashes), in the core form. `None` for a
/// document that is no JSON object.
fn scene(text: &str, rows: Option<&AssetRows>) -> Option<String> {
    let scene = canonical_scene(&strip_file_meta(text)).ok()?;
    let Some(rows) = rows else {
        return Some(scene);
    };
    let mut parsed: Map<String, Value> = serde_json::from_str(&scene).ok()?;
    let Some(Value::Array(descriptors)) = parsed.get_mut("memryAssets") else {
        return Some(scene);
    };
    let mut changed = false;
    for descriptor in descriptors.iter_mut().filter_map(Value::as_object_mut) {
        let row = descriptor
            .get("contentHash")
            .and_then(Value::as_str)
            .and_then(|hash| rows.get(hash));
        let Some((attachment_id, chunk_hashes)) = row else {
            continue;
        };
        if descriptor.get("attachmentId").and_then(Value::as_str) == Some(attachment_id) {
            continue;
        }
        descriptor.insert("attachmentId".into(), Value::from(attachment_id.as_str()));
        descriptor.insert("chunkHashes".into(), chunk_hashes.clone());
        changed = true;
    }
    if !changed {
        return Some(scene);
    }
    canonical_scene(&Value::Object(parsed).to_string()).ok()
}

/// One canvas's asset rows by content hash: the attachment id and the chunk hashes
/// (`mode: 'json'`, parsed as drizzle reads them).
type AssetRows = HashMap<String, (String, Value)>;

/// This device's asset rows by canvas. A row whose chunk hashes are no JSON is left out, so the
/// scene keeps its descriptor: drizzle's read of it throws, and Electron's push with it.
fn asset_rows(source: &Connection) -> Result<HashMap<String, AssetRows>, ImportError> {
    let mut rows: HashMap<String, AssetRows> = HashMap::new();
    for asset in assets(source)? {
        let Ok(chunk_hashes) = serde_json::from_str(&asset.chunk_hashes) else {
            tracing::warn!(
                canvas_id = %asset.canvas_id,
                content_hash = %asset.content_hash,
                "a canvas asset row's chunk hashes are not JSON; its descriptor stays"
            );
            continue;
        };
        rows.entry(asset.canvas_id)
            .or_default()
            .insert(asset.content_hash, (asset.attachment_id, chunk_hashes));
    }
    Ok(rows)
}

/// `canvas_assets`: every row unchanged.
pub fn canvas_assets(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    let rows = assets(ctx.source)?;
    ctx.writer.put_canvas_assets(&rows)?;
    Ok(TableStats {
        written: rows.len() as u64,
        ..TableStats::default()
    })
}

fn assets(source: &Connection) -> Result<Vec<ImportCanvasAsset>, ImportError> {
    let mut stmt = source
        .prepare(
            "SELECT rowid, vault_id, canvas_id, content_hash, attachment_id, file_id, filename,
                    mime_type, size_bytes, chunk_hashes, created_at
               FROM canvas_assets ORDER BY rowid",
        )
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let mut assets = Vec::new();
    while let Some(row) = rows.next().map_err(|e| source_error(SourceDb::Data, e))? {
        let rowid: i64 = get(row, ASSETS, -1, "rowid")?;
        let col = |column| get::<String>(row, ASSETS, rowid, column);
        assets.push(ImportCanvasAsset {
            vault_id: col("vault_id")?,
            canvas_id: col("canvas_id")?,
            content_hash: col("content_hash")?,
            attachment_id: col("attachment_id")?,
            file_id: col("file_id")?,
            filename: col("filename")?,
            mime_type: col("mime_type")?,
            size_bytes: get(row, ASSETS, rowid, "size_bytes")?,
            chunk_hashes: col("chunk_hashes")?,
            created_at: get(row, ASSETS, rowid, "created_at")?,
        });
    }
    Ok(assets)
}
