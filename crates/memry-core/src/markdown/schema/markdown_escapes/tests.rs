use serde_json::{Value as Json, json};

use super::escape_markdown_text;
use crate::markdown::schema::callout_types::CalloutTypes;

fn escaped(items: Json, block_type: Option<&str>) -> Json {
    let items = items.as_array().cloned().unwrap_or_default();
    Json::Array(escape_markdown_text(&items, block_type, &CalloutTypes::default()).unwrap())
}

#[test]
fn escapes_only_what_would_read_back_as_markup() {
    let out = escaped(
        json!([{"type": "text", "text": "a *x* b and 2 * 3", "styles": {}}]),
        Some("paragraph"),
    );
    assert_eq!(out[0]["text"], "a \\*x\\* b and 2 * 3");
}

#[test]
fn a_cell_writes_breaks_as_br_and_escapes_backticks() {
    let out = escaped(
        json!([{"type": "text", "text": "a\nb `c", "styles": {}}]),
        None,
    );
    assert_eq!(out[0]["text"], "a<br>b \\`c");
}

#[test]
fn line_openers_are_escaped_at_each_line_start() {
    let out = escaped(
        json!([{"type": "text", "text": "# no\n- no\n1. no", "styles": {}}]),
        Some("paragraph"),
    );
    assert_eq!(out[0]["text"], "\\# no\n\\- no\n1\\. no");
}

fn link(text: &str) -> Json {
    json!([{"type": "link", "href": "https://x",
        "content": [{"type": "text", "text": text, "styles": {}}]}])
}

#[test]
fn escape_of_link_text_with_many_code_spans_stays_linear() {
    // Code spans after emoji and CJK sit at UTF-16 offsets past their char offsets.
    let out = escaped(link("🙂 `a*b` 漢 *c* `d`"), Some("paragraph"));
    assert_eq!(out[0]["content"][0]["text"], "🙂 `a*b` 漢 \\*c\\* `d`");

    let text = "`a` ".repeat(10_000);
    let started = std::time::Instant::now();
    let out = escaped(link(&text), Some("paragraph"));
    let elapsed = started.elapsed();
    assert_eq!(out[0]["content"][0]["text"], text.as_str());
    // timing-bound: the quadratic offset scan this replaced took 18 s on
    // 10,000 spans in a debug build, the linear one a fraction of a second.
    assert!(elapsed < std::time::Duration::from_secs(5), "{elapsed:?}");
}
