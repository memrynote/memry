//! Bulk listing and lazy cache repair for [`super::NoteListDetail`].
//!
//! Steady-state reads run on a pooled reader in O(1) SQL statements (tags,
//! bulk `body_version` summaries, and one index-ordered join of live notes
//! with `note_previews`). Only missing, stale, or unreadable cache rows
//! acquire the writer mutex to replay and persist their previews.

use std::cmp::Ordering;
use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::crdt::blocks::{InlineRun, extract_blocks};
use crate::domain::journal::not_a_journal_day;
use crate::domain::notes::failed;
use crate::domain::search::{BodyVersions, body_document, body_version, crdt_failed};
use crate::domain::tags;
use crate::storage::{Db, nested_tx};

use super::{CachedRun, NoteListDetail, PREVIEW_BYTES, PREVIEW_RUNS, extract, store};

const BULK_VERSION_THRESHOLD: usize = 16;

/// Every live note that has a preview or a tag. Repair derived rows from
/// the same durable body and extraction rules as reindex. The transaction
/// keeps the source version and the replay on the same snapshot.
pub fn list(conn: &Connection) -> Result<Vec<NoteListDetail>, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let mut snap = read_snapshot(&tx, true)?;
    for stale in &snap.stale {
        snap.entries[stale.slot].preview =
            rebuild_preview(&tx, &snap.entries[stale.slot].note_id, stale.version)?;
    }
    tx.commit().map_err(failed)?;
    Ok(finalize_entries(snap.entries))
}

/// Reads cached previews on a pooled reader; takes the writer only when at
/// least one live note's preview is missing, stale, or unreadable.
pub(crate) fn list_from_db(db: &Db) -> Result<Vec<NoteListDetail>, StorageError> {
    let mut snap = db.read_blocking(|conn| {
        let tx = nested_tx::begin_read(conn).map_err(failed)?;
        let snap = read_snapshot(&tx, false)?;
        tx.commit().map_err(failed)?;
        Ok(snap)
    })?;
    if !snap.stale.is_empty() {
        db.call_blocking(|conn| repair_stale_on_writer(conn, &mut snap.entries, &snap.stale))?;
    }
    Ok(finalize_entries(snap.entries))
}

struct DetailEntry {
    note_id: String,
    preview: Vec<InlineRun>,
    tags: Vec<String>,
    deleted: bool,
}

struct StaleSlot {
    slot: usize,
    version: i64,
}

struct SnapshotRead {
    entries: Vec<DetailEntry>,
    stale: Vec<StaleSlot>,
}

fn finalize_entries(entries: Vec<DetailEntry>) -> Vec<NoteListDetail> {
    entries
        .into_iter()
        .filter(|entry| !entry.deleted && (!entry.preview.is_empty() || !entry.tags.is_empty()))
        .map(|entry| NoteListDetail {
            note_id: entry.note_id,
            preview: entry.preview,
            tags: entry.tags,
        })
        .collect()
}

