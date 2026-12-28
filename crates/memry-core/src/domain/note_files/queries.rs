//! Read queries over `note_files` separated from the mutation surface to keep
//! `note_files.rs` under the line ceiling.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use rusqlite::{Connection, params, params_from_iter};

use super::{COLUMNS, NoteFile, ROWS, failed, row_to_file};
use crate::api::errors::StorageError;

/// One `note_files` row under a folder prefix with the metadata `folder_move` needs
/// (`file_type`, live note title, and journal date if the id is a journal entry).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderNoteInfo {
    pub note_id: String,
    pub path: String,
    pub file_type: String,
    pub title: String,
    pub journal_date: Option<String>,
}

/// Exclusive/inclusive `BINARY`-collated UTF-8 bounds for every path strictly under `folder/`.
/// `'/' + 1 == '0'`: a path satisfies `path >= low && path < high` iff it starts with `"{folder}/"`.
fn folder_prefix_bounds(folder: &str) -> Option<(String, String)> {
    let folder = folder.strip_suffix('/').unwrap_or(folder);
    if folder.is_empty() {
        return None;
    }
    let mut low = String::with_capacity(folder.len() + 1);
    low.push_str(folder);
    low.push('/');
    let mut high = String::with_capacity(folder.len() + 1);
    high.push_str(folder);
    high.push('0');
    Some((low, high))
}

/// Every `note_files` row strictly under `folder/` with its live note title (empty when not a
/// live note) and journal date (live or deleted, matching [`crate::domain::journal::date_of`]),
/// using the `UNIQUE(path)` B-tree range scan (`path >= '{folder}/' AND path < '{folder}0'`).
pub fn list_folder_move_info(
    conn: &Connection,
    folder: &str,
) -> Result<Vec<FolderNoteInfo>, StorageError> {
    let Some((low, high)) = folder_prefix_bounds(folder) else {
        return Ok(Vec::new());
    };
    let mut statement = conn
        .prepare_cached(
            "SELECT f.note_id, f.path, f.file_type, COALESCE(n.title, ''), j.date
               FROM note_files f
               LEFT JOIN notes n ON n.id = f.note_id AND n.deleted_at IS NULL
               LEFT JOIN journal_entries j ON j.id = f.note_id
              WHERE f.path >= ?1 AND f.path < ?2",
        )
        .map_err(failed)?;
    statement
        .query_map(params![low, high], |row| {
            Ok(FolderNoteInfo {
                note_id: row.get(0)?,
                path: row.get(1)?,
                file_type: row.get(2)?,
                title: row.get(3)?,
                journal_date: row.get(4)?,
            })
        })
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

/// Every `note_files` row at `folder` or strictly under `folder/`, using `UNIQUE(path)` seeks.
pub fn list_within_folder(conn: &Connection, folder: &str) -> Result<Vec<NoteFile>, StorageError> {
    let folder = folder.strip_suffix('/').unwrap_or(folder);
    let Some((low, high)) = folder_prefix_bounds(folder) else {
        return Ok(Vec::new());
    };
    let mut statement = conn
        .prepare_cached(&format!(
            "SELECT {COLUMNS} FROM {ROWS} WHERE f.path = ?1
             UNION ALL
             SELECT {COLUMNS} FROM {ROWS} WHERE f.path >= ?2 AND f.path < ?3"
        ))
        .map_err(failed)?;
    statement
        .query_map(params![folder, low, high], row_to_file)
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

/// Whether any `note_files` row sits at `folder` or strictly under `folder/`, using `UNIQUE(path)`
/// seeks.
pub fn has_path_within(conn: &Connection, folder: &str) -> Result<bool, StorageError> {
    let folder = folder.strip_suffix('/').unwrap_or(folder);
    let Some((low, high)) = folder_prefix_bounds(folder) else {
        return Ok(false);
    };
    let mut statement = conn
        .prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM note_files WHERE path = ?1)
                 OR EXISTS(SELECT 1 FROM note_files WHERE path >= ?2 AND path < ?3)",
        )
        .map_err(failed)?;
    statement
        .query_row(params![folder, low, high], |row| row.get(0))
        .map_err(failed)
}

