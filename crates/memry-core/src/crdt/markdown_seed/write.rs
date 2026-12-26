//! Seed blocks to the `prosemirror` fragment, in the shape y-prosemirror
//! writes for them: `blockGroup > blockContainer(id) > block [> blockGroup]`,
//! each block with its declared props ([`crate::crdt::node_shapes`]), text as
//! `XmlText` runs with one attribute per mark and a `hardBreak` element
//! between runs.

use std::collections::HashMap;

use yrs::types::Delta;
use yrs::types::xml::XmlFragmentRef;
use yrs::{
    Any, Text as _, TransactionMut, Xml as _, XmlElementPrelim, XmlElementRef, XmlFragment as _,
    XmlTextPrelim,
};

use crate::crdt::node_shapes::{self, PropValue};

use super::{FileProps, SeedBlock, SeedInline, SeedKind, SeedMarks, SeedRow};

struct BlockIds {
    id: String,
    children: Vec<BlockIds>,
}

fn mint_tree(blocks: &[SeedBlock], mint: &mut dyn FnMut() -> String) -> Vec<BlockIds> {
    blocks
        .iter()
        .map(|block| BlockIds {
            id: mint(),
            children: mint_tree(&block.children, mint),
        })
        .collect()
}

/// Writes `blocks` into an empty fragment: one top-level `blockGroup`, empty
/// when there are no blocks, as BlockNote writes an empty document.
pub(super) fn write_blocks(
    txn: &mut TransactionMut,
    fragment: &XmlFragmentRef,
    blocks: &[SeedBlock],
    mint: &mut dyn FnMut() -> String,
) {
    let group = fragment.push_front(txn, XmlElementPrelim::empty("blockGroup"));
    let ids = mint_tree(blocks, mint);
    write_group_at(txn, &group, 0, blocks, &ids);
}

pub(super) fn write_group(
    txn: &mut TransactionMut,
    group: &XmlElementRef,
    blocks: &[SeedBlock],
    mint: &mut dyn FnMut() -> String,
) {
    let index = group.len(txn);
    let ids = mint_tree(blocks, mint);
    write_group_at(txn, group, index, blocks, &ids);
}

/// Writes `blocks` into `group` from `index` on, each top-level container
/// under its id in `ids`; nested blocks take ids from `mint`.
pub(super) fn insert_group(
    txn: &mut TransactionMut,
    group: &XmlElementRef,
    index: u32,
    blocks: &[SeedBlock],
    ids: &[String],
    mint: &mut dyn FnMut() -> String,
) {
    let tree: Vec<BlockIds> = blocks
        .iter()
        .zip(ids)
        .map(|(block, id)| BlockIds {
            id: id.clone(),
            children: mint_tree(&block.children, mint),
        })
        .collect();
    write_group_at(txn, group, index, blocks, &tree);
}

/// Inserts `blocks` at fixed `index` in reverse order.
///
/// `yrs::Branch` has no tail pointer, so inserting at `index + offset` walks
/// the sibling list in `O(N^2)`. Inserting at fixed `index` in reverse is
/// `O(1)` per block for every empty group (`index == 0`) and eliminates the
/// `O(N^2)` growth when splicing into a non-empty group.
fn write_group_at(
    txn: &mut TransactionMut,
    group: &XmlElementRef,
    index: u32,
    blocks: &[SeedBlock],
    ids: &[BlockIds],
) {
    for (block, block_ids) in blocks.iter().zip(ids).rev() {
        let container = group.insert(txn, index, XmlElementPrelim::empty("blockContainer"));
        write_container(txn, &container, block_ids, block);
    }
}

fn write_container(
    txn: &mut TransactionMut,
    container: &XmlElementRef,
    ids: &BlockIds,
    block: &SeedBlock,
) {
    container.insert_attribute(txn, "id", ids.id.as_str());
    if !block.children.is_empty() {
        let children = container.push_front(txn, XmlElementPrelim::empty("blockGroup"));
        write_group_at(txn, &children, 0, &block.children, &ids.children);
    }
    write_block(txn, container, block);
}

