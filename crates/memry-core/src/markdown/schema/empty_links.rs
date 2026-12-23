//! Port of `packages/editor-schema/src/inline/empty-links.ts`: a link with no
//! label, `[](u)`, kept as an `htmlComment` node.
//!
//! A link is a mark on text, and a link with no text has none to hold it: the
//! parser kept the label and dropped the address, so `x [](u) y` came back
//! `x  y`. The link travels as the token an HTML comment does, with its bytes
//! as the node's `source`. An image, `![](u)`, has its own node. A link inside
//! code is code. One whose address crosses a line break cannot be a node: the
//! line is the unit a block's parse and its lists read. It stays the text it
//! was, with its `[` and `]` escaped so the parse reads no link there. An
//! address and an image are read as written, so a link in either is that text.

use std::collections::HashMap;

use crate::markdown::schema::code_mask::mask_code_across_lines;
use crate::markdown::shared::html_comments::encode_html_comment_token;
use crate::markdown::shared::markdown_code::{LegacyReading, mask_markdown_code};

const fn unit(c: char) -> u16 {
    c as u16
}

/// `\[[ \t]*\]\(` at `at`: the length of the opener, or `None`.
fn empty_label_opener(text: &[u16], at: usize) -> Option<usize> {
    if text.get(at) != Some(&unit('[')) {
        return None;
    }
    let mut i = at + 1;
    while matches!(text.get(i), Some(&c) if c == unit(' ') || c == unit('\t')) {
        i += 1;
    }
    (text.get(i) == Some(&unit(']')) && text.get(i + 1) == Some(&unit('('))).then_some(i + 2 - at)
}

/// Each `(` with the `)` that brings its depth back to zero, in one pass: a
/// backslash and the unit after it are stepped over.
pub(crate) fn paren_partners(text: &[u16]) -> HashMap<usize, usize> {
    let mut partners = HashMap::new();
    let mut open = Vec::new();
    let mut i = 0;
    while i < text.len() {
        let c = text[i];
        if c == unit('\\') {
            i += 1;
        } else if c == unit('(') {
            open.push(i);
        } else if c == unit(')')
            && let Some(opener) = open.pop()
        {
            partners.insert(opener, i);
        }
        i += 1;
    }
    partners
}

/// `bracketPartners`: each `[` with the `]` that brings its depth back to
/// zero, and which units are such a `]`.
pub(crate) fn bracket_partners(text: &[u16]) -> (HashMap<usize, usize>, Vec<bool>) {
    let mut opens = HashMap::new();
    let mut closes = vec![false; text.len()];
    let mut open = Vec::new();
    let mut i = 0;
    while i < text.len() {
        let c = text[i];
        if c == unit('\\') {
            i += 1;
        } else if c == unit('[') {
            open.push(i);
        } else if c == unit(']')
            && let Some(opener) = open.pop()
        {
            opens.insert(opener, i);
            closes[i] = true;
        }
        i += 1;
    }
    (opens, closes)
}

fn has_empty_label_opener(markdown: &str) -> bool {
    let bytes = markdown.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'[' {
            let mut j = i + 1;
            while matches!(bytes.get(j), Some(b' ' | b'\t')) {
                j += 1;
            }
            if bytes.get(j) == Some(&b']') && bytes.get(j + 1) == Some(&b'(') {
                return true;
            }
            i = j;
        } else {
            i += 1;
        }
    }
    false
}

/// `maskEmptyLinks`: `markdown` with each empty-label link outside code
/// replaced by its comment token, and the brackets of each one whose address
/// crosses a line escaped. Offsets are UTF-16 units, as in the TypeScript;
/// every cut sits on an ASCII unit.
///
/// `legacy.html` reads it as builds before raw HTML stayed text did: a code
/// span within one line, an image and an address read like the rest of the
/// line, and a link whose address crosses a line left as it was.
pub fn mask_empty_links(markdown: &str, legacy: LegacyReading) -> String {
    if !has_empty_label_opener(markdown) {
        return markdown.to_owned();
    }
    let text: Vec<u16> = markdown.encode_utf16().collect();
    let code: Vec<u16> = if legacy.html {
        mask_markdown_code(markdown, legacy)
    } else {
        mask_code_across_lines(markdown)
    }
    .encode_utf16()
    .collect();
    let partners = paren_partners(&text);
    let (opens, mut closes) = bracket_partners(&text);
    // The `)` that closes the address after the label ending at `label_end`.
    let address_end = |label_end: Option<usize>| {
        label_end
            .filter(|&end| text.get(end + 1) == Some(&unit('(')))
            .and_then(|end| partners.get(&(end + 1)).copied())
    };
    let slice = |from: usize, to: usize| String::from_utf16_lossy(&text[from..to]);
    let mut out = String::new();
    let mut last = 0;
    let mut bang = false;
    let mut line_end: Option<usize> = None;
    let mut at = 0;
    while at < text.len() {
        let c = text[at];
        if c == unit('\\') {
            at += 2;
            bang = false;
            continue;
        }
        if c == unit('!') {
            bang = true;
            at += 1;
            continue;
        }
        let image = bang;
        bang = false;
        // Past the address a label's `]` opens: an address is read as written.
        if !legacy.html && c == unit(']') && closes[at] && code.get(at) == Some(&unit(']')) {
            at = address_end(Some(at)).unwrap_or(at) + 1;
            continue;
        }
        if c != unit('[') || code.get(at) != Some(&unit('[')) {
            at += 1;
            continue;
        }
        if image {
            if !legacy.html {
                at = address_end(opens.get(&at).copied()).unwrap_or(at);
            }
            at += 1;
            continue;
        }
        let Some(opener) = empty_label_opener(&text, at) else {
            at += 1;
            continue;
        };
        if line_end.is_none_or(|end| end < at) {
            let found = text[at..].iter().position(|&u| u == unit('\n'));
            line_end = Some(found.map_or(text.len(), |offset| at + offset));
        }
        let Some(close) = partners.get(&(at + opener - 1)).copied() else {
            at += 1;
            continue;
        };
        if line_end.is_some_and(|end| close > end) {
            if !legacy.html {
                // Both brackets, so the pair stays neutral to an enclosing
                // label's `]`. Escaped, its `]` closes nothing.
                let label = at + opener - 2;
                out.push_str(&slice(last, at));
                out.push('\\');
                out.push_str(&slice(at, label));
                out.push('\\');
                last = label;
                closes[label] = false;
            }
            at += 1;
            continue;
        }
        out.push_str(&slice(last, at));
        out.push_str(&encode_html_comment_token(&slice(at, close + 1)));
        last = close + 1;
        at = close + 1;
    }
    out.push_str(&slice(last, text.len()));
    out
}
