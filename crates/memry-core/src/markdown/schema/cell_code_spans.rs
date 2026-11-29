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

use std::collections::HashMap;
use std::sync::LazyLock;

use regex::{Captures, Regex};
use serde::Serialize;

use crate::markdown::frontmatter::js::{is_js_whitespace, js_trim};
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
fn mask_line(line: &str, chars: &mut Vec<String>, masked: MaskedChars) -> String {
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
        let closer = by_length.get(&run).and_then(|same| {
            let next = same.partition_point(|&index| index <= at);
            same.get(next).copied()
        });
        let Some(closer) = closer else {
            out.push_str(&line[i..i + run]);
            i += run;
            continue;
        };
        let close = runs[closer].0;
        out.push_str(&line[i..i + run]);
        out.push_str(&mask_code_content(&line[i + run..close], chars, masked));
        out.push_str(&line[close..close + run]);
        i = close + run;
    }
    out
}

/// `maskCellCodeSpans`.
pub fn mask_cell_code_spans(markdown: &str, pipes: bool) -> MaskedCellCodeSpans {
    let unchanged = || MaskedCellCodeSpans {
        markdown: markdown.to_owned(),
        chars: Vec::new(),
    };
    if !markdown.contains('`') {
        return unchanged();
    }
    let mut chars = Vec::new();
    let mut fence = FenceTracker::new();
    let masked: Vec<String> = markdown
        .split('\n')
        .map(|line| {
            if fence.consume(line) {
                return line.to_owned();
            }
            if !line.contains('|') {
                let blank = MaskedChars {
                    spaces: true,
                    pipes: false,
                    blank_only: true,
                };
                return mask_line(line, &mut chars, blank);
            }
            let spaces = !is_unsafe_line(line);
            if spaces || pipes {
                let masked = MaskedChars {
                    spaces,
                    pipes,
                    blank_only: false,
                };
                mask_line(line, &mut chars, masked)
            } else {
                line.to_owned()
            }
        })
        .collect();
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
