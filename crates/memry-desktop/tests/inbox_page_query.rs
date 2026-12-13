//! The bench's `inbox: list 100` read (#7586) returns Electron's rows in Electron's order, and
//! reads the page through `inbox_items_created` instead of sorting every unarchived row.

use memry_core::api::errors::StorageError;
use memry_core::storage::{Db, open_data};

use crate::inbox_page::{INBOX_PAGE, inbox_page};

/// Electron's `listInbox` select with this schema's tombstone filter, as the bench ran it before
/// #7586.
const ELECTRON_INBOX_PAGE: &str = "SELECT id, title FROM inbox_items
     WHERE filed_at IS NULL AND archived_at IS NULL AND deleted_at IS NULL
     ORDER BY created_at DESC LIMIT 100";

fn failed(err: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: err.to_string(),
    }
}

/// Inserts captures `from..to`: three share each `created_at`, some have none, and some are
/// filed, archived or deleted.
fn seed(db: &Db, from: i64, to: i64) {
    db.call_blocking(|conn| {
        let tx = conn.transaction().map_err(failed)?;
        for i in from..to {
            let at = |every: i64| (i % every == 0).then_some(1_765_000_000_000 + i);
            tx.execute(
                "INSERT INTO inbox_items (id, title, created_at, filed_at, archived_at, deleted_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                rusqlite::params![
                    // Ids that do not sort with the insert order, so `id` cannot stand in for rowid.
                    format!("{:08x}", (i * 7_919) % 100_003),
                    format!("Capture {i}"),
                    (i % 17 != 5).then_some(1_765_000_000_000 + i / 3),
                    at(7),
                    at(11),
                    at(13),
                ],
            )
            .map_err(failed)?;
        }
        tx.commit().map_err(failed)
    })
    .unwrap();
}

fn page(db: &Db, sql: &str) -> Vec<(String, String)> {
    db.read_blocking(|conn| inbox_page(conn, sql).map_err(failed))
        .unwrap()
}

#[test]
fn inbox_page_returns_electrons_rows_in_electrons_order() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_data(&dir.path().join("data.db")).unwrap();

    // Fewer active captures than a page: every one, those without `created_at` last.
    seed(&db, 0, 120);
    let short = page(&db, ELECTRON_INBOX_PAGE);
    assert!(short.len() < 100, "a short page: {}", short.len());
    assert_eq!(page(&db, INBOX_PAGE), short);

    // More than a page: the same newest 100.
    seed(&db, 120, 900);
    let full = page(&db, ELECTRON_INBOX_PAGE);
    assert_eq!(full.len(), 100);
    assert_eq!(page(&db, INBOX_PAGE), full);
}

#[test]
fn inbox_page_walks_the_created_index_instead_of_sorting_every_row() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_data(&dir.path().join("data.db")).unwrap();
    let plan: Vec<String> = db
        .read_blocking(|conn| {
            let mut statement = conn
                .prepare(&format!("EXPLAIN QUERY PLAN {INBOX_PAGE}"))
                .map_err(failed)?;
            statement
                .query_map([], |row| row.get(3))
                .map_err(failed)?
                .collect::<rusqlite::Result<_>>()
                .map_err(failed)
        })
        .unwrap();
    assert!(
        plan.iter()
            .any(|step| step == "SCAN inbox_items USING INDEX inbox_items_created"),
        "{plan:?}"
    );
    assert!(
        !plan
            .iter()
            .any(|step| step == "USE TEMP B-TREE FOR ORDER BY"),
        "{plan:?}"
    );
}
