//! Fast tag-index reads for `memrynote-cli` `tags list` and `tags notes`: reads live notes and
//! journal days from `data.db` in `modified_at DESC, id` order (capped at 10,000 each, matching
//! `tags::tagged_notes`) and attaches fresh `header_tags` from `index.db`'s `note_stats` over a
//! strictly read-only probe so an indexed vault avoids opening every `.md` file on disk.
//!
//! `index.db` is never created, written, migrated, or repaired here. When `index.db` is absent,
//! unreadable, or a row is missing/stale (`header_read != 1`, `file_hash` mismatch, or the
//! record was modified at or after `indexed_at`), `indexed_header_tags` stays `None` and the
//! caller falls back to reading that note's frontmatter from disk.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, params};

use crate::api::errors::StorageError;
use crate::domain::note_list::ascii_prefix_bounds;
use crate::domain::note_stats::FileTags;
use crate::domain::notes::failed;
use crate::domain::tags::{fold, tag_key};
use crate::storage::pragmas::BUSY_TIMEOUT_MS;
use crate::storage::tag_folds;

/// Maximum rows returned per kind (notes, then journal days), matching `tags::tagged_notes`.
pub const CLI_TAG_LIMIT: i64 = 10_000;

/// One live filed note or journal day, with optional fresh frontmatter tags from `index.db`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FiledNoteTagRow {
    pub id: String,
    pub path: String,
    pub title: String,
    pub emoji: Option<String>,
    pub created_at: Option<i64>,
    pub modified_at: Option<i64>,
    pub journal_date: Option<String>,
    /// `COALESCE(note_files.content_hash, note_file_hashes.file_hash)`.
    pub file_hash: Option<String>,
    /// Frontmatter `tags:` from `index.db` `note_stats` when proven current; `None` requires a
    /// frontmatter read from disk.
    pub indexed_header_tags: Option<Vec<String>>,
}

/// Live filed notes (`LIMIT 10000`) followed by live filed journal days (`LIMIT 10000`), each in
/// `modified_at DESC, id` order.
pub fn read_data_rows(conn: &Connection) -> Result<Vec<FiledNoteTagRow>, StorageError> {
    let mut rows = Vec::new();
    {
        let mut stmt = conn
            .prepare(
                "SELECT n.id, f.path, n.title, n.emoji, n.created_at, n.modified_at,
                        COALESCE(f.content_hash, h.file_hash)
                   FROM notes n
                   JOIN note_files f ON f.note_id = n.id
                   LEFT JOIN note_file_hashes h ON h.note_id = n.id
                  WHERE n.deleted_at IS NULL
                  ORDER BY n.modified_at DESC, n.id
                  LIMIT ?1",
            )
            .map_err(failed)?;
        let mapped = stmt
            .query_map([CLI_TAG_LIMIT], |row| {
                Ok(FiledNoteTagRow {
                    id: row.get(0)?,
                    path: row.get(1)?,
                    title: row.get(2)?,
                    emoji: row.get(3)?,
                    created_at: row.get(4)?,
                    modified_at: row.get(5)?,
                    journal_date: None,
                    file_hash: row.get(6)?,
                    indexed_header_tags: None,
                })
            })
            .map_err(failed)?;
        for row in mapped {
            rows.push(row.map_err(failed)?);
        }
    }
    {
        let mut stmt = conn
            .prepare(
                "SELECT j.id, f.path, j.date, j.created_at, j.modified_at,
                        COALESCE(f.content_hash, h.file_hash)
                   FROM journal_entries j
                   JOIN note_files f ON f.note_id = j.id
                   LEFT JOIN note_file_hashes h ON h.note_id = j.id
                  WHERE j.deleted_at IS NULL
                  ORDER BY j.modified_at DESC, j.id
                  LIMIT ?1",
            )
            .map_err(failed)?;
        let mapped = stmt
            .query_map([CLI_TAG_LIMIT], |row| {
                let path: String = row.get(1)?;
                Ok(FiledNoteTagRow {
                    id: row.get(0)?,
                    title: day_title(&path),
                    path,
                    emoji: None,
                    created_at: row.get(3)?,
                    modified_at: row.get(4)?,
                    journal_date: Some(row.get(2)?),
                    file_hash: row.get(5)?,
                    indexed_header_tags: None,
                })
            })
            .map_err(failed)?;
        for row in mapped {
            rows.push(row.map_err(failed)?);
        }
    }
    Ok(rows)
}

