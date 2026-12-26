//! `canvas` (`runCanvas`, `apps/cli/src/commands/canvas.ts:14-65`; the service is
//! `createCanvasService` of `apps/cli/src/app-core/canvas.ts`) on the app's own canvas owner,
//! [`CanvasService`] over the domain open ([`crate::context::open_domain`]). Every command opens
//! that way: a read settles an edit made on disk into the record, which is a write.
//!
//! Where the owner decides differently from the TypeScript service, the owner wins
//! (`deliberate-differences.json`, the `canvas` entries): a canvas whose document is gone serves
//! its synced scene, a delete is a synced delete with the document in the OS trash, and a scene
//! that is not a JSON object is refused.

use std::io::{Read, Write};
use std::path::Path;

use memry_core::domain::canvas::edges;
use memry_core::domain::canvas::folders::stored_path;
use memry_desktop::canvas::scene_file::{MAX_CANVAS_FILE_BYTES, portable_canvas_folder};
use memry_desktop::canvas::service::{
    CanvasCreateInput, CanvasError, CanvasService, CanvasSummaryView, CanvasView,
};
use memry_desktop::session::HeadlessDomain;
use serde_json::{Map, Value, json};

use crate::context::{VaultContext, storage_error};
use crate::folders::node_error;
use crate::output::{print, stringify};
use crate::parse::ParsedCli;
use crate::registry::normalize;
use crate::values::require_first;
use crate::{CliError, CliIo, CliResult, Opener};

const USAGE: &str = "Usage: memrynote canvas <list|get|create|duplicate|delete|export> [args]";

/// The process cannot tell whether the app is open, and an open app loads its canvas list once
/// and then only on its own canvas events, so it learns of a canvas the command line made or
/// deleted only when it restarts (#7524). Each such write says so.
const CREATED_NOTICE: &str =
    "If MemryNote is open, this canvas shows up there after you restart MemryNote.";
const DELETED_NOTICE: &str = "If MemryNote is open, it keeps showing this canvas until you restart MemryNote, and anything drawn on it there meanwhile is lost (https://github.com/memrynote/memry/issues/7524).";

pub(crate) fn opener(_: &ParsedCli) -> Opener {
    Opener::Domain(run)
}

fn run(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    _: &VaultContext,
    domain: &HeadlessDomain,
) -> CliResult {
    let open = &domain.open;
    let service = CanvasService::new(
        open.path.clone(),
        open.vault.canvases_for(&domain.local_device),
        open.search.index_handle(),
        memry_desktop::vault::trash::move_to_trash,
    );
    let flags = &parsed.flags;
    match parsed.subcommand.as_deref() {
        Some("list") => {
            let items = list(&service, domain, flags.get("folder"))?;
            print(io, parsed.json, Some(&Value::Array(items)));
        }
        Some("get") => {
            let id = require_first(&parsed.positionals, "canvas id")?;
            let view = service
                .get(id)
                .map_err(canvas_error)?
                .ok_or_else(|| not_found(id))?;
            print(
                io,
                parsed.json,
                Some(&record(&view, !flags.has("no-scene"))),
            );
        }
        Some("create") => {
            let scene = flags.get("scene-file").map(read_scene_file).transpose()?;
            if let Some(scene) = &scene {
                check_scene(scene)?;
            }
            let input = CanvasCreateInput {
                title: nullable(parsed, "title"),
                folder: nullable(parsed, "folder"),
                icon: nullable(parsed, "icon"),
                icon_color: nullable(parsed, "icon-color"),
                scene,
                owner_note_id: None,
            };
            let written = service.create(&input, now_ms()).map_err(canvas_error)?;
            notice(written.too_large, CREATED_NOTICE);
            print(io, parsed.json, Some(&record(&written.canvas, true)));
        }
        Some("duplicate") => {
            let id = require_first(&parsed.positionals, "canvas id")?;
            let copy = service
                .duplicate(id, now_ms())
                .map_err(canvas_error)?
                .ok_or_else(|| {
                    CliError(format!(
                        "Canvas not found or its document is unreadable: {id}"
                    ))
                })?;
            notice(copy.too_large, CREATED_NOTICE);
            print(io, parsed.json, Some(&record(&copy.canvas, true)));
        }
        Some("delete") => {
            let id = require_first(&parsed.positionals, "canvas id")?;
            if !flags.has("yes") {
                return Err(
                    "Pass --yes to delete a canvas. The document file is removed from the vault."
                        .into(),
                );
            }
            if !service.delete(id, now_ms()).map_err(canvas_error)? {
                return Err(not_found(id));
            }
            notice(None, DELETED_NOTICE);
            // The delete is the synced one: nothing is left for the app to send.
            let result = json!({ "deleted": true, "syncPending": false });
            print(io, parsed.json, Some(&result));
        }
        Some("export") => {
            let id = require_first(&parsed.positionals, "canvas id")?;
            io.out(&export(&service, id, flags.get("out"))?);
        }
        _ => return Err(USAGE.into()),
    }
    Ok(())
}