fn read_snapshot(conn: &Connection, warn_on_corrupt: bool) -> Result<SnapshotRead, StorageError> {
    let mut tags_by_note = read_tags(conn)?;
    let versions = BodyVersions::load(conn)?;
    // `ORDER BY s.item_id` rides `sync_items_live (item_type, item_id)` with
    // no temp B-tree; `octet_length` guards against reading oversized rows.
    let mut stmt = conn
        .prepare_cached(&format!(
            "SELECT n.id, CASE WHEN octet_length(p.runs) <= ?1 THEN CAST(p.runs AS BLOB) END
             FROM sync_items s
             JOIN notes n ON n.id = s.item_id
             LEFT JOIN note_previews p ON p.note_id = n.id
             WHERE s.item_type = 'note' AND s.deleted_at IS NULL
               AND s.corrupt_reason IS NULL AND s.payload IS NOT NULL
               AND n.deleted_at IS NULL AND {}
             ORDER BY s.item_id",
            not_a_journal_day("n.id")
        ))
        .map_err(failed)?;
    let rows = stmt
        .query_map(params![PREVIEW_BYTES as i64], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<Vec<u8>>>(1)?))
        })
        .map_err(failed)?;

    let mut entries = Vec::new();
    let mut stale = Vec::new();
    let mut local_buf = String::new();
    for row in rows {
        let (note_id, runs_blob) = row.map_err(failed)?;
        let version = versions.version_for(&note_id, &mut local_buf);
        let note_tags = tags_by_note.remove(&note_id).unwrap_or_default();
        match parse_cached_preview(&note_id, runs_blob.as_deref(), version, warn_on_corrupt) {
            Some(preview) => {
                if !preview.is_empty() || !note_tags.is_empty() {
                    entries.push(DetailEntry {
                        note_id,
                        preview,
                        tags: note_tags,
                        deleted: false,
                    });
                }
            }
            None => {
                let slot = entries.len();
                entries.push(DetailEntry {
                    note_id,
                    preview: Vec::new(),
                    tags: note_tags,
                    deleted: false,
                });
                stale.push(StaleSlot { slot, version });
            }
        }
    }
    Ok(SnapshotRead { entries, stale })
}

fn repair_stale_on_writer(
    conn: &Connection,
    entries: &mut [DetailEntry],
    stale: &[StaleSlot],
) -> Result<(), StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let bulk_versions = if stale.len() > BULK_VERSION_THRESHOLD {
        Some(BodyVersions::load(&tx)?)
    } else {
        None
    };
    let mut check = tx
        .prepare_cached(&format!(
            "SELECT CASE WHEN octet_length(p.runs) <= ?2 THEN CAST(p.runs AS BLOB) END
             FROM sync_items s
             JOIN notes n ON n.id = s.item_id
             LEFT JOIN note_previews p ON p.note_id = n.id
             WHERE s.item_type = 'note' AND s.item_id = ?1
               AND s.deleted_at IS NULL AND s.corrupt_reason IS NULL
               AND s.payload IS NOT NULL AND n.deleted_at IS NULL AND {}",
            not_a_journal_day("n.id")
        ))
        .map_err(failed)?;
    let mut local_buf = String::new();
    for item in stale {
        let entry = &mut entries[item.slot];
        let live_runs: Option<Option<Vec<u8>>> = check
            .query_row(params![&entry.note_id, PREVIEW_BYTES as i64], |row| {
                row.get(0)
            })
            .optional()
            .map_err(failed)?;
        let Some(runs_blob) = live_runs else {
            entry.deleted = true;
            continue;
        };
        let version = match &bulk_versions {
            Some(bulk) => bulk.version_for(&entry.note_id, &mut local_buf),
            None => body_version(&tx, &entry.note_id)?,
        };
        if let Some(preview) =
            parse_cached_preview(&entry.note_id, runs_blob.as_deref(), version, true)
        {
            entry.preview = preview;
            continue;
        }
        entry.preview = rebuild_preview(&tx, &entry.note_id, version)?;
    }
    drop(check);
    tx.commit().map_err(failed)?;
    Ok(())
}

fn read_tags(conn: &Connection) -> Result<HashMap<String, Vec<String>>, StorageError> {
    let mut by_note: HashMap<String, Vec<String>> = HashMap::new();
    let mut stmt = conn
        .prepare_cached(
            "SELECT note_id, tag FROM note_tags WHERE deleted_at IS NULL
             UNION ALL
             SELECT note_id, tag FROM note_body_tags",
        )
        .map_err(failed)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(failed)?;
    for row in rows {
        let (note_id, tag) = row.map_err(failed)?;
        by_note.entry(note_id).or_default().push(tag);
    }
    for list in by_note.values_mut() {
        normalize_note_tags(list);
    }
    Ok(by_note)
}

