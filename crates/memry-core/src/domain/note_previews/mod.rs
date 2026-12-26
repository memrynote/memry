//! A note's list preview: its first lines with their inline marks, cached in
//! `note_previews` for the detailed browse row (#6317).
//!
//! The row draws bold as bold and a tag as a tag, so the preview keeps the
//! [`InlineRun`]s the note page renders rather than `extract_text`'s plain
//! text. Reading a body document per row would cost a document open for each
//! of thousands of rows, so the search reindex, which already walks every
//! body it indexes, writes the preview the way it writes
//! [`super::body_tags`].

mod list;

use std::collections::HashMap;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

use crate::api::errors::StorageError;
use crate::crdt::blocks::{Block, InlineRun};
use crate::domain::notes::failed;
use crate::domain::search::body_version;

pub use list::list;
pub(crate) use list::list_from_db;

/// Visible characters a preview keeps; two lines on the widest phone.
const PREVIEW_CHARS: usize = 240;
/// Blocks a preview reads before it stops, however short they are.
const PREVIEW_BLOCKS: usize = 3;
// The character budget alone does not bound empty runs, metadata or JSON escaping.
pub(super) const PREVIEW_RUNS: usize = 64;
pub(super) const PREVIEW_BYTES: usize = 16 * 1024;
const MAX_MARKS: usize = 8;
const MAX_ATTRS: usize = 8;
const MAX_KEY_BYTES: usize = 48;
const MAX_ATTR_BYTES: usize = 128;
const MAX_TARGET_BYTES: usize = 512;
const DATE_ISO: &str = "dateMention.dateISO";
/// Blocks whose text does not read as prose in one line.
const SKIPPED_BLOCKS: [&str; 2] = ["codeBlock", "divider"];

/// One cached run: the persisted form of an [`InlineRun`].
///
/// **A persisted contract.** Rows written by older and newer builds share one
/// `data.db`, so the cache never stores the FFI record itself: a field a
/// later build adds is `#[serde(default)]` here. The first run carries
/// `source_seq`; older builds ignore the field. Unstamped rows are rebuilt
/// from the body, not trusted as current. A change to the extraction rules
/// also bumps the search stamps version for a full rebuild.
#[derive(Serialize, Deserialize)]
pub(super) struct CachedRun {
    #[serde(default)]
    pub(super) text: String,
    #[serde(default)]
    pub(super) marks: Vec<String>,
    #[serde(default)]
    pub(super) mark_attrs: HashMap<String, String>,
    #[serde(default)]
    pub(super) target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) source_seq: Option<i64>,
}

impl CachedRun {
    pub(super) fn fits_projection(&self) -> bool {
        self.text.chars().take(PREVIEW_CHARS + 2).count() <= PREVIEW_CHARS + 1
            && self.marks.len() <= MAX_MARKS
            && self.marks.iter().all(|mark| mark.len() <= MAX_KEY_BYTES)
            && self.mark_attrs.len() <= MAX_ATTRS
            && self
                .mark_attrs
                .iter()
                .all(|(key, value)| key.len() <= MAX_KEY_BYTES && value.len() <= MAX_ATTR_BYTES)
            && self
                .target
                .as_ref()
                .is_none_or(|target| target.len() <= MAX_TARGET_BYTES)
    }
}

impl From<&InlineRun> for CachedRun {
    fn from(run: &InlineRun) -> Self {
        Self {
            text: run.text.clone(),
            marks: run.marks.clone(),
            mark_attrs: run.mark_attrs.clone(),
            target: run.target.clone(),
            source_seq: None,
        }
    }
}

impl From<CachedRun> for InlineRun {
    fn from(run: CachedRun) -> Self {
        Self {
            text: run.text,
            marks: run.marks,
            mark_attrs: run.mark_attrs,
            target: run.target,
        }
    }
}

/// One live note's detailed-row facts.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct NoteListDetail {
    pub note_id: String,
    /// The first lines of the body, `\n` runs between blocks. Empty for a
    /// note whose body is empty or not pulled to this device.
    pub preview: Vec<InlineRun>,
    /// Frontmatter and body tags, one spelling per tag, by tag fold.
    pub tags: Vec<String>,
}

