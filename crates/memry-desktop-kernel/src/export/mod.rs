//! Note export to a self-contained HTML document, the port of Electron's
//! `apps/desktop/src/main/lib/export-utils.ts` and `export-image-inliner.ts`.
//! `packages/contracts/test-vectors/export.json` holds the Electron output this
//! module reproduces (`tests/export_vectors.rs`).

mod details;
mod footnotes;
mod header;
mod icons;
mod inline_images;
mod markdown;
mod marked;

use crate::vault::properties_file::Definitions;
use chrono::NaiveDate;
use memry_core::markdown::shared::task_block::strip_task_block_suffixes;
use serde_json::{Map, Value};

use crate::shell::file_open::is_reserved_device_name;

pub use icons::{IconPart, library_icon};
pub use inline_images::{
    ImageSource, MAX_DATA_URI_LEN, inline_export_images, inline_export_images_to_writer,
};
#[cfg(feature = "test-hooks")]
pub use inline_images::{
    image_reads, inline_export_images_between, inline_export_images_to_writer_between,
};
#[cfg(feature = "test-hooks")]
pub use markdown::steps;
/// The command line's `notes export-html` renders through it (`crates/memrynote-cli/src/export.rs`).
pub use marked::render_markdown;

/// The note fields an export prints.
#[derive(Debug, Clone)]
pub struct NoteExport<'a> {
    pub title: &'a str,
    pub content: &'a str,
    /// The stored note icon: a bare emoji, `icon:<Name>` or `custom:<id>`.
    pub icon: Option<&'a str>,
    /// Optional icon badge background color id (`@memry/contracts/icon-colors`).
    pub icon_color: Option<&'a str>,
    pub tags: &'a [String],
    /// Local calendar dates, as `toLocaleDateString` printed them.
    pub created: NaiveDate,
    pub modified: NaiveDate,
}

/// An uploaded icon row: its extension and base64 bytes.
#[derive(Debug, Clone)]
pub struct CustomIcon {
    pub ext: String,
    pub data: String,
}

pub struct RenderOptions<'a> {
    /// Icon, dates and tags in the header. On by default.
    pub include_metadata: bool,
    /// Keep each task's `{task:<id>}` suffix. Off by default.
    pub include_task_markers: bool,
    /// Looks up an uploaded icon by id, for a note whose icon is `custom:<id>`.
    pub find_custom_icon: &'a dyn Fn(&str) -> Option<CustomIcon>,
}

/// The export stylesheet, `getEmbeddedStyles()` without its leading line break
/// and trailing indent.
const STYLES: &str = include_str!("styles.css");

/// `getEmbeddedStyles()` byte for byte.
pub fn embedded_styles() -> String {
    format!("\n{STYLES}  ")
}

/// Keeps script from running when the exported file is opened, behind the
/// export's own guard: raw HTML the editor shows as text is written as text,
/// and the tags it keeps lose every handler and script address
/// (`markdown::markdown_to_html`). Electron's export has no such line; it is
/// the one line `tests/export_vectors.rs` takes out before comparing.
pub const CONTENT_SECURITY_POLICY: &str = "  <meta http-equiv=\"Content-Security-Policy\" content=\"script-src 'none'; object-src 'none'\">\n";

/// `renderNoteAsHtml`: the note as a complete HTML document.
pub fn render_note_as_html(note: &NoteExport<'_>, options: &RenderOptions<'_>) -> String {
    render_document(note, options, None, false)
}

pub(crate) fn render_document(
    note: &NoteExport<'_>,
    options: &RenderOptions<'_>,
    properties: Option<(&Map<String, Value>, &Definitions)>,
    include_comments: bool,
) -> String {
    let properties = properties
        .map(|(values, definitions)| details::properties(values, definitions))
        .unwrap_or_default();
    let stripped;
    let body = if options.include_task_markers {
        note.content
    } else {
        stripped = strip_task_block_suffixes(note.content);
        &stripped
    };
    let (content, comments) = markdown::markdown_to_html(body, include_comments);
    let extra_styles = if properties.is_empty() && comments.is_empty() {
        ""
    } else {
        include_str!("details.css")
    };
    let metadata = if options.include_metadata {
        header::metadata_section(note)
    } else {
        String::new()
    };
    let title = escape_html(note.title);
    format!(
        "<!DOCTYPE html>
<html lang=\"en\">
<head>
  <meta charset=\"utf-8\">
{CONTENT_SECURITY_POLICY}  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">
  <meta name=\"generator\" content=\"memrynote\">
  <title>{title}</title>
  <style>{styles}{extra_styles}</style>
</head>
<body>
  <article>
    <header class=\"note-header\">
      {icon}
      <h1 class=\"note-title\">{title}</h1>
      {metadata}{properties}
    </header>
    <main class=\"note-content\">
      {content}
    </main>{comments}
  </article>
</body>
</html>",
        styles = embedded_styles(),
        icon = header::render_note_icon(note.icon, note.icon_color, options.find_custom_icon),
    )
}

