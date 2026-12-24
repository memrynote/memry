//! Where the parser opens a backtick fence whose info string holds a backtick
//! (`opensTickedFence` and `endsBlock` in `packages/shared/src/markdown-code.ts`).

use std::sync::LazyLock;

use regex::Regex;

use crate::markdown::frontmatter::js::{is_js_whitespace, js_trim};
use crate::markdown::shared::empty_lines::JS_WS;

fn compile(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a static pattern")
}

/// `LIST_ITEM`: the parser's list item, a marker, then whitespace.
static LIST_ITEM: LazyLock<Regex> =
    LazyLock::new(|| compile(&format!(r"^[{JS_WS}]*(?:[-*+]|[0-9]+[.)])[{JS_WS}]")));
/// `BARE_ITEM`: a marker alone.
static BARE_ITEM: LazyLock<Regex> = LazyLock::new(|| compile(r"^[ \t]*(?:[-*+]|[0-9]{1,9}[.)])$"));
/// `SETEXT_UNDERLINE`.
static SETEXT_UNDERLINE: LazyLock<Regex> = LazyLock::new(|| compile(&format!(r"^=+[{JS_WS}]*$")));
/// `FENCE`.
static FENCE: LazyLock<Regex> = LazyLock::new(|| compile(r"^ {0,3}(?:`{3,}|~{3,})"));
/// `TABLE_DELIMITER`: a table's delimiter row, as the parser matches it.
static TABLE_DELIMITER: LazyLock<Regex> = LazyLock::new(|| {
    let s = format!("[{JS_WS}]");
    compile(&format!(
        r"^{s}*(?:\|{s}*)?:?-+:?{s}*(?:\|{s}*:?-+:?{s}*)*(?:\|{s}*)?$"
    ))
});
/// `INDENTED_TICKS`.
static INDENTED_TICKS: LazyLock<Regex> = LazyLock::new(|| compile(r"^ {1,3}`"));
/// The fence-line alternative of `ONE_LINE_BLOCK`.
static FENCE_LINE: LazyLock<Regex> =
    LazyLock::new(|| compile(&format!(r"^ {{0,3}}(?:`{{3,}}|~{{3,}})[{JS_WS}]*$")));

/// `#{1,6}(?:\s|$)` at the line's start.
fn is_heading(line: &str) -> bool {
    let hashes = line.bytes().take_while(|b| *b == b'#').count();
    (1..=6).contains(&hashes) && line[hashes..].chars().next().is_none_or(is_js_whitespace)
}

/// `\s{0,3}([-*_])\s*(?:\1\s*){2,}$` at the line's start: a thematic break.
pub(crate) fn is_thematic_break(line: &str) -> bool {
    let mut chars = line.chars().peekable();
    let mut lead = 0;
    while chars.peek().copied().is_some_and(is_js_whitespace) {
        chars.next();
        lead += 1;
    }
    let Some(mark) = chars.next().filter(|c| matches!(c, '-' | '*' | '_')) else {
        return false;
    };
    let mut marks = 1;
    for c in chars {
        if c == mark {
            marks += 1;
        } else if !is_js_whitespace(c) {
            return false;
        }
    }
    lead <= 3 && marks >= 3
}

/// `ONE_LINE_BLOCK`: a heading, a fence's closing line, or a thematic break.
fn is_one_line_block(line: &str) -> bool {
    is_heading(line) || FENCE_LINE.is_match(line) || is_thematic_break(line)
}

/// `QUOTED_ONE_LINE_BLOCK`: `ONE_LINE_BLOCK` but a fence line.
fn is_quoted_one_line_block(line: &str) -> bool {
    is_heading(line) || is_thematic_break(line)
}

fn is_blank(line: &str) -> bool {
    js_trim(line).is_empty()
}

/// Whether the parser opens a backtick fence on `lines[index]` even when its
/// info string holds a backtick: flush left, or up to three spaces in where a
/// block starts. `above` is the line above as the parser reads it, `None` for
/// `lines[index - 1]`.
pub(super) fn opens_ticked_fence(lines: &[&str], index: usize, above: Option<&str>) -> bool {
    let line = lines[index];
    let Some(above) = above.or_else(|| index.checked_sub(1).map(|i| lines[i])) else {
        return true;
    };
    line.starts_with('`')
        || is_blank(above)
        || (INDENTED_TICKS.is_match(line) && ends_block(lines, index, above))
}

/// `endsBlock`: whether the parser starts a block under `above`, the line over
/// `lines[index]`.
fn ends_block(lines: &[&str], index: usize, above: &str) -> bool {
    if is_one_line_block(above) || LIST_ITEM.is_match(above) {
        return true;
    }
    let over = index.checked_sub(2).map(|i| lines[i]);
    if BARE_ITEM.is_match(above) {
        return over.is_none_or(|over| {
            is_blank(over) || LIST_ITEM.is_match(over) || BARE_ITEM.is_match(over)
        });
    }
    if let Some(quoted) = quote_content(above) {
        return is_quoted_one_line_block(quoted) || LIST_ITEM.is_match(quoted);
    }
    if SETEXT_UNDERLINE.is_match(above) {
        return over.is_some_and(|over| {
            !is_blank(over) && !is_one_line_block(over) && !FENCE.is_match(over)
        });
    }
    !lines[index].contains('|') && in_table_body(lines, index - 1)
}

/// Strips one `^[{JS_WS}]{0,3}>[{JS_WS}]?` marker.
fn strip_quote_marker(line: &str) -> Option<&str> {
    let mut chars = line.chars();
    for _ in 0..=3 {
        match chars.next()? {
            '>' => {
                let after = chars.as_str();
                if let Some(c) = after.chars().next().filter(|&c| is_js_whitespace(c)) {
                    return Some(&after[c.len_utf8()..]);
                }
                return Some(after);
            }
            c if is_js_whitespace(c) => continue,
            _ => return None,
        }
    }
    None
}

/// The content of a quote line with every `>` marker taken off, or `None`
/// when the line is no quote.
fn quote_content(line: &str) -> Option<&str> {
    let mut content = None;
    let mut rest = line;
    while let Some(next) = strip_quote_marker(rest) {
        rest = next;
        content = Some(rest);
    }
    content
}

/// Whether `lines[row]` is in a table: it and the lines over it up to the
/// header hold a pipe, and a delimiter row with a header over it is among them.
fn in_table_body(lines: &[&str], row: usize) -> bool {
    let mut at = row;
    while at > 0 && lines[at].contains('|') && lines[at - 1].contains('|') {
        if TABLE_DELIMITER.is_match(lines[at]) {
            return true;
        }
        at -= 1;
    }
    false
}
