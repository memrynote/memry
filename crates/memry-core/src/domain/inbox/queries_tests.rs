use super::*;
use crate::storage::open_data;

/// The default page walks `inbox_items_created` and stops after the page, instead of reading
/// every unarchived row through `inbox_items_archived` and sorting them all (#7586).
#[test]
fn the_default_page_walks_the_created_index() {
    let dir = tempfile::tempdir().unwrap();
    let db = open_data(&dir.path().join("data.db")).unwrap();
    let (rows, _) = list_page_sql(&ListPage {
        item_type: None,
        include_snoozed: false,
        sort: ListSort::Created,
        ascending: false,
        limit: 100,
        offset: 0,
    });
    let plan: Vec<String> = db
        .read_blocking(|conn| {
            let mut statement = conn
                .prepare(&format!("EXPLAIN QUERY PLAN {rows}"))
                .map_err(failed)?;
            statement
                .query_map(params![None::<String>, 100, 0], |row| row.get(3))
                .map_err(failed)?
                .collect::<rusqlite::Result<_>>()
                .map_err(failed)
        })
        .unwrap();
    assert!(
        plan.iter().any(|step| step.contains("inbox_items_created"))
            && !plan
                .iter()
                .any(|step| step.contains("inbox_items_archived")
                    || step.contains("inbox_items_filed")),
        "{plan:?}"
    );
}
