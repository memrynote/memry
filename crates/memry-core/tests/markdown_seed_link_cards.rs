//! The link-card marker line where the seed cannot tell what desktop builds.
//! The block keeps its lines as literal text, so no byte is lost, and the plan
//! says so. The shapes the seed builds are in the `markdown-seed` vectors.

use memry_core::crdt::markdown_seed::{SeedInline, plan};

fn literal_lines(markdown: &str) -> Vec<String> {
    let planned = plan(markdown);
    assert!(!planned.fallbacks.is_empty(), "{markdown:?}");
    planned
        .blocks
        .iter()
        .map(|block| match block.content.as_slice() {
            [SeedInline::Text { text, .. }] => text.clone(),
            other => panic!("{markdown:?}: not one literal run: {other:?}"),
        })
        .collect()
}

/// A marker whose JSON `serde_json` refuses but `JSON.parse` may accept is not
/// told apart from a valid one, so it stays a line above its link.
#[test]
fn json_the_port_cannot_read_keeps_its_lines_literal() {
    for marker in [
        r#"<!-- link-card:{"cover":true,"x":"\ud800"} -->"#,
        r#"<!-- link-card:{"cover":true,"x":1e999} -->"#,
    ] {
        let markdown = format!("{marker}\n[[Target]]");
        assert_eq!(literal_lines(&markdown), [marker, "[[Target]]"], "{marker}");
    }
}

/// A marker above another comment line is a marker for desktop, which sets the
/// link under the comment. The seed builds no `<!--` comment, so it keeps the
/// lines.
#[test]
fn a_marker_above_another_html_comment_keeps_its_lines_literal() {
    let markdown = "<!-- link-card:{\"size\":\"small\"} -->\n<!-- note -->\n[[Target]]";
    assert_eq!(
        literal_lines(markdown),
        [
            "<!-- link-card:{\"size\":\"small\"} -->",
            "<!-- note -->",
            "[[Target]]"
        ]
    );
}

/// A comment that crosses lines changes the lines desktop reads.
#[test]
fn a_link_card_comment_crossing_lines_keeps_the_whole_text_literal() {
    let markdown = "<!-- link-card:{\"cover\":true}\n-->\n[[Target]]";
    assert_eq!(
        literal_lines(markdown),
        ["<!-- link-card:{\"cover\":true}", "-->", "[[Target]]"]
    );
}
