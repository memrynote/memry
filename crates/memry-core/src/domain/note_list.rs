//! The desktop's note list (`listNotes`, `vault/notes-queries.ts`): the live note records that
//! have a vault file, with the file's row and the note's tags, in one read. No file is opened;
//! the list is what the records and the rows say.
//!
//! A note is listed only once a `note_files` row names its file, as Electron lists only what
//! its file cache holds: a synced note whose file is not written yet has no path to show. The
//! tags are the frontmatter's and the body's together, spelled as stored, in the order
//! Electron's `getNoteTags` gives (`setNoteTags`): the frontmatter's by position, then each
//! body tag the frontmatter lacks by tag fold, in body order.
//!
//! With `include_journals` the live journal days that have a file are listed too
//! (`includeJournals`), titled by their file's name as Electron's index titles them, with their
//! date. Their tags are the record's and the body's, read as a note's.
//!
//! Every tag read here is keyed by the listed note's id, so it searches the tag tables'
//! `(note_id, tag)` keys instead of scanning every tag in the vault per listed note.

use rusqlite::{Connection, Row, params_from_iter, types::Value as SqlValue};

mod batch;
mod hydrate;
pub use batch::{NoteFileRef, file_refs_by_ids, titles_by_ids};
use hydrate::hydrate_page_extras;

use crate::api::errors::StorageError;
use crate::domain::note_files;
use crate::domain::notes::failed;
use crate::domain::notes::names::parse_stored;
use crate::domain::tags;
use crate::storage::tag_folds;

/// One listed note.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListedNote {
    pub id: String,
    /// Vault-relative, `/`-separated.
    pub path: String,
    pub title: String,
    pub emoji: Option<String>,
    pub icon_color: Option<String>,
    /// Epoch milliseconds; `None` when the record carries no such instant.
    pub created_at: Option<i64>,
    pub modified_at: Option<i64>,
    pub aliases: Vec<String>,
    pub tags: Vec<String>,
    /// The record's properties; empty when it holds none or a value that does not parse.
    pub properties: serde_json::Map<String, serde_json::Value>,
    pub file_type: String,
    pub mime_type: Option<String>,
    pub file_size: Option<i64>,
    pub local_only: bool,
    /// The day of a journal entry, `YYYY-MM-DD`; `None` for a note.
    pub journal_date: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum NoteSort {
    #[default]
    Modified,
    Created,
    Title,
}

/// What to list. A note is in `folder` when its path is under it at any depth.
#[derive(Debug, Clone, Default)]
pub struct NoteListQuery {
    pub folder: Option<String>,
    /// Every one of these, by tag fold.
    pub tags: Vec<String>,
    pub sort: NoteSort,
    pub ascending: bool,
    pub limit: u32,
    pub offset: u32,
    /// The journal days with a file too.
    pub include_journals: bool,
}

/// One page, and how many notes the query matches in all.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoteListPage {
    pub notes: Vec<ListedNote>,
    pub total: u32,
    pub has_more: bool,
}

const COLUMNS: &str = "n.id, f.path, n.title, n.emoji, n.created_at, n.modified_at, n.aliases, \
     f.file_type, f.mime_type, f.file_size, f.local_only, n.properties";

const ICON_COLOR_COLUMN: &str = "(SELECT ic.icon_color FROM item_icon_colors ic \
     WHERE ic.item_type = 'note' AND ic.item_id = n.id)";

/// The listed items with `include_journals`: the notes and the days, in the notes' columns. A
/// day's title is its file's name without `.md` (`extractTitleFromPath`): the name is what
/// `rtrim` leaves of the path after its folder, which `rtrim` takes off the non-`/` tail of.
const WITH_DAYS: &str = "(SELECT n.id, n.title, n.emoji, n.created_at, n.modified_at, n.aliases, \
     n.properties, n.deleted_at, NULL AS date FROM notes n \
     UNION ALL \
     SELECT j.id, CASE WHEN substr(name, -3) = '.md' AND length(name) > 3 \
     THEN substr(name, 1, length(name) - 3) ELSE name END, NULL, j.created_at, j.modified_at, \
     NULL, j.properties, j.deleted_at, j.date FROM journal_entries j \
     JOIN (SELECT note_id, substr(path, length(rtrim(path, replace(path, '/', ''))) + 1) AS name \
     FROM note_files) d ON d.note_id = j.id)";

