//! Port of `maskCodeAcrossLines` (`packages/editor-schema/src/inline/code-mask.ts`):
//! `maskMarkdownCode` for a scan that has to read code as BlockNote's parser
//! does, which differs from CommonMark in two ways.
//!
//! A fence opens on any line of up to three spaces (past its content indent,
//! in a list item) and a run of backticks or tildes, ``` ```a`b ``` included,
//! at the start of a block or flush left, and takes every line to its closer,
//! or to the end of the list item it sits in. A code span is closed by the
//! first run of its length anywhere later in its text, a line break included,
//! so `` `[](u\nv)` `` is code; the text is what `tokenize` hands the inline
//! parser as one block, read left to right as `parseInline` reads it
//! ([`super::code_spans`]). Offsets are UTF-16 units, as in the TypeScript.

use std::collections::HashSet;
use std::sync::LazyLock;

use regex::Regex;

use crate::crdt::markdown_seed::raw_html::scan;
use crate::markdown::frontmatter::js::{is_js_whitespace, js_trim};
use crate::markdown::schema::blocks::block_starts::ends_paragraph_before;
use crate::markdown::schema::code_spans::code_spans_in;
use crate::markdown::shared::empty_lines::JS_WS;
use crate::markdown::shared::markdown_code::mask_markdown_code;
use crate::markdown::shared::markdown_code::ticked_fence::is_thematic_break;

fn re(pattern: &str) -> Regex {
    Regex::new(&pattern.replace("{WS}", JS_WS)).expect("static pattern")
}

/// `tokenize`'s fence opener and closer: the run, then the info string.
static FENCE: LazyLock<Regex> =
    LazyLock::new(|| re(r"^ {0,3}(`{3,}|~{3,})([^\r\u{2028}\u{2029}]*)$"));
static QUOTE_LINE: LazyLock<Regex> = LazyLock::new(|| re(r"^[{WS}]{0,3}>"));
static ATX_HEADING: LazyLock<Regex> =
    LazyLock::new(|| re(r"^#{1,6}[{WS}]+[^\n\r\u{2028}\u{2029}]"));
static SETEXT_UNDERLINE: LazyLock<Regex> = LazyLock::new(|| re(r"^=+[{WS}]*$"));
/// A list item's line: indent, marker, the blanks after it, a task box, rest.
/// `(?!\s)` after the blanks is the greedy run's own end.
static ITEM_LINE: LazyLock<Regex> = LazyLock::new(|| {
    re(r"^([{WS}]*)([-*+]|[0-9]+[.)])([{WS}]+)(\[[ xX]\] )?([^\n\r\u{2028}\u{2029}]*)$")
});
static BARE_MARKER: LazyLock<Regex> =
    LazyLock::new(|| re(r"^[{WS}]*(?:[-*+]|[0-9]+[.)])[ \t]{2,}$"));
static UNDERLINED: LazyLock<Regex> = LazyLock::new(|| re(r"^[=-]+[{WS}]*$"));
static NESTED_ITEM: LazyLock<Regex> = LazyLock::new(|| re(r"^[{WS}]*(?:[-*+]|[0-9]+[.)])[{WS}]+"));

const SPAN_FILL: u16 = 0;
const TICK: u16 = 1;
const TILDE: u16 = 2;

fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

/// `line.length - line.trimStart().length`.
fn indent_of(line: &str) -> usize {
    units(line) - units(line.trim_start_matches(is_js_whitespace))
}

/// The column a list item's own lines start at, and the one its marker is at.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Item {
    indent: usize,
    content: usize,
}

/// `line` past the item's content indent, when it reaches it.
fn in_item(item: Option<Item>, line: &str) -> String {
    match item {
        Some(item) if indent_of(line) >= item.content => {
            let rest: Vec<u16> = line.encode_utf16().skip(item.content).collect();
            String::from_utf16_lossy(&rest)
        }
        _ => line.to_owned(),
    }
}

/// Whether `line` is one of the lines `tokenize` takes into `item`.
fn belongs_to(item: Item, line: &str) -> bool {
    let indent = indent_of(line);
    indent >= item.content || (indent > item.indent && NESTED_ITEM.is_match(line))
}

struct Fence {
    char: char,
    length: usize,
    item: Option<Item>,
}

struct Text {
    from: usize,
    to: usize,
    quote: bool,
    lazy: bool,
}

/// `withoutTagTicks`: the backticks inside each tag the parse hides made text.
fn without_tag_ticks(text: &mut [u16]) {
    let tick = u16::from(b'`');
    if !text.contains(&tick) || !text.contains(&u16::from(b'<')) {
        return;
    }
    let source = String::from_utf16_lossy(text);
    let mut char_starts = Vec::with_capacity(text.len() + 1);
    let mut at = 0;
    for c in source.chars() {
        char_starts.push(at);
        at += c.len_utf16();
    }
    char_starts.push(at);
    for span in scan(&source, true) {
        for unit in &mut text[char_starts[span.start]..char_starts[span.end]] {
            if *unit == tick {
                *unit = TICK;
            }
        }
    }
}

