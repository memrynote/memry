//! The flush pacing on tokio's paused clock: the push requests it makes, and when.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use memry_core::sync::push::CrdtFlushPacing;
use tokio::runtime::Handle;

use super::{FLUSH_INTERVAL, NoteBodyFlush};

fn flush() -> (Arc<NoteBodyFlush>, Arc<AtomicUsize>) {
    let flush = NoteBodyFlush::new(Handle::current());
    let pushes = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&pushes);
    flush.bind(move || {
        counted.fetch_add(1, Ordering::SeqCst);
    });
    (flush, pushes)
}

/// Lets every timer due by now fire and its task run.
async fn settle() {
    for _ in 0..5 {
        tokio::task::yield_now().await;
    }
}

async fn advance(by: Duration) {
    tokio::time::advance(by).await;
    settle().await;
}

#[tokio::test(start_paused = true)]
async fn an_edit_after_a_quiet_interval_pushes_at_once() {
    let (flush, pushes) = flush();

    flush.edited("n1");

    assert_eq!(pushes.load(Ordering::SeqCst), 1, "the leading edge");
    assert!(flush.admit("n1"), "nothing holds the note yet");
}

#[tokio::test(start_paused = true)]
async fn a_burst_after_a_flush_is_one_push_when_the_interval_ends() {
    let (flush, pushes) = flush();
    flush.started("n1");

    for _ in 0..10 {
        flush.edited("n1");
        advance(Duration::from_millis(50)).await;
    }
    assert_eq!(pushes.load(Ordering::SeqCst), 0, "held for the interval");
    assert!(!flush.admit("n1"), "the wave leaves the note's rows queued");

    advance(FLUSH_INTERVAL - Duration::from_millis(500)).await;
    assert_eq!(pushes.load(Ordering::SeqCst), 1, "one trailing push");
    assert!(flush.admit("n1"));

    advance(FLUSH_INTERVAL * 3).await;
    assert_eq!(pushes.load(Ordering::SeqCst), 1, "nothing is pushed twice");
}

#[tokio::test(start_paused = true)]
async fn each_note_has_its_own_interval() {
    let (flush, pushes) = flush();
    flush.started("n1");

    flush.edited("n2");

    assert_eq!(
        pushes.load(Ordering::SeqCst),
        1,
        "n2 is not held by n1's flush"
    );
    assert!(!flush.admit("n1"));
    assert!(flush.admit("n2"));
}

#[tokio::test(start_paused = true)]
async fn a_held_note_the_wave_skipped_is_pushed_when_its_interval_ends() {
    let (flush, pushes) = flush();
    flush.started("n1");
    advance(Duration::from_millis(400)).await;

    assert!(!flush.admit("n1"));
    advance(Duration::from_millis(599)).await;
    assert_eq!(pushes.load(Ordering::SeqCst), 0);
    advance(Duration::from_millis(1)).await;
    assert_eq!(pushes.load(Ordering::SeqCst), 1);
}

#[tokio::test(start_paused = true)]
async fn a_deferred_flush_is_pushed_when_its_backoff_ends() {
    let (flush, pushes) = flush();

    flush.retry_in("n1", Duration::from_secs(4));
    advance(Duration::from_millis(3999)).await;
    assert_eq!(pushes.load(Ordering::SeqCst), 0);
    advance(Duration::from_millis(1)).await;
    assert_eq!(pushes.load(Ordering::SeqCst), 1);
}

#[tokio::test(start_paused = true)]
async fn an_earlier_wake_replaces_a_later_one() {
    let (flush, pushes) = flush();
    flush.retry_in("n1", Duration::from_secs(60));
    flush.started("n2");

    flush.edited("n2");
    advance(FLUSH_INTERVAL).await;

    assert_eq!(
        pushes.load(Ordering::SeqCst),
        1,
        "n2's interval end, not n1's minute"
    );
}