/// The listed note's tags as a JSON array. `note_body_tags`' rowid is its insertion order,
/// which `body_tags::write` keeps as the body's.
const TAGS_COLUMN: &str = "(SELECT json_group_array(tag) FROM (\
     SELECT h.tag AS tag, 0 AS half, h.position AS rank FROM note_tags h \
     WHERE h.note_id = n.id AND h.deleted_at IS NULL \
     UNION ALL \
     SELECT b.tag, 1, b.rowid FROM note_body_tags b WHERE b.note_id = n.id \
     AND NOT EXISTS (SELECT 1 FROM note_tags h WHERE h.note_id = n.id \
     AND h.deleted_at IS NULL AND tag_fold(h.tag) = tag_fold(b.tag)) \
     ORDER BY half, rank))";

/// Inclusive lower and exclusive upper bounds for a `BINARY`-collated UTF-8
/// prefix match (`path >= lower AND path < upper`) ending in an ASCII byte
/// `suffix` (`< 0x7F`). Because `suffix + 1` is also a single-byte ASCII code
/// point, any valid UTF-8 string `s` satisfies `lower <= s < upper` iff `s`
/// starts with `format!("{prefix}{suffix}")`, letting SQLite use the
/// `note_files(path)` UNIQUE B-tree index instead of scanning with `substr()`.
pub(crate) fn ascii_prefix_bounds(prefix: &str, suffix: u8) -> (String, String) {
    debug_assert!(suffix < 0x7F, "suffix + 1 must remain single-byte ASCII");
    let mut lower = String::with_capacity(prefix.len() + 1);
    lower.push_str(prefix);
    lower.push(suffix as char);
    let mut upper = String::with_capacity(prefix.len() + 1);
    upper.push_str(prefix);
    upper.push((suffix + 1) as char);
    (lower, upper)
}

/// True when `idx_notes_live_modified` (`ON notes(modified_at DESC, id) WHERE
/// deleted_at IS NULL`, migration 0062) satisfies the page query directly in
/// index order with zero temp B-tree sort.
fn use_modified_index(query: &NoteListQuery) -> bool {
    !query.include_journals
        && query.folder.as_deref().is_none_or(str::is_empty)
        && query.tags.is_empty()
        && query.sort == NoteSort::Modified
        && !query.ascending
}

/// The `FROM ... WHERE` of the notes `query` matches, and its arguments.
fn matching(
    query: &NoteListQuery,
    use_folded: bool,
    cross_join_files: bool,
) -> (String, Vec<SqlValue>) {
    let mut filters = vec!["n.deleted_at IS NULL".to_owned()];
    let mut args: Vec<SqlValue> = Vec::new();
    if let Some(folder) = query.folder.as_deref().filter(|f| !f.is_empty()) {
        // Exact BINARY UTF-8 range over `note_files(path)` UNIQUE index so `_`
        // and `%` match only themselves and SQLite avoids a full table scan.
        let (lower, upper) = ascii_prefix_bounds(folder, b'/');
        args.push(SqlValue::Text(lower));
        let lo = args.len();
        args.push(SqlValue::Text(upper));
        let hi = args.len();
        filters.push(format!("f.path >= ?{lo} AND f.path < ?{hi}"));
    }
    if use_folded && !query.tags.is_empty() {
        let mut branches = Vec::with_capacity(query.tags.len());
        for tag in &query.tags {
            args.push(SqlValue::Text(tags::fold(tag)));
            let idx = args.len();
            branches.push(format!(
                "SELECT DISTINCT note_id FROM note_tag_index WHERE tag_folded = ?{idx}"
            ));
        }
        filters.push(format!("n.id IN ({})", branches.join(" INTERSECT ")));
    } else {
        for tag in &query.tags {
            args.push(SqlValue::Text(tag.clone()));
            filters.push(format!(
                "(EXISTS (SELECT 1 FROM note_tags t WHERE t.note_id = n.id \
                 AND t.deleted_at IS NULL AND tag_fold(t.tag) = tag_fold(?{0})) \
                 OR EXISTS (SELECT 1 FROM note_body_tags t WHERE t.note_id = n.id \
                 AND tag_fold(t.tag) = tag_fold(?{0})))",
                args.len()
            ));
        }
    }
    let items = if query.include_journals {
        WITH_DAYS
    } else {
        "notes"
    };
    let join = if cross_join_files {
        "CROSS JOIN"
    } else {
        "JOIN"
    };
    let from = format!(
        "FROM {items} n {join} note_files f ON f.note_id = n.id WHERE {}",
        filters.join(" AND ")
    );
    (from, args)
}

