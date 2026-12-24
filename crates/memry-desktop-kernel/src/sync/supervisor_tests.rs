//! The supervisor on a paused tokio clock, over the fakes of [`super::rig`].

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use memry_core::api::errors::{ApiError, SyncError};
use memry_core::protocol::http::parse_error_body;
use memry_core::seams::reachability::Reachable;
use memry_core::sync::pause;
use memry_core::sync::push::CrdtFlushPacing;
use memry_core::sync::state::PassTrigger;
use tokio::time::sleep;

use super::super::error_category::SyncErrorCategory;
use super::super::gate::{Entitlement, VaultBinding};
use super::super::note_body_flush::NoteBodyFlush;
use super::super::result::SyncNowBlockedReason;
use super::super::status::SyncStatusValue;
use super::rig::{PASS, Rig, lock, settle};

#[tokio::test(start_paused = true)]
async fn the_gate_decides_whether_a_pass_runs_and_a_change_starts_one() {
    let rig = Rig::new();
    rig.gate.set_binding(VaultBinding::Unknown);
    let supervisor = rig.start().await;
    assert_eq!(rig.passes(), 0, "an unknown binding waits");
    assert_eq!(supervisor.status().status, SyncStatusValue::Idle);

    rig.gate.set_binding(VaultBinding::Bound);
    settle().await;
    assert_eq!(rig.passes(), 1, "binding the vault starts sync");
    assert_eq!(rig.backend.opens(), 1);
    assert_eq!(*lock(&rig.backend.driver.entitled), Some(true));

    let closes = rig.closes();
    rig.gate.set_entitlement(Entitlement::Unentitled);
    settle().await;
    assert_eq!(rig.closes(), closes + 1, "the driver is closed");
    assert_eq!(supervisor.status().status, SyncStatusValue::LocalOnly);
}

/// A `402` demotes the driver's policy tier while the gate still says `Entitled`; billing's next
/// paid answer repeats `Entitled`, and that has to reach the driver (§11.7.1), with no new pass.
#[tokio::test(start_paused = true)]
async fn a_repeated_paid_verdict_reaches_a_driver_a_402_demoted() {
    let rig = Rig::new();
    let _supervisor = rig.start().await;
    let passes = rig.passes();
    *lock(&rig.backend.driver.entitled) = Some(false);

    rig.gate.set_entitlement(Entitlement::Entitled);
    settle().await;

    assert_eq!(*lock(&rig.backend.driver.entitled), Some(true));
    assert_eq!(rig.passes(), passes, "no start pass when not blocked");
}

async fn assert_entitled_recovers(rig: &Rig, supervisor: &super::SyncSupervisor) {
    let passes = rig.passes();
    rig.gate.set_entitlement(Entitlement::Entitled);
    settle().await;
    assert_eq!(*lock(&rig.backend.driver.entitled), Some(true));
    assert_eq!(rig.passes(), passes + 1);
    assert_eq!(supervisor.status().status, SyncStatusValue::Idle);
    assert_eq!(supervisor.status().error_category, None);
}

#[tokio::test(start_paused = true)]
async fn entitled_verdict_recovers_after_reactive_402_unentitled_state() {
    let rig = Rig::new();
    let supervisor = rig.start().await;
    sleep(Duration::from_secs(1)).await;
    rig.backend.driver.unentitled.store(true, Ordering::SeqCst);
    *lock(&rig.backend.driver.entitled) = Some(false);
    supervisor.request_push();
    settle().await;
    assert_eq!(supervisor.status().status, SyncStatusValue::LocalOnly);
    assert_entitled_recovers(&rig, &supervisor).await;
}

