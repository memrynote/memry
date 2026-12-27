//! Indexed tag queries for [`super::reads`] (`tags`, `notes_tagged`,
//! `journals_tagged`), separated from `reads.rs` to stay within the 600-line
//! ceiling.

use std::cmp::Ordering;

use rusqlite::{Connection, Row};

use crate::api::errors::StorageError;
use crate::domain::body_tags::ALL_NOTE_TAGS;
use crate::domain::notes::failed;
use crate::domain::reads::{NoteSummary, TagSummary};
use crate::domain::{tag_admin, tags};
use crate::storage::tag_folds;

/// SQLite `COLLATE NOCASE` ordering: ASCII letters folded to lowercase, all
/// other bytes compared verbatim.
pub(crate) fn cmp_nocase(a: &str, b: &str) -> Ordering {
    a.bytes()
        .map(|byte| byte.to_ascii_lowercase())
        .cmp(b.bytes().map(|byte| byte.to_ascii_lowercase()))
}

pub(crate) fn col_str<'a>(row: &'a Row<'_>, idx: usize) -> Result<&'a str, StorageError> {
    row.get_ref(idx).map_err(failed)?.as_str().map_err(|error| {
        failed(rusqlite::Error::FromSqlConversionFailure(
            idx,
            rusqlite::types::Type::Text,
            Box::new(error),
        ))
    })
}

pub(crate) fn tags(conn: &Connection) -> Result<Vec<TagSummary>, StorageError> {
    let definitions = tag_admin::definitions(conn)?;
    if !tag_folds::has_owed(conn)? {
        // `note_tag_index` is keyed `(tag_folded, note_id, source, tag)`
        // `WITHOUT ROWID`, so a single sequential scan yields rows already
        // grouped by `tag_folded` and `note_id` with zero joins and zero
        // SQLite temp B-trees.
        let mut statement = conn
            .prepare_cached(
                "SELECT tag_folded, note_id, tag
                   FROM note_tag_index
                  WHERE note_live = 1
                  ORDER BY tag_folded, note_id",
            )
            .map_err(failed)?;
        let mut rows = statement.query([]).map_err(failed)?;
        let mut entries: Vec<(String, String, u32)> = Vec::new();
        let mut has_cur = false;
        let mut cur_fold = String::new();
        let mut cur_note = String::new();
        let mut min_tag = String::new();
        let mut count: u32 = 0;
        while let Some(row) = rows.next().map_err(failed)? {
            let fold = col_str(row, 0)?;
            let note_id = col_str(row, 1)?;
            let tag = col_str(row, 2)?;
            if !has_cur || fold != cur_fold {
                if has_cur {
                    entries.push((
                        std::mem::take(&mut min_tag),
                        std::mem::take(&mut cur_fold),
                        count,
                    ));
                }
                has_cur = true;
                cur_fold.clear();
                cur_fold.push_str(fold);
                cur_note.clear();
                cur_note.push_str(note_id);
                min_tag.clear();
                min_tag.push_str(tag);
                count = 1;
            } else {
                if note_id != cur_note {
                    cur_note.clear();
                    cur_note.push_str(note_id);
                    count += 1;
                }
                if cmp_nocase(tag, &min_tag).is_lt() {
                    min_tag.clear();
                    min_tag.push_str(tag);
                }
            }
        }
        if has_cur {
            entries.push((min_tag, cur_fold, count));
        }
        entries.sort_by(|a, b| {
            b.2.cmp(&a.2)
                .then_with(|| a.1.cmp(&b.1))
                .then_with(|| cmp_nocase(&a.0, &b.0))
        });
        return Ok(entries
            .into_iter()
            .map(|(name, folded, note_count)| TagSummary {
                color: definitions.get(folded.trim()).map(|d| d.color.clone()),
                name,
                note_count,
            })
            .collect());
    }

    let not_journal = crate::domain::journal::not_a_journal_day("n.id");
    let sql = format!(
        "SELECT MIN(t.tag), COUNT(DISTINCT t.note_id), tag_fold(MIN(t.tag)) \
         FROM {ALL_NOTE_TAGS} t \
         JOIN notes n ON n.id = t.note_id AND n.deleted_at IS NULL AND {not_journal} \
         GROUP BY tag_fold(t.tag) \
         ORDER BY COUNT(DISTINCT t.note_id) DESC, tag_fold(MIN(t.tag)), MIN(t.tag)"
    );
    let mut statement = conn.prepare_cached(&sql).map_err(failed)?;
    let rows = statement
        .query_map([], |row| {
            let name: String = row.get(0)?;
            let folded: String = row.get(2)?;
            Ok(TagSummary {
                color: definitions.get(folded.trim()).map(|d| d.color.clone()),
                name,
                note_count: row.get::<_, i64>(1)?.max(0) as u32,
            })
        })
        .map_err(failed)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(failed)
}

