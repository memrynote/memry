//! Readwise's device-local tables (`readwise-links.ts`, `readwise-highlights.ts`) into core data
//! migration 0039. The links keep their ids and their `updated_at` becomes epoch ms; the
//! highlight index is copied as stored, its dates the ISO text the journal compares. The run
//! state comes from the settings table (`settings.rs`).
//!
//! What the next run does depends on these rows together: with the run-state cursor carried, a
//! run reads only what changed and never rebuilds the links (`readwise/engine.rs`), so a link
//! lost here would leave its book to the writer's `readwise_url` lookup and a `note-deleted`
//! link would no longer stop the book from making a new note. A link is therefore never dropped
//! for its time alone: an unreadable one becomes the import's, and is counted. A row whose
//! values no core reader can read is dropped and counted.

use memry_core::storage::import::{ImportReadwiseHighlight, ImportReadwiseLink};
use memry_core::storage::repositories::instants::to_epoch_ms;
use rusqlite::Row;
use rusqlite::types::ValueRef;

use super::super::{ImportError, TableCtx};
use super::nav::{error, read, stats, text};
use super::{SourceDb, TableStats};

const DB: SourceDb = SourceDb::Data;

pub fn readwise_links(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    let now_ms = ctx.now_ms;
    let mut replaced_times = 0;
    let (rows, unreadable) = read(
        ctx,
        DB,
        "SELECT rowid, id, readwise_book_id, reader_document_id, note_id, state, updated_at
         FROM readwise_links",
        |row| {
            let (
                Some(Some(id)),
                Some(readwise_book_id),
                Some(reader_document_id),
                Some(note_id),
                Some(state),
            ) = (
                cell(row, "id", integer)?,
                cell(row, "readwise_book_id", integer)?,
                cell(row, "reader_document_id", string)?,
                text(row, DB, "note_id")?,
                text(row, DB, "state")?,
            )
            else {
                return Ok(None);
            };
            let updated_at = text(row, DB, "updated_at")?
                .and_then(|iso| to_epoch_ms(&iso))
                .unwrap_or_else(|| {
                    replaced_times += 1;
                    now_ms
                });
            Ok(Some(ImportReadwiseLink {
                id,
                readwise_book_id,
                reader_document_id,
                note_id,
                state,
                updated_at,
            }))
        },
    )?;
    ctx.writer.put_readwise_links(&rows)?;
    let mut stats = stats(rows.len() as u64, [("unreadableReadwiseLinks", unreadable)]);
    if replaced_times > 0 {
        stats
            .notices
            .push(("readwiseLinkTimesReplaced", replaced_times));
    }
    Ok(stats)
}

pub fn readwise_highlights(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    let (rows, unreadable) = read(
        ctx,
        DB,
        "SELECT rowid, highlight_id, book_id, highlighted_at, created_at, deleted
         FROM readwise_highlights",
        |row| {
            Ok(
                match (
                    cell(row, "highlight_id", integer)?,
                    cell(row, "book_id", integer)?,
                    cell(row, "highlighted_at", string)?,
                    cell(row, "created_at", string)?,
                    cell(row, "deleted", integer)?,
                ) {
                    (
                        Some(Some(highlight_id)),
                        Some(Some(book_id)),
                        Some(highlighted_at),
                        Some(created_at),
                        Some(Some(deleted)),
                    ) => Some(ImportReadwiseHighlight {
                        highlight_id,
                        book_id,
                        highlighted_at,
                        created_at,
                        deleted,
                    }),
                    _ => None,
                },
            )
        },
    )?;
    ctx.writer.put_readwise_highlights(&rows)?;
    Ok(stats(
        rows.len() as u64,
        [("unreadableReadwiseHighlights", unreadable)],
    ))
}

/// `Some(None)` for SQL `NULL`, `Some(value)` for a value `of` reads, `None` for any other.
fn cell<T>(
    row: &Row<'_>,
    column: &str,
    of: fn(ValueRef<'_>) -> Option<T>,
) -> Result<Option<Option<T>>, ImportError> {
    Ok(match row.get_ref(column).map_err(error(DB))? {
        ValueRef::Null => Some(None),
        value => of(value).map(Some),
    })
}

fn integer(value: ValueRef<'_>) -> Option<i64> {
    match value {
        ValueRef::Integer(n) => Some(n),
        _ => None,
    }
}

fn string(value: ValueRef<'_>) -> Option<String> {
    match value {
        ValueRef::Text(bytes) => std::str::from_utf8(bytes).ok().map(str::to_owned),
        _ => None,
    }
}
