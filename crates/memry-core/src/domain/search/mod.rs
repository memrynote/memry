//! Full-text search and the incremental index that feeds it (T131, FR-053,
//! data-model §A.5).
//!
//! Two databases, one direction. `data.db` is the source of record; `index.db`
//! holds `fts_notes`, `fts_tasks` and `fts_inbox` ([`inbox`]) and is **rebuildable by definition**
//! (§A.1). Nothing here is the only copy of anything: delete `index.db` and
//! [`reindex`] rebuilds every row of it from `data.db`, which is what
//! [`crate::storage::index_db`] already assumes when it throws the file away.
//!
//! ## The ranking weights are the contract
//!
//! `bm25(fts_notes, 0.0, 2.0, 1.0, 1.0)` and
//! `bm25(fts_tasks, 0.0, 2.0, 1.0, 1.0)`, with the column order the migration
//! writes, are what FR-053 means by "the same ranking function desktop uses".
//! They are not a tuning knob and they are deliberately not configurable: a
//! different weight vector produces a different order for the same corpus and
//! fails the requirement. bm25 returns a **negative** score, more negative for
//! a better match, so every query here orders ascending.
//!
//! FR-053 claims the ranking *function*, not identical ordering: desktop
//! indexes markdown and this core indexes `extract_text` output (§A.5), and
//! those are not the same bytes.
//!
//! ## The query grammar
//!
//! [`query::parse`] turns the search box text into the `MATCH` expression:
//! prefix words, `"exact phrases"` and uppercase `AND` / `OR` / `NOT`, as
//! desktop does. It builds the expression from parsed tokens and never passes
//! user text through, so no input raises an FTS5 syntax error. A string with no
//! searchable term returns no hits without touching SQL. A plain multi-word
//! query on notes and journals also sorts the rows holding its words side by
//! side first, then by bm25.
//!
//! ## Typos and other names
//!
//! A type (notes, journals, tasks, inbox) with fewer than three hits also gets the
//! titles [`fuzzy`] matches, after its body hits and without a snippet, as
//! desktop's fallback adds them. Notes and journals then take their alias
//! matches ([`names`]). Each hit says which of the three found it. A query
//! with an operator or a quoted phrase gets neither fallback: `NOT` excludes
//! by body text a title match cannot see, and a phrase asks for exact words.
//!
//! ## Groups and filters
//!
//! [`search`] answers in desktop's four groups (notes, journals, tasks,
//! inbox), each capped at the limit on its own. [`SearchFilter`] narrows the
//! types, the modified date and the tags ([`filter`]), and every hit of a group
//! passes it, fuzzy and alias hits included.
//!
//! ## Nothing is dropped quietly
//!
//! A row whose payload will not parse is a **hard error**, never a skipped
//! row, and no query here uses `filter_map`: a search that silently omits a
//! note it could not read tells the user the note does not exist, which is
//! indistinguishable from having lost it. The one exception is a row the apply
//! path already recorded as corrupt (`sync_items.corrupt_reason`) — that
//! failure was reported loudly once already, so it is counted in
//! [`Reindexed::corrupt_skipped`] and not raised twice.
//!
//! The core owns no markdown here either. `content` comes from
//! `extract_text` over the body document (chapter 12 §12.1), which is the
//! core's only document-to-text operation; this module writes no second
//! extractor. A desktop note whose file the app has not fed into its empty
//! document yet is read, through the shell's vault-file reader, by the feed's
//! converter into a scratch document first ([`unfed_file`], #7697).

use std::collections::HashSet;

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::domain::file_text::FileTextOwner;
use crate::sync::attachments::queue::VaultFiles;

#[cfg(feature = "markdown")]
pub mod block_refs;
mod body_cache;
mod boundary_hash;
mod dirty_rowids;
#[cfg(feature = "markdown")]
mod embed_links;
mod filter;
pub(crate) mod fts_repair;
mod fuzzy;
pub mod grouped;
pub mod inbox;
mod links;
mod literal_links;
mod maintenance;
mod names;
pub mod opens;
pub mod pdf_highlights;
mod pdf_highlights_canvas;
#[cfg(feature = "markdown")]
pub mod portal_reads;
mod porter;
mod query;
mod ranked;
pub mod recents;
mod refresh;
mod reindex_pass;
mod reindex_plan;
pub mod semantic;
mod snippet;
pub(crate) mod source;
#[cfg(feature = "markdown")]
mod unfed_file;
mod watermarks;

pub use links::LinkChanges;
#[doc(hidden)]
pub use literal_links::steps as literal_link_steps;

