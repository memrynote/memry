//! Vault-backed `[[` wiki-link suggestion index.
//!
//! Answers [`crate::api::notes::Notes::wiki_link_candidates`] with output
//! identical to [`crate::domain::wiki_suggest::rank`] over
//! [`crate::domain::reads::notes`], without marshaling every note summary
//! across UniFFI or recomputing lowercase UTF-16 and duplicate-title sets on
//! every keystroke.
//!
//! Cached per open [`Db`] and invalidated whenever `ChangeLog` observes a
//! change to `notes` or `PRAGMA data_version` detects an external writer.
//! Freed automatically when the `Db` closes.

use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::sync::PoisonError;

use rusqlite::Connection;

use crate::api::errors::StorageError;
use crate::domain::journal::not_a_journal_day;
use crate::domain::notes::names::{js_trim, name_key, parse_stored};
use crate::domain::wiki_suggest::{
    WikiLinkCandidate, WikiLinkCandidates, path_stem_parts, score_utf16,
};
use crate::storage::Db;
use crate::storage::change_log::{ChangeCursor, ChangeDelta};

thread_local! {
    static INDEX_REBUILDS: Cell<usize> = const { Cell::new(0) };
}

/// Number of vault-wide wiki-suggest index builds on this thread (for
/// regression tests verifying keystrokes reuse the index).
#[doc(hidden)]
pub fn suggest_index_rebuilds() -> usize {
    INDEX_REBUILDS.with(Cell::get)
}

fn count_rebuild() {
    INDEX_REBUILDS.with(|c| c.set(c.get().saturating_add(1)));
}

struct IndexedAlias {
    text: String,
    utf16: Vec<u16>,
    mask: u64,
    key: Option<String>,
}

struct IndexedNote {
    id: String,
    title: String,
    folder_path: Option<String>,
    title_lower: String,
    title_utf16: Vec<u16>,
    title_mask: u64,
    aliases: Vec<IndexedAlias>,
}

/// Pre-normalized vault note index for sub-millisecond `[[` suggestions.
pub(crate) struct VaultSuggestIndex {
    cursor: ChangeCursor,
    notes: Vec<IndexedNote>,
    shared_titles: HashSet<String>,
    shared_names: HashSet<String>,
    exact_titles: HashMap<String, Vec<usize>>,
    exact_aliases: HashMap<String, Vec<(usize, usize)>>,
}

impl VaultSuggestIndex {
    fn load(conn: &Connection, cursor: ChangeCursor) -> Result<Self, StorageError> {
        count_rebuild();
        let mut statement = conn
            .prepare(&format!(
                "SELECT n.id, n.title, n.folder_path, n.aliases \
                 FROM notes n \
                 WHERE n.deleted_at IS NULL AND {} \
                 ORDER BY COALESCE(n.modified_at, n.created_at, 0) DESC, n.id",
                not_a_journal_day("n.id")
            ))
            .map_err(failed)?;
        let rows = statement
            .query_map([], |row| {
                let id: String = row.get(0)?;
                let title: String = row.get(1)?;
                let folder_path: Option<String> = row.get(2)?;
                let aliases = parse_stored(row.get(3)?).map_err(|error| {
                    rusqlite::Error::FromSqlConversionFailure(
                        3,
                        rusqlite::types::Type::Text,
                        error.into(),
                    )
                })?;
                Ok((id, title, folder_path, aliases))
            })
            .map_err(failed)?;

        let mut notes = Vec::new();
        let mut title_counts: HashMap<String, usize> = HashMap::new();
        let mut name_counts: HashMap<String, usize> = HashMap::new();
        let mut exact_titles: HashMap<String, Vec<usize>> = HashMap::new();
        let mut exact_aliases: HashMap<String, Vec<(usize, usize)>> = HashMap::new();

        for row in rows {
            let (id, title, folder_path, raw_aliases) = row.map_err(failed)?;
            let note_idx = notes.len();
            let title_lower = title.to_lowercase();
            let title_utf16: Vec<u16> = title_lower.encode_utf16().collect();
            let title_mask = utf16_mask(&title_utf16);
            *title_counts.entry(title_lower.clone()).or_default() += 1;
            if let Some(key) = name_key(&title) {
                exact_titles.entry(key).or_default().push(note_idx);
            }

            let mut note_alias_keys: HashSet<String> = HashSet::new();
            let mut aliases = Vec::with_capacity(raw_aliases.len());
            for (alias_idx, text) in raw_aliases.into_iter().enumerate() {
                let lower = text.to_lowercase();
                let utf16: Vec<u16> = lower.encode_utf16().collect();
                let mask = utf16_mask(&utf16);
                let key = name_key(&text);
                if let Some(ref k) = key {
                    exact_aliases
                        .entry(k.clone())
                        .or_default()
                        .push((note_idx, alias_idx));
                    note_alias_keys.insert(k.clone());
                }
                aliases.push(IndexedAlias {
                    text,
                    utf16,
                    mask,
                    key,
                });
            }
            for k in note_alias_keys {
                *name_counts.entry(k).or_default() += 1;
            }

            notes.push(IndexedNote {
                id,
                title,
                folder_path,
                title_lower,
                title_utf16,
                title_mask,
                aliases,
            });
        }

        let shared_titles = title_counts
            .into_iter()
            .filter_map(|(k, count)| (count > 1).then_some(k))
            .collect();
        let shared_names = name_counts
            .into_iter()
            .filter_map(|(k, count)| (count > 1).then_some(k))
            .collect();

        Ok(Self {
            cursor,
            notes,
            shared_titles,
            shared_names,
            exact_titles,
            exact_aliases,
        })
    }

