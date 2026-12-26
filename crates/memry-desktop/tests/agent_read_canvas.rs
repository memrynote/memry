//! `DesktopToolHost`'s canvas reads over a real opened vault (Step 28c4, #3545): Electron's
//! reply shapes, the id / qualified path / bare title resolution with its ambiguity refusal,
//! cards whose entity is gone, and the `spatialCanvas` gate.

use std::sync::Arc;

use memry_core::domain::canvas::scene_refs::MAX_SCENE_BYTES;
use memry_desktop::agent::tools::CANVAS_DISABLED;
use memry_desktop::canvas::scene_file::list_canvas_files;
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

    /// The only canvas document, its JSON changed by `edit` on disk, its sidecar kept.
    fn edit_document(&self, edit: impl FnOnce(&mut Value)) {
        let open = self.e.session.current().unwrap();
        let [relative] = list_canvas_files(&open.path).try_into().unwrap();
        let path = open.path.join(relative);
        let mut document: Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        edit(&mut document);
        std::fs::write(&path, document.to_string()).unwrap();
    }

    /// The `features` blob in `local_settings`, as stored.
    fn features_blob(&self) -> Option<String> {
        let open = self.e.session.current().unwrap();
        open.vault
            .db_handle()
            .read_blocking(|conn| {
                Ok(conn
                    .query_row(
                        "SELECT value FROM local_settings WHERE key = 'features'",
                        [],
                        |row| row.get(0),
                    )
                    .ok())
            })
            .unwrap()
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
    // Electron's text, key order included.
    assert_eq!(
        serde_json::to_string(&read["items"]).unwrap(),
        format!(
            r#"[{{"entity_type":"note","entity_id":"{alpha}","title":"alpha","missing":false}},{{"entity_type":"note","entity_id":"ghost","title":null,"missing":true}}]"#
        )
    );

    let elements = app
        .ok("vault_read_canvas_elements", json!({ "id": solo }))
        .await;
    assert_eq!(elements["canvas_id"], json!(solo));
    assert_eq!(elements["element_count"], json!(3));
    assert_eq!(elements["truncated"], json!(false));
    assert_eq!(
        serde_json::to_string(&elements["elements"][2]).unwrap(),
        r#"{"id":"t1","type":"text","x":5,"y":6,"width":0,"height":0,"text":"  typed on it  "}"#
    );
}

/// The agent reads each coordinate as Electron's `JSON.stringify` prints it.
#[tokio::test(flavor = "multi_thread")]
async fn element_numbers_read_as_json_stringify_prints_them() {
    let app = app();
    let id = app.canvas(
        "Far",
        None,
        json!([{ "id": "e", "type": "ellipse", "x": 1e-6, "y": 1.5e21,
            "width": 1_152_921_504_606_846_976.0_f64, "height": 1e20 }]),
    );
    let (refused, text) = app
        .reply_text("vault_read_canvas_elements", json!({ "id": id }))
        .await;
    assert!(!refused, "{text}");
    for field in [
        r#""x":0.000001"#,
        r#""y":1.5e+21"#,
        r#""width":1152921504606847000"#,
        r#""height":100000000000000000000"#,
    ] {
        assert!(text.contains(field), "{field} not in {text}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_id_wins_over_a_title_and_a_qualified_path_over_a_bare_title() {
    let app = app();
    let target = app.canvas("Target", None, json!([]));
    let _named_like_the_id = app.canvas(&target, None, json!([]));
    let read = app.ok("vault_read_canvas", json!({ "id": target })).await;
    assert_eq!(read["id"], json!(target));

    let root = app.canvas("Plan", None, json!([]));
    let _work = app.canvas("Plan", Some("Work"), json!([]));
    let read = app.ok("vault_read_canvas", json!({ "id": "Plan" })).await;
    assert_eq!(read["id"], json!(root), "the root canvas's path is `Plan`");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_name_matches_whatever_its_case_and_unicode_form() {
    let app = app();
    let cafe = app.canvas("Caf\u{e9}", Some("Work"), json!([]));
    let read = app
        .ok("vault_read_canvas", json!({ "id": "work/CAFE\u{301}" }))
        .await;
    assert_eq!(read["id"], json!(cafe));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_read_writes_neither_the_record_nor_the_index() {
    let app = app();
    let alpha = app.id_of("Work/alpha.md");
    let id = app.canvas("Solo", None, json!([card("c1", "note", &alpha)]));
    // An edit made on disk, which the editor's read would settle into the record and index.
    app.edit_document(|document| {
        let elements = document["elements"].as_array_mut().unwrap();
        elements.push(card("c2", "note", "ghost"));
    });
    let before = app.ok("vault_list_canvases", json!({})).await;

    let read = app.ok("vault_read_canvas", json!({ "id": id })).await;
    assert_eq!(read["items"].as_array().unwrap().len(), 2, "{read}");
    app.ok("vault_read_canvas_elements", json!({ "id": id }))
        .await;

    let after = app.ok("vault_list_canvases", json!({})).await;
    assert_eq!(after, before);
    assert_eq!(after[0]["item_count"], json!(1));
}

#[tokio::test(flavor = "multi_thread")]
async fn inline_files_past_the_scene_bound_leave_the_elements_readable() {
    let app = app();
    let alpha = app.id_of("Work/alpha.md");
    let id = app.canvas("Solo", None, json!([card("c1", "note", &alpha)]));
    app.edit_document(|document| {
        document["files"] = json!({ "f1": { "dataURL": "x".repeat(MAX_SCENE_BYTES + 1) } });
    });
    let read = app.ok("vault_read_canvas", json!({ "id": id })).await;
    assert_eq!(
        read["items"][0]["entity_id"],
        json!(alpha),
        "{}",
        read["items"]
    );
    let elements = app
        .ok("vault_read_canvas_elements", json!({ "id": id }))
        .await;
    assert_eq!(elements["element_count"], json!(1));
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_canvas_linked_out_of_the_vault_is_not_read() {
    let app = app();
    let id = app.canvas("Solo", None, json!([]));
    let open = app.e.session.current().unwrap();
    let [relative] = list_canvas_files(&open.path).try_into().unwrap();
    let path = open.path.join(relative);
    let outside = tempfile::tempdir().unwrap();
    let target = outside.path().join("elsewhere.excalidraw");
    std::fs::copy(&path, &target).unwrap();
    std::fs::remove_file(&path).unwrap();
    std::os::unix::fs::symlink(&target, &path).unwrap();

    let error = app
        .refused_with("vault_read_canvas", json!({ "id": id }))
        .await;
    assert_eq!(error["code"], json!("NOT_FOUND"));
    let elements = app
        .ok("vault_read_canvas_elements", json!({ "id": id }))
        .await;
    assert_eq!(elements, Value::Null);
}

#[tokio::test(flavor = "multi_thread")]
async fn spatial_canvas_is_on_by_default_and_a_corrupt_flag_blob_survives_the_check() {
    let app = app();
    assert_eq!(app.features_blob(), None);
    app.ok("vault_list_canvases", json!({})).await;

    let open = app.e.session.current().unwrap();
    open.vault
        .db_handle()
        .call_blocking(|conn| {
            conn.execute(
                "INSERT INTO local_settings (key, value, updated_at) VALUES ('features', '{not json', 1)",
                [],
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
    app.ok("vault_list_canvases", json!({})).await;
    assert_eq!(app.features_blob().as_deref(), Some("{not json"));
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
