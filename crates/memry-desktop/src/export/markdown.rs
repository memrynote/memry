//! Port of `export-utils.ts` `markdownToHtml`: comments left out, raw HTML the
//! editor shows as text hidden, wiki links outside code as spans, footnotes as
//! superscripts and a Notes list, then the markdown rendered with comrak set up
//! as `marked` (`gfm: true`, `breaks: true`), every tag made inert and the
//! hidden HTML put back as escaped text (`maskRawHtmlForExport`).

use std::sync::LazyLock;

use memry_core::markdown::schema::html_export::mask_raw_html_for_export;
use memry_core::markdown::shared::critic_markup::{comment_ranges, parse_critic_markup};
use memry_core::markdown::shared::markdown_code::{
    LegacyReading, mask_markdown_code, replace_markdown_comments,
};
use regex::Regex;

use super::footnotes::scan_footnotes;
use super::marked::render_markdown;
use super::{escape_html, js_trim};

/// Keep the original byte offsets and closers, but prevent a literal opener in code
/// or HTML from consuming the next review's closing delimiter.
fn prose_comments(markdown: &str, probe: &str) -> Vec<std::ops::Range<usize>> {
    let mask = byte_mask(&replace_markdown_comments(
        probe,
        &mut |source, _, _| " ".repeat(source.len()),
        "<!--",
        "<!--",
        LegacyReading::default(),
    ));
    let mut source = markdown.to_owned();
    for (at, _) in markdown.match_indices('{') {
        if mask.as_bytes().get(at) == Some(&b' ') {
            source.replace_range(at..at + 1, " ");
        }
    }
    comment_ranges(&source).collect()
}

/// Converts note markdown to the HTML of the export's `.note-content`.
pub(super) fn markdown_to_html(markdown: &str, include_comments: bool) -> (String, String) {
    let mut marks = Vec::new();
    let mut cleaned = String::new();
    let mut last = 0;
    if markdown.contains("{>>") {
        // A comment can contain its own Markdown fences. Hide every candidate payload
        // before classifying code, keeping byte offsets. Work back from each closer so a
        // stray opener in an earlier code example cannot swallow that example's fence.
        let mut probe = String::with_capacity(markdown.len());
        for part in markdown.split_inclusive("<<}") {
            if let Some((prefix, payload)) =
                part.strip_suffix("<<}").and_then(|s| s.rsplit_once("{>>"))
            {
                probe.push_str(prefix);
                probe.push_str("{>>");
                probe.extend(std::iter::repeat_n('x', payload.len()));
                probe.push_str("<<}");
            } else {
                probe.push_str(part);
            }
        }
        for range in prose_comments(markdown, &probe) {
            let parsed = parse_critic_markup(&markdown[range.clone()]);
            cleaned.push_str(&markdown[last..range.start]);
            cleaned.push_str(&parsed.plain_text);
            if include_comments {
                marks.extend(parsed.marks);
            }
            last = range.end;
        }
    }
    let body = if last == 0 {
        markdown
    } else {
        cleaned.push_str(&markdown[last..]);
        &cleaned
    };
    let uncommented = replace_markdown_comments(
        body,
        &mut |_, _, block_goes_on| {
            if block_goes_on {
                "<!---->".to_owned()
            } else {
                String::new()
            }
        },
        "&lt;!--",
        "&lt;!--",
        LegacyReading::default(),
    );
    let mask = mask_raw_html_for_export(&uncommented);
    let (body, notes) = render_footnotes(&replace_prose_wiki_links(&mask.markdown));
    (
        mask.finish(&(render_markdown(&body) + &notes)),
        super::details::comments(&marks),
    )
}

/// `marked.parseInline`: the text as inline content, each line break a `<br>`.
/// Blank lines end a paragraph in comrak but are only more breaks inline, so
/// each run between them renders on its own. A lone `\r` ends a line in comrak,
/// so it is one here too, where `parseInline` keeps it as text. A line of
/// spaces and tabs is blank to comrak, so it is blank here. Both depart from
/// Electron's bytes: footnote text `one\r \rtwo` is `one\r \rtwo` there (the
/// page shows "one two") and `one<br><br>two` here. Empty text is empty, not
/// one blank line.
fn render_inline(text: &str) -> String {
    if text.is_empty() {
        return String::new();
    }
    let text = text.replace('\r', "\n");
    let blank = |line: &&str| line.trim_matches([' ', '\t']).is_empty();
    let mut out = String::new();
    let mut lines = text.split('\n').peekable();
    while lines.peek().is_some() {
        let mut chunk = Vec::new();
        while let Some(line) = lines.next_if(|line| !blank(line)) {
            chunk.push(line);
        }
        out.push_str(&render_inline_run(&chunk));
        while lines.next_if(blank).is_some() {
            out.push_str("<br>");
        }
        if lines.peek().is_some() {
            out.push_str("<br>");
        }
    }
    out
}

