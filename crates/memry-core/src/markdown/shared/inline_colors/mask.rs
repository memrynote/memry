//! `maskInlineColorSpans` of `inline-colors.ts`: `<span style="…">` tags masked
//! into tokens before the markdown parse.

use serde_json::{Map, Value as Json, json};

use super::{CLOSE_TOKEN, is_safe_color_value, open_token};
use crate::markdown::frontmatter::js::{is_js_whitespace, js_trim};
use crate::markdown::shared::block_colors::js_value::{js_trim_start, prop};
use crate::markdown::shared::hard_breaks::is_backslash_escaped;
use crate::markdown::shared::markdown_code::LegacyReading;

const SPAN_OPEN_PREFIX: &str = "<span style=\"";
const SPAN_CLOSE: &str = "</span>";

/// `MaskedColorSpan`: the styles a masked open tag carries and its source text.
/// `styles` keeps the key order the declarations were read in. `closes`: not an
/// open but the `</span>` that closes the run an older build wrote with a
/// backslash before the tag (`C:\</span>`): the backslash stays in the text,
/// and the token takes the tag's place.
#[derive(Debug, Clone, PartialEq)]
pub struct MaskedColorSpan {
    pub styles: Map<String, Json>,
    pub source: String,
    pub closes: bool,
}

impl MaskedColorSpan {
    pub fn to_json(&self) -> Json {
        let mut value = json!({"styles": self.styles, "source": self.source});
        if self.closes {
            value["closes"] = Json::Bool(true);
        }
        value
    }

    /// Reads `{styles, source, closes?}`; `None` for any other shape.
    pub fn from_json(value: &Json) -> Option<Self> {
        Some(Self {
            styles: prop(value, "styles")?.as_object()?.clone(),
            source: prop(value, "source")?.as_str()?.to_owned(),
            closes: prop(value, "closes") == Some(&Json::Bool(true)),
        })
    }
}

/// The result of [`mask_inline_color_spans`].
#[derive(Debug, Clone, PartialEq)]
pub struct MaskedColorText {
    pub text: String,
    pub spans: Vec<MaskedColorSpan>,
}

/// The span tags `/<span style="([^"]*)">/g` finds: `(start, end, style)`.
pub(super) fn span_open_matches(text: &str) -> Vec<(usize, usize, &str)> {
    let mut found = Vec::new();
    let mut from = 0;
    while let Some(at) = text[from..].find(SPAN_OPEN_PREFIX) {
        let start = from + at;
        match styled_open_end(text, start) {
            Some(end) => {
                found.push((start, end, &text[start + SPAN_OPEN_PREFIX.len()..end - 2]));
                from = end;
            }
            None => from = start + 1,
        }
    }
    found
}

/// Where `<span style="…">` at `start` ends.
fn styled_open_end(text: &str, start: usize) -> Option<usize> {
    let style_start = start + SPAN_OPEN_PREFIX.len();
    let quote = style_start + text.get(style_start..)?.find('"')?;
    text[quote + 1..].starts_with('>').then_some(quote + 2)
}

/// A tag `SPAN_TAG_REGEX` finds: `(start, end, style)`, `style` only for a
/// `<span style="…">`.
type SpanTag<'t> = (usize, usize, Option<&'t str>);

/// `/<span style="([^"]*)">|<span(?=[\s/>])[^<>]*>|<\/span>/g`: a `<span
/// style="…">` first, then any other `<span>` open, then a close.
fn span_tags(text: &str) -> Vec<SpanTag<'_>> {
    let mut found = Vec::new();
    let mut at = 0;
    while let Some(next) = text[at..].find('<') {
        let start = at + next;
        let rest = &text[start..];
        let tag = if rest.starts_with(SPAN_OPEN_PREFIX)
            && let Some(end) = styled_open_end(text, start)
        {
            Some((end, Some(&text[start + SPAN_OPEN_PREFIX.len()..end - 2])))
        } else if let Some(after) = rest.strip_prefix("<span")
            && after
                .chars()
                .next()
                .is_some_and(|c| is_js_whitespace(c) || c == '/' || c == '>')
            && let Some(close) = after.find(['<', '>'])
            && after[close..].starts_with('>')
        {
            Some((start + "<span".len() + close + 1, None))
        } else if rest.starts_with(SPAN_CLOSE) {
            Some((start + SPAN_CLOSE.len(), None))
        } else {
            None
        };
        match tag {
            Some((end, style)) => {
                found.push((start, end, style));
                at = end;
            }
            None => at = start + 1,
        }
    }
    found
}

