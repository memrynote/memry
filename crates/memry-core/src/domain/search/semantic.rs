//! The semantic leg of search (#4505) and its fusion with the FTS groups, as
//! desktop does it in `search/semantic.ts` and `search-semantic-merge.ts`.
//!
//! A note is as near as its nearest window. Desktop reads the 30 nearest head
//! vectors (`vec_notes`) and the 30 nearest later chunks (`vec_note_chunks`)
//! before collapsing to one hit per note, so a note with many near chunks
//! cannot crowd the others out; window 0 here is desktop's head vector.

use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};

use rusqlite::{Connection, OptionalExtension as _, params};

use super::{Groups, MatchKind, SearchFilter, SearchHit, SearchType, failed, hit_kind, query};
use crate::api::errors::StorageError;
use crate::domain::journal_rules::js_trim;
use crate::semantic::Vector;
use crate::storage::vector_db::{VectorBytes, VectorStore};

/// UTF-16 units of the query, trimmed as JavaScript's `trim` does.
pub const MIN_QUERY_LENGTH: usize = 3;
/// Per window class, before collapsing to one hit per note.
pub const NEIGHBOURS: usize = 30;
/// Desktop's `EMBEDDING_QUERY_SIMILARITY_FLOOR`, owned by
/// [`super::grouped::semantic::QUERY_SIMILARITY_FLOOR`]. Narrowing that f64 gives the
/// same f32 as the literal `0.725_f32`; widening this one instead would move the
/// palette's boundary off JavaScript's double.
pub const QUERY_FLOOR: f32 = super::grouped::semantic::QUERY_SIMILARITY_FLOOR as f32;
/// Cormack et al. 2009: ranks are fused, never scores.
const RRF_K: f64 = 60.0;

/// Whether `query` takes the semantic leg at all: three units or more, a
/// searchable term, and no operator. `AND`, `OR`, `NOT` and a quoted phrase
/// ask for literal matches, not meaning.
pub fn wants_semantic(query: &str) -> bool {
    let trimmed = js_trim(query);
    trimmed.encode_utf16().count() >= MIN_QUERY_LENGTH
        && query::parse(trimmed).is_some()
        && !has_operators(trimmed)
}

/// Desktop's `/\b(AND|OR|NOT)\b/` and `/"[^"]+"/`.
fn has_operators(query: &str) -> bool {
    let operator = query
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .any(|word| matches!(word, "AND" | "OR" | "NOT"));
    let segments: Vec<&str> = query.split('"').collect();
    let phrase = segments.len() > 2
        && segments[1..segments.len() - 1]
            .iter()
            .any(|inside| !inside.is_empty());
    operator || phrase
}

#[derive(Debug, Clone, PartialEq)]
pub struct SemanticHit {
    pub note_id: String,
    pub cosine: f32,
}

/// Heap entry ordered so the *worst* candidate in the top-`NEIGHBOURS` window
/// sits at the top of Rust's max-heap: lowest cosine first, then largest
/// `note_id` (matching the final tie-break where smaller `note_id` wins).
#[derive(Debug, Clone)]
struct WorstFirst {
    cosine: f32,
    note_id: String,
}

impl PartialEq for WorstFirst {
    fn eq(&self, other: &Self) -> bool {
        self.cosine.to_bits() == other.cosine.to_bits() && self.note_id == other.note_id
    }
}

impl Eq for WorstFirst {}

impl Ord for WorstFirst {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .cosine
            .total_cmp(&self.cosine)
            .then_with(|| self.note_id.cmp(&other.note_id))
    }
}

impl PartialOrd for WorstFirst {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn push_top_k(heap: &mut BinaryHeap<WorstFirst>, cosine: f32, note_id: &str) {
    if heap.len() < NEIGHBOURS {
        heap.push(WorstFirst {
            cosine,
            note_id: note_id.to_owned(),
        });
        return;
    }
    let Some(mut worst) = heap.peek_mut() else {
        return;
    };
    let better = match cosine.total_cmp(&worst.cosine) {
        Ordering::Greater => true,
        Ordering::Less => false,
        Ordering::Equal => note_id < worst.note_id.as_str(),
    };
    if better {
        worst.cosine = cosine;
        worst.note_id.clear();
        worst.note_id.push_str(note_id);
    }
}

/// Bounded streaming accumulator for [`nearest_in`] and [`nearest`]. Keeps at
/// most [`NEIGHBOURS`] head windows and [`NEIGHBOURS`] chunk windows live at
/// once, regardless of vault size.
struct Nearest<'q> {
    query: &'q Vector,
    heads: BinaryHeap<WorstFirst>,
    chunks: BinaryHeap<WorstFirst>,
}

impl<'q> Nearest<'q> {
    fn new(query: &'q Vector) -> Self {
        Self {
            query,
            heads: BinaryHeap::with_capacity(NEIGHBOURS),
            chunks: BinaryHeap::with_capacity(NEIGHBOURS),
        }
    }

    fn push(&mut self, note_id: &str, window: u32, bytes: &[u8]) -> Result<(), StorageError> {
        let cosine = self
            .query
            .dot_le_bytes(bytes)
            .ok_or_else(|| StorageError::Failed {
                what: format!("vectors.db holds an unreadable vector for {note_id}"),
            })?;
        if cosine.is_nan() || cosine < QUERY_FLOOR {
            return Ok(());
        }
        let heap = if window == 0 {
            &mut self.heads
        } else {
            &mut self.chunks
        };
        push_top_k(heap, cosine, note_id);
        Ok(())
    }