/// The two statements a list runs, the match count and the page, and their shared arguments.
/// Tags and icon colors are hydrated in bulk for the returned page in [`hydrate_page_extras`]
/// rather than via per-row correlated subqueries.
fn statements(query: &NoteListQuery, use_folded: bool) -> (String, String, Vec<SqlValue>) {
    let drive_by_modified = use_modified_index(query);
    let (from, args) = matching(query, use_folded, drive_by_modified);
    let date = if query.include_journals {
        "n.date"
    } else {
        "NULL"
    };
    let has_selective_filter =
        query.folder.as_deref().is_some_and(|f| !f.is_empty()) || !query.tags.is_empty();
    let order = match query.sort {
        // Unary `+` keeps identical ordering while stopping SQLite from scanning
        // `idx_notes_live_modified` instead of seeking a selective folder or tag index.
        NoteSort::Modified if has_selective_filter => "+n.modified_at",
        NoteSort::Modified => "n.modified_at",
        NoteSort::Created => "n.created_at",
        NoteSort::Title => "n.title",
    };
    let direction = if query.ascending { "ASC" } else { "DESC" };
    // One past the page tells whether more follow.
    let fetch = i64::from(query.limit) + 1;
    let page = format!(
        "SELECT {COLUMNS}, {date} {from} ORDER BY {order} {direction}, n.id \
         LIMIT {fetch} OFFSET {}",
        query.offset
    );
    (format!("SELECT COUNT(*) {from}"), page, args)
}

/// The page `query` asks for.
pub fn list(conn: &Connection, query: &NoteListQuery) -> Result<NoteListPage, StorageError> {
    let use_folded = query.tags.is_empty() || !tag_folds::has_owed(conn)?;
    let (count, page, args) = statements(query, use_folded);
    let total: i64 = conn
        .query_row(&count, params_from_iter(args.iter()), |row| row.get(0))
        .map_err(failed)?;
    let total_u32 = u32::try_from(total).unwrap_or(u32::MAX);
    if total <= 0 || i64::from(query.offset) >= total {
        return Ok(NoteListPage {
            notes: Vec::new(),
            total: total_u32,
            has_more: false,
        });
    }
    if query.limit == 0 {
        return Ok(NoteListPage {
            notes: Vec::new(),
            total: total_u32,
            has_more: true,
        });
    }
    let mut statement = conn.prepare(&page).map_err(failed)?;
    let mut notes = statement
        .query_map(params_from_iter(args.iter()), read_page_row)
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    let has_more = notes.len() > query.limit as usize;
    notes.truncate(query.limit as usize);
    hydrate_page_extras(conn, &mut notes, total as usize)?;
    Ok(NoteListPage {
        notes,
        total: total_u32,
        has_more,
    })
}

/// The ids of every note with a file under `folder` (every note without one), unordered.
pub fn ids(conn: &Connection, folder: Option<&str>) -> Result<Vec<String>, StorageError> {
    let query = NoteListQuery {
        folder: folder.map(str::to_owned),
        ..NoteListQuery::default()
    };
    let (from, args) = matching(&query, true, false);
    let mut statement = conn
        .prepare(&format!("SELECT n.id {from}"))
        .map_err(failed)?;
    let ids = statement
        .query_map(params_from_iter(args.iter()), |row| row.get(0))
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    Ok(ids)
}

/// Live filed journal days in `modified_at DESC, id` order, capped at `limit`.
/// Queries `journal_entries JOIN note_files` directly without scanning `notes` or
/// running per-row `TAGS_COLUMN` / `ICON_COLOR_COLUMN` subqueries.
pub fn list_journal_days(conn: &Connection, limit: u32) -> Result<Vec<ListedNote>, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT j.id, f.path,
                    CASE WHEN substr(name, -3) = '.md' AND length(name) > 3
                         THEN substr(name, 1, length(name) - 3) ELSE name END,
                    j.created_at, j.modified_at, f.file_type, f.mime_type, f.file_size,
                    f.local_only, j.properties, j.date
               FROM journal_entries j
               JOIN (SELECT note_id, path, file_type, mime_type, file_size, local_only,
                            substr(path, length(rtrim(path, replace(path, '/', ''))) + 1) AS name
                       FROM note_files) f ON f.note_id = j.id
              WHERE j.deleted_at IS NULL
              ORDER BY j.modified_at DESC, j.id
              LIMIT ?1",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map([i64::from(limit)], read_journal_day)
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    Ok(rows)
}

