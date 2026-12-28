//! Which items of one type the project, folder and note file type filters keep
//! (`applyPostFilters`, `search.ts:500-513`, and `noteFileTypeFilter`,
//! `search.ts:93-101`). Read once from `data.db`, so the index query and the
//! semantic leg narrow by one rule.

use std::collections::HashSet;

use rusqlite::{Connection, ToSql};

use crate::api::errors::StorageError;

use super::super::{SearchType, failed};
use super::GroupedQuery;

/// What the filters leave of one type.
pub(super) enum Scope {
    /// No filter narrows this type.
    Every,
    /// These ids.
    Only(HashSet<String>),
    /// The filters exclude the whole type: a project keeps tasks only, a folder
    /// notes and journal days only.
    Nothing,
}

impl Scope {
    pub(super) fn keeps(&self, id: &str) -> bool {
        match self {
            Self::Every => true,
            Self::Only(ids) => ids.contains(id),
            Self::Nothing => false,
        }
    }
}

/// Smallest valid UTF-8 string strictly greater than every string starting with
/// `prefix` under SQLite's `BINARY` collation, or `None` when `prefix` is empty
/// or consists solely of `U+10FFFF` (no upper bound exists or is needed).
pub(crate) fn next_prefix_bound(prefix: &str) -> Option<String> {
    for (idx, ch) in prefix.char_indices().rev() {
        if ch == char::MAX {
            continue;
        }
        let next = if ch == '\u{D7FF}' {
            '\u{E000}'
        } else {
            char::from_u32(ch as u32 + 1)?
        };
        let mut bound = String::with_capacity(idx + next.len_utf8());
        bound.push_str(&prefix[..idx]);
        bound.push(next);
        return Some(bound);
    }
    None
}

pub(super) fn scope(
    data: &Connection,
    query: &GroupedQuery,
    kind: SearchType,
) -> Result<Scope, StorageError> {
    let project = query.project_id.as_deref();
    let folder = query.folder_path.as_deref();
    let file_types = (kind == SearchType::Note && !query.note_file_types.is_empty())
        .then(|| serde_json::to_string(&query.note_file_types))
        .transpose()
        .map_err(|error| StorageError::Failed {
            what: error.to_string(),
        })?;
    if (project.is_some() && kind != SearchType::Task)
        || (folder.is_some() && matches!(kind, SearchType::Task | SearchType::Inbox))
    {
        return Ok(Scope::Nothing);
    }
    let upper = folder.and_then(next_prefix_bound);
    let (sql, parameters): (&str, Vec<&dyn ToSql>) = match kind {
        SearchType::Task => match &project {
            Some(project) => ("SELECT id FROM tasks WHERE project_id = ?1", vec![project]),
            None => return Ok(Scope::Every),
        },
        SearchType::Inbox => return Ok(Scope::Every),
        SearchType::Journal => match (folder, &upper) {
            (None, _) => return Ok(Scope::Every),
            (Some(""), _) => (
                "SELECT j.id FROM journal_entries j JOIN note_files f ON f.note_id = j.id",
                vec![],
            ),
            (Some(_), Some(hi)) => (
                "SELECT j.id FROM note_files f CROSS JOIN journal_entries j ON j.id = f.note_id
                 WHERE f.path >= ?1 AND f.path < ?2",
                vec![&folder, hi],
            ),
            (Some(_), None) => (
                "SELECT j.id FROM note_files f CROSS JOIN journal_entries j ON j.id = f.note_id
                 WHERE f.path >= ?1",
                vec![&folder],
            ),
        },
        SearchType::Note if folder.is_none() && file_types.is_none() => return Ok(Scope::Every),
        // A NULL file type predates filed files and is markdown (`search.ts:88-90`).
        SearchType::Note => match (folder, &upper, &file_types) {
            (None, _, Some(ft)) => (
                "SELECT id FROM notes
                 WHERE COALESCE(file_type, 'markdown') IN (SELECT value FROM json_each(?1))",
                vec![ft],
            ),
            (Some(""), _, None) => (
                "SELECT n.id FROM notes n JOIN note_files f ON f.note_id = n.id",
                vec![],
            ),
            (Some(""), _, Some(ft)) => (
                "SELECT n.id FROM notes n JOIN note_files f ON f.note_id = n.id
                 WHERE COALESCE(n.file_type, 'markdown') IN (SELECT value FROM json_each(?1))",
                vec![ft],
            ),
            (Some(_), Some(hi), None) => (
                "SELECT n.id FROM note_files f CROSS JOIN notes n ON n.id = f.note_id
                 WHERE f.path >= ?1 AND f.path < ?2",
                vec![&folder, hi],
            ),
            (Some(_), Some(hi), Some(ft)) => (
                "SELECT n.id FROM note_files f CROSS JOIN notes n ON n.id = f.note_id
                 WHERE f.path >= ?1 AND f.path < ?2
                   AND COALESCE(n.file_type, 'markdown') IN (SELECT value FROM json_each(?3))",
                vec![&folder, hi, ft],
            ),
            (Some(_), None, None) => (
                "SELECT n.id FROM note_files f CROSS JOIN notes n ON n.id = f.note_id
                 WHERE f.path >= ?1",
                vec![&folder],
            ),
            (Some(_), None, Some(ft)) => (
                "SELECT n.id FROM note_files f CROSS JOIN notes n ON n.id = f.note_id
                 WHERE f.path >= ?1
                   AND COALESCE(n.file_type, 'markdown') IN (SELECT value FROM json_each(?2))",
                vec![&folder, ft],
            ),
            (None, _, None) => unreachable!("handled above"),
        },
    };
    let mut statement = data.prepare_cached(sql).map_err(failed)?;
    let rows = statement
        .query_map(parameters.as_slice(), |row| row.get::<_, String>(0))
        .map_err(failed)?;
    rows.map(|row| row.map_err(failed))
        .collect::<Result<_, _>>()
        .map(Scope::Only)
}

