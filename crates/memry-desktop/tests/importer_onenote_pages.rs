//! `import::onenote::page_dom` against `packages/contracts/test-vectors/importers/onenote-pages.json`,
//! which the TypeScript DOM pass recorded
//! (`apps/desktop/src/main/import/__vectors__/onenote-page-vectors.test.ts`): each page through
//! `importPage`'s steps with the same fixed download answers. And the pass's guards: tags dedup,
//! code paragraph merges and data image lookups take linear steps, and a page whose DOM pass
//! outgrows its budget fails.

use std::fs;

use memry_desktop::import::html_md::{BASE_STEPS, HtmlMdError, STEPS_PER_INPUT_BYTE};
use memry_desktop::import::onenote::multipart::split_page_content;
use memry_desktop::import::onenote::page_dom::{
    PageDom, is_graph_resource_url, sanitize_ocr_text, steps_taken,
};
use memry_desktop::import::onenote::page_html::{
    extension_for_mime, extract_data_images, prepare_page_html,
};
use memry_test_kit::{assert_steps_at_most, on_small_stack};
use serde_json::{Value, json};

const VECTORS: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../packages/contracts/test-vectors/importers/onenote-pages.json"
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

#[test]
fn page_dom_helpers_match_the_typescript() {
    check("sanitizeOcrText", |v| json!(sanitize_ocr_text(text(v))));
    check("isGraphResourceUrl", |v| {
        json!(is_graph_resource_url(text(v)))
    });
}

/// `convertPage` of the generator: `importPage` with every download answered the same way.
fn convert_page(raw: &str) -> Value {
    let parts = split_page_content(raw);
    let prepared = prepare_page_html(&parts.html);
    let (html, data_images) = extract_data_images(&prepared);
    let mut page = PageDom::parse(&html).unwrap();
    let tags = page.transform().unwrap();

    let mut files = Vec::new();
    for file in page.collect_file_attachments().unwrap() {
        let marker = format!("{{{{file:{}}}}}", file.original_name);
        page.replace_with_paragraph_text(file.el, &marker).unwrap();
        files.push(json!({ "originalName": file.original_name, "url": file.url }));
    }
    let mut images = Vec::new();
    for (n, image) in page
        .collect_remote_images()
        .unwrap()
        .into_iter()
        .enumerate()
    {
        let ext = match image.mime.as_deref() {
            Some(mime) if !mime.is_empty() => extension_for_mime(mime),
            _ => "png".into(),
        };
        let src = format!("memry-file://att/image {}.{ext}", n + 1);
        page.doc.set_attribute(image.el, "src", &src);
        let alt = if image.alt.is_empty() {
            "image"
        } else {
            &image.alt
        };
        page.doc.set_attribute(image.el, "alt", alt);
        images.push(json!({ "url": image.url, "mime": image.mime, "alt": image.alt }));
    }
    let placeholders: Vec<String> = data_images.iter().map(|i| i.placeholder.clone()).collect();
    let found = page.placeholder_images(&placeholders).unwrap();
    let mut placed = Vec::new();
    for (image, el) in data_images.iter().zip(found) {
        let Some(el) = el else {
            placed.push(false);
            continue;
        };
        let src = format!(
            "memry-file://att/{}.{}",
            image.placeholder,
            extension_for_mime(&image.mime)
        );
        page.doc.set_attribute(el, "src", &src);
        let raw_alt = page
            .doc
            .get_attribute(el, "alt")
            .unwrap_or_default()
            .into_owned();
        let alt = sanitize_ocr_text(&raw_alt);
        let alt = if alt.is_empty() { "image".into() } else { alt };
        page.doc.set_attribute(el, "alt", &alt);
        placed.push(true);
    }

    json!({
        "html": parts.html,
        "inkml": parts.inkml,
        "prepared": prepared,
        "dataImages": data_images,
        "placed": placed,
        "tags": tags,
        "files": files,
        "images": images,
        "markdown": page.to_markdown().unwrap(),
    })
}

#[test]
fn pages_match_the_typescript() {
    check("pages", |v| convert_page(text(v)));
}

fn nested(open: &str, close: &str, depth: usize, inner: &str) -> String {
    format!("{}{inner}{}", open.repeat(depth), close.repeat(depth))
}

#[test]
fn code_paragraph_chains_merge_in_linear_steps() {
    let line = "<p><span style=\"font-family:Consolas\">x</span></p><br>";
    let html = line.repeat(20_000);
    assert_steps_at_most("page DOM pass", steps_taken, 8 * html.len(), || {
        let mut page = PageDom::parse(&html).unwrap();
        page.transform().unwrap();
        let markdown = page.to_markdown().unwrap();
        assert_eq!(markdown.matches("```").count(), 2, "one fence");
        assert_eq!(markdown.matches('x').count(), 20_000);
    });
}

#[test]
fn nested_formulas_fail_the_page_instead_of_serializing_each_level() {
    // SVG lets `<math>` nest; each level's outer HTML holds the whole text, so converting every
    // level would write 100 MB for a 100 KB page.
    let html = format!(
        "<svg>{}</svg>",
        nested("<math>", "</math>", 1000, &"x".repeat(100_000))
    );
    on_small_stack(move || {
        let mut page = PageDom::parse(&html).unwrap();
        let budget = html.len() * STEPS_PER_INPUT_BYTE + BASE_STEPS;
        assert_steps_at_most(
            "page DOM pass",
            steps_taken,
            budget + html.len() * 2,
            || {
                assert_eq!(page.transform(), Err(HtmlMdError::TooComplex));
            },
        );
    });
}

#[test]
fn distinct_tags_dedup_in_linear_comparisons() {
    let tags: Vec<String> = (0..20_000).map(|i| format!("t{i}")).collect();
    let html = format!("<p data-tag=\"{},t7\">x</p>", tags.join(","));
    assert_steps_at_most("page DOM pass", steps_taken, 8 * html.len(), || {
        let mut page = PageDom::parse(&html).unwrap();
        assert_eq!(page.transform().unwrap(), tags);
    });
}

#[test]
fn a_page_of_many_data_images_finds_each_in_linear_steps() {
    let html = "<p><img src=\"data:image/png;base64,QUJD\" alt=\"pasted\"></p>".repeat(10_000);
    let (html, data_images) = extract_data_images(&prepare_page_html(&html));
    let placeholders: Vec<String> = data_images.into_iter().map(|i| i.placeholder).collect();
    assert_steps_at_most("page DOM pass", steps_taken, 8 * html.len(), || {
        let mut page = PageDom::parse(&html).unwrap();
        page.transform().unwrap();
        let found = page.placeholder_images(&placeholders).unwrap();
        assert!(found.iter().all(Option::is_some));
    });
}
