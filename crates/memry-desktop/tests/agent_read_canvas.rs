//! `DesktopToolHost`'s canvas reads over a real opened vault (Step 28c4, #3545): Electron's
//! reply shapes, the id / qualified path / bare title resolution with its ambiguity refusal,
//! cards whose entity is gone, and the `spatialCanvas` gate.

use std::sync::Arc;

use memry_desktop::agent::tools::CANVAS_DISABLED;
use memry_desktop::canvas::service::{CanvasCreateInput, CanvasService};
use serde_json::{Map, Value, json};

use crate::agent_read_notes::{App, app};

impl App {
    fn canvas(&self, title: &str, folder: Option<&str>, elements: Value) -> String {
        let open = self.e.session.current().unwrap();
        let service = CanvasService::open(&open, Arc::clone(&self.store)).unwrap();
        let input = CanvasCreateInput {
            title: Some(title.to_owned()),
            folder: folder.map(str::to_owned),
            scene: Some(json!({ "type": "excalidraw", "elements": elements }).to_string()),
            ..CanvasCreateInput::default()
        };
        service.create(&input, 1_000).unwrap().canvas.summary.id
    }

    async fn refused_with(&self, tool: &str, args: Value) -> Value {
        let (refused, error) = self.reply(tool, args).await;
        assert!(refused, "{tool}: {error}");
        error
    }
}

fn card(id: &str, entity_type: &str, entity_id: &str) -> Value {
    json!({ "id": id, "type": "rectangle", "x": 10, "y": 20, "width": 200, "height": 80,
        "customData": { "entityType": entity_type, "entityId": entity_id } })
}

#[tokio::test(flavor = "multi_thread")]
async fn canvas_reads_answer_electrons_shapes() {
    let app = app();
    let alpha = app.id_of("Work/alpha.md");
    let solo = app.canvas(
        "Solo",
        None,
        json!([
            card("c1", "note", &alpha),
            card("c2", "note", "ghost"),
            { "id": "t1", "type": "text", "text": "  typed on it  ", "x": 5, "y": 6 },
        ]),
    );

    let listed = app.ok("vault_list_canvases", json!({})).await;
    let row = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == json!(solo))
        .unwrap_or_else(|| panic!("{listed}"));
    assert_eq!(row["path"], json!("Solo"));
    assert_eq!(row["folder"], Value::Null);
    assert_eq!(row["item_count"], json!(2), "{row}");

    let read = app.ok("vault_read_canvas", json!({ "id": "solo" })).await;
    assert_eq!(read["id"], json!(solo));
    assert_eq!(read["title"], json!("Solo"));
    assert_eq!(read["texts"], json!(["typed on it"]));
    assert_eq!(read["element_count"], json!(3));
    assert_eq!(read["texts_truncated"], json!(false));
    assert_eq!(
        read["items"],
        json!([
            { "entity_type": "note", "entity_id": alpha, "title": "alpha", "missing": false },
            { "entity_type": "note", "entity_id": "ghost", "title": null, "missing": true },
        ])
    );

    let elements = app
        .ok("vault_read_canvas_elements", json!({ "id": solo }))
        .await;
    assert_eq!(elements["canvas_id"], json!(solo));
    assert_eq!(elements["element_count"], json!(3));
    assert_eq!(elements["truncated"], json!(false));
    assert_eq!(
        elements["elements"][2],
        json!({ "id": "t1", "type": "text", "text": "  typed on it  ",
            "x": 5, "y": 6, "width": 0, "height": 0 })
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_bare_title_naming_two_canvases_is_refused_with_both() {
    let app = app();
    let work = app.canvas("Plan", Some("Work"), json!([]));
    let personal = app.canvas("Plan", Some("Personal"), json!([]));

    let error = app
        .refused_with("vault_read_canvas", json!({ "id": "Plan" }))
        .await;
    assert_eq!(error["code"], json!("VALIDATION"));
    assert_eq!(
        error["message"],
        json!("\"Plan\" names 2 canvases. Use the folder-qualified name or the id.")
    );
    let mut candidates = error["details"]["candidates"].as_array().unwrap().clone();
    candidates.sort_by_key(|candidate| candidate["path"].to_string());
    assert_eq!(
        candidates,
        [
            json!({ "id": personal, "path": "Personal/Plan" }),
            json!({ "id": work, "path": "Work/Plan" }),
        ]
    );

    let read = app
        .ok("vault_read_canvas_elements", json!({ "id": "work/plan" }))
        .await;
    assert_eq!(read["canvas_id"], json!(work));
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unknown_canvas_is_not_found_or_null() {
    let app = app();
    let error = app
        .refused_with("vault_read_canvas", json!({ "id": "nope" }))
        .await;
    assert_eq!(error["code"], json!("NOT_FOUND"));
    assert_eq!(error["message"], json!("Canvas nope not found"));
    assert_eq!(error["details"], json!({ "id": "nope" }));
    let elements = app
        .ok("vault_read_canvas_elements", json!({ "id": "nope" }))
        .await;
    assert_eq!(elements, Value::Null);
}

#[tokio::test(flavor = "multi_thread")]
async fn canvas_reads_are_refused_while_spatial_canvas_is_off() {
    let app = app();
    let id = app.canvas("Solo", None, json!([]));
    let open = app.e.session.current().unwrap();
    let mut off = Map::new();
    off.insert("spatialCanvas".to_owned(), json!(false));
    let settings = open.vault.app_settings(Arc::clone(&app.store)).unwrap();
    settings.set_group("features", off).unwrap();
    for (tool, args) in [
        ("vault_list_canvases", json!({})),
        ("vault_read_canvas", json!({ "id": id })),
        ("vault_read_canvas_elements", json!({ "id": id })),
    ] {
        let error = app.refused_with(tool, args).await;
        assert_eq!(error["code"], json!("PERMISSION_DENIED"), "{tool}");
        assert_eq!(error["message"], json!(CANVAS_DISABLED));
    }
}