/// Opens an existing `index.db` for a read-only probe without creating, migrating, or running
/// `quick_check`. When a matching clean-close sentinel exists, opens with `SQLITE_OPEN_READ_WRITE`
/// plus `PRAGMA query_only = ON` so SQLite removes its temporary `-shm` sidecar on close instead
/// of leaving one behind and breaking the sentinel for the next command; otherwise opens strictly
/// `SQLITE_OPEN_READ_ONLY` so a damaged, locked, or read-only file is never touched.
pub(crate) fn open_index_probe(index_path: &Path) -> Option<Connection> {
    let meta = std::fs::metadata(index_path).ok()?;
    if meta.len() == 0 {
        return None;
    }
    let conn = if crate::storage::clean_close::matches(index_path) {
        Connection::open_with_flags(
            index_path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .or_else(|_| {
            Connection::open_with_flags(
                index_path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )
        })
        .ok()?
    } else {
        Connection::open_with_flags(
            index_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .ok()?
    };
    conn.pragma_update(None, "query_only", true).ok()?;
    let _ = conn.busy_timeout(Duration::from_millis(BUSY_TIMEOUT_MS));
    Some(conn)
}

/// Attaches fresh `header_tags` from `index_path` without ever creating, writing, migrating, or
/// running `quick_check` on `index.db`. Any error opening or reading `index.db` leaves rows
/// untouched so the caller falls back to reading frontmatter from disk.
pub fn attach_index_headers(index_path: &Path, rows: &mut [FiledNoteTagRow]) {
    if rows.is_empty() {
        return;
    }
    let Some(conn) = open_index_probe(index_path) else {
        return;
    };
    let Ok(mut stmt) = conn.prepare(
        "SELECT note_id, header_tags, file_hash, indexed_at
           FROM note_stats
          WHERE header_read = 1 AND file_hash IS NOT NULL",
    ) else {
        return;
    };
    let Ok(mapped) = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3)?,
        ))
    }) else {
        return;
    };
    let mut stats: HashMap<String, (String, String, i64)> = HashMap::new();
    for entry in mapped {
        let Ok((note_id, header_tags, file_hash, indexed_at)) = entry else {
            return;
        };
        stats.insert(note_id, (header_tags, file_hash, indexed_at));
    }
    for row in rows {
        let Some(current_hash) = row.file_hash.as_deref() else {
            continue;
        };
        let Some((raw_tags, measured_hash, indexed_at)) = stats.get(&row.id) else {
            continue;
        };
        if current_hash != measured_hash.as_str() {
            continue;
        }
        if row
            .modified_at
            .is_some_and(|modified| modified >= *indexed_at)
        {
            continue;
        }
        if let Ok(parsed) = serde_json::from_str::<Vec<String>>(raw_tags) {
            row.indexed_header_tags = Some(parsed);
        }
    }
}

/// Clears `note_stats.file_hash` for `note_id` without dropping its row or properties, marking
/// its cached header tags stale after a file-only edit (`BodySink::File`).
pub fn clear_file_hash(index: &Connection, note_id: &str) -> Result<bool, StorageError> {
    let updated = index
        .execute(
            "UPDATE note_stats SET file_hash = NULL WHERE note_id = ?1",
            params![note_id],
        )
        .map_err(failed)?;
    Ok(updated > 0)
}

/// Matches `note_list::WITH_DAYS`: the basename without `.md` when longer than 3 bytes.
fn day_title(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.strip_suffix(".md")
        .filter(|stem| !stem.is_empty())
        .unwrap_or(name)
        .to_owned()
}

