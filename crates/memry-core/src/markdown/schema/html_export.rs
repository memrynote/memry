//! Port of `packages/editor-schema/src/html-export.ts` (#5939): note markdown
//! to HTML a reader can open without running anything.
//!
//! The editor shows raw HTML it has no node for (`<script>`, `<svg onload>`,
//! `<iframe>`, `<kbd>`) as the text the author wrote (chapter 12), and the
//! vault file keeps those characters. An HTML export has to say the same: a
//! markdown-to-HTML pass hands a tag through, so `Pasted: <script>…</script>`
//! would become a live script in a file the user opens or sends on.
//!
//! Two steps around the caller's markdown renderer:
//!
//! 1. [`mask_raw_html_for_export`] hides every construct the editor reads as
//!    text, through the same scan the editor uses, so the renderer never sees a
//!    tag there. The toggle lines (`<details data-memry-toggle>`, its
//!    `<summary>` and `</details>`) are the one thing the editor reads before
//!    that scan, so they stay markup here too.
//! 2. [`ExportHtmlMask::finish`] rebuilds each tag the renderer left (the
//!    handled ones Memry writes, and the renderer's own) from an attribute
//!    allowlist, drops an address that runs script, and puts the hidden
//!    constructs back as escaped text.

use std::collections::HashSet;
use std::sync::LazyLock;

use regex::Regex;

use super::blocks::toggle::TOGGLE_CLOSE_LINE;
use super::raw_html::{mask_raw_html, restore_raw_html};
use crate::crdt::markdown_seed::handled::HANDLED;
use crate::crdt::markdown_seed::html_tag::{Finder, Line, Tag, read_html_tag};
use crate::crdt::markdown_seed::raw_html::scan;
use crate::crdt::markdown_seed::toggles::{details_open_line, open_line, summary_line};
use crate::markdown::frontmatter::js::is_js_whitespace;
use crate::markdown::shared::markdown_fences::FenceTracker;
use crate::markdown::shared::mask_word::mask_word;

/// `ExportHtmlMask`: the markdown to hand to the renderer, and what
/// [`Self::finish`] puts back.
pub struct ExportHtmlMask {
    pub markdown: String,
    /// Each hidden construct as escaped text, by token index.
    escaped: Vec<String>,
}

impl ExportHtmlMask {
    /// The renderer's HTML with the hidden constructs back as text and every
    /// tag made inert.
    pub fn finish(&self, html: &str) -> String {
        restore_raw_html(&sanitize_export_html(html), &self.escaped)
    }
}

fn escape_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

/// `toggleMarkupStarts`: the start of each span that is toggle markup, in
/// characters, as the scan counts them.
fn toggle_markup_starts(markdown: &str) -> HashSet<usize> {
    let mut starts = HashSet::new();
    // For each `<details>` still open, whether it is a toggle.
    let mut open: Vec<bool> = Vec::new();
    let mut fence = FenceTracker::new();
    let mut base = 0;
    for line in markdown.split('\n') {
        let length = line.chars().count();
        if !fence.consume(line) {
            if open_line(line).is_some() {
                open.push(true);
            } else if details_open_line(line) {
                open.push(false);
            } else if line == TOGGLE_CLOSE_LINE {
                if open.pop() == Some(true) {
                    starts.insert(base);
                }
            } else if open.last() == Some(&true) && summary_line(line).is_some() {
                starts.insert(base);
                starts.insert(base + length - "</summary>".len());
            }
        }
        base += length + 1;
    }
    starts
}

/// `AUTOLINK`: a CommonMark autolink, `<scheme:address>` or `<user@host>`,
/// from its `<`. The scan hides that `<` (it opens no tag, and the editor keeps
/// the characters as text either way), but hidden from the renderer it turns
/// the rest into a bare URL with the `>` in its address (#6181). The
/// TypeScript's sticky match is the `^` anchor on the slice from the `<`.
static AUTOLINK: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"^<(?:[A-Za-z][A-Za-z0-9+.\-]{1,31}:[^\x00-\x20\x7f<>]*",
        r"|[A-Za-z0-9.!#$%&'*+/=?^_`{|}~\-]+@[A-Za-z0-9](?:[A-Za-z0-9\-]{0,61}[A-Za-z0-9])?",
        r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9\-]{0,61}[A-Za-z0-9])?)*)>",
    ))
    .expect("the autolink pattern compiles")
});

