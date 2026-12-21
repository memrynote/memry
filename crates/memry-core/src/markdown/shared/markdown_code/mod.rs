//! Port of `packages/shared/src/markdown-code.ts`: one line-by-line pass that
//! hands fenced code, code spans and comments to a visitor.

use crate::markdown::frontmatter::js::js_trim;
use crate::markdown::shared::empty_lines::is_table_row_line;
use crate::markdown::shared::markdown_fences::FenceTracker;

mod block_lines;
mod review;
pub(crate) mod ticked_fence;
mod ticks;
pub use review::review_mask;

use block_lines::{is_container_start, is_html_block_comment};

use ticked_fence::opens_ticked_fence;
use ticks::{TickRuns, next_tick, tick_run_end};

/// `LegacyReading`: how an earlier build read the note, for a source recorded
/// beside a document that build made. `tables`: a table row's cells split on a
/// code span's pipe, as builds before lossless blocks did. `html`: as builds
/// before raw HTML stayed text did: a code span is a run closed by the next
/// run of exactly its length, a backslash does not stop a backtick opening
/// one, every `</span>` closes a coloured span, and the tags the editor has no
/// node for are dropped.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LegacyReading {
    pub tables: bool,
    pub html: bool,
}

/// What the pass does with each construct it recognises.
pub(crate) trait Visitor {
    fn reviews(&self) -> bool {
        false
    }
    /// A line of a fenced or indented code block.
    fn code_line(&mut self, line: &str) -> String;
    fn code_span(&mut self, source: &str) -> String;
    /// The backticks of a run that come before the span the parser retries
    /// into: text.
    fn skipped_ticks(&mut self, ticks: &str) -> String {
        ticks.to_owned()
    }
    /// A comment opener that is text: it never closes, or is cut off by a fence or a cell.
    fn text_open(&mut self, open: &str) -> String;
    /// A whole comment, line breaks included. `closed` is false for an HTML
    /// comment still open at the end of the note.
    fn comment(
        &mut self,
        source: &str,
        closed: bool,
        whole_line: bool,
        block_goes_on: bool,
    ) -> String;
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn may_hold_code(markdown: &str) -> bool {
    markdown.contains('`')
        || markdown.contains("~~~")
        || line_starts(markdown).any(|at| is_indented(&markdown[at..]))
}

/// Offsets JS `^` with the `m` flag matches at.
fn line_starts(text: &str) -> impl Iterator<Item = usize> + '_ {
    std::iter::once(0).chain(text.char_indices().filter_map(|(at, c)| {
        matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}').then_some(at + c.len_utf8())
    }))
}

/// `INDENTED`: four columns of indent, a tab counting as the rest of its stop.
fn is_indented(line: &str) -> bool {
    let spaces = line.bytes().take_while(|b| *b == b' ').count();
    spaces >= 4 || (spaces <= 3 && line[spaces..].starts_with('\t'))
}

/// `blankMarkdownCode`: code blanked, comments kept.
pub fn blank_markdown_code(markdown: &str) -> String {
    struct Blank;
    impl Visitor for Blank {
        fn code_line(&mut self, _line: &str) -> String {
            String::new()
        }
        fn code_span(&mut self, _source: &str) -> String {
            " ".to_owned()
        }
        fn text_open(&mut self, open: &str) -> String {
            open.to_owned()
        }
        fn comment(&mut self, source: &str, _: bool, _: bool, _: bool) -> String {
            source.to_owned()
        }
    }
    if !may_hold_code(markdown) {
        return markdown.to_owned();
    }
    walk_markdown(markdown, LegacyReading::default(), &mut Blank)
}

/// `maskMarkdownCode`: code blanked to spaces of the same UTF-16 length.
pub fn mask_markdown_code(markdown: &str, legacy: LegacyReading) -> String {
    struct Mask;
    impl Visitor for Mask {
        fn code_line(&mut self, line: &str) -> String {
            " ".repeat(utf16_len(line))
        }
        fn code_span(&mut self, source: &str) -> String {
            " ".repeat(utf16_len(source))
        }
        fn skipped_ticks(&mut self, ticks: &str) -> String {
            " ".repeat(ticks.len())
        }
        fn text_open(&mut self, open: &str) -> String {
            open.to_owned()
        }
        fn comment(&mut self, source: &str, _: bool, _: bool, _: bool) -> String {
            source.to_owned()
        }
    }
    if !may_hold_code(markdown) {
        return markdown.to_owned();
    }
    walk_markdown(markdown, legacy, &mut Mask)
}

