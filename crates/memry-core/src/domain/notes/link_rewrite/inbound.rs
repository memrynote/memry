//! Bulk inbound wiki-link discovery and single-transaction rewrite for
//! [`super::rewrite_inbound`].
//!
//! Instead of querying `vault_locks`, `yjs_snapshots` and `yjs_updates` once
//! per note (6+ SQL statements × N notes) and committing once per rewritten
//! backlink, this module:
//! 1. loads live unlocked candidate sources and scans `yjs_updates` /
//!    `yjs_snapshots` in two sequential queries with zero-copy blob borrows;
//! 2. filters blobs in linear time with a common-prefix + root-accelerated
//!    Aho-Corasick matcher (zero per-blob allocation for ASCII needles) and
//!    requires a `wikiLink` element tag somewhere in the document's log;
//! 3. indexes rules by lowercased stem/title for O(1) target matching and
//!    commits all rewritten documents in one outer `nested_tx::begin`
//!    transaction (with per-source savepoints so a corrupt source never fails
//!    the rest).

use std::collections::HashMap;

use rusqlite::Connection;
use yrs::{ReadTxn as _, TransactionMut, Xml as _, XmlFragment as _, XmlOut};

use crate::api::errors::StorageError;
use crate::crdt::BODY_FRAGMENT;
use crate::crdt::errors::CrdtError;
use crate::crdt::update_log::LOCAL_NAMESPACE_PREFIX;
use crate::domain::{body_write, journal, wiki_target};
use crate::storage::nested_tx;

use super::matcher::{BlobMatcher, contains_bytes};
use super::{Renamed, Rule, claimed, collect_links, failed, rewrite_target};

const HAS_WIKILINK: u8 = 1;
const HAS_NEEDLE: u8 = 2;
const CANDIDATE_MASK: u8 = HAS_WIKILINK | HAS_NEEDLE;
const WIKILINK_TAG: &[u8] = b"wikiLink";

/// Re-points every inbound link to the `renamed` notes at their new names.
/// Never fails: see the parent module comment.
pub(super) fn rewrite_inbound(
    conn: &Connection,
    renamed: &[Renamed],
    device_id: &str,
    now_ms: i64,
) {
    let rules: Vec<Rule<'_>> = renamed
        .iter()
        .filter_map(|note| Rule::of(&note.note_id, &note.from, &note.to))
        .collect();
    if rules.is_empty() {
        return;
    }

    let raw_needles: Vec<String> = rules
        .iter()
        .flat_map(|rule| {
            [
                rule.title_changed().then(|| rule.from_title.to_lowercase()),
                rule.stem_changed().then(|| rule.from_stem.to_lowercase()),
            ]
        })
        .flatten()
        .collect();
    let matcher = BlobMatcher::new(&raw_needles);

    let candidates = match find_candidates(conn, &matcher) {
        Ok(candidates) => candidates,
        Err(error) => {
            eprintln!("memry-core: inbound wiki-link rewrite skipped, sources unreadable: {error}");
            return;
        }
    };
    if candidates.is_empty() {
        return;
    }

    let rule_index = RuleIndex::new(&rules);
    let mut claimed_cache: HashMap<(String, &str), bool> = HashMap::new();
    let tx = match nested_tx::begin(conn) {
        Ok(tx) => tx,
        Err(error) => {
            eprintln!(
                "memry-core: inbound wiki-link rewrite skipped, could not open transaction: {error}"
            );
            return;
        }
    };

    for (id, item_type) in &candidates {
        if let Err(error) = rewrite_candidate_in(
            &tx,
            id,
            item_type,
            &rule_index,
            &mut claimed_cache,
            device_id,
            now_ms,
        ) {
            eprintln!(
                "memry-core: inbound wiki-link rewrite skipped {item_type}/{id} after a rename or move: {error}"
            );
        }
    }

    if let Err(error) = tx.commit() {
        eprintln!("memry-core: inbound wiki-link rewrite commit failed: {error}");
    }
}

fn rewrite_candidate_in<'r>(
    outer_tx: &Connection,
    id: &str,
    item_type: &str,
    rule_index: &RuleIndex<'r>,
    claimed_cache: &mut HashMap<(String, &'r str), bool>,
    device_id: &str,
    now_ms: i64,
) -> Result<(), CrdtError> {
    let sp = nested_tx::begin(outer_tx).map_err(failed)?;
    let Some(update) = body_write::author_with(&sp, id, device_id, |document| {
        document.write(|txn| rewrite_document_indexed(&sp, txn, rule_index, claimed_cache))?
    })?
    else {
        sp.commit().map_err(failed)?;
        return Ok(());
    };
    body_write::append_in(&sp, item_type, id, &update, now_ms)?;
    sp.commit().map_err(failed)?;
    Ok(())
}

