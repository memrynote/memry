//! The index leg of one group: an FTS table's best rows for a query.
//!
//! The rows are ranked over rowids alone. Reading `id` and `title` directly from
//! the FTS shadow content table (`{table}_content`) avoids the FTS5 virtual
//! table overhead and skips reading the body column (`c2`) until a row is kept.
//! Snippets are extracted in Rust over only the kept rows' body column, never
//! through FTS5 `snippet()` or a `+rowid IN` re-walk. Ties keep rowid order,
//! the order FTS5 yields matches in and a bounded sort kept them in.

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension as _, ToSql, params};

use crate::api::errors::StorageError;

use super::{
    FUZZY_FALLBACK_BELOW, INBOX_RANK, MatchKind, NOTES_RANK, SearchFilter, SearchHit, SearchType,
    SnippetSegment, TASKS_RANK, append_fuzzy, failed, hit_kind, live_ids, names, query, snippet,
    table, titles,
};

/// After skipping this many non-matching rows in `fts_notes` while searching
/// for a sparse subset (such as journals among thousands of notes), pre-scan
/// `(id, c0)` from `fts_notes_content` once so remaining skips happen in O(1)
/// RAM instead of one SQL seek per row.
const SKIP_BEFORE_ROWID_INDEX: usize = 64;

/// A kept candidate row before snippet extraction and liveness enrichment.
type KeptRow = (i64, String, String, f64);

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
    if limit == 0 {
        return Ok(Vec::new());
    }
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
    let content_table = format!("{table}_content");
    let mut row_meta = index
        .prepare_cached(&format!("SELECT c0, c1 FROM {content_table} WHERE id = ?1"))
        .map_err(failed)?;

    let mut kept = Vec::new();
    let mut skipped = 0usize;
    let mut allowed_rowids: Option<HashSet<i64>> = None;

    while kept.len() < limit {
        let Some(ranked_row) = rows.next().map_err(failed)? else {
            break;
        };
        let rowid: i64 = ranked_row.get(0).map_err(failed)?;
        if let Some(ref allowed) = allowed_rowids
            && !allowed.contains(&rowid)
        {
            continue;
        }
        let score: f64 = ranked_row.get(1).map_err(failed)?;
        let Some((id, title)) = read_id_title(&mut row_meta, rowid)? else {
            continue;
        };
        let wanted = journals
            .as_ref()
            .is_none_or(|journals| journals.contains(&id) == (kind == SearchType::Journal))
            && only.is_none_or(|only| only.contains(&id));
        if wanted {
            kept.push((rowid, id, title, score));
        } else {
            skipped += 1;
            if skipped == SKIP_BEFORE_ROWID_INDEX && allowed_rowids.is_none() {
                allowed_rowids = precompute_allowed_rowids(
                    index,
                    &content_table,
                    journals.as_ref(),
                    kind == SearchType::Journal,
                    only,
                )?;
            }
        }
    }

    let matcher = snippet::SnippetMatcher::new(query);
    let mut snippets = fetch_snippets(index, &content_table, &matcher, &kept)?;
    drop(rows);

    finish_hits(data, kind, kept, &mut snippets)
}

