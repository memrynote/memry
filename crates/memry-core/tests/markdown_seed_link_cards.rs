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
            // A kept `[[link]]` line is promoted like any other (§12.1.1.4),
            // and the node writes the same line back.
            [SeedInline::WikiLink(link)] if link.alias.is_empty() => format!("[[{}]]", link.target),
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

/// `serde_json` and `JSON.parse` differ in more places than a list can hold
/// (a 400-digit integer is `Infinity` in `JSON.parse`), so any JSON `serde_json`
/// refuses stays a line of its block, whatever the reason.
#[test]
fn any_json_serde_refuses_keeps_its_lines_literal() {
    let huge = format!(
        r#"<!-- link-card:{{"cover":true,"x":{}}} -->"#,
        "9".repeat(400)
    );
    for marker in [huge.as_str(), r#"<!-- link-card:{"cover":tru} -->"#] {
        let markdown = format!("{marker}\n[[Target]]");
        assert_eq!(literal_lines(&markdown), [marker, "[[Target]]"]);
    }
}

/// A comment that never closes is no comment: desktop keeps its text.
#[test]
fn an_unclosed_link_card_comment_is_text() {
    for markdown in [
        "a <!-- link-card:{",
        r#"text <!-- link-card:{"size":"small"} unfinished"#,
    ] {
        assert_eq!(literal_lines(markdown), [markdown]);
    }
}

/// The seed sets a marker line aside under a placeholder while it walks the
/// comments. A `%%` comment around the line would hold that placeholder, and
/// the user's text would come out spelling it, so the text stays literal.
#[test]
fn a_marker_line_inside_a_comment_keeps_the_whole_text_literal() {
    let markdown = "%%\n<!-- link-card:{\"cover\":true} -->\n[[A]]\n%%";
    let planned = plan(markdown);
    assert_eq!(planned.fallbacks.len(), 1);
    assert_eq!(
        literal_lines(markdown),
        ["%%", "<!-- link-card:{\"cover\":true} -->", "[[A]]", "%%"]
    );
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
