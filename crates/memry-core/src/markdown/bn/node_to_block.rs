//! BlockNote `nodeToBlock` (`api/nodeConversions/nodeToBlock.ts`) from a
//! ProseMirror node to a block as JSON, for the memry schema.
//!
//! Blocks are built as [`Json`] and canonicalised by [`canonical_blocks`]:
//! `id` dropped, object keys sorted, `null` object entries omitted. Block
//! ids are never part of a comparison (they are random in the TypeScript).

use std::collections::HashSet;

use serde_json::{Map, Value as Json, json};

use super::dom_parser::ParseError;
use crate::markdown::convert::serialize::PROJECTED_TABLE_HEADER;
use crate::markdown::pm::model::any_to_json;
use crate::markdown::pm::{Mark, Node, Schema};

const INLINE_CONTENT_TYPES: &[&str] = &[
    "inlineImage",
    "inlineCheckbox",
    "wikiLink",
    "linkMention",
    "hashTag",
    "dateMention",
    "htmlComment",
];

/// The style a mark writes, as BlockNote's `styleSchema` declares it.
fn style_of(schema: &Schema, mark: &Mark) -> Result<Option<(String, Json)>, ParseError> {
    let name = schema.mark_ty(mark.ty).name;
    match name {
        "bold" | "italic" | "underline" | "strike" | "code" => {
            Ok(Some((name.to_owned(), Json::Bool(true))))
        }
        "textColor" | "backgroundColor" => {
            let value = mark
                .attrs
                .iter()
                .find(|(k, _)| k == "stringValue")
                .and_then(|(_, v)| any_to_json(v))
                .unwrap_or(Json::Null);
            Ok(Some((name.to_owned(), value)))
        }
        "link" => Ok(None),
        _ => Err(ParseError::Js("style not found in styleSchema")),
    }
}

fn attr_json(node: &Node, name: &str) -> Json {
    node.attrs
        .iter()
        .find(|(k, _)| k == name)
        .and_then(|(_, v)| any_to_json(v))
        .unwrap_or(Json::Null)
}

fn text_item(text: &str, styles: Map<String, Json>) -> Json {
    let mut map = Map::with_capacity(3);
    map.insert("type".into(), Json::String("text".into()));
    map.insert("text".into(), Json::String(text.to_owned()));
    map.insert("styles".into(), Json::Object(styles));
    Json::Object(map)
}

fn link_item(href: Json, text: &str, styles: Map<String, Json>) -> Json {
    let mut map = Map::with_capacity(3);
    map.insert("type".into(), Json::String("link".into()));
    map.insert("href".into(), href);
    map.insert("content".into(), Json::Array(vec![text_item(text, styles)]));
    Json::Object(map)
}

fn append_text(item: &mut Json, extra: &str, in_link: bool) {
    let target = if in_link {
        item.get_mut("content")
            .and_then(Json::as_array_mut)
            .and_then(|c| c.last_mut())
    } else {
        Some(item)
    };
    if let Some(Json::Object(map)) = target
        && let Some(Json::String(text)) = map.get_mut("text")
    {
        text.push_str(extra);
    }
}

fn is_text_item(item: &Json) -> bool {
    item.get("type").and_then(Json::as_str) == Some("text")
}

fn is_link_item(item: &Json) -> bool {
    item.get("type").and_then(Json::as_str) == Some("link")
}

fn last_styles_ref(item: &Json) -> Option<&Map<String, Json>> {
    if is_link_item(item) {
        item.get("content")
            .and_then(Json::as_array)
            .and_then(|c| c.last())
            .and_then(|last| last.get("styles"))
            .and_then(Json::as_object)
    } else {
        item.get("styles").and_then(Json::as_object)
    }
}

