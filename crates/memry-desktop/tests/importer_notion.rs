//! The Notion importer past its vectors (`importer_vectors.rs` holds Electron's output for a
//! real-shaped export): a Markdown export is refused before anything is written, a cancelled run
//! writes nothing, and the guards of an untrusted export: a page nested past the parser's or the
//! converter's depth fails alone on a small stack, a ref repeated thousands of times searches
//! the attachment paths once, an attachment past the size cap is refused before it is inflated,
//! and arbitrary pages never panic and stay within the output bound.

use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::Arc;

use memry_desktop::attachments::MAX_FILE_SIZE;
use memry_desktop::import::html_md::{MAX_DEPTH, MAX_PARSE_DEPTH};
use memry_desktop::import::notion::{NotionImporter, attachment_lookups};
use memry_desktop::import::{ImportContext, ImportInput, ImportSummary, Importer};
use memry_test_kit::{assert_steps_at_most, on_small_stack, output_bound, proptest_config};
use proptest::prelude::*;
use serde_json::Value;
use tokio_util::sync::CancellationToken;
use zip::write::SimpleFileOptions;

use crate::import_support::{RecordingSink, Timeline};
use crate::importer_untrusted::ops;

const ID_A: &str = "0123456789abcdef0123456789abcdef";
const ID_B: &str = "fedcba9876543210fedcba9876543210";

fn page(id: &str, title: &str, body: &str) -> String {
    format!(
        "<html><head><title>{title}</title></head><body><article id=\"{id}\" class=\"page sans\">\
         <header><h1 class=\"page-title\">{title}</h1></header>\
         <div class=\"page-body\">{body}</div></article></body></html>"
    )
}

fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
    let mut zip = zip::ZipWriter::new(fs::File::create(path).unwrap());
    for (name, bytes) in entries {
        zip.start_file(*name, SimpleFileOptions::default()).unwrap();
        zip.write_all(bytes).unwrap();
    }
    zip.finish().unwrap();
}

fn importer() -> NotionImporter {
    NotionImporter {
        local: Some(jiff::tz::TimeZone::UTC),
    }
}

/// Runs the importer over `zip` into a recording sink, cancelled first when `cancel`.
fn run_with(zip: &Path, cancel: bool) -> (Result<(), String>, ImportSummary, Vec<Value>) {
    let input = ImportInput {
        source_paths: vec![zip.to_string_lossy().into_owned()],
        options: None,
    };
    let timeline = Timeline::default();
    let sink = RecordingSink::new(Arc::clone(&timeline));
    let token = CancellationToken::new();
    if cancel {
        token.cancel();
    }
    let mut ctx = ImportContext::new("notion", token, Box::new(|_| {}));
    let result = importer()
        .run(&input, &mut ctx, &sink)
        .map_err(|error| error.to_string());
    let calls = timeline.lock().unwrap().clone();
    (result, ctx.summary(), calls)
}

fn run(zip: &Path) -> (ImportSummary, Vec<Value>) {
    let (result, summary, calls) = run_with(zip, false);
    result.expect("the run");
    (summary, calls)
}

fn note<'a>(calls: &'a [Value], title: &str) -> &'a Value {
    calls
        .iter()
        .find(|call| call["op"] == "createNote" && call["title"] == title)
        .unwrap_or_else(|| panic!("no note {title}: {calls:?}"))
}

#[test]
fn a_markdown_export_is_refused_before_any_page_is_written() {
    let dir = tempfile::tempdir().unwrap();
    let zip = dir.path().join("export.zip");
    let html = page(ID_A, "Kept", "<p>x</p>");
    write_zip(
        &zip,
        &[
            (&format!("Kept {ID_A}.html"), html.as_bytes()),
            (&format!("Other {ID_B}.md"), b"# Other"),
        ],
    );

    let (result, summary, calls) = run_with(&zip, false);

    assert_eq!(
        result,
        Err("This looks like a Notion Markdown export. Please re-export as HTML.".to_owned())
    );
    assert_eq!(summary.imported, 0);
    assert!(calls.is_empty(), "{calls:?}");
}

#[test]
fn a_cancelled_run_writes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let zip = dir.path().join("export.zip");
    let html = page(ID_A, "Page", "<p>x</p>");
    write_zip(&zip, &[(&format!("Page {ID_A}.html"), html.as_bytes())]);

    let (result, summary, calls) = run_with(&zip, true);

    assert_eq!(result, Ok(()));
    assert_eq!(summary.imported, 0);
    assert!(calls.is_empty(), "{calls:?}");
}

#[test]
fn pages_nested_past_the_caps_fail_alone_on_a_small_stack() {
    on_small_stack(|| {
        let dir = tempfile::tempdir().unwrap();
        let zip = dir.path().join("export.zip");
        // Past the parser's depth: the scan skips it.
        let unparsed = page(
            ID_A,
            "Unparsed",
            &format!(
                "{}x{}",
                "<div>".repeat(MAX_PARSE_DEPTH + 10),
                "</div>".repeat(MAX_PARSE_DEPTH + 10)
            ),
        );
        // Parsed, but past the converter's depth: the page fails when it is imported.
        let unconverted = page(
            ID_B,
            "Unconverted",
            &format!(
                "{}x{}",
                "<blockquote>".repeat(MAX_DEPTH + 10),
                "</blockquote>".repeat(MAX_DEPTH + 10)
            ),
        );
        let fine = page("11111111111111111111111111111111", "Fine", "<p>kept</p>");
        write_zip(
            &zip,
            &[
                (&format!("Unparsed {ID_A}.html"), unparsed.as_bytes()),
                (&format!("Unconverted {ID_B}.html"), unconverted.as_bytes()),
                (
                    "Fine 11111111111111111111111111111111.html",
                    fine.as_bytes(),
                ),
            ],
        );

        let (summary, calls) = run(&zip);

        assert_eq!(summary.imported, 1, "{summary:?}");
        assert_eq!(note(&calls, "Fine")["content"], "kept");
        assert_eq!(summary.skipped, 1, "{summary:?}");
        assert_eq!(summary.failed.len(), 1, "{summary:?}");
        assert_eq!(
            summary.failed[0].error,
            format!("The HTML is nested more than {MAX_DEPTH} levels deep")
        );
    });
}

