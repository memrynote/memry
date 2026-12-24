//! `inbox_capture_image` through the IPC a renderer calls (Electron's `inbox:capture-image`), a
//! binary command over a real vault: a pasted or dropped file lands under
//! `attachments/inbox/<id>/` and the row names it, an image with its size, format and a
//! `thumbnail.jpg`. A refusal writes nothing and answers Electron's text.

use serde_json::{Value, json};
use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponseBody};
use tauri::test::{INVOKE_KEY, get_ipc_response};
use tauri::webview::InvokeRequest;

use crate::inbox::{Fixture, opened};
use crate::support::LOCAL_ORIGIN;
use memry_tauri::binary;

/// A 3x2 RGB PNG.
const PNG: &[u8] = b"\x89\x50\x4e\x47\x0d\x0a\x1a\x0a\x00\x00\x00\x0d\x49\x48\x44\x52\x00\x00\x00\x03\x00\x00\x00\x02\x08\x02\x00\x00\x00\x12\x16\xf1\x4d\x00\x00\x00\x10\x49\x44\x41\x54\x78\xda\x63\xf8\xcf\xc0\x00\x41\x0c\x70\x16\x00\x41\xd2\x05\xfb\x6f\xf1\x16\xc7\x00\x00\x00\x00\x49\x45\x4e\x44\xae\x42\x60\x82";
const PDF: &[u8] = b"%PDF-1.4\n%%EOF\n";

/// `inboxService.captureImage`: the file as the raw body, the rest as the metadata header.
fn capture(f: &Fixture, data: &[u8], meta: Value) -> Result<Value, Value> {
    let mut headers = tauri::http::HeaderMap::new();
    headers.insert(binary::META_HEADER, meta.to_string().parse().unwrap());
    get_ipc_response(
        &f.mocked.webview,
        InvokeRequest {
            cmd: "inbox_capture_image".into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: LOCAL_ORIGIN.parse().unwrap(),
            body: InvokeBody::Raw(data.to_vec()),
            headers,
            invoke_key: INVOKE_KEY.to_string(),
        },
    )
    .map(|body| match body {
        InvokeResponseBody::Json(json) => serde_json::from_str(&json).unwrap(),
        InvokeResponseBody::Raw(_) => panic!("inbox_capture_image answered raw bytes"),
    })
}

fn stored(f: &Fixture, item: &Value, suffix: &str) -> Vec<u8> {
    let id = item["id"].as_str().unwrap();
    let rel = item["attachmentPath"].as_str().unwrap();
    assert!(
        rel.starts_with(&format!("attachments/inbox/{id}/")) && rel.ends_with(suffix),
        "{rel}"
    );
    std::fs::read(f.mocked.vault.join(rel)).unwrap()
}

#[test]
fn a_pasted_image_lands_with_its_file_size_and_thumbnail() {
    let f = opened();
    let response = capture(
        &f,
        PNG,
        json!({
            "filename": "Screen Shot.png",
            "mimeType": "image/png",
            "tags": ["design"],
            "source": "inline"
        }),
    )
    .unwrap();

    assert_eq!(response["success"], true, "{response}");
    let item = &response["item"];
    let id = item["id"].as_str().unwrap();
    assert_eq!(item["type"], "image");
    assert_eq!(item["title"], "Screen Shot");
    assert_eq!(item["content"], Value::Null);
    assert_eq!(item["processingStatus"], "complete");
    assert_eq!(item["captureSource"], "inline");
    assert_eq!(item["tags"], json!(["design"]));
    assert_eq!(stored(&f, item, "-Screen_Shot.png"), PNG);
    let metadata = &item["metadata"];
    assert_eq!(metadata["originalFilename"], "Screen Shot.png");
    assert_eq!(metadata["fileSize"], PNG.len());
    assert_eq!(metadata["format"], "png");
    assert_eq!(metadata["width"], 3);
    assert_eq!(metadata["height"], 2);
    assert_eq!(metadata["hasExif"], false);
    let thumbnail = item["thumbnailPath"].as_str().unwrap();
    assert_eq!(thumbnail, format!("attachments/inbox/{id}/thumbnail.jpg"));
    assert!(
        std::fs::read(f.mocked.vault.join(thumbnail))
            .unwrap()
            .starts_with(b"\xff\xd8")
    );
    let heard = f.heard();
    assert_eq!(heard.len(), 1);
    assert_eq!(heard[0]["item"]["id"], id);
}