/// The first line of the paragraph [`render_inline_run`] renders, and what it
/// renders to.
const SENTINEL: &str = "x";
const SENTINEL_HTML: &str = "<p>x<br>";

/// One run of non-blank lines as inline content. comrak parses only whole
/// documents, where a line could open a block (`# a`, `- a`, `1. a`, `> a`, a
/// fence, `---`, `===`, `<div>`, `[a]: /url`, a table's delimiter row). So the
/// lines render as the continuation of a paragraph a sentinel line opens, each
/// indented four spaces: such a line continues a paragraph and opens no block,
/// and comrak drops the indent. A line's own leading whitespace goes with it,
/// where `parseInline` keeps it after the `<br>`.
fn render_inline_run(lines: &[&str]) -> String {
    if lines.is_empty() {
        return String::new();
    }
    let mut source = String::from(SENTINEL);
    for line in lines {
        source.push_str("\n    ");
        source.push_str(line);
    }
    let html = render_markdown(&source);
    match html
        .strip_prefix(SENTINEL_HTML)
        .and_then(|rest| rest.strip_suffix("</p>\n"))
    {
        Some(inner) => inner.to_owned(),
        None => {
            tracing::error!("export rendered a footnote outside its paragraph, writing it as text");
            lines
                .iter()
                .map(|line| escape_html(line))
                .collect::<Vec<_>>()
                .join("<br>")
        }
    }
}

/// `maskMarkdownCode` with each code character blanked to as many spaces as
/// it has bytes, so byte offsets match the source. The core's mask keeps
/// UTF-16 lengths, as the TypeScript does.
pub(super) fn byte_mask(markdown: &str) -> String {
    let masked: Vec<u16> = mask_markdown_code(markdown, LegacyReading::default())
        .encode_utf16()
        .collect();
    let mut out = String::with_capacity(markdown.len());
    let mut at = 0;
    let mut units = [0u16; 2];
    for c in markdown.chars() {
        let source = c.encode_utf16(&mut units);
        let end = at + source.len();
        if masked.get(at..end) == Some(&*source) {
            out.push(c);
        } else {
            out.extend(std::iter::repeat_n(' ', c.len_utf8()));
        }
        at = end;
    }
    out
}

thread_local! {
    static STEPS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Bytes the footnote and wiki-link passes have written on this thread, for the
/// linear-time test.
#[cfg(feature = "test-hooks")]
pub fn steps() -> usize {
    STEPS.with(std::cell::Cell::get)
}

fn count_steps(bytes: usize) {
    STEPS.with(|steps| steps.set(steps.get() + bytes));
}

static WIKI_LINK_RUN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[\[([^\]|]+)(?:\|([^\]]+))?\]\]").expect("valid regex"));

/// `wikiLinkLabel`: the alias when it has text, else the note half, else the
/// heading half.
fn wiki_link_label(target: &str, alias: Option<&str>) -> String {
    let chosen = alias.map(js_trim).unwrap_or("");
    if !chosen.is_empty() {
        return chosen.to_owned();
    }
    let raw = js_trim(target);
    let Some(hash) = raw.find('#') else {
        return raw.to_owned();
    };
    let note = js_trim(&raw[..hash]);
    if !note.is_empty() {
        return note.to_owned();
    }
    js_trim(raw[hash + 1..].rsplit('#').next().unwrap_or("")).to_owned()
}

/// Wiki links outside code as spans. The label goes in as written, unescaped,
/// as `replaceWikiLinks` does.
fn replace_prose_wiki_links(markdown: &str) -> String {
    let masked = byte_mask(markdown);
    let (source, mask) = (markdown.as_bytes(), masked.as_bytes());
    let mut out = String::with_capacity(markdown.len());
    let mut start = 0;
    while start < source.len() {
        let prose = source[start] == mask[start];
        let mut end = start;
        while end < source.len() && (source[end] == mask[end]) == prose {
            end += 1;
        }
        let run = &markdown[start..end];
        if prose {
            out.push_str(
                &WIKI_LINK_RUN.replace_all(run, |found: &regex::Captures<'_>| {
                    let label = wiki_link_label(&found[1], found.get(2).map(|m| m.as_str()));
                    format!("<span class=\"wiki-link\">{label}</span>")
                }),
            );
        } else {
            out.push_str(run);
        }
        start = end;
    }
    count_steps(out.len());
    out
}