fn kind_name(kind: &SeedKind) -> &'static str {
    match kind {
        SeedKind::Paragraph => "paragraph",
        SeedKind::Heading { .. } => "heading",
        SeedKind::BulletListItem => "bulletListItem",
        SeedKind::NumberedListItem { .. } => "numberedListItem",
        SeedKind::CheckListItem { .. } => "checkListItem",
        SeedKind::Quote => "quote",
        SeedKind::CodeBlock { .. } => "codeBlock",
        SeedKind::Diagram => "diagram",
        SeedKind::Toggle { .. } => "toggleListItem",
        SeedKind::Divider => "divider",
        SeedKind::Callout { .. } => "callout",
        SeedKind::Math { .. } => "mathBlock",
        SeedKind::Image { .. } => "image",
        SeedKind::Video { .. } => "video",
        SeedKind::YoutubeEmbed { .. } => "youtubeEmbed",
        SeedKind::Bookmark { .. } => "bookmark",
        SeedKind::Whiteboard { .. } => "whiteboard",
        SeedKind::File(_) => "file",
        SeedKind::Table { .. } => "table",
    }
}

/// The value one declared prop takes on this block.
fn prop_value(kind: &SeedKind, name: &str, default: &PropValue) -> Any {
    match (kind, name) {
        (SeedKind::Heading { level }, "level") => Any::Number(f64::from(*level)),
        (SeedKind::CheckListItem { checked }, "checked") => Any::Bool(*checked),
        (SeedKind::NumberedListItem { start: Some(start) }, "start") => {
            Any::Number(f64::from(*start))
        }
        (SeedKind::CodeBlock { language }, "language") => text(language),
        (
            SeedKind::Image { url, .. }
            | SeedKind::Video { url, .. }
            | SeedKind::Bookmark { url, .. },
            "url",
        ) => text(url),
        (SeedKind::Image { name, .. } | SeedKind::Video { name, .. }, "name") => text(name),
        (
            SeedKind::Image {
                preview_width: Some(width),
                ..
            },
            "previewWidth",
        ) => Any::Number(f64::from(*width)),
        (SeedKind::Toggle { open }, "open") => Any::Bool(*open),
        (SeedKind::Callout { kind, .. }, "type") => text(kind),
        (SeedKind::Callout { fold, .. }, "fold") => text(fold),
        (SeedKind::Math { latex }, "latex") => text(latex),
        (SeedKind::YoutubeEmbed { video_id, .. }, "videoId") => text(video_id),
        (SeedKind::YoutubeEmbed { video_url, .. }, "videoUrl") => text(video_url),
        (SeedKind::YoutubeEmbed { alt, .. }, "alt") => text(alt),
        (SeedKind::Bookmark { domain, .. }, "domain") => text(domain),
        (SeedKind::Whiteboard { canvas_id }, "canvasId") => text(canvas_id),
        (SeedKind::File(file), _) => file_prop(file, name).unwrap_or_else(|| default.to_any()),
        _ => default.to_any(),
    }
}

fn text(value: &str) -> Any {
    Any::String(value.into())
}

fn file_prop(file: &FileProps, name: &str) -> Option<Any> {
    let number = |value: &serde_json::Number| Any::Number(value.as_f64().unwrap_or(0.0));
    Some(match name {
        "url" => text(&file.url),
        "name" => text(&file.name),
        "size" => number(&file.size),
        "mimeType" => text(&file.mime_type),
        "width" => number(&file.width),
        "height" => number(&file.height),
        "align" => text(&file.align),
        "display" if file.link => text("link"),
        _ => return None,
    })
}

fn write_block(txn: &mut TransactionMut, container: &XmlElementRef, block: &SeedBlock) {
    let name = kind_name(&block.kind);
    let element = container.push_front(txn, XmlElementPrelim::empty(name));
    for prop in node_shapes::defaults_for(name).unwrap_or_default() {
        let value = block
            .style
            .prop(prop.name)
            .map_or_else(|| prop_value(&block.kind, prop.name, &prop.value), text);
        element.insert_attribute(txn, prop.name, value);
    }

    if matches!(block.kind, SeedKind::CodeBlock { .. } | SeedKind::Diagram) {
        // A code block's content is plain: newlines stay characters.
        let code: String = block
            .content
            .iter()
            .filter_map(|piece| match piece {
                SeedInline::Text { text, .. } => Some(text.as_str()),
                SeedInline::HardBreak { .. }
                | SeedInline::InlineImage { .. }
                | SeedInline::HtmlComment { .. }
                | SeedInline::Token(_)
                | SeedInline::WikiLink(_) => None,
            })
            .collect();
        if !code.is_empty() {
            element.push_front(txn, XmlTextPrelim::new(code.as_str()));
        }
        return;
    }
    if let SeedKind::Table {
        rows,
        column_widths,
    } = &block.kind
    {
        write_table(txn, &element, rows, column_widths);
        return;
    }
    write_inline(txn, &element, &block.content);
}

