//! The body snippet under a search hit (#4316).
//!
//! Computes a 20-token window with `...` ellipses and highlighted segments in
//! Rust over the kept rows' body column (`content` for notes, journals and
//! inbox items, `description` for tasks). Avoiding SQLite FTS5's `snippet()`
//! eliminates both the `+rowid IN` full FTS re-walk and FTS5's superlinear
//! whole-column re-tokenization on multi-megabyte extracted PDF text.
//!
//! Matching follows SQLite FTS5's `porter unicode61` tokenizer (ASCII Porter1
//! stemmer + `unicode61` case/diacritic folding). A hit that matched only its
//! title still gets the column's opening words, as plain unhighlighted
//! segments. An empty column is an empty list.

use std::cell::Cell;
use std::collections::VecDeque;

use super::porter;
use super::query::{FtsQuery, HighlightTerm};

/// Opens a highlight inside the raw snippet string before [`segments`] splits it.
const OPEN: char = '\u{E000}';
/// Closes a highlight inside the raw snippet string before [`segments`] splits it.
const CLOSE: char = '\u{E001}';
/// Token window size matching SQLite's `snippet(..., 20)`.
const WINDOW_TOKENS: usize = 20;
/// Leading context tokens kept before the first match when slicing a long body.
const LEADING_CONTEXT: usize = 6;

thread_local! {
    static TOKENS_SCANNED: Cell<usize> = const { Cell::new(0) };
}

/// Number of document tokens scanned by [`SnippetMatcher::extract`] on this
/// thread, for bounded-work regression tests.
#[doc(hidden)]
pub fn snippet_tokens_scanned() -> usize {
    TOKENS_SCANNED.with(Cell::get)
}

/// One run of snippet text. `highlighted` runs are the query's matches.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct SnippetSegment {
    pub text: String,
    pub highlighted: bool,
}

struct CompiledTerm {
    /// Stemmed + folded runs of the term/phrase (non-empty).
    stems: Vec<String>,
    /// True when the last run matches as a prefix (unquoted query terms).
    prefix: bool,
}

/// Pre-compiled query terms for extracting bounded snippets across kept rows.
pub(super) struct SnippetMatcher {
    terms: Vec<CompiledTerm>,
    /// Fast first-byte filter for ASCII tokens (Porter never alters the first
    /// letter of a word, so a byte mismatch skips folding and stemming).
    first_ascii: [bool; 128],
    /// True when any term's first stemmed run starts with a non-ASCII byte.
    has_non_ascii_first: bool,
    /// Maximum token count across all compiled terms (1 for single-word queries).
    max_phrase_len: usize,
}

impl SnippetMatcher {
    pub(super) fn new(query: &FtsQuery) -> Self {
        let mut terms = Vec::with_capacity(query.highlight_terms.len());
        let mut first_ascii = [false; 128];
        let mut has_non_ascii_first = false;
        let mut max_phrase_len = 1usize;

        for HighlightTerm { runs, prefix } in &query.highlight_terms {
            let stems: Vec<String> = runs
                .iter()
                .map(|run| {
                    let mut buf = String::new();
                    porter::fold_and_stem_into(run, &mut buf);
                    buf
                })
                .filter(|stem| !stem.is_empty())
                .collect();
            if stems.is_empty() {
                continue;
            }
            if let Some(&b0) = stems[0].as_bytes().first() {
                if b0 < 128 {
                    first_ascii[b0 as usize] = true;
                } else {
                    has_non_ascii_first = true;
                }
            }
            max_phrase_len = max_phrase_len.max(stems.len());
            terms.push(CompiledTerm {
                stems,
                prefix: *prefix,
            });
        }

        Self {
            terms,
            first_ascii,
            has_non_ascii_first,
            max_phrase_len,
        }
    }

