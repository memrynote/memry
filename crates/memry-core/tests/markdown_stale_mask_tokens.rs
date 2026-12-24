//! A mask token an older build left in a stored document never reaches the
//! file: write-back drops every token of the shapes a build could have left
//! (`apps/desktop/src/main/sync/stale-mask-tokens.test.ts`). The seed keeps a
//! token in a note as text, so a seeded note stands in for the stored one.

#![cfg(feature = "markdown")]

#[allow(unused_imports)]
use crate::support;

use memry_core::markdown::convert::NoEmbeds;
use serde_json::json;
use support::doc_case::{FRAGMENT, converter_for, open_document};

/// A word of another process: twelve capitals, not this process's.
const WORD: &str = "ZYXWVUTSRQPO";

fn tokens() -> Vec<String> {
    [
        "HBK{}0;",
        "EMB{}",
        "EMO{}3;",
        "EMC{}3;",
        "EMK{}3;",
        "EMU{}3;",
        "LNK{}12X",
        "TKN{}1X",
        "CSP{}1X",
        "CMT{}3c20c6dX",
        "ICO{}2:",
    ]
    .iter()
    .map(|form| format!("MEMRY{}", form.replace("{}", WORD)))
    .chain([format!(":MEMRYICC{WORD};")])
    .collect()
}

fn written(markdown: &str) -> String {
    let converter = converter_for(&json!({}));
    let document = open_document();
    assert!(converter.seed_body(&document, markdown, None, None, &NoEmbeds));
    converter
        .doc_to_canonical_markdown(&document, FRAGMENT)
        .expect("canonical markdown")
}

#[test]
fn a_stale_token_is_dropped_from_text_and_a_link_address() {
    for token in tokens() {
        assert_eq!(written(&format!("a{token}b")), "ab", "{token}");
        assert_eq!(
            written(&format!("[a](https://e.com/u{token}v)")),
            "[a](https://e.com/uv)",
            "{token}"
        );
    }
}

#[test]
fn a_stale_token_is_dropped_from_a_heading_a_list_item_and_a_quote() {
    let token = &tokens()[0];
    let markdown = written(&format!("## h{token}\n\n- i{token}\n\n> q{token}"));
    assert!(!markdown.contains("MEMRY"), "{markdown}");
    assert!(markdown.contains("## h") && markdown.contains("- i") && markdown.contains("> q"));
}

#[test]
fn a_hidden_details_tag_comes_back_as_its_angle_bracket() {
    assert_eq!(written(&format!("MEMRYDLT{WORD};summary>x")), "<summary>x");
}

#[test]
fn text_that_only_looks_like_a_token_is_kept() {
    let same = [
        "MEMRYHBK0;".to_owned(),
        "MEMRYHBK".to_owned(),
        "MEMRYHBKabc0;".to_owned(),
        format!("MEMRYHBK{WORD}"),
        "MEMRYX".to_owned(),
        "MEMRY".to_owned(),
    ];
    for value in same {
        assert_eq!(written(&format!("a {value} b")), format!("a {value} b"));
    }
}
