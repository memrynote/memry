//! The supervisor's snapshot pushes on a paused tokio clock: a one-shot timer armed only when a
//! snapshot is pending runs a pass at its deadline (with zero 2 s idle polling when nothing is
//! pending), and the shutdown step pushes what is pending unless an update installs.

use std::sync::atomic::Ordering;
use std::time::Duration;

use tokio::time::{Instant, sleep};

use super::rig::{Rig, lock, settle};

#[tokio::test(start_paused = true)]
async fn a_due_snapshot_runs_a_pass_that_pushes_it() {
    let rig = Rig::new();
    let due_in = Duration::from_secs(30);
    *lock(&rig.backend.driver.snapshot_due_at) = Some(Instant::now() + due_in);
    let _supervisor = rig.start().await;
    settle().await;
    let passes = rig.passes();
    // Before the scheduled deadline, zero snapshot polls occur.
    sleep(Duration::from_secs(20)).await;
    settle().await;
    assert_eq!(rig.passes(), passes, "no early pass before deadline");
    assert_eq!(rig.backend.driver.snapshot_checks.load(Ordering::SeqCst), 0);

    // At the deadline, the one-shot fires once and pushes the snapshot.
    sleep(Duration::from_secs(11)).await;
    settle().await;
    assert_eq!(rig.passes(), passes + 1, "the due check runs one pass");
    assert_eq!(rig.backend.driver.snapshot_rounds.load(Ordering::SeqCst), 1);
    assert_eq!(rig.backend.driver.snapshot_checks.load(Ordering::SeqCst), 1);

    // Idle for an hour afterwards: zero additional snapshot polls.
    sleep(Duration::from_secs(3600)).await;
    settle().await;
    assert_eq!(rig.backend.driver.snapshot_checks.load(Ordering::SeqCst), 1);
}

#[tokio::test(start_paused = true)]
async fn idle_supervisor_performs_zero_snapshot_polls_over_one_hour() {
    let rig = Rig::new();
    let _supervisor = rig.start().await;
    settle().await;
    sleep(Duration::from_secs(3600)).await;
    settle().await;
    assert_eq!(
        rig.backend.driver.snapshot_checks.load(Ordering::SeqCst),
        0,
        "idle supervisor must not poll snapshots_due"
    );
}

#[tokio::test(start_paused = true)]
async fn final_snapshots_reach_the_open_driver_and_skip_a_paused_one() {
    let rig = Rig::new();
    let supervisor = rig.start().await;
    settle().await;
    supervisor
        .final_snapshots(Instant::now() + Duration::from_secs(2))
        .await;
    assert_eq!(rig.backend.driver.final_rounds.load(Ordering::SeqCst), 1);
    supervisor.set_paused(true).await.unwrap();
    supervisor
        .final_snapshots(Instant::now() + Duration::from_secs(2))
        .await;
    assert_eq!(
        rig.backend.driver.final_rounds.load(Ordering::SeqCst),
        1,
        "a paused vault pushes nothing"
    );
}