/// Deduplicates and sorts one note's tags to match SQLite's
/// `SELECT MIN(tag) FROM (note_tags UNION note_body_tags) GROUP BY tag_fold(tag) ORDER BY tag_fold(MIN(tag))`.
fn normalize_note_tags(list: &mut Vec<String>) {
    if list.len() <= 1 {
        return;
    }
    if list.len() == 2 && list[0].is_ascii() && list[1].is_ascii() {
        if list[0].eq_ignore_ascii_case(&list[1]) {
            list.swap_remove(0);
        } else if ascii_nocase_cmp(&list[0], &list[1]).is_gt() {
            list.swap(0, 1);
        }
        return;
    }
    let unioned = union_nocase(std::mem::take(list));
    let mut by_fold: HashMap<String, String> = HashMap::with_capacity(unioned.len());
    for tag in unioned {
        let key = if tag.is_ascii() {
            tag.to_ascii_lowercase()
        } else {
            tags::fold(&tag)
        };
        by_fold
            .entry(key)
            .and_modify(|best| {
                if ascii_nocase_cmp(&tag, best).is_lt() {
                    *best = tag.clone();
                }
            })
            .or_insert(tag);
    }
    let mut sorted: Vec<(String, String)> = by_fold.into_iter().collect();
    sorted.sort_by(|a, b| a.0.cmp(&b.0));
    list.extend(sorted.into_iter().map(|(_, tag)| tag));
}

fn union_nocase(raw: Vec<String>) -> Vec<String> {
    if raw.len() <= 8 {
        let mut out: Vec<String> = Vec::with_capacity(raw.len());
        for tag in raw {
            if let Some(slot) = out.iter_mut().find(|seen| seen.eq_ignore_ascii_case(&tag)) {
                *slot = tag;
            } else {
                out.push(tag);
            }
        }
        return out;
    }
    let mut index: HashMap<String, usize> = HashMap::with_capacity(raw.len());
    let mut out: Vec<String> = Vec::with_capacity(raw.len());
    for tag in raw {
        let key = tag.to_ascii_lowercase();
        if let Some(&pos) = index.get(&key) {
            out[pos] = tag;
        } else {
            index.insert(key, out.len());
            out.push(tag);
        }
    }
    out
}

fn ascii_nocase_cmp(a: &str, b: &str) -> Ordering {
    a.bytes()
        .map(|byte| byte.to_ascii_lowercase())
        .cmp(b.bytes().map(|byte| byte.to_ascii_lowercase()))
}

fn parse_cached_preview(
    note_id: &str,
    json: Option<&[u8]>,
    version: i64,
    warn_on_corrupt: bool,
) -> Option<Vec<InlineRun>> {
    let json = json?;
    match serde_json::from_slice::<Vec<CachedRun>>(json) {
        Ok(cached)
            if cached.first().and_then(|run| run.source_seq) == Some(version)
                && cached.len() <= PREVIEW_RUNS
                && cached.iter().all(CachedRun::fits_projection) =>
        {
            if matches!(cached.as_slice(), [run] if run.text.is_empty() && run.marks.is_empty() && run.target.is_none())
            {
                return Some(Vec::new());
            }
            Some(cached.into_iter().map(InlineRun::from).collect())
        }
        Err(_) => {
            if warn_on_corrupt {
                tracing::warn!(note_id, "repairing an unreadable note preview");
            }
            None
        }
        Ok(_) => None,
    }
}

fn rebuild_preview(
    conn: &Connection,
    note_id: &str,
    version: i64,
) -> Result<Vec<InlineRun>, StorageError> {
    let blocks = body_document(conn, note_id).and_then(|body| {
        body.map(|doc| extract_blocks(&doc).map_err(|error| crdt_failed(note_id, error)))
            .transpose()
    });
    let mut runs = match blocks {
        Ok(Some(blocks)) => extract(&blocks),
        Ok(None) => Vec::new(),
        Err(_) => {
            tracing::warn!(
                note_id,
                "could not replay the note body to rebuild its preview"
            );
            return Ok(Vec::new());
        }
    };
    let stored = store(conn, note_id, version, &runs)?;
    runs.truncate(stored);
    Ok(runs)
}