    /// Extracts a bounded 20-token snippet with highlights from `body`.
    /// Stops scanning as soon as the first match's window is complete.
    pub(super) fn extract(&self, body: &str) -> Vec<SnippetSegment> {
        if body.trim().is_empty() {
            return Vec::new();
        }
        let mut iter = TokenIter::new(body);
        let mut pending: VecDeque<(usize, usize)> = VecDeque::new();
        let mut head: Vec<(usize, usize)> = Vec::with_capacity(WINDOW_TOKENS + 1);
        let ring_cap = LEADING_CONTEXT + self.max_phrase_len;
        let mut ring: VecDeque<(usize, usize)> = VecDeque::with_capacity(ring_cap + 1);
        let mut scratch = String::with_capacity(64);
        let mut scanned = 0usize;

        let mut match_found: Option<(usize, Vec<(usize, usize)>)> = None;

        while let Some(span) = pending.pop_front().or_else(|| iter.next()) {
            scanned += 1;
            if head.len() <= WINDOW_TOKENS {
                head.push(span);
            }
            if ring.len() == ring_cap {
                ring.pop_front();
            }
            ring.push_back(span);

            if !self.terms.is_empty() && self.could_start_match(body, span, &mut scratch) {
                let mut lookahead: Vec<(usize, usize)> = Vec::new();
                if self.matches_at(
                    body,
                    span,
                    &mut pending,
                    &mut iter,
                    &mut lookahead,
                    &mut scratch,
                ) {
                    let before_available = ring.len() - 1;
                    let leading = before_available.min(LEADING_CONTEXT);
                    let win_start_idx = scanned - 1 - leading;
                    let mut window: Vec<(usize, usize)> = Vec::with_capacity(WINDOW_TOKENS);
                    for &tok in ring.iter().skip(before_available - leading) {
                        window.push(tok);
                    }
                    for tok in lookahead {
                        if window.len() < WINDOW_TOKENS {
                            window.push(tok);
                        } else {
                            pending.push_front(tok);
                        }
                    }
                    match_found = Some((win_start_idx, window));
                    break;
                }
                for tok in lookahead.into_iter().rev() {
                    pending.push_front(tok);
                }
            }
        }

        let (win_start_idx, window, has_after) = match match_found {
            Some((win_start_idx, mut window)) => {
                while window.len() < WINDOW_TOKENS {
                    let Some(next) = pending.pop_front().or_else(|| iter.next()) else {
                        break;
                    };
                    scanned += 1;
                    window.push(next);
                }
                let has_after = pending.pop_front().or_else(|| iter.next()).is_some();
                if has_after {
                    scanned += 1;
                }
                (win_start_idx, window, has_after)
            }
            None => {
                if head.is_empty() {
                    TOKENS_SCANNED.with(|c| c.set(c.get() + scanned));
                    return segments(body);
                }
                let has_after = head.len() > WINDOW_TOKENS;
                head.truncate(WINDOW_TOKENS);
                (0, head, has_after)
            }
        };

        TOKENS_SCANNED.with(|c| c.set(c.get() + scanned));

        if window.is_empty() {
            return segments(body);
        }

        // For short documents that fit wholly inside the window, keep the
        // entire text (including leading/trailing punctuation and block markers
        // for `segments()` to strip).
        let has_before = win_start_idx > 0;
        let slice_start = if has_before { window[0].0 } else { 0 };
        let slice_end = if has_after {
            window.last().unwrap().1
        } else {
            body.len()
        };

        // Mark matched token ranges inside the <=20-token window; keep
        // multi-token phrase highlights contiguous, matching FTS5 `snippet()`.
        let mut highlighted = vec![false; window.len()];
        let mut join_next = vec![false; window.len()];
        if !self.terms.is_empty() {
            let stems: Vec<String> = window
                .iter()
                .map(|&(s, e)| {
                    let mut buf = String::new();
                    porter::fold_and_stem_into(&body[s..e], &mut buf);
                    buf
                })
                .collect();
            for i in 0..stems.len() {
                for term in &self.terms {
                    let len = term.stems.len();
                    if i + len > stems.len() {
                        continue;
                    }
                    let all_match = term.stems.iter().enumerate().all(|(k, want)| {
                        if term.prefix && k == len - 1 {
                            stems[i + k].starts_with(want.as_str())
                        } else {
                            stems[i + k] == *want
                        }
                    });
                    if all_match {
                        for k in 0..len {
                            highlighted[i + k] = true;
                            if k + 1 < len {
                                join_next[i + k] = true;
                            }
                        }
                    }
                }
            }
        }

        let mut raw = String::with_capacity((slice_end - slice_start) + 32);
        if has_before {
            raw.push_str("...");
        }
        let mut cursor = slice_start;
        let mut in_mark = false;
        for (idx, &(start, end)) in window.iter().enumerate() {
            let is_hit = highlighted[idx];
            if start > cursor {
                raw.push_str(&body[cursor..start]);
            }
            if is_hit && !in_mark {
                raw.push(OPEN);
                in_mark = true;
            }
            raw.push_str(&body[start..end]);
            if in_mark && !(join_next[idx] && idx + 1 < window.len() && highlighted[idx + 1]) {
                raw.push(CLOSE);
                in_mark = false;
            }
            cursor = end;
        }
        if in_mark {
            raw.push(CLOSE);
        }
        if slice_end > cursor {
            raw.push_str(&body[cursor..slice_end]);
        }
        if has_after {
            raw.push_str("...");
        }
        segments(&raw)
    }