#[test]
fn a_ref_repeated_on_a_page_searches_the_attachment_paths_once() {
    let body = "<img src=\"Page%20{ID}/pic.png\"/>"
        .replace("{ID}", ID_A)
        .repeat(5000);
    let html = page(ID_A, "Page", &body);
    let dir = tempfile::tempdir().unwrap();
    let zip = dir.path().join("export.zip");
    let pic = format!("Page {ID_A}/pic.png");
    write_zip(
        &zip,
        &[
            (&format!("Page {ID_A}.html"), html.as_bytes()),
            (&pic, b"png"),
        ],
    );

    let mut result = None;
    assert_steps_at_most("attachment lookups", attachment_lookups, 1, || {
        result = Some(run(&zip));
    });

    let (summary, calls) = result.unwrap();
    assert_eq!(summary.imported, 1);
    assert_eq!(ops(&calls, "saveAttachment"), 1);
    let content = note(&calls, "Page")["content"].as_str().unwrap();
    assert_eq!(
        content.matches("](attachments/note-1/pic.png)").count(),
        5000
    );
}

#[test]
fn an_attachment_past_the_size_cap_is_skipped_before_it_is_inflated() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("export.zip");
    let html = page(ID_A, "Page", "<p><img src=\"big.png\"/></p>");
    let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
    zip.start_file(format!("Page {ID_A}.html"), SimpleFileOptions::default())
        .unwrap();
    zip.write_all(html.as_bytes()).unwrap();
    zip.start_file("big.png", SimpleFileOptions::default())
        .unwrap();
    let chunk = vec![0u8; 1024 * 1024];
    for _ in 0..=MAX_FILE_SIZE / chunk.len() {
        zip.write_all(&chunk).unwrap();
    }
    zip.finish().unwrap();

    let (summary, calls) = run(&path);

    assert_eq!(summary.imported, 1);
    assert_eq!(ops(&calls, "saveAttachment"), 0);
    assert_eq!(summary.skipped, 1);
    let reasons = summary.skipped_reasons.unwrap();
    assert_eq!(
        serde_json::to_value(&reasons[0].reason).unwrap(),
        format!("File is larger than {} MB", MAX_FILE_SIZE / (1024 * 1024))
    );
    assert_eq!(note(&calls, "Page")["content"], "![](big.png)");
}

fn fragment() -> impl Strategy<Value = String> {
    let text = "[a-zA-Z0-9 #:/?.é<>&-]{0,12}";
    prop_oneof![
        text.prop_map(|t| format!("<p>{t}</p>")),
        text.prop_map(|t| format!("<a href=\"{t}\">{t}</a>")),
        text.prop_map(|t| format!("<img src=\"{t}\" alt=\"{t}\"/>")),
        text.prop_map(|t| format!("<a href=\"Page%20{ID_A}/{t}\">x</a>")),
        text.prop_map(|t| format!(
            "<tr class=\"property-row property-row-{t}\"><th>{t}</th><td><span>{t}</span></td></tr>"
        )),
        text.prop_map(|t| format!("<time>@{t}</time>")),
        Just("<table class=\"properties\"><tbody>".to_owned()),
        Just("</tbody></table>".to_owned()),
        Just(format!("<a href=\"Other%20{ID_B}.html\">o</a>")),
        Just("<ul><li><div class=\"checkbox checkbox-on\"></div>t</li></ul>".to_owned()),
    ]
}

proptest! {
    #![proptest_config(proptest_config(64))]

    #[test]
    fn arbitrary_pages_import_or_fail_alone_within_their_output_bound(
        title in "[a-zA-Z0-9 #:/\\\\*?é|-]{0,40}",
        parts in prop::collection::vec(fragment(), 0..24),
    ) {
        let html = page(ID_A, &title, &parts.concat());
        let other = page(ID_B, "Other", "<p>o</p>");
        let dir = tempfile::tempdir().unwrap();
        let zip = dir.path().join("export.zip");
        write_zip(&zip, &[
            (&format!("Page {ID_A}.html"), html.as_bytes()),
            (&format!("Page {ID_A}/a.png"), b"png"),
            (&format!("Page {ID_A}/b.pdf"), b"pdf"),
            (&format!("Other {ID_B}.html"), other.as_bytes()),
        ]);

        let (summary, calls) = run(&zip);

        prop_assert_eq!(summary.imported + summary.failed.len(), 2);
        for call in calls.iter().filter(|call| call["op"] == "createNote") {
            let content = call["content"].as_str().unwrap();
            prop_assert!(content.len() <= output_bound(html.len()), "{}", content.len());
        }
    }
}
