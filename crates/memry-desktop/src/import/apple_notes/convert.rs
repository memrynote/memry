//! `convert-doc.ts`: a decoded note (text and attribute runs) to markdown. Headings, bold,
//! italic, strikethrough, lists, checkboxes, monospace, blockquotes and links; an inline file
//! becomes the placeholder `![](apple-notes-attachment:<id>)` the importer resolves, a scan or
//! drawing an "unsupported attachment" marker.
//!
//! Runs cover UTF-16 units of the text, as in JavaScript. A run boundary that splits a
//! surrogate pair (Apple Notes writes none) gives U+FFFD where JavaScript kept the halves.

use memry_core::markdown::frontmatter::{is_js_whitespace, js_trim};

use super::proto::{AttributeRun, DecodedNote};

/// `ATTACHMENT_TOKEN_PREFIX`.
pub const ATTACHMENT_TOKEN_PREFIX: &str = "apple-notes-attachment:";

/// The indent a list line keeps, in tabs. Electron wrote any `indentAmount`, so a crafted note
/// could ask for two billion tabs per line; Apple Notes indents a few levels.
pub(super) const MAX_INDENT: i32 = 100;

const INLINE_TEXT_UTI: &str = "com.apple.notes.inlinetextattachment";

/// `DEFERRED_UTIS`: scans and drawings.
const DEFERRED_UTIS: [&str; 5] = [
    "com.apple.notes.gallery",
    "com.apple.paper.doc.scan",
    "com.apple.paper",
    "com.apple.drawing",
    "com.apple.drawing.2",
];

const TITLE: i32 = 0;
const HEADING: i32 = 1;
const SUBHEADING: i32 = 2;
const MONOSPACED: i32 = 4;
const DOTTED_LIST: i32 = 100;
const DASHED_LIST: i32 = 101;
const NUMBERED_LIST: i32 = 102;
const CHECKBOX: i32 = 103;

/// `ConvertedNote`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ConvertedNote {
    pub markdown: String,
    /// Inline attachment identifiers in encounter order, repeats kept.
    pub attachment_ids: Vec<String>,
}

/// `String.prototype.slice` over UTF-16 units.
fn js_slice(units: &[u16], start: i64, end: i64) -> String {
    let len = units.len() as i64;
    let clamp = |at: i64| {
        if at < 0 {
            (len + at).max(0)
        } else {
            at.min(len)
        }
    };
    let (start, end) = (clamp(start), clamp(end));
    if start >= end {
        return String::new();
    }
    String::from_utf16_lossy(&units[start as usize..end as usize])
}

/// `segmentRuns`: each run with the text it covers. A negative length covers nothing; in
/// Electron it also moved the next run back, so a crafted note of alternating lengths repeated
/// its whole text once per run, output quadratic in the input.
fn segments(doc: &DecodedNote) -> Vec<(&AttributeRun, String)> {
    let mut offset = 0i64;
    doc.runs
        .iter()
        .map(|run| {
            let length = i64::from(run.length.max(0));
            let text = js_slice(&doc.text, offset, offset + length);
            offset += length;
            (run, text)
        })
        .collect()
}

fn style_type(run: &AttributeRun) -> i32 {
    run.style.as_ref().map_or(-1, |style| style.style_type)
}

/// `applyInlineFormatting`.
fn inline(run: &AttributeRun, text: &str) -> String {
    if text.chars().all(is_js_whitespace) {
        return text.to_owned();
    }
    let mut out = match run.font_weight {
        1 => format!("**{text}**"),
        2 => format!("*{text}*"),
        3 => format!("***{text}***"),
        _ => text.to_owned(),
    };
    if run.strikethrough {
        out = format!("~~{out}~~");
    }
    if !run.link.is_empty() && run.link != text {
        out = format!("[{out}]({})", run.link);
    }
    out
}

/// Each run of characters matching `is_run` replaced by `with`.
fn collapse(text: &str, is_run: impl Fn(char) -> bool, min: usize, with: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut run = String::new();
    for c in text.chars() {
        if is_run(c) {
            run.push(c);
            continue;
        }
        out.push_str(if run.chars().count() >= min {
            with
        } else {
            &run
        });
        run.clear();
        out.push(c);
    }
    out.push_str(if run.chars().count() >= min {
        with
    } else {
        &run
    });
    out
}

/// `.replace(/\n{3,}/g, '\n\n')`.
pub(super) fn collapse_blank_lines(text: &str) -> String {
    collapse(text, |c| c == '\n', 3, "\n\n")
}

/// `noteToCellMarkdown`: one table cell as single-line inline markdown.
pub(super) fn cell_markdown(doc: &DecodedNote) -> String {
    let mut out = String::new();
    for (run, text) in segments(doc) {
        if run.attachment.is_some() {
            continue;
        }
        let parts: Vec<String> = text
            .split('\n')
            .map(|part| {
                if part.is_empty() {
                    String::new()
                } else {
                    inline(run, part)
                }
            })
            .collect();
        out.push_str(&parts.join("\n"));
    }
    let mut escaped = String::with_capacity(out.len());
    for c in out.chars() {
        if matches!(c, '\\' | '|') {
            escaped.push('\\');
        }
        escaped.push(c);
    }
    let one_line = collapse(
        &escaped,
        |c| matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}'),
        1,
        " ",
    );
    js_trim(&collapse(&one_line, is_js_whitespace, 2, " ")).to_owned()
}