/// The preview of a body: its first non-empty blocks, a heading in bold and
/// a list item behind its marker, cut at [`PREVIEW_CHARS`].
pub fn extract(blocks: &[Block]) -> Vec<InlineRun> {
    let mut runs = Vec::new();
    let mut left = PREVIEW_CHARS;
    let lines = blocks
        .iter()
        .filter(|block| !SKIPPED_BLOCKS.contains(&block.kind.as_str()))
        .filter(|block| {
            block
                .inline
                .iter()
                .any(|run| !visible_source(run).is_empty())
        })
        .take(PREVIEW_BLOCKS);
    for block in lines {
        if left == 0 || runs.len() > PREVIEW_RUNS - 3 {
            break;
        }
        if !runs.is_empty() {
            runs.push(plain("\n"));
        }
        if let Some(marker) = marker(block) {
            runs.push(plain(marker));
        }
        for run in &block.inline {
            if left == 0 || runs.len() == PREVIEW_RUNS {
                break;
            }
            let len = visible_source(run).chars().take(left + 1).count();
            if len == 0 && !run.marks.iter().any(|mark| mark == "inlineCheckbox") {
                continue;
            }
            runs.push(project(run, left, len, block.kind == "heading"));
            left = left.saturating_sub(len);
        }
    }
    runs
}

fn marker(block: &Block) -> Option<&'static str> {
    let checked = block
        .props
        .iter()
        .any(|prop| prop.name == "checked" && prop.value == "true");
    match block.kind.as_str() {
        "bulletListItem" | "numberedListItem" => Some("\u{2022} "),
        "checkListItem" if checked => Some("\u{2611} "),
        "checkListItem" | "taskBlock" => Some("\u{2610} "),
        _ => None,
    }
}

fn visible_source(run: &InlineRun) -> &str {
    if !run.text.is_empty() {
        return &run.text;
    }
    // Shipped date nodes have neither text nor a generic target. The renderer
    // needs the original ISO value to produce the localized label.
    if run.marks.iter().any(|mark| mark == "dateMention")
        && let Some(iso) = run
            .mark_attrs
            .get(DATE_ISO)
            .filter(|iso| iso.len() <= MAX_ATTR_BYTES)
        && !iso.is_empty()
    {
        return iso;
    }
    // These labels survive projection even when the link destination does not.
    if run.mark_attrs.len() <= MAX_ATTRS
        && run.marks.iter().any(|mark| mark == "linkMention")
        && let Some(label) = [
            "linkMention.title",
            "linkMention.siteName",
            "linkMention.domain",
        ]
        .into_iter()
        .filter_map(|key| run.mark_attrs.get(key))
        .find(|label| !label.is_empty() && label.len() <= MAX_ATTR_BYTES)
    {
        return label;
    }
    bounded_target(run).unwrap_or_default()
}

fn bounded_target(run: &InlineRun) -> Option<&str> {
    run.target
        .as_deref()
        .filter(|target| target.len() <= MAX_TARGET_BYTES)
}

fn project(run: &InlineRun, left: usize, len: usize, heading: bool) -> InlineRun {
    let mut marks: Vec<_> = run
        .marks
        .iter()
        .filter(|mark| mark.len() <= MAX_KEY_BYTES)
        .take(MAX_MARKS)
        .cloned()
        .collect();
    if heading && marks.len() < MAX_MARKS && !marks.iter().any(|mark| mark == "bold") {
        marks.push("bold".to_owned());
    }
    let mut mark_attrs = HashMap::new();
    if run.mark_attrs.len() <= MAX_ATTRS {
        mark_attrs.extend(
            run.mark_attrs
                .iter()
                .filter(|(key, value)| key.len() <= MAX_KEY_BYTES && value.len() <= MAX_ATTR_BYTES)
                .map(|(key, value)| (key.clone(), value.clone())),
        );
    }
    let text = if len > left && !run.text.is_empty() {
        run.text.chars().take(left).collect::<String>() + "\u{2026}"
    } else {
        run.text.clone()
    };
    InlineRun {
        text,
        marks,
        mark_attrs,
        target: bounded_target(run).map(str::to_owned),
    }
}

fn plain(text: &str) -> InlineRun {
    InlineRun {
        text: text.to_owned(),
        marks: Vec::new(),
        mark_attrs: HashMap::new(),
        target: None,
    }
}

/// Replaces one document's cached preview in the reindex transaction.
pub fn write(data: &Connection, doc_id: &str, runs: &[InlineRun]) -> Result<(), StorageError> {
    store(data, doc_id, body_version(data, doc_id)?, runs).map(|_| ())
}