/// `opensAutolink`: whether the `<` at byte `at` opens an autolink. A `<` after
/// a backslash escape is text, and opens none.
fn opens_autolink(markdown: &str, at: usize) -> bool {
    // A backslash is one byte and never part of a longer UTF-8 character.
    let slashes = markdown.as_bytes()[..at]
        .iter()
        .rev()
        .take_while(|&&byte| byte == b'\\')
        .count();
    slashes % 2 == 0 && AUTOLINK.is_match(&markdown[at..])
}

/// `maskRawHtmlForExport`: `markdown` with every construct the editor shows as
/// text hidden from the renderer.
///
/// [`mask_raw_html`] hides every span the scan finds, toggle markup and an
/// autolink's `<` included, and numbers its tokens in span order. The tokens
/// of those spans are put back here, which leaves what `maskRawHtmlSpans`
/// leaves for the spans the TypeScript keeps.
pub fn mask_raw_html_for_export(markdown: &str) -> ExportHtmlMask {
    let (masked, sources) = mask_raw_html(markdown);
    let spans = if sources.is_empty() {
        Vec::new()
    } else {
        scan(markdown, true)
    };
    let toggles = if spans.is_empty() {
        HashSet::new()
    } else {
        toggle_markup_starts(markdown)
    };
    // Span offsets count characters; the autolink match reads bytes.
    let bytes: Vec<usize> = if spans.iter().any(|span| span.end - span.start == 1) {
        markdown.char_indices().map(|(byte, _)| byte).collect()
    } else {
        Vec::new()
    };
    let kept: Vec<bool> = spans
        .iter()
        .map(|span| {
            toggles.contains(&span.start)
                || (span.end - span.start == 1 && opens_autolink(markdown, bytes[span.start]))
        })
        .collect();
    let markdown = if !kept.contains(&true) {
        masked
    } else {
        let back: Vec<String> = spans
            .iter()
            .zip(&sources)
            .zip(&kept)
            .enumerate()
            .map(
                |(index, ((span, source), &kept))| match (kept, span.escaped) {
                    // The token took the escaping backslash with it.
                    (true, true) => format!("\\{source}"),
                    (true, false) => source.clone(),
                    (false, _) => format!(";MEMRYRAW{}{index};", mask_word()),
                },
            )
            .collect();
        restore_raw_html(&masked, &back)
    };
    let escaped = sources.iter().map(|source| escape_text(source)).collect();
    ExportHtmlMask { markdown, escaped }
}

/// Tags the renderer writes itself, beside the handled ones.
const PARSER_TAGS: [&str; 7] = ["p", "span", "sup", "section", "details", "summary", "input"];

const GLOBAL_ATTRS: [&str; 6] = ["class", "id", "title", "lang", "dir", "style"];

fn tag_attrs(tag: &str) -> &'static [&'static str] {
    match tag {
        "a" => &["href"],
        "img" => &["src", "alt", "width", "height"],
        "source" => &["src", "type"],
        "video" => &[
            "src", "poster", "controls", "loop", "muted", "preload", "width", "height",
        ],
        "audio" => &["src", "controls", "loop", "muted", "preload"],
        "td" => &["colspan", "rowspan", "align"],
        "th" => &["colspan", "rowspan", "align", "scope"],
        "ol" => &["start", "type", "reversed"],
        "li" => &["value"],
        "details" => &["open"],
        "input" => &["type", "checked", "disabled"],
        "col" => &["span", "width"],
        "colgroup" => &["span"],
        _ => &[],
    }
}

const URL_ATTRS: [&str; 3] = ["href", "src", "poster"];
/// Written without a value, as the toggle line and the browser's own forms are.
const BARE_ATTRS: [&str; 5] = ["open", "data-memry-toggle", "controls", "loop", "muted"];

const SCRIPT_SCHEMES: [&str; 6] = [
    "javascript",
    "vbscript",
    "livescript",
    "data",
    "blob",
    "filesystem",
];

/// `SAFE_DATA_IMAGE`, `/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml)[;,]/`.
fn is_safe_data_image(address: &str) -> bool {
    let Some(rest) = address.strip_prefix("data:image/") else {
        return false;
    };
    [
        "png", "jpeg", "jpg", "gif", "webp", "avif", "bmp", "svg+xml",
    ]
    .iter()
    .any(|kind| {
        rest.strip_prefix(kind)
            .is_some_and(|after| after.starts_with([';', ',']))
    })
}

fn named_entity(name: &str) -> Option<char> {
    Some(match name.to_ascii_lowercase().as_str() {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "colon" => ':',
        "tab" => '\t',
        "newline" => '\n',
        "nbsp" => '\u{a0}',
        _ => return None,
    })
}