/// `CanvasListItem`s, most recently changed first: `itemCount` from the entity refs,
/// `unreadable` when the canvas has no document the app can read. `--folder` keeps the canvases
/// filed under that folder as it is stored.
fn list(
    service: &CanvasService,
    domain: &HeadlessDomain,
    folder: Option<&str>,
) -> Result<Vec<Value>, CliError> {
    let wanted = match folder {
        None => None,
        Some(folder) => {
            let canonical = portable_canvas_folder(Some(folder))
                .map_err(|error| CliError(error.to_string()))?;
            let canvases = domain.open.vault.canvases_for(&domain.local_device);
            Some(
                canvases
                    .db()
                    .read_blocking(move |conn| stored_path(conn, canonical.as_deref()))
                    .map_err(storage_error)?,
            )
        }
    };
    let counts = domain
        .open
        .search
        .index_handle()
        .read_blocking(edges::item_counts)
        .map_err(storage_error)?;
    let mut items = Vec::new();
    for canvas in service.list().map_err(canvas_error)? {
        if wanted
            .as_ref()
            .is_some_and(|wanted| *wanted != canvas.folder)
        {
            continue;
        }
        let unreadable = service
            .document_path(&canvas.id)
            .map_err(canvas_error)?
            .is_none();
        let count = counts.get(&canvas.id).copied().unwrap_or(0);
        let mut item = summary(&canvas);
        item.insert("itemCount".into(), json!(count));
        item.insert("unreadable".into(), json!(unreadable));
        items.push(Value::Object(item));
    }
    Ok(items)
}

/// `canvas export`: Excalidraw's own file text, without the memry sidecar, to stdout, or to a
/// new file at `out` (never over one) with `{id,path,bytes}` printed.
fn export(service: &CanvasService, id: &str, out: Option<&str>) -> Result<String, CliError> {
    let view = service
        .get(id)
        .map_err(canvas_error)?
        .ok_or_else(|| not_found(id))?;
    let unreadable = || CliError(format!("Canvas {id} has no readable document"));
    if view.unreadable == Some(true) {
        return Err(unreadable());
    }
    let scene: Value = serde_json::from_str(&view.scene).map_err(|_| unreadable())?;
    let content = stringify(&scene, Some(2));
    let Some(out) = out else {
        return Ok(content);
    };
    let path = std::path::absolute(out)
        .map(|path| normalize(&path))
        .map_err(|error| node_error(&error, "open", Path::new(out)))?;
    write_new(&path, &content)?;
    let result = json!({ "id": id, "path": path.to_string_lossy(), "bytes": content.len() });
    Ok(stringify(&result, None))
}

/// Writes `content` to a file that must not exist yet. The check is the create itself, so a
/// file that appears meanwhile, or a link (dangling or not), is never replaced; a write that
/// fails removes what it made.
fn write_new(path: &Path, content: &str) -> Result<(), CliError> {
    let refused = || {
        CliError(format!(
            "Refusing to overwrite existing file: {}",
            path.display()
        ))
    };
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| node_error(&error, "mkdir", parent))?;
    }
    let mut file = match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => return Err(refused()),
        Err(error) => return Err(node_error(&error, "open", path)),
    };
    if let Err(error) = file
        .write_all(content.as_bytes())
        .and_then(|()| file.sync_all())
    {
        drop(file);
        let _ = std::fs::remove_file(path);
        return Err(node_error(&error, "write", path));
    }
    Ok(())
}

