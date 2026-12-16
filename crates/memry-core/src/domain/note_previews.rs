//! A note's list preview: its first lines with their inline marks, cached in
//! `note_previews` for the detailed browse row (#6317).
//!
//! The row draws bold as bold and a tag as a tag, so the preview keeps the
//! [`InlineRun`]s the note page renders rather than `extract_text`'s plain
//! text. Reading a body document per row would cost a document open for each
//! of thousands of rows, so the search reindex, which already walks every
//! body it indexes, writes the preview the way it writes
//! [`super::body_tags`].

use std::collections::HashMap;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

use crate::api::errors::StorageError;
use crate::crdt::blocks::{Block, InlineRun};
use crate::domain::body_tags::ALL_NOTE_TAGS;
use crate::domain::journal::not_a_journal_day;
use crate::domain::notes::failed;

/// Visible characters a preview keeps; two lines on the widest phone.
const PREVIEW_CHARS: usize = 240;
/// Blocks a preview reads before it stops, however short they are.
const PREVIEW_BLOCKS: usize = 3;
/// Blocks whose text does not read as prose in one line.
const SKIPPED_BLOCKS: [&str; 2] = ["codeBlock", "divider"];

/// One cached run: the persisted form of an [`InlineRun`].
///
/// **A persisted contract.** Rows written by older and newer builds share one
/// `data.db`, so the cache never stores the FFI record itself: a field a
/// later build adds is `#[serde(default)]` here and absent rows still parse.
/// A change to what a preview holds or how it is cut (the constants above,
/// [`extract`]'s rules) bumps `search::maintenance::STAMPS_VERSION`, whose
/// full rebuild rewrites every row; an incremental reindex only rewrites the
/// notes that moved.
#[derive(Serialize, Deserialize)]
struct CachedRun {
    #[serde(default)]
    text: String,
    #[serde(default)]
    marks: Vec<String>,
    #[serde(default)]
    mark_attrs: HashMap<String, String>,
    #[serde(default)]
    target: Option<String>,
}

impl From<&InlineRun> for CachedRun {
    fn from(run: &InlineRun) -> Self {
        Self {
            text: run.text.clone(),
            marks: run.marks.clone(),
            mark_attrs: run.mark_attrs.clone(),
            target: run.target.clone(),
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
        .filter(|block| block.inline.iter().any(|run| visible_len(run) > 0))
        .take(PREVIEW_BLOCKS);
    for block in lines {
        if left == 0 {
            break;
        }
        if !runs.is_empty() {
            runs.push(plain("\n"));
        }
        if let Some(marker) = marker(block) {
            runs.push(plain(marker));
        }
        for run in &block.inline {
            if left == 0 {
                break;
            }
            let mut run = run.clone();
            if block.kind == "heading" && !run.marks.iter().any(|mark| mark == "bold") {
                run.marks.push("bold".to_owned());
            }
            let len = visible_len(&run);
            if len > left && is_text(&run) {
                run.text = run.text.chars().take(left).collect::<String>() + "\u{2026}";
                left = 0;
            } else {
                left = left.saturating_sub(len);
            }
            runs.push(run);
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

/// A run whose words are its `text`. An inline node such as a tag or a wiki
/// link may draw from its target instead, so it is kept whole.
fn is_text(run: &InlineRun) -> bool {
    !run.text.is_empty()
}

fn visible_len(run: &InlineRun) -> usize {
    if is_text(run) {
        run.text.chars().count()
    } else {
        run.target
            .as_deref()
            .map_or(0, |target| target.chars().count())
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

/// Replaces one document's cached preview.
pub fn write(data: &Connection, doc_id: &str, runs: &[InlineRun]) -> Result<(), StorageError> {
    clear(data, doc_id)?;
    if runs.is_empty() {
        return Ok(());
    }
    let cached: Vec<CachedRun> = runs.iter().map(CachedRun::from).collect();
    let json = serde_json::to_string(&cached).map_err(|error| StorageError::Failed {
        what: format!("note preview {doc_id}: {error}"),
    })?;
    data.execute(
        "INSERT INTO note_previews (note_id, runs) VALUES (?1, ?2)",
        params![doc_id, json],
    )
    .map_err(failed)?;
    Ok(())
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

/// Every live note that has a preview or a tag. A note with neither is left
/// out, and reads as an empty detail.
pub fn list(conn: &Connection) -> Result<Vec<NoteListDetail>, StorageError> {
    let mut tags: HashMap<String, Vec<String>> = HashMap::new();
    let mut statement = conn
        .prepare(&format!(
            "SELECT t.note_id, MIN(t.tag) FROM {ALL_NOTE_TAGS} t \
             GROUP BY t.note_id, tag_fold(t.tag) \
             ORDER BY t.note_id, tag_fold(MIN(t.tag))"
        ))
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(failed)?;
    for row in rows {
        let (note_id, tag) = row.map_err(failed)?;
        tags.entry(note_id).or_default().push(tag);
    }

    let mut statement = conn
        .prepare(&format!(
            "SELECT n.id, p.runs FROM notes n LEFT JOIN note_previews p ON p.note_id = n.id \
             WHERE n.deleted_at IS NULL AND {}",
            not_a_journal_day("n.id")
        ))
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })
        .map_err(failed)?;
    let mut details = Vec::new();
    for row in rows {
        let (note_id, runs) = row.map_err(failed)?;
        // Every `CachedRun` field defaults, so rows from older and newer
        // builds parse; only a corrupt row fails, and it reads as no preview
        // rather than failing the list. The core has no log to report it to,
        // and the note's next reindex rewrites it.
        let preview = runs
            .and_then(|json| serde_json::from_str::<Vec<CachedRun>>(&json).ok())
            .map(|runs| runs.into_iter().map(InlineRun::from).collect::<Vec<_>>())
            .unwrap_or_default();
        let tags = tags.remove(&note_id).unwrap_or_default();
        if !preview.is_empty() || !tags.is_empty() {
            details.push(NoteListDetail {
                note_id,
                preview,
                tags,
            });
        }
    }
    Ok(details)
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
