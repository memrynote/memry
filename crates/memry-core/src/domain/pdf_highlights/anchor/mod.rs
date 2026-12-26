//! Cross-engine PDF highlight anchor matcher (#1726, #8040).
//!
//! Pinned byte-for-byte against `packages/contracts/test-vectors/pdf-highlight-anchors.json`
//! and guarded with `memry-test-kit` complexity tests via [`anchor_steps`].

mod normalize;

use std::cell::Cell;
use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use super::types::{AnchorState, HighlightKind, NormalizedRect};
pub use normalize::{NormalizedAnchorText, normalize_anchor_text, normalize_pdf_rect};

pub const MAX_ANCHOR_PAGE_TEXT_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_ANCHOR_PAGES: usize = 10_000;
pub const MAX_ANCHOR_CANDIDATES: usize = 64;
pub const ANCHOR_CONTEXT_WINDOW_CHARS: usize = 64;
pub const ANCHOR_AMBIGUITY_MARGIN: i32 = 80;

thread_local! {
    static ANCHOR_STEPS: Cell<usize> = const { Cell::new(0) };
}

/// Monotonic step counter for `memry-test-kit` linear complexity guards.
#[doc(hidden)]
pub fn anchor_steps() -> usize {
    ANCHOR_STEPS.with(Cell::get)
}

pub(super) fn step(n: usize) {
    ANCHOR_STEPS.with(|steps| steps.set(steps.get().saturating_add(n)));
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, uniffi::Record)]
pub struct PdfPointRect {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, uniffi::Record)]
pub struct PdfPageTextSpan {
    pub char_start: u32,
    pub char_end: u32,
    pub rect: NormalizedRect,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, uniffi::Record)]
pub struct PdfPageTextInput {
    pub page: u32,
    pub text: String,
    pub spans: Vec<PdfPageTextSpan>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, uniffi::Record)]
pub struct PdfAnchorQuery {
    pub kind: HighlightKind,
    pub target_page: u32,
    pub quote: Option<String>,
    pub prefix: Option<String>,
    pub suffix: Option<String>,
    pub rects: Vec<NormalizedRect>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, uniffi::Record)]
pub struct PdfAnchorCandidate {
    pub page: u32,
    pub char_start: u32,
    pub char_end: u32,
    pub score: i32,
    pub excerpt: String,
    pub rects: Vec<NormalizedRect>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, uniffi::Record)]
pub struct PdfAnchorMatchResult {
    pub state: AnchorState,
    pub matched_page: Option<u32>,
    pub best: Option<PdfAnchorCandidate>,
    pub candidates: Vec<PdfAnchorCandidate>,
}

/// Linear-time KMP search over Unicode scalar slices.
fn find_all_exact(haystack: &[char], needle: &[char]) -> Vec<usize> {
    let n = haystack.len();
    let m = needle.len();
    if m == 0 || m > n {
        return Vec::new();
    }

    let mut lps = vec![0usize; m];
    let mut len = 0usize;
    let mut i = 1usize;
    while i < m {
        step(1);
        if needle[i] == needle[len] {
            len += 1;
            lps[i] = len;
            i += 1;
        } else if len != 0 {
            len = lps[len - 1];
        } else {
            lps[i] = 0;
            i += 1;
        }
    }

    let mut hits = Vec::new();
    let mut hi = 0usize;
    let mut ni = 0usize;
    while hi < n {
        step(1);
        if haystack[hi] == needle[ni] {
            hi += 1;
            ni += 1;
            if ni == m {
                hits.push(hi - m);
                ni = lps[ni - 1];
            }
        } else if ni != 0 {
            ni = lps[ni - 1];
        } else {
            hi += 1;
        }
    }
    hits
}

fn common_suffix_score(before: &[char], prefix: &[char]) -> i32 {
    let mut b_end = before.len();
    while b_end > 0 && before[b_end - 1] == ' ' {
        b_end -= 1;
    }
    if prefix.is_empty() || b_end == 0 {
        return 0;
    }
    let max_check = prefix.len().min(b_end).min(ANCHOR_CONTEXT_WINDOW_CHARS);
    let mut matched = 0usize;
    while matched < max_check && before[b_end - 1 - matched] == prefix[prefix.len() - 1 - matched] {
        matched += 1;
    }
    let denom = prefix.len().min(ANCHOR_CONTEXT_WINDOW_CHARS);
    ((matched * 150) / denom) as i32
}

