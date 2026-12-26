//! `serializeBlocks` of `blocknote-converter.ts`: the one funnel every
//! blocks-to-markdown serialization goes through, so list markers, list
//! tightness and soft breaks stay byte-friendly against vault files.

use serde_json::Value as Json;

use super::{BlockSerializer, ConvertError};
use crate::markdown::bn::export::export_blocks_to_markdown;
use crate::markdown::schema::callout_types::CalloutTypes;
use crate::markdown::schema::html_comment::write_html_comment_tokens_owned;
use crate::markdown::shared::code_fence_language::{
    hide_backtick_languages, spell_backtick_languages,
};
use crate::markdown::shared::empty_lines::normalize_serialized_markdown;
use crate::markdown::shared::inline_colors::{
    extract_inline_color_runs_owned, restore_inline_color_tokens,
};
use crate::markdown::shared::plain_checkbox::with_plain_checkbox_markers;

// Transient serializer annotation, never part of the block or CRDT contract.
pub(crate) const PROJECTED_TABLE_HEADER: &str = "data-memry-projected-table-header";

/// Not the vault write path: it serializes one flat run of blocks. The walk that
/// owns toggles, structured quotes, callouts with children, columns, task
/// blocks, nesting markers and blank-line gaps (`blocksToMarkdownPreserving`)
/// lands in stage 6 and calls this per content group; nothing outside the
/// `markdown` feature reaches it until then.
///
/// `serializeBlocks`: plain-checkbox markers, inline colour tokens, HTML
/// comment and emphasis tokens, BlockNote's `blocksToMarkdownLossy`,
/// `normalizeSerializedMarkdown`, then the colour tokens back as spans.
pub fn serialize_blocks(
    blocks: &[Json],
    callout_types: &CalloutTypes,
) -> Result<String, ConvertError> {
    serialize_blocks_owned(blocks.to_vec(), callout_types)
}

pub(super) fn serialize_blocks_owned(
    mut marked: Vec<Json>,
    callout_types: &CalloutTypes,
) -> Result<String, ConvertError> {
    let languages = hide_backtick_languages(&mut marked);
    with_plain_checkbox_markers(&mut marked);
    let (wrapped, replacements) = extract_inline_color_runs_owned(marked);
    let markdown =
        write_html_comment_tokens_owned(wrapped, callout_types, export_blocks_to_markdown)?;
    Ok(restore_inline_color_tokens(
        &spell_backtick_languages(&normalize_serialized_markdown(&markdown), &languages),
        &replacements,
    ))
}

/// The [`BlockSerializer`] the callout and quote claim proofs run through.
pub struct BlockNoteSerializer;

impl BlockSerializer for BlockNoteSerializer {
    fn serialize_blocks(
        &self,
        blocks: &[Json],
        callout_types: &CalloutTypes,
    ) -> Result<String, ConvertError> {
        serialize_blocks(blocks, callout_types)
    }
}