    fn query(&self, query: &str, limit: usize) -> WikiLinkCandidates {
        if limit == 0 {
            return WikiLinkCandidates {
                candidates: Vec::new(),
                exact: false,
            };
        }
        let search = js_trim(query);
        let key = name_key(search);

        let Some(key) = key else {
            let candidates = self
                .notes
                .iter()
                .take(limit)
                .map(|note| self.make_candidate(note, None))
                .collect();
            return WikiLinkCandidates {
                candidates,
                exact: false,
            };
        };

        let mut seen: HashSet<usize> = HashSet::with_capacity(limit.min(32));
        let mut winners: Vec<(usize, Option<usize>)> = Vec::with_capacity(limit.min(32));

        if let Some(indices) = self.exact_titles.get(&key) {
            for &ni in indices {
                if winners.len() == limit {
                    break;
                }
                if seen.insert(ni) {
                    winners.push((ni, None));
                }
            }
        }
        if winners.len() < limit
            && let Some(pairs) = self.exact_aliases.get(&key)
        {
            for &(ni, ai) in pairs {
                if winners.len() == limit {
                    break;
                }
                if seen.insert(ni) {
                    winners.push((ni, Some(ai)));
                }
            }
        }

        if winners.len() < limit {
            let need = limit - winners.len();
            let q_utf16: Vec<u16> = search.to_lowercase().encode_utf16().collect();
            let q_mask = utf16_mask(&q_utf16);
            let mut top: Vec<(i64, usize, Option<usize>)> = Vec::with_capacity(need + 1);

            for (ni, note) in self.notes.iter().enumerate() {
                if seen.contains(&ni) {
                    continue;
                }
                let mut best_score = 0i64;
                let mut best_alias: Option<usize> = None;

                if (note.title_mask & q_mask) == q_mask {
                    let s = score_utf16(&note.title_utf16, &q_utf16);
                    if s > best_score {
                        best_score = s;
                    }
                }
                for (ai, alias) in note.aliases.iter().enumerate() {
                    if (alias.mask & q_mask) == q_mask {
                        let s = score_utf16(&alias.utf16, &q_utf16);
                        if s > best_score {
                            best_score = s;
                            best_alias = Some(ai);
                        }
                    }
                }
                if best_score == 0 {
                    continue;
                }
                // `ni` increases monotonically, so a score <= the last slot of a
                // full top-K buffer can never overtake any existing entry.
                if top.len() == need && best_score <= top[need - 1].0 {
                    continue;
                }
                let pos = top.partition_point(|&(existing, _, _)| existing >= best_score);
                top.insert(pos, (best_score, ni, best_alias));
                if top.len() > need {
                    top.pop();
                }
            }

            for (_, ni, ai) in top {
                winners.push((ni, ai));
            }
        }

        let candidates: Vec<WikiLinkCandidate> = winners
            .into_iter()
            .map(|(ni, ai)| self.make_candidate(&self.notes[ni], ai))
            .collect();
        let exact = candidates.first().is_some_and(|first| {
            name_key(first.matched_name.as_deref().unwrap_or(&first.title)) == Some(key)
        });
        WikiLinkCandidates { candidates, exact }
    }

