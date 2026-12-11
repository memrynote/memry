//! `renderNotePdf` of `apps/cli/src/app-core/note-files.ts:260-361`: a one-page PDF 1.4 of the
//! note as plain text in Helvetica, byte for byte. The body loses its markup
//! (`markdownToPlainText`), lines wrap at 86 UTF-16 units, the page keeps what fits, and every
//! character outside printable ASCII is a `?` per UTF-16 unit (`pdfEscape`).

use std::sync::LazyLock;

use regex::Regex;

use crate::CliError;
use crate::export::{ExportNote, ExportOptions, date, exported_body, wiki_links_to_text};
use crate::note_record::regex;

/// A page size of `--page-size`, in points.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PageSize {
    width: u32,
    height: u32,
}

impl PageSize {
    /// `A4` without the flag. The TypeScript crashed on any other name with `Cannot read
    /// properties of undefined (reading 'height')`; the name is refused here in words
    /// (`tests/golden/deliberate-differences.json`).
    pub fn parse(name: Option<&str>) -> Result<Self, CliError> {
        let (width, height) = match name.unwrap_or("A4") {
            "A4" => (595, 842),
            "Letter" => (612, 792),
            "Legal" => (612, 1008),
            other => {
                return Err(format!("Invalid page size: {other}. Use A4, Letter or Legal.").into());
            }
        };
        Ok(Self { width, height })
    }
}

/// The longest line, in UTF-16 units (`wrapLine(line, 86)`).
const LINE_UNITS: usize = 86;

pub fn render_note_pdf(note: &ExportNote, options: &ExportOptions, page: PageSize) -> String {
    let mut lines = vec![note.title.clone(), String::new()];
    if options.include_metadata {
        lines.push(format!("Created: {}", date(&note.created_at)));
        lines.push(format!("Modified: {}", date(&note.modified_at)));
        lines.push(if note.tags.is_empty() {
            String::new()
        } else {
            let tags: Vec<String> = note.tags.iter().map(|tag| format!("#{tag}")).collect();
            format!("Tags: {}", tags.join(" "))
        });
        lines.push(String::new());
    }
    let plain = markdown_to_plain_text(&exported_body(&note.content, options));
    lines.extend(
        plain
            .split('\n')
            .map(|line| line.strip_suffix('\r').unwrap_or(line).to_owned()),
    );
    let fits = (page.height as usize - 144) / 16;
    let shown: Vec<String> = lines
        .iter()
        .flat_map(|line| wrap_line(line))
        .take(fits)
        .map(|line| format!("({}) Tj T*", pdf_escape(&line)))
        .collect();
    let content = [
        "BT".to_owned(),
        "/F1 12 Tf".to_owned(),
        "16 TL".to_owned(),
        format!("72 {} Td", page.height - 72),
    ]
    .into_iter()
    .chain(shown)
    .chain(["ET".to_owned()])
    .collect::<Vec<_>>()
    .join("\n");

    let objects = [
        "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n".to_owned(),
        "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n".to_owned(),
        format!(
            "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {} {}] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
            page.width, page.height
        ),
        "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n".to_owned(),
        format!(
            "5 0 obj\n<< /Length {} >>\nstream\n{content}\nendstream\nendobj\n",
            content.len()
        ),
    ];
    // The TypeScript string literal holds the backslashes, so the file does too.
    let mut pdf = String::from("%PDF-1.4\n%\\xE2\\xE3\\xCF\\xD3\n");
    let mut offsets = Vec::new();
    for object in &objects {
        offsets.push(pdf.len());
        pdf.push_str(object);
    }
    let xref = pdf.len();
    pdf.push_str(&format!("xref\n0 {}\n", objects.len() + 1));
    pdf.push_str("0000000000 65535 f \n");
    for offset in offsets {
        pdf.push_str(&format!("{offset:010} 00000 n \n"));
    }
    pdf.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    ));
    pdf
}

