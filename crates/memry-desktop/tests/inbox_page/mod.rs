//! The `inbox: list 100` row's page read, shared by `benches/vault_queries.rs` and the test that
//! holds it to Electron's rows and order (`tests/inbox_page_query.rs`).

/// Electron's `listInbox` select (`apps/desktop/scripts/sqlite-memory-benchmark.ts:446-453`),
/// plus `deleted_at IS NULL`: this schema keeps a deleted capture's row as a tombstone, Electron
/// deletes the row (`apps/desktop/src/main/inbox/crud.ts:259`).
///
/// The unary `+` keeps the planner off the `filed_at` and `archived_at` indexes. Without it,
/// SQLite reads every unarchived row through `inbox_items_archived` and sorts them all in a temp
/// B-tree before the LIMIT, as Electron's plan does. With it, it walks `inbox_items_created`
/// backwards and stops after the page. `rowid` keeps the order of equal `created_at` values that
/// sort gave: rowid ascending.
pub const INBOX_PAGE: &str = "SELECT id, title FROM inbox_items
     WHERE +filed_at IS NULL AND +archived_at IS NULL AND +deleted_at IS NULL
     ORDER BY created_at DESC, rowid LIMIT 100";

/// Runs `sql` as a page read: prepared on every call, as better-sqlite3's `prepare` in Electron's
/// benchmark.
pub fn inbox_page(
    conn: &rusqlite::Connection,
    sql: &str,
) -> rusqlite::Result<Vec<(String, String)>> {
    conn.prepare(sql)?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect()
}