pub(crate) fn notes_tagged(
    conn: &Connection,
    tag: &str,
    read_summary: fn(&Row<'_>) -> rusqlite::Result<NoteSummary>,
) -> Result<Vec<NoteSummary>, StorageError> {
    let not_journal = crate::domain::journal::not_a_journal_day("n.id");
    let (sql, arg) = if !tag_folds::has_owed(conn)? {
        (
            "SELECT n.id, n.title, n.folder_path, n.emoji, ic.icon_color, n.created_at, n.modified_at, n.aliases \
             FROM (SELECT DISTINCT note_id FROM note_tag_index WHERE tag_folded = ?1 AND note_live = 1) t \
             CROSS JOIN notes n ON n.id = t.note_id \
             LEFT JOIN item_icon_colors ic ON ic.item_type = 'note' AND ic.item_id = n.id \
             ORDER BY COALESCE(n.modified_at, n.created_at, 0) DESC, n.id"
                .to_owned(),
            tags::fold(tag),
        )
    } else {
        (
            format!(
                "SELECT n.id, n.title, n.folder_path, n.emoji, ic.icon_color, n.created_at, n.modified_at, n.aliases \
                 FROM notes n \
                 LEFT JOIN item_icon_colors ic ON ic.item_type = 'note' AND ic.item_id = n.id \
                 WHERE n.deleted_at IS NULL AND {not_journal} AND EXISTS (SELECT 1 FROM \
                 {ALL_NOTE_TAGS} t WHERE t.note_id = n.id AND tag_fold(t.tag) = tag_fold(?1)) \
                 ORDER BY COALESCE(n.modified_at, n.created_at, 0) DESC, n.id"
            ),
            tag.to_owned(),
        )
    };
    let mut statement = conn.prepare_cached(&sql).map_err(failed)?;
    let rows = statement.query_map([arg], read_summary).map_err(failed)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(failed)
}

pub(crate) fn journals_tagged(
    conn: &Connection,
    tag: &str,
    read_summary: fn(&Row<'_>) -> rusqlite::Result<NoteSummary>,
) -> Result<Vec<NoteSummary>, StorageError> {
    let (sql, arg) = if !tag_folds::has_owed(conn)? {
        (
            "SELECT j.id, j.date, NULL, NULL, NULL, j.created_at, j.modified_at, a.aliases \
             FROM (SELECT DISTINCT note_id FROM note_tag_index WHERE tag_folded = ?1) t \
             CROSS JOIN journal_entries j ON j.id = t.note_id \
             LEFT JOIN journal_aliases a ON a.journal_id = j.id \
             WHERE j.deleted_at IS NULL \
             ORDER BY COALESCE(j.modified_at, j.created_at, 0) DESC, j.id"
                .to_owned(),
            tags::fold(tag),
        )
    } else {
        (
            format!(
                "SELECT j.id, j.date, NULL, NULL, NULL, j.created_at, j.modified_at, a.aliases \
                 FROM journal_entries j LEFT JOIN journal_aliases a ON a.journal_id = j.id \
                 WHERE j.deleted_at IS NULL AND EXISTS (SELECT 1 FROM \
                 {ALL_NOTE_TAGS} t WHERE t.note_id = j.id AND tag_fold(t.tag) = tag_fold(?1)) \
                 ORDER BY COALESCE(j.modified_at, j.created_at, 0) DESC, j.id"
            ),
            tag.to_owned(),
        )
    };
    let mut statement = conn.prepare_cached(&sql).map_err(failed)?;
    let rows = statement.query_map([arg], read_summary).map_err(failed)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(failed)
}
