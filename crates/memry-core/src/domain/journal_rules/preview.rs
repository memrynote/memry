//! The one-line preview a journal day shows in Month and on Home.
//!
//! Mirrors `extractJournalPreview` (`domain-notes/src/journal/preview.ts`) and
//! `replaceWikiLinks` / `wikiLinkLabel` / `splitWikiTarget`
//! (`shared/src/wiki-target.ts`) and `stripInlineStyleSpanTags`
//! (`shared/src/inline-colors.ts`). The core has no regex engine, so each JS
//! regex is a hand-written scanner with the same global-replace semantics:
//! left to right, a match resumes the scan at its end, a failed position
//! advances by one. None of the patterns can match inside a surrogate pair, so
//! scanning by `char` equals JS's scan by code unit. Each pass looks up the
//! next closing character in a table built once per pass, so a body full of
//! openings without a closing stays linear (#6211).

use super::{is_js_whitespace, js_trim};

/// The preview length desktop asks for everywhere it shows one.
pub const JOURNAL_PREVIEW_LENGTH: usize = 100;

/// Markdown to a short plain preview: inline color/underline span tags,
/// headings, link targets, wiki-link syntax, images and emphasis markers removed, whitespace collapsed, then
/// truncated at a word boundary when one falls in the last 30 % of the limit.
///
/// `max_length` counts UTF-16 code units. A cut that splits a surrogate pair
/// (JS keeps the lone half) yields U+FFFD, the one thing a Rust `String`
/// cannot carry.
pub fn extract_journal_preview(content: &str, max_length: usize) -> String {
    let chars: Vec<char> = content.chars().collect();
    let chars = replace_all(&chars, |c, i| span_tag(c, i).map(|end| (end, Vec::new())));
    let chars = replace_all(&chars, |c, i| {
        strip_heading(c, i).map(|end| (end, Vec::new()))
    });
    let chars = {
        let bracket = next_index(&chars, |c| c == ']');
        let paren = next_index(&chars, |c| c == ')');
        replace_all(&chars, |c, i| markdown_link(c, i, &bracket, &paren))
    };
    let chars = {
        let bracket = next_index(&chars, |c| c == ']');
        let bracket_or_pipe = next_index(&chars, |c| c == ']' || c == '|');
        replace_all(&chars, |c, i| wiki_link(c, i, &bracket_or_pipe, &bracket))
    };
    let chars = {
        let bracket = next_index(&chars, |c| c == ']');
        let paren = next_index(&chars, |c| c == ')');
        replace_all(&chars, |c, i| {
            image(c, i, &bracket, &paren).map(|end| (end, Vec::new()))
        })
    };
    let chars = {
        let marker = next_index(&chars, is_emphasis_marker);
        replace_all(&chars, |c, i| emphasis(c, i, &marker))
    };
    let collapsed = collapse_whitespace(&chars);
    let cleaned = js_trim(&collapsed);

    let units: Vec<u16> = cleaned.encode_utf16().collect();
    if units.len() <= max_length {
        return cleaned.to_owned();
    }
    let truncated = &units[..max_length];
    let last_space = truncated.iter().rposition(|&unit| unit == u16::from(b' '));
    let kept = match last_space {
        // `lastSpace > maxLength * 0.7`, compared as JS numbers.
        Some(space) if space as f64 > max_length as f64 * 0.7 => &truncated[..space],
        _ => truncated,
    };
    let mut preview = String::from_utf16_lossy(kept);
    preview.push_str("...");
    preview
}

/// `text.replace(/pattern/g, …)`: `matcher(chars, i)` returns the match end
/// and its replacement when the pattern matches at `i`.
fn replace_all(
    chars: &[char],
    matcher: impl Fn(&[char], usize) -> Option<(usize, Vec<char>)>,
) -> Vec<char> {
    let mut out = Vec::with_capacity(chars.len());
    let mut i = 0;
    while i < chars.len() {
        match matcher(chars, i) {
            Some((end, replacement)) if end > i => {
                out.extend(replacement);
                i = end;
            }
            _ => {
                out.push(chars[i]);
                i += 1;
            }
        }
    }
    out
}

/// `next[i]`: the index of the first `stop` at or after `i`, `chars.len()`
/// when none follows. Index `chars.len()` itself is valid and holds none.
fn next_index(chars: &[char], stop: impl Fn(char) -> bool) -> Vec<usize> {
    let mut next = vec![chars.len(); chars.len() + 1];
    for i in (0..chars.len()).rev() {
        next[i] = if stop(chars[i]) { i } else { next[i + 1] };
    }
    next
}