/// `escapeHtml`.
pub fn escape_html(text: &str) -> String {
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

/// `sanitizeFilename`: the platform-forbidden characters removed, whitespace
/// runs collapsed, trimmed, cut to 200 UTF-16 units.
pub fn sanitize_filename(filename: &str) -> String {
    let kept: String = filename
        .chars()
        .filter(|c| !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'))
        .collect();
    let mut collapsed = String::with_capacity(kept.len());
    let mut in_space = false;
    for c in kept.chars() {
        if is_js_space(c) {
            if !in_space {
                collapsed.push(' ');
            }
            in_space = true;
        } else {
            collapsed.push(c);
            in_space = false;
        }
    }
    let trimmed = js_trim(&collapsed);
    let units: Vec<u16> = trimmed.encode_utf16().take(200).collect();
    String::from_utf16_lossy(&units)
}

/// The save dialog's default name for an exported note: [`sanitize_filename`] (pinned by the
/// `export.json` vectors) with control characters dropped, trailing dots and spaces trimmed
/// (Windows strips them), `Untitled` when nothing is left, and a `_` after the base of a
/// reserved device name, as [`crate::vault::paths::sanitize_new_filename`] does. Electron
/// offers `${sanitizeFilename(note.title)}.pdf` as is (`notes-handlers.ts:1010`, `:1098`), so
/// a note titled `???` gets the hidden name `.pdf` and one titled `CON` gets `CON.pdf`, which
/// Windows refuses to create.
pub fn export_file_name(title: &str, ext: &str) -> String {
    let without_controls: String = title
        .chars()
        .filter(|c| !c.is_control() || is_js_space(*c))
        .collect();
    let name = sanitize_filename(&without_controls);
    let stem = name.trim_end_matches(['.', ' ']);
    if stem.is_empty() {
        return format!("Untitled.{ext}");
    }
    if is_reserved_device_name(stem) {
        let (base, rest) = stem.split_at(stem.find('.').unwrap_or(stem.len()));
        return format!("{base}_{rest}.{ext}");
    }
    format!("{stem}.{ext}")
}

/// JavaScript's `\s` and `String.prototype.trim` set.
fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_space)
}

#[cfg(test)]
mod tests {
    use super::export_file_name;

    #[test]
    fn export_file_name_is_never_hidden_or_trailing_dotted() {
        assert_eq!(export_file_name("???", "pdf"), "Untitled.pdf");
        assert_eq!(export_file_name("...", "pdf"), "Untitled.pdf");
        assert_eq!(export_file_name("<>", "html"), "Untitled.html");
        assert_eq!(export_file_name("Report.", "html"), "Report.html");
        assert_eq!(export_file_name("Report . ", "pdf"), "Report.pdf");
        assert_eq!(export_file_name("a\u{0}b", "pdf"), "ab.pdf");
        assert_eq!(export_file_name("a\nb", "pdf"), "a b.pdf");
        assert_eq!(export_file_name("Plan: Q1/Q2", "pdf"), "Plan Q1Q2.pdf");
        assert_eq!(export_file_name("CON", "pdf"), "CON_.pdf");
        assert_eq!(export_file_name("nul", "html"), "nul_.html");
        assert_eq!(export_file_name("COM1", "pdf"), "COM1_.pdf");
        assert_eq!(export_file_name("LPT9", "pdf"), "LPT9_.pdf");
        assert_eq!(export_file_name("con.", "pdf"), "con_.pdf");
        assert_eq!(export_file_name("aux.notes", "pdf"), "aux_.notes.pdf");
        assert_eq!(export_file_name("Console", "pdf"), "Console.pdf");
    }
}
