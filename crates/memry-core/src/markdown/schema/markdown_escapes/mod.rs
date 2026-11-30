//! Port of `inline/markdown-escapes.ts`: backslash escapes for the text
//! BlockNote's markdown writer copies as it is. A character is escaped only
//! where the parser could read it as markup, judged on the block as the
//! writer spells it, so text that holds none keeps its bytes. A line break in
//! a table cell or a heading, at a block's edge, or in a run of three or more
//! is written `<br>`. A tag the editor does not handle, spelled whole on one
//! line, is written as it is, and nothing inside it pairs with a mark outside
//! it; a tag the editor handles is written with its `<` escaped (`\<b>x\</b>`).
//!
//! Offsets count chars. The TypeScript counts UTF-16 units, but every test
//! here reads one ASCII char or JavaScript's ASCII `\w`, so the two agree.

mod block_opener;
mod cut_tags;

use std::collections::HashSet;

use serde_json::{Map, Value as Json};

use super::blocks::callout::spells_callout_marker;
use super::callout_types::CalloutTypes;
use super::emphasis_runs::split_newline_runs;
use super::emphasis_spell::spells_runs_with_underscores;
use super::link_code_spans::code_span_ranges;
use crate::crdt::markdown_seed::raw_html::spelled_tags;
use crate::markdown::convert::ConvertError;
use block_opener::block_opener;
use cut_tags::unmark_cut_tags;

/// The characters the parser's `tryBackslashEscape` accepts after a backslash.
const ESCAPABLE: &str = "\\`*_{}[]()#+-.!~|>";

/// Blocks whose text is literal: nothing in them is markup.
const LITERAL_BLOCKS: [&str; 2] = ["codeBlock", "diagram"];

/// Blocks whose lines open blocks of their own.
const LINE_BLOCKS: [&str; 7] = [
    "paragraph",
    "quote",
    "callout",
    "bulletListItem",
    "numberedListItem",
    "checkListItem",
    "toggleListItem",
];

/// Stands in for a node the writer spells with none of the characters below.
const NODE: char = '\u{FFFC}';

struct Segment {
    /// Where the text starts in the block's spelling.
    at: usize,
    text: Vec<char>,
    in_link: bool,
}

#[derive(Default)]
struct Spelling {
    spelling: Vec<char>,
    segments: Vec<Segment>,
    /// The offsets of the marks' delimiters, which the writer moves past an edge break.
    delimiters: HashSet<usize>,
    /// The closing ones, and each link's `](href)`.
    closers: HashSet<usize>,
    /// The offsets inside a tag spelled whole, which are written as they are.
    verbatim: HashSet<usize>,
    /// The offsets of the `<` of a tag the editor handles, which is written `\<`.
    tag_starts: HashSet<usize>,
}

struct Place {
    line_block: bool,
    /// A table cell or a heading: one line, so a break is written `<br>`.
    one_line: bool,
    cell: bool,
    paragraph: bool,
}

fn text_str(item: &Json) -> Option<&str> {
    item.get("text").and_then(Json::as_str)
}

fn is_code(item: &Json) -> bool {
    item.get("styles").and_then(|s| s.get("code")) == Some(&Json::Bool(true))
}

fn style_on(item: &Json, name: &str) -> bool {
    item.get("styles").and_then(|s| s.get(name)) == Some(&Json::Bool(true))
}

fn link_content(item: &Json) -> Option<&Vec<Json>> {
    (item.get("type").and_then(Json::as_str) == Some("link"))
        .then(|| item.get("content").and_then(Json::as_array))
        .flatten()
}

fn is_text_item(item: &Json) -> bool {
    item.get("type").and_then(Json::as_str) == Some("text") && text_str(item).is_some()
}

impl Spelling {
    fn delimit(&mut self, delimiter: &str, closing: bool) {
        for c in delimiter.chars() {
            self.delimiters.insert(self.spelling.len());
            if closing {
                self.closers.insert(self.spelling.len());
            }
            self.spelling.push(c);
        }
    }