/// `parseColorDecls`: the styles of a `style` attribute made only of the
/// declarations Memry writes, or `None`.
fn parse_color_decls(style: &str) -> Option<Map<String, Json>> {
    let mut colors = Map::new();
    for decl in style.split(';') {
        if js_trim(decl).is_empty() {
            continue;
        }
        let colon = decl.find(':')?;
        let property = js_trim(&decl[..colon]);
        let value = js_trim(&decl[colon + 1..]);
        if !is_safe_color_value(value) {
            return None;
        }
        match property {
            "color" => colors.insert("textColor".to_owned(), json!(value)),
            "background-color" => colors.insert("backgroundColor".to_owned(), json!(value)),
            "text-decoration" if value.to_lowercase() == "underline" => {
                colors.insert("underline".to_owned(), Json::Bool(true))
            }
            _ => return None,
        };
    }
    (!colors.is_empty()).then_some(colors)
}

/// The inline code spans `` /(`+)[^`]*?\1/g `` finds, as byte ranges. A run of
/// `k` backticks matches the next run of at least `k`; when there is none, the
/// regex backtracks to `floor(k / 2)` backticks closed by the rest of the run.
fn inline_code_matches(line: &str) -> Vec<(usize, usize)> {
    let bytes = line.as_bytes();
    let run_at = |from: usize| bytes[from..].iter().take_while(|b| **b == b'`').count();
    let mut found = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] != b'`' {
            at += 1;
            continue;
        }
        let run = run_at(at);
        let body_start = at + run;
        let closing = bytes[body_start..]
            .iter()
            .position(|b| *b == b'`')
            .map(|offset| body_start + offset)
            .filter(|close| run_at(*close) >= run);
        if let Some(close) = closing {
            found.push((at, close + run));
            at = close + run;
        } else if run >= 2 {
            let half = run / 2;
            found.push((at, at + 2 * half));
            at += 2 * half;
        } else {
            at += 1;
        }
    }
    found
}

/// `mapLine`: `line` with `on_segment` applied to what lies outside its inline
/// code spans.
fn map_line(line: &str, on_segment: &mut dyn FnMut(&str) -> String) -> String {
    let mut out = String::with_capacity(line.len());
    let mut last = 0;
    for (start, end) in inline_code_matches(line) {
        out.push_str(&on_segment(&line[last..start]));
        out.push_str(&line[start..end]);
        last = end;
    }
    out.push_str(&on_segment(&line[last..]));
    out
}

/// The fence character of a line that opens or closes one: 3+ of `` ` `` or `~`
/// after leading whitespace.
fn fence_char(line: &str) -> Option<char> {
    let trimmed = js_trim_start(line);
    let ch = trimmed.chars().next().filter(|c| matches!(c, '`' | '~'))?;
    (trimmed.chars().take_while(|c| *c == ch).count() >= 3).then_some(ch)
}

/// A `<span>` still open across the note: whether it became a token, and how
/// many `\<span>` the text opened inside it that a `\</span>` has yet to close.
struct OpenSpan {
    token: bool,
    text: usize,
}

/// The state of one mask: the spans still open, and the paragraph being read
/// (how many tags it opens and closes in all and so far, and how many of
/// `open` were open before it).
struct Masker {
    legacy: LegacyReading,
    spans: Vec<MaskedColorSpan>,
    open: Vec<OpenSpan>,
    opens: usize,
    closes: usize,
    seen_opens: usize,
    seen_closes: usize,
    before: usize,
}

impl Masker {
    fn is_escaped(&self, segment: &str, at: usize) -> bool {
        !self.legacy.html && is_backslash_escaped(segment, at)
    }

    fn count_segment(&mut self, segment: &str) {
        for (start, end, _) in span_tags(segment) {
            if self.is_escaped(segment, start) {
                continue;
            }
            let tag = &segment[start..end];
            if tag == SPAN_CLOSE {
                self.closes += 1;
            } else if !tag.ends_with("/>") {
                self.opens += 1;
            }
        }
    }

    fn mask_segment(&mut self, segment: &str) -> String {
        let mut out = String::with_capacity(segment.len());
        let mut last = 0;
        for (start, end, style) in span_tags(segment) {
            out.push_str(&segment[last..start]);
            last = end;
            let tag = &segment[start..end];
            let escaped = self.is_escaped(segment, start);
            out.push_str(&self.mask_tag(tag, style, escaped));
        }
        out.push_str(&segment[last..]);
        out
    }

