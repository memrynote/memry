//! Parse side of `inline-colors.ts`: mask `<span style="…">` tags into tokens
//! before the markdown parse, then turn the tokens back into styles on the
//! parsed inline runs.

use serde_json::{Map, Value as Json, json};

use super::mask::{MaskedColorSpan, span_open_matches};
use super::{CLOSE_TOKEN, OPEN_PREFIX, cell_inline_content, is_table_content, with_cell_content};
use crate::markdown::shared::block_colors::js_value::{order_keys, prop, spread_all};
use crate::markdown::shared::markdown_code::LegacyReading;

const SPAN_CLOSE: &str = "</span>";

/// Drops `<span style="…">` and `</span>` tags and keeps the text inside them
/// (plain-text previews read the vault markdown directly).
pub fn strip_inline_style_span_tags(markdown: &str) -> String {
    let opens = span_open_matches(markdown);
    let mut tags: Vec<(usize, usize)> = opens.iter().map(|(s, e, _)| (*s, *e)).collect();
    tags.extend(
        markdown
            .match_indices(SPAN_CLOSE)
            .map(|(at, tag)| (at, at + tag.len())),
    );
    tags.sort_unstable();
    let mut out = String::with_capacity(markdown.len());
    let mut last = 0;
    for (start, end) in tags {
        if start < last {
            continue;
        }
        out.push_str(&markdown[last..start]);
        last = end;
    }
    out.push_str(&markdown[last..]);
    out
}

#[derive(Debug)]
pub(super) enum Token<'t> {
    Open(&'t str),
    Close,
}

/// The `/MEMRYICO<word>(\d+):|:MEMRYICC<word>;/g` matches: `(start, end, token)`.
pub(super) fn token_matches(text: &str) -> Vec<(usize, usize, Token<'_>)> {
    let mut found = Vec::new();
    let mut at = 0;
    while at < text.len() {
        let rest = &text[at..];
        if let Some(after) = rest.strip_prefix(OPEN_PREFIX.as_str()) {
            let digits = after.bytes().take_while(u8::is_ascii_digit).count();
            if digits > 0 && after[digits..].starts_with(':') {
                let end = at + OPEN_PREFIX.len() + digits + 1;
                found.push((at, end, Token::Open(&after[..digits])));
                at = end;
                continue;
            }
        } else if rest.starts_with(CLOSE_TOKEN.as_str()) {
            let end = at + CLOSE_TOKEN.len();
            found.push((at, end, Token::Close));
            at = end;
            continue;
        }
        at += rest.chars().next().map_or(1, char::len_utf8);
    }
    found
}

fn span_at<'s>(spans: &'s [MaskedColorSpan], digits: &str) -> Option<&'s MaskedColorSpan> {
    digits
        .parse::<usize>()
        .ok()
        .and_then(|index| spans.get(index))
}

/// `mergeActive`: the item's styles with every active span's styles assigned
/// over them; `None` is `undefined`.
fn merge_active(styles: Option<&Json>, active: &[Map<String, Json>]) -> Option<Json> {
    if active.is_empty() {
        return styles.cloned();
    }
    let mut merged = spread_all(&[styles.unwrap_or(&Json::Null)]);
    for layer in active {
        for (key, value) in layer {
            merged.insert(key.clone(), value.clone());
        }
    }
    order_keys(&mut merged);
    Some(Json::Object(merged))
}

/// `{...item, text, styles}`; an `undefined` styles drops the key.
fn run_with(item: &Json, text: &str, styles: Option<Json>) -> Json {
    let mut next = item.clone();
    if let Some(map) = next.as_object_mut() {
        map.insert("text".to_owned(), json!(text));
        match styles {
            Some(styles) => {
                map.insert("styles".to_owned(), styles);
            }
            None => {
                map.shift_remove("styles");
            }
        }
    }
    next
}

