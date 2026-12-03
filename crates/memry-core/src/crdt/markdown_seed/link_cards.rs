//! The link-card marker line (`shared/src/link-card-marker.ts`,
//! `<!-- link-card:{…} -->`): display settings of a wiki link that is the only
//! content of the paragraph under the line.
//!
//! Under a valid marker the paragraph that is one link becomes a `wikiLink`
//! node (`applyLinkCard`), with every display prop written, before
//! [`super::wiki_links`] promotes the links left as text. A marker line is one only when `maskHtmlComments`
//! (`shared/src/html-comments.ts`) sets it aside: it names a valid setting and
//! sits directly before a paragraph that is one `[[link]]`, possibly after
//! other whole-line comments. Any other link-card line is an ordinary comment,
//! an `htmlComment` node ([`super::comments`] builds it).

use std::borrow::Cow;
use std::sync::LazyLock;

use serde_json::Value;

use crate::domain::journal_rules::js_trim;

use super::mask_word::mask_word;
use super::{SeedBlock, SeedInline, SeedKind, SeedMarks};

pub(super) const PREFIX: &str = "<!-- link-card:";

/// A wiki link's card size (`LinkCardSize`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkSize {
    None,
    Small,
    Medium,
}

impl LinkSize {
    fn named(name: &str) -> Option<Self> {
        match name {
            "none" => Some(Self::None),
            "small" => Some(Self::Small),
            "medium" => Some(Self::Medium),
            _ => None,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Small => "small",
            Self::Medium => "medium",
        }
    }
}

/// A `wikiLink` node: `target` and `alias` as the link reads, the marks of the
/// text it was promoted from, and its display.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WikiLink {
    pub target: String,
    pub alias: String,
    pub marks: SeedMarks,
    pub size: LinkSize,
    pub cover: bool,
    pub preview: bool,
}

/// The settings a marker names (`parseLinkCardMarker`); each one it leaves out
/// takes the default.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Display {
    size: Option<LinkSize>,
    cover: Option<bool>,
    preview: Option<bool>,
}

/// What a line shaped like a link-card marker says.
enum Reading {
    Marker(Display),
    /// The JSON is an object and desktop's `parseLinkCardMarker` refuses it: an
    /// unknown size, a non-boolean flag or no setting.
    Invalid,
    /// `serde_json` refuses the text. `JSON.parse` may accept it (a lone
    /// surrogate escape, a number past `f64`, nesting past its limit), and
    /// which texts it does is not something this port guesses at.
    Undecided,
}

/// The JSON of a line shaped like `LINK_CARD_LINE_REGEX`,
/// `/^<!-- link-card:(\{.*\}) -->$/`, where `.` stops at a line terminator.
fn shape(line: &str) -> Option<&str> {
    let json = line.strip_prefix(PREFIX)?.strip_suffix(" -->")?;
    let braced = json.starts_with('{') && json.ends_with('}');
    (braced && !json.contains(['\n', '\r', '\u{2028}', '\u{2029}'])).then_some(json)
}

fn read(json: &str) -> Reading {
    let Ok(Value::Object(settings)) = serde_json::from_str::<Value>(json) else {
        return Reading::Undecided;
    };
    let mut display = Display {
        size: None,
        cover: None,
        preview: None,
    };
    if let Some(size) = settings.get("size") {
        match size.as_str().and_then(LinkSize::named) {
            Some(size) => display.size = Some(size),
            None => return Reading::Invalid,
        }
    }
    for (key, set) in [
        ("cover", &mut display.cover),
        ("preview", &mut display.preview),
    ] {
        match settings.get(key) {
            None => {}
            Some(Value::Bool(flag)) => *set = Some(*flag),
            Some(_) => return Reading::Invalid,
        }
    }
    if display.size.is_none() && display.cover.is_none() && display.preview.is_none() {
        return Reading::Invalid;
    }
    Reading::Marker(display)
}

/// `parseLinkCardMarker` on a trimmed line: the settings it names, or `None`
/// when it is no marker this seed reads (the line then stays a line of its
/// block).
pub(super) fn marker(trimmed: &str) -> Option<Display> {
    match read(shape(trimmed)?) {
        Reading::Marker(display) => Some(display),
        Reading::Invalid | Reading::Undecided => None,
    }
}

impl WikiLink {
    /// `{ ...props, ...DEFAULT_WIKI_LINK_DISPLAY, ...display }`.
    fn show(&mut self, display: &Display) {
        self.size = display.size.unwrap_or(LinkSize::None);
        self.cover = display.cover.unwrap_or(false);
        self.preview = display.preview.unwrap_or(false);
    }
}

/// `applyLinkCard`: puts the settings on the block's link. A block that is not
/// a paragraph holding only one link is left as it is.
pub(super) fn apply(display: &Display, block: &mut SeedBlock) {
    if block.kind != SeedKind::Paragraph {
        return;
    }
    // `soleWikiLinkNode`: an earlier marker above the same block made the link.
    if let [SeedInline::WikiLink(link)] = block.content.as_mut_slice() {
        link.show(display);
    } else if let Some(mut link) = promote(&block.content) {
        link.show(display);
        block.content = vec![SeedInline::WikiLink(link)];
    }
}