/// Note ids in `note_stats` whose `header_tags` carry any key in `keys` (or a
/// `/` descendant of one). Seeks `note_header_tags` via its covering primary
/// key when no non-ASCII folds are owed, and falls back to scanning
/// `note_stats` otherwise.
pub fn matching_header_note_ids(
    index: &Connection,
    keys: &[String],
) -> Result<HashSet<String>, StorageError> {
    if keys.is_empty() {
        return Ok(HashSet::new());
    }
    if !tag_folds::has_index_header_owed(index)? {
        let mut stmt = index
            .prepare_cached(
                "SELECT note_id FROM note_header_tags
                  WHERE tag_folded = ?1 OR (tag_folded >= ?2 AND tag_folded < ?3)",
            )
            .map_err(failed)?;
        let mut matched = HashSet::new();
        for key in keys {
            let (lo, hi) = ascii_prefix_bounds(key, b'/');
            let rows = stmt
                .query_map(params![key, lo, hi], |row| row.get::<_, String>(0))
                .map_err(failed)?;
            for row in rows {
                matched.insert(row.map_err(failed)?);
            }
        }
        return Ok(matched);
    }
    let ascii_keys: Option<Vec<&[u8]>> = keys
        .iter()
        .all(|k| k.is_ascii() && !k.is_empty())
        .then(|| keys.iter().map(String::as_bytes).collect());
    let mut stmt = index
        .prepare_cached("SELECT note_id, header_tags FROM note_stats WHERE header_tags <> '[]'")
        .map_err(failed)?;
    let mut rows = stmt.query([]).map_err(failed)?;
    let mut matched = HashSet::new();
    while let Some(row) = rows.next().map_err(failed)? {
        let rusqlite::types::ValueRef::Text(raw_bytes) = row.get_ref(1).map_err(failed)? else {
            continue;
        };
        let Ok(raw) = std::str::from_utf8(raw_bytes) else {
            continue;
        };
        if let Some(needles) = &ascii_keys
            && raw.is_ascii()
            && !raw_bytes.contains(&b'\\')
            && !needles
                .iter()
                .any(|needle| contains_ascii_ci(raw_bytes, needle))
        {
            continue;
        }
        let Ok(tags) = serde_json::from_str::<Vec<String>>(raw) else {
            continue;
        };
        let hit = tags.iter().any(|tag| {
            let folded = tag_key(tag);
            keys.iter().any(|k| {
                folded == *k
                    || folded
                        .strip_prefix(k.as_str())
                        .is_some_and(|r| r.starts_with('/'))
            })
        });
        if hit {
            matched.insert(row.get::<_, String>(0).map_err(failed)?);
        }
    }
    Ok(matched)
}

/// `file_tags_of` plus whether each row is undated (`date IS NULL`), keyed by
/// `note_id`, for the JSON array of `ids`.
pub fn file_tags_with_dates_of(
    index: &Connection,
    ids: &str,
) -> Result<HashMap<String, (FileTags, bool)>, StorageError> {
    let mut stmt = index
        .prepare_cached(
            "SELECT note_id, header_tags, word_count, file_hash, date IS NULL
               FROM note_stats
              WHERE note_id IN (SELECT value FROM json_each(?1))",
        )
        .map_err(failed)?;
    let rows = stmt
        .query_map([ids], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, u32>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, bool>(4)?,
            ))
        })
        .map_err(failed)?;
    let mut out = HashMap::new();
    for row in rows {
        let (note_id, raw_tags, word_count, file_hash, undated) = row.map_err(failed)?;
        let header_tags: Vec<String> =
            serde_json::from_str(&raw_tags).map_err(|error| StorageError::Failed {
                what: format!("a note_stats list will not parse: {error}"),
            })?;
        out.insert(
            note_id,
            (
                FileTags {
                    header_tags,
                    word_count,
                    file_hash,
                },
                undated,
            ),
        );
    }
    Ok(out)
}

