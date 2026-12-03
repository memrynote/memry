//! Option renames whose notes are still being rewritten (desktop `notes::option_rename`, #3517).
//! Desktop records a rename before it renames the option in the definition and clears it once
//! every note holding the old value holds the new one, so a run a quit or a crash ended is run
//! again at the next open and converges.
//!
//! The queue is one device-local `meta` row (`properties.optionRenameJobs`), a JSON array of
//! `{property, from, to}` in the order the renames were asked: a chain (`A` to `B`, then `B` to
//! `C`) is run in that order. Nothing here syncs: each device rewrites only the notes it renamed
//! the option for, and the rewritten note records carry the new values to the other devices.

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::api::errors::StorageError;
use crate::sync::first_sync_store::{read_meta, write_meta};

const JOBS: &str = "properties.optionRenameJobs";

/// One option rename: the notes whose `property` holds `from` take `to`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OptionRenameJob {
    pub property: String,
    pub from: String,
    pub to: String,
}

/// The recorded renames, oldest first.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Queue {
    pub jobs: Vec<OptionRenameJob>,
    /// A row that did not read, dropped, and why: its notes keep the old value, as before this
    /// queue existed. The caller logs it.
    pub dropped: Option<String>,
}

/// The recorded renames; a row that does not read is dropped and named in [`Queue::dropped`].
pub fn pending(conn: &Connection) -> Result<Queue, StorageError> {
    let Some(raw) = read_meta(conn, JOBS)? else {
        return Ok(Queue::default());
    };
    match serde_json::from_str(&raw) {
        Ok(jobs) => Ok(Queue {
            jobs,
            dropped: None,
        }),
        Err(error) => {
            write(conn, &[])?;
            Ok(Queue {
                jobs: Vec::new(),
                dropped: Some(format!("{} bytes that are not a queue: {error}", raw.len())),
            })
        }
    }
}

/// Queues `job` after the recorded ones; one already queued is not queued twice.
pub fn record(conn: &Connection, job: &OptionRenameJob) -> Result<(), StorageError> {
    let mut jobs = pending(conn)?.jobs;
    if !jobs.contains(job) {
        jobs.push(job.clone());
    }
    write(conn, &jobs)
}

/// Drops the first recorded `job`.
pub fn finish(conn: &Connection, job: &OptionRenameJob) -> Result<(), StorageError> {
    let mut jobs = pending(conn)?.jobs;
    if let Some(at) = jobs.iter().position(|held| held == job) {
        jobs.remove(at);
    }
    write(conn, &jobs)
}

fn write(conn: &Connection, jobs: &[OptionRenameJob]) -> Result<(), StorageError> {
    if jobs.is_empty() {
        conn.execute("DELETE FROM meta WHERE key = ?1", [JOBS])
            .map_err(|error| StorageError::Failed {
                what: error.to_string(),
            })?;
        return Ok(());
    }
    let text = serde_json::to_string(jobs).map_err(|error| StorageError::Failed {
        what: error.to_string(),
    })?;
    write_meta(conn, JOBS, &text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(from: &str, to: &str) -> OptionRenameJob {
        OptionRenameJob {
            property: "Stage".into(),
            from: from.into(),
            to: to.into(),
        }
    }

    fn conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .unwrap();
        conn
    }

    #[test]
    fn renames_queue_in_order_once_each_and_leave_no_row_when_done() {
        let conn = conn();
        record(&conn, &job("A", "B")).unwrap();
        record(&conn, &job("B", "C")).unwrap();
        record(&conn, &job("A", "B")).unwrap();
        assert_eq!(pending(&conn).unwrap().jobs, [job("A", "B"), job("B", "C")]);
        finish(&conn, &job("A", "B")).unwrap();
        assert_eq!(pending(&conn).unwrap().jobs, [job("B", "C")]);
        finish(&conn, &job("B", "C")).unwrap();
        assert_eq!(read_meta(&conn, JOBS).unwrap(), None);
    }

    #[test]
    fn a_queue_that_does_not_read_is_dropped() {
        let conn = conn();
        write_meta(&conn, JOBS, "{not a list").unwrap();
        let queue = pending(&conn).unwrap();
        assert!(queue.jobs.is_empty());
        assert!(queue.dropped.is_some());
        assert_eq!(read_meta(&conn, JOBS).unwrap(), None);
    }
}