    fn finish(self) -> Vec<SemanticHit> {
        let mut best: HashMap<String, f32> = HashMap::with_capacity(NEIGHBOURS);
        for heap in [self.heads, self.chunks] {
            for hit in heap {
                let cosine = best.entry(hit.note_id).or_insert(hit.cosine);
                *cosine = cosine.max(hit.cosine);
            }
        }
        let mut hits: Vec<SemanticHit> = best
            .into_iter()
            .map(|(note_id, cosine)| SemanticHit { note_id, cosine })
            .collect();
        hits.sort_by(|a, b| {
            b.cosine
                .total_cmp(&a.cosine)
                .then_with(|| a.note_id.cmp(&b.note_id))
        });
        hits.truncate(NEIGHBOURS);
        hits
    }
}

/// Streams every stored window for `vector_key` directly from `store` into a
/// bounded top-[`NEIGHBOURS`] collector, keeping peak heap independent of vault
/// size. A row that does not decode fails the leg, and search answers from FTS
/// alone.
pub fn nearest_in(
    store: &VectorStore<'_>,
    vector_key: &str,
    query: &Vector,
) -> Result<Vec<SemanticHit>, StorageError> {
    let mut collector = Nearest::new(query);
    store.scan_each(vector_key, |note_id, window, bytes| {
        collector.push(note_id, window, bytes)
    })?;
    Ok(collector.finish())
}

/// The notes nearest `query`, best first, at most [`NEIGHBOURS`], each at or
/// above [`QUERY_FLOOR`] by its best window. `rows` is every stored window as
/// `(note_id, window, embedding)`. A row that does not decode fails the leg,
/// and search answers from FTS alone.
pub fn nearest(
    query: &Vector,
    rows: Vec<(String, u32, VectorBytes)>,
) -> Result<Vec<SemanticHit>, StorageError> {
    let mut collector = Nearest::new(query);
    for (note_id, window, bytes) in rows {
        collector.push(&note_id, window, &bytes)?;
    }
    Ok(collector.finish())
}

/// Fuses `hits` into the notes and journals groups by Reciprocal Rank Fusion.
/// An item both legs found keeps its FTS row and sums both terms. An item only
/// the vectors found joins as [`MatchKind::Semantic`] with an empty snippet and
/// its cosine as the score, if `data.db` holds it live and the filter keeps it.
/// Ties keep FTS order, then semantic order. Tasks and inbox pass through.
pub fn fuse(
    data: &Connection,
    index: &Connection,
    groups: &mut Groups,
    hits: &[SemanticHit],
    filter: &SearchFilter,
    limit: usize,
) -> Result<(), StorageError> {
    if hits.is_empty() {
        return Ok(());
    }
    for kind in [SearchType::Note, SearchType::Journal] {
        if !filter.wants(kind) {
            continue;
        }
        let group = match kind {
            SearchType::Journal => &mut groups.journals,
            _ => &mut groups.notes,
        };
        let kept = filter.kept(data, kind)?;
        let mut ranked = Vec::new();
        for hit in hits {
            if kept
                .as_ref()
                .is_some_and(|kept| !kept.contains(&hit.note_id))
            {
                continue;
            }
            if group.iter().any(|listed| listed.id == hit.note_id) {
                ranked.push(Ranked::Listed(&hit.note_id));
            } else if let Some(row) = semantic_row(data, index, kind, hit)? {
                ranked.push(Ranked::New(row));
            }
        }
        *group = rrf(std::mem::take(group), ranked, limit);
    }
    Ok(())
}

enum Ranked<'a> {
    Listed(&'a str),
    New(SearchHit),
}

fn rrf(fts: Vec<SearchHit>, semantic: Vec<Ranked<'_>>, limit: usize) -> Vec<SearchHit> {
    if semantic.is_empty() {
        return fts;
    }
    let term = |rank: usize| 1.0 / (RRF_K + rank as f64 + 1.0);
    let mut fused: Vec<(SearchHit, f64)> = fts
        .into_iter()
        .enumerate()
        .map(|(rank, hit)| (hit, term(rank)))
        .collect();
    for (rank, ranked) in semantic.into_iter().enumerate() {
        match ranked {
            Ranked::Listed(id) => {
                if let Some((_, score)) = fused.iter_mut().find(|(hit, _)| hit.id == id) {
                    *score += term(rank);
                }
            }
            Ranked::New(hit) => fused.push((hit, term(rank))),
        }
    }
    fused.sort_by(|a, b| b.1.total_cmp(&a.1));
    fused.truncate(limit);
    fused.into_iter().map(|(hit, _)| hit).collect()
}

/// The row for a hit FTS did not list, titled from the index like an alias
/// hit. `None` when `data.db` no longer holds it live as a `kind`, or the index
/// has not caught up with it yet.
fn semantic_row(
    data: &Connection,
    index: &Connection,
    kind: SearchType,
    hit: &SemanticHit,
) -> Result<Option<SearchHit>, StorageError> {
    let Some(kind) = hit_kind(data, kind, &hit.note_id)? else {
        return Ok(None);
    };
    // `fts_notes.id` is UNINDEXED; seek `c0` via `idx_fts_notes_content_id` (index migration 0016).
    let title: Option<Option<String>> = index
        .prepare_cached("SELECT c1 FROM fts_notes_content WHERE c0 = ?1 ORDER BY id LIMIT 1")
        .and_then(|mut stmt| {
            stmt.query_row(params![&hit.note_id], |row| row.get(0))
                .optional()
        })
        .map_err(failed)?;
    Ok(title.map(|title| SearchHit {
        id: hit.note_id.clone(),
        title: title.unwrap_or_default(),
        kind,
        score: f64::from(hit.cosine),
        snippet: Vec::new(),
        match_kind: MatchKind::Semantic,
        matched_name: None,
    }))
}

#[cfg(test)]
#[path = "semantic_tests.rs"]
mod tests;
