//! Desktop's write-time task indexing (`upsertTask` and `deleteFtsTask` on `task.upserted` and
//! `task.deleted`, `search-projector.ts:104-118,587-591`). The vault's desktop search hears every
//! task write ([`crate::storage::task_writes`]); iOS finds tasks through the reindex pass, so
//! this is not on the FFI surface.

use super::Search;
use crate::api::errors::StorageError;
use crate::domain::search;
use crate::storage::task_writes::TaskObserver;

impl Search {
    /// Re-indexes `task_ids` in `fts_tasks` from the committed rows, so a written task is
    /// findable, under its new title, or gone before the next reindex pass.
    ///
    /// Takes the `index.db` writer first and a `data.db` reader under it, the order
    /// [`Search::prune_note_stats`] takes them in. A refresh queued behind the index writer
    /// holds no reader, so a burst of task writes cannot drain the read pool (#3538). The rows
    /// are read under the writer, so of two refreshes of one task the later one writes the
    /// later rows.
    pub fn refresh_tasks(&self, task_ids: &[String]) -> Result<(), StorageError> {
        let data = self.data.clone();
        self.index.call_blocking(|index| {
            data.read_blocking(|data| search::refresh_tasks(data, index, task_ids))
        })
    }
}

/// A failed refresh is logged: the write landed, and the next reindex pass writes the rows.
impl TaskObserver for Search {
    fn tasks_written(&self, task_ids: &[String]) {
        if let Err(error) = self.refresh_tasks(task_ids) {
            eprintln!(
                "memry-core: {} written tasks not refreshed in search: {error}",
                task_ids.len()
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicI64, Ordering};

    use rusqlite::StatementStatus;
    use rusqlite::trace::{TraceEvent, TraceEventCodes};

    use super::*;
    use crate::storage::pool::READER_COUNT;
    use crate::storage::repositories::sync_items::{self, InboundRecord};
    use crate::storage::test_support::temp_dir;
    use crate::storage::{open_data, open_index};

    const NOW: i64 = 1_760_000_000_000;

    /// One refresh per reader waits on the index writer, and a sixth caller still gets a
    /// reader: the refreshes queue without one. Before #3538 each refresh checked out its
    /// reader first, and the read failed with "read pool exhausted".
    #[test]
    fn task_refreshes_queued_on_the_index_writer_leave_the_read_pool_free() {
        let dir = temp_dir("task-refresh-locks");
        let data = open_data(&dir.path().join("data.db")).expect("data.db");
        let task = InboundRecord {
            item_type: "task".to_owned(),
            item_id: "t1".to_owned(),
            payload_json: r#"{"title":"Prune the apricots","projectId":"p"}"#.to_owned(),
            server_cursor: Some(1),
            signer_device_id: Some("device-b".to_owned()),
            updated_at: NOW,
            deleted_at: None,
        };
        data.call_blocking(|conn| sync_items::apply_remote(conn, &task, NOW))
            .expect("seed the task");
        let index = open_index(&dir.path().join("index.db"))
            .expect("index.db")
            .db;
        let search = Search {
            data,
            index,
            pass: Default::default(),
            directory: dir.path().to_path_buf(),
            semantic: None,
            files: None,
        };
        let ids = ["t1".to_owned()];

        let refreshed = std::thread::scope(|scope| {
            let read = search.index.call_blocking(|_| {
                let refreshes: Vec<_> = (0..READER_COUNT)
                    .map(|_| scope.spawn(|| search.refresh_tasks(&ids)))
                    .collect();
                while search.index.writers_waiting() < READER_COUNT {
                    std::thread::yield_now();
                }
                Ok((search.data.read_blocking(|_| Ok(())), refreshes))
            });
            let (read, refreshes) = read.expect("the index writer");
            read.expect("a reader while the refreshes queue");
            refreshes
                .into_iter()
                .map(|refresh| refresh.join().expect("refresh thread"))
                .collect::<Result<Vec<_>, _>>()
        });
        refreshed.expect("every queued refresh");

        let found = search
            .search("apricots".to_owned(), None, 10)
            .expect("search");
        let titles: Vec<_> = found.tasks.into_iter().map(|task| task.title).collect();
        assert_eq!(titles, ["Prune the apricots"]);
    }

    /// Rows the index.db writer stepped through in full-table scans, summed over every
    /// statement that finished while [`count_scans`] was its trace callback.
    static SCANNED: AtomicI64 = AtomicI64::new(0);

    fn count_scans(event: TraceEvent<'_>) {
        if let TraceEvent::Profile(statement, _) = event {
            let steps = statement.get_status(StatementStatus::FullscanStep);
            SCANNED.fetch_add(i64::from(steps), Ordering::SeqCst);
        }
    }

    /// Full-scan steps of one task's refresh, with `others` other tasks indexed.
    fn refresh_scans(others: i64) -> i64 {
        let dir = temp_dir("task-refresh-scan");
        let data = open_data(&dir.path().join("data.db")).expect("data.db");
        let task = InboundRecord {
            item_type: "task".to_owned(),
            item_id: "t1".to_owned(),
            payload_json: r#"{"title":"Graft the quince","projectId":"p"}"#.to_owned(),
            server_cursor: Some(1),
            signer_device_id: Some("device-b".to_owned()),
            updated_at: NOW,
            deleted_at: None,
        };
        data.call_blocking(|conn| sync_items::apply_remote(conn, &task, NOW))
            .expect("seed the task");
        let index = open_index(&dir.path().join("index.db"))
            .expect("index.db")
            .db;
        let search = Search {
            data,
            index,
            pass: Default::default(),
            directory: dir.path().to_path_buf(),
            semantic: None,
            files: None,
        };
        search
            .index
            .call_blocking(|conn| {
                conn.execute(
                    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
                     INSERT INTO fts_tasks (id, title, description, tags)
                     SELECT 'other-' || i, 'Other', '', '' FROM n",
                    [others],
                )
                .map_err(crate::domain::search::failed)?;
                conn.execute(
                    "INSERT INTO fts_tasks (id, title, description, tags) VALUES ('t1', 'Old', '', '')",
                    [],
                )
                .map_err(crate::domain::search::failed)?;
                conn.trace_v2(TraceEventCodes::SQLITE_TRACE_PROFILE, Some(count_scans));
                Ok(())
            })
            .expect("seed the index");

        SCANNED.store(0, Ordering::SeqCst);
        search.refresh_tasks(&["t1".to_owned()]).expect("refresh");
        let scanned = SCANNED.load(Ordering::SeqCst);
        search
            .index
            .call_blocking(|conn| {
                conn.trace_v2(TraceEventCodes::SQLITE_TRACE_PROFILE, None);
                Ok(())
            })
            .expect("stop tracing");

        let found = search
            .search("quince".to_owned(), None, 10)
            .expect("search");
        let titles: Vec<_> = found.tasks.into_iter().map(|task| task.title).collect();
        assert_eq!(titles, ["Graft the quince"]);
        scanned
    }

    /// A task write's refresh finds the task's rows by id, so the rows it scans do not grow
    /// with the vault. A scan of `fts_tasks` made each write O(tasks): 30 down to 4 tasks/s
    /// as a seed grew (#3538).
    #[test]
    fn a_task_refresh_scans_no_more_rows_in_a_larger_vault() {
        assert_eq!(refresh_scans(2_000), refresh_scans(10));
    }
}