/// `promoteSoleWikiLinkText`: the link a paragraph's text reads exactly as,
/// when every run has the same style.
fn promote(content: &[SeedInline]) -> Option<WikiLink> {
    let mut joined = String::new();
    let mut shared: Option<&SeedMarks> = None;
    let mut same_style = true;
    for piece in content {
        let (text, marks) = match piece {
            SeedInline::Text { text, marks } => (text.as_str(), marks),
            // A line break is one `\n` of a run in the editor, as it is here.
            SeedInline::HardBreak { marks } => ("\n", marks),
            _ => return None,
        };
        // A link is a `link` item in BlockNote, not a text run.
        if marks.link.is_some() {
            return None;
        }
        same_style &= shared.is_none_or(|first| first == marks);
        shared.get_or_insert(marks);
        joined.push_str(text);
    }
    let (target, alias) = wiki_text(&joined)?;
    same_style.then(|| WikiLink {
        target,
        alias,
        marks: shared.cloned().unwrap_or_default(),
        size: LinkSize::None,
        cover: false,
        preview: false,
    })
}

/// `WIKI_LINK_TEXT`, `/^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/`, then the trimmed
/// target (which must not be empty) and the trimmed alias.
fn wiki_text(joined: &str) -> Option<(String, String)> {
    let inner = joined.strip_prefix("[[")?.strip_suffix("]]")?;
    if inner.contains(']') {
        return None;
    }
    let (target, alias) = match inner.split_once('|') {
        Some((target, alias)) if !target.is_empty() && !alias.is_empty() => (target, alias),
        Some(_) => return None,
        None if inner.is_empty() => return None,
        None => (inner, ""),
    };
    let target = js_trim(target);
    (!target.is_empty()).then(|| (target.to_owned(), js_trim(alias).to_owned()))
}

/// `LINK_PARAGRAPH`: a line that is one `[[link]]` under emphasis markers,
/// `(?:[*_]|~~)*\[\[[^\]|\n]+(?:\|[^\]\n]+)?\]\](?:[*_]|~~)*`.
fn is_link_paragraph(line: &str) -> bool {
    fn without_emphasis(mut text: &str) -> &str {
        while let Some(rest) = text.strip_prefix(['*', '_']).or(text.strip_prefix("~~")) {
            text = rest;
        }
        text
    }
    let Some(rest) = without_emphasis(line).strip_prefix("[[") else {
        return false;
    };
    let Some(close) = rest.find(']') else {
        return false;
    };
    let Some(after) = rest[close..].strip_prefix("]]") else {
        return false;
    };
    let inner = &rest[..close];
    let spelled = match inner.split_once('|') {
        Some((target, alias)) => !target.is_empty() && !alias.is_empty(),
        None => !inner.is_empty(),
    };
    spelled && without_emphasis(after).is_empty()
}

/// For each line, whether `linkParagraphFollows` holds from its start: it is a
/// link paragraph, or a whole-line `<!-- … -->` comment with a newline after it
/// and the answer for the next line.
fn link_paragraph_follows(lines: &[&str]) -> Vec<bool> {
    const COMMENT_LINE_MIN_LENGTH: usize = "<!--  -->".len();
    let mut follows = vec![false; lines.len()];
    for (at, line) in lines.iter().enumerate().rev() {
        let comment_line = at + 1 < lines.len()
            && line.len() >= COMMENT_LINE_MIN_LENGTH
            && line.starts_with("<!-- ")
            && line.ends_with(" -->");
        follows[at] = if comment_line {
            follows[at + 1]
        } else {
            is_link_paragraph(line)
        };
    }
    follows
}

/// The word a set-aside marker's `<!--` becomes (`LINK_CARD_KEEP`).
pub(super) fn keep_word() -> &'static str {
    static WORD: LazyLock<String> = LazyLock::new(|| format!("MEMRYLINKCARD{}", mask_word()));
    &WORD
}

/// The note with each marker line `maskHtmlComments` keeps set aside, so the
/// comment walk leaves it as written: a valid marker directly before a link
/// paragraph, and a line this port cannot read, which stays raw and so sends
/// its block to the fallback.
pub(super) fn set_aside(markdown: &str) -> Cow<'_, str> {
    if !markdown.contains(PREFIX) {
        return Cow::Borrowed(markdown);
    }
    let lines: Vec<&str> = markdown.split('\n').collect();
    let follows = link_paragraph_follows(&lines);
    let keep = keep_word();
    let kept: Vec<Cow<str>> = lines
        .iter()
        .enumerate()
        .map(|(at, line)| {
            let aside = at + 1 < lines.len()
                && shape(line).is_some_and(|json| match read(json) {
                    Reading::Marker(_) => follows[at + 1],
                    Reading::Invalid => false,
                    Reading::Undecided => true,
                });
            if aside {
                Cow::Owned(line.replacen("<!--", keep, 1))
            } else {
                Cow::Borrowed(*line)
            }
        })
        .collect();
    Cow::Owned(kept.join("\n"))
}

