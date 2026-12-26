//! `inline/html-comment.ts`: `writeHtmlCommentTokens`. Every `htmlComment`
//! node is written as its token while a markdown serialization runs (the
//! exporter does that for it), inside the marks it sat in, and each run of
//! emphasis becomes one span.

use serde_json::{Map, Value as Json};

use super::callout_types::CalloutTypes;
use super::emphasis_runs::{Span, list_link_break_tokens, tokenize_emphasis_runs};
use super::emphasis_spell::restore_emphasis_runs;
use super::markdown_escapes::{escape_markdown_text, escape_markdown_text_owned};
use crate::markdown::convert::ConvertError;
use crate::markdown::shared::block_copy::clone_without;
use crate::markdown::shared::html_comments::encode_html_comment_token;

fn type_of(item: &Json) -> &str {
    item.get("type").and_then(Json::as_str).unwrap_or("")
}

fn text_neighbour(items: &[Json], index: usize, step: isize) -> Option<&Json> {
    let mut at = index as isize + step;
    while at >= 0
        && items
            .get(at as usize)
            .is_some_and(|i| type_of(i) == "htmlComment")
    {
        at += step;
    }
    items
        .get(usize::try_from(at).ok()?)
        .filter(|i| type_of(i) == "text")
}

/// `[^\S\n]`.
fn is_blank(c: char) -> bool {
    c != '\n' && crate::markdown::frontmatter::js::is_js_whitespace(c)
}

/// The marks a comment sat inside (BBF-52): the ones a neighbour holds on a
/// whitespace edge next to the comment. Never `code`.
fn enclosing_marks(left: Option<&Json>, right: Option<&Json>) -> Map<String, Json> {
    let mut marks = Map::new();
    let sides = [
        (
            left,
            left.and_then(text)
                .is_some_and(|t| t.chars().next_back().is_some_and(is_blank)),
        ),
        (
            right,
            right
                .and_then(text)
                .is_some_and(|t| t.chars().next().is_some_and(is_blank)),
        ),
    ];
    for (side, open) in sides {
        if !open {
            continue;
        }
        if let Some(styles) = side.and_then(|s| s.get("styles")).and_then(Json::as_object) {
            for (name, on) in styles {
                if on == &Json::Bool(true) && name != "code" {
                    marks.insert(name.clone(), Json::Bool(true));
                }
            }
        }
    }
    marks
}

fn text(item: &Json) -> Option<&str> {
    item.get("text").and_then(Json::as_str)
}

fn same_styles(a: &Json, b: &Json) -> bool {
    let empty = Map::new();
    let a = a.get("styles").and_then(Json::as_object).unwrap_or(&empty);
    let b = b.get("styles").and_then(Json::as_object).unwrap_or(&empty);
    a.len() == b.len() && a.iter().all(|(k, v)| b.get(k) == Some(v))
}

fn needs_comment_or_merge(items: &[Json]) -> bool {
    let mut prev_text: Option<&Json> = None;
    for item in items {
        if let Some(content) = item.get("content").and_then(Json::as_array) {
            if needs_comment_or_merge(content) {
                return true;
            }
            prev_text = None;
            continue;
        }
        let ty = type_of(item);
        if ty == "htmlComment" {
            return true;
        }
        if ty == "text" {
            if prev_text.is_some_and(|prev| same_styles(prev, item)) {
                return true;
            }
            prev_text = Some(item);
        } else {
            prev_text = None;
        }
    }
    false
}

