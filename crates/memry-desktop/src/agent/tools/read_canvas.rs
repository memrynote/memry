//! The canvas read tools: `canvas.list`, `canvas.read` and `canvas.readElements` of Electron's
//! `tools/canvas-handles.ts`, each behind the `spatialCanvas` gate of `tools/canvas-flag.ts`.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use memry_core::api::calendar::VaultCalendar;
use memry_core::domain::canvas::edges;
use memry_core::domain::canvas::folder_paths::{canvas_path_key, normalize_stored_folder};
use memry_core::domain::canvas::scene_refs::{self, CanvasEntityRef};
use memry_core::seams::secure_store::SecureStore;
use serde::Serialize;
use serde_json::{Map, Value, json};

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
        .peek(&id)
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
            let summary = scene_refs::summarize(&canvas.scene);
            let mut titles = Titles::new(open, identity);
            let items = titles.items(&summary.items)?;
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
            let scene = scene_refs::read_elements(&canvas.scene);
            Ok(json!({
                "canvas_id": canvas.summary.id,
                "elements": serde_json::to_value(&scene.elements).map_err(internal)?,
                "element_count": scene.element_count,
                "truncated": scene.truncated,
            }))
        }
        _ => unreachable!("{tool} is not a canvas read tool"),
    }
}

/// `assertSpatialCanvasEnabled`: the `features` group's `spatialCanvas`, on by default and
/// read without a write, so a corrupt blob stays (`getFeaturesSettings`). A stored value is
/// tested as JS tests it: `null`, `0` and `""` are off too.
pub(super) fn assert_enabled(
    open: &OpenVault,
    identity: Arc<dyn SecureStore>,
) -> Result<(), ToolError> {
    let features = open
        .vault
        .app_settings(identity)
        .map_err(internal)?
        .peek_group("features")
        .map_err(internal)?;
    let enabled = match features.get("spatialCanvas") {
        None => true,
        Some(Value::Null) => false,
        Some(Value::Bool(on)) => *on,
        Some(Value::Number(number)) => number.as_f64().is_some_and(|n| n != 0.0),
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Array(_) | Value::Object(_)) => true,
    };
    match enabled {
        true => Ok(()),
        false => Err(ToolError::new(
            ToolErrorCode::PermissionDenied,
            CANVAS_DISABLED,
        )),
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
pub(super) fn resolve(canvases: &[CanvasSummaryView], asked: &str) -> Result<String, ToolError> {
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

pub(super) fn details(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

/// The cards' titles for one read, each service opened once, on the first card that needs it.
pub(super) struct Titles<'a> {
    open: &'a OpenVault,
    identity: Arc<dyn SecureStore>,
    tasks: Option<TasksService>,
    calendar: Option<Arc<VaultCalendar>>,
}

impl<'a> Titles<'a> {
    pub(super) fn new(open: &'a OpenVault, identity: Arc<dyn SecureStore>) -> Self {
        Self {
            open,
            identity,
            tasks: None,
            calendar: None,
        }
    }

    /// Batch-resolves every card's entity title grouped by `entity_type` (1 query per present
    /// kind), preserving exact `cards` order and `resolveCanvasItem` key order.
    fn items(&mut self, cards: &[CanvasEntityRef]) -> Result<Vec<Value>, ToolError> {
        if cards.is_empty() {
            return Ok(Vec::new());
        }
        let mut note_ids = Vec::new();
        let mut file_ids = Vec::new();
        let mut task_ids = Vec::new();
        let mut project_ids = Vec::new();
        let mut event_ids = Vec::new();
        let mut seen: HashSet<(&str, &str)> = HashSet::with_capacity(cards.len());
        for card in cards {
            let kind = card.entity_type.as_str();
            let id = card.entity_id.as_str();
            if !seen.insert((kind, id)) {
                continue;
            }
            match kind {
                "note" => note_ids.push(card.entity_id.clone()),
                "file" => file_ids.push(card.entity_id.clone()),
                "task" => task_ids.push(card.entity_id.clone()),
                "project" => project_ids.push(card.entity_id.clone()),
                "calendar_event" => event_ids.push(card.entity_id.clone()),
                _ => unreachable!("{kind} is not a canvas entity type"),
            }
        }
        let resolved_notes =
            read::titles_and_file_titles(self.open, &note_ids, &file_ids).map_err(internal)?;
        let (note_titles, file_titles) = (resolved_notes.notes, resolved_notes.files);
        let task_titles: HashMap<String, String> = if task_ids.is_empty() {
            HashMap::new()
        } else {
            self.tasks()?.task_titles(&task_ids).map_err(internal)?
        };
        let project_titles: HashMap<String, String> = if project_ids.is_empty() {
            HashMap::new()
        } else {
            self.tasks()?
                .project_names(&project_ids)
                .map_err(internal)?
        };
        let event_titles: HashMap<String, String> = if event_ids.is_empty() {
            HashMap::new()
        } else {
            self.calendar()?
                .event_titles(&event_ids)
                .map_err(internal)?
        };
        Ok(cards
            .iter()
            .map(|card| {
                let title = match card.entity_type.as_str() {
                    "note" => note_titles.get(&card.entity_id),
                    "file" => file_titles.get(&card.entity_id),
                    "task" => task_titles.get(&card.entity_id),
                    "project" => project_titles.get(&card.entity_id),
                    "calendar_event" => event_titles.get(&card.entity_id),
                    other => unreachable!("{other} is not a canvas entity type"),
                };
                json!({
                    "entity_type": card.entity_type,
                    "entity_id": card.entity_id,
                    "title": title,
                    "missing": title.is_none(),
                })
            })
            .collect())
    }

    /// `resolveCanvasItemTitle`.
    pub(super) fn title(
        &mut self,
        entity_type: &str,
        id: &str,
    ) -> Result<Option<String>, ToolError> {
        let field = |view: Option<Value>, key: &str| {
            view.and_then(|view| view.get(key).and_then(Value::as_str).map(str::to_owned))
        };
        Ok(match entity_type {
            "note" => read::title(self.open, id).map_err(internal)?,
            "file" => read::get_file(self.open, id)
                .map_err(internal)?
                .map(|file| file.title),
            "task" => field(to_value(self.tasks()?.get(id).map_err(internal)?)?, "title"),
            "project" => field(
                to_value(self.tasks()?.project(id).map_err(internal)?)?,
                "name",
            ),
            "calendar_event" => self
                .calendar()?
                .event(id.to_owned())
                .map_err(internal)?
                .map(|event| event.title),
            _ => unreachable!("{entity_type} is not a canvas entity type"),
        })
    }

    fn tasks(&mut self) -> Result<&TasksService, ToolError> {
        let tasks = match self.tasks.take() {
            Some(tasks) => tasks,
            None => TasksService::open(self.open, Arc::clone(&self.identity)).map_err(internal)?,
        };
        Ok(self.tasks.insert(tasks))
    }

    fn calendar(&mut self) -> Result<&VaultCalendar, ToolError> {
        let calendar = match self.calendar.take() {
            Some(calendar) => calendar,
            None => (self.open.vault)
                .calendar(Arc::clone(&self.identity))
                .map_err(internal)?,
        };
        Ok(self.calendar.insert(calendar))
    }
}

fn to_value(view: Option<impl Serialize>) -> Result<Option<Value>, ToolError> {
    view.map(serde_json::to_value).transpose().map_err(internal)
}