    #[inline]
    fn could_start_match(
        &self,
        body: &str,
        (start, end): (usize, usize),
        scratch: &mut String,
    ) -> bool {
        let tok = &body[start..end];
        let b0 = tok.as_bytes()[0];
        if b0 < 128 {
            return self.first_ascii[b0.to_ascii_lowercase() as usize];
        }
        if self.has_non_ascii_first {
            return true;
        }
        // A non-ASCII Latin character (e.g. `İ` or `Ş`) may fold to an ASCII
        // first byte (`i` or `s`).
        porter::unicode61_fold_into(tok, scratch);
        scratch
            .as_bytes()
            .first()
            .is_some_and(|&fb| fb < 128 && self.first_ascii[fb as usize])
    }

    fn matches_at(
        &self,
        body: &str,
        first_span: (usize, usize),
        pending: &mut VecDeque<(usize, usize)>,
        iter: &mut TokenIter<'_>,
        lookahead: &mut Vec<(usize, usize)>,
        scratch: &mut String,
    ) -> bool {
        porter::fold_and_stem_into(&body[first_span.0..first_span.1], scratch);
        // Check single-token terms first without advancing `iter`.
        for term in &self.terms {
            if term.stems.len() == 1 {
                let matched = if term.prefix {
                    scratch.starts_with(term.stems[0].as_str())
                } else {
                    scratch.as_str() == term.stems[0].as_str()
                };
                if matched {
                    return true;
                }
            }
        }
        if self.max_phrase_len <= 1 {
            return false;
        }
        let first_stem = scratch.clone();
        for term in &self.terms {
            let len = term.stems.len();
            if len <= 1 || first_stem != term.stems[0] {
                continue;
            }
            while lookahead.len() < len - 1 {
                let Some(next) = pending.pop_front().or_else(|| iter.next()) else {
                    break;
                };
                lookahead.push(next);
            }
            if lookahead.len() < len - 1 {
                continue;
            }
            let rest_matches = term.stems[1..].iter().enumerate().all(|(k, want)| {
                let (s, e) = lookahead[k];
                porter::fold_and_stem_into(&body[s..e], scratch);
                if term.prefix && k + 1 == len - 1 {
                    scratch.starts_with(want.as_str())
                } else {
                    scratch.as_str() == want.as_str()
                }
            });
            if rest_matches {
                return true;
            }
        }
        false
    }
}

/// Zero-allocation streaming iterator over `unicode61` token byte spans.
struct TokenIter<'a> {
    text: &'a str,
    pos: usize,
}

impl<'a> TokenIter<'a> {
    fn new(text: &'a str) -> Self {
        Self { text, pos: 0 }
    }
}

impl Iterator for TokenIter<'_> {
    type Item = (usize, usize);

    #[inline]
    fn next(&mut self) -> Option<Self::Item> {
        let bytes = self.text.as_bytes();
        let len = bytes.len();
        // Skip separators
        while self.pos < len {
            let b = bytes[self.pos];
            if b < 128 {
                if b.is_ascii_alphanumeric() {
                    break;
                }
                self.pos += 1;
            } else {
                let c = self.text[self.pos..].chars().next()?;
                if c.is_alphanumeric() {
                    break;
                }
                self.pos += c.len_utf8();
            }
        }
        if self.pos >= len {
            return None;
        }
        let start = self.pos;
        // Consume token characters (alphanumeric + combining diacritics)
        while self.pos < len {
            let b = bytes[self.pos];
            if b < 128 {
                if !b.is_ascii_alphanumeric() {
                    break;
                }
                self.pos += 1;
            } else {
                let c = self.text[self.pos..].chars().next()?;
                if !c.is_alphanumeric() && !('\u{0300}'..='\u{036F}').contains(&c) {
                    break;
                }
                self.pos += c.len_utf8();
            }
        }
        Some((start, self.pos))
    }
}