fn common_prefix_score(after: &[char], suffix: &[char]) -> i32 {
    let mut a_start = 0usize;
    while a_start < after.len() && after[a_start] == ' ' {
        a_start += 1;
    }
    let a_len = after.len() - a_start;
    if suffix.is_empty() || a_len == 0 {
        return 0;
    }
    let max_check = suffix.len().min(a_len).min(ANCHOR_CONTEXT_WINDOW_CHARS);
    let mut matched = 0usize;
    while matched < max_check && after[a_start + matched] == suffix[matched] {
        matched += 1;
    }
    let denom = suffix.len().min(ANCHOR_CONTEXT_WINDOW_CHARS);
    ((matched * 150) / denom) as i32
}

fn union_rect_center(rects: &[NormalizedRect]) -> Option<(f64, f64)> {
    if rects.is_empty() {
        return None;
    }
    let mut min_x = 1.0_f64;
    let mut min_y = 1.0_f64;
    let mut max_x = 0.0_f64;
    let mut max_y = 0.0_f64;
    for r in rects {
        min_x = min_x.min(r.x);
        min_y = min_y.min(r.y);
        max_x = max_x.max(r.x + r.width);
        max_y = max_y.max(r.y + r.height);
    }
    Some(((min_x + max_x) / 2.0, (min_y + max_y) / 2.0))
}

fn rect_proximity_bonus(query_rects: &[NormalizedRect], candidate_rects: &[NormalizedRect]) -> i32 {
    let (Some(qc), Some(cc)) = (
        union_rect_center(query_rects),
        union_rect_center(candidate_rects),
    ) else {
        return 0;
    };
    let dist = (qc.0 - cc.0).hypot(qc.1 - cc.1);
    (200.0 / (1.0 + 20.0 * dist)).round() as i32
}

fn overlapping_rects(
    spans: &[PdfPageTextSpan],
    char_start: usize,
    char_end: usize,
) -> Vec<NormalizedRect> {
    spans
        .iter()
        .filter(|span| {
            (span.char_end as usize) > char_start && (span.char_start as usize) < char_end
        })
        .map(|span| span.rect)
        .collect()
}

fn build_excerpt(orig_chars: &[char], char_start: usize, char_end: usize) -> String {
    let from = char_start.saturating_sub(24);
    let to = (char_end + 24).min(orig_chars.len());
    let mut out = String::new();
    let mut prev_ws = false;
    for &ch in &orig_chars[from..to] {
        if ch.is_whitespace() {
            if !out.is_empty() && !prev_ws {
                out.push(' ');
                prev_ws = true;
            }
        } else {
            out.push(ch);
            prev_ws = false;
        }
    }
    if out.ends_with(' ') {
        out.pop();
    }
    out
}

struct TokenPos {
    word: String,
    start: usize,
    end: usize,
}

fn tokenize_normalized(chars: &[char]) -> Vec<TokenPos> {
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        while i < chars.len() && chars[i] == ' ' {
            i += 1;
        }
        if i >= chars.len() {
            break;
        }
        let start = i;
        while i < chars.len() && chars[i] != ' ' {
            i += 1;
        }
        tokens.push(TokenPos {
            word: chars[start..i].iter().collect(),
            start,
            end: i,
        });
    }
    tokens
}

