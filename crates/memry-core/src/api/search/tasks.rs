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
}
