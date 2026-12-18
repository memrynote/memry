//! The header of an exported note: its icon and metadata (`export-utils.ts`
//! `renderNoteIcon`, `libraryIconSvg`, `customIconDataUri` and the metadata
//! template of `renderNoteAsHtml`).

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use chrono::NaiveDate;

use super::icons::{IconPart, library_icon};
use super::{CustomIcon, NoteExport, escape_html};
use crate::vault::svg::sanitize_svg_bytes;

const LIBRARY_ICON_PREFIX: &str = "icon:";
const CUSTOM_ICON_PREFIX: &str = "custom:";

/// `formatDate`: `toLocaleDateString('en-US', { year, month: 'long', day })`.
pub(super) fn format_date(date: NaiveDate) -> String {
    date.format("%B %-d, %Y").to_string()
}

pub(super) fn metadata_section(note: &NoteExport<'_>) -> String {
    let tags = if note.tags.is_empty() {
        String::new()
    } else {
        let spans: String = note
            .tags
            .iter()
            .map(|tag| format!("<span class=\"tag\">#{}</span>", escape_html(tag)))
            .collect();
        format!("\n        <div class=\"note-tags\">\n          {spans}\n        </div>\n      ")
    };
    format!(
        "
      <div class=\"note-meta\">
        <span class=\"note-meta-item\">
          <strong>Created:</strong> {created}
        </span>
        <span class=\"note-meta-item\">
          <strong>Modified:</strong> {modified}
        </span>
      </div>
      {tags}
    ",
        created = format_date(note.created),
        modified = format_date(note.modified),
    )
}

/// The header markup for a note's stored icon. An icon that cannot be resolved
/// is left out: its reference is not text to print.
///
/// When `icon_color` is `None`, emits the exact legacy markup pinned by
/// `packages/contracts/test-vectors/export.json`. When `Some`, wraps the icon
/// in a light-mode rounded badge matching `@memry/contracts/icon-colors`.
pub(super) fn render_note_icon(
    value: Option<&str>,
    icon_color: Option<&str>,
    find_custom_icon: &dyn Fn(&str) -> Option<CustomIcon>,
) -> String {
    let Some(value) = value.filter(|value| !value.is_empty()) else {
        return String::new();
    };
    let color = icon_color.filter(|color| !color.is_empty());
    let inner = if let Some(name) = value.strip_prefix(LIBRARY_ICON_PREFIX) {
        library_icon(name).map_or_else(String::new, |parts| {
            library_icon_svg(parts, color.is_some())
        })
    } else if let Some(id) = value.strip_prefix(CUSTOM_ICON_PREFIX) {
        find_custom_icon(id)
            .and_then(|icon| custom_icon_data_uri(&icon))
            .map_or_else(String::new, |src| {
                if color.is_some() {
                    format!(
                        "<img class=\"note-emoji\" style=\"width:32px;height:32px;margin:0;object-fit:contain;\" src=\"{}\" alt=\"\">",
                        escape_html(&src)
                    )
                } else {
                    format!(
                        "<img class=\"note-emoji\" src=\"{}\" alt=\"\">",
                        escape_html(&src)
                    )
                }
            })
    } else if color.is_some() {
        format!(
            "<span class=\"note-emoji\" style=\"font-size:28px;margin:0;\">{}</span>",
            escape_html(value)
        )
    } else {
        format!("<span class=\"note-emoji\">{}</span>", escape_html(value))
    };
    if inner.is_empty() {
        return inner;
    }
    let Some(color_id) = color else {
        return inner;
    };
    let (bg, border, fg) = light_badge_tone(color_id);
    format!(
        "<span class=\"note-emoji-badge\" style=\"display:inline-flex;align-items:center;justify-content:center;width:56px;height:56px;border-radius:12px;border:1px solid {border};background-color:{bg};color:{fg};margin-bottom:16px;\">{inner}</span>"
    )
}