/// `stripMarkdownComments`.
pub fn strip_markdown_comments(markdown: &str) -> String {
    replace_markdown_comments(
        markdown,
        &mut |_, _, _| String::new(),
        "<!--",
        "<!--",
        LegacyReading::default(),
    )
}

/// `replaceMarkdownComments`: every closed comment outside code replaced by
/// `replace(source, whole_line, block_goes_on)`. A `<!--` read as text, or one
/// that never closes, becomes `text_open`, except one that never closes and
/// opens an HTML block, which becomes `unclosed_open`. The TypeScript default
/// for both is `<!--`. `legacy` reads the note as an earlier build did.
pub fn replace_markdown_comments(
    markdown: &str,
    replace: &mut dyn FnMut(&str, bool, bool) -> String,
    text_open: &str,
    unclosed_open: &str,
    legacy: LegacyReading,
) -> String {
    struct Replace<'a> {
        replace: &'a mut dyn FnMut(&str, bool, bool) -> String,
        text_open: &'a str,
        unclosed_open: &'a str,
    }
    impl Visitor for Replace<'_> {
        fn code_line(&mut self, line: &str) -> String {
            line.to_owned()
        }
        fn code_span(&mut self, source: &str) -> String {
            source.to_owned()
        }
        fn text_open(&mut self, open: &str) -> String {
            if open == "<!--" {
                self.text_open.to_owned()
            } else {
                open.to_owned()
            }
        }
        fn comment(
            &mut self,
            source: &str,
            closed: bool,
            whole_line: bool,
            block_goes_on: bool,
        ) -> String {
            if closed {
                (self.replace)(source, whole_line, block_goes_on)
            } else {
                let opener = if block_goes_on {
                    self.unclosed_open
                } else {
                    self.text_open
                };
                format!("{opener}{}", &source["<!--".len()..])
            }
        }
    }
    if !markdown.contains("<!--") && !markdown.contains("%%") {
        return markdown.to_owned();
    }
    walk_markdown(
        markdown,
        legacy,
        &mut Replace {
            replace,
            text_open,
            unclosed_open,
        },
    )
}

#[derive(Clone, Copy)]
struct CommentForm {
    open: &'static str,
    close: &'static str,
    prose_only: bool,
}

const REVIEW: CommentForm = CommentForm {
    open: "{>>",
    close: "<<}",
    prose_only: false,
};

const COMMENT_FORMS: [CommentForm; 3] = [
    CommentForm {
        open: "<!--",
        close: "-->",
        prose_only: false,
    },
    CommentForm {
        open: "%%",
        close: "%%",
        prose_only: true,
    },
    REVIEW,
];

#[derive(Clone, Copy)]
struct CommentClose {
    line: usize,
    end: usize,
}

enum Later {
    Text,
    Close(CommentClose),
    Open,
}

struct Pending {
    prefix: String,
    source: String,
    close: Option<CommentClose>,
    html_block: bool,
    opens_block: bool,
    /// The parser's text of the line before the comment, which it reads as one word.
    seen: String,
}

fn without_cr(line: &str) -> &str {
    line.strip_suffix('\r').unwrap_or(line)
}

fn index_outside_code_spans(line: &str, marker: &str, legacy_html: bool) -> Option<usize> {
    let mut ticks: Option<TickRuns> = None;
    let mut i = 0;
    loop {
        let at = line[i..].find(marker).map(|n| i + n);
        let tick = next_tick(line, i, legacy_html);
        let (Some(a), Some(tick)) = (at, tick) else {
            return at;
        };
        if a < tick {
            return at;
        }
        let runs = ticks.get_or_insert_with(|| TickRuns::new(line, legacy_html));
        i = runs
            .span_at(tick)
            .map_or_else(|| tick_run_end(line, tick), |(_, end)| end);
    }
}

fn find_later_close(
    lines: &[&str],
    index: usize,
    form: CommentForm,
    inline: bool,
    legacy_html: bool,
) -> Later {
    let mut fence = FenceTracker::new();
    for (next, line) in lines.iter().enumerate().skip(index + 1) {
        if form.open != REVIEW.open
            && fence.consume_ticked(without_cr(line), opens_ticked_fence(lines, next, None))
        {
            if form.prose_only {
                continue;
            }
            if inline {
                return Later::Text;
            }
        }
        let at = if form.prose_only {
            index_outside_code_spans(line, form.close, legacy_html)
        } else {
            line.find(form.close)
        };
        if let Some(at) = at {
            return Later::Close(CommentClose {
                line: next,
                end: at + form.close.len(),
            });
        }
    }
    Later::Open
}