fn restore_tokens_in_text(text: &str, spans: &[MaskedColorSpan]) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for (start, end, token) in token_matches(text) {
        out.push_str(&text[last..start]);
        match token {
            Token::Close => out.push_str(SPAN_CLOSE),
            Token::Open(digits) => match span_at(spans, digits) {
                Some(span) => out.push_str(&span.source),
                None => out.push_str(&text[start..end]),
            },
        }
        last = end;
    }
    out.push_str(&text[last..]);
    out
}

/// `withTokensInPropsRestored`: `node` with its string props spelled as the
/// tags their tokens stand for. A token can land in a code block's language or
/// a comment's source, where no colour applies: the tags are the author's bytes.
fn with_tokens_in_props_restored(node: &Json, spans: &[MaskedColorSpan]) -> Json {
    let mut next = node.clone();
    if let Some(Json::Object(props)) = next.get_mut("props") {
        for value in props.values_mut() {
            if let Json::String(text) = value {
                *text = restore_tokens_in_text(text, spans);
            }
        }
    }
    next
}

fn apply_inline(
    items: &[Json],
    spans: &[MaskedColorSpan],
    active: &mut Vec<Map<String, Json>>,
    legacy: LegacyReading,
) -> Vec<Json> {
    let mut out = Vec::new();
    for item in items {
        if let Some(nested) = prop(item, "content").and_then(Json::as_array) {
            let content = apply_inline(nested, spans, active, legacy);
            let mut next = item.clone();
            if let Some(map) = next.as_object_mut() {
                // A link's address holds no run either.
                if let Some(Json::String(href)) = map.get("href") {
                    let href = restore_tokens_in_text(href, spans);
                    map.insert("href".to_owned(), json!(href));
                }
                map.insert("content".to_owned(), Json::Array(content));
            }
            out.push(next);
            continue;
        }
        let Some(text) = prop(item, "text").and_then(Json::as_str) else {
            out.push(with_tokens_in_props_restored(item, spans));
            continue;
        };
        let styles = prop(item, "styles");
        let mut last = 0;
        for (start, end, token) in token_matches(text) {
            let mut plain = &text[last..start];
            let span = match token {
                Token::Open(digits) => span_at(spans, digits),
                Token::Close => None,
            };
            let closes = span.is_some_and(|span| span.closes);
            // A `\</span>` that closes no run open in this block is the tag as
            // text, and its backslash the escape; where one is open, the
            // backslash is the run's own.
            if closes && active.is_empty() && plain.ends_with('\\') {
                plain = &plain[..plain.len() - 1];
            }
            if !plain.is_empty() {
                out.push(run_with(item, plain, merge_active(styles, active)));
            }
            last = end;
            match (token, span) {
                (Token::Open(_), Some(span)) if span.closes => {
                    if active.is_empty() {
                        out.push(run_with(item, &span.source, merge_active(styles, active)));
                    } else {
                        active.pop();
                    }
                }
                (Token::Open(_), Some(span)) => active.push(span.styles.clone()),
                (Token::Open(_), None) => out.push(run_with(
                    item,
                    &text[start..end],
                    merge_active(styles, active),
                )),
                (Token::Close, _) => {
                    if active.pop().is_none() && !legacy.html {
                        // Its open is in an earlier block, where the colour
                        // ended with the block: the tag is text.
                        out.push(run_with(item, SPAN_CLOSE, merge_active(styles, active)));
                    }
                }
            }
        }
        let tail = &text[last..];
        if !tail.is_empty() {
            out.push(run_with(item, tail, merge_active(styles, active)));
        }
    }
    out
}

