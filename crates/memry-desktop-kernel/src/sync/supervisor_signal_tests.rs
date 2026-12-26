//! The supervisor's latches, backoff, keychain ladder and hints, on a paused tokio clock over the
//! fakes of [`super::rig`].

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use memry_core::api::errors::{ApiError, SyncError, TransportError};
use memry_core::sync::outbox::{self, Change};
use memry_core::sync::socket::{Terminal, parse_frame};
use memry_core::sync::state::PassTrigger;
use tokio::sync::broadcast::error::TryRecvError;
use tokio::time::{Instant, sleep};

use super::super::error_category::SyncErrorCategory;
use super::super::gate::{Entitlement, VaultBinding};
use super::super::realtime::SocketEnd;
use super::super::result::SyncNowBlockedReason;
use super::super::signals::{AuthSignal, SessionEndReason};
use super::super::status::{SyncStatusValue, VERSION_INCOMPATIBLE};
use super::super::triggers::PUSH_DEBOUNCE;
use super::SyncSupervisor;
use super::rig::{PASS, Rig, ScriptedSocketTransport, lock, settle};

fn unauthorized() -> SyncError {
    SyncError::Api {
        source: ApiError::Unauthorized {
            code: "AUTH_INVALID_TOKEN".into(),
            message: "expired".into(),
        },
    }
}

/// Every automatic and explicit trigger, ten minutes of ticks and a Sync Now: what a latched loop
/// must not run a pass for.
async fn poke(supervisor: &SyncSupervisor) -> super::super::result::TriggerSyncResult {
    supervisor.request_push();
    supervisor.foreground();
    sleep(Duration::from_secs(600)).await;
    let (result, ()) = tokio::join!(supervisor.sync_now(), settle());
    result
}

/// A start that waits on the binding, so a test subscribes before the first pass.
async fn start_unbound(rig: &Rig) -> SyncSupervisor {
    rig.gate.set_binding(VaultBinding::Unknown);
    rig.start().await
}

#[tokio::test(start_paused = true)]
async fn a_refused_refresh_sends_one_session_expired_and_stops_sync() {
    let rig = Rig::new();
    rig.backend.refresh_refused.store(true, Ordering::SeqCst);
    lock(&rig.backend.driver.errors).push(unauthorized());
    let supervisor = start_unbound(&rig).await;
    let mut signals = supervisor.subscribe_auth_signals();
    rig.gate.set_binding(VaultBinding::Bound);
    settle().await;
    assert_eq!(rig.passes(), 1);

    let after = poke(&supervisor).await;
    assert_eq!(rig.passes(), 1, "no pass after the latch");
    assert_eq!(after.reason, Some(SyncNowBlockedReason::Failed));
    assert!(after.error.is_some(), "Sync Now says why: {after:?}");
    let status = supervisor.status();
    assert_eq!(status.status, SyncStatusValue::Error);
    assert_eq!(status.error_category, Some(SyncErrorCategory::AuthExpired));
    assert_eq!(
        signals.try_recv(),
        Ok(AuthSignal::SessionExpired {
            reason: SessionEndReason::RefreshRejected
        })
    );
    assert_eq!(signals.try_recv(), Err(TryRecvError::Empty), "sent once");
}

/// A 401 the token manager may still refresh past backs off; it does not end sync.
#[tokio::test(start_paused = true)]
async fn a_401_with_a_live_refresh_token_backs_off_and_retries() {
    let rig = Rig::new();
    lock(&rig.backend.driver.errors).push(unauthorized());
    let supervisor = start_unbound(&rig).await;
    let mut signals = supervisor.subscribe_auth_signals();
    rig.gate.set_binding(VaultBinding::Bound);
    settle().await;
    sleep(Duration::from_secs(5)).await;
    settle().await;
    assert_eq!(rig.passes(), 2, "the backoff's end ran a pass");
    assert_eq!(supervisor.status().status, SyncStatusValue::Idle);
    assert_eq!(signals.try_recv(), Err(TryRecvError::Empty));
}

