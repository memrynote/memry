//! Unlinked mentions (#3320): notes and journal days whose body spells another
//! note's title or alias as plain text, without linking to it.
//!
//! Desktop's `packages/shared/src/unlinked-mentions.ts` is the reference,
//! pinned by the `unlinked-mentions` vectors (chapter 12 §12.7.3):
//!
//!   * a name shorter than [`MIN_MENTION_NAME_LENGTH`] characters is skipped;
//!   * each character folds on its own with the tag fold, so matching is
//!     case-insensitive the way names are;
//!   * a match is whole-word: the characters on both sides are not letters,
//!     digits or `_`;
//!   * at one position the longest name wins, and the scan resumes after it.
//!
//! The core's bodies are `extract_text` output, not markdown, so there is no
//! code or link syntax to mask here. A source that already links to the note
//! is a backlink and is left out whole.

use std::collections::HashSet;

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;
use crate::api::search::BacklinkOrder;
use crate::domain::journal_ops::links;
use crate::domain::notes::failed;
use crate::domain::notes::names::{js_trim, parse_stored};

pub const MIN_MENTION_NAME_LENGTH: usize = 3;

/// One mention in a scanned text. Offsets are byte offsets, `end` exclusive.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlainMention {
    pub start: usize,
    pub end: usize,
    pub text: String,
}

/// One note or journal day that mentions the target without linking to it.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct UnlinkedMention {
    pub source_id: String,
    /// The note's title, or the journal's date.
    pub source_title: String,
    /// `note` or `journal`.
    pub source_kind: String,
    /// The journal's date, `None` for a note source.
    pub source_date: Option<String>,
    /// Each mention as written, in body order.
    pub mentions: Vec<String>,
}

fn is_word_char(c: Option<char>) -> bool {
    c.is_some_and(|c| c.is_alphanumeric() || c == '_')
}

/// Inline stack representation of one character folded with `tags::fold`
/// (single scalar: `İ` -> `i`, `ς` -> `σ`, else `c.to_lowercase()`, max 12 UTF-8 bytes).
#[derive(Clone, Copy, PartialEq, Eq)]
struct FoldedChar {
    bytes: [u8; 16],
    len: u8,
}

impl FoldedChar {
    #[inline]
    fn of(c: char) -> Self {
        let mut bytes = [0u8; 16];
        if c.is_ascii() {
            bytes[0] = (c as u8).to_ascii_lowercase();
            return Self { bytes, len: 1 };
        }
        match c {
            '\u{0130}' => {
                bytes[0] = b'i';
                Self { bytes, len: 1 }
            }
            '\u{03C2}' => {
                let s = '\u{03C3}'.encode_utf8(&mut bytes);
                let len = s.len() as u8;
                Self { bytes, len }
            }
            _ => {
                let mut len = 0usize;
                for lc in c.to_lowercase() {
                    let encoded = lc.encode_utf8(&mut bytes[len..]);
                    len += encoded.len();
                }
                Self {
                    bytes,
                    len: len as u8,
                }
            }
        }
    }

    #[inline]
    fn as_str(&self) -> &str {
        // Safety: `bytes[..len]` was written exclusively via ASCII or `char::encode_utf8`.
        std::str::from_utf8(&self.bytes[..usize::from(self.len)]).expect("valid utf-8")
    }
}

struct CompiledName {
    chars: Vec<FoldedChar>,
}

/// Matches the longest compiled name starting at byte `start` in `text`,
/// returning `(end_byte, last_char_is_word)`.
#[inline]
fn match_name_at(text: &str, start: usize, names: &[CompiledName]) -> Option<(usize, bool)> {
    let slice = &text[start..];
    for name in names {
        let mut iter = slice.char_indices();
        let mut matched = true;
        let mut last_char = None;
        let mut end_rel = 0usize;
        for &want in &name.chars {
            let Some((rel, ch)) = iter.next() else {
                matched = false;
                break;
            };
            if FoldedChar::of(ch) != want {
                matched = false;
                break;
            }
            last_char = Some(ch);
            end_rel = rel + ch.len_utf8();
        }
        if matched {
            let next_char = iter.next().map(|(_, ch)| ch);
            if !is_word_char(next_char) {
                return Some((start + end_rel, is_word_char(last_char)));
            }
        }
    }
    None
}

/// Every whole-word mention of `names` in `text`, in order.
///
/// Single-pass streaming scan over `text` with zero per-character heap
/// allocations and a first-byte dispatch filter; at any candidate boundary the
/// longest matching name wins, matching the reference alternation.
pub fn find_plain_mentions(text: &str, names: &[String]) -> Vec<PlainMention> {
    let mut seen = HashSet::new();
    let mut compiled: Vec<CompiledName> = Vec::new();
    let mut concat_buf = String::new();
    for name in names {
        let trimmed = js_trim(name);
        let chars: Vec<FoldedChar> = trimmed.chars().map(FoldedChar::of).collect();
        if chars.len() < MIN_MENTION_NAME_LENGTH {
            continue;
        }
        concat_buf.clear();
        for fc in &chars {
            concat_buf.push_str(fc.as_str());
        }
        if !seen.insert(concat_buf.clone()) {
            continue;
        }
        compiled.push(CompiledName { chars });
    }
    if compiled.is_empty() {
        return Vec::new();
    }
    compiled.sort_by_key(|name| std::cmp::Reverse(name.chars.len()));

    let mut first_ascii = [false; 128];
    let mut has_non_ascii_first = false;
    for name in &compiled {
        let first = name.chars[0];
        if first.len == 1 && first.bytes[0] < 128 {
            first_ascii[usize::from(first.bytes[0])] = true;
        } else {
            has_non_ascii_first = true;
        }
    }

    let bytes = text.as_bytes();
    let len = bytes.len();
    let mut out = Vec::new();
    let mut prev_is_word = false;
    let mut i = 0usize;

    while i < len {
        let b = bytes[i];
        if b < 128 {
            if !prev_is_word
                && first_ascii[usize::from(b.to_ascii_lowercase())]
                && let Some((end, last_is_word)) = match_name_at(text, i, &compiled)
            {
                out.push(PlainMention {
                    start: i,
                    end,
                    text: text[i..end].to_owned(),
                });
                prev_is_word = last_is_word;
                i = end;
                continue;
            }
            prev_is_word = b.is_ascii_alphanumeric() || b == b'_';
            i += 1;
        } else {
            let ch = text[i..].chars().next().expect("valid utf-8 boundary");
            let clen = ch.len_utf8();
            if !prev_is_word {
                let fc = FoldedChar::of(ch);
                let can_start = if fc.len == 1 && fc.bytes[0] < 128 {
                    first_ascii[usize::from(fc.bytes[0])]
                } else {
                    has_non_ascii_first
                };
                if can_start && let Some((end, last_is_word)) = match_name_at(text, i, &compiled) {
                    out.push(PlainMention {
                        start: i,
                        end,
                        text: text[i..end].to_owned(),
                    });
                    prev_is_word = last_is_word;
                    i = end;
                    continue;
                }
            }
            prev_is_word = ch.is_alphanumeric() || ch == '_';
            i += clen;
        }
    }
    out
}