/// `maskCodeAcrossLines`.
pub fn mask_code_across_lines(markdown: &str) -> String {
    let lines: Vec<&str> = markdown.split('\n').collect();
    let mut fence_lines = HashSet::new();
    let mut texts: Vec<(usize, usize)> = Vec::new();
    let mut fence: Option<Fence> = None;
    let mut text: Option<Text> = None;
    let mut item: Option<Item> = None;
    let flush = |text: &mut Option<Text>, texts: &mut Vec<(usize, usize)>| {
        if let Some(text) = text.take() {
            texts.push((text.from, text.to));
        }
    };
    let mut underline = false;
    let mut offset = 0;
    for (index, raw) in lines.iter().enumerate() {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        let start = offset;
        let end = start + units(line);
        offset += units(raw) + 1;
        if underline {
            underline = false;
            continue;
        }
        if js_trim(line).is_empty() {
            if fence.is_some() {
                fence_lines.insert(index);
            } else {
                flush(&mut text, &mut texts);
            }
            continue;
        }
        if item.is_some_and(|item| !belongs_to(item, line)) {
            item = None;
            flush(&mut text, &mut texts);
        }
        if fence
            .as_ref()
            .is_some_and(|f| f.item.is_some_and(|item| !belongs_to(item, line)))
        {
            fence = None;
        }
        if let Some(open) = &fence {
            fence_lines.insert(index);
            let own = in_item(open.item, line);
            if let Some(found) = FENCE.captures(&own)
                && found[1].starts_with(open.char)
                && units(&found[1]) >= open.length
                && js_trim(&found[2]).is_empty()
            {
                fence = None;
            }
            continue;
        }
        let own = in_item(item, line);
        let opener = FENCE.captures(&own);
        let next = lines.get(index + 1).copied();
        let mut opens = opener.is_some() && (text.is_none() || own.starts_with(['`', '~']));
        if opens {
            flush(&mut text, &mut texts);
        } else if let Some(current) = text.as_mut() {
            let stops = if opener.is_some() {
                next.is_some_and(|next| UNDERLINED.is_match(next))
            } else {
                ends_paragraph_before(Some(line), next)
            };
            let ends = if current.quote {
                if QUOTE_LINE.is_match(line) {
                    current.lazy
                } else {
                    stops || is_thematic_break(line)
                }
            } else {
                stops
            };
            if !ends {
                current.to = end;
                if current.quote && !QUOTE_LINE.is_match(line) {
                    current.lazy = true;
                }
                continue;
            }
            opens = opener.is_some() && !current.quote;
            flush(&mut text, &mut texts);
        }
        if opens && let Some(opener) = &opener {
            fence_lines.insert(index);
            fence = Some(Fence {
                char: opener[1].chars().next().unwrap_or('`'),
                length: units(&opener[1]),
                item: if own == line { None } else { item },
            });
            continue;
        }
        let bare = BARE_MARKER.is_match(line) && next.is_some_and(|next| !js_trim(next).is_empty());
        let rule = is_thematic_break(line);
        let head = if rule || bare {
            None
        } else {
            ITEM_LINE.captures(line)
        };
        if let Some(head) = head {
            let task = head.get(4).map(|task| units(task.as_str()));
            let blanks = if task.is_none() && head[5].is_empty() {
                1
            } else {
                units(&head[3])
            };
            let indent = units(&head[1]);
            item = Some(Item {
                indent,
                content: indent + units(&head[2]) + blanks + task.unwrap_or(0),
            });
            texts.push((start, end));
        } else if QUOTE_LINE.is_match(line) {
            text = Some(Text {
                from: start,
                to: end,
                quote: true,
                lazy: false,
            });
        } else if !bare && (rule || ends_paragraph_before(Some(line), next)) {
            texts.push((start, end));
            underline = !rule
                && !ATX_HEADING.is_match(line)
                && SETEXT_UNDERLINE.is_match(next.unwrap_or(""));
        } else {
            text = Some(Text {
                from: start,
                to: end,
                quote: false,
                lazy: false,
            });
        }
    }
    flush(&mut text, &mut texts);

    let mut blanked: Vec<u16> = Vec::with_capacity(markdown.len());
    for (index, line) in lines.iter().enumerate() {
        if index > 0 {
            blanked.push(u16::from(b'\n'));
        }
        if fence_lines.contains(&index) {
            blanked.extend(line.encode_utf16().map(|u| {
                if u == u16::from(b'\r') {
                    u
                } else {
                    u16::from(b' ')
                }
            }));
        } else {
            blanked.extend(line.encode_utf16());
        }
    }
    let mut fenced = blanked.clone();
    without_tag_ticks(&mut fenced);
    let mut spans = Vec::new();
    if fenced.contains(&u16::from(b'`')) {
        for (from, to) in texts {
            code_spans_in(&fenced, from, to, &mut spans);
        }
    }
    for (start, end) in spans {
        for unit in &mut fenced[start..end] {
            if *unit != u16::from(b'\n') {
                *unit = SPAN_FILL;
            }
        }
    }
    for unit in &mut fenced {
        if *unit == u16::from(b'`') {
            *unit = TICK;
        } else if *unit == u16::from(b'~') {
            *unit = TILDE;
        }
    }
    let masked = mask_markdown_code(&String::from_utf16_lossy(&fenced), Default::default());
    let out: Vec<u16> = masked
        .encode_utf16()
        .enumerate()
        .map(|(at, unit)| match unit {
            SPAN_FILL => u16::from(b' '),
            TICK | TILDE => blanked[at],
            other => other,
        })
        .collect();
    String::from_utf16_lossy(&out)
}