pub(crate) use body_cache::{
    BodyVersions, NamespaceState, body_document, body_version, crdt_failed, hash_body_version,
};
pub use filter::{ModifiedRange, SearchFilter, SearchType};
pub use inbox::{INBOX_RANK, INBOX_WATERMARK_KEY};
pub use maintenance::{
    DATA_VERSION_KEY, NOTES_WATERMARK_KEY, Reindexed, STAMPS_KEY, TASKS_WATERMARK_KEY,
};
#[cfg(feature = "markdown")]
pub use refresh::refresh_note_text;
pub use refresh::{refresh_note_fts, refresh_tasks};
pub use reindex_pass::{
    BATCH_NOTES, BATCH_TIME, RESUME_KEY, ReindexPass, Step as ReindexStep, reindex, reindex_until,
};
pub(crate) use reindex_plan::SyncedAnchor;

/// Refreshes a single note/journal or inbox capture's FTS row without touching
/// `index_meta` watermarks.
pub fn refresh_owner_fts(
    data: &Connection,
    index: &Connection,
    files: Option<&dyn VaultFiles>,
    owner: &FileTextOwner,
    now_ms: i64,
) -> Result<(), StorageError> {
    crate::domain::file_text::validate_owner(owner)?;
    match owner {
        FileTextOwner::Note { id } => refresh_note_fts(data, index, files, id, now_ms),
        FileTextOwner::Inbox { id } => inbox::upsert(data, index, id),
    }
}
pub use snippet::SnippetSegment;
#[doc(hidden)]
pub use snippet::snippet_tokens_scanned;

/// The `fts_notes` ranking expression. Part of the contract (§A.5).
pub const NOTES_RANK: &str = "bm25(fts_notes, 0.0, 2.0, 1.0, 1.0)";
/// The `fts_tasks` ranking expression. Part of the contract (§A.5).
pub const TASKS_RANK: &str = "bm25(fts_tasks, 0.0, 2.0, 1.0, 1.0)";

/// Desktop's `FUZZY_FALLBACK_THRESHOLD`: a type with fewer body hits than
/// this also gets fuzzy title matches.
const FUZZY_FALLBACK_BELOW: usize = 3;

/// What found a hit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum MatchKind {
    /// The full-text index: the title, body or tags hold the query.
    Body,
    /// The fuzzy title fallback: the title holds the query's characters in
    /// order, as a typo does.
    Fuzzy,
    /// One of the note's or journal day's aliases is or starts with the query.
    Alias,
    /// Only the on-device embedding found it: the note means what the query
    /// means without holding its words ([`semantic`]).
    Semantic,
}

/// What a hit is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HitKind {
    /// The row metadata comes from the note's `notes` row in `data.db`, read
    /// in the same per-hit lookup that drops tombstones (#4323). An empty
    /// string reads as `None`.
    Note {
        emoji: Option<String>,
        icon_color: Option<String>,
        folder_path: Option<String>,
    },
    /// Journals live in `fts_notes` beside notes and are told apart by the
    /// `date` on their `journal_entries` row (§A.5), which is the only place
    /// that date exists — `journal_entries` has no `title` column.
    Journal {
        date: String,
    },
    Task,
    /// An inbox capture in any state (#4320).
    Inbox,
}

/// One result, already ranked.
#[derive(Debug, Clone, PartialEq)]
pub struct SearchHit {
    pub id: String,
    pub title: String,
    pub kind: HitKind,
    /// A per-kind diagnostic value; the order is the ranking. The bm25 score
    /// for a body hit, negative and more negative for a better match. Zero
    /// for a fuzzy or alias hit, and the cosine for a semantic hit.
    pub score: f64,
    /// The body window around the match (`content` for notes, journals and
    /// inbox captures, `description` for tasks), empty when that column is, and for a fuzzy,
    /// alias or semantic hit.
    pub snippet: Vec<SnippetSegment>,
    pub match_kind: MatchKind,
    /// The alias the query matched, when the hit's title does not hold it.
    pub matched_name: Option<String>,
}

/// The four result groups of one search. Each is ranked on its own: a bm25
/// score is relative to the table it was computed over, so a note score and a
/// task score are not comparable and the groups are never interleaved.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Groups {
    pub notes: Vec<SearchHit>,
    pub journals: Vec<SearchHit>,
    pub tasks: Vec<SearchHit>,
    pub inbox: Vec<SearchHit>,
}

