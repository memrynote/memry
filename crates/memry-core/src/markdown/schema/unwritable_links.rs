//! Port of `packages/editor-schema/src/inline/unwritable-links.ts`: a link or
//! an image whose address no markdown writes back as itself, kept as the text
//! it was.
//!
//! The parse ends an address at its first blank, a newline included, so
//! `[b](x(y\nz) w)` is a link to `x(y`, and `![i](x(y z) w)` an image of it.
//! No markdown spells an address with an open parenthesis, or one with a line
//! break, and reads it back as itself. A blank in an address with its
//! parentheses closed is kept whole ([`super::link_destinations`]). Such a link
//! stays text, with its `[` and `]` escaped so the parse reads no link there.
//! The core's seed reads the same text (`crdt/markdown_seed/links.rs`).

use crate::markdown::frontmatter::js::is_js_whitespace;
use crate::markdown::schema::code_mask::mask_code_across_lines;
use crate::markdown::schema::empty_links::{bracket_partners, paren_partners};
use crate::markdown::schema::link_destinations::{kept_whole, link_destination};
use crate::markdown::shared::hard_breaks::mask_hard_breaks;
use crate::markdown::shared::markdown_code::LegacyReading;

const fn unit(c: char) -> u16 {
    c as u16
}

/// `isUnwritable`: an address with a line break, or one that leaves a
/// parenthesis open as `hrefParenTokens` counts them.
fn is_unwritable(address: &str) -> bool {
    if address.contains('\n') {
        return true;
    }
    let units: Vec<u16> = address.encode_utf16().collect();
    let mut depth = 0i32;
    let mut at = 0;
    while at < units.len() {
        let c = units[at];
        if c == unit('\\') {
            at += 1;
            if at == units.len() {
                return true;
            }
        } else if c == unit('(') {
            depth += 1;
        } else if c == unit(')') {
            depth -= 1;
            if depth < 0 {
                return true;
            }
        }
        at += 1;
    }
    depth != 0
}

/// Fast pre-check: `is_unwritable` can only return true when a `](...)`
/// address contains `\n`, `(`, `)`, or `\`. When every `](` closes at `)`
/// before any of those bytes (or reaches EOF without them), no link can be
/// unwritable and the expensive `mask_code_across_lines` pass is skipped.
fn may_have_unwritable_link(markdown: &str) -> bool {
    let bytes = markdown.as_bytes();
    let mut i = 0;
    while i + 1 < bytes.len() {
        if bytes[i] == b']' && bytes[i + 1] == b'(' {
            let mut j = i + 2;
            while j < bytes.len() {
                match bytes[j] {
                    b')' => break,
                    b'\n' | b'(' | b'\\' => return true,
                    _ => j += 1,
                }
            }
            if j == bytes.len() {
                return false;
            }
            i = j + 1;
        } else {
            i += 1;
        }
    }
    false
}

/// `escapeUnwritableLinks`: `markdown` with the brackets of each such link and
/// image outside code escaped. Offsets are UTF-16 units, as in the TypeScript.
pub fn escape_unwritable_links(markdown: &str) -> String {
    if !may_have_unwritable_link(markdown) || !markdown.chars().any(is_js_whitespace) {
        return markdown.to_owned();
    }
    let text: Vec<u16> = markdown.encode_utf16().collect();
    let code: Vec<u16> = mask_code_across_lines(markdown).encode_utf16().collect();
    let partners = paren_partners(&text);
    let (opens, _) = bracket_partners(&text);
    // Past a link's label: its address, or an image's alt and address, is read as written.
    let mut as_written = vec![false; text.len()];
    let mut escapes = Vec::new();
    let mut bang = false;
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
        if c != unit('[') || code.get(at) != Some(&unit('[')) || as_written[at] {
            at += 1;
            continue;
        }
        let Some(&label_end) = opens.get(&at) else {
            at += 1;
            continue;
        };
        if text.get(label_end + 1) != Some(&unit('(')) {
            at += 1;
            continue;
        }
        let Some(&close) = partners.get(&(label_end + 1)) else {
            at += 1;
            continue;
        };
        // A hard break is a token by the time the parse ends the address, not a line break.
        let raw = String::from_utf16_lossy(&text[label_end + 2..close]);
        if !image && kept_whole(&raw) {
            as_written[label_end + 1..=close].fill(true);
        } else if is_unwritable(&link_destination(
            &mask_hard_breaks(&raw, LegacyReading::default()).markdown,
        )) {
            // Both brackets, so the pair stays neutral to an enclosing label's `]`.
            escapes.extend([at, label_end]);
        } else {
            let from = if image { at } else { label_end + 1 };
            as_written[from..=close].fill(true);
        }
        at += 1;
    }
    if escapes.is_empty() {
        return markdown.to_owned();
    }
    escapes.sort_unstable();
    let mut out = Vec::with_capacity(text.len() + escapes.len());
    let mut last = 0;
    for at in escapes {
        out.extend_from_slice(&text[last..at]);
        out.push(unit('\\'));
        last = at;
    }
    out.extend_from_slice(&text[last..]);
    String::from_utf16_lossy(&out)
}
