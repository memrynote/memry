//! Port of `packages/editor-schema/src/empty-blocks.ts`: a list item or a
//! heading with nothing on its line, read as that empty block.
//!
//! The writer spells an empty bullet `*`, an empty numbered item `1.`, an
//! empty to-do `- [ ]` and an empty heading `#`, but BlockNote's parser wants
//! text after the marker and reads each as a paragraph of the marker. Each
//! such line gets a placeholder word for the parser to hold, and the repair
//! takes it back out.

use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value as Json;

use crate::markdown::frontmatter::js::{is_js_whitespace, js_trim};
use crate::markdown::shared::html_comments::random_process_word;
use crate::markdown::shared::markdown_fences::FenceTracker;

// Per process, so note text does not hold the placeholder.
static PLACEHOLDER: LazyLock<String> =
    LazyLock::new(|| format!("MEMRYEMB{}", random_process_word()));

fn compile(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a static pattern")
}

// Flush left: BlockNote reads an indented `#` as paragraph text.
static EMPTY_HEADING: LazyLock<Regex> = LazyLock::new(|| compile(r"^#{1,6}[ \t]*$"));
static EMPTY_ITEM: LazyLock<Regex> =
    LazyLock::new(|| compile(r"^[ \t]*(?:[-*+](?: \[[ xX]\])?|[0-9]{1,9}[.)])[ \t]*$"));
static LIST_ITEM: LazyLock<Regex> =
    LazyLock::new(|| compile(r"^[ \t]*(?:[-*+]|[0-9]{1,9}[.)])(?:[ \t]|$)"));
static EMPTY_TODO: LazyLock<Regex> = LazyLock::new(|| compile(r"^[ \t]*[-*+] \[[ xX]\][ \t]*$"));

/// `maskEmptyBlockLines`: `markdown` with a placeholder on each empty item or
/// heading line. An item line counts only after a blank line or another item
/// (after paragraph text, `-` is a setext underline); an empty to-do counts
/// after any line.
pub fn mask_empty_block_lines(markdown: &str) -> String {
    let mut fence = FenceTracker::new();
    let lines: Vec<&str> = markdown.split('\n').collect();
    lines
        .iter()
        .enumerate()
        .map(|(index, line)| {
            if fence.consume(line) {
                return (*line).to_owned();
            }
            let opens = index == 0
                || js_trim(lines[index - 1]).is_empty()
                || LIST_ITEM.is_match(lines[index - 1]);
            let empty = EMPTY_HEADING.is_match(line)
                || EMPTY_TODO.is_match(line)
                || (opens && EMPTY_ITEM.is_match(line));
            if empty {
                format!(
                    "{} {}",
                    line.trim_end_matches(is_js_whitespace),
                    *PLACEHOLDER
                )
            } else {
                (*line).to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// `dropEmptyBlockPlaceholders`: `blocks` with every placeholder
/// `mask_empty_block_lines` added taken back out, one the parser left inside
/// text included: a placeholder must never reach the vault file.
pub fn drop_empty_block_placeholders(blocks: &mut [Json]) {
    let spaced = format!(" {}", *PLACEHOLDER);
    for block in blocks {
        if let Some(runs) = block.get_mut("content").and_then(Json::as_array_mut) {
            let alone = runs.len() == 1
                && runs[0].get("type").and_then(Json::as_str) == Some("text")
                && runs[0]
                    .get("text")
                    .and_then(Json::as_str)
                    .is_some_and(|text| js_trim(text) == PLACEHOLDER.as_str());
            if alone {
                runs.clear();
            } else {
                for run in runs.iter_mut() {
                    if let Some(text) = run.get("text").and_then(Json::as_str)
                        && text.contains(PLACEHOLDER.as_str())
                    {
                        let text = text.replace(&spaced, "");
                        run["text"] = Json::String(text);
                    }
                }
            }
        }
        if let Some(children) = block.get_mut("children").and_then(Json::as_array_mut) {
            drop_empty_block_placeholders(children);
        }
    }
}
