//! Port of `packages/editor-schema/src/inline/empty-links.ts`: a link with no
//! label, `[](u)`, kept as an `htmlComment` node.
//!
//! A link is a mark on text, and a link with no text has none to hold it: the
//! parser kept the label and dropped the address, so `x [](u) y` came back
//! `x  y`. The link travels as the token an HTML comment does, with its bytes
//! as the node's `source`. An image, `![](u)`, has its own node. A link inside
//! code is code, and one whose address crosses a line break stays as it was.

use std::collections::HashMap;

use crate::markdown::shared::html_comments::encode_html_comment_token;
use crate::markdown::shared::markdown_code::mask_markdown_code;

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
fn paren_partners(text: &[u16]) -> HashMap<usize, usize> {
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

/// `maskEmptyLinks`: `markdown` with each empty-label link outside code
/// replaced by its comment token. Offsets are UTF-16 units, as in the
/// TypeScript; every cut sits on an ASCII unit.
pub fn mask_empty_links(markdown: &str) -> String {
    let text: Vec<u16> = markdown.encode_utf16().collect();
    if !(0..text.len()).any(|at| empty_label_opener(&text, at).is_some()) {
        return markdown.to_owned();
    }
    let code: Vec<u16> = mask_markdown_code(markdown, Default::default())
        .encode_utf16()
        .collect();
    let partners = paren_partners(&text);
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
        if c != unit('[') || image || code.get(at) != Some(&unit('[')) {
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
        let close = partners.get(&(at + opener - 1)).copied();
        let Some(close) = close.filter(|&close| line_end.is_some_and(|end| close <= end)) else {
            at += 1;
            continue;
        };
        out.push_str(&slice(last, at));
        out.push_str(&encode_html_comment_token(&slice(at, close + 1)));
        last = close + 1;
        at = close + 1;
    }
    out.push_str(&slice(last, text.len()));
    out
}
