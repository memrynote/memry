//! Alias matches for note and journal search (#4319), after desktop's
//! `searchNoteNames` and `mergeNameHits` (`search-note-names.ts`).
//!
//! An alias is another name for a note or a journal day, kept in `data.db`
//! (`notes.aliases`, `journal_aliases.aliases`) and compared by [`name_key`],
//! as wiki links compare it. The whole query is one key: an alias equal to it
//! is an exact hit, one that starts with it a prefix hit. Exact hits lead the
//! list, a body hit the alias also found keeps its place and gains the alias
//! when its title does not already hold the query, and prefix hits follow the
//! rest. A hit names the alias it matched.

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension as _, params};

use super::{MatchKind, SearchHit, SearchType, failed, hit_kind};
use crate::api::errors::StorageError;
use crate::domain::notes::names::{name_key, parse_stored};

/// One alias the query names.
struct AliasHit {
    hit: SearchHit,
    exact: bool,
}

/// One group's `hits` (notes or journals) with that group's alias matches
/// `keeps` passes merged in, at most `limit`.
pub(super) fn merge_aliases(
    data: &Connection,
    index: &Connection,
    query: &str,
    hits: Vec<SearchHit>,
    kind: SearchType,
    limit: usize,
    keeps: &dyn Fn(&str) -> bool,
) -> Result<Vec<SearchHit>, StorageError> {
    let Some(key) = name_key(query) else {
        return Ok(hits);
    };
    let aliases = alias_hits(data, index, &key, kind, limit, keeps)?;
    if aliases.is_empty() {
        return Ok(hits);
    }
    let by_id: HashMap<&str, &AliasHit> = aliases
        .iter()
        .map(|alias| (alias.hit.id.as_str(), alias))
        .collect();
    let mut found: Vec<SearchHit> = hits
        .into_iter()
        .map(|mut hit| {
            let named = by_id.get(hit.id.as_str());
            let holds_query = name_key(&hit.title).is_some_and(|title| title.contains(&key));
            if let Some(alias) = named.filter(|_| !holds_query) {
                hit.matched_name.clone_from(&alias.hit.matched_name);
            }
            hit
        })
        .collect();
    let exact: Vec<SearchHit> = aliases
        .iter()
        .filter(|alias| alias.exact)
        .map(
            |alias| match found.iter().position(|hit| hit.id == alias.hit.id) {
                Some(at) => found.remove(at),
                None => alias.hit.clone(),
            },
        )
        .collect();
    let exact_ids: HashSet<String> = exact.iter().map(|hit| hit.id.clone()).collect();
    let prefix: Vec<SearchHit> = aliases
        .into_iter()
        .filter(|alias| {
            !exact_ids.contains(&alias.hit.id) && !found.iter().any(|hit| hit.id == alias.hit.id)
        })
        .map(|alias| alias.hit)
        .collect();

    let mut merged: Vec<SearchHit> = exact.into_iter().chain(found).chain(prefix).collect();
    merged.truncate(limit);
    Ok(merged)
}

/// Every live item of `kind` (a note or a journal day) that `keeps` passes,
/// with an alias starting with `key`: exact first, then the shortest alias,
/// then by id, one hit per item, at most `limit`. An item the index has no row
/// for yet is left out, as desktop's join over its index leaves it out.
fn alias_hits(
    data: &Connection,
    index: &Connection,
    key: &str,
    kind: SearchType,
    limit: usize,
    keeps: &dyn Fn(&str) -> bool,
) -> Result<Vec<AliasHit>, StorageError> {
    let mut named: Vec<(bool, usize, String, String)> = Vec::new();
    for (id, aliases) in stored_aliases(data, kind)? {
        for alias in aliases {
            let Some(alias_key) = name_key(&alias) else {
                continue;
            };
            if alias_key.starts_with(key) {
                named.push((
                    alias_key == key,
                    alias_key.chars().count(),
                    id.clone(),
                    alias,
                ));
            }
        }
    }
    named.sort_by(|a, b| (!a.0, a.1, &a.2).cmp(&(!b.0, b.1, &b.2)));

    let mut seen = HashSet::new();
    let mut hits = Vec::new();
    for (exact, _, id, alias) in named {
        if hits.len() >= limit {
            break;
        }
        if !keeps(&id) || !seen.insert(id.clone()) {
            continue;
        }
        let Some(kind) = hit_kind(data, kind, &id)? else {
            continue;
        };
        // `fts_notes.id` is UNINDEXED; seek `c0` via `idx_fts_notes_content_id` (index migration 0016).
        let title: Option<Option<String>> = index
            .prepare_cached("SELECT c1 FROM fts_notes_content WHERE c0 = ?1 ORDER BY id LIMIT 1")
            .and_then(|mut stmt| stmt.query_row(params![&id], |row| row.get(0)).optional())
            .map_err(failed)?;
        let Some(title) = title else {
            continue;
        };
        hits.push(AliasHit {
            hit: SearchHit {
                id,
                title: title.unwrap_or_default(),
                kind,
                score: 0.0,
                snippet: Vec::new(),
                match_kind: MatchKind::Alias,
                matched_name: Some(alias),
            },
            exact,
        });
    }
    Ok(hits)
}

/// Each live note's, or each live journal day's, stored alias list. An
/// unreadable list is an error, not a note without aliases.
///
/// Both branches read migration 0065's partial covering indexes
/// (`idx_notes_live_aliases`, `idx_journal_aliases_nonnull`). `CROSS JOIN`
/// pins `journal_aliases` as the outer loop so sparse alias tables never scan
/// `journal_entries`.
fn stored_aliases(
    data: &Connection,
    kind: SearchType,
) -> Result<Vec<(String, Vec<String>)>, StorageError> {
    let sql = match kind {
        SearchType::Journal => {
            "SELECT j.id, a.aliases FROM journal_aliases a
             CROSS JOIN journal_entries j ON j.id = a.journal_id
             WHERE a.aliases IS NOT NULL AND j.deleted_at IS NULL"
        }
        _ => {
            "SELECT id, aliases FROM notes
             WHERE deleted_at IS NULL AND aliases IS NOT NULL"
        }
    };
    let mut statement = data.prepare_cached(sql).map_err(failed)?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })
        .map_err(failed)?;
    let mut out = Vec::new();
    for row in rows {
        let (id, raw) = row.map_err(failed)?;
        let aliases = parse_stored(raw).map_err(|error| StorageError::Failed {
            what: format!("`{id}` has unreadable `aliases`: {error}"),
        })?;
        out.push((id, aliases));
    }
    Ok(out)
}
