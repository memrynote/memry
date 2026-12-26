//! Port of `packages/editor-schema/src/parse-markdown.ts`: markdown to blocks
//! with BlockNote 0.51+'s markdown regressions repaired. Each repair is a mask
//! applied before the parse and undone after it ([`super::parse_repair`]); the
//! masks themselves live in the modules of `shared/` and `schema/` this file
//! composes.

use serde_json::Value as Json;

use crate::markdown::bn::dom_parser::ParseError;
use crate::markdown::bn::html_to_blocks::html_to_blocks_raw;
use crate::markdown::bn::md_to_html::markdown_to_html;
use crate::markdown::schema::blocks::toggle::escape_prefixed_details_markup;
use crate::markdown::schema::cell_code_spans::mask_cell_code_spans;
use crate::markdown::schema::empty_blocks::{
    drop_empty_block_placeholders, mask_empty_block_lines,
};
use crate::markdown::schema::empty_links::mask_empty_links;
use crate::markdown::schema::lift_images::lift_images_out_of_text_blocks;
use crate::markdown::schema::link_code_spans::link_code_as_text;
use crate::markdown::schema::link_destinations::mask_link_destinations;
use crate::markdown::schema::parse_repair::{Masks, repair_blocks, trim_block_emphasis_edges};
use crate::markdown::schema::raw_html::mask_raw_html;
use crate::markdown::schema::table_width::widen_tables;
use crate::markdown::schema::token_masking::mask_inline_tokens;
use crate::markdown::schema::unwritable_links::escape_unwritable_links;
use crate::markdown::shared::empty_lines::{
    escape_wiki_link_pipes_in_table_rows, fence_indented_code_blocks,
};
use crate::markdown::shared::hard_breaks::mask_hard_breaks;
use crate::markdown::shared::html_comments::mask_html_comments;
use crate::markdown::shared::markdown_code::LegacyReading;

/// `/!\[|<img\b/i`.
fn has_image_syntax(text: &str) -> bool {
    if text.contains("![") {
        return true;
    }
    has_tag_start(text, "<img")
}

/// `<tag\b` case-insensitively: the tag name followed by a non-word character.
fn has_tag_start(text: &str, tag: &str) -> bool {
    if !text.contains('<') {
        return false;
    }
    let lower = text.to_ascii_lowercase();
    let mut from = 0;
    while let Some(at) = lower[from..].find(tag) {
        let end = from + at + tag.len();
        match lower[end..].chars().next() {
            Some(c) if c.is_ascii_alphanumeric() || c == '_' => from = end,
            _ => return true,
        }
    }
    false
}

/// `parseMarkdownToBlocksRepaired`. `html_comments: false` parses as builds
/// before #2741 did, dropping every comment, `lossless_blocks: false` as builds
/// before lossless blocks did (a table row split on a code span's pipe and cut
/// to its header's width, a list item's images dropped, an empty list item or
/// heading read as text), and `literal_html: false` as builds before raw HTML
/// stayed text did (the tags the editor has no node for dropped, a comment in
/// a code span made a node), for reading a source the way an older build read
/// it.
pub fn parse_markdown_to_blocks_repaired(
    markdown: &str,
    html_comments: bool,
    lossless_blocks: bool,
    literal_html: bool,
) -> Result<Vec<Json>, ParseError> {
    let legacy = LegacyReading {
        tables: !lossless_blocks,
        html: !literal_html,
    };
    let comments_masked = if html_comments {
        mask_html_comments(markdown, legacy)
    } else {
        markdown.to_string()
    };
    let wiki_escaped =
        fence_indented_code_blocks(&escape_wiki_link_pipes_in_table_rows(&comments_masked));
    // A link with no label travels as a comment's token, and `<details>`
    // markup in a quote stays text, before a break masks its line's end.
    let source = if lossless_blocks {
        let unwritable_escaped = if legacy.html {
            wiki_escaped
        } else {
            escape_unwritable_links(&wiki_escaped)
        };
        escape_prefixed_details_markup(&mask_empty_links(&unwritable_escaped, legacy))
    } else {
        wiki_escaped
    };
    let hard = mask_hard_breaks(&source, legacy);
    let dest = mask_link_destinations(&hard.markdown);
    let tokens = mask_inline_tokens(&dest.markdown);
    // Raw HTML the editor has no node for stays text: after every mask whose
    // region it must not read, so a hidden tag can hold their placeholders,
    // and before the cell mask, which reads the text it leaves.
    let (html_masked, raw_html) = if literal_html {
        mask_raw_html(&tokens.markdown)
    } else {
        (tokens.markdown, Vec::new())
    };
    let cells = mask_cell_code_spans(&html_masked, lossless_blocks, legacy);
    // A row wider than its table's header keeps its extra cells, and an empty
    // list item or heading stays one.
    let masked = if lossless_blocks {
        mask_empty_block_lines(&widen_tables(&cells.markdown))
    } else {
        cells.markdown
    };

    let link_code = masked.contains('`') && (masked.contains(']') || has_tag_start(&masked, "<a"));
    let images = has_image_syntax(&masked);
    // BlockNote parses markdown by way of this same HTML, so the detour changes
    // nothing but the lifted images and the code in link text.
    let parse_html = if link_code || images {
        let html = markdown_to_html(&masked).ok_or(ParseError::TooDeep)?;
        let lifted = if images {
            lift_images_out_of_text_blocks(&html, lossless_blocks).unwrap_or(html)
        } else {
            html
        };
        link_code_as_text(&lifted)
    } else {
        markdown_to_html(&masked).ok_or(ParseError::TooDeep)?
    };
    let mut parsed = html_to_blocks_raw(&parse_html)?;
    let masks = Masks {
        breaks: hard.breaks,
        tokens: tokens.tokens,
        code_chars: cells.chars,
        destinations: dest.destinations,
        html: raw_html,
    };
    repair_blocks(&mut parsed, &masks, literal_html);
    if lossless_blocks {
        drop_empty_block_placeholders(&mut parsed);
        trim_block_emphasis_edges(&mut parsed);
    }
    Ok(parsed)
}
