//! What the write-back thread runs behind its passes ([`WriteBack::after_passes`]) and the notes
//! it still owes ([`WriteBack::pending`]): the quit keeps a note's close version once the
//! note's pass has written its file, not before it.

use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::schedule::{Fake, WAIT, eventually, start};

/// A job that records how many passes had finished when it ran.
fn record(fake: &Fake) -> (Arc<Mutex<Option<usize>>>, impl FnOnce() + Send + 'static) {
    let ran = Arc::new(Mutex::new(None));
    let job = {
        let (fake, ran) = (fake.clone(), ran.clone());
        move || *ran.lock().unwrap() = Some(fake.finished())
    };
    (ran, job)
}

#[test]
fn a_job_runs_once_every_scheduled_pass_has_finished() {
    let fake = Fake::default();
    fake.with(|s| s.shut = true);
    let (writeback, _) = start(&fake);
    writeback.schedule("n1");
    writeback.schedule("n2");
    let (ran, job) = record(&fake);
    writeback.after_passes(job);

    // The first pass runs and stays shut, the second waits behind it.
    assert!(!writeback.flush(Duration::from_millis(200)));
    assert_eq!(*ran.lock().unwrap(), None, "the job ran with passes left");

    fake.with(|s| s.shut = false);
    eventually("the job", || ran.lock().unwrap().is_some());
    assert_eq!(*ran.lock().unwrap(), Some(2));
}

#[test]
fn a_stop_runs_the_job_before_it_returns() {
    let fake = Fake::default();
    let (writeback, _) = start(&fake);
    writeback.schedule("n1");
    let (ran, job) = record(&fake);
    writeback.after_passes(job);

    writeback.stop();

    assert_eq!(*ran.lock().unwrap(), Some(1));
}

#[test]
fn a_job_with_no_pass_left_runs_at_once() {
    let fake = Fake::default();
    let (writeback, _) = start(&fake);
    let (ran, job) = record(&fake);
    writeback.after_passes(job);
    eventually("the job", || ran.lock().unwrap().is_some());
    assert_eq!(*ran.lock().unwrap(), Some(0));
}

#[test]
fn a_job_after_the_thread_ended_runs_on_the_calling_thread() {
    let fake = Fake::default();
    let (writeback, _) = start(&fake);
    writeback.stop();
    let (ran, job) = record(&fake);
    writeback.after_passes(job);
    assert_eq!(*ran.lock().unwrap(), Some(0));
}

#[test]
fn a_job_that_panics_leaves_the_next_job_and_the_passes_running() {
    let fake = Fake::default();
    let (writeback, _) = start(&fake);
    writeback.after_passes(|| panic!("a job panicked"));
    let (ran, job) = record(&fake);
    writeback.after_passes(job);
    eventually("the next job", || ran.lock().unwrap().is_some());
    writeback.schedule("n1");
    assert!(writeback.flush(WAIT));
    assert_eq!(fake.finished(), 1);
}

#[test]
fn the_pending_notes_are_the_scheduled_and_the_running() {
    let fake = Fake::default();
    fake.with(|s| s.shut = true);
    let (writeback, _) = start(&fake);
    assert!(writeback.pending().is_empty());
    writeback.schedule("n1");
    writeback.schedule("n2");
    // One runs, shut, and the other is scheduled behind it.
    assert!(!writeback.flush(Duration::from_millis(200)));
    let both: HashSet<String> = ["n1", "n2"].map(String::from).into();
    assert_eq!(writeback.pending(), both);

    fake.with(|s| s.shut = false);
    assert!(writeback.flush(WAIT));
    assert!(writeback.pending().is_empty());
}
