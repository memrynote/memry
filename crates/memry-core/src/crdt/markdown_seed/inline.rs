//! Inline markdown to the runs BlockNote writes.
//!
//! Four stages, each mirroring one layer desktop's text passes through:
//!
//! 1. BlockNote's `parseInline` (`markdownToHtml.ts`), ported to build the
//!    HTML tree it would print instead of the string;
//! 2. `preprocessHTMLWhitespace` (`normalizeWhitespace.ts`): a DOM text node
//!    holding a newline has every whitespace run collapsed to one space;
//! 3. ProseMirror's parse and `contentNodeToInlineContent`
//!    (`nodeToBlock.ts`): marks from the tags (a code mark excludes every
//!    other mark), a hard break appended to the run before it as `\n`;
//! 4. desktop's repair (`@memry/editor-schema/parse-markdown`): the break
//!    artifact after a newline, the leading blank of a run that opens a
//!    line, the hard-break tokens, in link text too.

use crate::domain::journal_rules::js_trim;

use super::closers::Closers;
use super::code_spans::keep_code_whitespace;
use super::comments::encode;
use super::hard_breaks::JOIN;
use super::links::{destination_and_title, is_unwritable, link};
use super::media::{self, Media};
use super::mentions;
use super::nesting::{MAX_NESTING, TOO_DEEP};
use super::runs;
use super::{SeedInline, Unsupported};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Tag {
    Strong,
    Em,
    Del,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Html {
    Text(String),
    Br,
    Wrap(Tag, Vec<Html>),
    Code(String),
    Link {
        href: String,
        children: Vec<Html>,
    },
    /// An `<img>` or a `<video>`.
    Media(Media),
}

/// The inline content of a text block nested in a list or a quote, where an
/// image has no block to become. `breaks` are the hard-break spellings
/// `mask_hard_breaks` took, which decides whether tokens unmask.
pub(super) fn inline_content(
    text: &str,
    breaks: &[String],
    paragraph: bool,
) -> Result<Vec<SeedInline>, Unsupported> {
    let html = parse(&keep_code_whitespace(text))?;
    if holds_media(&html) {
        // Desktop's parse drops it, or makes it a child block of a list item.
        return Err(Unsupported("image in a list or quote"));
    }
    Ok(runs::block_content(html, breaks, paragraph))
}

/// `parseInline` on one block's text.
pub(super) fn parse(text: &str) -> Result<Vec<Html>, Unsupported> {
    let chars: Vec<char> = text.chars().collect();
    parse_inline(&chars, 0)
}

pub(super) fn holds_media(nodes: &[Html]) -> bool {
    holds(nodes, &|_| true)
}

fn holds(nodes: &[Html], test: &dyn Fn(&Media) -> bool) -> bool {
    nodes.iter().any(|node| match node {
        Html::Media(media) => test(media),
        Html::Wrap(_, children) | Html::Link { children, .. } => holds(children, test),
        _ => false,
    })
}

/// The inline content of one table cell (`Table/block.ts`
/// `parseTableContent`). `code_kept` is whether `maskCellCodeSpans` masked
/// the whitespace of the cell's row, which keeps its code spans' spaces.
pub(super) fn cell_content(
    text: &str,
    breaks: &[String],
    code_kept: bool,
) -> Result<Vec<SeedInline>, Unsupported> {
    let html = parse(text)?;
    if holds(&html, &|media| match media {
        Media::Image { url, .. } => js_trim(url).is_empty(),
        Media::Video { .. } => true,
    }) {
        // `inlineImage` claims an `<img>` with a `src` only.
        return Err(Unsupported("video or empty image in a table cell"));
    }
    Ok(runs::cell_content(html, breaks, code_kept))
}

fn push_text(nodes: &mut Vec<Html>, text: &str) {
    if let Some(Html::Text(last)) = nodes.last_mut() {
        last.push_str(text);
    } else {
        nodes.push(Html::Text(text.to_owned()));
    }
}

pub(super) fn collect(chars: &[char]) -> String {
    chars.iter().collect()
}

const SPECIAL: &[char] = &['\\', '`', '!', '[', '~', '*', '_', '\n', '<', JOIN];
const ESCAPABLE: &str = "\\`*_{}[]()#+-.!~|>";

/// `parseInline`. `depth` is how many links and spans enclose `text`.
fn parse_inline(text: &[char], depth: usize) -> Result<Vec<Html>, Unsupported> {
    if depth > MAX_NESTING {
        return Err(TOO_DEEP);
    }
    let mut nodes = Vec::new();
    let mut closers = Closers::new(text, depth);
    let mut i = 0;
    while i < text.len() {
        if text[i] == '\n' && i >= 2 && text[i - 1] == ' ' && text[i - 2] == ' ' {
            if let Some(Html::Text(last)) = nodes.last_mut() {
                let kept = last.trim_end_matches(' ').len();
                last.truncate(kept);
            }
            nodes.push(Html::Br);
            push_text(&mut nodes, "\n");
            i += 1;
            continue;
        }
        if SPECIAL.contains(&text[i])
            && let Some(end) = inline_token(&mut closers, i, &mut nodes)?
        {
            i = end;
            continue;
        }
        let start = i;
        i += 1;
        while i < text.len() && !SPECIAL.contains(&text[i]) {
            i += 1;
        }
        push_text(&mut nodes, &collect(&text[start..i]));
    }
    Ok(nodes)
}

/// The tokenizers of `parseInline`, in priority order. Pushes what matched
/// and returns where it ends.
fn inline_token(
    closers: &mut Closers,
    i: usize,
    nodes: &mut Vec<Html>,
) -> Result<Option<usize>, Unsupported> {
    let text = closers.text();
    let at = |offset: usize| text.get(i + offset).copied();

    if text[i] == '\\' && i + 1 < text.len() {
        let next = text[i + 1];
        if next == '\n' {
            nodes.push(Html::Br);
            push_text(nodes, "\n");
            return Ok(Some(i + 2));
        }
        if ESCAPABLE.contains(next) {
            push_text(nodes, &next.to_string());
            return Ok(Some(i + 2));
        }
    }
    if text[i] == '`'
        && let Some((code, end)) = inline_code(closers, i)
    {
        nodes.push(Html::Code(code));
        return Ok(Some(end));
    }
    if text[i] == '!' && at(1) == Some('[') {
        match image(closers, i)? {
            Image::Found(found, end) => {
                nodes.push(Html::Media(found));
                return Ok(Some(end));
            }
            // Desktop escapes its brackets, so no link opens at the `[` either.
            Image::Text => {
                push_text(nodes, "![");
                return Ok(Some(i + 2));
            }
            Image::Absent => {}
        }
    }
    if text[i] == '['
        && let Some((href, inner, end)) = link(closers, i)
    {
        // A link with no label has no text to hold its address: it travels as
        // a comment's token, a node once the blocks exist, as desktop's
        // `maskEmptyLinks` does (`editor-schema/src/inline/empty-links.ts`).
        if inner.iter().all(|c| matches!(c, ' ' | '\t')) {
            // One whose address crosses a line is text, as desktop reads it with its
            // brackets escaped.
            if text[i..end].iter().any(|c| matches!(*c, '\n' | JOIN)) {
                push_text(nodes, "[");
                return Ok(Some(i + 1));
            }
            push_text(nodes, &encode(&mentions::restore(&collect(&text[i..end]))));
            return Ok(Some(end));
        }
        let children = parse_inline(inner, closers.depth() + 1)?;
        if contains_link(&children) {
            return Err(Unsupported("nested link"));
        }
        nodes.push(Html::Link { href, children });
        return Ok(Some(end));
    }
    if text[i] == '~'
        && at(1) == Some('~')
        && let Some(end) = delimited(closers, i, 2, Tag::Del, nodes)?
    {
        return Ok(Some(end));
    }
    let run3 = |c: char| at(0) == Some(c) && at(1) == Some(c) && at(2) == Some(c);
    if (run3('*') || (run3('_') && !intraword(text, i, 3)))
        && let Some(end) = delimited_with(closers, i, 3, nodes, |children| {
            Html::Wrap(Tag::Strong, vec![Html::Wrap(Tag::Em, children)])
        })?
    {
        return Ok(Some(end));
    }
    let run2 = |c: char| at(0) == Some(c) && at(1) == Some(c);
    if (run2('*') || (run2('_') && !intraword(text, i, 2)))
        && let Some(end) = delimited(closers, i, 2, Tag::Strong, nodes)?
    {
        return Ok(Some(end));
    }
    if (text[i] == '*' || (text[i] == '_' && !intraword(text, i, 1)))
        && let Some(end) = delimited(closers, i, 1, Tag::Em, nodes)?
    {
        return Ok(Some(end));
    }
    if text[i] == '<'
        && at(1).is_some_and(|c| c.is_ascii_alphabetic() || matches!(c, '/' | '!' | '?'))
    {
        return Err(Unsupported("HTML"));
    }
    if text[i] == '\n' {
        nodes.push(Html::Br);
        push_text(nodes, "\n");
        return Ok(Some(i + 1));
    }
    // A raw `<br>` passes through `tryInlineHtml` as it is, with no newline
    // after it, unlike a soft break (`hard_breaks` module docs).
    if text[i] == JOIN {
        nodes.push(Html::Br);
        return Ok(Some(i + 1));
    }
    Ok(None)
}

/// What `![` opens.
enum Image {
    Found(Media, usize),
    /// An address no markdown writes back as itself ([`is_unwritable`]):
    /// the text it was.
    Text,
    Absent,
}

/// `parseImage`: `![alt](url "title")`, the alt as written.
fn image(closers: &mut Closers, start: usize) -> Result<Image, Unsupported> {
    let text = closers.text();
    let Some(alt_end) = closers.closing(start + 1, '[', ']') else {
        return Ok(Image::Absent);
    };
    if text.get(alt_end + 1) != Some(&'(') {
        return Ok(Image::Absent);
    }
    let Some(paren_end) = closers.closing(alt_end + 1, '(', ')') else {
        return Ok(Image::Absent);
    };
    let (url, title) = destination_and_title(&text[alt_end + 2..paren_end]);
    if is_unwritable(&url) {
        return Ok(Image::Text);
    }
    let alt = collect(&text[start + 2..alt_end]);
    Ok(Image::Found(media::media(url, alt, title)?, paren_end + 1))
}

fn contains_link(nodes: &[Html]) -> bool {
    nodes.iter().any(|node| match node {
        Html::Link { .. } => true,
        Html::Wrap(_, children) => contains_link(children),
        _ => false,
    })
}

/// `/\w/` on the characters either side of a delimiter run.
fn intraword(text: &[char], i: usize, len: usize) -> bool {
    let word = |c: Option<&char>| c.is_some_and(|c| c.is_ascii_alphanumeric() || *c == '_');
    word(i.checked_sub(1).and_then(|before| text.get(before))) && word(text.get(i + len))
}

/// `parseInlineCode`.
fn inline_code(closers: &mut Closers, start: usize) -> Option<(String, usize)> {
    let (from, close) = closers.code_span(start)?;
    let mut code: Vec<char> = closers.text()[from..close]
        .iter()
        .map(|c| if *c == '\n' { ' ' } else { *c })
        .collect();
    if code.len() >= 2
        && code[0] == ' '
        && code[code.len() - 1] == ' '
        && code.iter().any(|c| *c != ' ')
    {
        code = code[1..code.len() - 1].to_vec();
    }
    // A code span's text is literal, so a join there is the `<br>` desktop
    // reads, never the mark itself (`hard_breaks` module docs).
    Some((collect(&code).replace(JOIN, "<br>"), close + (from - start)))
}

fn delimited(
    closers: &mut Closers,
    start: usize,
    len: usize,
    tag: Tag,
    nodes: &mut Vec<Html>,
) -> Result<Option<usize>, Unsupported> {
    delimited_with(closers, start, len, nodes, |children| {
        Html::Wrap(tag, children)
    })
}

/// `parseDelimited`.
fn delimited_with(
    closers: &mut Closers,
    start: usize,
    len: usize,
    nodes: &mut Vec<Html>,
    wrap: impl FnOnce(Vec<Html>) -> Html,
) -> Result<Option<usize>, Unsupported> {
    let text = closers.text();
    let after_open = start + len;
    if after_open >= text.len() || matches!(text[after_open], ' ' | '\t') {
        return Ok(None);
    }
    let Some(close) = closers.delimiter(start, len) else {
        return Ok(None);
    };
    let children = parse_inline(&text[after_open..close], closers.depth() + 1)?;
    nodes.push(wrap(children));
    Ok(Some(close + len))
}

#[cfg(test)]
mod tests {
    use super::super::SeedMarks;
    use super::super::links::allowed_href;
    use super::*;

    fn plain(text: &str) -> SeedInline {
        SeedInline::Text {
            text: text.to_owned(),
            marks: SeedMarks::default(),
        }
    }

    #[test]
    fn a_soft_break_is_one_hard_break_and_loses_the_next_lines_indent() {
        let content = inline_content("a\n b  c", &[], false).expect("supported");
        assert_eq!(
            content,
            vec![
                plain("a"),
                SeedInline::HardBreak {
                    marks: SeedMarks::default()
                },
                plain("b c")
            ]
        );
    }

    #[test]
    fn a_code_span_drops_every_other_mark() {
        let content = inline_content("**`x`**", &[], false).expect("supported");
        let code = SeedMarks {
            code: true,
            ..SeedMarks::default()
        };
        assert_eq!(
            content,
            vec![SeedInline::Text {
                text: "x".to_owned(),
                marks: code
            }]
        );
    }

    #[test]
    fn a_join_in_a_code_span_is_the_br_desktop_reads() {
        let content = inline_content("`a\u{1}b`", &[], false).expect("supported");
        let code = SeedMarks {
            code: true,
            ..SeedMarks::default()
        };
        assert_eq!(
            content,
            vec![SeedInline::Text {
                text: "a<br>b".to_owned(),
                marks: code
            }]
        );
    }

    #[test]
    fn a_script_link_is_plain_text() {
        assert!(!allowed_href("javascript:alert(1)"));
        assert!(allowed_href("https://example.com"));
        assert!(allowed_href("u"));
        assert!(allowed_href("#frag"));
        assert!(allowed_href("mailto:a@b.c"));
        let content = inline_content("[a](javascript:x)", &[], false).expect("supported");
        assert_eq!(content, vec![plain("a")]);
    }

    #[test]
    fn an_empty_label_link_is_a_comment_node_with_its_bytes() {
        let plan = super::super::plan("x [ ](u \"t\") y");
        assert!(plan.fallbacks.is_empty());
        assert_eq!(
            plan.blocks[0].content,
            vec![
                plain("x "),
                SeedInline::HtmlComment {
                    source: "[ ](u \"t\")".to_owned()
                },
                plain(" y")
            ]
        );
    }

    /// The link's text, a soft break as the `\n` it is.
    fn flat(content: &[SeedInline]) -> String {
        content
            .iter()
            .map(|piece| match piece {
                SeedInline::Text { text, .. } => text.as_str(),
                SeedInline::HardBreak { .. } => "\n",
                _ => "<node>",
            })
            .collect()
    }

    #[test]
    fn an_empty_label_link_across_lines_is_the_text_it_was() {
        for source in ["[](u\nv)", "[ ](u\nv \"t\")", "[](<1\nv>)"] {
            let plan = super::super::plan(source);
            assert!(
                plan.fallbacks.is_empty(),
                "{source:?}: {:?}",
                plan.fallbacks
            );
            assert_eq!(plan.blocks.len(), 1, "{source:?}");
            assert_eq!(flat(&plan.blocks[0].content), source, "{source:?}");
        }
        let plan = super::super::plan("a [](u\nv) b");
        assert_eq!(flat(&plan.blocks[0].content), "a [](u\nv) b");
    }

    /// A paste is planned on the main thread, so a long run of openers no
    /// closer matches must not cost a scan to the end per opener. At 200k
    /// characters a quadratic scan takes seconds even in release; a linear
    /// one stays far under the bound in a debug build.
    #[test]
    fn a_long_run_of_unclosed_openers_plans_in_linear_time() {
        for opener in ["![", "![a](", "[a](x ", "*a ", "**a ", "~~a "] {
            let text = opener.repeat(200_000 / opener.len());
            let started = std::time::Instant::now();
            let plan = super::super::plan(&text);
            let elapsed = started.elapsed();
            assert_eq!(plan.blocks.len(), 1, "{opener:?}");
            // timing-bound: a complexity watchdog. The linear plan takes ~0.15 s here in a debug
            // build, and the quadratic scan this guards against takes seconds even in release.
            assert!(
                elapsed < std::time::Duration::from_secs(3),
                "{opener:?} repeated took {elapsed:?}"
            );
        }
    }
}
