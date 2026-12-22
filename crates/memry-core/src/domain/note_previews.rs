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
use crate::crdt::blocks::{Block, InlineRun, extract_blocks};
use crate::domain::body_tags::ALL_NOTE_TAGS;
use crate::domain::journal::not_a_journal_day;
use crate::domain::notes::failed;
use crate::domain::search::{body_document, body_version, crdt_failed};
use crate::storage::nested_tx;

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
/// later build adds is `#[serde(default)]` here. The first run carries
/// `source_seq`; older builds ignore the field. Unstamped rows are rebuilt
/// from the body, not trusted as current. A change to the extraction rules
/// also bumps the search stamps version for a full rebuild.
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source_seq: Option<i64>,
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

/// Replaces one document's cached preview in the reindex transaction.
pub fn write(data: &Connection, doc_id: &str, runs: &[InlineRun]) -> Result<(), StorageError> {
    store(data, doc_id, body_version(data, doc_id)?, runs)
}

fn store(
    data: &Connection,
    doc_id: &str,
    version: i64,
    runs: &[InlineRun],
) -> Result<(), StorageError> {
    let mut cached: Vec<CachedRun> = runs.iter().map(CachedRun::from).collect();
    // A blank run marks an empty preview as current without changing the
    // array shape read by older builds.
    if cached.is_empty() {
        cached.push(CachedRun::from(&plain("")));
    }
    cached[0].source_seq = Some(version);
    let json = serde_json::to_string(&cached).map_err(|error| StorageError::Failed {
        what: format!("note preview {doc_id}: {error}"),
    })?;
    data.execute(
        "INSERT INTO note_previews (note_id, runs) VALUES (?1, ?2)
         ON CONFLICT(note_id) DO UPDATE SET runs = excluded.runs",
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

/// Every live note that has a preview or a tag. Repair derived rows from
/// the same durable body and extraction rules as reindex. The transaction
/// keeps the source version and the replay on the same snapshot.
pub fn list(conn: &Connection) -> Result<Vec<NoteListDetail>, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let details = list_and_repair(&tx)?;
    tx.commit().map_err(failed)?;
    Ok(details)
}

fn list_and_repair(conn: &Connection) -> Result<Vec<NoteListDetail>, StorageError> {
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
            "SELECT n.id, p.runs FROM notes n LEFT JOIN note_previews p ON p.note_id = n.id
             JOIN sync_items s ON s.item_id = n.id AND s.item_type = 'note'
             WHERE n.deleted_at IS NULL AND s.deleted_at IS NULL
               AND s.corrupt_reason IS NULL AND s.payload IS NOT NULL AND {}",
            not_a_journal_day("n.id")
        ))
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    let mut details = Vec::new();
    for (note_id, runs) in rows {
        let preview = current_preview(conn, &note_id, runs.as_deref())?;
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

fn current_preview(
    conn: &Connection,
    note_id: &str,
    json: Option<&str>,
) -> Result<Vec<InlineRun>, StorageError> {
    let version = body_version(conn, note_id)?;
    if let Some(json) = json {
        match serde_json::from_str::<Vec<CachedRun>>(json) {
            Ok(cached) if cached.first().and_then(|run| run.source_seq) == Some(version) => {
                if matches!(cached.as_slice(), [run] if run.text.is_empty() && run.marks.is_empty() && run.target.is_none())
                {
                    return Ok(Vec::new());
                }
                return Ok(cached.into_iter().map(InlineRun::from).collect());
            }
            Err(_) => tracing::warn!(note_id, "repairing an unreadable note preview"),
            Ok(_) => {}
        }
    }

    let blocks = body_document(conn, note_id).and_then(|body| {
        body.map(|doc| extract_blocks(&doc).map_err(|error| crdt_failed(note_id, error)))
            .transpose()
    });
    let runs = match blocks {
        Ok(Some(blocks)) => extract(&blocks),
        Ok(None) => Vec::new(),
        Err(_) => {
            tracing::warn!(
                note_id,
                "could not replay the note body to rebuild its preview"
            );
            return Ok(Vec::new());
        }
    };
    store(conn, note_id, version, &runs)?;
    Ok(runs)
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