/// Shared single-pass search for `Note` and `Journal` over `fts_notes`: runs
/// `bm25(fts_notes)` once, queries `live_ids("journal")` once, and scans
/// `fts_notes_content` titles once if either group triggers fuzzy fallback.
#[allow(clippy::too_many_arguments)]
pub(super) fn search_notes_and_journals(
    data: &Connection,
    index: &Connection,
    raw: &str,
    filter: &SearchFilter,
    note_only: Option<&HashSet<String>>,
    journal_only: Option<&HashSet<String>>,
    note_limit: usize,
    journal_limit: usize,
) -> Result<(Vec<SearchHit>, Vec<SearchHit>), StorageError> {
    let cut = query::truncated(raw);
    let Some(query) = query::parse(cut) else {
        return Ok((Vec::new(), Vec::new()));
    };
    let note_kept = filter.kept(data, SearchType::Note)?;
    let journal_kept = filter.kept(data, SearchType::Journal)?;
    let keeps_note = |id: &str| {
        note_kept.as_ref().is_none_or(|kept| kept.contains(id))
            && note_only.is_none_or(|only| only.contains(id))
    };
    let keeps_journal = |id: &str| {
        journal_kept.as_ref().is_none_or(|kept| kept.contains(id))
            && journal_only.is_none_or(|only| only.contains(id))
    };

    let live_journals = live_ids(data, "journal")?;
    let (mut note_hits, mut journal_hits) = body_hits_notes_and_journals(
        data,
        index,
        &query,
        &live_journals,
        note_only,
        journal_only,
        filter.fetch_limit(note_limit),
        filter.fetch_limit(journal_limit),
    )?;
    note_hits.retain(|hit| keeps_note(&hit.id));
    note_hits.truncate(note_limit);
    journal_hits.retain(|hit| keeps_journal(&hit.id));
    journal_hits.truncate(journal_limit);

    if query.explicit {
        return Ok((note_hits, journal_hits));
    }

    let need_note_fuzzy = note_limit > 0 && note_hits.len() < FUZZY_FALLBACK_BELOW;
    let need_journal_fuzzy =
        journal_limit > 0 && journal_hits.len() < FUZZY_FALLBACK_BELOW && !live_journals.is_empty();
    let live_notes = if need_note_fuzzy {
        live_ids(data, "note")?
    } else {
        HashSet::new()
    };
    let do_note_fuzzy = need_note_fuzzy && !live_notes.is_empty();

    if do_note_fuzzy || need_journal_fuzzy {
        let (mut note_candidates, mut journal_candidates) = (Vec::new(), Vec::new());
        for (id, title) in titles(index, "fts_notes")? {
            if do_note_fuzzy && live_notes.contains(&id) && keeps_note(&id) {
                note_candidates.push((id, title));
            } else if need_journal_fuzzy && live_journals.contains(&id) && keeps_journal(&id) {
                journal_candidates.push((id, title));
            }
        }
        if do_note_fuzzy {
            append_fuzzy(
                data,
                &mut note_hits,
                raw,
                note_limit,
                &note_candidates,
                SearchType::Note,
            )?;
        }
        if need_journal_fuzzy {
            append_fuzzy(
                data,
                &mut journal_hits,
                raw,
                journal_limit,
                &journal_candidates,
                SearchType::Journal,
            )?;
        }
    }

    let note_hits = names::merge_aliases(
        data,
        index,
        cut,
        note_hits,
        SearchType::Note,
        note_limit,
        &keeps_note,
    )?;
    let journal_hits = names::merge_aliases(
        data,
        index,
        cut,
        journal_hits,
        SearchType::Journal,
        journal_limit,
        &keeps_journal,
    )?;
    Ok((note_hits, journal_hits))
}

/// Single-pass FTS5 ranking over shared `fts_notes` for both notes and
/// journals, avoiding running `bm25(fts_notes)` twice.
#[allow(clippy::too_many_arguments)]
fn body_hits_notes_and_journals(
    data: &Connection,
    index: &Connection,
    query: &query::FtsQuery,
    journals: &HashSet<String>,
    note_only: Option<&HashSet<String>>,
    journal_only: Option<&HashSet<String>>,
    note_limit: usize,
    journal_limit: usize,
) -> Result<(Vec<SearchHit>, Vec<SearchHit>), StorageError> {
    let want_journals = journal_limit > 0 && !journals.is_empty();
    let effective_journal_limit = if want_journals { journal_limit } else { 0 };
    if note_limit == 0 && effective_journal_limit == 0 {
        return Ok((Vec::new(), Vec::new()));
    }

    let mut parameters: Vec<&dyn ToSql> = vec![&query.expression];
    let mut phrase_first = "";
    if let Some(phrase) = query.phrase.as_ref() {
        parameters.push(phrase);
        phrase_first = "rowid NOT IN (SELECT rowid FROM fts_notes WHERE fts_notes MATCH ?2),";
    }
    let mut ranked = index
        .prepare(&format!(
            "SELECT rowid, {NOTES_RANK} AS score FROM fts_notes WHERE fts_notes MATCH ?1
             ORDER BY {phrase_first} score, rowid"
        ))
        .map_err(failed)?;
    let mut rows = ranked.query(parameters.as_slice()).map_err(failed)?;
    let mut row_meta = index
        .prepare_cached("SELECT c0, c1 FROM fts_notes_content WHERE id = ?1")
        .map_err(failed)?;

    let mut kept_notes = Vec::new();
    let mut kept_journals = Vec::new();
    let mut skipped_for_remaining = 0usize;
    let mut allowed_rowids: Option<HashSet<i64>> = None;

    while kept_notes.len() < note_limit || kept_journals.len() < effective_journal_limit {
        let Some(ranked_row) = rows.next().map_err(failed)? else {
            break;
        };
        let rowid: i64 = ranked_row.get(0).map_err(failed)?;
        if let Some(ref allowed) = allowed_rowids
            && !allowed.contains(&rowid)
        {
            continue;
        }
        let score: f64 = ranked_row.get(1).map_err(failed)?;
        let Some((id, title)) = read_id_title(&mut row_meta, rowid)? else {
            continue;
        };
        let is_journal = journals.contains(&id);
        let took = if is_journal {
            if kept_journals.len() < effective_journal_limit
                && journal_only.is_none_or(|only| only.contains(&id))
            {
                kept_journals.push((rowid, id, title, score));
                true
            } else {
                false
            }
        } else if kept_notes.len() < note_limit && note_only.is_none_or(|only| only.contains(&id)) {
            kept_notes.push((rowid, id, title, score));
            true
        } else {
            false
        };

        if !took {
            skipped_for_remaining += 1;
            if skipped_for_remaining == SKIP_BEFORE_ROWID_INDEX && allowed_rowids.is_none() {
                let need_notes = kept_notes.len() < note_limit;
                let need_journals = kept_journals.len() < effective_journal_limit;
                if need_journals && !need_notes {
                    allowed_rowids = precompute_allowed_rowids(
                        index,
                        "fts_notes_content",
                        Some(journals),
                        true,
                        journal_only,
                    )?;
                } else if need_notes && !need_journals && note_only.is_some() {
                    allowed_rowids = precompute_allowed_rowids(
                        index,
                        "fts_notes_content",
                        Some(journals),
                        false,
                        note_only,
                    )?;
                }
            }
        }
    }

    let matcher = snippet::SnippetMatcher::new(query);
    let mut note_snippets = fetch_snippets(index, "fts_notes_content", &matcher, &kept_notes)?;
    let mut journal_snippets =
        fetch_snippets(index, "fts_notes_content", &matcher, &kept_journals)?;
    drop(rows);

    let notes = finish_hits(data, SearchType::Note, kept_notes, &mut note_snippets)?;
    let journal_hits = finish_hits(
        data,
        SearchType::Journal,
        kept_journals,
        &mut journal_snippets,
    )?;
    Ok((notes, journal_hits))
}

