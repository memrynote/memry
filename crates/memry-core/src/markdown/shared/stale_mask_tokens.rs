//! Port of `packages/shared/src/stale-mask-tokens.ts`: the mask tokens an
//! older build left in a stored document, dropped on write.
//!
//! The read path hides a construct behind a placeholder that carries a word
//! drawn once per process ([`super::mask_word`]). A build that missed a string
//! (a link's address, a prop, the text of a tag-soup note) stored the
//! placeholder in the document, and no later process can decode it. A note
//! that falls back to house style would write it into the vault, so write-back
//! drops every placeholder of a shape a build could have left. A `<details>`
//! tag hidden behind a token comes back as the `<` it stood for; every other
//! token is dropped. Text that spells the kind without a word, as `MEMRYHBK0;`
//! does, is the author's and stays.
//!
//! Linear: each `MEMRY` is tried once, and a try reads at most the token.

use serde_json::Value as Json;

const PREFIX: &str = "MEMRY";
const KIND_LENGTH: usize = 3;
const WORD_LENGTH: usize = 12;

#[derive(Clone, Copy)]
enum Payload {
    Digits,
    Hex,
    /// One `S` or `T`.
    Blank,
    None,
}

struct StaleMask {
    kind: &'static str,
    payload: Payload,
    /// The characters that close the token.
    end: &'static str,
    /// The token's own first character, in front of `MEMRY`.
    lead: Option<u8>,
    /// What the token stood for, where the bytes are known; dropped otherwise.
    becomes: &'static str,
}

const fn mask(kind: &'static str, payload: Payload, end: &'static str) -> StaleMask {
    StaleMask {
        kind,
        payload,
        end,
        lead: None,
        becomes: "",
    }
}

/// `STALE_MASKS`, in the TypeScript's order: every mask a build could have
/// left a token of, by the producer's own form.
const STALE_MASKS: [StaleMask; 14] = [
    mask("HBK", Payload::Digits, ";"),
    StaleMask {
        becomes: "<",
        ..mask("DLT", Payload::None, ";")
    },
    mask("CSP", Payload::Digits, "X"),
    mask("CSP", Payload::Blank, "X"),
    mask("TKN", Payload::Hex, "X"),
    mask("ICO", Payload::Digits, ":"),
    StaleMask {
        lead: Some(b':'),
        ..mask("ICC", Payload::None, ";")
    },
    mask("EMO", Payload::Digits, ";"),
    mask("EMC", Payload::Digits, ";"),
    mask("EMK", Payload::Digits, ";"),
    mask("EMU", Payload::Digits, ";"),
    mask("LNK", Payload::Digits, "X"),
    mask("CMT", Payload::Hex, "X"),
    mask("EMB", Payload::None, ""),
];

/// `payloadEnd`: where the payload that starts at `at` ends, or `None` when the
/// payload is not of this form.
fn payload_end(text: &[u8], at: usize, payload: Payload) -> Option<usize> {
    let member: fn(u8) -> bool = match payload {
        Payload::None => return Some(at),
        Payload::Blank => return matches!(text.get(at), Some(b'S' | b'T')).then_some(at + 1),
        Payload::Digits => |b| b.is_ascii_digit(),
        Payload::Hex => |b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b),
    };
    let end = at
        + text[at.min(text.len())..]
            .iter()
            .take_while(|&&b| member(b))
            .count();
    (end > at || matches!(payload, Payload::Hex)).then_some(end)
}

/// `readToken`: the token that starts at the `MEMRY` at `at`, where it ends
/// and what it stood for.
fn read_token(text: &[u8], at: usize) -> Option<(usize, &'static StaleMask)> {
    let kind_start = at + PREFIX.len();
    let kind = text.get(kind_start..kind_start + KIND_LENGTH)?;
    let word_start = kind_start + KIND_LENGTH;
    let word = text.get(word_start..word_start + WORD_LENGTH)?;
    if !word.iter().all(u8::is_ascii_uppercase) {
        return None;
    }
    let after_word = word_start + WORD_LENGTH;
    STALE_MASKS
        .iter()
        .filter(|mask| mask.kind.as_bytes() == kind)
        .find_map(|mask| {
            let end = payload_end(text, after_word, mask.payload)?;
            text[end..]
                .starts_with(mask.end.as_bytes())
                .then_some((end + mask.end.len(), mask))
        })
}

/// `dropStaleMaskTokens`: `text` without the stale mask tokens it holds.
pub fn drop_stale_mask_tokens(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut at = text.find(PREFIX)?;
    let mut out = String::new();
    let mut copied = 0;
    let mut dropped = false;
    loop {
        match read_token(bytes, at) {
            None => at += PREFIX.len(),
            Some((end, mask)) => {
                let lead = mask
                    .lead
                    .is_some_and(|lead| at > copied && bytes[at - 1] == lead);
                out.push_str(&text[copied..if lead { at - 1 } else { at }]);
                out.push_str(mask.becomes);
                copied = end;
                at = end;
                dropped = true;
            }
        }
        match text[at..].find(PREFIX) {
            Some(offset) => at += offset,
            None => break,
        }
    }
    dropped.then(|| out + &text[copied..])
}

/// `withoutStaleMaskTokens`: `value` with the stale mask tokens dropped from
/// every string in it, keys aside: a run's text, a link's address, a prop.
pub fn drop_stale_mask_tokens_in(value: &mut Json) {
    match value {
        Json::String(text) => {
            if let Some(kept) = drop_stale_mask_tokens(text) {
                *text = kept;
            }
        }
        Json::Array(items) => items.iter_mut().for_each(drop_stale_mask_tokens_in),
        Json::Object(map) => map.values_mut().for_each(drop_stale_mask_tokens_in),
        _ => {}
    }
}