/// Light-mode `(bg, border, fg)` matching `@memry/contracts/icon-colors`.
fn light_badge_tone(id: &str) -> (&'static str, &'static str, &'static str) {
    match id {
        "coral" => ("#FFE8E5", "#F9B7B0", "#B02F27"),
        "pink" => ("#FFE7F1", "#F7B4D0", "#AD2660"),
        "orchid" => ("#F8E8FF", "#E4B5FA", "#8528AD"),
        "purple" => ("#F0E9FF", "#D2BCFA", "#652EB3"),
        "indigo" => ("#EAEBFF", "#BFC2FA", "#3E3EB0"),
        "cobalt" => ("#E6EEFF", "#B3CBFA", "#274CAD"),
        "blue" => ("#E3F1FF", "#A8D2FA", "#1A59A3"),
        "sky" => ("#DFF4FF", "#99DBFA", "#0E618A"),
        "cyan" => ("#DCF7FA", "#8EE0EB", "#0B6774"),
        "teal" => ("#DCF7F0", "#8FE0CC", "#0F6954"),
        "emerald" => ("#DFF7E9", "#96DFB5", "#156A3B"),
        "green" => ("#E6F7DE", "#A7DF8F", "#286A17"),
        "lime" => ("#EFF7D6", "#C6DF77", "#48640C"),
        "yellow" => ("#FFF6D1", "#F5DA6B", "#7A5900"),
        "amber" => ("#FFF0D6", "#F7C97A", "#8C4C06"),
        "orange" => ("#FFEDE0", "#F7BC91", "#A63E12"),
        "red" => ("#FFE5E7", "#F7A9B0", "#B02434"),
        _ => ("#EFEFEE", "#D8D8D4", "#52514E"),
    }
}

/// A png as it is stored; an svg through the app's sanitizer, since the row is
/// synced input and the export is a file the user hands on.
fn custom_icon_data_uri(icon: &CustomIcon) -> Option<String> {
    match icon.ext.as_str() {
        "png" => Some(format!("data:image/png;base64,{}", icon.data)),
        "svg" => {
            let bytes = node_base64_decode(&icon.data);
            let svg = sanitize_svg_bytes(&bytes).ok()?;
            Some(format!(
                "data:image/svg+xml;base64,{}",
                STANDARD.encode(svg)
            ))
        }
        _ => None,
    }
}

/// `Buffer.from(data, 'base64')`: both alphabets, every other character
/// skipped, decoding stops at the first `=`, and a lone trailing character is
/// dropped.
fn node_base64_decode(data: &str) -> Vec<u8> {
    let sextets: Vec<u32> = data
        .bytes()
        .take_while(|&b| b != b'=')
        .filter_map(|b| {
            Some(u32::from(match b {
                b'A'..=b'Z' => b - b'A',
                b'a'..=b'z' => b - b'a' + 26,
                b'0'..=b'9' => b - b'0' + 52,
                b'+' | b'-' => 62,
                b'/' | b'_' => 63,
                _ => return None,
            }))
        })
        .collect();
    let mut out = Vec::with_capacity(sextets.len() * 3 / 4);
    for group in sextets.chunks(4) {
        let bits = group
            .iter()
            .enumerate()
            .fold(0u32, |bits, (i, s)| bits | s << (18 - 6 * i));
        let bytes = bits.to_be_bytes();
        out.extend_from_slice(&bytes[1..group.len()]);
    }
    out
}

/// A HugeIcons glyph as inline SVG, drawn the way the renderer's
/// `HugeiconsIcon` draws it. React-style attribute names (`strokeWidth`)
/// become SVG ones (`stroke-width`).
fn library_icon_svg(parts: &[IconPart], in_badge: bool) -> String {
    let children: String = parts
        .iter()
        .map(|(tag, attrs)| {
            let attributes: String = attrs
                .iter()
                .filter(|(name, _)| name != "key")
                .map(|(name, value)| {
                    let mut svg_name = String::with_capacity(name.len() + 2);
                    for c in name.chars() {
                        if c.is_ascii_uppercase() {
                            svg_name.push('-');
                            svg_name.push(c.to_ascii_lowercase());
                        } else {
                            svg_name.push(c);
                        }
                    }
                    format!(" {}=\"{}\"", escape_html(&svg_name), escape_html(value))
                })
                .collect();
            format!("<{}{attributes}/>", escape_html(tag))
        })
        .collect();
    if in_badge {
        format!(
            "<svg class=\"note-emoji\" style=\"width:28px;height:28px;margin:0;\" xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\" width=\"28\" height=\"28\" fill=\"none\" color=\"currentColor\" aria-hidden=\"true\">{children}</svg>"
        )
    } else {
        format!(
            "<svg class=\"note-emoji\" xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\" width=\"48\" height=\"48\" fill=\"none\" color=\"currentColor\" aria-hidden=\"true\">{children}</svg>"
        )
    }
}
