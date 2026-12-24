//! Port of `packages/editor-schema/src/blocks/block-starts.ts`: where
//! BlockNote's parser (`markdownToHtml.ts` `tokenize`) starts a block of its
//! own, for the lines a custom block opens on (`>` and `$$`), and the shapes
//! `<details>` markup takes on a line.

use std::sync::LazyLock;

use regex::Regex;

use crate::markdown::frontmatter::js::js_trim;
use crate::markdown::shared::empty_lines::JS_WS;

fn compile(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a static pattern")
}

static QUOTE_LINE: LazyLock<Regex> = LazyLock::new(|| compile(&format!(r"^[{JS_WS}]{{0,3}}>")));
static HEADING: LazyLock<Regex> = LazyLock::new(|| compile(&format!(r"^#{{1,6}}(?:[{JS_WS}]|$)")));
static FENCE: LazyLock<Regex> = LazyLock::new(|| compile(r"^ {0,3}(?:`{3,}|~{3,})"));
/// `^\s{0,3}([-*_])\s*(?:\1\s*){2,}$`, the back reference spelled out.
static RULE: LazyLock<Regex> = LazyLock::new(|| {
    let rule = |c: &str| format!(r"{c}[{JS_WS}]*(?:{c}[{JS_WS}]*){{2,}}");
    compile(&format!(
        r"^[{JS_WS}]{{0,3}}(?:{}|{}|{})$",
        rule("-"),
        rule(r"\*"),
        rule("_")
    ))
});
static LIST_ITEM: LazyLock<Regex> =
    LazyLock::new(|| compile(&format!(r"^[{JS_WS}]*(?:[-*+]|[0-9]+[.)])[{JS_WS}]+")));
/// `TABLE_ROW`: `^\s*\|.+\|\s*$`, `.` stopping at a line terminator.
pub static TABLE_ROW: LazyLock<Regex> = LazyLock::new(|| {
    compile(&format!(
        r"^[{JS_WS}]*\|[^\n\r\u{{2028}}\u{{2029}}]+\|[{JS_WS}]*$"
    ))
});
/// `TABLE_DELIMITER`: `tryParseTable`'s delimiter-row test.
pub static TABLE_DELIMITER: LazyLock<Regex> = LazyLock::new(|| {
    compile(&format!(
        r"^[{JS_WS}]*(?:\|[{JS_WS}]*)?:?-+:?[{JS_WS}]*(?:\|[{JS_WS}]*:?-+:?[{JS_WS}]*)*(?:\|[{JS_WS}]*)?$"
    ))
});
static DASHES: LazyLock<Regex> =
    LazyLock::new(|| compile(&format!(r"^[{JS_WS}]{{0,3}}-+[{JS_WS}]*$")));
static UNDERLINE: LazyLock<Regex> = LazyLock::new(|| compile(&format!(r"^[=-]+[{JS_WS}]*$")));
static COMMENT_OPEN: LazyLock<Regex> =
    LazyLock::new(|| compile(&format!(r"^[{JS_WS}]{{0,3}}<!--")));
static INDENTED: LazyLock<Regex> = LazyLock::new(|| compile(&format!(r"^[{JS_WS}]+[^{JS_WS}]")));

fn is_line_terminator(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// `DETAILS_LINE_TAIL` to the end of `rest`: `[ \t]*` or `<br>.*`.
fn is_details_line_tail(rest: &str) -> bool {
    rest.chars().all(|c| c == ' ' || c == '\t')
        || rest
            .strip_prefix("<br>")
            .is_some_and(|after| !after.contains(is_line_terminator))
}

/// Where one `DETAILS_MARKUP` that opens `text` ends, when the rest of `text`
/// is a `DETAILS_LINE_TAIL` (`with_tail`) or nothing.
///
/// `DETAILS_MARKUP` is `<details(?:\s[^>]*)?>|<summary>(?=.*$).*<\/summary>(?=[ \t]*$|<br>)|<\/details>`:
/// a summary ends at its last `</summary>` the tail or the line's end can follow.
pub fn details_markup_end(text: &str, with_tail: bool) -> Option<usize> {
    let tail_ok = |end: usize| {
        let rest = &text[end..];
        if with_tail {
            is_details_line_tail(rest)
        } else {
            rest.is_empty()
        }
    };
    if let Some(rest) = text.strip_prefix("<details") {
        let close = rest.find('>')?;
        let attributes = &rest[..close];
        let shaped = attributes.is_empty()
            || attributes
                .chars()
                .next()
                .is_some_and(crate::markdown::frontmatter::js::is_js_whitespace);
        let end = "<details".len() + close + 1;
        return (shaped && tail_ok(end)).then_some(end);
    }
    if let Some(rest) = text.strip_prefix("<summary>") {
        if rest.contains(is_line_terminator) {
            return None;
        }
        let start = "<summary>".len();
        return rest
            .rmatch_indices("</summary>")
            .map(|(at, _)| start + at + "</summary>".len())
            .find(|&end| {
                let after = &text[end..];
                (after.chars().all(|c| c == ' ' || c == '\t') || after.starts_with("<br>"))
                    && tail_ok(end)
            });
    }
    let end = "</details>".len();
    (text.starts_with("</details>") && tail_ok(end)).then_some(end)
}

/// `^(?:DETAILS_MARKUP)DETAILS_LINE_TAIL$`
pub fn is_details_markup_line_with_tail(line: &str) -> bool {
    details_markup_end(line, true).is_some()
}

/// `opensBlock`: true when `lines[i]` opens a block, `first` being the first
/// line the same parse reads (the lines above it belong to blocks already
/// claimed).
pub fn opens_block(lines: &[String], i: usize, first: usize) -> bool {
    if i <= first {
        return true;
    }
    let above = &lines[i - 1];
    if QUOTE_LINE.is_match(&lines[i]) {
        return !QUOTE_LINE.is_match(above);
    }
    if js_trim(above).is_empty()
        || HEADING.is_match(above)
        || FENCE.is_match(above)
        || RULE.is_match(above)
    {
        return true;
    }
    // An item's own lines are indented past its marker; a line flush left ends it.
    let mut item = i - 1;
    while item > first && INDENTED.is_match(&lines[item]) {
        item -= 1;
    }
    if LIST_ITEM.is_match(&lines[item]) {
        return true;
    }
    // A table runs on while each line holds a pipe.
    let mut row = i - 1;
    while row > first && lines[row].contains('|') {
        if TABLE_DELIMITER.is_match(&lines[row]) && lines[row - 1].contains('|') {
            return true;
        }
        row -= 1;
    }
    false
}

/// `endsParagraphBefore`: true when BlockNote ends a paragraph before `line`.
/// A dashed rule is left out: under a paragraph it is a setext underline.
pub fn ends_paragraph_before(line: Option<&str>, next: Option<&str>) -> bool {
    let Some(line) = line else {
        return true;
    };
    if js_trim(line).is_empty() {
        return true;
    }
    if DASHES.is_match(line) {
        return false;
    }
    if next.is_some_and(|next| UNDERLINE.is_match(next)) {
        return true;
    }
    HEADING.is_match(line)
        || FENCE.is_match(line)
        || QUOTE_LINE.is_match(line)
        || RULE.is_match(line)
        || LIST_ITEM.is_match(line)
        || TABLE_ROW.is_match(line)
        || COMMENT_OPEN.is_match(line)
}