    fn mask_tag(&mut self, tag: &str, style: Option<&str>, escaped: bool) -> String {
        let self_closing = tag.ends_with("/>");
        if escaped {
            // Signed: an escaped close pops below `before` without moving it.
            let open_now = self.open.len() as isize;
            let unread = self.opens as isize - self.seen_opens as isize;
            let unclosed = self.closes as isize - self.seen_closes as isize;
            let Some(run) = self.open.last_mut() else {
                return tag.to_owned();
            };
            if tag != SPAN_CLOSE {
                if !self_closing {
                    run.text += 1;
                }
            } else if run.text > 0 {
                run.text -= 1;
            } else if run.token && open_now - self.before as isize + unread > unclosed {
                self.open.pop();
                self.spans.push(MaskedColorSpan {
                    styles: Map::new(),
                    source: tag.to_owned(),
                    closes: true,
                });
                return open_token(self.spans.len() - 1);
            }
            return tag.to_owned();
        }
        if tag == SPAN_CLOSE {
            self.seen_closes += 1;
            let run = self.open.pop();
            self.before = self.before.min(self.open.len());
            return if run.is_some_and(|run| run.token) || self.legacy.html {
                CLOSE_TOKEN.clone()
            } else {
                tag.to_owned()
            };
        }
        if !self_closing {
            self.seen_opens += 1;
        }
        let styles = style.and_then(parse_color_decls);
        if !self_closing {
            self.open.push(OpenSpan {
                token: styles.is_some(),
                text: 0,
            });
        }
        let Some(styles) = styles else {
            return tag.to_owned();
        };
        self.spans.push(MaskedColorSpan {
            styles,
            source: tag.to_owned(),
            closes: false,
        });
        open_token(self.spans.len() - 1)
    }

    fn read_paragraph(&mut self, lines: &mut [String]) {
        self.opens = 0;
        self.closes = 0;
        self.seen_opens = 0;
        self.seen_closes = 0;
        self.before = self.open.len();
        for line in lines.iter() {
            map_line(line, &mut |segment| {
                self.count_segment(segment);
                String::new()
            });
        }
        for line in lines.iter_mut() {
            *line = map_line(line, &mut |segment| self.mask_segment(segment));
        }
    }
}

/// Masks colour and underline span tags into tokens, skipping fenced code and
/// inline code. A document with no colour-span opens keeps its original text.
///
/// `legacy.html` reads every `</span>` as closing a coloured span, as builds
/// before raw HTML stayed text did. A `\</span>` closes the run it follows only
/// when the paragraph has no other close for it: an older build wrote a run
/// that ends in a backslash as `C:\</span>`, and this build's writer closes
/// every run with a tag no backslash escapes.
pub fn mask_inline_color_spans(markdown: &str, legacy: LegacyReading) -> MaskedColorText {
    let unchanged = || MaskedColorText {
        text: markdown.to_owned(),
        spans: Vec::new(),
    };
    if !markdown.contains(SPAN_CLOSE) {
        return unchanged();
    }
    let mut lines: Vec<String> = markdown.split('\n').map(str::to_owned).collect();
    // A line is masked unless a fence holds it; a paragraph is the masked lines
    // between two that are blank or held.
    let mut fence: Option<char> = None;
    let masked: Vec<bool> = lines
        .iter()
        .map(|line| {
            if let Some(ch) = fence_char(line) {
                match fence {
                    None => fence = Some(ch),
                    Some(open) if open == ch => fence = None,
                    Some(_) => {}
                }
                return false;
            }
            fence.is_none() && !js_trim(line).is_empty()
        })
        .collect();
    let mut masker = Masker {
        legacy,
        spans: Vec::new(),
        open: Vec::new(),
        opens: 0,
        closes: 0,
        seen_opens: 0,
        seen_closes: 0,
        before: 0,
    };
    let mut from = 0;
    for at in 0..=lines.len() {
        if at < lines.len() && masked[at] {
            continue;
        }
        if at > from {
            masker.read_paragraph(&mut lines[from..at]);
        }
        from = at + 1;
    }
    if masker.spans.is_empty() {
        return unchanged();
    }
    MaskedColorText {
        text: lines.join("\n"),
        spans: masker.spans,
    }
}