/// [`set_aside`] undone.
pub(super) fn restore(masked: String) -> String {
    let keep = keep_word();
    if masked.contains(keep) {
        masked.replace(keep, "<!--")
    } else {
        masked
    }
}

/// Whether the comment walk makes a node of `source`: a closed link-card
/// comment on one line that no marker claimed. `<!-- link-card:` ends in a
/// colon, so the `-->` that closes it cannot overlap the prefix.
pub(super) fn is_comment(source: &str) -> bool {
    source.starts_with(PREFIX) && source.ends_with("-->") && !source.contains('\n')
}

impl WikiLink {
    /// The node's props, every one, as y-prosemirror writes its `attrs`.
    pub(super) fn write_attributes(
        &self,
        txn: &mut yrs::TransactionMut,
        element: &yrs::XmlElementRef,
    ) {
        use yrs::{Any, Xml as _};
        let text = |value: &str| Any::String(value.into());
        let attributes = [
            ("alias", text(&self.alias)),
            ("backgroundColor", text("default")),
            ("bold", Any::Bool(self.marks.bold)),
            ("code", Any::Bool(self.marks.code)),
            ("cover", Any::Bool(self.cover)),
            ("italic", Any::Bool(self.marks.italic)),
            ("preview", Any::Bool(self.preview)),
            ("size", text(self.size.name())),
            ("strike", Any::Bool(self.marks.strike)),
            ("target", text(&self.target)),
            ("textColor", text("default")),
            ("underline", Any::Bool(false)),
        ];
        for (name, value) in attributes {
            element.insert_attribute(txn, name, value);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link_card(settings: &str) -> String {
        format!("{PREFIX}{settings} -->")
    }

    #[test]
    fn a_marker_names_one_valid_setting() {
        for (json, size, cover, preview) in [
            (r#"{"size":"small"}"#, Some(LinkSize::Small), None, None),
            (r#"{"size":"none"}"#, Some(LinkSize::None), None, None),
            (r#"{"cover":true,"x":1}"#, None, Some(true), None),
            (r#"{"preview":false}"#, None, None, Some(false)),
        ] {
            let read = marker(&link_card(json)).unwrap_or_else(|| panic!("{json}"));
            assert_eq!(
                (read.size, read.cover, read.preview),
                (size, cover, preview)
            );
        }
        for json in [
            "{}",
            r#"{"x":1}"#,
            r#"{"size":"huge"}"#,
            r#"{"size":null}"#,
            r#"{"cover":"yes"}"#,
            r#"{"cover":true"#,
            "[1]",
        ] {
            assert!(marker(&link_card(json)).is_none(), "{json}");
        }
        assert!(marker("<!-- link-card:{\"cover\":true} --> ").is_none());
    }

    #[test]
    fn json_the_port_cannot_read_is_undecided_not_invalid() {
        assert!(matches!(
            read(r#"{"cover":true,"x":"\ud800"}"#),
            Reading::Undecided
        ));
        assert!(matches!(read(r#"{"cover":1e999}"#), Reading::Undecided));
        assert!(matches!(read(r#"{"cover":tru}"#), Reading::Undecided));
        assert!(matches!(read(r#"{"cover":1}"#), Reading::Invalid));
    }

    #[test]
    fn only_a_closed_one_line_comment_is_a_node() {
        for (source, node) in [
            (r#"<!-- link-card:{"size":"small"} -->"#, true),
            ("<!-- link-card:-->", true),
            ("<!-- link-card:{", false),
            (r#"<!-- link-card:{"size":"small"} unfinished"#, false),
            ("<!-- link-card:{\n-->", false),
            ("<!-- note -->", false),
        ] {
            assert_eq!(is_comment(source), node, "{source:?}");
        }
    }

    #[test]
    fn a_link_paragraph_is_one_link_under_emphasis() {
        for yes in ["[[a]]", "**[[a|b]]**", "~~_[[a]]_~~", "[[ ]]", "[[[a]]"] {
            assert!(is_link_paragraph(yes), "{yes}");
        }
        for no in [
            "", "[[a]] b", " [[a]]", "[[a]", "[[a|]]", "[[|a]]", "[[]]", "~[[a]]", "[[a]]]",
        ] {
            assert!(!is_link_paragraph(no), "{no:?}");
        }
    }

    #[test]
    fn a_marker_is_set_aside_only_before_a_link_paragraph() {
        let line = link_card(r#"{"size":"small"}"#);
        let kept = |text: &str| restore(set_aside(text).into_owned());
        for (text, aside) in [
            (format!("{line}\n[[a]]"), true),
            (format!("{line}\n<!-- x -->\n[[a]]"), true),
            (format!("{line}\n\n[[a]]"), false),
            (format!("{line}\nplain [[a]]"), false),
            (format!("[[a]]\n{line}"), false),
            (format!("{line}\n"), false),
        ] {
            let masked = set_aside(&text).into_owned();
            assert_eq!(masked.contains(keep_word()), aside, "{text:?}");
            assert_eq!(kept(&text), text);
        }
    }
}