/// Whether the filters keep any markdown note, the only notes that lead filed
/// files (`search.ts:142`).
pub(super) fn keeps_markdown(query: &GroupedQuery) -> bool {
    query.note_file_types.is_empty() || query.note_file_types.iter().any(|t| t == "markdown")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::migrations::{DATA_MIGRATIONS, run};

    fn migrated() -> Connection {
        let mut conn = Connection::open_in_memory().expect("open");
        run(&mut conn, DATA_MIGRATIONS).expect("migrate");
        conn
    }

    fn legacy_scope_ids(
        data: &Connection,
        query: &GroupedQuery,
        kind: SearchType,
    ) -> HashSet<String> {
        let folder = query.folder_path.as_deref();
        let file_types = (kind == SearchType::Note && !query.note_file_types.is_empty())
            .then(|| serde_json::to_string(&query.note_file_types).unwrap());
        let (sql, params): (&str, Vec<&dyn ToSql>) = match kind {
            SearchType::Journal => (
                "SELECT j.id FROM journal_entries j JOIN note_files f ON f.note_id = j.id
                 WHERE substr(f.path, 1, length(?1)) = ?1",
                vec![&folder],
            ),
            SearchType::Note => (
                "SELECT n.id FROM notes n LEFT JOIN note_files f ON f.note_id = n.id
                 WHERE (?1 IS NULL OR COALESCE(n.file_type, 'markdown')
                                      IN (SELECT value FROM json_each(?1)))
                   AND (?2 IS NULL OR substr(f.path, 1, length(?2)) = ?2)",
                vec![&file_types, &folder],
            ),
            _ => unreachable!(),
        };
        let mut stmt = data.prepare(sql).expect("prepare");
        stmt.query_map(params.as_slice(), |row| row.get::<_, String>(0))
            .expect("query")
            .collect::<Result<HashSet<_>, _>>()
            .expect("collect")
    }

    fn eqp(conn: &Connection, sql: &str, params: &[&dyn ToSql]) -> Vec<String> {
        let mut stmt = conn
            .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .expect("prepare eqp");
        stmt.query_map(params, |row| row.get::<_, String>(3))
            .expect("query eqp")
            .collect::<Result<Vec<_>, _>>()
            .expect("collect eqp")
    }

    #[test]
    fn next_prefix_bound_handles_ascii_unicode_surrogate_and_max_char() {
        assert_eq!(next_prefix_bound(""), None);
        assert_eq!(
            next_prefix_bound("projects/plans"),
            Some("projects/plant".to_owned())
        );
        assert_eq!(
            next_prefix_bound("projects/plans/"),
            Some("projects/plans0".to_owned())
        );
        assert_eq!(next_prefix_bound("caf\u{00E9}"), Some("caf\u{00EA}".into()));
        assert_eq!(next_prefix_bound("a\u{D7FF}"), Some("a\u{E000}".to_owned()));
        assert_eq!(next_prefix_bound("a\u{10FFFF}"), Some("b".to_owned()));
        assert_eq!(next_prefix_bound("\u{10FFFF}"), None);
        assert_eq!(next_prefix_bound("\u{10FFFF}\u{10FFFF}"), None);
    }

    #[test]
    fn scope_matches_legacy_substr_across_edge_cases() {
        let conn = migrated();
        let note_rows: &[(&str, Option<&str>, Option<&str>)] = &[
            ("n-root", Some("markdown"), Some("root.md")),
            ("n-unfiled", Some("markdown"), None),
            ("n-default-type", None, Some("work/a.md")),
            ("n-pdf", Some("pdf"), Some("work/doc.pdf")),
            ("n-sub", Some("markdown"), Some("work/sub/b.md")),
            ("n-sibling", Some("markdown"), Some("work2/c.md")),
            ("n-next", Some("markdown"), Some("worl/d.md")),
            ("n-nfc", Some("markdown"), Some("Caf\u{00E9}/x.md")),
            ("n-nfd", Some("markdown"), Some("Cafe\u{0301}/y.md")),
            ("n-cjk", Some("markdown"), Some("日本語/z.md")),
            ("n-surr", Some("markdown"), Some("a\u{D7FF}/s.md")),
            ("n-after-surr", Some("markdown"), Some("a\u{E000}/t.md")),
            ("n-max-a", Some("markdown"), Some("a\u{10FFFF}/m.md")),
            ("n-max-only", Some("markdown"), Some("\u{10FFFF}/top.md")),
        ];
        for (id, file_type, path) in note_rows {
            match file_type {
                Some(ft) => {
                    conn.execute(
                        "INSERT INTO notes (id, title, file_type) VALUES (?1, ?1, ?2)",
                        rusqlite::params![id, ft],
                    )
                    .expect("insert note");
                }
                None => {
                    conn.execute("INSERT INTO notes (id, title) VALUES (?1, ?1)", [id])
                        .expect("insert note default type");
                }
            }
            if let Some(p) = path {
                conn.execute(
                    "INSERT INTO note_files (note_id, path, file_type, indexed_at)
                     VALUES (?1, ?2, COALESCE(?3, 'markdown'), 1)",
                    rusqlite::params![id, p, file_type],
                )
                .expect("insert note_file");
            }
        }
        let journal_rows: &[(&str, &str, Option<&str>)] = &[
            ("j1", "2026-01-01", Some("journal/2026-01-01.md")),
            ("j2", "2026-01-02", Some("journal2/2026-01-02.md")),
            ("j3", "2026-01-03", Some("work/2026-01-03.md")),
            ("j4", "2026-01-04", Some("\u{10FFFF}/2026-01-04.md")),
            ("j5", "2026-01-05", None),
        ];
        for (id, date, path) in journal_rows {
            conn.execute(
                "INSERT INTO journal_entries (id, date) VALUES (?1, ?2)",
                rusqlite::params![id, date],
            )
            .expect("insert journal");
            if let Some(p) = path {
                conn.execute(
                    "INSERT INTO note_files (note_id, path, file_type, indexed_at)
                     VALUES (?1, ?2, 'markdown', 1)",
                    rusqlite::params![id, p],
                )
                .expect("insert journal file");
            }
        }

        let folders: &[Option<&str>] = &[
            None,
            Some(""),
            Some("work"),
            Some("work/"),
            Some("journal"),
            Some("journal/"),
            Some("Caf\u{00E9}"),
            Some("Cafe\u{0301}"),
            Some("日本語"),
            Some("a\u{D7FF}"),
            Some("a\u{10FFFF}"),
            Some("\u{10FFFF}"),
            Some("missing/"),
        ];
        let type_filters: &[&[&str]] = &[&[], &["markdown"], &["pdf"], &["markdown", "pdf"]];

        for folder in folders {
            for types in type_filters {
                let query = GroupedQuery {
                    folder_path: folder.map(str::to_owned),
                    note_file_types: types.iter().map(|s| (*s).to_owned()).collect(),
                    ..GroupedQuery::default()
                };
                if folder.is_some() || !types.is_empty() {
                    let expected = legacy_scope_ids(&conn, &query, SearchType::Note);
                    let Scope::Only(actual) = scope(&conn, &query, SearchType::Note).expect("note")
                    else {
                        panic!("expected Scope::Only for folder={folder:?} types={types:?}");
                    };
                    assert_eq!(actual, expected, "Note folder={folder:?} types={types:?}");
                }
                if folder.is_some() {
                    let expected = legacy_scope_ids(&conn, &query, SearchType::Journal);
                    let Scope::Only(actual) =
                        scope(&conn, &query, SearchType::Journal).expect("journal")
                    else {
                        panic!("expected Scope::Only for journal folder={folder:?}");
                    };
                    assert_eq!(actual, expected, "Journal folder={folder:?}");
                }
            }
        }
    }

    #[test]
    fn scope_folder_queries_seek_unique_path_index_pre_and_post_analyze() {
        let conn = migrated();
        let types = ["markdown", "pdf", "image", "audio"];
        for i in 0..300usize {
            let id = format!("n-{i:03}");
            let path = format!("dir{:02}/note-{i:03}.md", i % 20);
            let ft = types[i % types.len()];
            conn.execute(
                "INSERT INTO notes (id, title, file_type) VALUES (?1, ?1, ?2)",
                rusqlite::params![&id, ft],
            )
            .expect("note");
            conn.execute(
                "INSERT INTO note_files (note_id, path, file_type, indexed_at)
                 VALUES (?1, ?2, ?3, 1)",
                rusqlite::params![id, path, ft],
            )
            .expect("file");
        }
        for i in 0..100usize {
            let id = format!("j-{i:03}");
            let date_unique = format!(
                "{:04}-{:02}-{:02}",
                2000 + i / 28,
                (i % 12) + 1,
                (i % 28) + 1
            );
            let path = format!("journal{:02}/{date_unique}.md", i % 10);
            conn.execute(
                "INSERT INTO journal_entries (id, date) VALUES (?1, ?2)",
                rusqlite::params![id, date_unique],
            )
            .expect("journal");
            conn.execute(
                "INSERT INTO note_files (note_id, path, file_type, indexed_at)
                 VALUES (?1, ?2, 'markdown', 1)",
                rusqlite::params![id, path],
            )
            .expect("jfile");
        }

        let lo = "dir01/";
        let hi = next_prefix_bound(lo).unwrap();
        let ft = r#"["markdown"]"#;
        for phase in ["pre-ANALYZE", "post-ANALYZE"] {
            if phase == "post-ANALYZE" {
                conn.execute_batch("ANALYZE").expect("ANALYZE");
            }
            for (label, sql, params) in [
                (
                    "Note(folder)",
                    "SELECT n.id FROM note_files f CROSS JOIN notes n ON n.id = f.note_id
                     WHERE f.path >= ?1 AND f.path < ?2",
                    vec![&lo as &dyn ToSql, &hi as &dyn ToSql],
                ),
                (
                    "Note(folder+file_types)",
                    "SELECT n.id FROM note_files f CROSS JOIN notes n ON n.id = f.note_id
                     WHERE f.path >= ?1 AND f.path < ?2
                       AND COALESCE(n.file_type, 'markdown') IN (SELECT value FROM json_each(?3))",
                    vec![&lo as &dyn ToSql, &hi as &dyn ToSql, &ft as &dyn ToSql],
                ),
                (
                    "Journal(folder)",
                    "SELECT j.id FROM note_files f CROSS JOIN journal_entries j ON j.id = f.note_id
                     WHERE f.path >= ?1 AND f.path < ?2",
                    vec![&lo as &dyn ToSql, &hi as &dyn ToSql],
                ),
            ] {
                let plan = eqp(&conn, sql, &params);
                assert!(
                    plan.iter().any(|s| s.contains("SEARCH f USING")
                        && s.contains("path>?")
                        && s.contains("path<?")),
                    "[{phase}] {label}: expected note_files path range seek, got {plan:#?}"
                );
                assert!(
                    !plan
                        .iter()
                        .any(|s| s.starts_with("SCAN ") && !s.contains("json_each")),
                    "[{phase}] {label}: unexpected table scan: {plan:#?}"
                );
            }
        }
    }
}
