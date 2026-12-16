//! The note export on a mock app over a real vault, vault tier and note index (#3551 stage B):
//! the headless `export_html_to` (in process only) writes a file that keeps its image after it
//! moves (Electron's `note-export-images.e2e.ts`), the schema's defaults, and a missing note or
//! a failed write resolving with its `code`, as Electron's handler resolves them, and a custom
//! icon read with no device key. The command itself takes no path: a call carrying `outputPath`
//! is rejected and writes nothing. Its save dialog needs a native dialog; the e2e build's dialog
//! queue drives it.

use std::fs;
use std::path::Path;

use crate::support::Mocked;
use memry_core::seams::secure_store::SecureStoreKey;
use memry_tauri::commands::export::{ExportNoteInput, export_html_to};
use serde_json::{Value, json};
use tauri::Manager;
use tauri_specta::collect_commands;

/// A 1x1 PNG.
const PNG: &[u8] = &[
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0,
    0x1f, 0x00, 0x05, 0x00, 0x01, 0xff, 0x89, 0x99, 0x3d, 0x1d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
    0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
];

const PNG_BASE64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

const NOTE: &str = "---\ntags: [trip]\nEnergy: Очень хорошо\nMood: Calm\nSource: https://example.org/trip\nDue: 2026-03-15T00:00:00.000Z\n---\n```text\n{>>\n```\n\nBefore the {==photo==}{>>id=a;attachments=%5B%7B%22id%22%3A%22a1%22%2C%22name%22%3A%22ticket.png%22%2C%22path%22%3A%22attachments%2Fsecret.png%22%2C%22size%22%3A12%2C%22type%22%3A%22image%22%7D%5D | private <aside> here<<}.\n\n`{>>literal<<}`\n\n<!-- {>>hidden review<<} -->\n\n{==Example==}{>>Example:\n```text\n{>>\nPRIVATE-TEST\n```<<}\n\nNext {>>Second:\n```text\nSECOND\n```<<}\n\nThird {>>LAST-PRIVATE<<}\n\n![dot](../attachments/dot.png)\n\n- [ ] Pack {task:t1}\n";

struct Fixture {
    mocked: Mocked,
    id: String,
    out: tempfile::TempDir,
}

fn opened() -> Fixture {
    let commands = tauri_specta::Builder::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::export::notes_export_html::<tauri::test::MockRuntime>,
            memry_tauri::commands::journal::journal_create_entry::<tauri::test::MockRuntime>,
            memry_tauri::commands::notes::notes_create::<tauri::test::MockRuntime>,
        ]);
    let mocked = Mocked::open(&[("Trips/Lisbon.md", NOTE)], commands);
    fs::create_dir_all(mocked.vault.join("attachments")).unwrap();
    fs::write(mocked.vault.join("attachments/dot.png"), PNG).unwrap();
    let id = mocked
        .session()
        .current()
        .unwrap()
        .vault
        .note_files()
        .by_path("Trips/Lisbon.md")
        .unwrap()
        .expect("a row for Trips/Lisbon.md")
        .note_id;
    Fixture {
        mocked,
        id,
        out: tempfile::tempdir().unwrap(),
    }
}

impl Fixture {
    /// The headless export of `input` to `target`, as the result a webview would see.
    fn export(&self, input: Value, target: &Path) -> Value {
        let input: ExportNoteInput = serde_json::from_value(input).unwrap();
        let app = self.mocked.webview.app_handle();
        serde_json::to_value(export_html_to(app, input, target)).unwrap()
    }
}

#[test]
fn journal_export_shows_coloured_values_but_not_the_day_key() {
    let f = opened();
    fs::write(f.mocked.vault.join(".memry/properties.md"),
        "---\nproperties:\n  Mood:\n    type: select\n    options:\n      - value: Calm\n        color: emerald\n---\n").unwrap();
    let day = f
        .mocked
        .invoke(
            "journal_create_entry",
            json!({"input":{
                "date":"2025-03-10","content":"Rain all day.","properties":{"Mood":"Calm"}
            }}),
        )
        .unwrap();
    let target = f.out.path().join("day.html");
    let result = f.export(
        json!({"noteId":day["id"],"includeProperties":true}),
        &target,
    );
    assert_eq!(result["success"], true, "{result}");
    let html = fs::read_to_string(target).unwrap();
    assert!(html.contains("Rain all day."));
    assert!(html.contains("Calm") && html.contains("#50B888"));
    assert!(!html.contains(">date</dt>"));
}

#[test]
fn properties_and_private_comments_are_independent_of_metadata() {
    let f = opened();
    for (properties, comments) in [(false, false), (true, false), (false, true), (true, true)] {
        let target = f.out.path().join(format!("{properties}-{comments}.html"));
        let result = f.export(
            json!({"noteId": f.id, "includeMetadata": false,
            "includeProperties":properties, "includeComments":comments}),
            &target,
        );
        assert_eq!(result["success"], true, "{result}");
        let html = fs::read_to_string(target).unwrap();
        assert!(html.contains("{&gt;&gt;\n</code>"));
        assert!(html.contains("Before the photo."));
        assert!(!html.contains("#trip"));
        assert!(html.contains("<code>{&gt;&gt;literal&lt;&lt;}</code>"));
        assert!(!html.contains("hidden review"));
        assert_eq!(html.contains("PRIVATE-TEST"), comments);
        assert_eq!(html.contains("SECOND"), comments);
        assert_eq!(html.contains("LAST-PRIVATE"), comments);
        assert!(!html.contains("secret.png"));
        assert_eq!(html.contains("ticket.png"), comments);
        assert_eq!(
            html.contains("href=\"https://example.org/trip\""),
            properties
        );
        assert_eq!(html.contains("March 15, 2026"), properties);
        assert_eq!(html.contains("Очень хорошо"), properties);
        assert_eq!(html.contains("private"), comments);
        if properties {
            assert!(html.find("Energy").unwrap() < html.find("Mood").unwrap());
        }
        if comments {
            assert!(html.contains("private &lt;aside&gt; here"));
        }
    }
}