pub(super) fn store(
    data: &Connection,
    doc_id: &str,
    version: i64,
    runs: &[InlineRun],
) -> Result<usize, StorageError> {
    let encode_failed = |error| StorageError::Failed {
        what: format!("note preview {doc_id}: {error}"),
    };
    let mut json = String::from("[");
    let mut count = 0;
    for run in runs {
        let mut cached = CachedRun::from(run);
        cached.source_seq = (count == 0).then_some(version);
        let encoded = serde_json::to_string(&cached).map_err(encode_failed)?;
        // Include the separator and closing bracket in the byte budget.
        if json.len() + encoded.len() + usize::from(count > 0) + 1 > PREVIEW_BYTES {
            break;
        }
        if count > 0 {
            json.push(',');
        }
        json.push_str(&encoded);
        count += 1;
    }
    if count == 0 {
        // Keep the existing blank-run sentinel for an empty projection.
        let mut blank = CachedRun::from(&plain(""));
        blank.source_seq = Some(version);
        json.push_str(&serde_json::to_string(&blank).map_err(encode_failed)?);
    }
    json.push(']');
    data.execute(
        "INSERT INTO note_previews (note_id, runs) VALUES (?1, ?2)
         ON CONFLICT(note_id) DO UPDATE SET runs = excluded.runs",
        params![doc_id, json],
    )
    .map_err(failed)?;
    Ok(count)
}

/// Drops one document's cached preview.
pub fn clear(data: &Connection, doc_id: &str) -> Result<(), StorageError> {
    data.execute(
        "DELETE FROM note_previews WHERE note_id = ?1",
        params![doc_id],
    )
    .map_err(failed)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crdt::blocks::BlockProp;

    fn run(text: &str, marks: &[&str]) -> InlineRun {
        InlineRun {
            marks: marks.iter().map(|mark| (*mark).to_owned()).collect(),
            ..plain(text)
        }
    }

    fn block(kind: &str, inline: Vec<InlineRun>) -> Block {
        Block {
            id: None,
            kind: kind.to_owned(),
            depth: 0,
            props: Vec::new(),
            inline,
        }
    }

    fn texts(runs: &[InlineRun]) -> String {
        runs.iter().map(|run| run.text.as_str()).collect()
    }

    #[test]
    fn marks_survive_and_blocks_are_lines() {
        let runs = extract(&[
            block("heading", vec![run("Plan", &[])]),
            block(
                "paragraph",
                vec![run("ship ", &[]), run("today", &["bold"])],
            ),
        ]);
        assert_eq!(texts(&runs), "Plan\nship today");
        assert_eq!(runs[0].marks, ["bold"], "a heading reads bold");
        assert_eq!(
            runs.last().map(|run| run.marks.clone()),
            Some(vec!["bold".to_owned()])
        );
    }

    #[test]
    fn empty_code_and_divider_blocks_are_skipped() {
        let runs = extract(&[
            block("paragraph", vec![run("", &[])]),
            block("codeBlock", vec![run("let x = 1", &[])]),
            block("divider", Vec::new()),
            block("paragraph", vec![run("prose", &[])]),
        ]);
        assert_eq!(texts(&runs), "prose");
    }

    #[test]
    fn list_items_keep_a_marker() {
        let mut done = block("checkListItem", vec![run("milk", &[])]);
        done.props.push(BlockProp {
            name: "checked".to_owned(),
            value: "true".to_owned(),
        });
        let runs = extract(&[block("bulletListItem", vec![run("eggs", &[])]), done]);
        assert_eq!(texts(&runs), "\u{2022} eggs\n\u{2611} milk");
    }

    #[test]
    fn a_long_body_is_cut_with_an_ellipsis() {
        let long = "a".repeat(PREVIEW_CHARS + 50);
        let runs = extract(&[
            block("paragraph", vec![run(&long, &["italic"])]),
            block("paragraph", vec![run("never reached", &[])]),
        ]);
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].text.chars().count(), PREVIEW_CHARS + 1);
        assert!(runs[0].text.ends_with('\u{2026}'));
        assert_eq!(runs[0].marks, ["italic"]);
    }

    #[test]
    fn at_most_three_blocks_are_read() {
        let blocks: Vec<Block> = (0..5)
            .map(|n| block("paragraph", vec![run(&n.to_string(), &[])]))
            .collect();
        assert_eq!(texts(&extract(&blocks)), "0\n1\n2");
    }
}