/// `markdownToPlainText`.
fn markdown_to_plain_text(markdown: &str) -> String {
    static FENCE: LazyLock<Regex> = LazyLock::new(|| regex(r"(?s)```.*?```"));
    static INLINE_CODE: LazyLock<Regex> = LazyLock::new(|| regex(r"`([^`]+)`"));
    static IMAGE: LazyLock<Regex> = LazyLock::new(|| regex(r"!\[([^\]]*)\]\([^)]+\)"));
    static LINK: LazyLock<Regex> = LazyLock::new(|| regex(r"\[([^\]]+)\]\([^)]+\)"));
    static HEADING: LazyLock<Regex> = LazyLock::new(|| regex(r"\A#{1,6}\s+"));
    static QUOTE: LazyLock<Regex> = LazyLock::new(|| regex(r"\A>\s?"));
    static BULLET: LazyLock<Regex> = LazyLock::new(|| regex(r"\A[-*+]\s+"));
    static ORDERED: LazyLock<Regex> = LazyLock::new(|| regex(r"\A[0-9]+\.\s+"));
    static EMPHASIS: LazyLock<Regex> = LazyLock::new(|| regex(r"[*_~]{1,3}"));

    let text = wiki_links_to_text(markdown);
    let text = FENCE.replace_all(&text, |found: &regex::Captures<'_>| {
        found[0].replace("```", "")
    });
    let text = INLINE_CODE.replace_all(&text, "$1");
    let text = IMAGE.replace_all(&text, "$1");
    let text = LINK.replace_all(&text, "$1");
    let text = at_line_starts(&text, &HEADING, "");
    let text = at_line_starts(&text, &QUOTE, "");
    let text = at_line_starts(&text, &BULLET, "- ");
    let text = at_line_starts(&text, &ORDERED, "");
    EMPHASIS.replace_all(&text, "").into_owned()
}

/// A JavaScript `/^.../gm` replace: `anchored` (which starts with `\A`) tried at the start of
/// the text and after each line terminator (LF, CR, U+2028, U+2029), never inside an earlier
/// match. The regex crate's `(?m)^` knows only LF.
fn at_line_starts(text: &str, anchored: &Regex, replacement: &str) -> String {
    let starts = std::iter::once(0).chain(
        text.char_indices()
            .filter(|(_, c)| matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}'))
            .map(|(at, c)| at + c.len_utf8()),
    );
    let mut out = String::with_capacity(text.len());
    let mut done = 0;
    for start in starts {
        if start < done {
            continue;
        }
        if let Some(found) = anchored.find(&text[start..]) {
            out.push_str(&text[done..start]);
            out.push_str(replacement);
            done = start + found.end();
        }
    }
    out.push_str(&text[done..]);
    out
}

/// `wrapLine`: the words of the line (JavaScript white space runs between them) packed into
/// lines of at most [`LINE_UNITS`] UTF-16 units; a longer word stands alone. A line without
/// words is one empty line.
fn wrap_line(line: &str) -> Vec<String> {
    let mut lines = Vec::new();
    let mut current = String::new();
    let mut current_units = 0;
    for word in line
        .split(memry_core::markdown::frontmatter::is_js_whitespace)
        .filter(|word| !word.is_empty())
    {
        let units = word.encode_utf16().count();
        let next_units = if current.is_empty() {
            units
        } else {
            current_units + 1 + units
        };
        if next_units <= LINE_UNITS {
            if !current.is_empty() {
                current.push(' ');
            }
            current.push_str(word);
            current_units = next_units;
            continue;
        }
        if !current.is_empty() {
            lines.push(std::mem::take(&mut current));
        }
        current.push_str(word);
        current_units = units;
    }
    if !current.is_empty() || lines.is_empty() {
        lines.push(current);
    }
    lines
}

/// `pdfEscape`: printable ASCII, tab, LF and CR kept, anything else a `?` per UTF-16 unit, and
/// `\`, `(`, `)` escaped for a PDF string.
fn pdf_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\\' | '(' | ')' => {
                out.push('\\');
                out.push(c);
            }
            '\t' | '\n' | '\r' | ' '..='~' => out.push(c),
            _ => out.extend(std::iter::repeat_n('?', c.len_utf16())),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The expected values are what the TypeScript `markdownToPlainText` returns for the input.
    #[test]
    fn line_start_rules_see_every_javascript_line_terminator() {
        assert_eq!(
            markdown_to_plain_text("a\r# h\u{2028}> q\u{2029}* b\n12. c"),
            "a\rh\u{2028}q\u{2029}- b\nc"
        );
        // `\s+` eats the blank lines after a bare `#`; the line start right after the match is
        // still tried.
        assert_eq!(markdown_to_plain_text("#\n\n# x\ny"), "x\ny");
    }

    #[test]
    fn wrapping_counts_utf16_units() {
        let word = "\u{1F600}".repeat(43);
        assert_eq!(
            wrap_line(&format!("{word} a")),
            [word.clone(), "a".to_owned()]
        );
        assert_eq!(wrap_line(" \t "), [""]);
        assert_eq!(pdf_escape("é\u{1F600}(\\)"), "???\\(\\\\\\)");
    }
}