/// The live filed journal day matching `date` (`YYYY-MM-DD`), seeking `journal_entries(date)`
/// directly without scanning all notes or days.
pub fn journal_day_by_date(
    conn: &Connection,
    date: &str,
) -> Result<Option<ListedNote>, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT j.id, f.path,
                    CASE WHEN substr(name, -3) = '.md' AND length(name) > 3
                         THEN substr(name, 1, length(name) - 3) ELSE name END,
                    j.created_at, j.modified_at, f.file_type, f.mime_type, f.file_size,
                    f.local_only, j.properties, j.date
               FROM journal_entries j
               JOIN (SELECT note_id, path, file_type, mime_type, file_size, local_only,
                            substr(path, length(rtrim(path, replace(path, '/', ''))) + 1) AS name
                       FROM note_files) f ON f.note_id = j.id
              WHERE j.deleted_at IS NULL AND j.date = ?1
              ORDER BY j.modified_at DESC, j.id
              LIMIT 1",
        )
        .map_err(failed)?;
    let mut rows = statement
        .query_map([date], read_journal_day)
        .map_err(failed)?;
    rows.next().transpose().map_err(failed)
}

fn read_journal_day(row: &Row<'_>) -> rusqlite::Result<ListedNote> {
    let properties: Option<String> = row.get(9)?;
    Ok(ListedNote {
        id: row.get(0)?,
        path: row.get(1)?,
        title: row.get(2)?,
        emoji: None,
        icon_color: None,
        created_at: row.get(3)?,
        modified_at: row.get(4)?,
        aliases: Vec::new(),
        tags: Vec::new(),
        properties: properties
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default(),
        file_type: row.get(5)?,
        mime_type: row.get(6)?,
        file_size: row.get(7)?,
        local_only: row.get::<_, i64>(8)? != 0,
        journal_date: Some(row.get(10)?),
    })
}

/// The live note `id`, when it has a file.
pub fn by_id(conn: &Connection, id: &str) -> Result<Option<ListedNote>, StorageError> {
    one(conn, false, "n.id = ?1", id)
}

/// The live note whose file is at `path` (exactly as stored).
pub fn by_path(conn: &Connection, path: &str) -> Result<Option<ListedNote>, StorageError> {
    one(conn, false, "f.path = ?1", path)
}

/// The live note or journal day `id`, when it has a file, listed as with `include_journals`.
pub fn entry_by_id(conn: &Connection, id: &str) -> Result<Option<ListedNote>, StorageError> {
    one(conn, true, "n.id = ?1", id)
}

/// The live note or journal day whose file is at `path` (exactly as stored), listed as with
/// `include_journals`. Found by the file's id first: a path filter on the days' union would
/// read every note and day.
pub fn entry_by_path(conn: &Connection, path: &str) -> Result<Option<ListedNote>, StorageError> {
    match note_files::by_path(conn, path)? {
        Some(file) => entry_by_id(conn, &file.note_id),
        None => Ok(None),
    }
}

fn one(
    conn: &Connection,
    include_journals: bool,
    filter: &str,
    value: &str,
) -> Result<Option<ListedNote>, StorageError> {
    let mut statement = conn
        .prepare(&one_sql(include_journals, filter))
        .map_err(failed)?;
    let mut rows = statement.query_map([value], read).map_err(failed)?;
    rows.next().transpose().map_err(failed)
}

fn one_sql(include_journals: bool, filter: &str) -> String {
    let (items, date) = if include_journals {
        (WITH_DAYS, "n.date")
    } else {
        ("notes", "NULL")
    };
    format!(
        "SELECT {COLUMNS}, {TAGS_COLUMN}, {date}, {ICON_COLOR_COLUMN} FROM {items} n JOIN note_files f \
         ON f.note_id = n.id WHERE n.deleted_at IS NULL AND {filter}"
    )
}

