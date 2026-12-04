//! The `editor` group reads as Electron's `GET_EDITOR_SETTINGS` answers it: a legacy width
//! (`narrow`/`medium`/`wide`, written by older builds and carried in by the Electron import)
//! reads as `normal`, an unknown PDF display mode as `embed`, and the stored values stay.

use serde_json::json;

use crate::settings_service::{patch, world};

#[test]
fn editor_reads_coerce_legacy_width_and_pdf_mode_and_keep_full_and_link() {
    let w = world();
    let vault = w.open("v1");
    let read = |w: &crate::settings_service::World| {
        let value = w
            .service
            .read_group(Some(&vault), "editor")
            .expect("read")
            .value;
        (value["width"].clone(), value["pdfDisplayMode"].clone())
    };

    w.service
        .write_group(
            Some(&vault),
            "editor",
            patch(json!({"width": "wide", "pdfDisplayMode": "x"})),
        )
        .expect("write legacy values");
    assert_eq!(read(&w), (json!("normal"), json!("embed")));
    assert_eq!(
        (
            w.service.get_path(&vault, "editor.width").expect("width"),
            w.service
                .get_path(&vault, "editor.pdfDisplayMode")
                .expect("pdf mode"),
        ),
        (Some(json!("wide")), Some(json!("x"))),
        "the stored values are left as written"
    );

    w.service
        .write_group(
            Some(&vault),
            "editor",
            patch(json!({"width": "full", "pdfDisplayMode": "link"})),
        )
        .expect("write current values");
    assert_eq!(read(&w), (json!("full"), json!("link")));

    w.service
        .write_group(Some(&vault), "editor", patch(json!({"width": "narrow"})))
        .expect("write");
    assert_eq!(read(&w), (json!("normal"), json!("link")));
}