/// Each comment inside marks as a text run holding them, joined to the
/// neighbours with the same marks.
fn comments_in_marks(items: Vec<Json>) -> Vec<Json> {
    if !needs_comment_or_merge(&items) {
        return items;
    }
    let mut out: Vec<Json> = Vec::with_capacity(items.len());
    for (index, item) in items.iter().enumerate() {
        let mut next = item.clone();
        if let Some(content) = item.get("content").and_then(Json::as_array) {
            next["content"] = Json::Array(comments_in_marks(content.clone()));
        } else if type_of(item) == "htmlComment" {
            let marks = enclosing_marks(
                text_neighbour(&items, index, -1),
                text_neighbour(&items, index, 1),
            );
            if !marks.is_empty() {
                let source = item
                    .get("props")
                    .and_then(|p| p.get("source"))
                    .map_or_else(String::new, |s| {
                        s.as_str().map_or_else(|| s.to_string(), str::to_owned)
                    });
                next = serde_json::json!({
                    "type": "text",
                    "text": encode_html_comment_token(&source),
                    "styles": Json::Object(marks),
                });
            }
        }
        if let Some(last) = out.last_mut()
            && type_of(last) == "text"
            && type_of(&next) == "text"
            && same_styles(last, &next)
        {
            let joined = format!("{}{}", text(last).unwrap_or(""), text(&next).unwrap_or(""));
            last["text"] = Json::String(joined);
        } else {
            out.push(next);
        }
    }
    out
}

/// `angledImageUrl`: an image address with a space, in angle brackets, since
/// the parser ends the address at the space. An empty address with alt text
/// is `<>` too, since the writer drops an image without one.
fn angled_image_url(block: &mut Json) {
    if block.get("type").and_then(Json::as_str) != Some("image") {
        return;
    }
    let Some(props) = block.get_mut("props").and_then(Json::as_object_mut) else {
        return;
    };
    let Some(url) = props.get("url").and_then(Json::as_str) else {
        return;
    };
    let named = props.get("name").is_some_and(|name| match name {
        Json::Null | Json::Bool(false) => false,
        Json::String(s) => !s.is_empty(),
        Json::Number(n) => n.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        _ => true,
    });
    if url
        .chars()
        .any(crate::markdown::frontmatter::js::is_js_whitespace)
        || (url.is_empty() && named)
    {
        let angled = format!("<{url}>");
        props.insert("url".into(), Json::String(angled));
    }
}

struct Inline<'a> {
    marks: Vec<Span>,
    callout_types: &'a CalloutTypes,
}

impl Inline<'_> {
    fn items(
        &mut self,
        items: &[Json],
        block_type: Option<&str>,
    ) -> Result<Vec<Json>, ConvertError> {
        let escaped = escape_markdown_text(items, block_type, self.callout_types)?;
        self.finish_escaped(escaped, block_type)
    }

    fn items_owned(
        &mut self,
        items: Vec<Json>,
        block_type: Option<&str>,
    ) -> Result<Vec<Json>, ConvertError> {
        let escaped = escape_markdown_text_owned(items, block_type, self.callout_types)?;
        self.finish_escaped(escaped, block_type)
    }

    fn finish_escaped(
        &mut self,
        escaped: Vec<Json>,
        block_type: Option<&str>,
    ) -> Result<Vec<Json>, ConvertError> {
        let items = if matches!(
            block_type,
            Some("bulletListItem" | "numberedListItem" | "checkListItem")
        ) {
            list_link_break_tokens(escaped, &mut self.marks)
        } else {
            escaped
        };
        tokenize_emphasis_runs(
            comments_in_marks(items),
            &mut self.marks,
            block_type.is_none(),
        )
    }
}

/// A cell is a bare inline array in the legacy shape and `{ content }` in BlockNote 0.47+.
fn map_cell(cell: &Json, inline: &mut Inline) -> Result<Json, ConvertError> {
    if let Some(items) = cell.as_array() {
        return Ok(Json::Array(inline.items(items, None)?));
    }
    let Some(content) = cell.get("content").and_then(Json::as_array) else {
        return Ok(cell.clone());
    };
    let mut next = cell.clone();
    next["content"] = Json::Array(inline.items(content, None)?);
    Ok(next)
}

