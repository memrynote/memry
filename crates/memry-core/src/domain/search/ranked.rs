//! The index leg of one group: an FTS table's best rows for a query.
//!
//! The rows are ranked over rowids alone. Reading `id` and `title` means a seek
//! into the FTS content table, and `snippet()` re-reads the body, so both happen
//! only for the rows walked down to the limit, never for every match: a query
//! matching 6,000 notes otherwise read 6,000 content rows to keep 20
//! (#3540, `pnpm bench:queries`). Ties keep rowid order, the order FTS5 yields
//! matches in and a bounded sort kept them in.

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, ToSql, params};

use crate::api::errors::StorageError;

use super::{
    INBOX_RANK, MatchKind, NOTES_RANK, SearchHit, SearchType, SnippetSegment, TASKS_RANK, failed,
    hit_kind, live_ids, query, snippet, table,
};

/// The index's best `limit` hits of `kind` that `data.db` holds live, among
/// `only` when it is set.
pub(super) fn body_hits(
    data: &Connection,
    index: &Connection,
    query: &query::FtsQuery,
    kind: SearchType,
    only: Option<&HashSet<String>>,
    limit: usize,
) -> Result<Vec<SearchHit>, StorageError> {
    let table = table(kind);
    let rank = match kind {
        SearchType::Note | SearchType::Journal => NOTES_RANK,
        SearchType::Task => TASKS_RANK,
        SearchType::Inbox => INBOX_RANK,
    };
    // `fts_notes` holds both notes and journals, told apart by the live journal days.
    let journals = match kind {
        SearchType::Note | SearchType::Journal => Some(live_ids(data, "journal")?),
        SearchType::Task | SearchType::Inbox => None,
    };
    if kind == SearchType::Journal && journals.as_ref().is_some_and(HashSet::is_empty) {
        return Ok(Vec::new());
    }
    let mut parameters: Vec<&dyn ToSql> = vec![&query.expression];
    let mut phrase_first = "";
    // Notes and journals: rows holding the words side by side first. This only
    // reorders the matching rows; which rows match is the expression's alone.
    if let Some(phrase) = query.phrase.as_ref().filter(|_| journals.is_some()) {
        parameters.push(phrase);
        phrase_first = "rowid NOT IN (SELECT rowid FROM fts_notes WHERE fts_notes MATCH ?2),";
    }
    let mut ranked = index
        .prepare(&format!(
            "SELECT rowid, {rank} AS score FROM {table} WHERE {table} MATCH ?1
             ORDER BY {phrase_first} score, rowid"
        ))
        .map_err(failed)?;
    // Held open until the snippets are read: while it has rows left, every read
    // below shares its snapshot. A kept row rewritten after it ran out reads
    // with no snippet, as a row with an empty body does.
    let mut rows = ranked.query(parameters.as_slice()).map_err(failed)?;
    let mut row = index
        .prepare_cached(&format!("SELECT id, title FROM {table} WHERE rowid = ?1"))
        .map_err(failed)?;
    let mut kept = Vec::new();
    while kept.len() < limit {
        let Some(ranked_row) = rows.next().map_err(failed)? else {
            break;
        };
        let rowid: i64 = ranked_row.get(0).map_err(failed)?;
        let score: f64 = ranked_row.get(1).map_err(failed)?;
        // The title is read null-tolerantly. Nothing this module inserts
        // writes a NULL there, but an index written by another build might,
        // and a NULL title is a hit with no label rather than a lost note.
        let (id, title) = row
            .query_row(params![rowid], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                ))
            })
            .map_err(failed)?;
        let wanted = journals
            .as_ref()
            .is_none_or(|journals| journals.contains(&id) == (kind == SearchType::Journal))
            && only.is_none_or(|only| only.contains(&id));
        if wanted {
            kept.push((rowid, id, title, score));
        }
    }
    let mut snippets = snippets(index, table, &query.expression, &kept)?;
    drop(rows);

    let mut hits = Vec::new();
    for (rowid, id, title, score) in kept {
        let Some(kind) = hit_kind(data, kind, &id)? else {
            continue;
        };
        hits.push(SearchHit {
            id,
            title,
            kind,
            score,
            snippet: snippets.remove(&rowid).unwrap_or_default(),
            match_kind: MatchKind::Body,
            matched_name: None,
        });
    }
    Ok(hits)
}

/// The kept rows' snippets by rowid. `+rowid` keeps the list out of FTS5's
/// plan: one walk of the matches, where a pushed-down `IN` re-runs the whole
/// expression once per row.
fn snippets(
    index: &Connection,
    table: &str,
    expression: &str,
    kept: &[(i64, String, String, f64)],
) -> Result<HashMap<i64, Vec<SnippetSegment>>, StorageError> {
    if kept.is_empty() {
        return Ok(HashMap::new());
    }
    let rowids = serde_json::to_string(&kept.iter().map(|row| row.0).collect::<Vec<_>>()).map_err(
        |error| StorageError::Failed {
            what: error.to_string(),
        },
    )?;
    let mut statement = index
        .prepare(&format!(
            "SELECT rowid, {} FROM {table}
             WHERE {table} MATCH ?1 AND +rowid IN (SELECT value FROM json_each(?2))",
            snippet::snippet_sql(table, 2)
        ))
        .map_err(failed)?;
    let rows = statement
        .query_map(params![expression, rowids], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                snippet::segments(&row.get::<_, Option<String>>(1)?.unwrap_or_default()),
            ))
        })
        .map_err(failed)?;
    rows.map(|row| row.map_err(failed)).collect()
}