fn find_fuzzy_matches(hay_chars: &[char], needle_tokens: &[TokenPos]) -> Vec<(usize, usize, i32)> {
    let m = needle_tokens.len();
    if m < 2 {
        return Vec::new();
    }
    let hay_tokens = tokenize_normalized(hay_chars);
    let n = hay_tokens.len();
    if n == 0 {
        return Vec::new();
    }

    let mut need: HashMap<&str, usize> = HashMap::with_capacity(m);
    for token in needle_tokens {
        step(1);
        *need.entry(token.word.as_str()).or_insert(0) += 1;
    }
    let start_words: HashSet<&str> = needle_tokens
        .iter()
        .take(m.min(3))
        .map(|t| t.word.as_str())
        .collect();
    let window_tokens = n.min(m + 2);
    let min_matched = (4 * m).div_ceil(5);
    let verify_budget = 4 * (n + m) + 64;
    let mut verify_steps = 0usize;

    let mut have: HashMap<&str, usize> = HashMap::new();
    let mut overlap = 0usize;
    let mut win_l = 0usize;
    let mut win_r = 0usize;
    let mut hits = Vec::new();

    let mut i = 0;
    while i < n {
        step(1);
        let target_r = n.min(i + window_tokens);
        while win_r < target_r {
            step(1);
            let w = hay_tokens[win_r].word.as_str();
            if let Some(&req) = need.get(w) {
                let entry = have.entry(w).or_insert(0);
                if *entry < req {
                    overlap += 1;
                }
                *entry += 1;
            }
            win_r += 1;
        }
        while win_l < i {
            step(1);
            let w = hay_tokens[win_l].word.as_str();
            if let Some(&req) = need.get(w)
                && let Some(entry) = have.get_mut(w)
                && *entry > 0
            {
                if *entry <= req {
                    overlap -= 1;
                }
                *entry -= 1;
            }
            win_l += 1;
        }

        if overlap < min_matched
            || !start_words.contains(hay_tokens[i].word.as_str())
            || verify_steps >= verify_budget
        {
            i += 1;
            continue;
        }

        let mut matched = 0usize;
        let mut needle_idx = 0usize;
        let mut last_matched_idx = i;
        for (offset, hay_token) in hay_tokens[i..target_r].iter().enumerate() {
            step(1);
            verify_steps += 1;
            if needle_idx >= m {
                break;
            }
            let lookahead_end = m.min(needle_idx + 3);
            if let Some(found) = needle_tokens[needle_idx..lookahead_end]
                .iter()
                .position(|token| token.word == hay_token.word)
            {
                matched += 1;
                needle_idx += found + 1;
                last_matched_idx = i + offset;
            }
        }
        let similarity = ((matched * 1000) / m) as i32;
        if similarity >= 800 {
            hits.push((
                hay_tokens[i].start,
                hay_tokens[last_matched_idx].end,
                similarity,
            ));
            i = last_matched_idx + 1;
        } else {
            i += 1;
        }
    }
    hits
}

/// Resolves a PDF highlight anchor across extracted page text from any engine
/// (pdf.js or PDFKit), returning `Anchored`, `Ambiguous`, or `Unplaced`.
pub fn match_anchor(query: &PdfAnchorQuery, pages: &[PdfPageTextInput]) -> PdfAnchorMatchResult {
    let pages = &pages[..pages.len().min(MAX_ANCHOR_PAGES)];
    let quote_text = query
        .quote
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty());

    if query.kind == HighlightKind::Area || quote_text.is_none() {
        let has_page = pages.iter().any(|p| p.page == query.target_page);
        if has_page && !query.rects.is_empty() {
            let best = PdfAnchorCandidate {
                page: query.target_page,
                char_start: 0,
                char_end: 0,
                score: 1000,
                excerpt: String::new(),
                rects: query.rects.clone(),
            };
            return PdfAnchorMatchResult {
                state: AnchorState::Anchored,
                matched_page: Some(query.target_page),
                best: Some(best.clone()),
                candidates: vec![best],
            };
        }
        return PdfAnchorMatchResult {
            state: AnchorState::Unplaced,
            matched_page: None,
            best: None,
            candidates: Vec::new(),
        };
    }

    let norm_quote = normalize_anchor_text(quote_text.expect("checked above"));
    let needle_chars: Vec<char> = norm_quote.text.chars().collect();
    if needle_chars.is_empty() {
        return PdfAnchorMatchResult {
            state: AnchorState::Unplaced,
            matched_page: None,
            best: None,
            candidates: Vec::new(),
        };
    }
    let prefix_chars: Vec<char> = query
        .prefix
        .as_deref()
        .map(|text| normalize_anchor_text(text).text.chars().collect())
        .unwrap_or_default();
    let suffix_chars: Vec<char> = query
        .suffix
        .as_deref()
        .map(|text| normalize_anchor_text(text).text.chars().collect())
        .unwrap_or_default();

    let mut candidates = collect_exact(query, pages, &needle_chars, &prefix_chars, &suffix_chars);
    if candidates.is_empty() {
        candidates = collect_fuzzy(query, pages, &needle_chars, &prefix_chars, &suffix_chars);
    }

    candidates.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| a.page.cmp(&b.page))
            .then_with(|| a.char_start.cmp(&b.char_start))
    });
    candidates.truncate(MAX_ANCHOR_CANDIDATES);

    match candidates.as_slice() {
        [] => PdfAnchorMatchResult {
            state: AnchorState::Unplaced,
            matched_page: None,
            best: None,
            candidates: Vec::new(),
        },
        [only] => PdfAnchorMatchResult {
            state: AnchorState::Anchored,
            matched_page: Some(only.page),
            best: Some(only.clone()),
            candidates,
        },
        [first, second, ..] if first.score >= second.score + ANCHOR_AMBIGUITY_MARGIN => {
            PdfAnchorMatchResult {
                state: AnchorState::Anchored,
                matched_page: Some(first.page),
                best: Some(first.clone()),
                candidates,
            }
        }
        _ => PdfAnchorMatchResult {
            state: AnchorState::Ambiguous,
            matched_page: None,
            best: None,
            candidates,
        },
    }
}

