//! The paths whose fact failed, retried with doubling delays until the next open.

use std::collections::HashMap;
use std::time::Instant;

use super::{FIRST_RETRY, MAX_RETRIES};

/// Paths whose fact failed, with their next attempt.
#[derive(Default)]
pub(super) struct Retries {
    by_path: HashMap<String, Retry>,
}

struct Retry {
    attempts: u32,
    due: Option<Instant>,
    /// A folder's fact (`FolderFound`, `FolderGone`): not a file the walk owes a row.
    folder: bool,
}

impl Retries {
    pub(super) fn schedule(&mut self, path: String, now: Instant) {
        self.schedule_fact(path, now, false);
    }

    /// [`Self::schedule`] for a folder's fact, which leaves the walk's count alone
    /// ([`Self::owes_no_file`]).
    pub(super) fn schedule_folder(&mut self, path: String, now: Instant) {
        self.schedule_fact(path, now, true);
    }

    fn schedule_fact(&mut self, path: String, now: Instant, folder: bool) {
        let retry = self.by_path.entry(path).or_insert(Retry {
            attempts: 0,
            due: None,
            folder,
        });
        // The latest fact says what the path is now: a file where a folder was owes the walk
        // its row, and a folder where a file was owes none.
        retry.folder = folder;
        retry.attempts += 1;
        if retry.attempts > MAX_RETRIES {
            if retry.attempts == MAX_RETRIES + 1 {
                tracing::warn!(
                    scope = "vault_consumer",
                    "a vault file failed {MAX_RETRIES} times; the next open tries again"
                );
            }
            retry.due = None;
            return;
        }
        retry.due = Some(now + FIRST_RETRY * 2u32.pow(retry.attempts - 1));
    }

    /// Applies `path` again at `at`: a wait, not a failure, so its attempts stay as they are.
    pub(super) fn wait(&mut self, path: String, at: Instant) {
        let retry = self.by_path.entry(path).or_insert(Retry {
            attempts: 0,
            due: None,
            folder: false,
        });
        retry.due = Some(at);
    }

    /// A path that was applied starts its count again the next time it fails.
    pub(super) fn succeeded(&mut self, path: &str) -> bool {
        self.by_path.remove(path).is_some()
    }

    /// No file waits for a retry, nor gave up until the next open. A folder's fact is no file
    /// the walk owes a row, so it never holds the walk back.
    pub(super) fn owes_no_file(&self) -> bool {
        self.by_path.values().all(|retry| retry.folder)
    }

    pub(super) fn next_due(&self) -> Option<Instant> {
        self.by_path.values().filter_map(|r| r.due).min()
    }

    pub(super) fn due(&mut self, now: Instant) -> Vec<String> {
        let mut due = Vec::new();
        for (path, retry) in &mut self.by_path {
            if retry.due.is_some_and(|at| at <= now) {
                retry.due = None;
                due.push(path.clone());
            }
        }
        due
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[test]
    fn a_path_is_retried_with_doubling_delays_and_then_left_for_the_next_open() {
        let t0 = Instant::now();
        let mut retries = Retries::default();
        let mut at = t0;
        for n in 0..MAX_RETRIES {
            retries.schedule("a.md".into(), at);
            let due = retries.next_due().expect("a retry is due");
            assert_eq!(due - at, FIRST_RETRY * 2u32.pow(n));
            assert!(retries.due(due - Duration::from_millis(1)).is_empty());
            assert_eq!(retries.due(due), vec!["a.md".to_owned()]);
            at = due;
        }
        retries.schedule("a.md".into(), at);
        assert_eq!(retries.next_due(), None, "a sixth attempt was scheduled");
    }

    #[test]
    fn a_path_that_was_applied_starts_its_count_again() {
        let t0 = Instant::now();
        let mut retries = Retries::default();
        for _ in 0..MAX_RETRIES {
            retries.schedule("a.md".into(), t0);
        }
        retries.succeeded("a.md");
        retries.schedule("a.md".into(), t0);
        assert_eq!(retries.next_due(), Some(t0 + FIRST_RETRY));
    }

    /// A file that waits to settle is applied at the instant asked, and the wait is no attempt:
    /// a path that failed before keeps its count, and is not given up.
    #[test]
    fn a_wait_is_due_when_asked_and_counts_no_attempt() {
        let t0 = Instant::now();
        let at = t0 + Duration::from_millis(1500);
        let mut retries = Retries::default();
        for _ in 0..MAX_RETRIES {
            retries.wait("a.md".into(), at);
            assert_eq!(retries.next_due(), Some(at));
            assert_eq!(retries.due(at), vec!["a.md".to_owned()]);
        }
        retries.schedule("a.md".into(), t0);
        assert_eq!(retries.next_due(), Some(t0 + FIRST_RETRY));
    }

    /// A folder's fact retried or given up owes the walk no file; a file's does.
    #[test]
    fn a_folder_fact_given_up_owes_the_walk_no_file() {
        let t0 = Instant::now();
        let mut retries = Retries::default();
        for _ in 0..=MAX_RETRIES {
            retries.schedule_folder("Work".into(), t0);
        }
        assert_eq!(retries.next_due(), None, "given up");
        assert!(retries.owes_no_file());
        retries.schedule("a.md".into(), t0);
        assert!(!retries.owes_no_file());
    }

    /// A path's latest failed fact says what it is now: a file failing where a folder failed
    /// before owes the walk its row, and a folder failing where a file failed owes none.
    #[test]
    fn a_path_owes_the_walk_a_file_as_its_latest_failed_fact_says() {
        let t0 = Instant::now();
        let mut retries = Retries::default();
        retries.schedule_folder("Work".into(), t0);
        retries.schedule("Work".into(), t0);
        assert!(!retries.owes_no_file(), "a file failed at Work last");
        retries.schedule_folder("Work".into(), t0);
        assert!(retries.owes_no_file(), "a folder failed at Work last");
    }
}
