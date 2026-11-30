//! A tag the editor handles, spelled in text, is written with its `<` escaped
//! (`\<b>x\</b>`), and the reader takes the escape as no part of the text
//! (`apps/desktop/src/main/sync/blocknote-converter.raw-html-escaped.test.ts`,
//! `details-line-roundtrip.test.ts`).

#![cfg(feature = "markdown")]

#[allow(unused_imports)]
use crate::support;

use memry_core::markdown::convert::NoEmbeds;
use memry_core::markdown::convert::serialize::serialize_blocks;
use memry_core::markdown::schema::callout_types::CalloutTypes;
use serde_json::{Value as Json, json};
use support::doc_case::{FRAGMENT, converter_for, open_document};

fn texts(value: &Json, out: &mut Vec<String>) {
    match value {
        Json::Object(map) => {
            if let Some(Json::String(text)) = map.get("text") {
                out.push(text.clone());
            }
            map.values().for_each(|v| texts(v, out));
        }
        Json::Array(items) => items.iter().for_each(|v| texts(v, out)),
        _ => {}
    }
}

fn seeded_text(markdown: &str) -> Vec<String> {
    let converter = converter_for(&json!({}));
    let document = open_document();
    assert!(converter.seed_body(&document, markdown, None, None, &NoEmbeds));
    let mut out = Vec::new();
    texts(
        &Json::Array(converter.blocks(&document, FRAGMENT).expect("blocks")),
        &mut out,
    );
    out
}

fn foreign(summary: &str) -> String {
    format!("<details>\n<summary>{summary}</summary>\ny\n</details>")
}

#[test]
fn a_bare_tag_in_a_foreign_summary_and_its_escaped_spelling_read_as_the_same_text() {
    let bare = seeded_text(&foreign("Use <i>this</i>"));
    assert!(
        bare.iter()
            .any(|t| t.contains("<summary>Use <i>this</i></summary>")),
        "{bare:?}"
    );
    assert_eq!(seeded_text(&foreign("Use \\<i>this\\</i>")), bare);
}

#[test]
fn a_tag_ending_a_bold_run_is_written_inside_the_marks() {
    for text in ["x<br>", "x <br>", "<br>"] {
        let blocks = [json!({"type": "paragraph", "props": {}, "children": [],
            "content": [{"type": "text", "text": text, "styles": {"bold": true}}]})];
        let written = serialize_blocks(&blocks, &CalloutTypes::default()).expect("written");
        assert_eq!(
            written,
            format!("**{}**\n", text.replace("<br>", "\\<br>")),
            "{text}"
        );
    }
}