/// `contentNodeToInlineContent`.
pub fn inline_content(schema: &Schema, content_node: &Node) -> Result<Vec<Json>, ParseError> {
    let raw = content_node.children();
    let mut content: Vec<Json> = Vec::with_capacity(raw.len());
    let mut current: Option<Json> = None;
    for node in raw {
        let name = schema.node_ty(node.ty).name;
        if name == "hardBreak" {
            match &mut current {
                Some(item) => append_text(item, "\n", is_link_item(item)),
                None => current = Some(text_item("\n", Map::new())),
            }
            continue;
        }
        if name != "link" && name != "text" {
            if !INLINE_CONTENT_TYPES.contains(&name) {
                continue;
            }
            if let Some(item) = current.take() {
                content.push(item);
            }
            let props: Map<String, Json> = node
                .attrs
                .iter()
                .filter_map(|(k, v)| any_to_json(v).map(|j| (k.clone(), j)))
                .collect();
            let mut obj = Map::with_capacity(2);
            obj.insert("type".into(), Json::String(name.to_owned()));
            obj.insert("props".into(), Json::Object(props));
            content.push(Json::Object(obj));
            continue;
        }
        let mut styles = Map::with_capacity(node.marks.len());
        let mut link: Option<Json> = None;
        for mark in &node.marks {
            if schema.mark_ty(mark.ty).name == "link" {
                link = Some(
                    mark.attrs
                        .iter()
                        .find(|(k, _)| k == "href")
                        .and_then(|(_, v)| any_to_json(v))
                        .unwrap_or(Json::Null),
                );
            } else if let Some((k, v)) = style_of(schema, mark)? {
                styles.insert(k, v);
            }
        }
        let text_owned;
        let text: &str = match node.text.as_deref() {
            Some(s) => s,
            None => {
                text_owned = node.text_content();
                &text_owned
            }
        };
        current = Some(match current.take() {
            None => match link {
                None => text_item(text, styles),
                Some(href) => link_item(href, text, styles),
            },
            Some(mut item) if is_text_item(&item) => match link {
                None if item.get("styles").and_then(Json::as_object) == Some(&styles) => {
                    append_text(&mut item, text, false);
                    item
                }
                None => {
                    content.push(item);
                    text_item(text, styles)
                }
                Some(href) => {
                    content.push(item);
                    link_item(href, text, styles)
                }
            },
            Some(mut item) => match link {
                Some(href) if item.get("href") == Some(&href) => {
                    if last_styles_ref(&item) == Some(&styles) {
                        append_text(&mut item, text, true);
                    } else if let Some(c) = item.get_mut("content").and_then(Json::as_array_mut) {
                        c.push(text_item(text, styles));
                    }
                    item
                }
                Some(href) => {
                    content.push(item);
                    link_item(href, text, styles)
                }
                None => {
                    content.push(item);
                    text_item(text, styles)
                }
            },
        });
    }
    if let Some(item) = current {
        content.push(item);
    }
    Ok(content)
}

/// `contentNodeToTableContent`.
fn table_content(schema: &Schema, content_node: &Node) -> Result<Json, ParseError> {
    let mut column_widths: Vec<Json> = Vec::new();
    let mut rows: Vec<Json> = Vec::new();
    // `headerMatrix[rowIndex]` is a hole for a row without cells.
    let mut header_matrix: Vec<Option<Vec<bool>>> = Vec::new();
    for (row_index, row) in content_node.children().iter().enumerate() {
        if row_index == 0 {
            for cell in row.children() {
                match attr_json(cell, "colwidth") {
                    Json::Array(widths) => column_widths.extend(widths),
                    _ => {
                        let span = attr_json(cell, "colspan").as_f64().unwrap_or(1.0);
                        // `Array(span)` throws a RangeError on a negative or fractional length.
                        if span < 0.0 || span.fract() != 0.0 {
                            return Err(ParseError::Js("invalid array length"));
                        }
                        if span > crate::markdown::limits::MAX_TABLE_SPAN as f64 {
                            return Err(ParseError::Js("table cell span is too large"));
                        }
                        column_widths.extend((0..span.max(0.0) as usize).map(|_| Json::Null));
                    }
                }
            }
        }
        let mut cells = Vec::new();
        let mut headers: Vec<bool> = Vec::new();
        for cell in row.children() {
            headers.push(schema.node_ty(cell.ty).name == "tableHeader");
            let mut merged: Vec<Json> = Vec::new();
            for child in cell.children() {
                let part = inline_content(schema, child)?;
                if merged.is_empty() {
                    merged = part;
                    continue;
                }
                let mut part = part.into_iter();
                match part.next() {
                    Some(first)
                        if is_text_item(&first)
                            && merged.last().is_some_and(is_text_item)
                            && merged.last().and_then(|l| l.get("styles"))
                                == first.get("styles") =>
                    {
                        if let Some(last) = merged.last_mut() {
                            append_text(last, "\n", false);
                            append_text(last, first["text"].as_str().unwrap_or(""), false);
                        }
                        merged.extend(part);
                    }
                    Some(first) => {
                        merged.push(first);
                        merged.extend(part);
                    }
                    None => {}
                }
            }
            let props: Map<String, Json> = [
                "colspan",
                "rowspan",
                "backgroundColor",
                "textColor",
                "textAlignment",
            ]
            .iter()
            .map(|k| ((*k).to_owned(), attr_json(cell, k)))
            .collect();
            cells.push(json!({"type": "tableCell", "content": merged, "props": props}));
        }
        if row.children().is_empty() {
            header_matrix.push(None);
        } else {
            header_matrix.push(Some(headers));
        }
        rows.push(json!({"cells": cells}));
    }
    let mut out = Map::new();
    out.insert("type".into(), json!("tableContent"));
    out.insert("columnWidths".into(), Json::Array(column_widths));
    let header_rows = header_matrix
        .iter()
        .filter(|r| r.as_ref().is_some_and(|r| r.iter().all(|h| *h)))
        .count();
    if header_rows > 0 {
        out.insert("headerRows".into(), json!(header_rows));
    }
    let first_len = header_matrix
        .first()
        .and_then(|r| r.as_ref())
        .map_or(0, Vec::len);
    let header_cols = (0..first_len)
        .filter(|i| {
            header_matrix
                .iter()
                .flatten()
                .all(|row| row.get(*i).copied().unwrap_or(false))
        })
        .count();
    if header_cols > 0 {
        out.insert("headerCols".into(), json!(header_cols));
    }
    out.insert("rows".into(), Json::Array(rows));
    Ok(Json::Object(out))
}

