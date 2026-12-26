//! Stage 36f navigation state: `recently_opened` and `search_reasons` (data.db) and
//! `graph_layouts` (index.db), each device-local, into the core tables of their owners
//! (`domain::recently_opened`, `domain::search::recents`, `domain::graph::layouts`). ISO times
//! become epoch ms. The trails are written oldest first through the owners' `record`, so the
//! newest rows under the owners' caps are kept and the rest are counted. A row these tables
//! cannot hold (a non-text value, an unreadable time, an item type Electron's contract does not
//! name) is dropped and counted: it is UI state, never worth refusing the vault over.

use memry_core::domain::graph::layouts;
use memry_core::domain::recently_opened;
use memry_core::storage::import::{ImportGraphLayout, ImportOpened, ImportSearchRecent};
use memry_core::storage::repositories::instants::to_epoch_ms;
use rusqlite::Row;
use rusqlite::types::ValueRef;

use super::super::source::source_error;
use super::super::{ImportError, TableCtx};
use super::{SourceDb, TableStats};

/// `ContentTypeEnum` (`packages/contracts/src/search-api.ts:201`), the types `search:add-reason`
/// accepts.
const SEARCH_TYPES: [&str; 4] = ["note", "journal", "task", "inbox"];

pub fn recently_opened(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    let (mut rows, unreadable) = read(
        ctx,
        SourceDb::Data,
        "SELECT rowid, item_type, item_id, opened_at FROM recently_opened",
        |row| {
            let item_type = text(row, SourceDb::Data, "item_type")?
                .filter(|t| recently_opened::ITEM_TYPES.contains(&t.as_str()));
            let item_id = text(row, SourceDb::Data, "item_id")?.filter(|id| !id.is_empty());
            let opened_at =
                text(row, SourceDb::Data, "opened_at")?.and_then(|iso| to_epoch_ms(&iso));
            Ok(match (item_type, item_id, opened_at) {
                (Some(item_type), Some(item_id), Some(opened_at)) => Some((
                    opened_at,
                    ImportOpened {
                        item_type,
                        item_id,
                        opened_at,
                    },
                )),
                _ => None,
            })
        },
    )?;
    rows.sort_by_key(|(key, _)| *key);
    let rows: Vec<_> = rows.into_iter().map(|(_, row)| row).collect();
    let kept = ctx.writer.put_recently_opened(&rows)?;
    Ok(stats(
        kept,
        [
            ("unreadableRecentlyOpenedRows", unreadable),
            ("recentlyOpenedBeyond50", rows.len() as u64 - kept),
        ],
    ))
}

pub fn search_reasons(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    let (mut rows, unreadable) = read(
        ctx,
        SourceDb::Data,
        "SELECT rowid, item_type, item_id, item_title, item_icon, search_query, visited_at
         FROM search_reasons",
        |row| {
            let item_type = text(row, SourceDb::Data, "item_type")?
                .filter(|t| SEARCH_TYPES.contains(&t.as_str()));
            let item_id = text(row, SourceDb::Data, "item_id")?;
            let visited_at =
                text(row, SourceDb::Data, "visited_at")?.and_then(|iso| to_epoch_ms(&iso));
            let icon = match row.get_ref("item_icon").map_err(error(SourceDb::Data))? {
                ValueRef::Null => Some(None),
                _ => text(row, SourceDb::Data, "item_icon")?.map(Some),
            };
            Ok(
                match (
                    item_type,
                    item_id,
                    text(row, SourceDb::Data, "item_title")?,
                    text(row, SourceDb::Data, "search_query")?,
                    icon,
                    visited_at,
                ) {
                    (
                        Some(item_type),
                        Some(item_id),
                        Some(title),
                        Some(query),
                        Some(icon),
                        Some(visited_at),
                    ) => Some((
                        visited_at,
                        ImportSearchRecent {
                            item_type,
                            item_id,
                            title,
                            query,
                            icon,
                            visited_at,
                        },
                    )),
                    _ => None,
                },
            )
        },
    )?;
    rows.sort_by_key(|(key, _)| *key);
    let rows: Vec<_> = rows.into_iter().map(|(_, row)| row).collect();
    let kept = ctx
        .writer
        .put_search_recents(&rows, crate::search::REASONS_CAP)?;
    Ok(stats(
        kept,
        [
            ("unreadableSearchReasonRows", unreadable),
            ("searchReasonsBeyond20", rows.len() as u64 - kept),
        ],
    ))
}

/// `positions` is copied as stored: the graph reads a value that does not parse as no layout,
/// as Electron's `getGraphLayout` does. A time that does not parse becomes the import's.
pub fn graph_layouts(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    let now_ms = ctx.now_ms;
    let mut replaced_times = 0;
    let (rows, unreadable) = read(
        ctx,
        SourceDb::Index,
        "SELECT rowid, view_key, positions, updated_at FROM graph_layouts",
        |row| {
            let view_key = text(row, SourceDb::Index, "view_key")?
                .filter(|key| layouts::check_view_key(key).is_ok());
            let (Some(view_key), Some(layout_json)) =
                (view_key, text(row, SourceDb::Index, "positions")?)
            else {
                return Ok(None);
            };
            let updated_at = text(row, SourceDb::Index, "updated_at")?
                .and_then(|iso| to_epoch_ms(&iso))
                .unwrap_or_else(|| {
                    replaced_times += 1;
                    now_ms
                });
            Ok(Some(ImportGraphLayout {
                view_key,
                layout_json,
                updated_at,
            }))
        },
    )?;
    ctx.writer.put_graph_layouts(&rows)?;
    let mut stats = stats(rows.len() as u64, [("unreadableGraphLayouts", unreadable)]);
    if replaced_times > 0 {
        stats
            .notices
            .push(("graphLayoutTimesReplaced", replaced_times));
    }
    Ok(stats)
}

/// The rows `build` reads, and how many it could not (`None`), in rowid order.
pub(super) fn read<T>(
    ctx: &TableCtx<'_>,
    db: SourceDb,
    sql: &str,
    mut build: impl FnMut(&Row<'_>) -> Result<Option<T>, ImportError>,
) -> Result<(Vec<T>, u64), ImportError> {
    let mut stmt = ctx
        .source
        .prepare(&format!("{sql} ORDER BY rowid"))
        .map_err(error(db))?;
    let mut rows = stmt.query([]).map_err(error(db))?;
    let (mut out, mut unreadable) = (Vec::new(), 0);
    while let Some(row) = rows.next().map_err(error(db))? {
        match build(row)? {
            Some(value) => out.push(value),
            None => unreadable += 1,
        }
    }
    Ok((out, unreadable))
}

/// A text column's value; `None` for any other storage class.
pub(super) fn text(
    row: &Row<'_>,
    db: SourceDb,
    column: &str,
) -> Result<Option<String>, ImportError> {
    Ok(match row.get_ref(column).map_err(error(db))? {
        ValueRef::Text(bytes) => std::str::from_utf8(bytes).ok().map(str::to_owned),
        _ => None,
    })
}

pub(super) fn error(db: SourceDb) -> impl Fn(rusqlite::Error) -> ImportError {
    move |e| source_error(db, e)
}

pub(super) fn stats<const N: usize>(written: u64, drops: [(&'static str, u64); N]) -> TableStats {
    TableStats {
        written,
        dropped: drops.into_iter().filter(|(_, n)| *n > 0).collect(),
        notices: Vec::new(),
    }
}