/// A close 4004 ends sync and says so once; a later `AUTH_DEVICE_REVOKED` frame says nothing new.
#[tokio::test(start_paused = true)]
async fn a_revoked_socket_sends_one_device_revoked_and_stops_sync() {
    let rig = Rig::new();
    *lock(&rig.backend.driver.socket_end) = Some(SocketEnd::Terminal(Terminal::DeviceRevoked));
    let supervisor = start_unbound(&rig).await;
    let mut signals = supervisor.subscribe_auth_signals();
    rig.gate.set_binding(VaultBinding::Bound);
    settle().await;
    assert_eq!(rig.passes(), 1);
    assert_eq!(rig.backend.driver.sockets.load(Ordering::SeqCst), 1);
    assert_eq!(signals.try_recv(), Ok(AuthSignal::DeviceRevoked));

    let after = poke(&supervisor).await;
    assert_eq!(rig.passes(), 1, "no pass after the latch");
    assert_eq!(after.reason, Some(SyncNowBlockedReason::Failed));
    assert_eq!(
        rig.backend.driver.sockets.load(Ordering::SeqCst),
        1,
        "no socket after a terminal close"
    );
    assert_eq!(
        supervisor.status().error_category,
        Some(SyncErrorCategory::DeviceRevoked)
    );
    supervisor
        .hint_sink()
        .hint(parse_frame(REVOKED_FRAME).unwrap());
    settle().await;
    assert_eq!(signals.try_recv(), Err(TryRecvError::Empty), "sent once");
}

const REVOKED_FRAME: &[u8] = br#"{"type":"error","payload":{"code":"AUTH_DEVICE_REVOKED"}}"#;

/// The `engine.ts` `error` arm: the frame alone ends sync.
#[tokio::test(start_paused = true)]
async fn a_revoked_frame_sends_device_revoked_and_stops_sync() {
    let rig = Rig::new();
    let supervisor = rig.start().await;
    let mut signals = supervisor.subscribe_auth_signals();
    supervisor
        .hint_sink()
        .hint(parse_frame(REVOKED_FRAME).unwrap());
    let after = poke(&supervisor).await;
    assert_eq!(rig.passes(), 1, "no pass after the latch");
    assert_eq!(after.reason, Some(SyncNowBlockedReason::Failed));
    assert_eq!(signals.try_recv(), Ok(AuthSignal::DeviceRevoked));
    assert_eq!(signals.try_recv(), Err(TryRecvError::Empty));
}

/// A pin mismatch on a pass ends sync for the loop's life, with no account signal.
#[tokio::test(start_paused = true)]
async fn a_pin_failure_latches_sync_off_without_an_account_signal() {
    let rig = Rig::new();
    lock(&rig.backend.driver.errors).push(SyncError::Api {
        source: ApiError::Transport {
            source: TransportError::Tls {
                what: "pin mismatch".into(),
            },
        },
    });
    let supervisor = start_unbound(&rig).await;
    let mut signals = supervisor.subscribe_auth_signals();
    rig.gate.set_binding(VaultBinding::Bound);
    settle().await;
    let after = poke(&supervisor).await;
    assert_eq!(rig.passes(), 1, "no pass after the latch");
    assert_eq!(after.reason, Some(SyncNowBlockedReason::Failed));
    assert_eq!(
        supervisor.status().error_category,
        Some(SyncErrorCategory::CertificatePinFailed)
    );
    assert_eq!(signals.try_recv(), Err(TryRecvError::Empty));
}