/// `decodeEntities`: what a browser reads in an attribute value, for the parts
/// a scheme can hide in. The reference `/&(?:#[xX]([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));?/g`,
/// read by hand. A surrogate code point, which JavaScript keeps as a lone
/// surrogate, is U+FFFD here: neither reads as a scheme or a style character.
fn decode_entities(value: &str) -> String {
    let bytes = value.as_bytes();
    let run = |from: usize, accept: fn(&u8) -> bool| {
        from + bytes[from..].iter().take_while(|b| accept(b)).count()
    };
    let mut out = String::with_capacity(value.len());
    let mut last = 0;
    let mut at = 0;
    while let Some(amp) = value[at..].find('&').map(|found| at + found) {
        let after = amp + 1;
        let hex = matches!(bytes.get(after), Some(b'#'))
            && matches!(bytes.get(after + 1), Some(b'x' | b'X'))
            && run(after + 2, u8::is_ascii_hexdigit) > after + 2;
        let decimal = !hex
            && matches!(bytes.get(after), Some(b'#'))
            && run(after + 1, u8::is_ascii_digit) > after + 1;
        let named = run(after, u8::is_ascii_alphabetic) > after;
        let (end, decoded) = if hex || decimal {
            let digits = if hex { after + 2 } else { after + 1 };
            let end = run(
                digits,
                if hex {
                    u8::is_ascii_hexdigit
                } else {
                    u8::is_ascii_digit
                },
            );
            let code = u32::from_str_radix(&value[digits..end], if hex { 16 } else { 10 })
                .ok()
                .filter(|&code| code <= 0x10ffff);
            (
                end,
                code.map(|code| char::from_u32(code).unwrap_or('\u{fffd}')),
            )
        } else if named {
            let end = run(after, u8::is_ascii_alphabetic);
            (end, named_entity(&value[after..end]))
        } else {
            at = after;
            continue;
        };
        let end = if bytes.get(end) == Some(&b';') {
            end + 1
        } else {
            end
        };
        if let Some(decoded) = decoded {
            out.push_str(&value[last..amp]);
            out.push(decoded);
            last = end;
        }
        at = end;
    }
    out.push_str(&value[last..]);
    out
}

/// `isSafeAddress`: whether `value` is an address this tag may carry. A
/// relative address and a plain scheme are. A browser drops control
/// characters and spaces from a URL before it reads the scheme.
fn is_safe_address(tag: &str, value: &str) -> bool {
    let address: String = decode_entities(value)
        .chars()
        .filter(|&c| c > '\u{20}' && c != '\u{7f}')
        .collect::<String>()
        .to_lowercase();
    let name_end = address
        .char_indices()
        .find(|&(at, c)| {
            !(c.is_ascii_lowercase() || (at > 0 && (c.is_ascii_digit() || "+.-".contains(c))))
        })
        .map_or(address.len(), |(at, _)| at);
    let scheme =
        (name_end > 0 && address[name_end..].starts_with(':')).then(|| &address[..name_end]);
    match scheme {
        Some(scheme) if SCRIPT_SCHEMES.contains(&scheme) => {
            tag == "img" && is_safe_data_image(&address)
        }
        _ => true,
    }
}

const STYLE_PROPERTIES: [&str; 7] = [
    "color",
    "background-color",
    "text-decoration",
    "text-decoration-line",
    "text-align",
    "font-weight",
    "font-style",
];
const STYLE_FUNCTIONS: [&str; 4] = ["rgb", "rgba", "hsl", "hsla"];

/// JavaScript's `\w`, which is ASCII.
fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// `STYLE_VALUE`, `/^[#\w\s(),.%+-]+$/`.
fn is_style_value(value: &str) -> bool {
    !value.is_empty()
        && value
            .chars()
            .all(|c| is_word(c) || is_js_whitespace(c) || "#(),.%+-".contains(c))
}

/// The names `STYLE_FUNCTION`, `/([\w-]+)\s*\(/g`, finds in `value`: each run
/// of word characters and hyphens that whitespace and a `(` follow. A shorter
/// part of a run is never followed by them, so the regex matches whole runs.
fn style_functions(value: &str) -> Vec<&str> {
    let is_name = |c: char| is_word(c) || c == '-';
    let mut names = Vec::new();
    let mut at = 0;
    while let Some(start) = value[at..].find(is_name).map(|found| at + found) {
        let end = value[start..]
            .find(|c: char| !is_name(c))
            .map_or(value.len(), |found| start + found);
        if value[end..]
            .trim_start_matches(is_js_whitespace)
            .starts_with('(')
        {
            names.push(&value[start..end]);
        }
        at = end;
    }
    names
}