/// Searches every type `filter` wants, at most `limit` hits per group, as
/// desktop's `searchAll` does.
///
/// `data` is consulted for every hit, so a tombstone applied since the last
/// [`reindex`] cannot surface: the index is allowed to be stale, the answer is
/// not. That can return fewer than `limit` hits, which is the correct trade.
pub fn search(
    data: &Connection,
    index: &Connection,
    query: &str,
    filter: &SearchFilter,
    limit: usize,
) -> Result<Groups, StorageError> {
    let mut groups = Groups::default();
    let wants_notes = filter.wants(SearchType::Note);
    let wants_journals = filter.wants(SearchType::Journal);
    if wants_notes && wants_journals {
        let (notes, journals) = ranked::search_notes_and_journals(
            data, index, query, filter, None, None, limit, limit,
        )?;
        groups.notes = notes;
        groups.journals = journals;
    } else if wants_notes {
        groups.notes = search_type(data, index, query, filter, SearchType::Note, None, limit)?;
    } else if wants_journals {
        groups.journals =
            search_type(data, index, query, filter, SearchType::Journal, None, limit)?;
    }
    if filter.wants(SearchType::Task) {
        groups.tasks = search_type(data, index, query, filter, SearchType::Task, None, limit)?;
    }
    if filter.wants(SearchType::Inbox) {
        groups.inbox = search_type(data, index, query, filter, SearchType::Inbox, None, limit)?;
    }
    Ok(groups)
}

use ranked::search_notes_and_journals;

/// One group: the index's hits the filter keeps, then fuzzy title matches
/// when fewer than three are left, then, for notes and journals, alias
/// matches. A query with operators or a quoted phrase takes the index's hits
/// alone, and one with no searchable term finds nothing.
///
/// The index query and the alias leg read the first 500 UTF-16 units of `raw`
/// (`query::truncated`), and the fuzzy fallback reads all of it, as desktop's
/// do (`search.ts:554,605,632,644`).
///
/// `only`, when set, holds the ids the group may return. Unlike the filter's
/// date and tags it narrows the index query itself, so `limit` counts the rows
/// it keeps (desktop's note file type filter, `search.ts:93-101,120`).
pub(super) fn search_type(
    data: &Connection,
    index: &Connection,
    raw: &str,
    filter: &SearchFilter,
    kind: SearchType,
    only: Option<&HashSet<String>>,
    limit: usize,
) -> Result<Vec<SearchHit>, StorageError> {
    let cut = query::truncated(raw);
    let Some(query) = query::parse(cut) else {
        return Ok(Vec::new());
    };
    let kept = filter.kept(data, kind)?;
    let keeps = |id: &str| {
        kept.as_ref().is_none_or(|kept| kept.contains(id))
            && only.is_none_or(|only| only.contains(id))
    };
    let mut hits = ranked::body_hits(data, index, &query, kind, only, filter.fetch_limit(limit))?;
    hits.retain(|hit| keeps(&hit.id));
    hits.truncate(limit);
    if query.explicit {
        return Ok(hits);
    }
    // A type with no live items has no titles to match, and journals share
    // `fts_notes` with every note: skip reading the whole table for nothing.
    let live = if hits.len() < FUZZY_FALLBACK_BELOW {
        live_ids(data, item_type(kind))?
    } else {
        HashSet::new()
    };
    if !live.is_empty() {
        let candidates: Vec<_> = titles(index, table(kind))?
            .into_iter()
            .filter(|(id, _)| live.contains(id) && keeps(id))
            .collect();
        append_fuzzy(data, &mut hits, raw, limit, &candidates, kind)?;
    }
    match kind {
        SearchType::Note | SearchType::Journal => {
            names::merge_aliases(data, index, cut, hits, kind, limit, &keeps)
        }
        SearchType::Task | SearchType::Inbox => Ok(hits),
    }
}

/// The FTS table holding `kind`. Journals live in `fts_notes` beside notes.
fn table(kind: SearchType) -> &'static str {
    match kind {
        SearchType::Note | SearchType::Journal => "fts_notes",
        SearchType::Task => "fts_tasks",
        SearchType::Inbox => "fts_inbox",
    }
}

/// `kind`'s `sync_items.item_type`.
fn item_type(kind: SearchType) -> &'static str {
    match kind {
        SearchType::Note => "note",
        SearchType::Journal => "journal",
        SearchType::Task => "task",
        SearchType::Inbox => "inbox",
    }
}

/// The hit's kind when `data.db` holds it live as a `kind`, else `None`.
fn hit_kind(
    data: &Connection,
    kind: SearchType,
    id: &str,
) -> Result<Option<HitKind>, StorageError> {
    Ok(match kind {
        SearchType::Note | SearchType::Journal => note_kind(data, id)?
            .filter(|hit| matches!(hit, HitKind::Journal { .. }) == (kind == SearchType::Journal)),
        SearchType::Task => is_live(data, "task", id)?.then_some(HitKind::Task),
        SearchType::Inbox => is_live(data, "inbox", id)?.then_some(HitKind::Inbox),
    })
}

