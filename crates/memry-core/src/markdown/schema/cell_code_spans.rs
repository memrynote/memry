//! Port of `packages/editor-schema/src/inline/cell-code-spans.ts`: the inside of
//! a code span in a table row, hidden from the parser as placeholders.
//!
//! A table cell collapses a code span's whitespace (BBF-90), and a row splits on
//! every unescaped pipe before it reads a code span, so each space, tab and pipe
//! a span keeps travels as a placeholder and is put back once the blocks exist.
//! Only lines with a pipe, outside fences, are touched; on a line with link
//! syntax or HTML other than `<br>`, only the pipes. A code span of nothing but
//! spaces and tabs is masked on any line. `pipes: false` masks whitespace only,
//! as builds before lossless tables did.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::LazyLock;

use regex::{Captures, Regex};
use serde::Serialize;

use crate::markdown::frontmatter::js::{is_js_whitespace, js_trim};
use crate::markdown::shared::markdown_code::LegacyReading;
use crate::markdown::shared::markdown_fences::FenceTracker;
use crate::markdown::shared::mask_word::mask_word;

static PREFIX: LazyLock<String> = LazyLock::new(|| format!("MEMRYCSP{}", mask_word()));
static CODE_TOKEN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&format!("{}([0-9]+)X", *PREFIX)).expect("a placeholder pattern"));

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MaskedCellCodeSpans {
    pub markdown: String,
    /// The masked characters, by placeholder index.
    pub chars: Vec<String>,
}

#[derive(Clone, Copy)]
struct MaskedChars {
    spaces: bool,
    pipes: bool,
    /// Only a code span of spaces and tabs alone is touched.
    blank_only: bool,
}

/// `UNSAFE_LINE`: `[[\]]|<(?!br\s*\/?>)` (any case): link syntax or HTML other than `<br>`.
fn is_unsafe_line(line: &str) -> bool {
    if line.contains(['[', ']']) {
        return true;
    }
    line.match_indices('<')
        .any(|(at, _)| !is_br_tag(&line[at + 1..]))
}

/// `br\s*\/?>` at the start of `text`.
fn is_br_tag(text: &str) -> bool {
    let bytes = text.as_bytes();
    if bytes.len() < 2 || !bytes[..2].eq_ignore_ascii_case(b"br") {
        return false;
    }
    let rest = text[2..].trim_start_matches(is_js_whitespace);
    rest.strip_prefix('/').unwrap_or(rest).starts_with('>')
}

fn mask_code_content(content: &str, chars: &mut Vec<String>, masked: MaskedChars) -> String {
    if masked.blank_only && (content.is_empty() || !content.chars().all(|c| c == ' ' || c == '\t'))
    {
        return content.to_owned();
    }
    let stripped = masked.spaces
        && content.len() >= 2
        && content.starts_with(' ')
        && content.ends_with(' ')
        && !js_trim(content).is_empty();
    let inner = if stripped {
        &content[1..content.len() - 1]
    } else {
        content
    };
    let mut out = String::new();
    let mut previous = None;
    for c in inner.chars() {
        let space = masked.spaces && (c == ' ' || c == '\t');
        let pipe = masked.pipes && c == '|' && previous != Some('\\');
        if space || pipe {
            chars.push(c.to_string());
            out.push_str(&format!("{}{}X", *PREFIX, chars.len() - 1));
        } else {
            out.push(c);
        }
        previous = Some(c);
    }
    if stripped { format!(" {out} ") } else { out }
}

/// The maximal runs of backticks in `line`, as `(start, length)`, in order.
fn backtick_runs(line: &str) -> Vec<(usize, usize)> {
    let bytes = line.as_bytes();
    let mut runs = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'`' {
            i += 1;
            continue;
        }
        let mut end = i + 1;
        while bytes.get(end) == Some(&b'`') {
            end += 1;
        }
        runs.push((i, end - i));
        i = end;
    }
    runs
}

/// A backslash skips the character after it. A span opens at a run of
/// backticks and closes on the first later run of exactly its length, which a
/// lookup by length finds in log time, so a line of runs no run closes costs
/// no scan per opener.
/// `TICKED_FENCE_OPENER` (`^ *`{3,}[^`\n]*``): a backtick fence opener whose
/// info string holds a backtick. CommonMark opens no fence there, but
/// BlockNote's block tokenizer reads it as one and trims its language, so
/// masked blanks would stay in a language no markdown spells back.
fn is_ticked_fence_opener(line: &str) -> bool {
    let rest = line.trim_start_matches(' ');
    let run = rest.bytes().take_while(|b| *b == b'`').count();
    run >= 4 || (run == 3 && rest[run..].contains('`'))
}