#[test]
fn the_exported_file_carries_its_image_after_it_moves() {
    let f = opened();
    let target = f.out.path().join("Lisbon.html");

    let result = f.export(
        json!({
            "noteId": f.id,
        }),
        &target,
    );

    assert_eq!(
        result,
        json!({ "success": true, "path": target.to_string_lossy() })
    );
    let moved = f.out.path().join("elsewhere.html");
    fs::rename(&target, &moved).unwrap();
    let html = fs::read_to_string(&moved).unwrap();
    assert!(html.contains("<title>Lisbon</title>"), "{html}");
    assert!(html.contains("src=\"data:image/png;base64,"), "{html}");
    assert!(!html.contains("../attachments/dot.png"), "{html}");
    // `includeMetadata` defaults on, `includeTaskMarkers` off.
    assert!(html.contains("<div class=\"note-tags\">"), "{html}");
    assert!(!html.contains("{task:t1}"), "{html}");
}

#[test]
fn the_switches_reach_the_document() {
    let f = opened();
    let target = f.out.path().join("bare.html");

    let result = f.export(
        json!({
            "noteId": f.id,
            "includeMetadata": false,
            "includeTaskMarkers": true,
            "pageSize": "Letter",
        }),
        &target,
    );

    assert_eq!(result["success"], json!(true));
    let html = fs::read_to_string(&target).unwrap();
    assert!(!html.contains("<div class=\"note-tags\">"), "{html}");
    assert!(html.contains("{task:t1}"), "{html}");
}

#[test]
fn a_custom_icon_exports_with_no_device_key() {
    let f = opened();
    let icon = f
        .mocked
        .session()
        .current()
        .unwrap()
        .vault
        .custom_icons(f.mocked.store.clone())
        .unwrap()
        .create("dot", "png", PNG_BASE64, 1)
        .unwrap();
    let note = f
        .mocked
        .invoke(
            "notes_create",
            json!({ "input": { "title": "Iconic", "emoji": format!("custom:{icon}") } }),
        )
        .unwrap();
    f.mocked
        .store
        .delete(SecureStoreKey::DeviceSigningKey)
        .unwrap();
    let target = f.out.path().join("Iconic.html");

    let result = f.export(
        json!({
            "noteId": note["id"],
        }),
        &target,
    );

    assert_eq!(
        result,
        json!({ "success": true, "path": target.to_string_lossy() })
    );
    let html = fs::read_to_string(&target).unwrap();
    assert!(
        html.contains(&format!(
            "<img class=\"note-emoji\" src=\"data:image/png;base64,{PNG_BASE64}\""
        )),
        "{html}"
    );
}

/// Raw HTML the editor shows as text is exported as that text, and a tag it handles loses its
/// handler and script address (#6160, main's `maskRawHtmlForExport`). The body is the one
/// Electron's `markdownToHtml` writes for the same note.
#[test]
fn raw_html_in_a_note_is_exported_as_text() {
    let f = opened();
    let note = f
        .mocked
        .invoke(
            "notes_create",
            json!({ "input": { "title": "Pasted", "content": "Pasted: <img src=x onerror=alert(1)> and <script>alert(2)</script>\n\n<iframe src=\"https://evil.example\"></iframe>\n\n[x](javascript:alert(3)) <kbd>k</kbd>" } }),
        )
        .unwrap();
    let target = f.out.path().join("Pasted.html");

    let result = f.export(json!({ "noteId": note["id"] }), &target);

    assert_eq!(result["success"], json!(true), "{result}");
    let html = fs::read_to_string(&target).unwrap();
    assert!(
        html.contains(
            "<p>Pasted: <img src=\"x\"> and &lt;script&gt;alert(2)&lt;/script&gt;</p>\n<p>&lt;iframe src=&quot;https://evil.example&quot;&gt;&lt;/iframe&gt;</p>\n<p><a>x</a> &lt;kbd&gt;k&lt;/kbd&gt;</p>\n"
        ),
        "{html}"
    );
}

#[test]
fn a_missing_note_resolves_not_found_and_writes_nothing() {
    let f = opened();
    let target = f.out.path().join("none.html");

    let result = f.export(
        json!({
            "noteId": "no-such-note",
        }),
        &target,
    );

    assert_eq!(
        result,
        json!({ "success": false, "code": "not_found", "error": "Note not found" })
    );
    assert!(!target.exists());
}

#[test]
fn a_failed_write_resolves_failed_with_the_reason() {
    let f = opened();
    let target = f.out.path().join("missing-dir/Lisbon.html");

    let result = f.export(
        json!({
            "noteId": f.id,
        }),
        &target,
    );

    assert_eq!(result["success"], json!(false));
    assert_eq!(result["code"], json!("failed"));
    assert!(!result["error"].as_str().unwrap().is_empty(), "{result}");
    assert!(result.get("path").is_none(), "{result}");
}

#[test]
fn a_call_carrying_an_output_path_is_rejected_and_writes_nothing() {
    let f = opened();
    let target = f.out.path().join("planted.html");

    let answer = f.mocked.invoke(
        "notes_export_html",
        json!({ "input": { "noteId": f.id, "outputPath": target.to_string_lossy() } }),
    );

    assert!(answer.is_err(), "{answer:?}");
    assert!(!target.exists());
}
