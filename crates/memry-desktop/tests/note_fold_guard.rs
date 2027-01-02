//! Regression tests for NoteFold's circuit breaker, sliding-window unattended budget, and
//! persistence across vault reopen / restart and note-change wakeups (#8078).

use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::Duration;

use memry_desktop::fold::queue::{FoldLastRun, LastRunStatus};
use memry_desktop::fold::{FoldLimits, FoldStatus, PauseReason};
use memry_desktop::session::OpenSource;
use serde_json::json;

use crate::note_fold_service::{Reply, WAIT, sectioned, world, world_with};

const IDLE: Duration = Duration::from_secs(30);

fn wrong_shape() -> Reply {
    Reply::Raw(json!({ "sectionTakeaway": "One line.", "paragraphs": [] }))
}

/// Sustained invalid/schema-mismatch responses on a multi-chunk note trip the breaker after 3
/// consecutive failures, cancel the remaining queued chunks, and do not restart after a vault
/// reopen (restart) or a note-change wakeup until the user explicitly resumes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sustained_validation_failures_pause_dispatch_and_survive_restart() {
    let text = sectioned(10, "breaker");
    let mut w = world(&[("a.md", &text)], IDLE);
    let id = w.id_of("a.md");
    w.summarize(true);
    w.hold_runs();
    w.fake.reply((0..10).map(|_| wrong_shape()));

    assert_eq!(w.get(&id).await.status, FoldStatus::Writing);
    // Up to 4 initial slots start concurrently; release 3 so 3 consecutive schema failures land.
    for _ in 0..4 {
        w.next_start().await;
    }
    w.release(3);

    let paused = w.until_status(&id, FoldStatus::Paused).await;
    assert_eq!(paused.pause_reason, Some(PauseReason::Failures));
    assert_eq!(paused.pause_detail, None);
    assert_eq!(
        w.settled_last_run().await,
        FoldLastRun {
            status: LastRunStatus::Paused,
            note_id: Some(id.clone()),
            pause_reason: Some(PauseReason::Failures),
            pause_detail: None,
        }
    );
    // Chunks 5..10 were never dispatched.
    let runs_at_trip = w.fake.runs();
    assert!(
        runs_at_trip <= 4,
        "expected remaining chunks to stay undispatched, ran {runs_at_trip}"
    );

    // Reopening the vault (simulating app restart) must NOT restart the failing workload.
    w.release_all();
    w.e.close();
    w.e.open();
    let after_restart = w.get(&id).await;
    assert_eq!(after_restart.status, FoldStatus::Paused);
    assert_eq!(after_restart.pause_reason, Some(PauseReason::Failures));
    assert_eq!(
        w.fake.runs(),
        runs_at_trip,
        "restart re-dispatched the failing workload"
    );

    // Explicit resume while still broken probes with 1 chunk only, then re-pauses immediately.
    w.fake.replies.lock().unwrap().clear();
    w.fake.reply([wrong_shape()]);
    let resumed = w
        .fold
        .retry(Some(id.clone()))
        .await
        .expect("retry")
        .expect("layers");
    assert_eq!(resumed.status, FoldStatus::Writing);
    let repaused = w.until_status(&id, FoldStatus::Paused).await;
    assert_eq!(repaused.pause_reason, Some(PauseReason::Failures));
    assert_eq!(
        w.fake.runs(),
        runs_at_trip + 1,
        "probe after pause must run a single chunk before re-pausing"
    );

    // Once the backend recovers, explicit resume probes 1 chunk, succeeds, clears persistence,
    // and finishes the note.
    w.fake.replies.lock().unwrap().clear();
    let recovered = w.fold.retry(None).await.expect("retry").expect("layers");
    assert_eq!(recovered.status, FoldStatus::Writing);
    let ready = w.until_status(&id, FoldStatus::Ready).await;
    assert_eq!(ready.pause_reason, None);
    assert_eq!(w.settled_last_run().await.status, LastRunStatus::Idle);

    // A subsequent restart sees no stale pause state.
    w.e.close();
    w.e.open();
    assert_eq!(w.get(&id).await.status, FoldStatus::Ready);
}