#[tokio::test(start_paused = true)]
async fn ten_hints_during_a_pass_queue_exactly_one_trailing_pass() {
    let rig = Rig::new();
    let supervisor = rig.start().await;
    let before = rig.passes();
    supervisor.foreground();
    tokio::task::yield_now().await;
    let sink = supervisor.hint_sink();
    for cursor in 1..=10 {
        let frame = format!(r#"{{"type":"changes_available","payload":{{"cursor":{cursor}}}}}"#);
        sink.hint(parse_frame(frame.as_bytes()).unwrap());
    }
    for _ in 0..4 {
        settle().await;
    }
    assert_eq!(
        rig.passes(),
        before + 2,
        "the running pass and one trailing"
    );
    assert_eq!(
        lock(&rig.backend.driver.passes).last(),
        Some(&PassTrigger::SocketHint)
    );
}

fn gaps_in_secs(times: &[Instant]) -> Vec<u64> {
    times
        .windows(2)
        .map(|pair| ((pair[1] - pair[0]).as_millis() as u64 + 500) / 1000)
        .collect()
}

/// REVIEW-4713 Low 12: an open that keeps failing is retried 5 s doubling to 5 min, and edits in
/// the meantime do not run passes of their own.
#[tokio::test(start_paused = true)]
async fn a_failing_open_backs_off_from_5_s_doubling_to_5_min() {
    let rig = Rig::new();
    rig.backend.fail_open.store(true, Ordering::SeqCst);
    let supervisor = rig.start().await;
    for _ in 0..50 {
        supervisor.request_push();
        sleep(Duration::from_millis(200)).await;
    }
    assert_eq!(
        rig.backend.opens(),
        2,
        "10 s of edits: the start and one retry at 5 s"
    );

    sleep(Duration::from_secs(20 * 60)).await;
    let gaps = gaps_in_secs(&lock(&rig.backend.opens));
    assert_eq!(gaps[..8], [5, 10, 20, 40, 80, 160, 300, 300], "{gaps:?}");
    assert_eq!(supervisor.status().status, SyncStatusValue::Error);

    // Sync Now does not wait the backoff out.
    let opens = rig.backend.opens();
    let (result, ()) = tokio::join!(supervisor.sync_now(), settle());
    assert_eq!(result.reason, Some(SyncNowBlockedReason::Failed));
    assert_eq!(rig.backend.opens(), opens + 1);
}

/// `keychain-retry.ts`: an unreadable keychain retries at 15, 30, 60, 120 then every 300 s, and
/// at once when the keychain says it answers again.
#[tokio::test(start_paused = true)]
async fn a_locked_keychain_retries_along_the_ladder_and_at_once_on_recovery() {
    let rig = Rig::new();
    rig.backend.keychain_locked.store(true, Ordering::SeqCst);
    let supervisor = rig.start().await;
    let status = supervisor.status();
    assert_eq!(status.status, SyncStatusValue::Error);
    assert_eq!(
        status.error_category,
        Some(SyncErrorCategory::KeychainUnavailable)
    );

    sleep(Duration::from_secs(15 * 60)).await;
    let reads = lock(&rig.backend.fact_reads).clone();
    let start = reads[0];
    let at: Vec<u64> = reads[1..]
        .iter()
        .map(|read| gaps_in_secs(&[start, *read])[0])
        .collect();
    assert_eq!(at, [15, 45, 105, 225, 525, 825], "retries at");
    assert_eq!(rig.backend.opens(), 0, "nothing opened while locked");
    assert_eq!(rig.closes(), 0, "a loop that never opened closes nothing");

    rig.backend.keychain_locked.store(false, Ordering::SeqCst);
    rig.recovered.send(()).unwrap();
    sleep(Duration::from_secs(1)).await;
    assert_eq!(rig.passes(), 1, "a pass within 1 s of the recovery");
    settle().await;
    assert_eq!(supervisor.status().status, SyncStatusValue::Idle);
}

/// VERIFY-4713 Low 5: a loop the gate held from its start never installed the key, so its stop
/// leaves the key alone.
#[tokio::test(start_paused = true)]
async fn a_loop_gated_from_its_start_never_closes() {
    let rig = Rig::new();
    let supervisor = start_unbound(&rig).await;
    rig.gate.set_entitlement(Entitlement::Unentitled);
    settle().await;
    supervisor.stop().await;
    assert_eq!(rig.backend.opens(), 0);
    assert_eq!(rig.closes(), 0);
}

/// VERIFY-4713 Low 8: a pass that panicked answers Sync Now as a failure, with a reason.
#[tokio::test(start_paused = true)]
async fn a_panicked_pass_answers_sync_now_as_a_failure() {
    let rig = Rig::new();
    let supervisor = rig.start().await;
    rig.backend.driver.panic_next.store(true, Ordering::SeqCst);
    let (result, ()) = tokio::join!(supervisor.sync_now(), settle());
    assert_eq!(result.reason, Some(SyncNowBlockedReason::Failed));
    assert_eq!(result.error.as_deref(), Some("Sync failed unexpectedly"));
    assert_eq!(supervisor.status().status, SyncStatusValue::Error);
}

/// VERIFY-4713 Low 7: a loop stuck in a keychain prompt does not hold a session close.
#[tokio::test(flavor = "multi_thread")]
async fn a_blocking_stop_gives_up_on_a_loop_stuck_in_the_keychain() {
    let rig = Rig::new();
    let supervisor = rig.start().await;
    rig.backend.stall_facts.store(true, Ordering::SeqCst);
    rig.gate.set_entitlement(Entitlement::Unentitled);
    settle().await;
    let stopped = tokio::task::spawn_blocking(move || {
        supervisor.stop_blocking_within(Duration::from_millis(50))
    })
    .await
    .unwrap();
    assert!(!stopped, "the close went on without the loop");
}

/// The Readwise pull gate's readings (`isSyncDecided`, `isCaughtUpWithServer`): a vault list not
/// fetched yet is no verdict, signed out is one, and only a clean pass catches up.
#[tokio::test(start_paused = true)]
async fn the_verdict_waits_for_the_vault_list_and_only_a_clean_pass_catches_up() {
    let rig = Rig::new();
    let supervisor = start_unbound(&rig).await;
    settle().await;
    assert!(!supervisor.decided(), "an unknown binding is no verdict");
    assert!(!supervisor.caught_up());
    rig.gate.set_binding(VaultBinding::Bound);
    settle().await;
    assert!(supervisor.decided() && supervisor.status().sync_eligible);
    assert!(supervisor.caught_up(), "a clean pass caught up");

    lock(&rig.backend.driver.errors).push(unauthorized());
    supervisor.request_push();
    sleep(Duration::from_secs(1)).await;
    settle().await;
    assert!(!supervisor.caught_up(), "a failed pass did not");

    let signed_out = Rig::new();
    signed_out.backend.signed_in.store(false, Ordering::SeqCst);
    let supervisor = signed_out.start().await;
    settle().await;
    assert!(
        supervisor.decided(),
        "signed out is a verdict: this install does not sync"
    );
    assert!(!supervisor.status().sync_eligible);
}

fn queue_tasks(rig: &Rig, ids: std::ops::Range<usize>) {
    rig.db
        .call_blocking(move |conn| {
            for id in ids {
                outbox::commit(conn, &Change::upsert("task", &format!("t{id}")), 1, |_| {
                    Ok(())
                })?;
            }
            Ok(())
        })
        .unwrap();
}

/// #7126: a write that queued outbox rows asks for a push once it committed, as Electron's queue
/// does on each enqueue (`runtime.ts:899`). A bulk write is one pass, a burst of writes rides the
/// 300 ms window, and a write that queued nothing asks for none.
#[tokio::test(start_paused = true)]
async fn queued_writes_push_coalesced_and_a_write_that_queued_nothing_does_not() {
    let rig = Rig::new();
    let _supervisor = rig.start().await;
    sleep(Duration::from_secs(1)).await;
    let quiet = rig.passes();

    rig.db
        .call_blocking(|conn| {
            conn.execute_batch("CREATE TEMP TABLE quiet (n); INSERT INTO quiet VALUES (1)")
                .unwrap();
            Ok(())
        })
        .unwrap();
    settle().await;
    assert_eq!(rig.passes(), quiet, "a write with no outbox row");

    let wrote = Instant::now();
    queue_tasks(&rig, 0..50);
    settle().await;
    assert_eq!(rig.passes(), quiet + 1, "fifty rows in one write");
    assert_eq!(
        lock(&rig.backend.driver.passes)[quiet],
        PassTrigger::Explicit
    );
    assert_eq!(
        lock(&rig.backend.driver.starts)[quiet],
        wrote,
        "after a quiet window the first push goes out at once"
    );

    sleep(Duration::from_secs(1)).await;
    for id in 50..70 {
        queue_tasks(&rig, id..id + 1);
    }
    sleep(Duration::from_secs(1)).await;
    let burst = rig.passes() - quiet - 1;
    assert!(
        (1..=2).contains(&burst),
        "twenty writes at once: {burst} passes"
    );
}

/// REVIEW-7131 2(a): a row queued while a pass runs (a user write, or the pass's own apply
/// requeue) is not lost and costs exactly one more pass, within the 300 ms window plus the
/// running pass, and the loop then goes quiet.
#[tokio::test(start_paused = true)]
async fn a_row_queued_during_a_pass_runs_one_more_pass_then_none() {
    let rig = Rig::new();
    let _supervisor = rig.start().await;
    sleep(Duration::from_secs(1)).await;
    let before = rig.passes();
    let hold = Arc::new(tokio::sync::Notify::new());
    *lock(&rig.backend.driver.hold) = Some(Arc::clone(&hold));

    queue_tasks(&rig, 0..1);
    sleep(Duration::from_millis(1)).await;
    assert_eq!(rig.passes(), before + 1, "the held pass is running");
    let t0 = lock(&rig.backend.driver.starts)[before];
    queue_tasks(&rig, 1..2);
    // Held past the window, so the push comes due while the pass still runs.
    sleep(Duration::from_secs(1)).await;
    *lock(&rig.backend.driver.hold) = None;
    let released = Instant::now();
    hold.notify_one();
    settle().await;

    assert_eq!(rig.passes(), before + 2, "exactly one more pass");
    assert_eq!(
        lock(&rig.backend.driver.passes)[before + 1],
        PassTrigger::Explicit
    );
    let pass_length = released - t0 + PASS;
    let next = lock(&rig.backend.driver.starts)[before + 1];
    assert!(
        next <= t0 + PUSH_DEBOUNCE + pass_length,
        "the queued row waited {:?} past the held pass's start",
        next - t0
    );
    sleep(10 * PUSH_DEBOUNCE).await;
    assert_eq!(rig.passes(), before + 2, "the loop went quiet");
}

/// REVIEW-7131 2(c): a write that commits in two steps 100 ms apart pushes twice (the leading
/// pass and one trailing pass a window later), never three times, and then stops.
#[tokio::test(start_paused = true)]
async fn a_two_step_write_pushes_twice_a_window_apart_then_stops() {
    let rig = Rig::new();
    let _supervisor = rig.start().await;
    sleep(Duration::from_secs(1)).await;
    let before = rig.passes();

    queue_tasks(&rig, 0..1);
    sleep(Duration::from_millis(100)).await;
    queue_tasks(&rig, 1..2);
    sleep(10 * PUSH_DEBOUNCE).await;

    assert_eq!(
        rig.passes(),
        before + 2,
        "the leading pass and one trailing"
    );
    let starts = lock(&rig.backend.driver.starts).clone();
    assert!(
        starts[before + 1] - starts[before] >= PUSH_DEBOUNCE,
        "two pushes {:?} apart",
        starts[before + 1] - starts[before]
    );
    sleep(10 * PUSH_DEBOUNCE).await;
    assert_eq!(rig.passes(), before + 2, "no pass after the write");
}

/// FIX-5252: a pass that stops at `MAX_PAGES_PER_PASS` has not pulled everything, so it is not
/// caught up (`full-sync-runner.ts:482` sets `lastRunCaughtUp` only after paging to the end).
#[tokio::test(start_paused = true)]
async fn a_pass_stopped_at_the_page_cap_is_not_caught_up_until_one_drains() {
    let rig = Rig::new();
    rig.backend.driver.has_more.store(true, Ordering::SeqCst);
    let supervisor = rig.start().await;
    settle().await;
    assert!(rig.passes() > 0);
    assert!(!supervisor.caught_up(), "the server has more pages");

    rig.backend.driver.has_more.store(false, Ordering::SeqCst);
    supervisor.request_push();
    sleep(Duration::from_secs(1)).await;
    settle().await;
    assert!(supervisor.caught_up(), "the next pass drained");
}

type StatusPoint = (SyncStatusValue, Option<SyncErrorCategory>, Option<String>);

fn status_points(rig: &Rig) -> Vec<StatusPoint> {
    lock(&rig.events)
        .iter()
        .map(|(_, s)| (s.status, s.error_category, s.error.clone()))
        .collect()
}

fn version_error() -> StatusPoint {
    (
        SyncStatusValue::Error,
        Some(SyncErrorCategory::VersionIncompatible),
        Some(VERSION_INCOMPATIBLE.to_owned()),
    )
}

async fn assert_current(supervisor: &SyncSupervisor, expected: &StatusPoint) {
    for s in [supervisor.status(), supervisor.status_now().await] {
        assert_eq!(&(s.status, s.error_category, s.error), expected);
    }
}

async fn assert_version_incompatible_flow(
    rig: &Rig,
    supervisor: &SyncSupervisor,
    transport: &ScriptedSocketTransport,
    mut expected: Vec<StatusPoint>,
) {
    assert_eq!(status_points(rig), expected);
    assert_current(supervisor, &version_error()).await;

    sleep(Duration::from_secs(35)).await;
    assert_eq!(transport.opens(), 1, "no reconnect past backoff");

    let (result, ()) = tokio::join!(supervisor.sync_now(), settle());
    assert!(result.success, "HTTP passes continue: {result:?}");
    assert_eq!(transport.opens(), 1, "socket stays off");
    expected.extend([(SyncStatusValue::Syncing, None, None), version_error()]);
    assert_eq!(status_points(rig), expected);
    assert_current(supervisor, &version_error()).await;

    supervisor.stop().await;
    settle().await;
    assert_eq!(status_points(rig), expected, "no post-stop regression");
}

#[tokio::test(start_paused = true)]
async fn a_handshake_426_over_core_socket_surfaces_version_incompatible_and_keeps_http_passes() {
    let rig = Rig::new();
    let transport =
        ScriptedSocketTransport::with_errors([TransportError::HandshakeRejected { status: 426 }]);
    rig.backend.driver.mount_core_socket(Arc::clone(&transport));
    let supervisor = rig.start().await;
    assert_version_incompatible_flow(
        &rig,
        &supervisor,
        &transport,
        vec![(SyncStatusValue::Syncing, None, None), version_error()],
    )
    .await;
}

#[tokio::test(start_paused = true)]
async fn an_open_socket_close_4009_over_core_socket_surfaces_version_incompatible() {
    let rig = Rig::new();
    let transport = Arc::new(ScriptedSocketTransport::default());
    rig.backend.driver.mount_core_socket(Arc::clone(&transport));
    let supervisor = rig.start().await;
    assert_eq!(transport.opens(), 1);

    transport.latest().on_open();
    settle().await;
    let idle = (SyncStatusValue::Idle, None, None);
    assert_current(&supervisor, &idle).await;
    let mut expected = status_points(&rig);
    assert_eq!(expected.last(), Some(&idle));

    transport
        .latest()
        .on_closed(4009, "upgrade required".into());
    settle().await;
    expected.push(version_error());
    assert_version_incompatible_flow(&rig, &supervisor, &transport, expected).await;
}

#[tokio::test(start_paused = true)]
async fn a_reconnectable_503_over_core_socket_reconnects_without_version_incompatible() {
    let rig = Rig::new();
    let transport =
        ScriptedSocketTransport::with_errors([TransportError::HandshakeRejected { status: 503 }]);
    rig.backend.driver.mount_core_socket(Arc::clone(&transport));
    let supervisor = rig.start().await;
    assert_eq!(transport.opens(), 1);

    sleep(Duration::from_secs(5)).await;
    assert!(transport.opens() >= 2, "CoreSocket reconnected after 503");
    transport.latest().on_open();
    settle().await;
    let idle = (SyncStatusValue::Idle, None, None);
    assert_current(&supervisor, &idle).await;

    let (result, ()) = tokio::join!(supervisor.sync_now(), settle());
    assert!(result.success, "{result:?}");
    assert_current(&supervisor, &idle).await;
    let history = status_points(&rig);
    assert_eq!(history.last(), Some(&idle));
    assert!(
        history
            .iter()
            .all(|(_, cat, _)| *cat != Some(SyncErrorCategory::VersionIncompatible)),
        "503 never surfaces VersionIncompatible: {history:?}"
    );

    supervisor.stop().await;
    settle().await;
    assert_eq!(transport.closes(), 1, "stop closed the live socket");
    assert_eq!(status_points(&rig), history, "no post-stop regression");
}