fn read_id_title(
    stmt: &mut rusqlite::CachedStatement<'_>,
    rowid: i64,
) -> Result<Option<(String, String)>, StorageError> {
    // The title is read null-tolerantly. Nothing this module inserts writes a
    // NULL there, but an index written by another build might, and a NULL title
    // is a hit with no label rather than a lost note.
    stmt.query_row(params![rowid], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, Option<String>>(1)?.unwrap_or_default(),
        ))
    })
    .optional()
    .map_err(failed)
}

/// Scans `(id, c0)` once from `{content_table}` (skipping the large `c2` body
/// column) to build the exact set of rowids eligible for the remaining target
/// bucket, or `None` if no selective filter applies.
fn precompute_allowed_rowids(
    index: &Connection,
    content_table: &str,
    journals: Option<&HashSet<String>>,
    want_journal: bool,
    only: Option<&HashSet<String>>,
) -> Result<Option<HashSet<i64>>, StorageError> {
    if !want_journal && only.is_none() {
        return Ok(None);
    }
    let mut stmt = index
        .prepare_cached(&format!("SELECT id, c0 FROM {content_table}"))
        .map_err(failed)?;
    let mut rows = stmt.query([]).map_err(failed)?;
    let mut allowed = HashSet::new();
    while let Some(row) = rows.next().map_err(failed)? {
        let rowid: i64 = row.get(0).map_err(failed)?;
        let id = row.get_ref(1).map_err(failed)?.as_str().unwrap_or("");
        let matches_kind = journals.is_none_or(|j| j.contains(id) == want_journal);
        if matches_kind && only.is_none_or(|o| o.contains(id)) {
            allowed.insert(rowid);
        }
    }
    Ok(Some(allowed))
}

/// Fetches only the kept rows' body column (`c2`) by primary key `id = ?1` and
/// computes bounded snippets in Rust. Never runs FTS5 `snippet()` or `+rowid IN`.
fn fetch_snippets(
    index: &Connection,
    content_table: &str,
    matcher: &snippet::SnippetMatcher,
    kept: &[KeptRow],
) -> Result<HashMap<i64, Vec<SnippetSegment>>, StorageError> {
    if kept.is_empty() {
        return Ok(HashMap::new());
    }
    let mut stmt = index
        .prepare_cached(&format!("SELECT c2 FROM {content_table} WHERE id = ?1"))
        .map_err(failed)?;
    let mut out = HashMap::with_capacity(kept.len());
    for &(rowid, _, _, _) in kept {
        let segments = stmt
            .query_row(params![rowid], |row| {
                let body = row.get_ref(0)?.as_str().unwrap_or("");
                Ok(matcher.extract(body))
            })
            .optional()
            .map_err(failed)?
            .unwrap_or_default();
        out.insert(rowid, segments);
    }
    Ok(out)
}

fn finish_hits(
    data: &Connection,
    kind: SearchType,
    kept: Vec<KeptRow>,
    snippets: &mut HashMap<i64, Vec<SnippetSegment>>,
) -> Result<Vec<SearchHit>, StorageError> {
    let mut hits = Vec::with_capacity(kept.len());
    for (rowid, id, title, score) in kept {
        let Some(hit_kind) = hit_kind(data, kind, &id)? else {
            continue;
        };
        hits.push(SearchHit {
            id,
            title,
            kind: hit_kind,
            score,
            snippet: snippets.remove(&rowid).unwrap_or_default(),
            match_kind: MatchKind::Body,
            matched_name: None,
        });
    }
    Ok(hits)
}
