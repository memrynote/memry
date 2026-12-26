//! The fuzzy title fallback's scorer (#4319): a port of fuzzysort 3.1.0, the
//! library desktop's `fuzzySearchTitles` calls with `threshold: 0.3` and the
//! query's limit.
//!
//! A port rather than a crate so a typo ranks the same titles on both apps:
//! fuzzysort's score is its own formula, and no Rust matcher reproduces it.
//! Only what `go(search, targets, { key, threshold, limit })` reaches is here.
//! Positions are UTF-16 code units, as JavaScript counts them, because every
//! penalty is a distance between positions. Desktop's scores for a fixed title
//! list are pasted into the parity test below.

use std::f64::consts::E;

use unicode_normalization::UnicodeNormalization as _;

/// Desktop's `FUZZYSORT_THRESHOLD`, on fuzzysort's normalized 0..1 scale.
const THRESHOLD: f64 = 0.3;

/// The indexes into `titles` that match `search`, best first, each with its
/// normalized score, at most `limit`. Empty titles never match.
pub(super) fn rank<'a>(
    search: &str,
    titles: impl IntoIterator<Item = &'a str>,
    limit: usize,
) -> Vec<(usize, f64)> {
    let query = Query::new(search);
    let threshold = denormalize(THRESHOLD);
    let mut found: Vec<(usize, f64)> = titles
        .into_iter()
        .enumerate()
        .filter(|(_, title)| !title.is_empty())
        .filter_map(|(at, title)| {
            if query.bitflags & title_bitflags(title) != query.bitflags {
                return None;
            }
            let mut target = Target::new(title);
            if query.bitflags & target.bitflags != query.bitflags {
                return None;
            }
            let score = query.score(&mut target)?;
            (score >= threshold).then_some((at, score))
        })
        .collect();
    found.sort_by(|a, b| b.1.total_cmp(&a.1));
    found.truncate(limit);
    found
        .into_iter()
        .map(|(at, score)| (at, normalize(score)))
        .collect()
}

fn normalize(score: f64) -> f64 {
    if score == f64::NEG_INFINITY {
        0.0
    } else if score > 1.0 {
        score
    } else {
        E.powf(((1.0 - score).powf(0.04307) - 1.0) * -2.0)
    }
}

fn denormalize(normalized: f64) -> f64 {
    if normalized == 0.0 {
        f64::NEG_INFINITY
    } else if normalized > 1.0 {
        normalized
    } else {
        1.0 - (normalized.ln() / -2.0 + 1.0).powf(1.0 / 0.04307)
    }
}

/// Zero-allocation sound superset of [`LowerInfo::bitflags`] for fast
/// rejection before constructing [`Target`].
fn title_bitflags(text: &str) -> u32 {
    let mut bitflags = 0u32;
    if text.is_ascii() {
        for &b in text.as_bytes() {
            if b == b' ' {
                continue;
            }
            let b = b.to_ascii_lowercase();
            let bit = match b {
                b'a'..=b'z' => u32::from(b - b'a'),
                b'0'..=b'9' => 26,
                _ => 30,
            };
            bitflags |= 1 << bit;
        }
        return bitflags;
    }
    let mut mark_char = |c: char| {
        for lc in c.to_lowercase() {
            let mut buf = [0u16; 2];
            for code in lc.encode_utf16(&mut buf).iter().copied() {
                if code == 32 {
                    continue;
                }
                let bit = match code {
                    97..=122 => u32::from(code - 97),
                    48..=57 => 26,
                    0..=127 => 30,
                    _ => 31,
                };
                bitflags |= 1 << bit;
            }
        }
    };
    for c in text.chars() {
        if matches!(c, '\u{C0}'..='\u{24F}' | '\u{1E00}'..='\u{1EFF}' | '\u{212A}'..='\u{212B}') {
            for d in c.nfd() {
                if !('\u{300}'..='\u{36F}').contains(&d) {
                    mark_char(d);
                }
            }
        } else if !('\u{300}'..='\u{36F}').contains(&c) {
            mark_char(c);
        }
    }
    bitflags
}

/// fuzzysort's `remove_accents`: Latin-script characters decomposed, then
/// every U+0300..U+036F mark dropped, so `ş` reads as `s` and a Japanese mark
/// stays. The ranges are the Latin characters that have a canonical
/// decomposition; decomposing any other Latin character changes nothing.
fn remove_accents(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if matches!(c, '\u{C0}'..='\u{24F}' | '\u{1E00}'..='\u{1EFF}' | '\u{212A}'..='\u{212B}') {
            out.extend(c.nfd());
        } else {
            out.push(c);
        }
    }
    out.retain(|c| !('\u{300}'..='\u{36F}').contains(&c));
    out
}

