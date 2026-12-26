//! `import::onenote::{multipart, page_html, map_tree}` against
//! `packages/contracts/test-vectors/importers/onenote-page-html.json`, which the TypeScript
//! mappers recorded (`apps/desktop/src/main/import/__vectors__/onenote-page-html-vectors.test.ts`),
//! and the guard that the string passes stay linear on tags that never close.

use memry_desktop::import::onenote::map_tree::{
    OneNoteNotebook, OneNotePage, OneNoteSection, map_tree,
};
use memry_desktop::import::onenote::multipart::split_page_content;
use memry_desktop::import::onenote::page_html::{
    bytes_scanned, extension_for_mime, extract_data_images, prepare_page_html,
};
use memry_test_kit::assert_steps_at_most;
use serde::de::DeserializeOwned;
use std::fs;

use serde_json::{Value, json};

const VECTORS: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../packages/contracts/test-vectors/importers/onenote-page-html.json"
);

fn vectors() -> Value {
    serde_json::from_str(&fs::read_to_string(VECTORS).unwrap()).unwrap()
}

/// Runs `f` over each case's `input` of `class` and lists the cases whose output differs.
fn check(class: &str, f: impl Fn(&Value) -> Value) {
    let vectors = vectors();
    let cases = vectors[class].as_array().unwrap();
    assert!(!cases.is_empty(), "{class} has cases");
    let failures: Vec<String> = cases
        .iter()
        .filter_map(|case| {
            let got = f(&case["input"]);
            (got != case["output"]).then(|| {
                format!(
                    "{class} {}\n  want {}\n  got  {got}",
                    case["input"], case["output"]
                )
            })
        })
        .collect();
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap()
}

fn typed<T: DeserializeOwned>(v: &Value) -> T {
    serde_json::from_value(v.clone()).unwrap()
}

#[test]
fn multipart_matches_the_typescript() {
    check("multipart", |v| {
        let parts = split_page_content(text(v));
        json!({ "html": parts.html, "inkml": parts.inkml })
    });
}

#[test]
fn page_html_passes_match_the_typescript() {
    check("prepare", |v| json!(prepare_page_html(text(v))));
    check("extractImages", |v| {
        let (html, images) = extract_data_images(text(v));
        json!({ "html": html, "images": images })
    });
    check("extensionForMime", |v| json!(extension_for_mime(text(v))));
}

#[test]
fn map_tree_matches_the_typescript() {
    let vectors = vectors();
    for case in vectors["mapTree"].as_array().unwrap() {
        let notebooks: Vec<OneNoteNotebook> = typed(&case["notebooks"]);
        let sections: Vec<OneNoteSection> = typed(&case["sections"]);
        let pages: Vec<OneNotePage> = typed(&case["pages"]);
        let plans = map_tree(&notebooks, &sections, &pages);
        assert_eq!(json!(plans), case["output"], "{}", case["name"]);
    }
}

#[test]
fn string_passes_stay_linear_on_tags_that_never_close() {
    let pages = [
        "<img src=x ".repeat(20_000),
        "<img ".repeat(20_000),
        "<p ".repeat(20_000),
        "<p>".repeat(20_000),
        "<p data-tag=x ".repeat(20_000),
        "<object ".repeat(20_000),
        format!("<img src='data:image/png;base64,{}", "A".repeat(200_000)),
        "<img src='data:image/png;base64,A".repeat(20_000),
        "\n \n".repeat(20_000),
    ];
    for html in &pages {
        assert_steps_at_most("page html passes", bytes_scanned, 16 * html.len(), || {
            let prepared = prepare_page_html(html);
            extract_data_images(&prepared);
        });
    }
}
