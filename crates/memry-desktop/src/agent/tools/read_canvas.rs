//! The canvas read tools: `canvas.list`, `canvas.read` and `canvas.readElements` of Electron's
//! `tools/canvas-handles.ts`, each behind the `spatialCanvas` gate of `tools/canvas-flag.ts`.

use std::sync::Arc;

use memry_core::domain::canvas::edges;
use memry_core::domain::canvas::folder_paths::{canvas_path_key, normalize_stored_folder};
use memry_core::seams::secure_store::SecureStore;
use serde::Serialize;
use serde_json::{Map, Value, json};

use super::canvas_scene::{self, EntityRef};
use super::{arg, internal};
use crate::agent::mcp::{ToolError, ToolErrorCode};
use crate::canvas::service::{CanvasService, CanvasSummaryView};
use crate::notes::read;
use crate::session::OpenVault;
use crate::tasks::service::TasksService;

pub const TOOLS: [&str; 3] = [
    "vault_list_canvases",
    "vault_read_canvas",
    "vault_read_canvas_elements",
];

/// `assertSpatialCanvasEnabled`'s refusal.
pub const CANVAS_DISABLED: &str = "Spatial Canvas is disabled — enable it in Settings → Features.";

pub fn call(
    tool: &str,
    args: &Value,
    open: &OpenVault,
    identity: Arc<dyn SecureStore>,
) -> Result<Value, ToolError> {
    assert_enabled(open, Arc::clone(&identity))?;
    let service = CanvasService::open(open, Arc::clone(&identity)).map_err(internal)?;
    if tool == "vault_list_canvases" {
        return list(open, &service);
    }
    let asked = arg(args, "id").unwrap_or_default();
    let id = resolve(&service.list().map_err(internal)?, asked)?;
    let canvas = service
        .get(&id)
        .map_err(internal)?
        .filter(|canvas| canvas.unreadable != Some(true));
    match (tool, canvas) {
        ("vault_read_canvas", None) => Err(ToolError::new(
            ToolErrorCode::NotFound,
            format!("Canvas {asked} not found"),
        )
        .with_details(details(json!({ "id": asked })))),
        ("vault_read_canvas_elements", None) => Ok(Value::Null),
        ("vault_read_canvas", Some(canvas)) => {
            let summary = canvas_scene::summarize(&canvas.scene);
            let items = summary
                .items
                .iter()
                .map(|item| resolve_item(open, Arc::clone(&identity), item))
                .collect::<Result<Vec<_>, _>>()?;
            Ok(json!({
                "id": canvas.summary.id,
                "title": canvas.summary.title,
                "created_at": canvas.summary.created_at,
                "updated_at": canvas.summary.updated_at,
                "items": items,
                "texts": summary.texts,
                "element_count": summary.element_count,
                "texts_truncated": summary.texts_truncated,
            }))
        }
        ("vault_read_canvas_elements", Some(canvas)) => {
            let scene = canvas_scene::read_elements(&canvas.scene);
            Ok(json!({
                "canvas_id": canvas.summary.id,
                "elements": scene.elements,
                "element_count": scene.element_count,
                "truncated": scene.truncated,
            }))
        }
        _ => unreachable!("{tool} is not a canvas read tool"),
    }
}

/// `assertSpatialCanvasEnabled`: the `features` group's `spatialCanvas`, on by default.
fn assert_enabled(open: &OpenVault, identity: Arc<dyn SecureStore>) -> Result<(), ToolError> {
    let features = open
        .vault
        .app_settings(identity)
        .map_err(internal)?
        .get_group("features")
        .map_err(internal)?;
    match features.value.get("spatialCanvas").and_then(Value::as_bool) {
        Some(false) => Err(ToolError::new(
            ToolErrorCode::PermissionDenied,
            CANVAS_DISABLED,
        )),
        _ => Ok(()),
    }
}

/// `qualifiedCanvasPath`: `Work/Plan` in a folder, `Plan` at the root, `None` untitled.
fn qualified(canvas: &CanvasSummaryView) -> Option<String> {
    let title = canvas.title.as_deref()?;
    Some(match normalize_stored_folder(canvas.folder.as_deref()) {
        Some(folder) => format!("{folder}/{title}"),
        None => title.to_owned(),
    })
}