fn apply_table(content: &Json, spans: &[MaskedColorSpan], legacy: LegacyReading) -> Json {
    let Some(rows) = prop(content, "rows").and_then(Json::as_array) else {
        return content.clone();
    };
    let rows: Vec<Json> = rows
        .iter()
        .map(|row| {
            let Some(cells) = prop(row, "cells").and_then(Json::as_array) else {
                return row.clone();
            };
            let cells: Vec<Json> = cells
                .iter()
                .map(|cell| match cell_inline_content(cell) {
                    Some(inline) => {
                        let applied = apply_inline(inline, spans, &mut Vec::new(), legacy);
                        with_cell_content(cell, applied)
                    }
                    None => cell.clone(),
                })
                .collect();
            let mut next = row.clone();
            if let Some(map) = next.as_object_mut() {
                map.insert("cells".to_owned(), Json::Array(cells));
            }
            next
        })
        .collect();
    let mut next = content.clone();
    if let Some(map) = next.as_object_mut() {
        map.insert("rows".to_owned(), Json::Array(rows));
    }
    next
}

fn apply_blocks(input: &[Json], spans: &[MaskedColorSpan], legacy: LegacyReading) -> Vec<Json> {
    input
        .iter()
        .map(|block| {
            let mut next = with_tokens_in_props_restored(block, spans);
            let content = prop(block, "content");
            let applied = if prop(block, "type").and_then(Json::as_str) == Some("codeBlock") {
                // Tokens that slipped into code (indented code the fence scan
                // cannot see) are restored verbatim.
                content.and_then(Json::as_array).map(|items| {
                    Json::Array(
                        items
                            .iter()
                            .map(|item| match prop(item, "text").and_then(Json::as_str) {
                                Some(text) => {
                                    let mut run = item.clone();
                                    if let Some(map) = run.as_object_mut() {
                                        map.insert(
                                            "text".to_owned(),
                                            json!(restore_tokens_in_text(text, spans)),
                                        );
                                    }
                                    run
                                }
                                None => item.clone(),
                            })
                            .collect(),
                    )
                })
            } else {
                match content {
                    Some(Json::Array(items)) => Some(Json::Array(apply_inline(
                        items,
                        spans,
                        &mut Vec::new(),
                        legacy,
                    ))),
                    Some(table) if is_table_content(table) => {
                        Some(apply_table(table, spans, legacy))
                    }
                    _ => None,
                }
            };
            if let (Some(applied), Some(map)) = (applied, next.as_object_mut()) {
                map.insert("content".to_owned(), applied);
            }
            if let Some(children) = prop(block, "children").and_then(Json::as_array)
                && !children.is_empty()
                && let Some(map) = next.as_object_mut()
            {
                map.insert(
                    "children".to_owned(),
                    Json::Array(apply_blocks(children, spans, legacy)),
                );
            }
            next
        })
        .collect()
}

/// Turns the tokens [`mask_inline_color_spans`] left in parsed blocks back into
/// styles on the runs between them.
pub fn apply_inline_color_tokens(
    blocks: &[Json],
    spans: &[MaskedColorSpan],
    legacy: LegacyReading,
) -> Vec<Json> {
    if spans.is_empty() {
        return blocks.to_vec();
    }
    apply_blocks(blocks, spans, legacy)
}

#[cfg(test)]
mod tests {
    use super::super::mask::mask_inline_color_spans;
    use super::*;

    #[test]
    fn a_span_masks_and_unmasks() {
        let masked = mask_inline_color_spans(
            r#"a <span style="color:red">b</span> c"#,
            LegacyReading::default(),
        );
        assert_eq!(
            masked.text,
            format!("a {}0:b{} c", *OPEN_PREFIX, *CLOSE_TOKEN)
        );
        let blocks = vec![json!({"type": "paragraph", "content": [
            {"type": "text", "text": masked.text, "styles": {}}
        ]})];
        let applied = apply_inline_color_tokens(&blocks, &masked.spans, LegacyReading::default());
        assert_eq!(
            applied[0]["content"][1],
            json!({"type": "text", "text": "b", "styles": {"textColor": "red"}})
        );
    }

    #[test]
    fn inline_code_keeps_its_spans() {
        let masked = mask_inline_color_spans(
            "`<span style=\"color:red\">` x</span>",
            LegacyReading::default(),
        );
        assert!(masked.spans.is_empty());
    }
}
