//! Adverse-condition and differential equivalence tests for the streaming Evernote `.enex`
//! importer, streaming Roam JSON importer, and single-pass `/capture` deserializer.

use std::fs;
use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use md5::{Digest as _, Md5};
use memry_desktop::import::enex::{ResourcePayload, parse_enex, stream_enex_file};
use memry_desktop::import::evernote::{EvernoteImporter, MAX_ENEX_BYTES};
use memry_desktop::import::roam::{MAX_MAPPED_BYTES, RoamImporter, map_pages};
use memry_desktop::import::{ImportContext, ImportInput, Importer};
use memry_desktop::services::capture::schema;
use memry_desktop::web::extract::utils::json as js_json;
use memry_test_kit::on_small_stack;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::capture_support::{CHROME, article, env, req, runtime};
use crate::import_support::{RecordingSink, Timeline};
use crate::importer_untrusted::{CancelOnSave, run};

#[test]
fn enex_handles_malformed_truncated_entities_cdata_and_whitespace_in_base64() {
    let dir = tempfile::tempdir().unwrap();

    // Whitespace + entities + CDATA inside <resource><data>, plus whitespace-around-CDATA.
    let png = b"\x89PNG\r\n\x1a\nhello-enex-bytes";
    let png_md5 = hex::encode(Md5::digest(png));
    let png_b64 = BASE64.encode(png);
    let pdf = b"%PDF-1.4 cdata resource";
    let pdf_md5 = hex::encode(Md5::digest(pdf));
    let pdf_b64 = BASE64.encode(pdf);

    let rich = dir.path().join("rich.enex");
    fs::write(
        &rich,
        format!(
            concat!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?><en-export>",
                "<note><title>A &amp; B &#233; &lt;C&gt;</title>",
                "<content><![CDATA[<en-note>",
                "<en-media hash=\"{png_md5}\" type=\"image/png\"/>",
                "<en-media hash=\"{pdf_md5}\" type=\"application/pdf\"/>",
                "</en-note>]]></content>",
                "<resource><data encoding=\"base64\">\n  {} &amp; {}\t\r\n</data>",
                "<mime>image/png</mime><resource-attributes><file-name>pic.png</file-name></resource-attributes></resource>",
                "<resource><data>\n  <![CDATA[{}]]>\n</data><mime>application/pdf</mime></resource>",
                "</note></en-export>"
            ),
            &png_b64[..4],
            &png_b64[4..],
            pdf_b64,
            png_md5 = png_md5,
            pdf_md5 = pdf_md5
        ),
    )
    .unwrap();

    let (summary, calls) = run(&EvernoteImporter, &[&rich]);
    assert_eq!(summary.imported, 1);
    assert_eq!(summary.attachments, 2);
    assert!(summary.failed.is_empty());
    let created = calls.iter().find(|c| c["op"] == "createNote").unwrap();
    assert_eq!(created["title"], "A & B &#233; <C>");
    assert!(
        created["content"]
            .as_str()
            .unwrap()
            .contains("![pic.png](attachments/note-1/pic.png)")
    );
    assert!(
        created["content"]
            .as_str()
            .unwrap()
            .contains(&format!("{}.pdf", &pdf_md5[..8]))
    );

    // Truncated / malformed XML does not panic and leaves no failure crash.
    let truncated = dir.path().join("truncated.enex");
    fs::write(
        &truncated,
        "<en-export><note><title>Half</title><content><![CDATA[<en-note><p>ok</p></en-note>]]></content><resource><data>aGVs",
    )
    .unwrap();
    let (summary, calls) = run(&EvernoteImporter, &[&truncated]);
    assert_eq!(summary.imported, 1);
    assert!(summary.failed.is_empty());
    assert_eq!(
        calls.iter().find(|c| c["op"] == "createNote").unwrap()["title"],
        "Half"
    );
}