fn list(open: &OpenVault, service: &CanvasService) -> Result<Value, ToolError> {
    let counts = open
        .search
        .index_handle()
        .read_blocking(edges::item_counts)
        .map_err(internal)?;
    let canvases = service.list().map_err(internal)?;
    let listed = canvases
        .iter()
        .map(|canvas| {
            json!({
                "id": canvas.id,
                "title": canvas.title,
                "folder": canvas.folder,
                "path": qualified(canvas),
                "updated_at": canvas.updated_at,
                "item_count": counts.get(&canvas.id).copied().unwrap_or(0),
            })
        })
        .collect();
    Ok(Value::Array(listed))
}

/// `resolveCanvasId`: an id, then a folder-qualified path, then a bare title, compared by
/// `canvasPathKey`. A bare title naming several canvases is refused with the candidates; an
/// unmatched ref comes back as given, so it fails as an unknown id.
fn resolve(canvases: &[CanvasSummaryView], asked: &str) -> Result<String, ToolError> {
    if canvases.iter().any(|canvas| canvas.id == asked) {
        return Ok(asked.to_owned());
    }
    let key = canvas_path_key(asked);
    let qualified_matches: Vec<&CanvasSummaryView> = canvases
        .iter()
        .filter(|canvas| qualified(canvas).is_some_and(|path| canvas_path_key(&path) == key))
        .collect();
    let matches = if qualified_matches.is_empty() {
        canvases
            .iter()
            .filter(|canvas| {
                (canvas.title.as_deref()).is_some_and(|title| canvas_path_key(title) == key)
            })
            .collect()
    } else {
        qualified_matches
    };
    match matches.as_slice() {
        [] => Ok(asked.to_owned()),
        [only] => Ok(only.id.clone()),
        several => {
            let candidates: Vec<Value> = several
                .iter()
                .map(|canvas| json!({ "id": canvas.id, "path": qualified(canvas) }))
                .collect();
            Err(ToolError::new(
                ToolErrorCode::Validation,
                format!(
                    "\"{asked}\" names {} canvases. Use the folder-qualified name or the id.",
                    several.len()
                ),
            )
            .with_details(details(
                json!({ "canvas": asked, "candidates": candidates }),
            )))
        }
    }
}

fn details(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

/// `resolveCanvasItem`: the card's entity with its title, `missing` when it no longer exists.
fn resolve_item(
    open: &OpenVault,
    identity: Arc<dyn SecureStore>,
    (entity_type, entity_id): &EntityRef,
) -> Result<Value, ToolError> {
    let title = item_title(open, identity, entity_type, entity_id)?;
    Ok(json!({
        "entity_type": entity_type,
        "entity_id": entity_id,
        "missing": title.is_none(),
        "title": title,
    }))
}

/// `resolveCanvasItemTitle`.
fn item_title(
    open: &OpenVault,
    identity: Arc<dyn SecureStore>,
    entity_type: &str,
    id: &str,
) -> Result<Option<String>, ToolError> {
    let field = |view: Option<Value>, key: &str| {
        view.and_then(|view| view.get(key).and_then(Value::as_str).map(str::to_owned))
    };
    Ok(match entity_type {
        "note" => read::get(open, id, None)
            .map_err(internal)?
            .map(|note| note.title),
        "file" => read::get_file(open, id)
            .map_err(internal)?
            .map(|file| file.title),
        "task" | "project" => {
            let service = TasksService::open(open, identity).map_err(internal)?;
            if entity_type == "task" {
                field(to_value(service.get(id).map_err(internal)?)?, "title")
            } else {
                field(to_value(service.project(id).map_err(internal)?)?, "name")
            }
        }
        "calendar_event" => {
            let calendar = open.vault.calendar(identity).map_err(internal)?;
            calendar
                .event(id.to_owned())
                .map_err(internal)?
                .map(|event| event.title)
        }
        _ => unreachable!("{entity_type} is not a canvas entity type"),
    })
}

fn to_value(view: Option<impl Serialize>) -> Result<Option<Value>, ToolError> {
    view.map(serde_json::to_value).transpose().map_err(internal)
}
