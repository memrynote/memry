//! Option renames whose notes are still being rewritten (desktop `notes::option_rename`, #3517).
//! Desktop records a rename before it renames the option in the definition and clears it once
//! every note holding the old value holds the new one, so a run a quit or a crash ended is run
//! again at the next open and converges.
//!
//! The queue is one device-local `meta` row (`properties.optionRenameJobs`), a JSON array of
//! `{property, from, to}` in the order the renames were asked: a chain (`A` to `B`, then `B` to
//! `C`) is run in that order. A rename is queued every time it is asked, even when an equal job
//! is already queued, since the one at the head may be running already and a note set to `A`
//! after it passed still needs the later one (`A` to `B`, `B` to `A`, `A` to `B`). An entry may
//! carry `attempts`, the runs that held it for a note to try again; a row without it is a job
//! no run held. Nothing here syncs: each device rewrites only the notes it renamed the option
//! for, and the rewritten note records carry the new values to the other devices.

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

/// A queued job as the row holds it.
#[derive(Serialize, Deserialize)]
struct Entry {
    #[serde(flatten)]
    job: OptionRenameJob,
    #[serde(default, skip_serializing_if = "is_zero")]
    attempts: u32,
}

fn is_zero(n: &u32) -> bool {
    *n == 0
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
    let (entries, dropped) = entries(conn)?;
    Ok(Queue {
        jobs: entries.into_iter().map(|entry| entry.job).collect(),
        dropped,
    })
}

fn entries(conn: &Connection) -> Result<(Vec<Entry>, Option<String>), StorageError> {
    let Some(raw) = read_meta(conn, JOBS)? else {
        return Ok((Vec::new(), None));
    };
    match serde_json::from_str(&raw) {
        Ok(entries) => Ok((entries, None)),
        Err(error) => {
            write(conn, &[])?;
            let why = format!("{} bytes that are not a queue: {error}", raw.len());
            Ok((Vec::new(), Some(why)))
        }
    }
}

/// Queues `job` after the recorded ones (see the module comment: an equal job is queued again).
pub fn record(conn: &Connection, job: &OptionRenameJob) -> Result<(), StorageError> {
    let mut entries = entries(conn)?.0;
    entries.push(Entry {
        job: job.clone(),
        attempts: 0,
    });
    write(conn, &entries)
}

/// Drops the first recorded `job`: the one a run took from the head.
pub fn finish(conn: &Connection, job: &OptionRenameJob) -> Result<(), StorageError> {
    let mut entries = entries(conn)?.0;
    if let Some(at) = entries.iter().position(|held| held.job == *job) {
        entries.remove(at);
    }
    write(conn, &entries)
}

/// Drops the last recorded `job`: the one [`record`] queued for a rename that did not land.
pub fn take_back(conn: &Connection, job: &OptionRenameJob) -> Result<(), StorageError> {
    let mut entries = entries(conn)?.0;
    if let Some(at) = entries.iter().rposition(|held| held.job == *job) {
        entries.remove(at);
    }
    write(conn, &entries)
}

/// Counts one more run that held the first recorded `job` for a note to try again, and returns
/// how many held it so far (0 when it is not queued).
pub fn hold(conn: &Connection, job: &OptionRenameJob) -> Result<u32, StorageError> {
    let mut entries = entries(conn)?.0;
    let Some(entry) = entries.iter_mut().find(|held| held.job == *job) else {
        return Ok(0);
    };
    entry.attempts += 1;
    let attempts = entry.attempts;
    write(conn, &entries)?;
    Ok(attempts)
}

fn write(conn: &Connection, entries: &[Entry]) -> Result<(), StorageError> {
    if entries.is_empty() {
        conn.execute("DELETE FROM meta WHERE key = ?1", [JOBS])
            .map_err(|error| StorageError::Failed {
                what: error.to_string(),
            })?;
        return Ok(());
    }
    let text = serde_json::to_string(entries).map_err(|error| StorageError::Failed {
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
    fn renames_queue_in_order_each_time_asked_and_leave_no_row_when_done() {
        let conn = conn();
        record(&conn, &job("A", "B")).unwrap();
        record(&conn, &job("B", "A")).unwrap();
        record(&conn, &job("A", "B")).unwrap();
        assert_eq!(
            pending(&conn).unwrap().jobs,
            [job("A", "B"), job("B", "A"), job("A", "B")]
        );
        finish(&conn, &job("A", "B")).unwrap();
        assert_eq!(pending(&conn).unwrap().jobs, [job("B", "A"), job("A", "B")]);
        finish(&conn, &job("B", "A")).unwrap();
        finish(&conn, &job("A", "B")).unwrap();
        assert_eq!(read_meta(&conn, JOBS).unwrap(), None);
    }

    #[test]
    fn a_rename_taken_back_leaves_the_equal_job_at_the_head() {
        let conn = conn();
        record(&conn, &job("A", "B")).unwrap();
        assert_eq!(hold(&conn, &job("A", "B")).unwrap(), 1);
        record(&conn, &job("A", "B")).unwrap();
        take_back(&conn, &job("A", "B")).unwrap();
        assert_eq!(pending(&conn).unwrap().jobs, [job("A", "B")]);
        assert_eq!(
            hold(&conn, &job("A", "B")).unwrap(),
            2,
            "the head kept its count"
        );
        assert_eq!(hold(&conn, &job("X", "Y")).unwrap(), 0);
    }

    #[test]
    fn a_row_of_jobs_no_run_held_reads() {
        let conn = conn();
        write_meta(&conn, JOBS, r#"[{"property":"Stage","from":"A","to":"B"}]"#).unwrap();
        assert_eq!(pending(&conn).unwrap().jobs, [job("A", "B")]);
        assert_eq!(hold(&conn, &job("A", "B")).unwrap(), 1);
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