/// `safeStyle`: the declarations of `style` that set a colour or a text
/// decoration, or `None` when none do.
fn safe_style(style: &str) -> Option<String> {
    let kept: Vec<String> = style
        .split(';')
        .filter_map(|declaration| {
            let (property, value) = declaration.split_once(':')?;
            let property = property.trim_matches(is_js_whitespace).to_lowercase();
            let value = value.trim_matches(is_js_whitespace);
            let allowed = STYLE_PROPERTIES.contains(&property.as_str())
                && is_style_value(value)
                && style_functions(value)
                    .into_iter()
                    .all(|name| STYLE_FUNCTIONS.contains(&name.to_lowercase().as_str()));
            allowed.then(|| format!("{property}:{value}"))
        })
        .collect();
    (!kept.is_empty()).then(|| kept.join(";"))
}

fn is_allowed_attribute(tag: &str, name: &str) -> bool {
    GLOBAL_ATTRS.contains(&name)
        || name.starts_with("data-")
        || name.starts_with("aria-")
        || tag_attrs(tag).contains(&name)
}

fn render_attribute(tag: &str, name: &str, value: &str) -> Option<String> {
    if !is_allowed_attribute(tag, name) {
        return None;
    }
    if URL_ATTRS.contains(&name) && !is_safe_address(tag, value) {
        return None;
    }
    let kept = if name == "style" {
        safe_style(&decode_entities(value))?
    } else {
        value.to_owned()
    };
    if kept.is_empty() && BARE_ATTRS.contains(&name) {
        return Some(format!(" {name}"));
    }
    let kept = kept
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    Some(format!(" {name}=\"{kept}\""))
}

/// `renderTag`: `tag` as inert markup, or `None` when it is not a tag this
/// export carries.
fn render_tag(tag: &Tag) -> Option<String> {
    let name = tag.name.as_str();
    if !HANDLED.contains(&name) && !PARSER_TAGS.contains(&name) {
        return None;
    }
    if tag.closing {
        return Some(format!("</{name}>"));
    }
    if name == "input"
        && !tag
            .attrs
            .iter()
            .any(|(attr, value)| attr == "type" && value == "checkbox")
    {
        return None;
    }
    let attributes: String = tag
        .attrs
        .iter()
        .filter_map(|(attr, value)| render_attribute(name, attr, value))
        .collect();
    let close = if tag.self_closing { " /" } else { "" };
    Some(format!("<{name}{attributes}{close}>"))
}

/// `readComment`: the end of a closed comment at `at` that no browser reads
/// differently from this scan, or `None`.
fn read_comment(html: &[char], at: usize, closes: &mut Finder) -> Option<usize> {
    if !html[at..].starts_with(&['<', '!', '-', '-']) {
        return None;
    }
    let close = closes.next(html, at + 4)?;
    let body = &html[at + 4..close];
    let early = body.starts_with(&['>']) || body.starts_with(&['-', '>']);
    let late = body.windows(4).any(|window| window == ['-', '-', '!', '>']);
    (!early && !late).then_some(close + 3)
}

/// `sanitizeExportHtml`: `html` with every tag that is not one this export
/// carries as escaped text, and every tag it carries rebuilt from an attribute
/// allowlist with no `on…` handler, no `srcdoc`, no script address and no
/// style but a colour.
pub fn sanitize_export_html(html: &str) -> String {
    let chars: Vec<char> = html.chars().collect();
    let line = Line::new(&chars);
    let mut closes = Finder::new(&['-', '-', '>']);
    let mut out = String::with_capacity(html.len());
    let mut last = 0;
    while let Some(at) = chars[last..]
        .iter()
        .position(|&c| c == '<')
        .map(|found| last + found)
    {
        out.extend(&chars[last..at]);
        if let Some(end) = read_comment(&chars, at, &mut closes) {
            out.extend(&chars[at..end]);
            last = end;
        } else if let Some((end, tag)) = read_html_tag(&line, at) {
            match render_tag(&tag) {
                Some(rendered) => out.push_str(&rendered),
                None => out.push_str(&escape_text(&chars[at..end].iter().collect::<String>())),
            }
            last = end;
        } else {
            out.push_str("&lt;");
            last = at + 1;
        }
    }
    out.extend(&chars[last..]);
    out
}

#[cfg(test)]
#[path = "html_export_tests.rs"]
mod tests;
