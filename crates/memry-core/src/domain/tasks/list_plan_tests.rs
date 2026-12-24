//! The task reads probe each task's `sync_items` record through the
//! `sync_items_live` partial index (migration 0054, #7585), not the table row.

use super::LIVE;
use crate::storage::open_data;

fn plan(sql: &str) -> Vec<String> {
    let dir = tempfile::tempdir().expect("temp dir");
    let db = open_data(&dir.path().join("data.db")).expect("open data.db");
    db.read_blocking(|conn| {
        let mut statement = conn
            .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
            .map_err(crate::domain::notes::failed)?;
        let steps = statement
            .query_map([], |row| row.get::<_, String>(3))
            .map_err(crate::domain::notes::failed)?;
        steps
            .collect::<Result<_, _>>()
            .map_err(crate::domain::notes::failed)
    })
    .expect("plan")
}

#[test]
fn the_task_reads_probe_live_records_through_the_partial_index() {
    let reads = [
        // `page`: the ordered page scan and the `total` count.
        format!(
            "SELECT t.id {LIVE} AND t.completed_at IS NULL AND t.archived_at IS NULL
              ORDER BY t.position ASC, t.id"
        ),
        format!("SELECT COUNT(*) {LIVE} AND t.completed_at IS NULL AND t.archived_at IS NULL"),
        // `stats::stats`.
        format!(
            "SELECT COUNT(*), COALESCE(SUM(t.due_date < '2026-04-16'), 0)
             {LIVE} AND t.archived_at IS NULL"
        ),
        // `subtasks` and the dated views (`ids_where`).
        format!("SELECT t.id {LIVE} AND t.parent_id = 'a1' ORDER BY t.position, t.id"),
    ];
    for sql in &reads {
        let steps = plan(sql);
        assert!(
            steps
                .iter()
                .any(|step| step.contains("sync_items") && step.contains("sync_items_live")),
            "{sql}\n{steps:?}"
        );
    }
}