fn map_inline(blocks: &[Json], inline: &mut Inline) -> Result<Vec<Json>, ConvertError> {
    blocks
        .iter()
        .map(|block| {
            let mut next = clone_without(block, &["content", "children"]);
            let block_type = block.get("type").and_then(Json::as_str);
            let mut content = None;
            if let Some(items) = block.get("content").and_then(Json::as_array) {
                content = Some(Json::Array(inline.items(items, block_type)?));
            } else if block
                .get("content")
                .and_then(|c| c.get("type"))
                .and_then(Json::as_str)
                == Some("tableContent")
            {
                let table = &block["content"];
                let rows: Vec<Json> = table
                    .get("rows")
                    .and_then(Json::as_array)
                    .into_iter()
                    .flatten()
                    .map(|row| {
                        let mut row = row.clone();
                        let cells = row
                            .get("cells")
                            .and_then(Json::as_array)
                            .into_iter()
                            .flatten()
                            .map(|c| map_cell(c, inline))
                            .collect::<Result<Vec<Json>, _>>()?;
                        row["cells"] = Json::Array(cells);
                        Ok(row)
                    })
                    .collect::<Result<Vec<Json>, ConvertError>>()?;
                let mut table = table.clone();
                table["rows"] = Json::Array(rows);
                content = Some(table);
            }
            let children = match block.get("children").and_then(Json::as_array) {
                Some(children) => Some(Json::Array(map_inline(children, inline)?)),
                None => None,
            };
            if let Some(map) = next.as_object_mut() {
                for (key, mapped) in [("content", content), ("children", children)] {
                    if let Some(original) = block.get(key) {
                        map.insert(key.to_owned(), mapped.unwrap_or_else(|| original.clone()));
                    }
                }
            }
            if block.get("props").is_some() {
                angled_image_url(&mut next);
            }
            Ok(next)
        })
        .collect()
}

fn map_cell_in_place(cell: &mut Json, inline: &mut Inline) -> Result<(), ConvertError> {
    if let Some(items) = cell.as_array_mut() {
        let taken = std::mem::take(items);
        *items = inline.items_owned(taken, None)?;
        return Ok(());
    }
    if let Some(Json::Array(content)) = cell.get_mut("content") {
        let taken = std::mem::take(content);
        *content = inline.items_owned(taken, None)?;
    }
    Ok(())
}

fn map_inline_in_place(blocks: &mut [Json], inline: &mut Inline) -> Result<(), ConvertError> {
    for block in blocks {
        let block_type = block.get("type").and_then(Json::as_str).map(str::to_owned);
        if let Some(Json::Array(items)) = block.get_mut("content") {
            let taken = std::mem::take(items);
            *items = inline.items_owned(taken, block_type.as_deref())?;
        } else if block
            .get("content")
            .and_then(|c| c.get("type"))
            .and_then(Json::as_str)
            == Some("tableContent")
            && let Some(rows) = block
                .get_mut("content")
                .and_then(|c| c.get_mut("rows"))
                .and_then(Json::as_array_mut)
        {
            for row in rows {
                if let Some(cells) = row.get_mut("cells").and_then(Json::as_array_mut) {
                    for cell in cells {
                        map_cell_in_place(cell, inline)?;
                    }
                }
            }
        }
        if let Some(children) = block.get_mut("children").and_then(Json::as_array_mut) {
            map_inline_in_place(children, inline)?;
        }
        if block.get("props").is_some() {
            angled_image_url(block);
        }
    }
    Ok(())
}

/// Serializes `blocks` with every comment written as its token, inside the
/// marks it sat in, each run of emphasis written as one span, and text that
/// would read back as markup escaped (`escapeMarkdownText`).
pub fn write_html_comment_tokens(
    blocks: &[Json],
    callout_types: &CalloutTypes,
    serialize: impl FnOnce(&[Json]) -> Result<String, ConvertError>,
) -> Result<String, ConvertError> {
    let mut inline = Inline {
        marks: Vec::new(),
        callout_types,
    };
    let marked = map_inline(blocks, &mut inline)?;
    let out = serialize(&marked)?;
    Ok(restore_emphasis_runs(&out, &inline.marks))
}

/// Owned variant of [`write_html_comment_tokens`] that rewrites `blocks` in place.
pub fn write_html_comment_tokens_owned(
    mut blocks: Vec<Json>,
    callout_types: &CalloutTypes,
    serialize: impl FnOnce(&[Json]) -> Result<String, ConvertError>,
) -> Result<String, ConvertError> {
    let mut inline = Inline {
        marks: Vec::new(),
        callout_types,
    };
    map_inline_in_place(&mut blocks, &mut inline)?;
    let out = serialize(&blocks)?;
    Ok(restore_emphasis_runs(&out, &inline.marks))
}