/// Every live unlocked markdown note and journal day whose Yjs log contains
/// both a `wikiLink` element tag and at least one needle in `matcher`.
fn find_candidates(
    conn: &Connection,
    matcher: &BlobMatcher,
) -> Result<Vec<(String, &'static str)>, StorageError> {
    let mut sources = unlocked_sources(conn)?;
    if sources.is_empty() {
        return Ok(Vec::new());
    }

    scan_table(
        conn,
        "SELECT doc_id, update_blob FROM yjs_updates",
        &mut sources,
        matcher,
    )?;
    scan_table(
        conn,
        "SELECT doc_id, snapshot FROM yjs_snapshots",
        &mut sources,
        matcher,
    )?;

    let mut candidates: Vec<(String, &'static str)> = sources
        .into_iter()
        .filter_map(|(id, (item_type, flags))| (flags == CANDIDATE_MASK).then_some((id, item_type)))
        .collect();
    candidates.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(candidates)
}

fn scan_table(
    conn: &Connection,
    sql: &str,
    sources: &mut HashMap<String, (&'static str, u8)>,
    matcher: &BlobMatcher,
) -> Result<(), StorageError> {
    let mut stmt = conn.prepare_cached(sql).map_err(failed)?;
    let mut rows = stmt.query([]).map_err(failed)?;
    while let Some(row) = rows.next().map_err(failed)? {
        let row_id = col_str(row, 0)?;
        let doc_id = row_id
            .strip_prefix(LOCAL_NAMESPACE_PREFIX)
            .unwrap_or(row_id);
        let Some((_, flags)) = sources.get_mut(doc_id) else {
            continue;
        };
        if *flags == CANDIDATE_MASK {
            continue;
        }
        let blob = col_blob(row, 1)?;
        if (*flags & HAS_WIKILINK) == 0 && contains_bytes(blob, WIKILINK_TAG) {
            *flags |= HAS_WIKILINK;
        }
        if (*flags & HAS_NEEDLE) == 0 && matcher.matches(blob) {
            *flags |= HAS_NEEDLE;
        }
    }
    Ok(())
}

fn col_str<'a>(row: &'a rusqlite::Row<'_>, idx: usize) -> Result<&'a str, StorageError> {
    row.get_ref(idx)
        .map_err(failed)?
        .as_str()
        .map_err(|error| StorageError::Failed {
            what: error.to_string(),
        })
}

fn col_blob<'a>(row: &'a rusqlite::Row<'_>, idx: usize) -> Result<&'a [u8], StorageError> {
    row.get_ref(idx)
        .map_err(failed)?
        .as_blob()
        .map_err(|error| StorageError::Failed {
            what: error.to_string(),
        })
}

/// Every live unlocked markdown note and journal day, mapped to `(item_type, 0)`.
fn unlocked_sources(
    conn: &Connection,
) -> Result<HashMap<String, (&'static str, u8)>, StorageError> {
    let mut sources: HashMap<String, (&'static str, u8)> = HashMap::new();
    let mut statement = conn
        .prepare_cached(&format!(
            "SELECT id, 0 FROM notes WHERE deleted_at IS NULL AND file_type = 'markdown' \
                 AND {} \
                 UNION ALL SELECT id, 1 FROM journal_entries WHERE deleted_at IS NULL",
            journal::not_a_journal_day("id")
        ))
        .map_err(failed)?;
    let mut rows = statement.query([]).map_err(failed)?;
    while let Some(row) = rows.next().map_err(failed)? {
        let id: String = row.get(0).map_err(failed)?;
        let kind = if row.get::<_, i64>(1).map_err(failed)? == 0 {
            super::super::ITEM_TYPE
        } else {
            journal::ITEM_TYPE
        };
        sources.insert(id, (kind, 0));
    }

    #[cfg(feature = "markdown")]
    remove_locked(conn, &mut sources)?;

    Ok(sources)
}

#[cfg(feature = "markdown")]
fn remove_locked(
    conn: &Connection,
    sources: &mut HashMap<String, (&'static str, u8)>,
) -> Result<(), StorageError> {
    let locks = crate::domain::vault_locks::list(conn)?;
    for note_id in &locks.notes {
        sources.remove(note_id);
    }
    if locks.folders.is_empty() {
        return Ok(());
    }
    let mut stmt = conn
        .prepare_cached("SELECT note_id, path FROM note_files")
        .map_err(failed)?;
    let mut rows = stmt.query([]).map_err(failed)?;
    while let Some(row) = rows.next().map_err(failed)? {
        let note_id = col_str(row, 0)?;
        if !sources.contains_key(note_id) {
            continue;
        }
        let path = col_str(row, 1)?;
        let norm = crate::domain::vault_locks::normalize_folder_path(path);
        let covered = locks.folders.iter().any(|folder| {
            folder.is_empty()
                || norm == *folder
                || norm
                    .strip_prefix(folder.as_str())
                    .is_some_and(|rest| rest.starts_with('/'))
        });
        if covered {
            sources.remove(note_id);
        }
    }
    Ok(())
}

/// O(1) lookup index over `rules` preserving first-match priority order.
struct RuleIndex<'a> {
    rules: &'a [Rule<'a>],
    by_stem: HashMap<String, Vec<usize>>,
    by_title: HashMap<String, Vec<usize>>,
}

impl<'a> RuleIndex<'a> {
    fn new(rules: &'a [Rule<'a>]) -> Self {
        let mut by_stem: HashMap<String, Vec<usize>> = HashMap::new();
        let mut by_title: HashMap<String, Vec<usize>> = HashMap::new();
        for (idx, rule) in rules.iter().enumerate() {
            if rule.stem_changed() {
                by_stem
                    .entry(rule.from_stem.to_lowercase())
                    .or_default()
                    .push(idx);
            }
            if rule.title_changed() {
                by_title
                    .entry(rule.from_title.to_lowercase())
                    .or_default()
                    .push(idx);
            }
        }
        Self {
            rules,
            by_stem,
            by_title,
        }
    }

    fn rewrite_target(
        &self,
        conn: &Connection,
        target: &str,
        claimed_cache: &mut HashMap<(String, &'a str), bool>,
    ) -> Result<Option<String>, StorageError> {
        let raw = target.trim();
        let (note, heading) = wiki_target::split(raw);
        if note.is_empty() {
            return Ok(None);
        }

        let mut candidate_indices: Vec<usize> = Vec::new();
        if let Some(stem) = wiki_target::path_stem(note) {
            if self.by_stem.is_empty() {
                return Ok(None);
            }
            let stem_lower = stem.to_lowercase();
            if let Some(idxs) = self.by_stem.get(&stem_lower) {
                candidate_indices.extend_from_slice(idxs);
            }
            if let Some(at) = stem.len().checked_sub(3)
                && stem.is_char_boundary(at)
                && stem[at..].eq_ignore_ascii_case(".md")
            {
                let bare_lower = stem[..at].to_lowercase();
                if let Some(idxs) = self.by_stem.get(&bare_lower) {
                    candidate_indices.extend_from_slice(idxs);
                }
            }
        } else {
            if self.by_title.is_empty() {
                return Ok(None);
            }
            if heading.is_some() {
                let note_lower = note.to_lowercase();
                if let Some(idxs) = self.by_title.get(&note_lower) {
                    candidate_indices.extend_from_slice(idxs);
                }
            }
            let raw_lower = raw.to_lowercase();
            if let Some(idxs) = self.by_title.get(&raw_lower) {
                candidate_indices.extend_from_slice(idxs);
            }
        }

        if candidate_indices.is_empty() {
            return Ok(None);
        }
        if candidate_indices.len() > 1 {
            candidate_indices.sort_unstable();
            candidate_indices.dedup();
        }

        for idx in candidate_indices {
            let rule = &self.rules[idx];
            if let Some(next) = rewrite_target(target, rule, |title| {
                claimed_cached(conn, title, rule.note_id, claimed_cache)
            })? {
                return Ok(Some(next));
            }
        }
        Ok(None)
    }
}

fn claimed_cached<'a>(
    conn: &Connection,
    title: &str,
    renamed: &'a str,
    cache: &mut HashMap<(String, &'a str), bool>,
) -> Result<bool, StorageError> {
    let key = (title.to_owned(), renamed);
    if let Some(&hit) = cache.get(&key) {
        return Ok(hit);
    }
    let hit = claimed(conn, title, renamed)?;
    cache.insert(key, hit);
    Ok(hit)
}

fn rewrite_document_indexed<'a>(
    conn: &Connection,
    txn: &mut TransactionMut<'_>,
    rule_index: &RuleIndex<'a>,
    claimed_cache: &mut HashMap<(String, &'a str), bool>,
) -> Result<(), CrdtError> {
    let Some(fragment) = txn.get_xml_fragment(BODY_FRAGMENT) else {
        return Ok(());
    };
    let mut links = Vec::new();
    for child in fragment.children(txn) {
        if let XmlOut::Element(element) = child {
            collect_links(txn, &element, &mut links);
        }
    }
    for (element, target) in links {
        if let Some(next) = rule_index.rewrite_target(conn, &target, claimed_cache)? {
            element.insert_attribute(txn, "target", next);
        }
    }
    Ok(())
}