/// Resolves `(note_id, path)` targets for `note_carried::carried_task_ids` in one connection pass:
/// batched PK lookups (`<= 500` per chunk) for `note_ids` in input order, followed by `UNIQUE(path)`
/// prefix range scans (`path >= '{trimmed}/' AND path < '{trimmed}0'`) for `folder_paths`,
/// deduplicated by `note_id`.
pub fn resolve_delete_targets(
    conn: &Connection,
    note_ids: &[&str],
    folder_paths: &[&str],
) -> Result<Vec<(String, String)>, StorageError> {
    const CHUNK: usize = 500;
    let mut notes: Vec<(String, String)> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    if !note_ids.is_empty() {
        let mut unique: Vec<&str> = Vec::with_capacity(note_ids.len());
        let mut dedup: HashSet<&str> = HashSet::with_capacity(note_ids.len());
        for &id in note_ids {
            if dedup.insert(id) {
                unique.push(id);
            }
        }
        let mut by_id: HashMap<String, String> = HashMap::with_capacity(unique.len());
        for chunk in unique.chunks(CHUNK) {
            let ph = vec!["?"; chunk.len()].join(",");
            let mut statement = conn
                .prepare(&format!(
                    "SELECT note_id, path FROM note_files WHERE note_id IN ({ph})"
                ))
                .map_err(failed)?;
            let rows = statement
                .query_map(params_from_iter(chunk.iter()), |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(failed)?;
            for row in rows {
                let (id, path) = row.map_err(failed)?;
                by_id.insert(id, path);
            }
        }
        for &id in note_ids {
            if let Some(path) = by_id.get(id)
                && seen.insert(id.to_owned())
            {
                notes.push((id.to_owned(), path.clone()));
            }
        }
    }

    if !folder_paths.is_empty() {
        let mut statement = conn
            .prepare_cached(
                "SELECT note_id, path FROM note_files WHERE path >= ?1 AND path < ?2 ORDER BY path",
            )
            .map_err(failed)?;
        for folder in folder_paths {
            let trimmed = folder.trim_end_matches('/');
            if trimmed.is_empty() {
                continue;
            }
            let low = format!("{trimmed}/");
            let high = format!("{trimmed}0");
            let rows = statement
                .query_map(params![low, high], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(failed)?;
            for row in rows {
                let (id, path) = row.map_err(failed)?;
                if seen.insert(id.clone()) {
                    notes.push((id, path));
                }
            }
        }
    }

    Ok(notes)
}

/// The markdown rows of tombstoned notes and journal days, by path, each with whether its note
/// is owed a move ([`crate::domain::notes::identity::owed_places`]): files a deletion on
/// another device, or one whose file operation a crash cut short, left in the vault. A note
/// this vault has no record of is not among them: its record may not have arrived yet, and
/// a file is not given up on an absence. An owed one is the caller's to decide: a crossing a
/// crash cut short leaves its record deleted and owed, and its file is the item the next
/// crossing makes, not a deleted one's (#4258). A tombstoned `notes` row whose id a live journal
/// day holds is not among them: the id reads as the day (the invariant on `unfiled`'s query, #5786).
pub fn rows_of_deleted_notes(conn: &Connection) -> Result<Vec<(NoteFile, bool)>, StorageError> {
    // Drive from the partial deleted-row indexes (`idx_notes_deleted` and
    // `idx_journal_entries_deleted`, migration 0062) instead of scanning every
    // `note_files` row with 3 correlated subqueries per row. `UNION` preserves
    // single-row semantics if an id is tombstoned in both tables; `CROSS JOIN`
    // keeps `deleted_ids` as the outer loop before and after `ANALYZE`.
    let mut statement = conn
        .prepare_cached(&format!(
            "WITH deleted_ids(id) AS (
               SELECT n.id FROM notes n
                WHERE n.deleted_at IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM journal_entries d
                                   WHERE d.id = n.id AND d.deleted_at IS NULL)
               UNION
               SELECT j.id FROM journal_entries j
                WHERE j.deleted_at IS NOT NULL
             )
             SELECT {COLUMNS},
                    EXISTS (SELECT 1 FROM note_place_owed o WHERE o.note_id = f.note_id)
               FROM deleted_ids d
               CROSS JOIN note_files f ON f.note_id = d.id
               LEFT JOIN note_file_hashes h ON h.note_id = f.note_id
              WHERE f.file_type = 'markdown'
              ORDER BY f.path"
        ))
        .map_err(failed)?;
    statement
        .query_map([], |row| Ok((row_to_file(row)?, row.get(9)?)))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

/// The paths of the `file_type` rows whose file name, lowercased, is one of `names`, grouped
/// by that name, each group in path order. For the vault tier's embed lookup
/// (`lookupByFilenames` of `vault/resolve-embed.ts`). Reads only the requested `file_type`
/// slice through the covering `idx_note_files_type_path` index (migration 0062).
pub fn by_filename_lower(
    conn: &Connection,
    file_type: &str,
    names: &BTreeSet<String>,
) -> Result<BTreeMap<String, Vec<String>>, StorageError> {
    let mut found: BTreeMap<String, Vec<String>> = BTreeMap::new();
    if names.is_empty() {
        return Ok(found);
    }
    let (min_len, max_len) = names.iter().fold((usize::MAX, 0usize), |(lo, hi), n| {
        (lo.min(n.len()), hi.max(n.len()))
    });
    let mut statement = conn
        .prepare_cached("SELECT path FROM note_files WHERE file_type = ?1 ORDER BY path")
        .map_err(failed)?;
    let mut rows = statement.query(params![file_type]).map_err(failed)?;
    let mut ascii_buf = String::new();
    while let Some(row) = rows.next().map_err(failed)? {
        let path = row
            .get_ref(0)
            .and_then(|v| Ok(v.as_str()?))
            .map_err(failed)?;
        let raw_name = path.rsplit('/').next().unwrap_or(path);
        if raw_name.is_ascii() {
            if raw_name.len() < min_len || raw_name.len() > max_len {
                continue;
            }
            ascii_buf.clear();
            ascii_buf.push_str(raw_name);
            ascii_buf.make_ascii_lowercase();
            if let Some(key) = names.get(&ascii_buf) {
                found.entry(key.clone()).or_default().push(path.to_owned());
            }
        } else {
            let lowered = raw_name.to_lowercase();
            if names.contains(&lowered) {
                found.entry(lowered).or_default().push(path.to_owned());
            }
        }
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::journal;
    use crate::domain::note_files::{self, NoteFileStat, StampMark};
    use crate::domain::notes::{self, NewNote};
    use crate::storage::migrations::{DATA_MIGRATIONS, run};

    const NOW: i64 = 1_760_000_000_000;

    fn migrated() -> Connection {
        let mut conn = Connection::open_in_memory().expect("open");
        run(&mut conn, DATA_MIGRATIONS).expect("migrate");
        conn
    }

    fn stat(note_id: &str, path: &str, file_type: &str) -> NoteFileStat {
        NoteFileStat {
            note_id: note_id.to_owned(),
            path: path.to_owned(),
            file_type: file_type.to_owned(),
            mime_type: None,
            file_size: Some(10),
            content_hash: Some("h".to_owned()),
            file_hash: Some("h".to_owned()),
            indexed_at: NOW,
        }
    }

    fn eqp(conn: &Connection, sql: &str, params: &[&str]) -> Vec<String> {
        let mut stmt = conn
            .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .expect("eqp prepare");
        stmt.query_map(rusqlite::params_from_iter(params.iter()), |row| {
            row.get::<_, String>(3)
        })
        .expect("eqp query")
        .collect::<Result<Vec<_>, _>>()
        .expect("eqp collect")
    }

    #[test]
    fn folder_prefix_queries_handle_sibling_traps_unicode_and_metadata() {
        let conn = migrated();
        for (id, title, folder) in [
            ("n1", "Root Note", Some("foo")),
            ("n2", "Deep Note", Some("foo/sub")),
            ("n3", "Deleted Note", Some("foo")),
            ("n4", "Dash Sibling", Some("foo-bar")),
            ("n5", "Dot Sibling", Some("foo.bak")),
            ("n6", "Zero Sibling", Some("foo0")),
            ("n7", "Word Sibling", Some("foobar")),
            ("n8", "Cafe NFC", Some("Caf\u{e9}")),
            ("n9", "Cafe NFD", Some("Cafe\u{301}")),
            ("n10", "Cjk", Some("日本語")),
        ] {
            let new = NewNote {
                id,
                title,
                folder_path: folder,
                content: "",
                tags: &[],
                properties: None,
                emoji: None,
            };
            notes::create(&conn, &new, "dev", NOW).expect("create note");
        }
        notes::delete(&conn, "n3", "dev", NOW + 1).expect("tombstone n3");
        let day = journal::open_day(&conn, "2026-04-01", "dev", NOW).expect("open day");

        note_files::upsert_stats_as(
            &conn,
            &[
                stat("n1", "foo/Root Note.md", "markdown"),
                stat("n2", "foo/sub/Deep Note.md", "markdown"),
                stat("n3", "foo/Deleted Note.md", "markdown"),
                stat("bin1", "foo/Doc.pdf", "pdf"),
                stat(&day.id, "foo/2026-04-01.md", "markdown"),
                stat("n4", "foo-bar/Dash Sibling.md", "markdown"),
                stat("n5", "foo.bak/Dot Sibling.md", "markdown"),
                stat("n6", "foo0/Zero Sibling.md", "markdown"),
                stat("n7", "foobar/Word Sibling.md", "markdown"),
                stat("n8", "Caf\u{e9}/Cafe NFC.md", "markdown"),
                stat("n9", "Cafe\u{301}/Cafe NFD.md", "markdown"),
                stat("n10", "日本語/Cjk.md", "markdown"),
            ],
            StampMark::Now,
        )
        .expect("upsert stats");

        let mut moved = list_folder_move_info(&conn, "foo").expect("list_folder_move_info");
        moved.sort_by(|a, b| a.path.cmp(&b.path));
        assert_eq!(
            moved,
            vec![
                FolderNoteInfo {
                    note_id: day.id.clone(),
                    path: "foo/2026-04-01.md".to_owned(),
                    file_type: "markdown".to_owned(),
                    title: String::new(),
                    journal_date: Some("2026-04-01".to_owned()),
                },
                FolderNoteInfo {
                    note_id: "n3".to_owned(),
                    path: "foo/Deleted Note.md".to_owned(),
                    file_type: "markdown".to_owned(),
                    title: String::new(),
                    journal_date: None,
                },
                FolderNoteInfo {
                    note_id: "bin1".to_owned(),
                    path: "foo/Doc.pdf".to_owned(),
                    file_type: "pdf".to_owned(),
                    title: String::new(),
                    journal_date: None,
                },
                FolderNoteInfo {
                    note_id: "n1".to_owned(),
                    path: "foo/Root Note.md".to_owned(),
                    file_type: "markdown".to_owned(),
                    title: "Root Note".to_owned(),
                    journal_date: None,
                },
                FolderNoteInfo {
                    note_id: "n2".to_owned(),
                    path: "foo/sub/Deep Note.md".to_owned(),
                    file_type: "markdown".to_owned(),
                    title: "Deep Note".to_owned(),
                    journal_date: None,
                },
            ]
        );

        // Exact UTF-8 prefix separation: NFC and NFD folders do not bleed into each other.
        assert_eq!(
            list_folder_move_info(&conn, "Caf\u{e9}")
                .unwrap()
                .iter()
                .map(|r| r.note_id.as_str())
                .collect::<Vec<_>>(),
            vec!["n8"]
        );
        assert_eq!(
            list_folder_move_info(&conn, "Cafe\u{301}")
                .unwrap()
                .iter()
                .map(|r| r.note_id.as_str())
                .collect::<Vec<_>>(),
            vec!["n9"]
        );
        assert_eq!(
            list_folder_move_info(&conn, "日本語")
                .unwrap()
                .iter()
                .map(|r| r.note_id.as_str())
                .collect::<Vec<_>>(),
            vec!["n10"]
        );
        assert!(list_folder_move_info(&conn, "").unwrap().is_empty());

        let mut within = list_within_folder(&conn, "foo").expect("list_within_folder");
        within.sort_by(|a, b| a.path.cmp(&b.path));
        assert_eq!(within.len(), 5);
        assert!(has_path_within(&conn, "foo").unwrap());
        assert!(!has_path_within(&conn, "fo").unwrap());
        assert!(!has_path_within(&conn, "missing").unwrap());
        assert!(!has_path_within(&conn, "").unwrap());
    }

    #[test]
    fn folder_prefix_queries_use_unique_path_index_before_and_after_analyze() {
        let conn = migrated();
        let stats: Vec<NoteFileStat> = (0..200)
            .map(|i| {
                stat(
                    &format!("n{i}"),
                    &format!("dir{:02}/note{i}.md", i % 20),
                    "markdown",
                )
            })
            .collect();
        note_files::upsert_stats_as(&conn, &stats, StampMark::Now).expect("seed");

        for pass in ["before ANALYZE", "after ANALYZE"] {
            if pass == "after ANALYZE" {
                conn.execute_batch("ANALYZE").expect("analyze");
            }
            let move_plan = eqp(
                &conn,
                "SELECT f.note_id, f.path, f.file_type, COALESCE(n.title, ''), j.date
                   FROM note_files f
                   LEFT JOIN notes n ON n.id = f.note_id AND n.deleted_at IS NULL
                   LEFT JOIN journal_entries j ON j.id = f.note_id
                  WHERE f.path >= ?1 AND f.path < ?2",
                &["dir01/", "dir010"],
            );
            assert!(
                move_plan
                    .iter()
                    .any(|s| s.contains("SEARCH f USING INDEX sqlite_autoindex_note_files_2")),
                "{pass}: {move_plan:#?}"
            );
            assert!(
                !move_plan.iter().any(|s| s.starts_with("SCAN f")),
                "{pass}: {move_plan:#?}"
            );

            let within_plan = eqp(
                &conn,
                &format!(
                    "SELECT {COLUMNS} FROM {ROWS} WHERE f.path = ?1
                     UNION ALL
                     SELECT {COLUMNS} FROM {ROWS} WHERE f.path >= ?2 AND f.path < ?3"
                ),
                &["dir01", "dir01/", "dir010"],
            );
            assert!(
                within_plan
                    .iter()
                    .filter(|s| s.contains("SEARCH f USING INDEX sqlite_autoindex_note_files_2"))
                    .count()
                    >= 2,
                "{pass}: {within_plan:#?}"
            );
            assert!(
                !within_plan.iter().any(|s| s.starts_with("SCAN f")),
                "{pass}: {within_plan:#?}"
            );

            let has_plan = eqp(
                &conn,
                "SELECT EXISTS(SELECT 1 FROM note_files WHERE path = ?1)
                     OR EXISTS(SELECT 1 FROM note_files WHERE path >= ?2 AND path < ?3)",
                &["dir01", "dir01/", "dir010"],
            );
            assert!(
                has_plan
                    .iter()
                    .filter(|s| s.contains(
                        "SEARCH note_files USING COVERING INDEX sqlite_autoindex_note_files_2"
                    ))
                    .count()
                    >= 2,
                "{pass}: {has_plan:#?}"
            );
        }
    }
}
