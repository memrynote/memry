//! `TurndownService#escape` as `createMarkdownContent` configures it: turndown's
//! `markdownEscapes` followed by Defuddle's tag-like `<` escape (`dist/markdown.js:39-41`).

use crate::web::extract::utils::js::is_js_whitespace;

/// Whether `rest` (the text after a `<`) matches `\/?[A-Za-z][A-Za-z0-9-]*(?:\s|\/?>)`.
fn opens_tag(rest: &str) -> bool {
    let rest = rest.strip_prefix('/').unwrap_or(rest);
    let mut chars = rest.char_indices();
    match chars.next() {
        Some((_, c)) if c.is_ascii_alphabetic() => {}
        _ => return false,
    }
    let after_name = chars
        .find(|&(_, c)| !(c.is_ascii_alphanumeric() || c == '-'))
        .map_or(rest.len(), |(i, _)| i);
    let tail = &rest[after_name..];
    tail.starts_with('>')
        || tail.starts_with("/>")
        || tail.chars().next().is_some_and(is_js_whitespace)
}

/// Byte offset where a leading `^` markdown escape needs a `\`, if any.
///
/// Covers `^-`, `^\+ `, `^(=+)`, `^(#{1,6}) `, `^~~~`, `^>`, and `^([0-9]+)\. `.
fn leading_escape_pos(bytes: &[u8]) -> Option<usize> {
    let &first = bytes.first()?;
    match first {
        b'-' | b'=' | b'>' => Some(0),
        b'+' if bytes.get(1) == Some(&b' ') => Some(0),
        b'~' if bytes.starts_with(b"~~~") => Some(0),
        b'#' => {
            let hashes = bytes.iter().take_while(|&&b| b == b'#').count();
            ((1..=6).contains(&hashes) && bytes.get(hashes) == Some(&b' ')).then_some(0)
        }
        b'0'..=b'9' => {
            let digits = bytes.iter().take_while(|b| b.is_ascii_digit()).count();
            (bytes.get(digits..digits + 2) == Some(b". ")).then_some(digits)
        }
        _ => None,
    }
}

fn is_global_escape(b: u8) -> bool {
    matches!(b, b'\\' | b'*' | b'`' | b'[' | b']' | b'_' | b'<')
}

pub fn escape(string: &str) -> String {
    let bytes = string.as_bytes();
    let lead = leading_escape_pos(bytes);
    if lead.is_none() && !bytes.iter().any(|&b| is_global_escape(b)) {
        return string.to_string();
    }
    let mut out = String::with_capacity(string.len() + 8);
    let mut last = 0usize;
    if let Some(pos) = lead {
        out.push_str(&string[..pos]);
        out.push('\\');
        last = pos;
    }
    for (i, &b) in bytes.iter().enumerate() {
        let should_escape = match b {
            b'\\' | b'*' | b'`' | b'[' | b']' | b'_' => true,
            b'<' => opens_tag(&string[i + 1..]),
            _ => false,
        };
        if should_escape {
            out.push_str(&string[last..i]);
            out.push('\\');
            last = i;
        }
    }
    out.push_str(&string[last..]);
    out
}

#[cfg(test)]
mod tests {
    use super::escape;

    // The same inputs sit in `markdown-cases.json`, whose expected values Node produced.
    #[test]
    fn escapes_markdown_and_tag_like_text() {
        assert_eq!(
            escape("a*b_c [x] `y` \\z"),
            "a\\*b\\_c \\[x\\] \\`y\\` \\\\z"
        );
        assert_eq!(escape("# h"), "\\# h");
        assert_eq!(escape("1. one"), "1\\. one");
        assert_eq!(
            escape("Monte<video> a<b <a@b.com> </p> <br/>"),
            "Monte\\<video> a\\<b <a@b.com> \\</p> \\<br/>"
        );
    }
}