/// Note ids in `note_stats` whose `header_tags` carry a tag whose [`fold`]
/// equals `wanted` (already folded), or a `/` descendant when `descendants` is
/// true. Seeks `note_header_tags` via its covering primary key when `wanted` is
/// trimmed non-empty and no non-ASCII folds are owed, and falls back to
/// scanning `note_stats` otherwise.
pub fn matching_header_note_ids_by_fold(
    index: &Connection,
    wanted: &str,
    descendants: bool,
) -> Result<HashSet<String>, StorageError> {
    if !wanted.is_empty() && wanted.trim() == wanted && !tag_folds::has_index_header_owed(index)? {
        let mut matched = HashSet::new();
        if descendants {
            let (lo, hi) = ascii_prefix_bounds(wanted, b'/');
            let mut stmt = index
                .prepare_cached(
                    "SELECT note_id FROM note_header_tags
                      WHERE tag_folded = ?1 OR (tag_folded >= ?2 AND tag_folded < ?3)",
                )
                .map_err(failed)?;
            let rows = stmt
                .query_map(params![wanted, lo, hi], |row| row.get::<_, String>(0))
                .map_err(failed)?;
            for row in rows {
                matched.insert(row.map_err(failed)?);
            }
        } else {
            let mut stmt = index
                .prepare_cached("SELECT note_id FROM note_header_tags WHERE tag_folded = ?1")
                .map_err(failed)?;
            let rows = stmt
                .query_map(params![wanted], |row| row.get::<_, String>(0))
                .map_err(failed)?;
            for row in rows {
                matched.insert(row.map_err(failed)?);
            }
        }
        return Ok(matched);
    }
    let ascii_needle = (wanted.is_ascii() && !wanted.is_empty()).then_some(wanted.as_bytes());
    let mut stmt = index
        .prepare_cached("SELECT note_id, header_tags FROM note_stats WHERE header_tags <> '[]'")
        .map_err(failed)?;
    let mut rows = stmt.query([]).map_err(failed)?;
    let mut matched = HashSet::new();
    while let Some(row) = rows.next().map_err(failed)? {
        let rusqlite::types::ValueRef::Text(raw_bytes) = row.get_ref(1).map_err(failed)? else {
            continue;
        };
        if let Some(needle) = ascii_needle
            && raw_bytes.is_ascii()
            && !raw_bytes.contains(&b'\\')
            && !json_ascii_may_match(raw_bytes, needle, descendants)
        {
            continue;
        }
        let Ok(raw) = std::str::from_utf8(raw_bytes) else {
            continue;
        };
        let tags: Vec<String> =
            serde_json::from_str(raw).map_err(|error| StorageError::Failed {
                what: format!("a note_stats list will not parse: {error}"),
            })?;
        let hit = tags.iter().any(|tag| {
            let folded = fold(tag);
            folded == wanted
                || (descendants
                    && folded
                        .strip_prefix(wanted)
                        .is_some_and(|rest| rest.starts_with('/')))
        });
        if hit {
            matched.insert(row.get::<_, String>(0).map_err(failed)?);
        }
    }
    Ok(matched)
}

fn json_ascii_may_match(raw: &[u8], wanted: &[u8], descendants: bool) -> bool {
    let len = wanted.len();
    if raw.len() < len + 2 {
        return false;
    }
    for i in 0..=raw.len() - len - 2 {
        if raw[i] == b'"'
            && raw[i + 1..i + 1 + len].eq_ignore_ascii_case(wanted)
            && (raw[i + 1 + len] == b'"' || (descendants && raw[i + 1 + len] == b'/'))
        {
            return true;
        }
    }
    false
}

fn contains_ascii_ci(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() {
        return true;
    }
    if haystack.len() < needle.len() {
        return false;
    }
    haystack
        .windows(needle.len())
        .any(|window| window.eq_ignore_ascii_case(needle))
}

/// Replaces `note_header_tags` in `tx` for a batch of [`super::NoteStatsRow`]s
/// using last-wins deduplication by `note_id` and exact Unicode `tags::tag_key`
/// folding, in at most two batched SQL statements regardless of batch size.
pub(super) fn sync_header_tags_in(
    tx: &Connection,
    rows: &[super::NoteStatsRow],
) -> Result<(), StorageError> {
    if rows.is_empty() {
        return Ok(());
    }
    let mut latest: HashMap<&str, &super::NoteStatsRow> = HashMap::with_capacity(rows.len());
    for row in rows {
        latest.insert(row.note_id.as_str(), row);
    }
    let ids_json =
        serde_json::to_string(&latest.keys().copied().collect::<Vec<_>>()).map_err(|error| {
            StorageError::Failed {
                what: format!("note_stats ids will not serialise: {error}"),
            }
        })?;
    tx.prepare_cached(
        "DELETE FROM note_header_tags WHERE note_id IN (SELECT value FROM json_each(?1))",
    )
    .and_then(|mut s| s.execute(params![ids_json]))
    .map_err(failed)?;
    let entries: Vec<(String, &str, i64, i64)> = latest
        .values()
        .flat_map(|row| {
            let undated = i64::from(row.date.is_none());
            row.stats
                .header_tags
                .iter()
                .enumerate()
                .map(move |(pos, raw)| (tag_key(raw), row.note_id.as_str(), pos as i64, undated))
        })
        .collect();
    if !entries.is_empty() {
        let encoded = serde_json::to_string(&entries).map_err(|error| StorageError::Failed {
            what: format!("header tags will not serialise: {error}"),
        })?;
        tx.prepare_cached(
            "INSERT OR IGNORE INTO note_header_tags (tag_folded, note_id, pos, undated)
             SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'),
                    json_extract(value, '$[2]'), json_extract(value, '$[3]')
             FROM json_each(?1)",
        )
        .and_then(|mut s| s.execute(params![encoded]))
        .map_err(failed)?;
    }
    Ok(())
}