/// The index of the first stop at or after `from` in a [`next_index`] table.
fn next_stop(next: &[usize], from: usize) -> Option<usize> {
    let stop = *next.get(from)?;
    (stop < next.len() - 1).then_some(stop)
}

/// The index of the first stop at or after `from`, when at least one other
/// character precedes it (`[^stop]+stop`).
fn run_until(next: &[usize], from: usize) -> Option<usize> {
    next_stop(next, from).filter(|&stop| stop > from)
}

fn at(chars: &[char], i: usize, expected: char) -> bool {
    chars.get(i) == Some(&expected)
}

/// JS LineTerminator: where a multiline `^` may match.
fn is_line_terminator(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

fn starts_with(chars: &[char], i: usize, literal: &str) -> bool {
    (i..)
        .zip(literal.chars())
        .all(|(offset, expected)| at(chars, offset, expected))
}

/// `/<span style="[^"]*">|<\/span>/g`: the match end. `[^"]*` cannot hold the
/// quote that ends it, so the first `"` after the opening one decides the match.
fn span_tag(chars: &[char], i: usize) -> Option<usize> {
    const OPEN: &str = "<span style=\"";
    const CLOSE: &str = "</span>";
    if starts_with(chars, i, CLOSE) {
        return Some(i + CLOSE.chars().count());
    }
    if !starts_with(chars, i, OPEN) {
        return None;
    }
    let value_start = i + OPEN.chars().count();
    let quote = value_start + chars[value_start..].iter().position(|&c| c == '"')?;
    at(chars, quote + 1, '>').then_some(quote + 2)
}

/// `/^#+\s+/gm`: the match end.
fn strip_heading(chars: &[char], i: usize) -> Option<usize> {
    if i > 0 && !is_line_terminator(chars[i - 1]) {
        return None;
    }
    let hashes = chars[i..].iter().take_while(|&&c| c == '#').count();
    if hashes == 0 {
        return None;
    }
    let spaces = chars[i + hashes..]
        .iter()
        .take_while(|&&c| is_js_whitespace(c))
        .count();
    (spaces > 0).then_some(i + hashes + spaces)
}

/// `/\[([^\]]+)\]\([^)]+\)/g` → `$1`.
fn markdown_link(
    chars: &[char],
    i: usize,
    bracket: &[usize],
    paren: &[usize],
) -> Option<(usize, Vec<char>)> {
    if !at(chars, i, '[') {
        return None;
    }
    let close = run_until(bracket, i + 1)?;
    if !at(chars, close + 1, '(') {
        return None;
    }
    let paren = run_until(paren, close + 2)?;
    Some((paren + 1, chars[i + 1..close].to_vec()))
}

/// `/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g` → `wikiLinkLabel(target, alias)`.
fn wiki_link(
    chars: &[char],
    i: usize,
    bracket_or_pipe: &[usize],
    bracket: &[usize],
) -> Option<(usize, Vec<char>)> {
    if !at(chars, i, '[') || !at(chars, i + 1, '[') {
        return None;
    }
    let target_end = run_until(bracket_or_pipe, i + 2)?;
    let has_alias = at(chars, target_end, '|');
    let close = if has_alias {
        run_until(bracket, target_end + 1)?
    } else {
        target_end
    };
    // Copy only on a match: a failed opening copying its run is quadratic.
    if !at(chars, close, ']') || !at(chars, close + 1, ']') {
        return None;
    }
    let target: String = chars[i + 2..target_end].iter().collect();
    let alias: Option<String> = has_alias.then(|| chars[target_end + 1..close].iter().collect());
    let label = wiki_link_label(&target, alias.as_deref());
    Some((close + 2, label.chars().collect()))
}

/// `wikiLinkLabel`: the alias when it has text, else the note half, else the
/// heading half.
fn wiki_link_label(target: &str, alias: Option<&str>) -> String {
    let chosen = alias.map(js_trim).unwrap_or("");
    if !chosen.is_empty() {
        return chosen.to_owned();
    }
    let raw = js_trim(target);
    match raw.find('#') {
        None => raw.to_owned(),
        Some(hash) => {
            let note = js_trim(&raw[..hash]);
            if !note.is_empty() {
                return note.to_owned();
            }
            // `split('#')` always yields a last segment.
            let heading = raw[hash + 1..].rsplit('#').next().unwrap_or("");
            js_trim(heading).to_owned()
        }
    }
}

/// `/!\[[^\]]*\]\([^)]+\)/g`: the match end.
fn image(chars: &[char], i: usize, bracket: &[usize], paren: &[usize]) -> Option<usize> {
    if !at(chars, i, '!') || !at(chars, i + 1, '[') {
        return None;
    }
    let close = next_stop(bracket, i + 2)?;
    if !at(chars, close + 1, '(') {
        return None;
    }
    let paren = run_until(paren, close + 2)?;
    Some(paren + 1)
}

fn is_emphasis_marker(c: char) -> bool {
    c == '*' || c == '_'
}

/// `/[*_]{1,3}([^*_]+)[*_]{1,3}/g` → `$1`. Backtracking cannot change the
/// result: a shorter opening leaves a marker where the body must start, and a
/// shorter body leaves a non-marker where the closing must start.
fn emphasis(chars: &[char], i: usize, marker: &[usize]) -> Option<(usize, Vec<char>)> {
    let opening = chars[i..]
        .iter()
        .take(4)
        .take_while(|&&c| is_emphasis_marker(c))
        .count();
    if opening == 0 || opening > 3 {
        return None;
    }
    let body_start = i + opening;
    let body_end = run_until(marker, body_start)?;
    let closing = chars[body_end..]
        .iter()
        .take(3)
        .take_while(|&&c| is_emphasis_marker(c))
        .count();
    Some((body_end + closing, chars[body_start..body_end].to_vec()))
}

/// `/\s+/g` → `' '`.
fn collapse_whitespace(chars: &[char]) -> String {
    let mut out = String::with_capacity(chars.len());
    let mut in_run = false;
    for &c in chars {
        if is_js_whitespace(c) {
            if !in_run {
                out.push(' ');
            }
            in_run = true;
        } else {
            out.push(c);
            in_run = false;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn preview(content: &str) -> String {
        extract_journal_preview(content, JOURNAL_PREVIEW_LENGTH)
    }

    #[test]
    fn emphasis_run_of_four_markers_falls_through_to_three() {
        assert_eq!(preview("****x**"), "*x");
    }

    #[test]
    fn heading_needs_line_start_and_whitespace() {
        assert_eq!(preview("a # b\n#c\n## d"), "a # b #c d");
    }

    #[test]
    fn wiki_link_without_close_is_kept() {
        assert_eq!(preview("[[a|b] c"), "[[a|b] c");
        assert_eq!(preview("[[a]] [[#x|  ]]"), "a x");
    }

    #[test]
    fn span_tags_drop_and_keep_their_text() {
        assert_eq!(
            preview("a <span style=\"color:red\">red</span> word"),
            "a red word"
        );
        assert_eq!(preview("<span style=\"x\"y\">t"), "<span style=\"x\"y\">t");
        assert_eq!(preview("<span class=\"a\">t"), "<span class=\"a\">t");
    }

    #[test]
    fn surrogate_split_becomes_replacement_character() {
        assert_eq!(extract_journal_preview("a😀b", 2), "a\u{FFFD}...");
    }

    fn elapsed(content: &str) -> std::time::Duration {
        let start = std::time::Instant::now();
        std::hint::black_box(preview(std::hint::black_box(content)));
        start.elapsed()
    }

    /// #6211: every pattern whose opening has no closing used to rescan the
    /// rest of the body from each opening. Each input is timed against plain
    /// prose of the same length; a quadratic pass misses the bound by more
    /// than 100x at this size, a linear one stays within a few x.
    #[test]
    fn unclosed_openings_preview_in_linear_time() {
        const N: usize = 100_000;
        let log_line = "\u{1b}[32mINFO\u{1b}[0m GET /api/sync/pull 200 12ms ";
        let inputs = [
            ("[", "[".repeat(N)),
            ("pasted log", log_line.repeat(7_500)),
            ("[[a|", "[[a|".repeat(N / 4)),
            ("[ then ]", "[".repeat(N) + "]"),
            ("[[a| then ]", "[[a|".repeat(N / 4) + "]"),
            ("[a](", "[a](".repeat(N / 4)),
            ("![", "![".repeat(N / 2)),
            ("![](", "![](".repeat(N / 4)),
            ("*", "*".repeat(N)),
        ];
        let slow: Vec<String> = inputs
            .iter()
            .filter_map(|(name, content)| {
                let prose = "lorem ipsum ".repeat(content.len() / 12 + 1);
                let baseline = (0..3).map(|_| elapsed(&prose)).min().unwrap();
                let took = elapsed(content);
                let bound = baseline * 20 + std::time::Duration::from_millis(250);
                (took > bound).then(|| format!("{name}: {took:?}, prose {baseline:?}"))
            })
            .collect();
        assert!(slow.is_empty(), "quadratic preview: {slow:?}");
    }
}