#[test]
fn enex_spilled_temp_files_are_cleaned_up_on_drop_and_cancel() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("spilled.enex");
    // 128 KiB raw (> 64 KiB inline threshold -> spills to NamedTempFile).
    let raw = vec![0x42u8; 128 * 1024];
    let md5 = hex::encode(Md5::digest(&raw));
    let b64 = BASE64.encode(&raw);
    fs::write(
        &path,
        format!(
            "<en-export>\
             <note><title>First</title><content><![CDATA[<en-note><en-media hash=\"{md5}\" type=\"image/png\"/></en-note>]]></content>\
             <resource><data encoding=\"base64\">{b64}</data><mime>image/png</mime></resource></note>\
             <note><title>Second</title><content><![CDATA[<en-note><en-media hash=\"{md5}\" type=\"image/png\"/></en-note>]]></content>\
             <resource><data encoding=\"base64\">{b64}</data><mime>image/png</mime></resource></note>\
             </en-export>"
        ),
    )
    .unwrap();

    // Capture the temp file path while streaming, then verify it is removed once the note drops.
    let mut observed_paths = Vec::new();
    stream_enex_file(&path, MAX_ENEX_BYTES, &CancellationToken::new(), |note| {
        for res in &note.resources {
            if let ResourcePayload::TempFile { file, len } = &res.payload {
                assert_eq!(*len, raw.len());
                assert!(file.path().exists());
                observed_paths.push(file.path().to_path_buf());
            }
        }
        Ok(())
    })
    .unwrap();
    assert_eq!(observed_paths.len(), 2);
    for p in &observed_paths {
        assert!(!p.exists(), "temp file leaked: {}", p.display());
    }

    // Cancel during first attachment save: second note is not imported and no error is returned.
    let cancel = CancellationToken::new();
    let timeline = Timeline::default();
    let sink = CancelOnSave {
        inner: RecordingSink::new(Arc::clone(&timeline)),
        cancel: cancel.clone(),
    };
    let mut ctx = ImportContext::new("cancel-enex", cancel, Box::new(|_| {}));
    let input = ImportInput {
        source_paths: vec![path.to_string_lossy().into_owned()],
        options: None,
    };
    EvernoteImporter.run(&input, &mut ctx, &sink).unwrap();
    assert_eq!(ctx.summary().imported, 1);

    // Differential check against `parse_enex` on the same XML.
    let xml = fs::read_to_string(&path).unwrap();
    let parsed = parse_enex(&xml).unwrap();
    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0].title, "First");
    assert_eq!(parsed[1].title, "Second");
}

