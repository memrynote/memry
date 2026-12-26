//! Paged reads of the text the index read out of a note's files, for the agent's note read:
//! `readExtractedPages`, `readAttachmentText` and `countExtractedParts` of Electron's
//! `database/queries/extracted-text.ts`. Sizes count UTF-16 code units, as JavaScript's
//! `length` and `slice` do.

use std::ops::ControlFlow;

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;
use crate::domain::file_text::{OWN_FILE, TextSource};
use crate::domain::notes::failed;

/// `PART_BATCH`: parts read per query, so a reader that stops early never loads a long scan.
const PART_BATCH: i64 = 64;

/// One page of a filed file's own text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractedPage {
    pub page: u32,
    pub text: String,
}

/// The text read from one attachment of a note.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AttachmentText {
    pub file: String,
    pub text: String,
}

/// `countExtractedParts`: the parts stored for one source, empty ones included.
pub fn count_parts(conn: &Connection, of: &TextSource) -> Result<u32, StorageError> {
    conn.query_row(
        "SELECT COUNT(*) FROM extracted_text WHERE note_id = ?1 AND source = ?2",
        params![of.owner.storage_key(), of.source],
        |row| row.get(0),
    )
    .map_err(failed)
}

/// `iterateParts`: a note's non-empty parts in (source, part) order, of `source` alone when
/// set, from part `from_part` on, until `visit` breaks.
fn visit_parts(
    conn: &Connection,
    note_id: &str,
    source: Option<&str>,
    from_part: Option<u32>,
    mut visit: impl FnMut(String, u32, String) -> ControlFlow<()>,
) -> Result<(), StorageError> {
    let mut stmt = conn
        .prepare_cached(
            "SELECT source, part, text FROM extracted_text
              WHERE note_id = ?1 AND text <> ''
                AND (?2 IS NULL OR source = ?2)
                AND (?3 IS NULL OR part >= ?3)
                AND (?4 IS NULL OR source > ?4 OR (source = ?4 AND part > ?5))
              ORDER BY source, part LIMIT ?6",
        )
        .map_err(failed)?;
    let mut after: Option<(String, u32)> = None;
    loop {
        let rows = stmt
            .query_map(
                params![
                    note_id,
                    source,
                    from_part,
                    after.as_ref().map(|(source, _)| source),
                    after.as_ref().map(|(_, part)| part),
                    PART_BATCH
                ],
                |row| Ok((row.get::<_, String>(0)?, row.get(1)?, row.get(2)?)),
            )
            .and_then(|rows| rows.collect::<Result<Vec<(String, u32, String)>, _>>())
            .map_err(failed)?;
        let full = i64::try_from(rows.len()).unwrap_or(i64::MAX) >= PART_BATCH;
        for (source, part, text) in rows {
            after = Some((source.clone(), part));
            if visit(source, part, text).is_break() {
                return Ok(());
            }
        }
        if !full {
            return Ok(());
        }
    }
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// `text.slice(0, max)` in UTF-16 units; a pair the cut would split is dropped whole.
fn utf16_prefix(text: &str, max: usize) -> String {
    let mut used = 0;
    let end = text
        .char_indices()
        .find(|(_, c)| {
            used += c.len_utf16();
            used > max
        })
        .map_or(text.len(), |(at, _)| at);
    text[..end].to_owned()
}

/// `readExtractedPages`: a filed file's pages from `from_page` on, stopping before the page
/// that would take the total past `max_chars`, and the page to read next. The first page
/// always comes back, cut to `max_chars`, so one oversized page cannot stall a reader.
pub fn read_pages(
    conn: &Connection,
    note_id: &str,
    from_page: u32,
    max_chars: usize,
) -> Result<(Vec<ExtractedPage>, Option<u32>), StorageError> {
    let mut pages = Vec::new();
    let mut next = None;
    let mut used = 0;
    visit_parts(
        conn,
        note_id,
        Some(OWN_FILE),
        Some(from_page),
        |_, part, text| {
            let len = utf16_len(&text);
            if !pages.is_empty() && used + len > max_chars {
                next = Some(part);
                return ControlFlow::Break(());
            }
            pages.push(ExtractedPage {
                page: part,
                text: utf16_prefix(&text, max_chars),
            });
            used += len;
            ControlFlow::Continue(())
        },
    )?;
    Ok((pages, next))
}

/// `readAttachmentText`: the text read from a note's attachments, one entry per file, and
/// whether it was cut once the total passed `max_chars`.
pub fn read_attachment_text(
    conn: &Connection,
    note_id: &str,
    max_chars: usize,
) -> Result<(Vec<AttachmentText>, bool), StorageError> {
    let mut files: Vec<AttachmentText> = Vec::new();
    let mut used = 0;
    let mut truncated = false;
    visit_parts(conn, note_id, None, None, |source, _, text| {
        if source == OWN_FILE {
            return ControlFlow::Continue(());
        }
        if used >= max_chars {
            truncated = true;
            return ControlFlow::Break(());
        }
        let text = utf16_prefix(&text, max_chars - used);
        used += utf16_len(&text);
        match files.last_mut() {
            Some(last) if last.file == source => {
                last.text.push_str("\n\n");
                last.text.push_str(&text);
            }
            _ => files.push(AttachmentText { file: source, text }),
        }
        ControlFlow::Continue(())
    })?;
    Ok((files, truncated))
}

#[cfg(test)]
#[path = "file_text_reads_tests.rs"]
mod tests;
