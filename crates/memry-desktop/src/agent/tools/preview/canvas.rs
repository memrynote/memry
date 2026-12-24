//! The canvas builders of `preview/build-change-preview.ts:739-797`: `createCanvas`,
//! `addCanvasItem`, `removeCanvasItem` and `canvasElementBuilder`. Each reads the canvas as
//! `vault_read_canvas` does (`canvas.read`): refused while `spatialCanvas` is off, named by id,
//! path or title, and a canvas that is gone or unreadable is named by the id the call gave.

use std::sync::Arc;

use memry_core::domain::canvas::scene_refs;
use memry_core::seams::secure_store::SecureStore;
use serde_json::{Value, json};

use super::format::{display_value, field};
use super::{
    ChangePreview, ChangePreviewField, ChangePreviewIntent as Intent, ChangePreviewItem,
    ChangePreviewItemType, PreviewKind, loss_preview, preview, text,
};
use crate::agent::mcp::ToolError;
use crate::agent::runtime::deletes_canvas_elements;
use crate::agent::tools::internal;
use crate::agent::tools::read_canvas::{assert_enabled, resolve};
use crate::canvas::service::CanvasService;
use crate::session::OpenVault;

/// The canvas writes this module previews.
pub(super) const TOOLS: [&str; 5] = [
    "vault_add_canvas_item",
    "vault_remove_canvas_item",
    "vault_create_canvas",
    "vault_draw_on_canvas",
    "vault_edit_canvas_elements",
];

/// The preview of the canvas write `tool` called with `args`.
pub(super) fn canvas_preview(
    open: &OpenVault,
    identity: Arc<dyn SecureStore>,
    tool: &str,
    args: &Value,
) -> Result<ChangePreview, ToolError> {
    if tool == "vault_create_canvas" {
        let item = ChangePreviewItem {
            item_type: ChangePreviewItemType::Canvas,
            id: None,
            title: args
                .get("title")
                .and_then(display_value)
                .unwrap_or_default(),
            context: None,
        };
        let row = field("title", None, args.get("title"));
        return Ok(fields(item, Intent::Create, [row]));
    }
    let id = text(args, "canvas_id");
    let canvas = read(open, identity, &id)?;
    let items = canvas.as_ref().map(|(_, items)| *items);
    let title = canvas.and_then(|(title, _)| title);
    let item = ChangePreviewItem {
        item_type: ChangePreviewItemType::Canvas,
        id: Some(id.clone()),
        title: title.unwrap_or(id),
        context: None,
    };
    let count = |key: &str| args[key].as_array().map_or(0, Vec::len);
    Ok(match tool {
        "vault_add_canvas_item" => {
            let before = items.unwrap_or(0);
            let row = field(
                "items",
                Some(&json!(before)),
                Some(&json!(before + count("items"))),
            );
            fields(item, Intent::Update, [row])
        }
        "vault_remove_canvas_item" => {
            let before = json!(items.unwrap_or(0));
            let after = json!(items.unwrap_or(1).saturating_sub(1));
            let removed = field("removed", None, args.get("entity_id"));
            let rows = [field("items", Some(&before), Some(&after)), removed];
            // A loss, as the write gate classifies it (Kaan, 7 Dec): the card's arrow bindings go.
            ChangePreview {
                fields: rows.into_iter().flatten().collect(),
                ..loss_preview(item, Vec::new())
            }
        }
        "vault_draw_on_canvas" => {
            let row = field("elements", None, Some(&json!(count("elements"))));
            fields(item, Intent::Update, [row])
        }
        "vault_edit_canvas_elements" => edit(item, args, count("edits")),
        _ => unreachable!("{tool} is not a canvas write"),
    })
}

/// `canvasElementBuilder('edits')`. Tauri-only (Kaan, #3545): an edit that deletes elements is
/// a loss, counted in a `deleted` row, as the write gate classifies it.
fn edit(item: ChangePreviewItem, args: &Value, edits: usize) -> ChangePreview {
    let row = field("edits", None, Some(&json!(edits)));
    if !deletes_canvas_elements(args) {
        return fields(item, Intent::Update, [row]);
    }
    let deleted = args["edits"].as_array().map_or(0, |edits| {
        edits.iter().filter(|edit| edit["delete"] == true).count()
    });
    let deleted = field("deleted", None, Some(&json!(deleted)));
    ChangePreview {
        fields: [row, deleted].into_iter().flatten().collect(),
        ..loss_preview(item, Vec::new())
    }
}

/// `canvas.read`: the canvas's title and card count, `None` when it is gone or unreadable.
fn read(
    open: &OpenVault,
    identity: Arc<dyn SecureStore>,
    asked: &str,
) -> Result<Option<(Option<String>, usize)>, ToolError> {
    assert_enabled(open, Arc::clone(&identity))?;
    let service = CanvasService::open(open, identity).map_err(internal)?;
    let id = resolve(&service.list().map_err(internal)?, asked)?;
    let canvas = service.peek(&id).map_err(internal)?;
    Ok(canvas
        .filter(|canvas| canvas.unreadable != Some(true))
        .map(|canvas| {
            let items = scene_refs::summarize(&canvas.scene).items.len();
            (canvas.summary.title, items)
        }))
}

/// `make({ kind: 'fields', ... })` with the rows that move.
fn fields<const N: usize>(
    item: ChangePreviewItem,
    intent: Intent,
    rows: [Option<ChangePreviewField>; N],
) -> ChangePreview {
    ChangePreview {
        fields: rows.into_iter().flatten().collect(),
        ..preview(PreviewKind::Fields, item, intent)
    }
}