/// Desktop's fuzzy fallback for one group: the best `limit` title matches over
/// `candidates`, less the hits already listed, appended until the group holds
/// `limit`.
fn append_fuzzy(
    data: &Connection,
    hits: &mut Vec<SearchHit>,
    query: &str,
    limit: usize,
    candidates: &[(String, String)],
    kind: SearchType,
) -> Result<(), StorageError> {
    let ranked = fuzzy::rank(
        query,
        candidates.iter().map(|(_, title)| title.as_str()),
        limit,
    );
    for (at, _) in ranked {
        let (id, title) = &candidates[at];
        if hits.len() >= limit {
            break;
        }
        if hits.iter().any(|hit| &hit.id == id) {
            continue;
        }
        let Some(kind) = hit_kind(data, kind, id)? else {
            continue;
        };
        hits.push(SearchHit {
            id: id.clone(),
            title: title.clone(),
            kind,
            score: 0.0,
            snippet: Vec::new(),
            match_kind: MatchKind::Fuzzy,
            matched_name: None,
        });
    }
    Ok(())
}

/// Every id and title in one FTS table, read directly from its shadow content
/// table so SQLite skips the large `c2` body column and FTS5 virtual table overhead.
fn titles(index: &Connection, table: &str) -> Result<Vec<(String, String)>, StorageError> {
    let mut statement = index
        .prepare(&format!("SELECT c0, c1 FROM {table}_content"))
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?.unwrap_or_default(),
            ))
        })
        .map_err(failed)?;
    rows.map(|row| row.map_err(failed)).collect()
}

/// The ids of one type `data.db` holds live.
fn live_ids(data: &Connection, item_type: &str) -> Result<HashSet<String>, StorageError> {
    let mut statement = data
        .prepare("SELECT item_id FROM sync_items WHERE item_type = ?1 AND deleted_at IS NULL")
        .map_err(failed)?;
    let rows = statement
        .query_map(params![item_type], |row| row.get::<_, String>(0))
        .map_err(failed)?;
    rows.map(|row| row.map_err(failed)).collect()
}

/// `Note` with its emoji and folder, or `Journal` with its date, or `None`
/// when `data.db` says the item is gone and the index has not caught up.
fn note_kind(data: &Connection, id: &str) -> Result<Option<HitKind>, StorageError> {
    if !is_live(data, "journal", id)? {
        if !is_live(data, "note", id)? {
            return Ok(None);
        }
        let (emoji, folder_path) = data
            .query_row(
                "SELECT emoji, folder_path FROM notes WHERE id = ?1",
                params![id],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                    ))
                },
            )
            .optional()
            .map_err(failed)?
            .unwrap_or_default();
        let icon_color = match data.query_row(
            "SELECT icon_color FROM item_icon_colors WHERE item_type = 'note' AND item_id = ?1",
            params![id],
            |row| row.get::<_, String>(0),
        ) {
            Ok(color) => Some(color),
            Err(rusqlite::Error::QueryReturnedNoRows) => None,
            Err(rusqlite::Error::SqliteFailure(_, Some(ref msg)))
                if msg.contains("no such table") =>
            {
                None
            }
            Err(error) => return Err(failed(error)),
        };
        let present = |value: Option<String>| value.filter(|value| !value.is_empty());
        return Ok(Some(HitKind::Note {
            emoji: present(emoji),
            icon_color: present(icon_color),
            folder_path: present(folder_path),
        }));
    }
    let date = data
        .query_row(
            "SELECT date FROM journal_entries WHERE id = ?1",
            params![id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(failed)?
        .flatten()
        .unwrap_or_default();
    Ok(Some(HitKind::Journal { date }))
}

fn is_live(data: &Connection, item_type: &str, item_id: &str) -> Result<bool, StorageError> {
    data.query_row(
        "SELECT 1 FROM sync_items
         WHERE item_type = ?1 AND item_id = ?2 AND deleted_at IS NULL",
        params![item_type, item_id],
        |_| Ok(()),
    )
    .optional()
    .map_err(failed)
    .map(|row| row.is_some())
}

/// The one `rusqlite::Error` conversion both halves of this module use.
pub(crate) fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_weights_are_the_ones_the_chapter_names() {
        assert_eq!(NOTES_RANK, "bm25(fts_notes, 0.0, 2.0, 1.0, 1.0)");
        assert_eq!(TASKS_RANK, "bm25(fts_tasks, 0.0, 2.0, 1.0, 1.0)");
        assert_eq!(INBOX_RANK, "bm25(fts_inbox, 0.0, 3.0, 1.0, 1.0, 0.5)");
    }
}