/// `table > tableRow > tableHeader|tableCell(props) > tableParagraph`.
fn write_table(
    txn: &mut TransactionMut,
    table: &XmlElementRef,
    rows: &[SeedRow],
    column_widths: &[Option<serde_json::Number>],
) {
    for row in rows.iter().rev() {
        let row_element = table.push_front(txn, XmlElementPrelim::empty("tableRow"));
        for (column, cell) in row.cells.iter().enumerate().rev() {
            let name = if cell.header {
                "tableHeader"
            } else {
                "tableCell"
            };
            let cell_element = row_element.push_front(txn, XmlElementPrelim::empty(name));
            for prop in node_shapes::cell_defaults() {
                let value = cell
                    .style
                    .prop(prop.name)
                    .map_or_else(|| prop.value.to_any(), text);
                cell_element.insert_attribute(txn, prop.name, value);
            }
            if let Some(width) = column_widths
                .get(column)
                .and_then(Option::as_ref)
                .and_then(serde_json::Number::as_f64)
            {
                cell_element.insert_attribute(
                    txn,
                    "colwidth",
                    Any::Array(vec![Any::Number(width)].into()),
                );
            }
            let paragraph = cell_element.push_front(txn, XmlElementPrelim::empty("tableParagraph"));
            write_inline(txn, &paragraph, &cell.content);
        }
    }
}

/// Inline content: marked `XmlText` runs, a `hardBreak` element between them.
fn write_inline(txn: &mut TransactionMut, element: &XmlElementRef, content: &[SeedInline]) {
    let mut end = content.len();
    while end > 0 {
        match &content[end - 1] {
            SeedInline::Text { .. } => {
                let mut start = end - 1;
                while start > 0 && matches!(content[start - 1], SeedInline::Text { .. }) {
                    start -= 1;
                }
                let mut deltas = Vec::with_capacity(end - start);
                for piece in &content[start..end] {
                    if let SeedInline::Text { text, marks } = piece
                        && !text.is_empty()
                    {
                        let attrs = attributes(marks);
                        let attrs = (!attrs.is_empty()).then(|| Box::new(attrs));
                        deltas.push(Delta::Inserted(Any::from(text.as_str()), attrs));
                    }
                }
                let target = element.push_front(txn, XmlTextPrelim::new(""));
                if !deltas.is_empty() {
                    target.apply_delta(txn, deltas);
                }
                end = start;
            }
            SeedInline::HardBreak { .. } => {
                element.push_front(txn, XmlElementPrelim::empty("hardBreak"));
                end -= 1;
            }
            SeedInline::HtmlComment { source } => {
                let comment = element.push_front(txn, XmlElementPrelim::empty("htmlComment"));
                comment.insert_attribute(txn, "source", text(source));
                end -= 1;
            }
            SeedInline::InlineImage { src, alt, width } => {
                let image = element.push_front(txn, XmlElementPrelim::empty("inlineImage"));
                image.insert_attribute(txn, "alt", text(alt));
                image.insert_attribute(txn, "src", text(src));
                image.insert_attribute(txn, "width", Any::Number(f64::from(*width)));
                end -= 1;
            }
            SeedInline::WikiLink(link) => {
                let node = element.push_front(txn, XmlElementPrelim::empty("wikiLink"));
                link.write_attributes(txn, &node);
                end -= 1;
            }
            SeedInline::Token(token) => {
                let node = element.push_front(txn, XmlElementPrelim::empty(token.tag()));
                token.write_attributes(txn, &node);
                end -= 1;
            }
        }
    }
}

/// y-prosemirror's mark attributes: the mark's `attrs` object, `{}` for a
/// boolean style and `{ href }` for a link.
fn attributes(marks: &SeedMarks) -> yrs::types::Attrs {
    let mut attrs = yrs::types::Attrs::new();
    let empty = || Any::Map(HashMap::<String, Any>::new().into());
    for (on, name) in [
        (marks.bold, "bold"),
        (marks.italic, "italic"),
        (marks.strike, "strike"),
        (marks.code, "code"),
    ] {
        if on {
            attrs.insert(name.into(), empty());
        }
    }
    if let Some(href) = &marks.link {
        let mut link = HashMap::new();
        link.insert("href".to_owned(), Any::String(href.as_str().into()));
        attrs.insert("link".into(), Any::Map(link.into()));
    }
    attrs
}