/// `commentOpens`: the first comment opener at or after a position that only
/// moves forward along `line`. Each form's last hit stands until the position
/// passes it, and a miss stands for good, so the line is read once per form.
struct CommentOpens<'a> {
    line: &'a str,
    found: [Option<Option<usize>>; 3],
}

impl<'a> CommentOpens<'a> {
    fn new(line: &'a str, reviews: bool) -> Self {
        Self {
            line,
            found: [None, None, (!reviews).then_some(None)],
        }
    }

    fn next(&mut self, from: usize) -> Option<(CommentForm, usize)> {
        let mut best: Option<(CommentForm, usize)> = None;
        for (index, form) in COMMENT_FORMS.into_iter().enumerate() {
            let stale = match self.found[index] {
                None => true,
                Some(Some(at)) => at < from,
                Some(None) => false,
            };
            if stale {
                self.found[index] = Some(self.line[from..].find(form.open).map(|n| from + n));
            }
            if let Some(Some(at)) = self.found[index]
                && best.is_none_or(|(_, b)| at < b)
            {
                best = Some((form, at));
            }
        }
        best
    }
}

/// The next unescaped `|` after `from` that ends a cell, or the line's length.
/// A pipe inside `[[target|alias]]` is part of the link, and one inside a code
/// span is part of the span, as the table reader splits the row
/// (`mask_cell_code_spans`). Builds before lossless tables split on that pipe,
/// so a `legacy.tables` read does too.
fn cell_pipe(line: &str, from: usize, legacy: LegacyReading) -> usize {
    let bytes = line.as_bytes();
    let mut ticks: Option<TickRuns> = None;
    let mut depth = 0;
    let mut i = from;
    while i < bytes.len() {
        if bytes[i] == b'\\' {
            i += 1;
        } else if bytes[i] == b'`' && !legacy.tables {
            let runs = ticks.get_or_insert_with(|| TickRuns::new(line, legacy.html));
            i = runs
                .span_at(i)
                .map_or_else(|| tick_run_end(line, i), |(_, end)| end)
                - 1;
        } else if bytes[i..].starts_with(b"[[") {
            depth += 1;
            i += 1;
        } else if depth > 0 && bytes[i..].starts_with(b"]]") {
            depth -= 1;
            i += 1;
        } else if bytes[i] == b'|' && depth == 0 {
            return i;
        }
        i += 1;
    }
    bytes.len()
}

fn opens_html_block(html_block: bool, closes_comment: bool, i: usize, form: CommentForm) -> bool {
    html_block && !closes_comment && i == 0 && !form.prose_only
}

