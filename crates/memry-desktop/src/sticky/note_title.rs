//! Note title and body derivation for sticky sends (#7368).
//!
//! A short, title-like first line (or explicit short markdown heading) becomes the note title and
//! is removed from the body. When the first line is long, opens a markdown block (list, quote,
//! code fence, table, rule), or contains a URL/link that filename sanitization would strip, a
//! short title is derived at a sentence or word boundary and the full text stays in the body.

use memry_core::markdown::frontmatter::js_trim;
use unicode_segmentation::UnicodeSegmentation;
use url::Url;

use self::markdown::{collapse_whitespace, contains_url_or_link, strip_inline_markdown};
use super::text::split;

#[path = "note_title_markdown.rs"]
mod markdown;

/// Maximum length (in grapheme clusters) of a note title derived from sticky text.
/// Keeps H1 titles readable and stays well below the 200-unit vault filename limit.
pub const NOTE_TITLE_MAX_CHARS: usize = 80;

const MIN_SENTENCE_TITLE_CHARS: usize = 15;

/// Split sticky text into `(title, body)` for a new note.
pub fn split_note(text: &str) -> (String, String) {
    let normalized_full = normalize_newlines(text);
    let normalized = js_trim(&normalized_full);
    if normalized.is_empty() {
        return ("Untitled".to_owned(), String::new());
    }

    let (first_line, rest) = split(normalized);

    if let Some(heading_raw) = heading_text(first_line) {
        if !contains_url_or_link(heading_raw) {
            let cleaned = strip_inline_markdown(heading_raw);
            if !cleaned.is_empty() && grapheme_len(&cleaned) <= NOTE_TITLE_MAX_CHARS {
                return (cleaned, rest.to_owned());
            }
        }
    } else if !is_block_structure_line(first_line) && !contains_url_or_link(first_line) {
        let cleaned = strip_inline_markdown(first_line);
        if !cleaned.is_empty() && grapheme_len(&cleaned) <= NOTE_TITLE_MAX_CHARS {
            return (cleaned, rest.to_owned());
        }
    }

    (derive_title_from_body(normalized), normalized.to_owned())
}

fn grapheme_len(text: &str) -> usize {
    text.graphemes(true).count()
}

fn normalize_newlines(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            out.push('\n');
        } else {
            out.push(ch);
        }
    }
    out
}