fn utf16(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

/// `prepareLowerInfo`: the lowercased, accent-free code units, the full
/// lowercased text for substring checks, the letter bitflags, and whether a
/// space is present.
struct LowerInfo {
    codes: Vec<u16>,
    lower: Vec<u16>,
    bitflags: u32,
    contains_space: bool,
}

impl LowerInfo {
    fn new(text: &str) -> Self {
        Self::from_clean(&remove_accents(text))
    }

    fn from_clean(text: &str) -> Self {
        let lower = utf16(&text.to_lowercase());
        let codes: Vec<u16> = lower
            .iter()
            .copied()
            .take(text.encode_utf16().count())
            .collect();
        let mut bitflags = 0u32;
        let mut contains_space = false;
        for &code in &codes {
            if code == 32 {
                contains_space = true;
                continue;
            }
            let bit = match code {
                97..=122 => code - 97,
                48..=57 => 26,
                0..=127 => 30,
                _ => 31,
            };
            bitflags |= 1 << bit;
        }
        Self {
            codes,
            lower,
            bitflags,
            contains_space,
        }
    }
}

/// One search string: its code units and the text its substring check uses.
struct Needle {
    codes: Vec<u16>,
    lower: Vec<u16>,
}

struct Query {
    whole: Needle,
    bitflags: u32,
    /// The distinct whitespace-separated words, when the search holds a space.
    words: Vec<Needle>,
}

impl Query {
    fn new(search: &str) -> Self {
        let search = search
            .trim_matches(|c: char| c != '\u{0085}' && (c.is_whitespace() || c == '\u{FEFF}'));
        let info = LowerInfo::new(search);
        let mut words: Vec<Needle> = Vec::new();
        if info.contains_space {
            let mut seen: Vec<&str> = Vec::new();
            for word in search.split(|c: char| c.is_whitespace() || c == '\u{FEFF}') {
                if word.is_empty() || seen.contains(&word) {
                    continue;
                }
                seen.push(word);
                // fuzzysort checks a word's substring against its plain
                // lowercase, accents kept.
                words.push(Needle {
                    codes: LowerInfo::new(word).codes,
                    lower: utf16(&word.to_lowercase()),
                });
            }
        }
        Self {
            whole: Needle {
                codes: info.codes,
                lower: info.lower,
            },
            bitflags: info.bitflags,
            words,
        }
    }

    /// The raw score, or `None` when `target` does not hold every character.
    fn score(&self, target: &mut Target) -> Option<f64> {
        if self.words.is_empty() {
            return algorithm(&self.whole, target).map(|found| found.score);
        }
        self.score_words(target)
    }

    /// `algorithmSpaces`: each word must match, a word that matched as one
    /// run makes its end a word start for the next, and a later word found
    /// before an earlier one loses points. The whole search, spaces included,
    /// wins when it scores better.
    fn score_words(&self, target: &mut Target) -> Option<f64> {
        let count = self.words.len() as f64;
        let mut score = 0.0;
        let mut first_seen_last = 0usize;
        let mut changes: Vec<(usize, usize)> = Vec::new();
        let mut matched = true;
        for (at, word) in self.words.iter().enumerate() {
            let Some(found) = algorithm(word, target) else {
                matched = false;
                break;
            };
            let indexes = &found.indexes;
            if at != self.words.len() - 1 && indexes.windows(2).all(|pair| pair[1] - pair[0] == 1) {
                let start = indexes[indexes.len() - 1] + 1;
                let replaced = target.next_beginning[start - 1];
                for i in (0..start).rev() {
                    if target.next_beginning[i] != replaced {
                        break;
                    }
                    target.next_beginning[i] = start;
                    changes.push((i, replaced));
                }
            }
            score += found.score / count;
            if indexes[0] < first_seen_last {
                score -= ((first_seen_last - indexes[0]) * 2) as f64;
            }
            first_seen_last = indexes[0];
        }
        for &(i, replaced) in changes.iter().rev() {
            target.next_beginning[i] = replaced;
        }
        if !matched {
            return None;
        }
        match algorithm(&self.whole, target) {
            Some(whole) if whole.score > score => Some(whole.score),
            _ => Some(score),
        }
    }
}

struct Target {
    codes: Vec<u16>,
    lower: Vec<u16>,
    bitflags: u32,
    /// For each position, the next position that starts a word.
    next_beginning: Vec<usize>,
}

impl Target {
    fn new(title: &str) -> Self {
        let clean = remove_accents(title);
        let info = LowerInfo::from_clean(&clean);
        Self {
            next_beginning: next_beginning_indexes(&utf16(&clean)),
            codes: info.codes,
            lower: info.lower,
            bitflags: info.bitflags,
        }
    }
}

/// `prepareBeginningIndexes`: a word starts at an uppercase letter after a
/// non-uppercase one, and at every non-alphanumeric unit and the one after it.
fn next_beginning_indexes(target: &[u16]) -> Vec<usize> {
    let mut beginnings = Vec::new();
    let (mut was_upper, mut was_alphanumeric) = (false, false);
    for (i, &code) in target.iter().enumerate() {
        let upper = (65..=90).contains(&code);
        let alphanumeric = upper || (97..=122).contains(&code) || (48..=57).contains(&code);
        if (upper && !was_upper) || !was_alphanumeric || !alphanumeric {
            beginnings.push(i);
        }
        was_upper = upper;
        was_alphanumeric = alphanumeric;
    }
    let mut next = Vec::with_capacity(target.len());
    let mut at = 0;
    for i in 0..target.len() {
        while at < beginnings.len() && beginnings[at] <= i {
            at += 1;
        }
        next.push(beginnings.get(at).copied().unwrap_or(target.len()));
    }
    next
}

struct Found {
    score: f64,
    indexes: Vec<usize>,
}

/// fuzzysort's `algorithm` for one word: every character in order, then a
/// stricter pass that only matches at runs or word starts, then a substring
/// check, and the penalties over the best of those.
fn algorithm(needle: &Needle, target: &Target) -> Option<Found> {
    let search = &needle.codes;
    let codes = &target.codes;
    let next = &target.next_beginning;
    let (search_len, target_len) = (search.len(), codes.len());
    if search_len == 0 || target_len == 0 {
        return None;
    }

    let mut simple = vec![0usize; search_len];
    let (mut s, mut t) = (0, 0);
    loop {
        if search[s] == codes[t] {
            simple[s] = t;
            s += 1;
            if s == search_len {
                break;
            }
        }
        t += 1;
        if t >= target_len {
            return None;
        }
    }

    let mut strict = vec![0usize; search_len];
    let (mut s, mut strict_len, mut backtracks) = (0, 0, 0);
    let mut success_strict = false;
    let mut t = if simple[0] == 0 {
        0
    } else {
        next[simple[0] - 1]
    };
    if t != target_len {
        loop {
            if t >= target_len {
                if s == 0 {
                    break;
                }
                backtracks += 1;
                if backtracks > 200 {
                    break;
                }
                s -= 1;
                strict_len -= 1;
                t = next[strict[strict_len]];
            } else if search[s] == codes[t] {
                strict[strict_len] = t;
                strict_len += 1;
                s += 1;
                if s == search_len {
                    success_strict = true;
                    break;
                }
                t += 1;
            } else {
                t = next[t];
            }
        }
    }

    let mut substring = if search_len <= 1 {
        None
    } else {
        index_of(&target.lower, &needle.lower, simple[0])
    };
    let mut substring_beginning =
        substring.is_some_and(|at| at == 0 || next.get(at - 1) == Some(&at));
    if let Some(found_at) = substring.filter(|_| !substring_beginning) {
        let mut i = 0;
        while i < next.len() {
            if i > found_at && (0..search_len).all(|s| codes.get(i + s) == Some(&search[s])) {
                substring = Some(i);
                substring_beginning = true;
                break;
            }
            i = next[i];
        }
    }

    let score_of = |matches: &[usize]| {
        let mut score = 0.0;
        let mut extra_groups = 0i64;
        for i in 1..search_len {
            if matches[i] as i64 - matches[i - 1] as i64 != 1 {
                score -= matches[i] as f64;
                extra_groups += 1;
            }
        }
        let unmatched =
            matches[search_len - 1] as i64 - matches[0] as i64 - (search_len as i64 - 1);
        score -= ((12 + unmatched) * extra_groups) as f64;
        if matches[0] != 0 {
            score -= (matches[0] * matches[0]) as f64 * 0.2;
        }
        if !success_strict {
            score *= 1000.0;
        } else {
            let mut beginnings = 1;
            let mut i = next[0];
            while i < target_len {
                beginnings += 1;
                i = next[i];
            }
            if beginnings > 24 {
                score *= ((beginnings - 24) * 10) as f64;
            }
        }
        let longer = (target_len as f64 - search_len as f64) / 2.0;
        let squared = (search_len * search_len) as f64;
        score -= longer;
        if substring.is_some() {
            score /= 1.0 + squared;
        }
        if substring_beginning {
            score /= 1.0 + squared;
        }
        score - longer
    };

    let run = |at: usize| (at..at + search_len).collect::<Vec<_>>();
    let best = match (success_strict, substring) {
        (false, Some(at)) => run(at),
        (false, None) => simple,
        (true, Some(at)) if substring_beginning => run(at),
        (true, _) => strict,
    };
    Some(Found {
        score: score_of(&best),
        indexes: best,
    })
}

/// JavaScript's `indexOf` over code units, from `from`.
fn index_of(haystack: &[u16], needle: &[u16], from: usize) -> Option<usize> {
    if needle.len() > haystack.len() {
        return None;
    }
    (from..=haystack.len() - needle.len()).find(|&at| haystack[at..].starts_with(needle))
}

#[cfg(test)]
#[path = "fuzzy_tests.rs"]
mod tests;