/// `retries`: the parser retries from each later backtick of a run with no
/// closer of its length against the shorter run left: ``` ``x ` ``` is a
/// backtick and the span `` `x ` ``.
fn mask_line(line: &str, chars: &mut Vec<String>, masked: MaskedChars, retries: bool) -> String {
    let bytes = line.as_bytes();
    let runs = backtick_runs(line);
    let mut by_length: HashMap<usize, Vec<usize>> = HashMap::new();
    for (index, (_, length)) in runs.iter().enumerate() {
        by_length.entry(*length).or_default().push(index);
    }
    let mut out = String::new();
    let mut i = 0;
    let mut at = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() {
            let next = line[i + 1..].chars().next().expect("a next character");
            out.push('\\');
            out.push(next);
            i += 1 + next.len_utf8();
            continue;
        }
        if bytes[i] != b'`' {
            let c = line[i..].chars().next().expect("a character");
            out.push(c);
            i += c.len_utf8();
            continue;
        }
        while runs[at].0 + runs[at].1 <= i {
            at += 1;
        }
        let run = runs[at].0 + runs[at].1 - i;
        let first_after = |width: usize| {
            by_length.get(&width).and_then(|same| {
                let next = same.partition_point(|&index| index <= at);
                same.get(next).copied()
            })
        };
        let shortest = if retries { 1 } else { run };
        let found = (shortest..=run)
            .rev()
            .find_map(|width| first_after(width).map(|closer| (closer, width)));
        let Some((closer, width)) = found else {
            out.push_str(&line[i..i + run]);
            i += run;
            continue;
        };
        let close = runs[closer].0;
        out.push_str(&line[i..i + run]);
        out.push_str(&mask_code_content(&line[i + run..close], chars, masked));
        out.push_str(&line[close..close + width]);
        i = close + width;
    }
    out
}

/// `maskCellCodeSpans`.
/// `legacy.html` reads a span as builds before raw HTML stayed text did: no
/// retry from a later backtick of a run, and a fence opener's line holds spans
/// like any other.
pub fn mask_cell_code_spans(
    markdown: &str,
    pipes: bool,
    legacy: LegacyReading,
) -> MaskedCellCodeSpans {
    let unchanged = || MaskedCellCodeSpans {
        markdown: markdown.to_owned(),
        chars: Vec::new(),
    };
    if !markdown.contains('`') {
        return unchanged();
    }
    let mut chars = Vec::new();
    let mut fence = FenceTracker::new();
    let mut masked: Vec<Cow<'_, str>> = Vec::new();
    for line in markdown.split('\n') {
        if fence.consume(line)
            || !line.contains('`')
            || (!legacy.html && is_ticked_fence_opener(line))
        {
            masked.push(Cow::Borrowed(line));
            continue;
        }
        let before = chars.len();
        let next = if !line.contains('|') {
            let blank = MaskedChars {
                spaces: true,
                pipes: false,
                blank_only: true,
            };
            mask_line(line, &mut chars, blank, !legacy.html)
        } else {
            let spaces = !is_unsafe_line(line);
            if spaces || pipes {
                let masked_chars = MaskedChars {
                    spaces,
                    pipes,
                    blank_only: false,
                };
                mask_line(line, &mut chars, masked_chars, !legacy.html)
            } else {
                masked.push(Cow::Borrowed(line));
                continue;
            }
        };
        if chars.len() != before {
            masked.push(Cow::Owned(next));
        } else {
            masked.push(Cow::Borrowed(line));
        }
    }
    if chars.is_empty() {
        return unchanged();
    }
    MaskedCellCodeSpans {
        markdown: masked.join("\n"),
        chars,
    }
}

/// A placeholder with no masked character is the author's own text and stays.
pub fn restore_cell_code_spans(text: &str, chars: &[String]) -> String {
    if chars.is_empty() {
        return text.to_owned();
    }
    CODE_TOKEN
        .replace_all(text, |caps: &Captures| {
            caps[1]
                .parse::<usize>()
                .ok()
                .and_then(|index| chars.get(index))
                .cloned()
                .unwrap_or_else(|| caps[0].to_owned())
        })
        .into_owned()
}