#[test]
fn a_dropped_pdf_and_an_unreadable_image_land_with_the_file_metadata() {
    let f = opened();
    let pdf = capture(
        &f,
        PDF,
        json!({ "filename": "report.pdf", "mimeType": "application/pdf" }),
    )
    .unwrap();
    let item = &pdf["item"];
    assert_eq!(item["type"], "pdf");
    assert_eq!(item["captureSource"], Value::Null);
    assert_eq!(item["thumbnailPath"], Value::Null);
    assert_eq!(stored(&f, item, "-report.pdf"), PDF);
    assert_eq!(
        item["metadata"],
        json!({ "originalFilename": "report.pdf", "fileSize": PDF.len(), "mimeType": "application/pdf" })
    );

    let broken = capture(
        &f,
        b"not a png",
        json!({ "filename": "broken.png", "mimeType": "image/png" }),
    )
    .unwrap();
    let item = &broken["item"];
    assert_eq!(item["type"], "image");
    assert_eq!(item["thumbnailPath"], Value::Null);
    assert_eq!(stored(&f, item, "-broken.png"), b"not a png");
    assert_eq!(
        item["metadata"],
        json!({ "originalFilename": "broken.png", "fileSize": 9, "mimeType": "image/png" })
    );
    assert_eq!(f.heard().len(), 2);
}

#[test]
fn a_refused_image_capture_writes_nothing_and_answers_electrons_text() {
    let f = opened();
    let unsupported = capture(
        &f,
        PNG,
        json!({ "filename": "a.bmp", "mimeType": "image/bmp" }),
    )
    .unwrap_err();
    assert_eq!(unsupported["kind"], "invalid", "{unsupported}");
    assert!(
        unsupported["message"]
            .as_str()
            .unwrap()
            .ends_with("Unsupported file type: image/bmp"),
        "{unsupported}"
    );
    for meta in [
        json!({ "filename": "", "mimeType": "image/png" }),
        json!({ "filename": "a.png", "mimeType": "image/png", "source": "elsewhere" }),
        json!({ "filename": "a.png", "mimeType": "image/png", "tags": ["x".repeat(51)] }),
    ] {
        let error = capture(&f, PNG, meta.clone()).unwrap_err();
        assert_eq!(error["kind"], "invalid", "{meta}: {error}");
    }

    let empty = capture(
        &f,
        &[],
        json!({ "filename": "a.png", "mimeType": "image/png" }),
    )
    .unwrap();
    assert_eq!(
        empty,
        json!({ "success": false, "item": null, "error": "Empty file data" })
    );
    let oversize = vec![0u8; 51 * 1024 * 1024];
    let too_large = capture(
        &f,
        &oversize,
        json!({ "filename": "big.png", "mimeType": "image/png" }),
    )
    .unwrap();
    assert_eq!(
        too_large,
        json!({
            "success": false,
            "item": null,
            "error": "File too large: 51MB exceeds limit of 50MB"
        })
    );
    assert!(!f.mocked.vault.join("attachments/inbox").exists());
    assert!(f.heard().is_empty());
    assert_eq!(f.list(json!({}))["total"], 0);
}

/// The type and size are checked on the borrowed body before it is copied, so an oversized
/// paste is refused before the vault is even asked for.
#[test]
fn with_no_vault_an_oversized_file_is_refused_with_the_size_text() {
    let f = opened();
    f.mocked.session().close();
    let oversize = vec![0u8; 51 * 1024 * 1024];
    let too_large = capture(
        &f,
        &oversize,
        json!({ "filename": "big.png", "mimeType": "image/png" }),
    )
    .unwrap();
    assert_eq!(
        too_large,
        json!({
            "success": false,
            "item": null,
            "error": "File too large: 51MB exceeds limit of 50MB"
        })
    );
    assert!(!f.mocked.vault.join("attachments/inbox").exists());
}