/// How the node's block holds its content (`blockConfig.content`).
fn content_kind(schema: &Schema, content_node: &Node) -> &'static str {
    match schema.node_ty(content_node.ty).spec.content {
        "inline*" => "inline",
        "text*" => "plain",
        "tableRow+" => "table",
        _ => "none",
    }
}

/// `nodeToBlock(node, doc)`: `node` is a `bnBlock` (a `blockContainer`, `column` or `columnList`).
pub fn node_to_block(schema: &Schema, node: &Node) -> Result<Json, ParseError> {
    node_to_block_with_projected_tables(schema, node, &HashSet::new())
}

pub(crate) fn node_to_block_with_projected_tables(
    schema: &Schema,
    node: &Node,
    projected: &HashSet<String>,
) -> Result<Json, ParseError> {
    let ty = schema.node_ty(node.ty);
    if !ty.is_in_group("bnBlock") {
        return Err(ParseError::Js("node should be a bnBlock"));
    }
    let (content_node, child_container): (Option<&Node>, Option<&Node>) =
        if ty.name == "blockContainer" {
            let mut content = None;
            let mut group = None;
            for child in node.children() {
                let child_ty = schema.node_ty(child.ty);
                if child_ty.spec.group == "blockContent" {
                    content = Some(child);
                } else if child_ty.name == "blockGroup" {
                    group = Some(child);
                }
            }
            let content = content.ok_or(ParseError::Js("blockContainer without blockContent"))?;
            (Some(content), group)
        } else {
            if !ty.is_in_group("childContainer") {
                return Err(ParseError::Js("bnBlock is not a childContainer"));
            }
            (None, Some(node))
        };
    let block_type = schema.node_ty(content_node.map_or(node.ty, |c| c.ty)).name;
    let mut props = Map::new();
    for source in [Some(node), content_node].into_iter().flatten() {
        for (name, value) in &source.attrs {
            if name == "id" {
                continue;
            }
            if let Some(json) = prop_json(value) {
                props.insert(name.clone(), json);
            }
        }
    }
    let mut children = Vec::new();
    if let Some(container) = child_container {
        children.reserve(container.children().len());
        for child in container.children() {
            children.push(node_to_block_with_projected_tables(
                schema, child, projected,
            )?);
        }
    }
    let content = match content_node {
        None => Json::Null,
        Some(c) => match content_kind(schema, c) {
            "inline" => Json::Array(inline_content(schema, c)?),
            "table" => table_content(schema, c)?,
            "plain" => {
                let text = c.text_content();
                if text.is_empty() {
                    Json::Array(Vec::new())
                } else {
                    Json::Array(vec![text_item(&text, Map::new())])
                }
            }
            _ => Json::Null,
        },
    };
    let mut block_map = Map::with_capacity(4);
    block_map.insert("type".into(), Json::String(block_type.to_owned()));
    block_map.insert("props".into(), Json::Object(props));
    block_map.insert("content".into(), content);
    block_map.insert("children".into(), Json::Array(children));
    if !projected.is_empty()
        && block_type == "table"
        && node.attrs.iter().any(|(name, value)| {
            name == "id" && matches!(value, yrs::Any::String(id) if projected.contains(id.as_ref()))
        })
    {
        block_map.insert(PROJECTED_TABLE_HEADER.into(), Json::Bool(true));
    }
    Ok(Json::Object(block_map))
}

/// A prop value. `NaN` is not dropped like `null` (the TypeScript drops `null`
/// before `JSON.stringify` turns `NaN` into `null`), so it travels as a marker
/// that [`canon`] turns into `null` last.
const NAN_MARKER: &str = "\u{0}NaN";

fn prop_json(value: &yrs::Any) -> Option<Json> {
    match value {
        yrs::Any::Number(n) if n.is_nan() => Some(Json::String(NAN_MARKER.into())),
        other => any_to_json(other),
    }
}

fn canon(value: &Json) -> Json {
    match canon_inner(value) {
        Json::String(s) if s == NAN_MARKER => Json::Null,
        other => other,
    }
}

fn canon_inner(value: &Json) -> Json {
    match value {
        Json::Array(items) => Json::Array(items.iter().map(canon).collect()),
        Json::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let mut out = Map::new();
            for key in keys {
                if !map[key].is_null() {
                    out.insert(key.clone(), canon(&map[key]));
                }
            }
            Json::Object(out)
        }
        other => other.clone(),
    }
}

/// The vectors' block JSON: `{type, props, content, children}` per block, ids dropped.
pub fn canonical_blocks(blocks: &[Json]) -> Json {
    Json::Array(
        blocks
            .iter()
            .map(|b| {
                json!({
                    "type": b["type"],
                    "props": canon(&b["props"]),
                    "content": canon(&b["content"]),
                    "children": canonical_blocks(b["children"].as_array().map_or(&[], Vec::as_slice)),
                })
            })
            .collect(),
    )
}