#[tokio::test(start_paused = true)]
async fn entitled_verdict_recovers_after_reactive_402_payment_required_error() {
    let rig = Rig::new();
    let source = ApiError::PaymentRequired {
        code: Some("SYNC_PAYMENT_REQUIRED".into()),
        message: "paid plan required".into(),
    };
    lock(&rig.backend.driver.errors).push(SyncError::Api { source });
    let supervisor = rig.start().await;
    let status = supervisor.status();
    assert_eq!(status.status, SyncStatusValue::Error);
    assert_eq!(
        status.error_category,
        Some(SyncErrorCategory::SyncPaymentRequired)
    );
    assert_entitled_recovers(&rig, &supervisor).await;
}

/// The body flushes among the passes the fake ran.
fn body_flushes(rig: &Rig) -> usize {
    lock(&rig.backend.driver.passes)
        .iter()
        .filter(|trigger| **trigger == PassTrigger::BodyFlush)
        .count()
}

/// The note-body outbox's triggers (`note-body-outbox.ts:159,207,233`): an edit flushes at once,
/// and edits of a note flushed under a second ago are one flush when that second ends.
#[tokio::test(start_paused = true)]
async fn a_body_edit_flushes_at_once_and_a_burst_after_a_flush_flushes_once_when_its_second_ends() {
    let rig = Rig::new();
    let flush = NoteBodyFlush::new(tokio::runtime::Handle::current());
    let supervisor = rig.start().await.with_body_flush(Arc::clone(&flush));
    assert_eq!(rig.passes(), 1, "the start pass");
    sleep(Duration::from_secs(1)).await;

    supervisor.body_edited("n1");
    sleep(Duration::from_millis(1)).await;
    assert_eq!(body_flushes(&rig), 1, "the leading edge");

    // The flush's wave started the note.
    flush.started("n1");
    for _ in 0..5 {
        supervisor.body_edited("n1");
        sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(body_flushes(&rig), 1, "held for the note's second");

    sleep(Duration::from_millis(501)).await;
    assert_eq!(body_flushes(&rig), 2, "one trailing flush");
    sleep(Duration::from_secs(5)).await;
    assert_eq!(body_flushes(&rig), 2, "nothing is pushed twice");
    assert_eq!(rig.passes(), 3, "and no pass pulled for them");
}

/// REVIEW-7106 M1: a body flush pulls nothing (Electron posts bodies alone,
/// `note-body-outbox.ts:255-266`), so a minute of typing spends none of the per-user 60 a minute
/// `GET /sync/changes` budget (`apps/sync-server/src/routes/sync.ts:330-335`).
#[tokio::test(start_paused = true)]
async fn a_minute_of_typing_flushes_bodies_and_pulls_nothing() {
    let rig = Rig::new();
    let flush = NoteBodyFlush::new(tokio::runtime::Handle::current());
    let supervisor = rig.start().await.with_body_flush(Arc::clone(&flush));
    assert_eq!(rig.passes(), 1, "the start pass");

    // Under the 60 s tick, which pulls on its own schedule.
    for _ in 0..550 {
        supervisor.body_edited("n1");
        sleep(Duration::from_millis(100)).await;
    }

    assert!(body_flushes(&rig) >= 50, "flushed: {}", body_flushes(&rig));
    assert_eq!(
        rig.passes() - body_flushes(&rig),
        1,
        "no pass but the start one pulled"
    );
}

/// A body flush that owes a snapshot asks for a pass, which pulls first (chapter 07 §7.13.2).
#[tokio::test(start_paused = true)]
async fn a_body_flush_that_owes_a_snapshot_gets_a_pass_that_pulls() {
    let rig = Rig::new();
    let flush = NoteBodyFlush::new(tokio::runtime::Handle::current());
    let _supervisor = rig.start().await.with_body_flush(Arc::clone(&flush));
    sleep(Duration::from_secs(1)).await;

    flush.owes_pull("n1");
    settle().await;

    assert_eq!(rig.passes(), 2);
    assert_eq!(body_flushes(&rig), 0);
}

/// Leading edge with a trailing guard (`push-coordinator.ts:585-609`, #2289): a push after a
/// quiet window goes out at once, and steady writes push once per 300 ms instead of never.
#[tokio::test(start_paused = true)]
async fn a_push_goes_out_at_once_and_steady_writes_push_once_per_window() {
    let rig = Rig::new();
    let supervisor = rig.start().await;
    assert_eq!(rig.passes(), 1, "the start pass");

    sleep(Duration::from_secs(1)).await;
    supervisor.request_push();
    sleep(Duration::from_millis(1)).await;
    assert_eq!(
        rig.passes(),
        2,
        "a push after a quiet window goes out at once"
    );

    settle().await;
    let before = rig.passes();
    for _ in 0..50 {
        supervisor.request_push();
        sleep(Duration::from_millis(200)).await;
    }
    let pushed = rig.passes() - before;
    assert!(
        pushed >= 20,
        "10 s of writes 200 ms apart pushed {pushed} times"
    );
    let starts = lock(&rig.backend.driver.starts).clone();
    for pair in starts[1..].windows(2) {
        assert!(
            pair[1] - pair[0] >= Duration::from_millis(300),
            "two pushes {:?} apart",
            pair[1] - pair[0]
        );
    }

    // The pass is running: two requests queue exactly one trailing pass.
    settle().await;
    let before = rig.passes();
    supervisor.foreground();
    tokio::task::yield_now().await;
    supervisor.foreground();
    supervisor.foreground();
    settle().await;
    settle().await;
    assert_eq!(rig.passes(), before + 2);
}

#[tokio::test(start_paused = true)]
async fn a_tick_pulls_only_when_the_socket_did_not_stay_connected() {
    let rig = Rig::new();
    let supervisor = rig.start().await;
    assert_eq!(rig.passes(), 1);

    sleep(Duration::from_secs(60)).await;
    settle().await;
    assert_eq!(rig.passes(), 2, "no socket: every tick pulls");

    supervisor.note_socket(1, true);
    sleep(Duration::from_secs(60)).await;
    settle().await;
    assert_eq!(
        rig.passes(),
        3,
        "the socket connected during this tick's window"
    );
    for _ in 0..4 {
        sleep(Duration::from_secs(60)).await;
        settle().await;
    }
    assert_eq!(rig.passes(), 3, "a held socket keeps the ticks quiet");
    sleep(Duration::from_secs(60)).await;
    settle().await;
    assert_eq!(rig.passes(), 4, "five minutes since the last pull");

    supervisor.note_socket(1, false);
    sleep(Duration::from_secs(60)).await;
    settle().await;
    assert_eq!(rig.passes(), 5, "the socket dropped");
}

#[tokio::test(start_paused = true)]
async fn a_429_backs_off_and_sync_now_says_when_it_resumes() {
    let rig = Rig::new();
    lock(&rig.backend.driver.errors).push(SyncError::Api {
        source: ApiError::RateLimited {
            retry_after_s: None,
            message: "slow down".into(),
        },
    });
    let supervisor = rig.start().await;
    assert_eq!(rig.passes(), 1);
    let status = supervisor.status();
    assert_eq!(status.status, SyncStatusValue::Error);
    assert_eq!(status.error_category, Some(SyncErrorCategory::RateLimited));

    let refused = supervisor.sync_now().await;
    assert_eq!(refused.reason, Some(SyncNowBlockedReason::Failed));
    assert!(
        refused
            .error
            .as_deref()
            .is_some_and(|e| e.starts_with("Rate limited. Resuming in ")),
        "{refused:?}"
    );
    supervisor.request_push();
    settle().await;
    assert_eq!(rig.passes(), 1, "inside the 5 s window nothing runs");

    // `error-recovery-handler.ts:162-169`: the window's end runs a pass by itself, which
    // pushes what the window held back.
    sleep(Duration::from_secs(5)).await;
    settle().await;
    assert_eq!(rig.passes(), 2, "the window's end runs a pass");
    assert_eq!(supervisor.status().status, SyncStatusValue::Idle);

    let ran = supervisor.sync_now();
    let (ran, ()) = tokio::join!(ran, settle());
    assert!(ran.success, "{ran:?}");
    assert_eq!(rig.passes(), 3);
}

#[tokio::test(start_paused = true)]
async fn a_pause_is_persisted_survives_a_reopen_and_sync_now_ends_it() {
    let rig = Rig::new();
    let supervisor = rig.start().await;
    supervisor.set_paused(true).await.unwrap();
    assert!(rig.db.read_blocking(pause::read).unwrap());
    supervisor.stop().await;

    let reopened = rig.start().await;
    let passes = rig.passes();
    reopened.request_push();
    sleep(Duration::from_secs(61)).await;
    settle().await;
    assert_eq!(rig.passes(), passes, "paused across the reopen");
    assert_eq!(reopened.status().status, SyncStatusValue::Paused);

    let (result, ()) = tokio::join!(reopened.sync_now(), settle());
    assert!(result.success, "{result:?}");
    assert!(!rig.db.read_blocking(pause::read).unwrap());
    assert_eq!(rig.passes(), passes + 1);
}

#[tokio::test(start_paused = true)]
async fn clock_skew_past_five_minutes_pauses_sync_and_persists_it() {
    let rig = Rig::new();
    *lock(&rig.backend.driver.skew_ms) = Some(300_001);
    let supervisor = rig.start().await;
    assert_eq!(supervisor.status().status, SyncStatusValue::Paused);
    assert!(rig.db.read_blocking(pause::read).unwrap());
    assert!(rig.backend.driver.paused.load(Ordering::SeqCst));

    // The user fixed the clock. No status poll ran since (the driver keeps the old reading),
    // and Sync Now does not pause again on it.
    *lock(&rig.backend.driver.skew_ms) = None;
    let (result, ()) = tokio::join!(supervisor.sync_now(), settle());
    assert!(result.success, "{result:?}");
    assert_eq!(supervisor.status().status, SyncStatusValue::Idle);
    assert!(!rig.db.read_blocking(pause::read).unwrap());

    let rig = Rig::new();
    *lock(&rig.backend.driver.skew_ms) = Some(-300_000);
    let supervisor = rig.start().await;
    assert_eq!(
        supervisor.status().status,
        SyncStatusValue::Idle,
        "exactly 300 s is fine"
    );
}

#[tokio::test(start_paused = true)]
async fn sync_now_names_why_it_did_nothing() {
    let rig = Rig::new();
    let supervisor = rig.start().await;
    rig.net.set(Reachable::Offline);
    settle().await;
    assert_eq!(supervisor.status().status, SyncStatusValue::Offline);
    let offline = supervisor.sync_now().await;
    assert_eq!(offline.reason, Some(SyncNowBlockedReason::Offline));

    rig.net.set(Reachable::Wifi);
    settle().await;
    rig.gate.set_binding(VaultBinding::Foreign);
    settle().await;
    let gated = supervisor.sync_now().await;
    assert_eq!(gated.reason, Some(SyncNowBlockedReason::Unavailable));

    rig.backend.signed_in.store(false, Ordering::SeqCst);
    let signed_out = supervisor.sync_now().await;
    assert_eq!(signed_out.reason, Some(SyncNowBlockedReason::SignedOut));
}

#[tokio::test(start_paused = true)]
async fn status_events_are_throttled_to_one_per_100_ms_and_the_latest_wins() {
    let rig = Rig::new();
    let supervisor = rig.start().await;
    for _ in 0..5 {
        rig.net.set(Reachable::Offline);
        tokio::task::yield_now().await;
        rig.net.set(Reachable::Wifi);
        tokio::task::yield_now().await;
    }
    settle().await;
    settle().await;
    let events = lock(&rig.events).clone();
    for pair in events.windows(2) {
        assert!(
            pair[1].0 - pair[0].0 >= Duration::from_millis(100),
            "two events {:?} apart",
            pair[1].0 - pair[0].0
        );
    }
    assert_eq!(
        events.last().unwrap().1,
        supervisor.status(),
        "the latest status is emitted"
    );
}

/// A gate change during a pass answers the Sync Now waiting on it; nothing else ever would.
#[tokio::test(start_paused = true)]
async fn a_gate_change_answers_the_sync_now_waiting_on_the_pass_it_cut() {
    let rig = Rig::new();
    let supervisor = rig.start().await;
    let close = async {
        sleep(PASS / 5).await;
        assert_eq!(rig.passes(), 2, "the Sync Now pass is running");
        rig.gate.set_entitlement(Entitlement::Unentitled);
    };
    let answered = tokio::time::timeout(Duration::from_secs(3600), async {
        tokio::join!(supervisor.sync_now(), close).0
    })
    .await
    .expect("Sync Now is answered");
    assert_eq!(answered.reason, Some(SyncNowBlockedReason::Unavailable));
}

/// Closing forgets the at-rest key even when no driver was kept: the open failed, or the pass
/// that opened it was cut.
#[tokio::test(start_paused = true)]
async fn closing_clears_the_key_when_the_open_failed_or_its_pass_was_cut() {
    let rig = Rig::new();
    rig.backend.fail_open.store(true, Ordering::SeqCst);
    let _supervisor = rig.start().await;
    assert_eq!(rig.backend.opens(), 1);
    rig.gate.set_entitlement(Entitlement::Unentitled);
    settle().await;
    assert_eq!(rig.closes(), 1, "a failed open");

    let rig = Rig::new();
    rig.gate.set_binding(VaultBinding::Unknown);
    let _supervisor = rig.start().await;
    rig.gate.set_binding(VaultBinding::Bound);
    sleep(PASS / 5).await;
    assert_eq!(
        rig.passes(),
        1,
        "the first pass is running on a fresh driver"
    );
    rig.gate.set_entitlement(Entitlement::Unentitled);
    settle().await;
    // Exactly one: the unbound start closed nothing it had not opened.
    assert_eq!(rig.closes(), 1, "a cut pass");
}

/// A `Refused` pass pushed nothing: it is a failure, never "synced just now".
#[tokio::test(start_paused = true)]
async fn a_refused_pass_is_a_failure() {
    let rig = Rig::new();
    rig.backend.driver.refuse.store(true, Ordering::SeqCst);
    let supervisor = rig.start().await;
    let (result, ()) = tokio::join!(supervisor.sync_now(), settle());
    assert!(!result.success, "{result:?}");
    assert_eq!(result.reason, Some(SyncNowBlockedReason::Failed));
    let status = supervisor.status();
    assert_eq!(status.last_sync_at, None);
    assert_eq!(status.status, SyncStatusValue::Error);
    assert_eq!(status.error_category, Some(SyncErrorCategory::ServerError));
}

/// A non-2xx with no JSON body, as `HttpApiClient` builds it from `parse_error_body`.
fn bodyless(status: u16) -> SyncError {
    let body = parse_error_body(status, b"");
    SyncError::Api {
        source: ApiError::Status {
            status,
            code: body.code,
            message: body.message,
        },
    }
}

/// A bodyless 500 on a pass reads as Electron's `Server returned 500` (`http-client.ts:185`),
/// not `server returned 500: HTTP 500`; the category stays `server_error`.
#[tokio::test(start_paused = true)]
async fn a_bodyless_server_error_on_a_pass_reads_as_electron() {
    let rig = Rig::new();
    lock(&rig.backend.driver.errors).push(bodyless(500));
    let supervisor = rig.start().await;
    assert_eq!(rig.passes(), 1);
    let status = supervisor.status();
    assert_eq!(status.status, SyncStatusValue::Error);
    assert_eq!(status.error.as_deref(), Some("Server returned 500"));
    assert_eq!(status.error_category, Some(SyncErrorCategory::ServerError));
}

/// The same text when the open is what the bodyless 5xx refused.
#[tokio::test(start_paused = true)]
async fn a_bodyless_server_error_at_open_reads_as_electron() {
    let rig = Rig::new();
    rig.backend.fail_open.store(true, Ordering::SeqCst);
    *lock(&rig.backend.open_error) = Some(bodyless(503));
    let supervisor = rig.start().await;
    assert_eq!(rig.backend.opens(), 1);
    let status = supervisor.status();
    assert_eq!(status.error.as_deref(), Some("Server returned 503"));
    assert_eq!(status.error_category, Some(SyncErrorCategory::ServerError));
}

/// Sync Now answers a failed pass with the status text, as Electron's `syncNowResult` passes
/// `status.error` (`sync-run-outcome.ts:89`): `CODE: message` for an envelope
/// (`http-client.ts:203`), `Server returned <status>` without one (`http-client.ts:185`).
#[tokio::test(start_paused = true)]
async fn sync_now_answers_a_failed_pass_with_electrons_text() {
    let envelope = |status: u16, body: &[u8]| {
        let body = parse_error_body(status, body);
        SyncError::Api {
            source: ApiError::Status {
                status,
                code: body.code,
                message: body.message,
            },
        }
    };
    let cases = [
        (
            envelope(
                500,
                br#"{"error":{"code":"INTERNAL_ERROR","message":"boom"}}"#,
            ),
            "INTERNAL_ERROR: boom",
        ),
        (bodyless(502), "Server returned 502"),
    ];
    for (error, want) in cases {
        let rig = Rig::new();
        let supervisor = rig.start().await;
        lock(&rig.backend.driver.errors).push(error);
        let (result, ()) = tokio::join!(supervisor.sync_now(), settle());
        assert_eq!(
            result.reason,
            Some(SyncNowBlockedReason::Failed),
            "{result:?}"
        );
        assert_eq!(result.error.as_deref(), Some(want));
        assert_eq!(supervisor.status().error.as_deref(), Some(want));
    }
}

/// The last dropped handle ends the loop, though the reachability source keeps its observer.
#[tokio::test(start_paused = true)]
async fn dropping_every_handle_ends_the_loop() {
    let rig = Rig::new();
    let alone = Arc::strong_count(&rig.gate);
    let supervisor = rig.start().await;
    assert_eq!(
        Arc::strong_count(&rig.gate),
        alone + 1,
        "the loop holds the gate"
    );
    drop(supervisor);
    settle().await;
    assert_eq!(Arc::strong_count(&rig.gate), alone, "the loop ended");
}

#[tokio::test(start_paused = true)]
async fn stop_aborts_the_running_pass_and_closes_the_driver() {
    let rig = Rig::new();
    let supervisor = rig.start().await;
    supervisor.foreground();
    tokio::task::yield_now().await;
    supervisor.stop().await;
    assert_eq!(rig.backend.closes.load(Ordering::SeqCst), 1);
    let after = supervisor.sync_now().await;
    assert_eq!(after.reason, Some(SyncNowBlockedReason::Unavailable));
}

/// Offline no pass runs, yet a status read counts the writes queued since the last one, as
/// Electron's `getStatus` reads the queue (`sync-state-manager.ts:247`).
#[tokio::test(start_paused = true)]
async fn a_status_read_counts_the_writes_queued_while_offline() {
    let rig = Rig::new();
    let supervisor = rig.start().await;
    rig.net.set(Reachable::Offline);
    settle().await;
    let passes = rig.passes();
    rig.db
        .call_blocking(|conn| {
            conn.execute(
                "INSERT INTO outbox (item_type, item_id, op, enqueued_at) \
                 VALUES ('project', 'p1', 'update', 0), ('task', 't1', 'upsert', 0)",
                [],
            )
            .map(drop)
            .map_err(|error| memry_core::api::errors::StorageError::Failed {
                what: error.to_string(),
            })
        })
        .unwrap();
    supervisor.request_push();
    settle().await;

    let status = supervisor.status_now().await;
    assert_eq!(status.status, SyncStatusValue::Offline);
    assert_eq!(status.pending_count, 2);
    assert_eq!(rig.passes(), passes, "reading status runs no pass offline");
}