/// Footnotes as numbered superscripts and a Notes list at the end with
/// back-links (BBF-24). Every definition line leaves the body.
fn render_footnotes(markdown: &str) -> (String, String) {
    let masked = byte_mask(markdown);
    let (references, definitions) = scan_footnotes(markdown, &masked);
    if definitions.is_empty() {
        return (markdown.to_owned(), String::new());
    }

    let mut uses = std::collections::HashMap::<usize, usize>::new();
    let mut edits: Vec<(usize, usize, String)> = references
        .iter()
        .map(|reference| {
            let number = reference.number;
            let use_count = uses.entry(number).or_insert(0);
            *use_count += 1;
            let id = if *use_count == 1 {
                format!("fnref-{number}")
            } else {
                format!("fnref-{number}-{use_count}")
            };
            let text = format!(
                "<sup class=\"footnote-ref\"><a href=\"#fn-{number}\" id=\"{id}\">{number}</a></sup>"
            );
            (reference.start, reference.end, text)
        })
        .chain(definitions.iter().map(|d| (d.start, d.end, String::new())))
        .collect();
    let body = splice_from_the_end(markdown, &mut edits);

    let mut numbered: Vec<_> = definitions
        .iter()
        .filter_map(|d| d.number.map(|number| (number, &d.text)))
        .collect();
    numbered.sort_by_key(|(number, _)| *number);
    let items: Vec<String> = numbered
        .into_iter()
        .map(|(number, text)| {
            format!(
                "<li id=\"fn-{number}\">{} <a href=\"#fnref-{number}\" class=\"footnote-backref\" aria-label=\"Back to reference {number}\">\u{21a9}</a></li>",
                render_inline(text)
            )
        })
        .collect();
    let notes = if items.is_empty() {
        String::new()
    } else {
        format!(
            "<section class=\"footnotes\">\n<h2>Notes</h2>\n<ol>\n{}\n</ol>\n</section>\n",
            items.join("\n")
        )
    };
    (body, notes)
}

/// Applies `edits` as `renderFootnotes` does: from the last start to the first,
/// each `body.slice(0, start) + text + body.slice(end)` over the body the later
/// edits left. A reference inside a definition is replaced first, so the
/// definition then cuts its original UTF-16 length out of the edited text, and
/// the end of the superscript (or the text after it) stays in the body. A cut
/// that ends inside a surrogate pair leaves Electron a lone surrogate, which
/// any UTF-8 write turns into U+FFFD, so it is U+FFFD here.
///
/// Linear: the body after the current start is a stack of pieces, its first
/// piece on top, and a cut pops whole pieces and trims at most one.
fn splice_from_the_end(markdown: &str, edits: &mut [(usize, usize, String)]) -> String {
    edits.sort_by_key(|edit| std::cmp::Reverse(edit.0));

    let mut tail: Vec<&str> = Vec::new();
    let mut at = markdown.len();
    for (start, end, text) in edits.iter() {
        let (start, end) = (*start, *end);
        if end <= at {
            tail.push(&markdown[end..at]);
        } else {
            // The cut runs past `markdown[start..at]` into the edited tail.
            let mut cut = utf16_len(&markdown[at..end]);
            while cut > 0
                && let Some(piece) = tail.pop()
            {
                let mut chars = piece.chars();
                let mut half_pair = None;
                while cut > 0
                    && let Some(c) = chars.next()
                {
                    if c.len_utf16() > cut {
                        half_pair = Some("\u{FFFD}");
                        cut = 0;
                    } else {
                        cut -= c.len_utf16();
                    }
                }
                let rest = chars.as_str();
                count_steps(piece.len() - rest.len());
                if !rest.is_empty() {
                    tail.push(rest);
                }
                tail.extend(half_pair);
            }
        }
        tail.push(text);
        at = start;
    }

    let mut body = String::with_capacity(markdown.len());
    body.push_str(&markdown[..at]);
    for piece in tail.iter().rev() {
        body.push_str(piece);
    }
    count_steps(body.len());
    body
}

fn utf16_len(text: &str) -> usize {
    count_steps(text.len());
    text.chars().map(char::len_utf16).sum()
}
