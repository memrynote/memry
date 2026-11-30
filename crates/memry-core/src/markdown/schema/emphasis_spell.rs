//! The restore half of `inline/emphasis-runs.ts`: each token pair the
//! serializer wrote turned back into its delimiters (`restoreEmphasisRuns`,
//! `spellRuns`), stars the parser would misread swapped for underscores
//! (`meetsInnerStars`, `resolveUnderscores`), and `spellsRunsWithUnderscores`,
//! which the escaper asks before it settles a block.

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value as Json;

use super::emphasis_runs::{MARKS, PROCESS_WORD, Span, TOKEN, tokenize_emphasis_runs};
use crate::markdown::convert::ConvertError;
use crate::markdown::frontmatter::js::is_js_whitespace;

static UNDERSCORE_TOKEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(r"MEMRYEMU{}(\d+);", *PROCESS_WORD)).expect("static pattern")
});

static BLANK_LINE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\n[ \t>]*\n").expect("static pattern"));

fn underscore_token(index: usize) -> String {
    format!("MEMRYEMU{}{index};", *PROCESS_WORD)
}

/// `/\w/` on one byte: JavaScript's `\w` is ASCII only.
fn is_word(c: Option<u8>) -> bool {
    c.is_some_and(|c| c.is_ascii_alphanumeric() || c == b'_')
}

/// `quoteMarkerStops`: the offsets after each quote marker a break carries
/// onto its next line (`(?:[^\S\n]*>)*` from `at`), `at` first.
fn quote_marker_stops(text: &[char], at: usize) -> Vec<usize> {
    let mut stops = vec![at];
    let mut from = at;
    loop {
        let mut next = from;
        while next < text.len() && text[next] != '\n' && is_js_whitespace(text[next]) {
            next += 1;
        }
        if text.get(next) != Some(&'>') {
            return stops;
        }
        from = next + 1;
        stops.push(from);
    }
}

fn starts_with_at(text: &[char], at: usize, prefix: &str) -> bool {
    prefix
        .chars()
        .enumerate()
        .all(|(i, c)| text.get(at + i) == Some(&c))
}

/// `splitEdges`: `text` split into its leading whitespace and breaks, its
/// content, and its trailing whitespace, breaks and `<br>`s. A break inside a
/// quote carries the quote's `>` prefix onto the next line.
fn split_edges(text: &str) -> (String, String, String) {
    let chars: Vec<char> = text.chars().collect();
    let mut start = 0;
    loop {
        if starts_with_at(&chars, start, "\\\n") {
            start = *quote_marker_stops(&chars, start + 2)
                .last()
                .expect("never empty");
        } else if start < chars.len() && is_js_whitespace(chars[start]) {
            start += 1;
        } else {
            break;
        }
    }
    // Whether the text from each offset on is trailing edge only.
    let mut edge = vec![false; chars.len() + 1];
    edge[chars.len()] = true;
    for at in (start..chars.len()).rev() {
        edge[at] = (is_js_whitespace(chars[at]) && edge[at + 1])
            || (starts_with_at(&chars, at, "<br>")
                && chars[..at].iter().rev().take_while(|&&c| c == '\\').count() % 2 == 0
                && edge[at + 4])
            || (starts_with_at(&chars, at, "\\\n")
                && quote_marker_stops(&chars, at + 2)
                    .iter()
                    .any(|&stop| edge[stop]));
    }
    let mut end = start;
    while !edge[end] {
        end += 1;
    }
    let part = |range: &[char]| range.iter().collect::<String>();
    (
        part(&chars[..start]),
        part(&chars[start..end]),
        part(&chars[end..]),
    )
}

/// `meetsInnerStars`: whether the parser misreads `delimiter` around
/// `content`: three stars in a row open bold italic, so an italic run whose
/// edge meets an inner bold run and a bold run ending in an inner italic came
/// back as text with stray stars.
fn meets_inner_stars(delimiter: &str, content: &str, last_run: &str) -> bool {
    if content == last_run {
        return false;
    }
    let bytes = content.as_bytes();
    let mut slashes = 0;
    while bytes.len() >= 2 + slashes && bytes[bytes.len() - 2 - slashes] == b'\\' {
        slashes += 1;
    }
    let ends_in_star = content.ends_with('*') && slashes % 2 == 0;
    match delimiter {
        "*" => content.starts_with('*') || ends_in_star,
        "**" => ends_in_star,
        _ => false,
    }
}

