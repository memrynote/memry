//! The OCR read's own timeout (`ocr-engine.ts:24`: 180 s, where a PDF call gets 120 s), against
//! the stub worker. Time is never asserted from above: the slow read must outlive the PDF timeout
//! and still answer, and the hung read must end with its child replaced.
//!
//! A background worker (`Supervisor::in_background`, as the app runs OCR: `ocr-engine.ts:102-111,
//! 164`) reads its child's state at each timeout: a read that keeps computing outlives it up to
//! eight more periods, and a hung one still ends. On macOS the child runs in background QoS
//! (`ps -o pri` 4) except while a caller lifts it.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use memry_ml_worker::{Limits, Supervisor, SystemClock, WorkerError};

fn supervisor(limits: Limits) -> Supervisor {
    Supervisor::new(
        PathBuf::from(env!("CARGO_BIN_EXE_memry-ml-worker-stub")),
        Vec::new(),
        limits,
        Arc::new(SystemClock),
    )
}

fn read(worker: &Supervisor, behaviour: &str) -> Result<String, WorkerError> {
    worker.recognize(Path::new("tessdata"), &[behaviour.into()], Vec::new())
}

#[test]
fn an_ocr_read_gets_the_ocr_timeout_not_the_op_timeout() {
    let worker = supervisor(Limits {
        op_timeout: Duration::from_millis(100),
        ocr_timeout: Duration::from_secs(60),
        ..Limits::default()
    });
    assert_eq!(read(&worker, "slow:600"), Ok("read".into()));
}

#[test]
fn a_hung_ocr_read_is_killed_at_the_ocr_timeout_and_the_next_read_restarts() {
    let worker = supervisor(Limits {
        op_timeout: Duration::from_secs(60),
        ocr_timeout: Duration::from_millis(300),
        ..Limits::default()
    });
    assert_eq!(read(&worker, "eng"), Ok("read".into()));
    let hung = worker.pid().expect("running");
    assert_eq!(
        read(&worker, "hang"),
        Err(WorkerError::Timeout { op: "ocr" })
    );
    assert_eq!(worker.pid(), None, "the hung child was killed");
    assert_eq!(read(&worker, "eng"), Ok("read".into()));
    assert_ne!(worker.pid(), Some(hung), "a new child answered");
}

#[cfg(unix)]
#[test]
fn a_background_read_that_keeps_computing_outlives_its_timeout() {
    let worker = supervisor(Limits {
        ocr_timeout: Duration::from_millis(300),
        ..Limits::default()
    })
    .in_background();
    assert_eq!(read(&worker, "busy:1500"), Ok("read".into()));
}

#[test]
fn a_hung_or_endlessly_computing_background_read_still_times_out() {
    let background = |period| {
        supervisor(Limits {
            ocr_timeout: period,
            ..Limits::default()
        })
        .in_background()
    };
    let worker = background(Duration::from_millis(100));
    assert_eq!(
        read(&worker, "hang"),
        Err(WorkerError::Timeout { op: "ocr" })
    );
    // A period long enough that the spinning child uses the 100 ms that counts as working in
    // each one; a child held back gets more periods until it runs again.
    let worker = background(Duration::from_millis(500));
    assert_eq!(
        read(&worker, "busy:600000"),
        Err(WorkerError::Timeout { op: "ocr" })
    );
    assert_eq!(worker.pid(), None, "the spinning child was killed");
}

#[cfg(target_os = "macos")]
#[test]
fn a_waiting_caller_lifts_the_background_child_and_a_child_started_meanwhile_starts_lifted() {
    let pri = |worker: &Supervisor| {
        let pid = worker.pid().expect("running").to_string();
        let out = std::process::Command::new("ps")
            .args(["-o", "pri=", "-p", &pid])
            .output()
            .expect("ps");
        String::from_utf8(out.stdout).unwrap().trim().to_owned()
    };
    let worker = supervisor(Limits::default()).in_background();
    assert_eq!(read(&worker, "eng"), Ok("read".into()));
    assert_eq!(pri(&worker), "4");

    worker.foreground(true);
    worker.foreground(true);
    assert_ne!(pri(&worker), "4");
    worker.foreground(false);
    assert_ne!(pri(&worker), "4", "one caller still waits");
    worker.foreground(false);
    assert_eq!(pri(&worker), "4");

    worker.stop();
    worker.foreground(true);
    assert_eq!(read(&worker, "eng"), Ok("read".into()));
    assert_ne!(pri(&worker), "4");
    worker.foreground(false);
    assert_eq!(pri(&worker), "4");
}