    fn make_candidate(&self, note: &IndexedNote, alias_idx: Option<usize>) -> WikiLinkCandidate {
        let title_shared = self.shared_titles.contains(&note.title_lower);
        let (matched_name, row_shared) = match alias_idx {
            None => (None, title_shared),
            Some(ai) => {
                let alias = &note.aliases[ai];
                let shared = alias
                    .key
                    .as_ref()
                    .is_some_and(|k| self.shared_names.contains(k));
                (Some(alias.text.clone()), shared)
            }
        };
        WikiLinkCandidate {
            note_id: note.id.clone(),
            title: note.title.clone(),
            matched_name,
            link_target: if title_shared {
                path_stem_parts(note.folder_path.as_deref(), &note.title)
            } else {
                note.title.clone()
            },
            folder: row_shared.then(|| note.folder_path.clone().unwrap_or_else(|| "/".into())),
        }
    }
}

/// Queries the vault's `[[` candidates, reusing `db`'s cached index while
/// `notes` has not changed.
pub fn candidates_from_db(
    db: &Db,
    query: &str,
    limit: usize,
) -> Result<WikiLinkCandidates, StorageError> {
    let prior_cursor = {
        let guard = db
            .wiki_suggest_cache()
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        guard.as_ref().map(|index| index.cursor)
    };

    let delta = db.try_check_changes(prior_cursor);
    match delta {
        ChangeDelta::Unchanged(cursor) => {
            let mut guard = db
                .wiki_suggest_cache()
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if let Some(index) = guard.as_mut() {
                if Some(index.cursor) == prior_cursor {
                    index.cursor = cursor;
                }
                return Ok(index.query(query, limit));
            }
        }
        ChangeDelta::Rows { cursor, rows } if rows.notes.is_empty() => {
            let mut guard = db
                .wiki_suggest_cache()
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            if let Some(index) = guard.as_mut() {
                if Some(index.cursor) == prior_cursor {
                    index.cursor = cursor;
                }
                return Ok(index.query(query, limit));
            }
        }
        ChangeDelta::Rows { .. } | ChangeDelta::FullScan(_) => {}
    }

    // Re-snapshot the cursor before reading so a note write landing during the
    // read moves the cursor past `built_cursor` and invalidates on the next call.
    let built_cursor = match db.try_check_changes(None) {
        ChangeDelta::Unchanged(c) | ChangeDelta::Rows { cursor: c, .. } => Some(c),
        ChangeDelta::FullScan(c) => c,
    };

    let placeholder_cursor = built_cursor.unwrap_or(ChangeCursor {
        seq: 0,
        external_version: 0,
    });
    let index = db.read_blocking(|conn| VaultSuggestIndex::load(conn, placeholder_cursor))?;
    let answer = index.query(query, limit);
    if built_cursor.is_some() {
        let mut guard = db
            .wiki_suggest_cache()
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if guard.as_ref().is_none_or(|old| {
            index.cursor.seq >= old.cursor.seq
                && index.cursor.external_version >= old.cursor.external_version
        }) {
            *guard = Some(index);
        }
    }
    Ok(answer)
}

fn utf16_mask(units: &[u16]) -> u64 {
    let mut mask = 0u64;
    for &unit in units {
        mask |= 1u64 << (unit & 63);
    }
    mask
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}