    fn walk(&mut self, list: &[Json], in_link: bool) {
        for item in list {
            if is_text_item(item) {
                let text = text_str(item).unwrap_or("");
                if is_code(item) {
                    self.spelling.extend(['`', NODE, '`']);
                    continue;
                }
                let bold = if style_on(item, "bold") { "**" } else { "" };
                let italic = if style_on(item, "italic") { "*" } else { "" };
                let strike = if style_on(item, "strike") { "~~" } else { "" };
                self.delimit(&format!("{bold}{italic}{strike}"), false);
                let segment_text = text;
                let text: Vec<char> = text.chars().collect();
                self.segments.push(Segment {
                    at: self.spelling.len(),
                    text: text.clone(),
                    in_link,
                });
                // A tag is no markup to the characters around it: it stands as nodes do.
                let mut last = 0;
                for span in spelled_tags(&segment_text) {
                    self.spelling.extend(&text[last..span.start]);
                    let from = self.spelling.len();
                    self.spelling.extend((span.start..span.end).map(|_| NODE));
                    self.verbatim.extend(from..self.spelling.len());
                    if span.escaped {
                        self.tag_starts.insert(from);
                    }
                    last = span.end;
                }
                self.spelling.extend(&text[last..]);
                self.delimit(&format!("{strike}{italic}{bold}"), true);
            } else if let Some(content) = link_content(item) {
                self.spelling.push('[');
                self.walk(content, true);
                let href = item.get("href").and_then(Json::as_str).unwrap_or("");
                for c in format!("]({href})").chars() {
                    self.closers.insert(self.spelling.len());
                    self.spelling.push(c);
                }
            } else {
                self.spelling.push(NODE);
            }
        }
    }
}

/// `spell`: the block as the writer spells it, near enough to tell markup.
fn spell(items: &[Json]) -> Spelling {
    let mut block = Spelling::default();
    block.walk(items, false);
    block
}

fn is_space(c: Option<char>) -> bool {
    matches!(c, None | Some(' ' | '\t'))
}