/// `isAttachmentOnlyLine`: `^!\[\]\(apple-notes-attachment:[^)]+\)$`.
fn is_attachment_only(line: &str) -> bool {
    line.strip_prefix("![](")
        .and_then(|rest| rest.strip_prefix(ATTACHMENT_TOKEN_PREFIX))
        .and_then(|rest| rest.strip_suffix(')'))
        .is_some_and(|id| !id.is_empty() && !id.contains(')'))
}

/// The state of `docToMarkdown`'s line builder.
struct Lines<'a> {
    lines: Vec<String>,
    current: String,
    line_run: Option<&'a AttributeRun>,
    monospace: bool,
    list_number: u64,
}

impl<'a> Lines<'a> {
    /// `lineMarkdownPrefix`.
    fn prefix(&mut self, run: &AttributeRun) -> String {
        let style = run.style.as_ref();
        let kind = style_type(run);
        let indent =
            "\t".repeat(style.map_or(0, |style| style.indent.clamp(0, MAX_INDENT)) as usize);
        let quote = if style.is_some_and(|style| style.blockquote) {
            "> "
        } else {
            ""
        };
        if kind != NUMBERED_LIST {
            self.list_number = 0;
        }
        match kind {
            TITLE => format!("{quote}# "),
            HEADING => format!("{quote}## "),
            SUBHEADING => format!("{quote}### "),
            DASHED_LIST | DOTTED_LIST => format!("{quote}{indent}- "),
            NUMBERED_LIST => {
                self.list_number += 1;
                format!("{quote}{indent}{}. ", self.list_number)
            }
            CHECKBOX => {
                let checked = style.is_some_and(|style| style.checked);
                format!("{quote}{indent}- {} ", if checked { "[x]" } else { "[ ]" })
            }
            _ => quote.to_owned(),
        }
    }

    /// `flushLine`.
    fn flush(&mut self, run: Option<&'a AttributeRun>) {
        let current = std::mem::take(&mut self.current);
        match run {
            Some(run) if !self.monospace && !is_attachment_only(&current) => {
                let prefix = self.prefix(run);
                self.lines.push(prefix + &current);
            }
            _ => self.lines.push(current),
        }
        self.line_run = None;
    }

    /// `setMonospace`.
    fn set_monospace(&mut self, next: bool) {
        if next == self.monospace {
            return;
        }
        if next {
            if !self.current.is_empty() {
                self.flush(self.line_run);
            }
            if !self.lines.is_empty() {
                self.lines.push(String::new());
            }
        } else if !self.current.is_empty() {
            if self.current.ends_with('\n') {
                self.current.pop();
            }
            self.flush(self.line_run);
        }
        self.lines.push("```".to_owned());
        self.monospace = next;
    }
}

/// `docToMarkdown`.
pub(super) fn doc_to_markdown(doc: &DecodedNote) -> ConvertedNote {
    let mut attachment_ids = Vec::new();
    let mut out = Lines {
        lines: Vec::new(),
        current: String::new(),
        line_run: None,
        monospace: false,
        list_number: 0,
    };
    let segments = segments(doc);
    for (run, text) in segments.iter().map(|(run, text)| (*run, text.as_str())) {
        out.set_monospace(style_type(run) == MONOSPACED);
        if let Some(info) = &run.attachment {
            let uti = info.type_uti.as_str();
            if !uti.is_empty() && uti.starts_with(INLINE_TEXT_UTI) {
                // Hashtags, mentions and internal links carry no text to recover.
            } else if DEFERRED_UTIS.contains(&uti) {
                out.current
                    .push_str(&format!(" *(unsupported attachment: {uti})* "));
            } else if !info.identifier.is_empty() {
                attachment_ids.push(info.identifier.clone());
                out.current.push_str(&format!(
                    "![]({ATTACHMENT_TOKEN_PREFIX}{})",
                    info.identifier
                ));
            }
            out.line_run = out.line_run.or(Some(run));
            continue;
        }
        if out.monospace {
            out.current.push_str(text);
            continue;
        }
        let parts: Vec<&str> = text.split('\n').collect();
        for (index, part) in parts.iter().enumerate() {
            if !part.is_empty() {
                out.current.push_str(&inline(run, part));
            }
            if index < parts.len() - 1 {
                out.flush(Some(run));
            } else if !part.is_empty() {
                out.line_run = Some(run);
            }
        }
    }
    if out.monospace {
        out.set_monospace(false);
    } else if !out.current.is_empty() || out.line_run.is_some() {
        out.flush(out.line_run);
    }
    let markdown = js_trim(&collapse_blank_lines(&out.lines.join("\n"))).to_owned();
    ConvertedNote {
        markdown,
        attachment_ids,
    }
}