/// `hasBareUnderscore`: `parseDelimited` skips an escaped character.
fn has_bare_underscore(content: &str) -> bool {
    let bytes = content.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 1,
            b'_' => return true,
            _ => {}
        }
        i += 1;
    }
    false
}

/// `underscoreOpensBefore`: whether a bare `_` before `at` in its paragraph
/// could open a run, which would close on an underscore delimiter at `at`.
fn underscore_opens_before(markdown: &str, at: usize) -> bool {
    let start = BLANK_LINE
        .find_iter(&markdown[..at])
        .last()
        .map_or(0, |m| m.end());
    let bytes = markdown.as_bytes();
    let mut i = start;
    while i < at {
        if bytes[i] == b'\\' {
            i += 1;
        } else if bytes[i] == b'_'
            && !(is_word(i.checked_sub(1).map(|p| bytes[p])) && is_word(bytes.get(i + 1).copied()))
        {
            return true;
        }
        i += 1;
    }
    false
}

/// `resolveUnderscores`: each underscore token pair spelled `_` or `__`, or
/// with the stars it stands for where the parser would not read the
/// underscores.
fn resolve_underscores(markdown: &str, delimiters: &[String]) -> String {
    if delimiters.is_empty() {
        return markdown.to_owned();
    }
    let bytes = markdown.as_bytes();
    let mut openings: HashMap<String, usize> = HashMap::new();
    let mut readable: HashSet<String> = HashSet::new();
    for token in UNDERSCORE_TOKEN.captures_iter(markdown) {
        let whole = token.get(0).expect("whole match");
        let index = token[1].to_owned();
        let Some(&at) = openings.get(&index) else {
            openings.insert(index, whole.start());
            continue;
        };
        let length = whole.len();
        let before = at.checked_sub(1).map(|p| bytes[p]);
        let first = bytes.get(at + length).copied();
        let after = bytes.get(whole.end()).copied();
        let opens = !(is_word(before) && is_word(first)) && before != Some(b'_');
        if opens && after != Some(b'_') && !underscore_opens_before(markdown, at) {
            readable.insert(index);
        }
    }
    UNDERSCORE_TOKEN
        .replace_all(markdown, |caps: &regex::Captures| {
            let delimiter = caps[1]
                .parse::<usize>()
                .ok()
                .and_then(|i| delimiters.get(i))
                .map_or("", String::as_str);
            if readable.contains(&caps[1]) {
                "_".repeat(delimiter.len())
            } else {
                delimiter.to_owned()
            }
        })
        .into_owned()
}

struct OpenRun {
    text: String,
    /// The last run closed inside this one, delimiters included.
    last_run: String,
    /// The length of `text` right after `last_run`.
    run_end: Option<usize>,
}

impl OpenRun {
    fn new() -> Self {
        Self {
            text: String::new(),
            last_run: String::new(),
            run_end: None,
        }
    }
}

