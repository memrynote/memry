//! `trimEmphasisEdges` of `inline/emphasis-runs.ts`: the whitespace at each
//! edge of a mark's run taken out of that mark, as the writer spells it.
//!
//! Markdown has no spelling for `** x **`, so a bold run ending in a space
//! came back with the space outside the bold on the next seed. A space against
//! a comment stays: it is how the writer tells a comment inside the run from
//! one beside it (`html-comment.ts`).

use serde_json::Value as Json;

use crate::markdown::frontmatter::js::is_js_whitespace;
use crate::markdown::schema::emphasis_runs::{MARKS, join_texts, run_length, without};

fn is_blank(c: char) -> bool {
    c != '\n' && is_js_whitespace(c)
}

/// A code span is written in backticks, so its spaces are never at the run's edge.
fn plain_text(item: &Json, beside: Option<&Json>) -> bool {
    item.get("type").and_then(Json::as_str) == Some("text")
        && item.pointer("/styles/code") != Some(&Json::Bool(true))
        && beside.and_then(|b| b.get("type")).and_then(Json::as_str) != Some("htmlComment")
}

fn text(item: &Json) -> &str {
    item.get("text").and_then(Json::as_str).unwrap_or("")
}

fn with_text(item: &Json, text: &str) -> Json {
    let mut next = item.clone();
    next["text"] = Json::String(text.to_owned());
    next
}

/// `/^[^\S\n]+/`
fn lead_of(text: &str) -> &str {
    let end = text.find(|c| !is_blank(c)).unwrap_or(text.len());
    &text[..end]
}

/// `/(?<![^\S\n])[^\S\n]+\n*$/`: blanks, then only newlines, to the end.
fn tail_of(text: &str) -> &str {
    let body = text.trim_end_matches('\n');
    let blanks = body.trim_end_matches(is_blank);
    if blanks.len() == body.len() {
        ""
    } else {
        &text[blanks.len()..]
    }
}

/// `trimEmphasisEdges`.
pub fn trim_emphasis_edges(items: Vec<Json>) -> Vec<Json> {
    let mut out = items;
    let mut joined_once = false;
    for (mark, _) in MARKS {
        let mut has_run = false;
        for at in 0..out.len() {
            if run_length(&out, at, mark) > 0 {
                has_run = true;
                break;
            }
        }
        if !has_run {
            if !joined_once {
                out = join_texts(out);
                joined_once = true;
            }
            continue;
        }
        let mut trimmed: Vec<Json> = Vec::with_capacity(out.len());
        let mut at = 0;
        while at < out.len() {
            let length = run_length(&out, at, mark);
            if length == 0 {
                trimmed.push(out[at].clone());
                at += 1;
                continue;
            }
            let mut run: Vec<Json> = out[at..at + length].to_vec();
            let first = run[0].clone();
            let before = at.checked_sub(1).map(|i| &out[i]);
            let lead = if plain_text(&first, before) {
                lead_of(text(&first)).to_owned()
            } else {
                String::new()
            };
            if !lead.is_empty() {
                run[0] = with_text(&first, &text(&first)[lead.len()..]);
            }
            let last = run[length - 1].clone();
            // Breaks after the space go with it: the writer moves both past the mark.
            let tail = if plain_text(&last, out.get(at + length)) {
                tail_of(text(&last)).to_owned()
            } else {
                String::new()
            };
            if !tail.is_empty() {
                let kept = &text(&last)[..text(&last).len() - tail.len()];
                run[length - 1] = with_text(&last, kept);
            }
            if !lead.is_empty() {
                trimmed.push(with_text(&without(&first, mark), &lead));
            }
            trimmed.extend(run.into_iter().filter(|item| {
                item.get("type").and_then(Json::as_str) != Some("text")
                    || item.get("text").and_then(Json::as_str) != Some("")
            }));
            if !tail.is_empty() {
                trimmed.push(with_text(&without(&last, mark), &tail));
            }
            at += length;
        }
        out = join_texts(trimmed);
        joined_once = true;
    }
    out
}
