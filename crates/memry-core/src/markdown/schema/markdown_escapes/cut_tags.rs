//! `unmarkCutTags` of `inline/markdown-escapes.ts`: the marks taken off the
//! characters of each tag a mark boundary cuts through.
//!
//! The reader hides a whole tag and keeps what is inside it as text, so the
//! delimiters the writer would put inside one (`<x a="**\***">`) became
//! characters of the tag. What is outside the tag keeps its marks, and the
//! pieces left side by side with the same marks are one run again, so each tag
//! is whole in a run.

use serde_json::{Map, Value as Json};

use super::{is_text_item, link_content, text_str};
use crate::crdt::markdown_seed::raw_html::spelled_tags;

/// `sameStyles`.
fn same_styles(a: &Json, b: &Json) -> bool {
    let empty = Json::Object(Map::new());
    a.get("styles").unwrap_or(&empty) == b.get("styles").unwrap_or(&empty)
}

/// `unmarkGroup`: the runs of `group`, side by side, with each cut tag's marks off.
fn unmark_group(group: Vec<Json>) -> Vec<Json> {
    let mut starts = Vec::with_capacity(group.len());
    let mut plain = String::new();
    let mut owner = Vec::new();
    for (index, item) in group.iter().enumerate() {
        starts.push(owner.len());
        let text = text_str(item).unwrap_or("");
        plain.push_str(text);
        owner.extend(text.chars().map(|_| index));
    }
    if !plain.contains('<') {
        return group;
    }
    let mut stripped = vec![false; owner.len()];
    let mut cut = false;
    for span in spelled_tags(&plain) {
        if span.end - span.start > 1 && owner[span.start] != owner[span.end - 1] {
            stripped[span.start..span.end].fill(true);
            cut = true;
        }
    }
    if !cut {
        return group;
    }
    let mut out: Vec<Json> = Vec::new();
    for (index, item) in group.iter().enumerate() {
        let text: Vec<char> = text_str(item).unwrap_or("").chars().collect();
        let mut from = 0;
        while from < text.len() {
            let unmarked = stripped[starts[index] + from];
            let mut to = from + 1;
            while to < text.len() && stripped[starts[index] + to] == unmarked {
                to += 1;
            }
            let mut piece = item.clone();
            piece["text"] = Json::String(text[from..to].iter().collect());
            if unmarked {
                piece["styles"] = Json::Object(Map::new());
            }
            match out.last_mut() {
                Some(last) if same_styles(last, &piece) => {
                    let joined = format!(
                        "{}{}",
                        text_str(last).unwrap_or(""),
                        piece["text"].as_str().unwrap_or("")
                    );
                    last["text"] = Json::String(joined);
                }
                _ => out.push(piece),
            }
            from = to;
        }
    }
    out
}

fn has_less_than(items: &[Json]) -> bool {
    items.iter().any(|item| {
        if is_text_item(item) {
            text_str(item).is_some_and(|t| t.contains('<'))
        } else if let Some(content) = link_content(item) {
            has_less_than(content)
        } else {
            false
        }
    })
}

/// `unmarkCutTags`: `items` with the marks off the characters of each tag a
/// mark boundary cuts through, in runs of text side by side. A link, a node or
/// an empty run ends a group.
pub(super) fn unmark_cut_tags(items: Vec<Json>) -> Vec<Json> {
    if !has_less_than(&items) {
        return items;
    }
    let mut out = Vec::with_capacity(items.len());
    let mut group = Vec::new();
    for item in items {
        if is_text_item(&item) && text_str(&item) != Some("") {
            group.push(item);
            continue;
        }
        out.extend(unmark_group(std::mem::take(&mut group)));
        match link_content(&item) {
            Some(content) => {
                let mut link = item.clone();
                link["content"] = Json::Array(unmark_cut_tags(content.clone()));
                out.push(link);
            }
            None => out.push(item),
        }
    }
    out.extend(unmark_group(group));
    out
}
