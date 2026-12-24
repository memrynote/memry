//! Port of `packages/editor-schema/src/inline/inline-token-promote.ts`: an
//! inline token kind's text turned back into its node, for every kind that
//! reaches a document as text (`((mention:…))` and `((date:…))`). The seed
//! promotes them once, in the doc every device receives, so no two devices
//! promote the same text on their own replicas (#3871).

use serde_json::{Map, Value as Json, json};

use crate::crdt::markdown_seed::wiki_links;
use crate::markdown::shared::link_card_marker::wiki_link_mark_props;

pub enum Promoter {
    WikiLink,
    Mention {
        marker: &'static str,
        nodes: fn(&str) -> Vec<(usize, usize, Json)>,
    },
}

fn styled_text(text: &str, styles: Option<&Json>) -> Json {
    match styles {
        Some(styles) => json!({"type": "text", "text": text, "styles": styles}),
        None => Json::String(text.to_owned()),
    }
}

/// `hasActiveStyle`: a token node carries no styles, so a token in a
/// run with code, emphasis, strikethrough, underline or a colour stays text;
/// as a chip it would lose the delimiters around it on write-back.
fn has_active_style(styles: &Json) -> bool {
    styles.as_object().is_some_and(|styles| {
        styles.values().any(|value| match value {
            Json::Bool(active) => *active,
            Json::String(colour) => colour != "default",
            _ => false,
        })
    })
}

/// `splitTextWithTokens`: `None` when nothing was promoted.
fn split_text(promoter: &Promoter, text: &str, styles: Option<&Json>) -> Option<Vec<Json>> {
    let nodes = match promoter {
        Promoter::Mention { marker, nodes } => {
            if !text.contains(marker) || styles.is_some_and(has_active_style) {
                return None;
            }
            nodes(text)
        }
        Promoter::WikiLink => {
            if !text.contains("[[") {
                return None;
            }
            let marks = styles.map(wiki_link_mark_props).unwrap_or_default();
            wiki_links::matches(text, !marks.is_empty())
                .map(|(start, end, target, alias)| {
                    let mut props = marks.clone();
                    props.insert("target".into(), json!(target));
                    props.insert("alias".into(), json!(alias));
                    (start, end, json!({"type": "wikiLink", "props": props}))
                })
                .collect()
        }
    };
    let mut segments = Vec::new();
    let mut last = 0;
    for (start, end, node) in nodes {
        if start > last {
            segments.push(styled_text(&text[last..start], styles));
        }
        segments.push(node);
        last = end;
    }
    if segments.is_empty() {
        return None;
    }
    if last < text.len() {
        segments.push(styled_text(&text[last..], styles));
    }
    Some(segments)
}

/// `normalizeInlineContent`: `None` when nothing was promoted.
fn normalize_inline(promoter: &Promoter, content: &Json) -> Option<Json> {
    if let Json::String(text) = content {
        return split_text(promoter, text, None).map(Json::Array);
    }
    let items = content.as_array()?;
    let mut changed = false;
    let mut next = Vec::with_capacity(items.len());
    for item in items {
        let split = match item {
            Json::String(text) => split_text(promoter, text, None),
            Json::Object(node) if node.get("type").and_then(Json::as_str) == Some("text") => {
                let text = node.get("text").and_then(Json::as_str).unwrap_or("");
                let empty = Json::Object(Map::new());
                split_text(promoter, text, Some(node.get("styles").unwrap_or(&empty)))
            }
            _ => None,
        };
        match split {
            Some(segments) => {
                changed = true;
                next.extend(segments);
            }
            None => next.push(item.clone()),
        }
    }
    changed.then_some(Json::Array(next))
}

/// `normalizeTableContent`: rewrites the rows in place.
fn normalize_table(promoter: &Promoter, table: &mut Json) {
    let Some(rows) = table.get_mut("rows").and_then(Json::as_array_mut) else {
        return;
    };
    for row in rows {
        let Some(cells) = row.get_mut("cells").and_then(Json::as_array_mut) else {
            continue;
        };
        for cell in cells {
            if cell.is_array() {
                if let Some(content) = normalize_inline(promoter, cell) {
                    *cell = content;
                }
            } else if cell.get("type").and_then(Json::as_str) == Some("tableCell") {
                let empty = Json::String(String::new());
                let current = cell.get("content").unwrap_or(&empty);
                if let Some(content) = normalize_inline(promoter, current) {
                    cell["content"] = content;
                }
            }
        }
    }
}

/// `promoteInlineTokens(promoter, blocks)`, in place.
pub fn promote_inline_tokens(promoter: &Promoter, blocks: &mut [Json]) {
    for block in blocks {
        // A code block's own text is literal; blocks nested under it are not code.
        let is_code = matches!(
            block.get("type").and_then(Json::as_str),
            Some("codeBlock" | "diagram")
        );
        if !is_code && let Some(content) = block.get_mut("content") {
            if content.is_string() || content.is_array() {
                if let Some(next) = normalize_inline(promoter, content) {
                    *content = next;
                }
            } else if content.get("type").and_then(Json::as_str) == Some("tableContent") {
                normalize_table(promoter, content);
            }
        }
        if let Some(children) = block.get_mut("children").and_then(Json::as_array_mut) {
            promote_inline_tokens(promoter, children);
        }
    }
}
