//! The canvas writes of the agent: `vault_add_canvas_item` through `vault_edit_canvas_elements`
//! (Electron's `tools/write-tools.ts:702-788`) over `canvas` of `tools/canvas-handles.ts:213-284`.
//!
//! The registry has validated the arguments and the write gate has approved the call. A create
//! is one call of [`CanvasService::create`], the owner `canvas_create` uses, and the app hears it
//! as it hears that command. The card and element writes go to a window over
//! [`CANVAS_WRITE_CHANNEL`] (`tools/canvas-write.ts`): only the renderer mints Excalidraw
//! elements, and the window that has the canvas open applies the write to its live editor, so
//! its next autosave keeps the write. Every call is refused while `spatialCanvas` is off.

use std::sync::Arc;
use std::time::Duration;

use memry_core::seams::secure_store::SecureStore;
use serde_json::{Map, Value, json};

use super::read_canvas::{Titles, assert_enabled, details, resolve};
use super::{arg, internal, now_ms};
use crate::agent::mcp::{RendererRpc, ToolError, ToolErrorCode, WindowReply};
use crate::canvas::service::{CanvasCreateInput, CanvasService, Written};
use crate::session::OpenVault;

/// In Electron's tool list order.
pub const TOOLS: [&str; 5] = [
    "vault_add_canvas_item",
    "vault_remove_canvas_item",
    "vault_create_canvas",
    "vault_draw_on_canvas",
    "vault_edit_canvas_elements",
];

/// `AgentMcpCanvasWriteChannel` (`packages/contracts/src/agent-mcp-channels.ts:362`).
pub const CANVAS_WRITE_CHANNEL: &str = "agent_mcp:canvas_write";

/// Electron's deadline for a canvas write (`canvas-write.ts:66`): a headless write reads,
/// converts and saves a whole scene before it answers.
pub const CANVAS_WRITE_TIMEOUT: Duration = Duration::from_millis(15_000);

/// What the canvas writes need of the app.
pub trait CanvasWriteApp: Send + Sync {
    /// The window that has `canvas_id` mounted in its editor (`getCanvasWindowId`).
    fn live_window(&self, canvas_id: &str) -> Option<String>;
    /// The app's main window (`getMainWindow`).
    fn main_window(&self) -> String;
    /// What `canvas_create` announces after the same call.
    fn canvas_created(&self, written: &Written);
}

/// A canvas write after its reads: done when it needed no window, else the request to send.
pub enum Prepared {
    Done(Value),
    Send(Value),
}

/// Checks the call and builds its window request; a create lands here.
pub fn prepare(
    tool: &str,
    args: &Value,
    open: &OpenVault,
    identity: Arc<dyn SecureStore>,
    app: &dyn CanvasWriteApp,
) -> Result<Prepared, ToolError> {
    assert_enabled(open, Arc::clone(&identity))?;
    let service = CanvasService::open(open, Arc::clone(&identity)).map_err(internal)?;
    if tool == "vault_create_canvas" {
        return create(&service, args, app).map(Prepared::Done);
    }
    // Resolved before any entity check, so an ambiguous canvas name fails before the call has
    // looked anything up (`canvas-handles.ts:261-263`).
    let asked = arg(args, "canvas_id").unwrap_or_default();
    let canvas_id = resolve(&service.list().map_err(internal)?, asked)?;
    let request = match tool {
        "vault_add_canvas_item" => {
            let items: Vec<Value> = (args["items"].as_array().map(Vec::as_slice))
                .unwrap_or_default()
                .iter()
                .map(entity_ref)
                .collect();
            let mut titles = Titles::new(open, identity);
            for item in &items {
                assert_exists(&mut titles, item)?;
            }
            json!({ "canvasId": canvas_id, "op": "add", "items": items })
        }
        "vault_remove_canvas_item" => {
            let items = [entity_ref(args)];
            json!({ "canvasId": canvas_id, "op": "remove", "items": items })
        }
        "vault_draw_on_canvas" => {
            json!({ "canvasId": canvas_id, "op": "draw", "elements": args["elements"] })
        }
        "vault_edit_canvas_elements" => {
            json!({ "canvasId": canvas_id, "op": "edit", "edits": args["edits"] })
        }
        _ => unreachable!("{tool} is not a canvas write"),
    };
    Ok(Prepared::Send(request))
}

/// `canvas.create` of the desktop bridge (`write-tools.ts:744-759`): the canvas as stored,
/// announced and queued for sync as `canvas_create` does it.
fn create(
    service: &CanvasService,
    args: &Value,
    app: &dyn CanvasWriteApp,
) -> Result<Value, ToolError> {
    let input = CanvasCreateInput {
        title: arg(args, "title").map(str::to_owned),
        ..CanvasCreateInput::default()
    };
    let written = service.create(&input, now_ms()).map_err(internal)?;
    app.canvas_created(&written);
    let mut canvas = serde_json::to_value(&written.canvas).map_err(internal)?;
    // The read stamp of the app's own editor, which Electron's canvas record does not carry.
    if let Some(canvas) = canvas.as_object_mut() {
        canvas.remove("sha256");
    }
    Ok(canvas)
}