fn collect_exact(
    query: &PdfAnchorQuery,
    pages: &[PdfPageTextInput],
    needle_chars: &[char],
    prefix_chars: &[char],
    suffix_chars: &[char],
) -> Vec<PdfAnchorCandidate> {
    let mut candidates = Vec::new();
    for page_input in pages {
        if page_input.text.len() > MAX_ANCHOR_PAGE_TEXT_BYTES {
            continue;
        }
        let norm_page = normalize_anchor_text(&page_input.text);
        let hay_chars: Vec<char> = norm_page.text.chars().collect();
        let orig_chars: Vec<char> = page_input.text.chars().collect();
        for start in find_all_exact(&hay_chars, needle_chars) {
            let end = start + needle_chars.len();
            candidates.push(make_candidate(
                600,
                query,
                page_input,
                &norm_page,
                &hay_chars,
                &orig_chars,
                start,
                end,
                prefix_chars,
                suffix_chars,
            ));
        }
    }
    candidates
}

fn collect_fuzzy(
    query: &PdfAnchorQuery,
    pages: &[PdfPageTextInput],
    needle_chars: &[char],
    prefix_chars: &[char],
    suffix_chars: &[char],
) -> Vec<PdfAnchorCandidate> {
    let needle_tokens = tokenize_normalized(needle_chars);
    let mut candidates = Vec::new();
    for page_input in pages {
        if page_input.text.len() > MAX_ANCHOR_PAGE_TEXT_BYTES {
            continue;
        }
        let norm_page = normalize_anchor_text(&page_input.text);
        let hay_chars: Vec<char> = norm_page.text.chars().collect();
        let orig_chars: Vec<char> = page_input.text.chars().collect();
        for (start, end, similarity) in find_fuzzy_matches(&hay_chars, &needle_tokens) {
            let base = 450 + ((similarity - 800) * 150) / 200;
            candidates.push(make_candidate(
                base,
                query,
                page_input,
                &norm_page,
                &hay_chars,
                &orig_chars,
                start,
                end,
                prefix_chars,
                suffix_chars,
            ));
        }
    }
    candidates
}

#[allow(clippy::too_many_arguments)]
fn make_candidate(
    base: i32,
    query: &PdfAnchorQuery,
    page_input: &PdfPageTextInput,
    norm_page: &NormalizedAnchorText,
    hay_chars: &[char],
    orig_chars: &[char],
    start: usize,
    end: usize,
    prefix_chars: &[char],
    suffix_chars: &[char],
) -> PdfAnchorCandidate {
    let orig_start = norm_page.start_map[start];
    let orig_end = norm_page.end_map[end - 1];
    let before = &hay_chars[start.saturating_sub(ANCHOR_CONTEXT_WINDOW_CHARS + 1)..start];
    let after = &hay_chars[end..(end + ANCHOR_CONTEXT_WINDOW_CHARS + 1).min(hay_chars.len())];
    let cand_rects = overlapping_rects(&page_input.spans, orig_start, orig_end);
    let mut score = base;
    score += common_suffix_score(before, prefix_chars);
    score += common_prefix_score(after, suffix_chars);
    if page_input.page == query.target_page {
        score += 40;
        score += rect_proximity_bonus(&query.rects, &cand_rects);
    } else if page_input.page.abs_diff(query.target_page) == 1 {
        score += 20;
    }
    PdfAnchorCandidate {
        page: page_input.page,
        char_start: orig_start as u32,
        char_end: orig_end as u32,
        score: score.min(1000),
        excerpt: build_excerpt(orig_chars, orig_start, orig_end),
        rects: cand_rects,
    }
}