fn read_page_row(row: &Row<'_>) -> rusqlite::Result<ListedNote> {
    let aliases: Option<String> = row.get(6)?;
    let properties: Option<String> = row.get(11)?;
    Ok(ListedNote {
        id: row.get(0)?,
        path: row.get(1)?,
        title: row.get(2)?,
        emoji: row.get(3)?,
        icon_color: None,
        created_at: row.get(4)?,
        modified_at: row.get(5)?,
        aliases: parse_stored(aliases).unwrap_or_default(),
        tags: Vec::new(),
        properties: properties
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default(),
        file_type: row.get(7)?,
        mime_type: row.get(8)?,
        file_size: row.get(9)?,
        local_only: row.get::<_, i64>(10)? != 0,
        journal_date: row.get(12)?,
    })
}

fn read(row: &Row<'_>) -> rusqlite::Result<ListedNote> {
    let aliases: Option<String> = row.get(6)?;
    let properties: Option<String> = row.get(11)?;
    let tags: Option<String> = row.get(12)?;
    Ok(ListedNote {
        id: row.get(0)?,
        path: row.get(1)?,
        title: row.get(2)?,
        emoji: row.get(3)?,
        icon_color: row.get(14)?,
        created_at: row.get(4)?,
        modified_at: row.get(5)?,
        // A stored list that does not parse lists no aliases rather than failing the list.
        aliases: parse_stored(aliases).unwrap_or_default(),
        tags: tags
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default(),
        properties: properties
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default(),
        file_type: row.get(7)?,
        mime_type: row.get(8)?,
        file_size: row.get(9)?,
        local_only: row.get::<_, i64>(10)? != 0,
        journal_date: row.get(13)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::Db;
    use crate::storage::migrations::{DATA_MIGRATIONS, run};

    fn plan(db: &Db, sql: &str, args: &[SqlValue]) -> Vec<String> {
        db.call_blocking(|conn| {
            let mut statement = conn
                .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
                .map_err(failed)?;
            statement
                .query_map(params_from_iter(args.iter()), |row| row.get::<_, String>(3))
                .map_err(failed)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(failed)
        })
        .expect("plan")
    }

    // A lookup of one note or day searches its keys. A scan of a table would read every note,
    // day or file in the vault per lookup; `SCAN n` reads the one-row union the keys found.
    #[test]
    fn an_entry_lookup_by_id_searches_by_its_key() {
        let db = Db::open_in_memory().expect("open");
        db.call_blocking(|conn| run(conn, DATA_MIGRATIONS))
            .expect("migrate");
        let sql = one_sql(true, "n.id = ?1");
        let steps = plan(&db, &sql, &[SqlValue::Text("x".into())]);
        let scans: Vec<&String> = steps
            .iter()
            .filter(|s| s.starts_with("SCAN") && *s != "SCAN n" && !s.starts_with("SCAN ("))
            .collect();
        assert!(scans.is_empty(), "{steps:#?}");
    }

    // A tag filter seeks `note_tag_index` by `tag_folded` instead of scanning
    // every note in the vault, and per-page tag reads still key on `note_id`.
    #[test]
    fn reads_tags_by_the_listed_note_key() {
        let db = Db::open_in_memory().expect("open");
        db.call_blocking(|conn| run(conn, DATA_MIGRATIONS))
            .expect("migrate");
        let query = NoteListQuery {
            tags: vec!["Work".to_owned()],
            limit: 10,
            ..NoteListQuery::default()
        };
        let (count, page, args) = statements(&query, true);
        let steps = [plan(&db, &count, &args), plan(&db, &page, &args)].concat();

        let tag_tables = [
            "note_tags",
            "note_body_tags",
            "note_tag_index",
            " h",
            " b",
            " t",
        ];
        let scans: Vec<&String> = steps
            .iter()
            .filter(|step| step.starts_with("SCAN") && tag_tables.iter().any(|t| step.contains(t)))
            .collect();
        assert!(scans.is_empty(), "{steps:#?}");
        let folded_seeks = steps
            .iter()
            .filter(|step| step.starts_with("SEARCH") && step.contains("note_tag_index"))
            .count();
        assert!(folded_seeks >= 2, "{steps:#?}");
    }
}
