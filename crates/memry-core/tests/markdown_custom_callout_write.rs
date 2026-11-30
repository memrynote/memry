//! A quote whose first line spells a user-defined callout marker is written
//! escaped, so it reads back as the quote it is and not as a callout. The
//! writer takes the note's callout types as the seed does, not only the
//! built-ins.

#![cfg(feature = "markdown")]

#[allow(unused_imports)]
use crate::support;

use memry_core::markdown::convert::NoEmbeds;
use serde_json::{Value as Json, json};
use support::doc_case::{FRAGMENT, converter_for, open_document};

fn round_trip(markdown: &str) -> (Vec<Json>, String, Vec<Json>) {
    let converter = converter_for(&json!({
        "calloutTypes": [{"name": "recipe", "label": "Recipe", "color": "#aa5500", "icon": "chef"}]
    }));
    let seeded = open_document();
    assert!(converter.seed_body(&seeded, markdown, None, None, &NoEmbeds));
    let before = converter.blocks(&seeded, FRAGMENT).expect("blocks");
    let written = converter
        .doc_to_canonical_markdown(&seeded, FRAGMENT)
        .expect("canonical markdown");
    let reread = open_document();
    assert!(converter.seed_body(&reread, &written, None, None, &NoEmbeds));
    let after = converter.blocks(&reread, FRAGMENT).expect("blocks");
    (before, written, after)
}

fn types(blocks: &[Json]) -> Vec<&str> {
    blocks
        .iter()
        .map(|b| b["type"].as_str().unwrap_or(""))
        .collect()
}

#[test]
fn a_quote_spelling_a_custom_callout_marker_reads_back_as_a_quote() {
    let (before, written, after) = round_trip("> \\[!recipe]\n> Pasta");
    assert_eq!(types(&before), ["quote"], "seed: {before:?}");
    assert_eq!(after, before, "written as {written:?}");
}

#[test]
fn a_quote_of_blocks_spelling_a_custom_callout_marker_reads_back_as_a_quote() {
    let (before, written, after) = round_trip("> \\[!recipe]\n>\n> - salt\n> - water");
    assert_eq!(types(&before), ["quote"], "seed: {before:?}");
    assert!(
        before[0]["children"]
            .as_array()
            .is_some_and(|c| !c.is_empty()),
        "seed: {before:?}"
    );
    assert_eq!(after, before, "written as {written:?}");
}