#[test]
fn closing_before_the_settings_worker_runs_preserves_the_observed_pause() {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .max_blocking_threads(1)
        .build()
        .unwrap()
        .block_on(async {
            let mut w = world(&[("a.md", &sectioned(4, "close"))], IDLE);
            let id = w.id_of("a.md");
            w.summarize(true);
            w.hold_runs();
            w.fake.reply([Reply::Err("quota exhausted".into())]);
            assert_eq!(w.get(&id).await.status, FoldStatus::Writing);
            w.next_start().await;

            // Queue the settings write behind other blocking work until the vault closes.
            let (release, gate) = std::sync::mpsc::channel();
            let worker = tokio::task::spawn_blocking(move || gate.recv());
            w.release(1);
            w.replied.recv().await.unwrap();
            assert_eq!(w.fold.last_run().status, LastRunStatus::Paused);
            w.e.close();
            release.send(()).unwrap();
            worker.await.unwrap().unwrap();
            // Let the finished job release its index handle on this single-thread runtime.
            assert_eq!(w.next_update().await, id);

            w.e.open();
            assert_eq!(w.get(&id).await.status, FoldStatus::Paused);
        });
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_late_close_preserves_the_old_pause_and_leaves_the_new_vault_usable() {
    let mut results = Vec::new();
    for switch in [true, false] {
        let mut w = world(&[("a.md", &sectioned(4, "late-close"))], IDLE);
        let id = w.id_of("a.md");
        w.summarize(true);
        w.hold_runs();
        w.fake.reply([Reply::Err("quota exhausted".into())]);
        assert_eq!(w.get(&id).await.status, FoldStatus::Writing);
        w.next_start().await;

        // Keep A's settings write in flight past the session's close-hook deadline.
        let db = w.e.core().db_handle();
        let old = Arc::downgrade(&w.e.core.take().unwrap());
        let (held, ready) = tokio::sync::oneshot::channel();
        let (release, gate) = std::sync::mpsc::channel();
        let writer = std::thread::spawn({
            let db = db.clone();
            move || {
                db.call_blocking(|_| {
                    held.send(()).unwrap();
                    gate.recv().unwrap();
                    Ok(())
                })
            }
        });
        ready.await.unwrap();
        w.release(1);
        tokio::time::timeout(WAIT, async {
            while db.writers_waiting() == 0 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("pause write queued");
        assert_eq!(w.fold.last_run().status, LastRunStatus::Paused);
        drop(db);

        let b = w.e._dir.path().join("b");
        std::fs::create_dir(&b).unwrap();
        if switch {
            w.e.session.switch(&b).unwrap();
        } else {
            w.e.close();
            w.e.session.open(&b, OpenSource::Select).unwrap();
        }
        release.send(()).unwrap();
        writer.join().unwrap().unwrap();
        tokio::time::timeout(WAIT, async {
            while old.strong_count() != 0 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("A's close hook released its vault");
        assert_eq!(w.fold.last_run().status, LastRunStatus::Idle);
        results.push(w.fold.get("missing").await.map(|layers| layers.status));
        w.e.close();
        w.e.open();
        assert_eq!(w.get(&id).await.pause_reason, Some(PauseReason::RateLimit));
    }
    for result in &results {
        assert!(
            matches!(result, Ok(FoldStatus::Short)),
            "switch and close/open: {results:?}"
        );
    }
}

/// A quota/rate-limit/auth error trips the circuit breaker on the very first failure.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn quota_or_rate_limit_error_pauses_on_first_failure() {
    let text = sectioned(8, "ratelimit");
    let mut w = world(&[("a.md", &text)], IDLE);
    let id = w.id_of("a.md");
    w.summarize(true);
    w.hold_runs();
    w.fake.reply([Reply::Err(
        "claude_cli failed: You've hit your limit · resets 5am".into(),
    )]);

    assert_eq!(w.get(&id).await.status, FoldStatus::Writing);
    for _ in 0..4 {
        w.next_start().await;
    }
    w.release(1);

    let paused = w.until_status(&id, FoldStatus::Paused).await;
    assert_eq!(paused.pause_reason, Some(PauseReason::RateLimit));
    assert_eq!(
        paused.pause_detail.as_deref(),
        Some("You've hit your limit · resets 5am")
    );
    assert_eq!(
        w.settled_last_run().await,
        FoldLastRun {
            status: LastRunStatus::Paused,
            note_id: Some(id.clone()),
            pause_reason: Some(PauseReason::RateLimit),
            pause_detail: Some("You've hit your limit · resets 5am".into()),
        }
    );
    assert!(w.fake.runs() <= 4, "chunks 5..8 must never start");

    // Reopening the vault preserves the sanitized usage-limit detail for the UI.
    w.release_all();
    w.e.close();
    w.e.open();
    let after_restart = w.get(&id).await;
    assert_eq!(after_restart.status, FoldStatus::Paused);
    assert_eq!(
        after_restart.pause_detail.as_deref(),
        Some("You've hit your limit · resets 5am")
    );
    assert_eq!(
        w.fold.last_run().pause_detail.as_deref(),
        Some("You've hit your limit · resets 5am")
    );
}

/// Wake / note changes while paused do not schedule timers or restart background runs.
#[tokio::test(start_paused = true)]
async fn note_changes_while_paused_do_not_restart_work() {
    let text = sectioned(6, "wake");
    let mut w = world(&[("a.md", &text)], IDLE);
    let id = w.id_of("a.md");
    w.summarize(true);
    w.fake
        .reply([Reply::Err("HTTP 429 Too Many Requests".into())]);

    let paused = w.until_status(&id, FoldStatus::Paused).await;
    assert_eq!(paused.pause_reason, Some(PauseReason::RateLimit));
    let runs_at_pause = w.fake.runs();

    w.fold.note_changed(&id);
    tokio::time::advance(IDLE * 3).await;
    tokio::task::yield_now().await;
    assert_eq!(
        w.fake.runs(),
        runs_at_pause,
        "note change after pause must not restart background folding"
    );
}

/// The sliding-window unattended budget caps even successful bursts and resumes on explicit retry.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unattended_window_budget_caps_successful_bursts_until_resume() {
    let clock = Arc::new(AtomicI64::new(1_000_000));
    let clock_fn = {
        let clock = clock.clone();
        Arc::new(move || clock.load(Ordering::SeqCst))
    };
    let limits = FoldLimits {
        consecutive_failure_limit: 3,
        window_chunk_limit: 3,
        budget_window: Duration::from_secs(600),
    };
    let text = sectioned(6, "budget");
    let mut w = world_with(&[("a.md", &text)], IDLE, None, limits, clock_fn);
    let id = w.id_of("a.md");
    w.summarize(true);

    let paused = w.until_status(&id, FoldStatus::Paused).await;
    assert_eq!(paused.pause_reason, Some(PauseReason::Budget));
    assert_eq!(
        w.fake.runs(),
        3,
        "window budget must cap unattended starts at 3 chunks"
    );
    assert_eq!(
        w.settled_last_run().await,
        FoldLastRun {
            status: LastRunStatus::Paused,
            note_id: Some(id.clone()),
            pause_reason: Some(PauseReason::Budget),
            pause_detail: None,
        }
    );

    // Restart keeps the budget pause active until the user resumes.
    w.e.close();
    w.e.open();
    assert_eq!(w.get(&id).await.status, FoldStatus::Paused);
    assert_eq!(w.fake.runs(), 3);

    // Explicit resume resets the window budget and finishes the remaining 3 cached-missing chunks.
    let resumed = w.fold.retry(None).await.expect("retry").expect("layers");
    assert_eq!(resumed.status, FoldStatus::Writing);
    let ready = w.until_status(&id, FoldStatus::Ready).await;
    assert_eq!(ready.pause_reason, None);
    assert_eq!(w.fake.runs(), 6);
}

/// Explicit settings changes (`clear_pause`) unblock folding without needing a separate retry.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn clearing_pause_after_settings_change_unblocks_folding() {
    let text = sectioned(4, "clear");
    let mut w = world(&[("a.md", &text)], IDLE);
    let id = w.id_of("a.md");
    w.summarize(true);
    w.fake.reply([Reply::Err("quota exhausted".into())]);

    let paused = w.until_status(&id, FoldStatus::Paused).await;
    assert_eq!(paused.pause_reason, Some(PauseReason::RateLimit));

    w.fake.replies.lock().unwrap().clear();
    w.fold.clear_pause();
    let ready = w.until_status(&id, FoldStatus::Ready).await;
    assert_eq!(ready.pause_reason, None);
}

/// Clearing pause while a resumed probe is still in flight (`Breaker::Probing`) must also clear
/// the persisted pause on disk so a subsequent restart does not re-pause.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn clear_pause_during_probing_clears_persisted_state_across_restart() {
    let text = sectioned(4, "probe-clear");
    let mut w = world(&[("a.md", &text)], IDLE);
    let id = w.id_of("a.md");
    w.summarize(true);
    w.fake.reply([Reply::Err("quota exhausted".into())]);
    w.until_status(&id, FoldStatus::Paused).await;

    // Hold the probe chunk in flight so the breaker sits in `Breaker::Probing`.
    w.fake.replies.lock().unwrap().clear();
    w.hold_runs();
    let resumed = w
        .fold
        .retry(Some(id.clone()))
        .await
        .expect("retry")
        .expect("layers");
    assert_eq!(resumed.status, FoldStatus::Writing);
    w.next_start().await;

    // User changes settings mid-probe (`clear_pause`), then restarts before the probe completes.
    w.fold.clear_pause();
    w.release_all();
    w.e.close();
    w.e.open();

    let after_restart = w.get(&id).await;
    assert_ne!(after_restart.status, FoldStatus::Paused);
    let ready = w.until_status(&id, FoldStatus::Ready).await;
    assert_eq!(ready.pause_reason, None);
}

/// Resuming on a note that has no missing chunks left (`Ready` or `Short`) must clear the
/// persisted pause so a subsequent restart does not re-pause.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn retry_when_target_note_has_no_missing_chunks_clears_persisted_pause() {
    let text_a = sectioned(3, "cached-a");
    let text_b = sectioned(4, "fail-b");
    let mut w = world(&[("a.md", &text_a), ("b.md", &text_b)], IDLE);
    let (a, b) = (w.id_of("a.md"), w.id_of("b.md"));
    w.summarize(true);
    w.until_status(&a, FoldStatus::Ready).await;

    w.fake
        .reply((0..4).map(|_| Reply::Err("quota exhausted".into())));
    w.until_status(&b, FoldStatus::Paused).await;

    // Resuming on `a` (already Ready -> queues no probe chunks) must clear persisted pause.
    let layers = w
        .fold
        .retry(Some(a.clone()))
        .await
        .expect("retry")
        .expect("layers");
    assert_eq!(layers.status, FoldStatus::Ready);

    w.fake.replies.lock().unwrap().clear();
    w.e.close();
    w.e.open();
    assert_eq!(w.fold.last_run().status, LastRunStatus::Idle);
    assert_eq!(
        w.until_status(&b, FoldStatus::Ready).await.pause_reason,
        None
    );
}