fn is_word(c: Option<char>) -> bool {
    c.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// `flanks`: whether the `*` or `_` at `at` could open, and could close, a span.
fn flanks(spelling: &[char], at: usize) -> (bool, bool) {
    let prev = at.checked_sub(1).map(|p| spelling[p]);
    let next = spelling.get(at + 1).copied();
    let intraword = spelling[at] == '_' && is_word(prev) && is_word(next);
    (!is_space(next) && !intraword, at > 0 && !is_space(prev))
}

/// What `pairs` asks of every other `*` or `_`: the first that could open and
/// the last that could close. `pairs` in the TypeScript scans the block per
/// character; these bounds answer the same question in one pass.
struct PairBounds {
    first_open: [Option<usize>; 2],
    last_close: [Option<usize>; 2],
    /// The first and last backtick, and the first `[`, for the same reason.
    first_tick: Option<usize>,
    last_tick: Option<usize>,
    first_bracket: Option<usize>,
}

fn pair_slot(c: char) -> usize {
    usize::from(c == '_')
}

impl PairBounds {
    fn of(spelling: &[char]) -> Self {
        let mut bounds = Self {
            first_open: [None; 2],
            last_close: [None; 2],
            first_tick: spelling.iter().position(|&c| c == '`'),
            last_tick: spelling.iter().rposition(|&c| c == '`'),
            first_bracket: spelling.iter().position(|&c| c == '['),
        };
        for (at, &c) in spelling.iter().enumerate() {
            if c != '*' && c != '_' {
                continue;
            }
            let (open, close) = flanks(spelling, at);
            let slot = pair_slot(c);
            if open && bounds.first_open[slot].is_none() {
                bounds.first_open[slot] = Some(at);
            }
            if close {
                bounds.last_close[slot] = Some(at);
            }
        }
        bounds
    }

    /// `pairs`: whether the `*` or `_` at `at` has a partner it could pair with.
    fn pairs(&self, spelling: &[char], at: usize) -> bool {
        let (open, close) = flanks(spelling, at);
        let slot = pair_slot(spelling[at]);
        (open && self.last_close[slot].is_some_and(|i| i > at))
            || (close && self.first_open[slot].is_some_and(|i| i < at))
    }
}

/// `lineOpeners`: the offsets that open a block at a line start, past the
/// closers of a run that ended in the break before it.
fn line_openers(block: &Spelling, place: &Place) -> HashSet<usize> {
    let mut out = HashSet::new();
    if !place.line_block {
        return out;
    }
    let spelling = &block.spelling;
    let mut start = 0;
    loop {
        let end = spelling[start..]
            .iter()
            .position(|&c| c == '\n')
            .map(|i| start + i);
        let mut from = start;
        while block.closers.contains(&from) {
            from += 1;
        }
        let line_end = end.unwrap_or(spelling.len());
        let line = spelling.get(from..line_end).unwrap_or(&[]);
        if let Some(opener) = block_opener(line, start > 0) {
            out.insert(from + opener);
        }
        match end {
            Some(end) => start = end + 1,
            None => return out,
        }
    }
}

/// `unclosedWikiOpeners`: the offsets of each `[[` with no `]]` after it.
fn unclosed_wiki_openers(spelling: &[char]) -> Vec<usize> {
    let last_close = spelling
        .windows(2)
        .rposition(|w| w[0] == ']' && w[1] == ']');
    let mut out = Vec::new();
    let mut at = 0;
    while at + 1 < spelling.len() {
        if spelling[at] == '[' && spelling[at + 1] == '[' {
            if last_close.is_none_or(|close| close < at + 2) {
                out.extend([at, at + 1]);
            }
            at += 2;
        } else {
            at += 1;
        }
    }
    out
}

/// `unwritableBreak` for every offset: whether a newline there sits where the
/// writer has no spelling for it (the block's start or end, or a run of three
/// or more). Each run of newlines and delimiters is measured once.
fn unwritable_breaks(block: &Spelling, paragraph: bool) -> HashSet<usize> {
    let spelling = &block.spelling;
    let passes = |i: usize| spelling[i] == '\n' || block.delimiters.contains(&i);
    let mut out = HashSet::new();
    let mut start = 0;
    while start < spelling.len() {
        if !passes(start) {
            start += 1;
            continue;
        }
        let mut end = start;
        while end < spelling.len() && passes(end) {
            end += 1;
        }
        let run = spelling[start..end].iter().filter(|&&c| c == '\n').count();
        let unwritable = if start == 0 {
            !paragraph || run > 1 || end == spelling.len()
        } else {
            end == spelling.len() || run >= 3
        };
        if unwritable {
            out.extend((start..end).filter(|&i| spelling[i] == '\n'));
        }
        start = end;
    }
    out
}

/// `isMarkup`: whether the character at `at` would be read as markup.
fn is_markup(
    block: &Spelling,
    bounds: &PairBounds,
    at: usize,
    segment: &Segment,
    place: &Place,
) -> bool {
    let spelling = &block.spelling;
    let next = spelling.get(at + 1).copied();
    match spelling[at] {
        // A backslash before a newline, or one ending the block, is a break;
        // the reader takes one before an escaped tag as its escape.
        '\\' => {
            next.is_none_or(|n| n == '\n' || ESCAPABLE.contains(n))
                || block.tag_starts.contains(&(at + 1))
        }
        '`' => place.cell || bounds.first_tick != Some(at) || bounds.last_tick != Some(at),
        '*' | '_' => bounds.pairs(spelling, at),
        '~' => (at > 0 && spelling[at - 1] == '~') || next == Some('~'),
        '[' => segment.in_link,
        ']' => {
            segment.in_link || (next == Some('(') && bounds.first_bracket.is_some_and(|b| b < at))
        }
        '!' => {
            // A run that continues into a link is written around it.
            let mut after = at + 1;
            while block.delimiters.contains(&after) {
                after += 1;
            }
            spelling.get(after) == Some(&'[')
        }
        _ => false,
    }
}

/// The UTF-16 offset of each char of `text`, for mapping `code_span_ranges`
/// onto chars.
fn unit_offsets(text: &[char]) -> Vec<usize> {
    text.iter()
        .scan(0, |units, c| {
            let at = *units;
            *units += c.len_utf16();
            Some(at)
        })
        .collect()
}

struct Escaper<'a> {
    block: &'a Spelling,
    bounds: PairBounds,
    place: Place,
    breaks: HashSet<usize>,
}

impl Escaper<'_> {
    /// `escapeSegment`.
    fn segment(&self, segment: &Segment, forced: &HashSet<usize>) -> String {
        let mut keep = HashSet::new();
        if segment.in_link {
            let text: String = segment.text.iter().collect();
            let offsets = unit_offsets(&segment.text);
            let char_at = |unit: usize| offsets.partition_point(|&u| u < unit);
            for (at, length) in code_span_ranges(&text) {
                let from = char_at(at);
                let to = char_at(at + length);
                keep.extend((from..to).map(|i| segment.at + i));
            }
        }
        let mut out = String::new();
        for (i, &c) in segment.text.iter().enumerate() {
            let at = segment.at + i;
            let tag = c == '\n'
                && (self.place.one_line || (self.place.line_block && self.breaks.contains(&at)));
            if tag {
                out.push_str("<br>");
            } else if self.block.tag_starts.contains(&at) {
                out.push('\\');
                out.push(c);
            } else if self.block.verbatim.contains(&at) {
                out.push(c);
            } else if !keep.contains(&at)
                && (forced.contains(&at)
                    || is_markup(self.block, &self.bounds, at, segment, &self.place))
            {
                out.push('\\');
                out.push(c);
            } else {
                out.push(c);
            }
        }
        out
    }
}