/// Splits raw snippet output into segments, block markers and whitespace
/// collapsed.
pub(super) fn segments(raw: &str) -> Vec<SnippetSegment> {
    let flat = raw
        .split('\n')
        .map(without_block_marker)
        .collect::<Vec<_>>()
        .join(" ");
    let flat = flat.split_whitespace().collect::<Vec<_>>().join(" ");

    let mut out: Vec<SnippetSegment> = Vec::new();
    let mut text = String::new();
    let mut highlighted = false;
    for character in flat.chars() {
        let switch_to = match character {
            OPEN => Some(true),
            CLOSE => Some(false),
            _ => None,
        };
        match switch_to {
            Some(next) => {
                push(&mut out, std::mem::take(&mut text), highlighted);
                highlighted = next;
            }
            None => text.push(character),
        }
    }
    push(&mut out, text, highlighted);
    out
}

/// Appends a run, merging it into the previous one when both share a style.
fn push(out: &mut Vec<SnippetSegment>, text: String, highlighted: bool) {
    if text.is_empty() {
        return;
    }
    match out.last_mut() {
        Some(last) if last.highlighted == highlighted => last.text.push_str(&text),
        _ => out.push(SnippetSegment { text, highlighted }),
    }
}

/// One `extract_text` line without its heading or list marker
/// (`text_extract.rs`: `# ` through `###### `, `- `, `1. `). A highlight
/// sentinel may follow the marker; it is kept.
fn without_block_marker(line: &str) -> &str {
    let trimmed = line.trim_start();
    let hashes = trimmed.len() - trimmed.trim_start_matches('#').len();
    if (1..=6).contains(&hashes)
        && let Some(rest) = trimmed[hashes..].strip_prefix(' ')
    {
        return rest;
    }
    trimmed
        .strip_prefix("- ")
        .or_else(|| trimmed.strip_prefix("1. "))
        .unwrap_or(trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::search::query;

    fn plain(text: &str) -> SnippetSegment {
        SnippetSegment {
            text: text.to_owned(),
            highlighted: false,
        }
    }

    fn marked(text: &str) -> SnippetSegment {
        SnippetSegment {
            text: text.to_owned(),
            highlighted: true,
        }
    }

    #[test]
    fn markers_and_line_breaks_read_as_one_line() {
        let raw = format!("# Keys\n- the {OPEN}password{CLOSE} is\n\n1. under   the mat...");
        assert_eq!(
            segments(&raw),
            vec![
                plain("Keys the "),
                marked("password"),
                plain(" is under the mat..."),
            ]
        );
    }

    #[test]
    fn a_match_right_after_a_marker_keeps_its_highlight() {
        let raw = format!("## {OPEN}Password{CLOSE} list");
        assert_eq!(segments(&raw), vec![marked("Password"), plain(" list")]);
    }

    #[test]
    fn adjacent_matches_stay_separate_runs() {
        let raw = format!("{OPEN}a{CLOSE} {OPEN}b{CLOSE}");
        assert_eq!(segments(&raw), vec![marked("a"), plain(" "), marked("b")]);
    }

    #[test]
    fn nothing_in_is_nothing_out() {
        assert_eq!(segments(""), Vec::new());
        assert_eq!(segments(" \n "), Vec::new());
    }

    #[test]
    fn extract_highlights_porter_diacritics_cjk_and_excludes_not_terms() {
        let q = query::parse("engineering").unwrap();
        let out = SnippetMatcher::new(&q).extract("Storage engines run fast.");
        assert_eq!(
            out,
            vec![plain("Storage "), marked("engines"), plain(" run fast.")]
        );

        let q = query::parse("meeting NOT personal").unwrap();
        let out = SnippetMatcher::new(&q).extract("Meeting notes personal");
        assert_eq!(out, vec![marked("Meeting"), plain(" notes personal")]);

        let q = query::parse("日本語").unwrap();
        let out = SnippetMatcher::new(&q).extract("日本語の勉強");
        assert_eq!(out, vec![marked("日本語の勉強")]);

        let q = query::parse("şifre").unwrap();
        let out = SnippetMatcher::new(&q).extract("Yeni şifre burada yazılı.");
        assert_eq!(
            out,
            vec![plain("Yeni "), marked("şifre"), plain(" burada yazılı.")]
        );
    }

    #[test]
    fn extract_bounds_tokens_scanned_on_huge_body() {
        let huge = "Quarterly architecture specification covering storage engines and indexing. "
            .repeat(50_000);
        let q = query::parse("engineering").unwrap();
        let before = snippet_tokens_scanned();
        let out = SnippetMatcher::new(&q).extract(&huge);
        let scanned = snippet_tokens_scanned() - before;
        assert!(out.iter().any(|s| s.highlighted && s.text == "engines"));
        assert!(
            scanned <= 40,
            "expected bounded scan on 450k-token body, scanned {scanned}"
        );
    }
}