/// Every live note or journal day mentioning `target_id`'s title or an alias
/// without linking to it, ordered by source title. Empty when the id names
/// nothing live.
///
/// Candidates come from the FTS index (a phrase query per name, over the body
/// column) and are then matched exactly; a name with no letter or digit has no
/// FTS token and finds nothing.
pub fn unlinked_mentions(
    data: &Connection,
    index: &Connection,
    target_id: &str,
) -> Result<Vec<UnlinkedMention>, StorageError> {
    let names = target_names(data, target_id)?;
    let Some(query) = fts_query(&names) else {
        return Ok(Vec::new());
    };
    let linked: HashSet<String> = links::backlinks(data, index, target_id, BacklinkOrder::Title)?
        .into_iter()
        .map(|row| row.source_id)
        .collect();

    let mut statement = index
        .prepare("SELECT id, content FROM fts_notes WHERE fts_notes MATCH ?1")
        .map_err(failed)?;
    let candidates = statement
        .query_map(params![query], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(failed)?;

    let mut found = Vec::new();
    for candidate in candidates {
        let (source_id, content) = candidate.map_err(failed)?;
        if source_id == target_id || linked.contains(&source_id) {
            continue;
        }
        let mentions = find_plain_mentions(&content, &names);
        if !mentions.is_empty() {
            found.push((source_id, mentions));
        }
    }
    // One read for every source, not one per source.
    let sources = links::live_items(data, found.iter().map(|(id, _)| id.as_str()))?;
    let mut out = Vec::new();
    for (source_id, mentions) in found {
        let Some(source) = sources.get(&source_id) else {
            continue;
        };
        let (source_title, source_kind, source_date) = source.named();
        out.push(UnlinkedMention {
            source_id,
            source_title,
            source_kind: source_kind.to_owned(),
            source_date,
            mentions: mentions.into_iter().map(|mention| mention.text).collect(),
        });
    }
    out.sort_by(|a, b| {
        a.source_title
            .to_lowercase()
            .cmp(&b.source_title.to_lowercase())
            .then_with(|| a.source_id.cmp(&b.source_id))
    });
    Ok(out)
}

/// The FTS query for notes holding every word of at least one of `names`, `None` when no name
/// has a letter or digit (and so no FTS token).
pub(crate) fn fts_query(names: &[String]) -> Option<String> {
    let phrases: Vec<String> = names
        .iter()
        .filter(|name| name.chars().any(char::is_alphanumeric))
        .map(|name| format!("\"{}\"", js_trim(name).replace('"', "\"\"")))
        .collect();
    (!phrases.is_empty()).then(|| format!("content : ({})", phrases.join(" OR ")))
}

/// The target's title (a day's date) and aliases, empty when it is not live.
pub(crate) fn target_names(
    data: &Connection,
    target_id: &str,
) -> Result<Vec<String>, StorageError> {
    let row: Option<(String, Option<String>)> = data
        .query_row(
            "SELECT title, aliases FROM notes WHERE id = ?1 AND deleted_at IS NULL \
             UNION ALL \
             SELECT j.date, a.aliases FROM journal_entries j \
             LEFT JOIN journal_aliases a ON a.journal_id = j.id \
             WHERE j.id = ?1 AND j.deleted_at IS NULL",
            params![target_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map(Some)
        .or_else(|error| match error {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            error => Err(failed(error)),
        })?;
    let Some((title, aliases)) = row else {
        return Ok(Vec::new());
    };
    let aliases = parse_stored(aliases).map_err(|error| StorageError::Failed {
        what: format!("`{target_id}` has unreadable `aliases`: {error}"),
    })?;
    Ok(std::iter::once(title).chain(aliases).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(text: &str, names: &[&str]) -> Vec<String> {
        let names: Vec<String> = names.iter().map(|name| (*name).to_owned()).collect();
        find_plain_mentions(text, &names)
            .into_iter()
            .map(|mention| mention.text)
            .collect()
    }

    #[test]
    fn whole_word_case_insensitive_longest_first() {
        assert_eq!(
            texts(
                "The project plan, planning, and PROJECT PLAN.",
                &["Plan", "Project Plan"]
            ),
            ["project plan", "PROJECT PLAN"]
        );
    }

    #[test]
    fn short_names_are_skipped() {
        assert!(texts("AI and ML", &["AI", "ML"]).is_empty());
    }
}