#[test]
fn roam_streaming_matches_dom_map_pages_and_handles_adverse_json() {
    let dir = tempfile::tempdir().unwrap();
    let multi_a = dir.path().join("a.json");
    let multi_b = dir.path().join("b.json");
    let json_a = json!([
        {
            "title": "Alpha/Sub",
            "create-time": 1709596800000_i64,
            "children": [
                { "uid": "dup", "string": "first definition" },
                { "uid": "a1", "string": "See ((b1)) and ((dup))", "heading": "2" }
            ]
        },
        {
            "title": "January 2nd, 2025",
            "uid": "01-02-2025",
            "children": [{ "string": "Journal {{[[TODO]]}} __it__ ^^hi^^", "heading": [3] }]
        }
    ]);
    let json_b = json!([
        {
            "title": "Beta",
            "children": [
                { "uid": "dup", "string": "winning definition" },
                { "uid": "b1", "string": "Target from B", "children": "xy" }
            ]
        }
    ]);
    let text_a = serde_json::to_string(&json_a).unwrap();
    let text_b = serde_json::to_string(&json_b).unwrap();
    fs::write(&multi_a, &text_a).unwrap();
    fs::write(&multi_b, &text_b).unwrap();

    // Oracle from legacy DOM `map_pages`.
    let mut dom_pages = Vec::new();
    for text in [&text_a, &text_b] {
        let js_json::JsValue::Array(items) = js_json::parse(text).unwrap() else {
            panic!("array");
        };
        dom_pages.extend(items);
    }
    let expected = map_pages(&dom_pages, MAX_MAPPED_BYTES, &CancellationToken::new()).unwrap();

    let (summary, calls) = run(&RoamImporter, &[&multi_a, &multi_b]);
    assert_eq!(summary.imported, expected.len());
    assert!(summary.failed.is_empty());
    let created: Vec<&Value> = calls.iter().filter(|c| c["op"] == "createNote").collect();
    assert_eq!(created.len(), expected.len());
    for (got, want) in created.iter().zip(&expected) {
        assert_eq!(got["title"], want.title);
        assert_eq!(got["folder"], want.folder);
        assert_eq!(got["content"], want.body);
    }

    // Trailing garbage after a valid JSON array fails with "Invalid JSON".
    let trailing = dir.path().join("trailing.json");
    fs::write(&trailing, r#"[{"title":"Ok"}] trailing"#).unwrap();
    let (summary, calls) = run(&RoamImporter, &[&trailing]);
    assert!(calls.iter().all(|c| c["op"] != "createNote"));
    assert_eq!(summary.failed[0].error, "Invalid JSON");

    // Deeply nested unknown field fails closed on a 2 MiB stack with "Invalid JSON".
    let deep_unknown = dir.path().join("deep_unknown.json");
    fs::write(
        &deep_unknown,
        format!(
            r#"[{{"title":"Deep","extra":{}{}}}]"#,
            "[".repeat(50_000),
            "]".repeat(50_000)
        ),
    )
    .unwrap();
    let (summary, calls) = on_small_stack(move || run(&RoamImporter, &[&deep_unknown]));
    assert!(calls.iter().all(|c| c["op"] != "createNote"));
    assert_eq!(summary.failed[0].error, "Invalid JSON");
}

#[test]
fn capture_single_pass_handles_surrogates_large_spilled_pdf_and_invalid_data_urls() {
    // Differential check: `schema::parse_str` agrees with `schema::parse(&Value)`.
    let valid_json = article("  https://example.com/diff  ").to_string();
    let val: Value = serde_json::from_str(&valid_json).unwrap();
    assert_eq!(schema::parse_str(&valid_json), schema::parse(&val));

    // Trailing garbage is rejected by `parse_str`.
    assert_eq!(schema::parse_str(&format!("{valid_json} garbage")), None);

    // End-to-end server check: unpaired surrogate + >64 KiB spilled PDF + invalid/wrong-mime PDF.
    let e = env();
    runtime().block_on(async {
        let server = e.start().await;
        let port = server.port();
        let token = e.paired(CHROME);

        // 1. Unpaired surrogate in excerpt + 96 KiB PDF (spills to NamedTempFile).
        let pdf_bytes = vec![0x25u8; 96 * 1024];
        let pdf_b64 = BASE64.encode(&pdf_bytes);
        let mut body = article("https://example.com/surrogate-pdf");
        body["mode"] = json!("pdf");
        body["pdfDataUrl"] = json!(format!("data:application/pdf;base64,{pdf_b64}"));
        body["pdfFilename"] = json!("surrogate.pdf");
        let raw = body
            .to_string()
            .replace(r#""excerpt":"Body text.""#, r#""excerpt":"cut\ud83d""#);
        let resp = req("POST", "/capture")
            .authed(CHROME, &token)
            .body(raw)
            .send(port)
            .await;
        assert_eq!(resp.status, 200, "{:?}", resp.body);
        let id = resp.body["itemId"].as_str().unwrap();
        let open = e.session.current().unwrap();
        let item = open
            .vault
            .inbox(e.store.clone())
            .unwrap()
            .get(id.to_owned())
            .unwrap()
            .unwrap();
        let meta: Value = serde_json::from_str(&item.metadata_json.unwrap()).unwrap();
        assert_eq!(meta["excerpt"], "cut\u{fffd}");
        assert_eq!(
            fs::read(e.vault.join(item.attachment_path.unwrap())).unwrap(),
            pdf_bytes
        );

        // 2. Invalid or non-PDF data URL degrades cleanly (200 OK, no PDF attached).
        for (idx, bad_url) in [
            "not-a-data-url",
            "data:image/png;base64,aGVsbG8=",
            "data:application/pdf;base64,====",
        ]
        .into_iter()
        .enumerate()
        {
            let mut bad = article(&format!("https://example.com/bad-pdf/{idx}"));
            bad["mode"] = json!("pdf");
            bad["pdfDataUrl"] = json!(bad_url);
            let resp = req("POST", "/capture")
                .authed(CHROME, &token)
                .json(&bad)
                .send(port)
                .await;
            assert_eq!(resp.status, 200, "{bad_url}: {:?}", resp.body);
            let id = resp.body["itemId"].as_str().unwrap();
            let item = open
                .vault
                .inbox(e.store.clone())
                .unwrap()
                .get(id.to_owned())
                .unwrap()
                .unwrap();
            assert_eq!(item.attachment_path, None, "{bad_url}");
        }

        // 3. `pdfDataUrl: null` is still 422 invalid-capture.
        let mut null_pdf = article("https://example.com/null-pdf");
        null_pdf["pdfDataUrl"] = Value::Null;
        let resp = req("POST", "/capture")
            .authed(CHROME, &token)
            .json(&null_pdf)
            .send(port)
            .await;
        assert_eq!(resp.refused(), (422, "invalid-capture"));
    });
}

#[test]
fn enex_bare_ampersands_and_invalid_utf8_do_not_drop_subsequent_notes() {
    let dir = tempfile::tempdir().unwrap();

    // 1. Bare `&` in `<title>`, `<source-url>`, and `<resource><data>` must not truncate or drop
    //    subsequent notes.
    let img = b"\x89PNG\r\n\x1a\nbare-amp-img";
    let img_md5 = hex::encode(Md5::digest(img));
    let img_b64 = BASE64.encode(img);
    let bare_amp = dir.path().join("bare-amp.enex");
    fs::write(
        &bare_amp,
        format!(
            concat!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?><en-export>",
                "<note><title>R&D Notes</title>",
                "<content><![CDATA[<en-note><p>First</p><en-media hash=\"{img_md5}\" type=\"image/png\"/></en-note>]]></content>",
                "<note-attributes><source-url>https://example.com/?a=1&b=2</source-url></note-attributes>",
                "<resource><data encoding=\"base64\">{}&{}</data><mime>image/png</mime></resource>",
                "</note>",
                "<note><title>Second Note</title>",
                "<content><![CDATA[<en-note><p>Survived</p></en-note>]]></content>",
                "</note></en-export>"
            ),
            &img_b64[..4],
            &img_b64[4..],
            img_md5 = img_md5,
        ),
    )
    .unwrap();

    let (summary, calls) = run(&EvernoteImporter, &[&bare_amp]);
    assert_eq!(summary.imported, 2);
    assert_eq!(summary.attachments, 1);
    assert!(summary.failed.is_empty());
    let titles: Vec<&str> = calls
        .iter()
        .filter(|c| c["op"] == "createNote")
        .map(|c| c["title"].as_str().unwrap())
        .collect();
    assert_eq!(titles, vec!["R&D Notes", "Second Note"]);

    // 2. Invalid UTF-8 bytes (e.g. Latin-1 0xE9 in `Café`) decode lossily to U+FFFD without
    //    dropping subsequent notes.
    let latin1 = dir.path().join("latin1.enex");
    let mut raw = Vec::new();
    raw.extend_from_slice(b"<?xml version=\"1.0\" encoding=\"UTF-8\"?><en-export><note><title>Caf");
    raw.push(0xe9);
    raw.extend_from_slice(
        b"</title><content><![CDATA[<en-note><p>One</p></en-note>]]></content></note>\
          <note><title>After Invalid UTF-8</title>\
          <content><![CDATA[<en-note><p>Two</p></en-note>]]></content></note></en-export>",
    );
    fs::write(&latin1, &raw).unwrap();

    let (summary, calls) = run(&EvernoteImporter, &[&latin1]);
    assert_eq!(summary.imported, 2);
    assert!(summary.failed.is_empty());
    let titles: Vec<&str> = calls
        .iter()
        .filter(|c| c["op"] == "createNote")
        .map(|c| c["title"].as_str().unwrap())
        .collect();
    assert_eq!(titles, vec!["Caf\u{fffd}", "After Invalid UTF-8"]);
}

#[test]
fn roam_accepts_lone_surrogates_invalid_utf8_and_heading_array_coercion() {
    let dir = tempfile::tempdir().unwrap();

    // 1. Lone UTF-16 surrogates, paired surrogates, escaped `\\ud83d`, invalid UTF-8 bytes, and
    //    JS heading array coercion (`[3]` -> h3, `[["2"]]` -> h2, `[true]`/`[1,2]` -> 0).
    let path = dir.path().join("surrogates-and-utf8.json");
    let mut raw = Vec::new();
    raw.extend_from_slice(br#"[{"title":"Caf"#);
    raw.push(0xe9);
    raw.extend_from_slice(
        br#"","children":[{"uid":"b1","string":"lone \ud83d and \udc00 pair \ud83d\ude00 esc \\ud83d","heading":[3]},{"uid":"b2","string":"nested","heading":[["2"]]},{"uid":"b3","string":"bool","heading":[true]},{"uid":"b4","string":"multi","heading":[1,2,3]}]}]"#,
    );
    fs::write(&path, &raw).unwrap();

    let (summary, calls) = run(&RoamImporter, &[&path]);
    assert_eq!(summary.imported, 1, "failed: {:?}", summary.failed);
    assert!(summary.failed.is_empty());
    let created = calls.iter().find(|c| c["op"] == "createNote").unwrap();
    assert_eq!(created["title"], "Caf\u{fffd}");
    let body = created["content"].as_str().unwrap();
    assert!(
        body.contains("### lone \u{fffd} and \u{fffd} pair 😀 esc \\ud83d"),
        "{body}"
    );
    assert!(body.contains("## nested"), "{body}");
    assert!(body.contains("- bool"), "{body}");
    assert!(body.contains("- multi"), "{body}");

    // 2. Non-regular file (directory) reports FileError, never misclassified as Invalid JSON.
    let sub_dir = dir.path().join("not-a-file.json");
    fs::create_dir(&sub_dir).unwrap();
    let (summary, _) = run(&RoamImporter, &[&sub_dir]);
    assert_eq!(summary.failed.len(), 1);
    assert_ne!(summary.failed[0].error, "Invalid JSON");
}