fn heading_text(line: &str) -> Option<&str> {
    let hashes = line.bytes().take_while(|&b| b == b'#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let after = &line[hashes..];
    if !matches!(after.as_bytes().first(), Some(b' ' | b'\t')) {
        return None;
    }
    let text = js_trim(after);
    (!text.is_empty()).then_some(text)
}

fn bullet_list_prefix_len(line: &str) -> Option<usize> {
    let bytes = line.as_bytes();
    if !matches!(bytes.first(), Some(b'-' | b'*' | b'+'))
        || !matches!(bytes.get(1), Some(b' ' | b'\t'))
    {
        return None;
    }
    let ws = bytes[1..]
        .iter()
        .take_while(|&&b| b == b' ' || b == b'\t')
        .count();
    Some(1 + ws)
}

fn ordered_list_prefix_len(line: &str) -> Option<usize> {
    let digits = line.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 {
        return None;
    }
    let rest = line.as_bytes().get(digits..)?;
    if !matches!(rest.first(), Some(b'.' | b')')) || !matches!(rest.get(1), Some(b' ' | b'\t')) {
        return None;
    }
    let ws = rest[1..]
        .iter()
        .take_while(|&&b| b == b' ' || b == b'\t')
        .count();
    Some(digits + 1 + ws)
}

fn is_thematic_break(line: &str) -> bool {
    let mut marker: Option<char> = None;
    let mut count = 0usize;
    for ch in line.chars() {
        if ch == ' ' || ch == '\t' {
            continue;
        }
        if !matches!(ch, '-' | '*' | '_') {
            return false;
        }
        match marker {
            None => marker = Some(ch),
            Some(expected) if expected != ch => return false,
            _ => {}
        }
        count += 1;
    }
    count >= 3
}

fn is_table_separator_line(line: &str) -> bool {
    line.starts_with('|')
        && line.contains('-')
        && line
            .bytes()
            .all(|b| matches!(b, b'|' | b'-' | b':' | b' ' | b'\t'))
}

fn is_fence_or_rule_line(line: &str) -> bool {
    line.starts_with("```")
        || line.starts_with("~~~")
        || is_thematic_break(line)
        || is_table_separator_line(line)
}

fn is_block_structure_line(line: &str) -> bool {
    bullet_list_prefix_len(line).is_some()
        || ordered_list_prefix_len(line).is_some()
        || line.starts_with('>')
        || line.starts_with("```")
        || line.starts_with("~~~")
        || line.starts_with('|')
        || is_thematic_break(line)
}

fn is_bare_url(text: &str) -> bool {
    let prefix = text.as_bytes();
    let has_scheme = prefix
        .get(..7)
        .is_some_and(|w| w.eq_ignore_ascii_case(b"http://"))
        || prefix
            .get(..8)
            .is_some_and(|w| w.eq_ignore_ascii_case(b"https://"));
    has_scheme && !text.chars().any(char::is_whitespace)
}

fn strip_block_prefix(line: &str) -> String {
    let mut cur = line;
    while let Some(after) = cur.strip_prefix('>') {
        cur = after.strip_prefix(' ').unwrap_or(after);
    }
    cur = js_trim(cur);
    if let Some(heading) = heading_text(cur) {
        cur = heading;
    }
    if let Some(len) = bullet_list_prefix_len(cur).or_else(|| ordered_list_prefix_len(cur)) {
        cur = &cur[len..];
        let bytes = cur.as_bytes();
        if bytes.len() >= 3
            && bytes[0] == b'['
            && matches!(bytes[1], b' ' | b'x' | b'X')
            && bytes[2] == b']'
            && (bytes.len() == 3 || matches!(bytes.get(3), Some(b' ' | b'\t')))
        {
            cur = js_trim(&cur[3..]);
        }
    }
    cur = js_trim(cur);
    if !cur.starts_with('|') {
        return cur.to_owned();
    }
    let mut out = String::with_capacity(cur.len());
    let mut chars = cur.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\\' && chars.peek() == Some(&'|') {
            chars.next();
            out.push('|');
        } else if ch == '|' {
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
    collapse_whitespace(&out)
}

fn title_from_bare_url(raw: &str) -> String {
    let Ok(parsed) = Url::parse(raw) else {
        return raw.to_owned();
    };
    let Some(host) = parsed.host_str() else {
        return raw.to_owned();
    };
    let host = host
        .strip_prefix("www.")
        .filter(|rest| !rest.is_empty())
        .unwrap_or(host);
    let segments: Vec<&str> = parsed
        .path_segments()
        .map(|parts| parts.filter(|part| !part.is_empty()).collect())
        .unwrap_or_default();
    if segments.is_empty() {
        host.to_owned()
    } else {
        format!("{host} {}", segments.join(" "))
    }
}

fn byte_offset_for_graphemes(text: &str, max_graphemes: usize) -> usize {
    text.grapheme_indices(true)
        .nth(max_graphemes)
        .map_or(text.len(), |(idx, _)| idx)
}

fn shorten_title(raw: &str) -> String {
    let text = collapse_whitespace(raw);
    if grapheme_len(&text) <= NOTE_TITLE_MAX_CHARS {
        return text;
    }

    // Scan the full text rather than a sliced prefix so a decimal or domain
    // straddling the limit (`1.2`) never sees a synthetic end-of-string.
    let mut prev: Option<&str> = None;
    let mut iter = text.grapheme_indices(true).peekable();
    let mut idx = 0usize;
    while let Some((byte_idx, g)) = iter.next() {
        if idx > NOTE_TITLE_MAX_CHARS {
            break;
        }
        let next_is_ws_or_end = iter
            .peek()
            .is_none_or(|&(_, next)| next.chars().all(char::is_whitespace));
        if matches!(g, "." | "!" | "?") && prev != Some(".") && next_is_ws_or_end {
            let end = byte_idx + g.len();
            let candidate = text[..end].strip_suffix('.').unwrap_or(&text[..end]).trim();
            let len = grapheme_len(candidate);
            if (MIN_SENTENCE_TITLE_CHARS..=NOTE_TITLE_MAX_CHARS).contains(&len) {
                return candidate.to_owned();
            }
        }
        prev = Some(g);
        idx += 1;
    }

    let max_base = NOTE_TITLE_MAX_CHARS - 1;
    let slice_end = byte_offset_for_graphemes(&text, max_base + 1);
    let slice = &text[..slice_end];
    let cut = match slice.rfind(' ') {
        Some(space_at) if grapheme_len(&slice[..space_at]) >= max_base / 2 => &slice[..space_at],
        _ => &text[..byte_offset_for_graphemes(&text, max_base)],
    };
    let cleaned = cut.trim_end_matches(|c: char| {
        matches!(c, ',' | ';' | ':' | '-' | '–' | '—') || c.is_whitespace()
    });
    let base = if cleaned.is_empty() {
        text[..byte_offset_for_graphemes(&text, max_base)].trim_end()
    } else {
        cleaned
    };
    format!("{base}…")
}

fn derive_title_from_body(body: &str) -> String {
    for raw_line in body.split('\n') {
        let trimmed = js_trim(raw_line);
        if trimmed.is_empty() || is_fence_or_rule_line(trimmed) {
            continue;
        }
        let without_prefix = strip_block_prefix(trimmed);
        if without_prefix.is_empty() {
            continue;
        }
        if is_bare_url(&without_prefix) {
            let from_url = shorten_title(&title_from_bare_url(&without_prefix));
            if !from_url.is_empty() {
                return from_url;
            }
            continue;
        }
        let cleaned = strip_inline_markdown(&without_prefix);
        if !cleaned.is_empty() {
            return shorten_title(&cleaned);
        }
    }
    "Untitled".to_owned()
}

#[cfg(test)]
#[path = "note_title_tests.rs"]
mod tests;