fn walk_markdown(markdown: &str, legacy: LegacyReading, visit: &mut dyn Visitor) -> String {
    let lines: Vec<&str> = markdown.split('\n').collect();
    let mut fence = FenceTracker::new();
    let mut out: Vec<String> = Vec::new();
    let mut pending: Option<Pending> = None;
    let mut block_start = true;
    let mut indented_code = false;
    let mut container = false;
    // The line above as the parser reads it, when it closed a comment that crossed lines.
    let mut seen_above: Option<String> = None;

    for (index, full_line) in lines.iter().enumerate() {
        let mut line: &str = full_line;
        let mut result = String::new();
        let mut closes_comment = false;
        let mut html_block = false;
        let mut seen = String::new();
        let above = seen_above.take();

        if let Some(p) = pending.as_mut() {
            let Some(close) = p.close.filter(|c| c.line == index) else {
                p.source.push('\n');
                p.source.push_str(line);
                if index == lines.len() - 1 {
                    out.push(format!(
                        "{}{}",
                        p.prefix,
                        visit.comment(&p.source, false, false, p.opens_block)
                    ));
                }
                continue;
            };
            let block_goes_on = p.opens_block && !js_trim(&line[close.end..]).is_empty();
            let source = format!("{}\n{}", p.source, &line[..close.end]);
            result = format!(
                "{}{}",
                p.prefix,
                visit.comment(&source, true, false, block_goes_on)
            );
            html_block = p.html_block;
            seen = format!("{}x", p.seen);
            pending = None;
            line = &line[close.end..];
            closes_comment = true;
        } else if fence.consume_ticked(
            without_cr(line),
            opens_ticked_fence(&lines, index, above.as_deref()),
        ) {
            out.push(visit.code_line(line));
            block_start = true;
            indented_code = false;
            continue;
        } else if js_trim(line).is_empty() {
            out.push(line.to_owned());
            block_start = true;
            continue;
        } else if is_indented(line) && !container && (block_start || indented_code) {
            out.push(visit.code_line(line));
            indented_code = true;
            continue;
        } else if !is_indented(line) {
            container = is_container_start(line) || (container && !block_start);
        }
        block_start = false;
        indented_code = false;
        if !closes_comment {
            html_block = is_html_block_comment(line);
        }

        let table_row = is_table_row_line(line);
        let mut opens = CommentOpens::new(line, visit.reviews());
        let mut ticks: Option<TickRuns> = None;
        let mut i = 0;
        while i < line.len() {
            let tick = next_tick(line, i, legacy.html);
            let opened = opens.next(i);
            if tick.is_none() && opened.is_none() {
                break;
            }

            if let Some((form, at)) = opened.filter(|(_, at)| tick.is_none_or(|t| *at < t)) {
                let close = line[at + form.open.len()..]
                    .find(form.close)
                    .map(|n| at + form.open.len() + n);
                // GFM splits a row into cells before it reads inline syntax, so a
                // comment in a cell ends in that cell or is text (BBF-51).
                if form.open != REVIEW.open
                    && table_row
                    && close.is_none_or(|c| c > cell_pipe(line, at, legacy))
                {
                    result.push_str(&line[i..at]);
                    result.push_str(&visit.text_open(form.open));
                    i = at + form.open.len();
                    continue;
                }
                if let Some(close) = close {
                    let end = close + form.close.len();
                    let text_after = !js_trim(&line[end..]).is_empty();
                    let whole_line =
                        !closes_comment && js_trim(&line[..at]).is_empty() && !text_after;
                    let block_goes_on =
                        opens_html_block(html_block, closes_comment, i, form) && text_after;
                    result.push_str(&line[i..at]);
                    result.push_str(&visit.comment(
                        &line[at..end],
                        true,
                        whole_line,
                        block_goes_on,
                    ));
                    i = end;
                    continue;
                }
                let inline = closes_comment || !js_trim(&line[..at]).is_empty();
                // An HTML block ends on the line holding its `-->`, so a `<!--` after
                // that close is block text and cannot reach a later line (BBF-78).
                let reopened = form.open != REVIEW.open
                    && html_block
                    && !form.prose_only
                    && (closes_comment || i > 0);
                let later = if reopened {
                    Later::Text
                } else {
                    find_later_close(&lines, index, form, inline, legacy.html)
                };
                if matches!(later, Later::Text) || (form.prose_only && matches!(later, Later::Open))
                {
                    result.push_str(&line[i..at]);
                    result.push_str(&visit.text_open(form.open));
                    i = at + form.open.len();
                    continue;
                }
                pending = Some(Pending {
                    prefix: format!("{result}{}", &line[i..at]),
                    source: line[at..].to_owned(),
                    close: match later {
                        Later::Close(c) => Some(c),
                        _ => None,
                    },
                    html_block,
                    opens_block: opens_html_block(html_block, closes_comment, i, form),
                    seen: format!("{seen}{}", &line[..at]),
                });
                break;
            }

            let tick = tick.unwrap_or(0);
            let runs = ticks.get_or_insert_with(|| TickRuns::new(line, legacy.html));
            let Some((start, end)) = runs.span_at(tick) else {
                let run_end = tick_run_end(line, tick);
                result.push_str(&line[i..run_end]);
                i = run_end;
                continue;
            };
            result.push_str(&line[i..tick]);
            result.push_str(&visit.skipped_ticks(&line[tick..start]));
            result.push_str(&visit.code_span(&line[start..end]));
            i = end;
        }
        if let Some(p) = &pending {
            if index == lines.len() - 1 {
                out.push(format!(
                    "{}{}",
                    p.prefix,
                    visit.comment(&p.source, false, false, p.opens_block)
                ));
            }
            continue;
        }
        result.push_str(&line[i..]);
        out.push(result);
        if closes_comment {
            seen_above = Some(format!("{seen}{line}"));
        }
    }
    out.join("\n")
}
