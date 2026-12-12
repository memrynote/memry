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
use crate::storage::nested_tx;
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
    edit(conn, |entries| {
        entries.push(Entry {
            job: job.clone(),
            attempts: 0,
        });
    })
}

/// Drops the first recorded `job`: the one a run took from the head.
pub fn finish(conn: &Connection, job: &OptionRenameJob) -> Result<(), StorageError> {
    edit(conn, |entries| {
        if let Some(at) = entries.iter().position(|held| held.job == *job) {
            entries.remove(at);
        }
    })
}

/// Drops the last recorded `job`: the one [`record`] queued for a rename that did not land.
pub fn take_back(conn: &Connection, job: &OptionRenameJob) -> Result<(), StorageError> {
    edit(conn, |entries| {
        if let Some(at) = entries.iter().rposition(|held| held.job == *job) {
            entries.remove(at);
        }
    })
}

/// Counts one more run that held the first recorded `job` for a note to try again, and returns
/// how many held it so far (0 when it is not queued).
pub fn hold(conn: &Connection, job: &OptionRenameJob) -> Result<u32, StorageError> {
    edit(conn, |entries| {
        let entry = entries.iter_mut().find(|held| held.job == *job)?;
        entry.attempts += 1;
        Some(entry.attempts)
    })
    .map(Option::unwrap_or_default)
}

/// Reads the queue, changes it and writes it back in one transaction, which takes the write lock
/// before the read (`BEGIN IMMEDIATE`): the command line queues renames from a second process, and
/// a queue another connection wrote between this read and this write would be lost.
fn edit<T>(
    conn: &Connection,
    change: impl FnOnce(&mut Vec<Entry>) -> T,
) -> Result<T, StorageError> {
    let failed = |error: rusqlite::Error| StorageError::Failed {
        what: error.to_string(),
    };
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let mut entries = entries(&tx)?.0;
    let out = change(&mut entries);
    write(&tx, &entries)?;
    tx.commit().map_err(failed)?;
    Ok(out)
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

    /// Set by [`busy`] once the queue's writer first waited on the other connection's lock.
    static WAITED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

    fn busy(_tries: i32) -> bool {
        WAITED.store(true, std::sync::atomic::Ordering::SeqCst);
        std::thread::sleep(std::time::Duration::from_millis(1));
        true
    }

    /// A second process (the command line beside the app) queues a rename while this one holds
    /// the write lock: once the queue's writer waits, the holder writes its own job and commits.
    /// The writer reads the queue only after that commit, so both jobs stay; a read taken before
    /// the wait would write the queue back without the holder's job.
    #[test]
    fn a_queue_written_while_this_edit_waits_keeps_both_jobs() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("data.db");
        let holder = Connection::open(&path).unwrap();
        holder
            .execute_batch(
                "PRAGMA journal_mode = WAL;
                 CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
            )
            .unwrap();
        let held = nested_tx::begin(&holder).unwrap();
        let writer = std::thread::spawn(move || {
            let conn = Connection::open(path).unwrap();
            conn.busy_handler(Some(busy)).unwrap();
            record(&conn, &job("A", "B")).unwrap();
            pending(&conn).unwrap().jobs
        });
        while !WAITED.load(std::sync::atomic::Ordering::SeqCst) {
            std::thread::yield_now();
        }
        let queued = serde_json::to_string(&[Entry {
            job: job("X", "Y"),
            attempts: 0,
        }])
        .unwrap();
        write_meta(&held, JOBS, &queued).unwrap();
        held.commit().unwrap();
        assert_eq!(writer.join().unwrap(), [job("X", "Y"), job("A", "B")]);
    }
}