/// `spellRuns`: `markdown` with each run's delimiters, an underscore token
/// pair where `meetsInnerStars`, and the delimiters those tokens stand for.
fn spell_runs(markdown: &str, marks: &[Span]) -> (String, Vec<String>) {
    let mut open: Vec<OpenRun> = vec![OpenRun::new()];
    let mut underscored: Vec<String> = Vec::new();
    let mut last = 0;
    for token in TOKEN.captures_iter(markdown) {
        let whole = token.get(0).expect("whole match");
        let top = open.last_mut().expect("open is never empty");
        top.text.push_str(&markdown[last..whole.start()]);
        last = whole.end();
        let span = token[2].parse::<usize>().ok().and_then(|i| marks.get(i));
        match &token[1] {
            "K" => {
                if let Some(Span::Code(code)) = span {
                    top.text.push_str(code);
                }
                continue;
            }
            "O" => {
                open.push(OpenRun::new());
                continue;
            }
            _ => {}
        }
        if open.len() == 1 {
            continue;
        }
        let run = open.pop().expect("checked above");
        let parent = open.last_mut().expect("open is never empty");
        let (before, content, after) = split_edges(&run.text);
        if content.is_empty() {
            parent.text.push_str(&run.text);
            continue;
        }
        let mut delimiter = match span {
            Some(Span::Mark(m)) => MARKS
                .iter()
                .find(|(n, _)| n == m)
                .map_or("", |(_, d)| d)
                .to_owned(),
            _ => String::new(),
        };
        // Stars against the stars of the run before (`*a***b**`) open bold italic too.
        let touches = before.is_empty()
            && parent.run_end == Some(parent.text.len())
            && parent.last_run.ends_with('*');
        let misread = meets_inner_stars(&delimiter, &content, &run.last_run)
            || (touches && delimiter.starts_with('*'));
        if misread && !has_bare_underscore(&content) {
            underscored.push(delimiter);
            delimiter = underscore_token(underscored.len() - 1);
        }
        parent.last_run = format!("{delimiter}{content}{delimiter}");
        parent.text.push_str(&before);
        parent.text.push_str(&parent.last_run.clone());
        parent.run_end = Some(parent.text.len());
        parent.text.push_str(&after);
    }
    // A pair the serializer cut short keeps its text, without delimiters.
    let mut restored: String = open.iter().map(|run| run.text.as_str()).collect();
    restored.push_str(&markdown[last..]);
    (restored, underscored)
}

/// `restoreEmphasisRuns`: each token pair in `markdown` turned into its delimiters.
pub fn restore_emphasis_runs(markdown: &str, marks: &[Span]) -> String {
    let (restored, underscored) = spell_runs(markdown, marks);
    resolve_underscores(&restored, &underscored)
}

/// The house spelling of escaped inline items, every bare `_` escaped.
fn spell(items: &[Json]) -> String {
    let mut out = String::new();
    for item in items {
        if let Some(content) = item.get("content").and_then(Json::as_array) {
            let href = item.get("href").and_then(Json::as_str).unwrap_or("");
            out.push_str(&format!("[{}]({href})", spell(content)));
            continue;
        }
        if item.get("type").and_then(Json::as_str) != Some("text") {
            out.push('\u{FFFC}');
            continue;
        }
        let text = item.get("text").and_then(Json::as_str).unwrap_or("");
        if item.get("styles").and_then(|s| s.get("code")) == Some(&Json::Bool(true)) {
            out.push_str(&format!("`{text}`"));
            continue;
        }
        let mut chars = text.chars();
        while let Some(c) = chars.next() {
            match c {
                '\\' => {
                    out.push(c);
                    if let Some(next) = chars.next() {
                        out.push(next);
                    }
                }
                '_' => out.push_str("\\_"),
                _ => out.push(c),
            }
        }
    }
    out
}

/// `spellsRunsWithUnderscores`: whether house style spells a run of escaped
/// `items` with underscores, once every bare `_` in their text is escaped too.
pub fn spells_runs_with_underscores(items: &[Json]) -> Result<bool, ConvertError> {
    let mut marks: Vec<Span> = Vec::new();
    let tokened = tokenize_emphasis_runs(items.to_vec(), &mut marks, false)?;
    Ok(!spell_runs(&spell(&tokened), &marks).1.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_edges_keeps_trailing_breaks_and_quote_markers_outside() {
        let (before, content, after) = split_edges(" a b\\\n> <br>");
        assert_eq!((before.as_str(), content.as_str()), (" ", "a b"));
        assert_eq!(after, "\\\n> <br>");
    }

    #[test]
    fn meets_inner_stars_reads_the_bold_italic_misreads() {
        assert!(meets_inner_stars("*", "**a** b", ""));
        assert!(meets_inner_stars("**", "b *c*", ""));
        assert!(!meets_inner_stars("*", "**a**", "**a**"));
        assert!(!meets_inner_stars("*", "a\\*", ""));
    }
}