/// A call's `entity_type`/`entity_id` pair as the channel's `CanvasEntityRef`.
fn entity_ref(item: &Value) -> Value {
    json!({
        "entityType": arg(item, "entity_type").unwrap_or_default(),
        "entityId": arg(item, "entity_id").unwrap_or_default(),
    })
}

/// `assertEntityExists`: no card for an entity that is not there, as the UI picker cannot.
fn assert_exists(titles: &mut Titles<'_>, item: &Value) -> Result<(), ToolError> {
    let entity_type = arg(item, "entityType").unwrap_or_default();
    let entity_id = arg(item, "entityId").unwrap_or_default();
    if titles.title(entity_type, entity_id)?.is_some() {
        return Ok(());
    }
    Err(ToolError::new(
        ToolErrorCode::NotFound,
        format!("{entity_type} {entity_id} not found"),
    )
    .with_details(details(
        json!({ "entityType": entity_type, "entityId": entity_id }),
    )))
}

/// `invokeCanvasWrite`: sends `request` to the window that has the canvas open, else the window
/// of the turn, else the main window, and answers the outcome of `tool`.
pub async fn send(
    rpc: &dyn RendererRpc,
    app: &dyn CanvasWriteApp,
    tool: &str,
    caller: Option<&str>,
    request: Value,
) -> Result<Value, ToolError> {
    let canvas_id = request["canvasId"].as_str().unwrap_or_default().to_owned();
    let refused = |message: String, code: Option<&Value>| {
        let mut details = Map::new();
        details.insert("canvasId".to_owned(), json!(canvas_id));
        if let Some(code) = code {
            details.insert("code".to_owned(), code.clone());
        }
        ToolError::new(ToolErrorCode::Internal, message).with_details(details)
    };
    // A stale owner (a window gone without a close report) falls through to the next one.
    let windows = [app.live_window(&canvas_id), caller.map(str::to_owned)];
    let windows = windows.into_iter().flatten().chain([app.main_window()]);
    let mut reply = WindowReply::NoWindow;
    for window in windows {
        reply = rpc
            .ask(
                &window,
                CANVAS_WRITE_CHANNEL,
                request.clone(),
                CANVAS_WRITE_TIMEOUT,
            )
            .await;
        if reply != WindowReply::NoWindow {
            break;
        }
    }
    let response = match reply {
        WindowReply::NoWindow => {
            return Err(refused(
                "Canvas writes need an open memrynote window; none is available.".to_owned(),
                None,
            ));
        }
        WindowReply::Answered(response) if response.is_object() => response,
        WindowReply::NoAnswer | WindowReply::Answered(_) => {
            tracing::warn!(scope = "AgentMcp", %canvas_id, "{tool}: the canvas write got no answer");
            return Err(refused(
                "Canvas write timed out or returned no result.".to_owned(),
                None,
            ));
        }
    };
    if response["ok"] != true {
        let error = &response["error"];
        let message = error["message"].as_str().unwrap_or_default().to_owned();
        tracing::warn!(scope = "AgentMcp", %canvas_id, "{tool}: the window refused the canvas write: {message}");
        return Err(refused(message, error.get("code")));
    }
    Ok(match tool {
        "vault_draw_on_canvas" | "vault_edit_canvas_elements" => {
            draw_outcome(&canvas_id, &response)
        }
        _ => write_outcome(&canvas_id, &response),
    })
}

/// `toCanvasWriteOutcome` (`canvas-handles.ts:140`).
fn write_outcome(canvas_id: &str, response: &Value) -> Value {
    let list = |key: &str| response[key].as_array().cloned().unwrap_or_default();
    let applied: Vec<Value> = list("applied")
        .iter()
        .map(|item| json!({ "entity_type": item["entityType"], "entity_id": item["entityId"] }))
        .collect();
    let skipped: Vec<Value> = list("skipped")
        .iter()
        .map(|skip| {
            json!({
                "entity_type": skip["ref"]["entityType"],
                "entity_id": skip["ref"]["entityId"],
                "reason": skip["reason"],
            })
        })
        .collect();
    json!({
        "canvas_id": canvas_id,
        "applied": applied,
        "skipped": skipped,
        "updated_at": response["updatedAt"],
        "too_large": response["tooLarge"],
    })
}

/// `toCanvasDrawOutcome` (`canvas-handles.ts:166`): an answer without `elements` reads as empty.
fn draw_outcome(canvas_id: &str, response: &Value) -> Value {
    let elements = &response["elements"];
    let or = |key: &str, empty: Value| match &elements[key] {
        Value::Null => empty,
        value => value.clone(),
    };
    json!({
        "canvas_id": canvas_id,
        "refs": or("refs", json!({})),
        "created_ids": or("createdIds", json!([])),
        "updated_ids": or("updatedIds", json!([])),
        "deleted_ids": or("deletedIds", json!([])),
        "missing_ids": or("missingIds", json!([])),
        "updated_at": response["updatedAt"],
        "too_large": response["tooLarge"],
    })
}