/// `spacedCodeLine`: the parser strips one space off each end of a code span
/// that has one at both, so ` b ` is written with a second.
fn spaced_code_line(line: &str) -> String {
    let spaced = line.len() >= 2 && line.starts_with(' ') && line.ends_with(' ');
    if spaced && line.chars().any(|c| c != ' ') {
        format!(" {line} ")
    } else {
        line.to_owned()
    }
}

/// `codeBreaksApart`: each code run's breaks taken out into text runs of
/// their own, which the writer spells outside the backticks.
fn code_breaks_apart(items: &[Json]) -> Vec<Json> {
    let mut out = Vec::new();
    for item in items {
        let text = text_str(item).filter(|t| t.contains('\n'));
        let (Some(text), true) = (
            text,
            item.get("type").and_then(Json::as_str) == Some("text") && is_code(item),
        ) else {
            out.push(item.clone());
            continue;
        };
        let mut styles: Map<String, Json> = item
            .get("styles")
            .and_then(Json::as_object)
            .cloned()
            .unwrap_or_default();
        styles.shift_remove("code");
        for part in split_newline_runs(text)
            .into_iter()
            .filter(|p| !p.is_empty())
        {
            let mut piece = item.clone();
            piece["text"] = Json::String(part.to_owned());
            if part.starts_with('\n') {
                piece["styles"] = Json::Object(styles.clone());
            }
            out.push(piece);
        }
    }
    out
}

/// `escapeItems`: each text run's text replaced by the next of `escaped`.
fn escape_items(items: &[Json], escaped: &mut std::vec::IntoIter<String>) -> Vec<Json> {
    items
        .iter()
        .map(|item| {
            let mut next = item.clone();
            if is_text_item(item) {
                let text = text_str(item).unwrap_or("");
                next["text"] = Json::String(if is_code(item) {
                    text.split('\n')
                        .map(spaced_code_line)
                        .collect::<Vec<_>>()
                        .join("\n")
                } else {
                    escaped.next().unwrap_or_default()
                });
            } else if let Some(content) = link_content(item) {
                next["content"] = Json::Array(escape_items(content, escaped));
            }
            next
        })
        .collect()
}

/// `escapeMarkdownText`: `items` of a block of type `block_type` (`None` for a
/// table cell), escaped for the markdown writer.
pub fn escape_markdown_text(
    list: &[Json],
    block_type: Option<&str>,
    callout_types: &CalloutTypes,
) -> Result<Vec<Json>, ConvertError> {
    if block_type.is_some_and(|t| LITERAL_BLOCKS.contains(&t)) {
        return Ok(list.to_vec());
    }
    let items = unmark_cut_tags(code_breaks_apart(list));
    let cell = block_type.is_none();
    let place = Place {
        line_block: block_type.is_some_and(|t| LINE_BLOCKS.contains(&t)),
        one_line: cell || block_type == Some("heading"),
        cell,
        paragraph: block_type == Some("paragraph"),
    };
    let block = spell(&items);
    let mut forced = line_openers(&block, &place);
    let first_line: String = block.spelling.iter().take_while(|&&c| c != '\n').collect();
    let only_line = first_line.chars().count() == block.spelling.len();
    if spells_callout_marker(
        block_type.unwrap_or(""),
        &first_line,
        only_line,
        callout_types,
    ) {
        forced.insert(0);
    }
    if cell {
        forced.extend(unclosed_wiki_openers(&block.spelling));
    }
    let escaper = Escaper {
        block: &block,
        bounds: PairBounds::of(&block.spelling),
        breaks: unwritable_breaks(&block, place.paragraph),
        place,
    };
    let escape = |forced: &HashSet<usize>| {
        let texts: Vec<String> = block
            .segments
            .iter()
            .map(|segment| escaper.segment(segment, forced))
            .collect();
        escape_items(&items, &mut texts.into_iter())
    };
    let escaped = escape(&forced);
    // An underscore delimiter pairs with any bare `_` in its block.
    if !spells_runs_with_underscores(&escaped)? {
        return Ok(escaped);
    }
    for segment in &block.segments {
        let underscores = segment.text.iter().enumerate().filter(|(_, c)| **c == '_');
        let bare = underscores.filter(|(i, _)| !block.verbatim.contains(&(segment.at + i)));
        forced.extend(bare.map(|(i, _)| segment.at + i));
    }
    Ok(escape(&forced))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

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
}