/// `app` ([`CREATED_NOTICE`] or [`DELETED_NOTICE`]) after a write, and when the scene is over the sync cap, that the canvas stays
/// on this device (the app's `canvas:too-large`). Straight to the process's stderr, as
/// `warn_config` warns: stdout keeps the TypeScript's bytes.
fn notice(too_large: Option<usize>, app: &str) {
    let mut stderr = std::io::stderr().lock();
    if let Some(bytes) = too_large {
        let _ = writeln!(
            stderr,
            "This canvas is {bytes} bytes, too large to sync: it stays on this device."
        );
    }
    let _ = writeln!(stderr, "{app}");
}

/// The text of `--scene-file`, as Node's `readFileSync(path, 'utf8')` gives it. Only a regular
/// file is opened (a FIFO would block the open, a device never ends), and it is read through a
/// cap, so one that is or grows larger than a canvas document the app opens is refused.
fn read_scene_file(file: &str) -> Result<String, CliError> {
    let path = Path::new(file);
    let error = |error: std::io::Error| node_error(&error, "open", path);
    let too_large = || {
        CliError(format!(
            "scene file is larger than {MAX_CANVAS_FILE_BYTES} bytes, which MemryNote does not open, open '{file}'"
        ))
    };
    let not_a_file = || CliError(format!("scene file is not a regular file, open '{file}'"));
    let metadata = std::fs::metadata(path).map_err(error)?;
    if !metadata.is_file() {
        return Err(not_a_file());
    }
    if metadata.len() > MAX_CANVAS_FILE_BYTES {
        return Err(too_large());
    }
    let opened = std::fs::File::open(path).map_err(error)?;
    if !opened.metadata().map_err(error)?.is_file() {
        return Err(not_a_file());
    }
    let mut bytes = Vec::new();
    opened
        .take(MAX_CANVAS_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| node_error(&error, "read", path))?;
    if bytes.len() as u64 > MAX_CANVAS_FILE_BYTES {
        return Err(too_large());
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// `insertCanvas`'s check, before anything is written. A blank scene is a blank canvas; a scene
/// that is JSON but not an object is refused, where the TypeScript wrote an empty board.
fn check_scene(scene: &str) -> CliResult {
    if scene.trim().is_empty() {
        return Ok(());
    }
    match serde_json::from_str::<Value>(scene) {
        Ok(Value::Object(_)) => Ok(()),
        Ok(_) => Err("Canvas scene is not a JSON object".into()),
        Err(_) => Err("Canvas scene is not valid JSON".into()),
    }
}

/// `parseNullableFlag`: absent is `undefined`, the word `null` is `null`.
fn nullable(parsed: &ParsedCli, key: &str) -> Option<String> {
    parsed
        .flags
        .get(key)
        .filter(|value| *value != "null")
        .map(str::to_owned)
}

/// `CanvasRecord`: the summary, the scene unless `--no-scene`, and `unreadable` when the
/// document links outside the vault.
fn record(view: &CanvasView, with_scene: bool) -> Value {
    let mut out = summary(&view.summary);
    if with_scene {
        out.insert("scene".into(), json!(view.scene));
    }
    if let Some(unreadable) = view.unreadable {
        out.insert("unreadable".into(), json!(unreadable));
    }
    Value::Object(out)
}

/// `CanvasSummary`, in its key order.
fn summary(canvas: &CanvasSummaryView) -> Map<String, Value> {
    Map::from_iter([
        ("id".to_owned(), json!(canvas.id)),
        ("title".to_owned(), json!(canvas.title)),
        ("folder".to_owned(), json!(canvas.folder)),
        ("icon".to_owned(), json!(canvas.icon)),
        ("ownerNoteId".to_owned(), json!(canvas.owner_note_id)),
        ("createdAt".to_owned(), json!(canvas.created_at)),
        ("updatedAt".to_owned(), json!(canvas.updated_at)),
    ])
}

fn not_found(id: &str) -> CliError {
    CliError(format!("Canvas not found: {id}"))
}

/// A refused folder or document in the owner's words; a busy database as [`storage_error`].
fn canvas_error(error: CanvasError) -> CliError {
    match error {
        CanvasError::Storage(error) => storage_error(error),
        error => CliError(error.to_string()),
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as i64)
}
