//! "Sync here instead" (`readwise::takeover`, Electron's `takeOverReadwise`, D8) over the
//! scheduler rig: a real vault, the local Readwise stand-in and the one-row sync fake.
//!
//! | Test                                                                   | Electron                                  |
//! | ---------------------------------------------------------------------- | ----------------------------------------- |
//! | claims, delivers, then stores the token and resets the run state       | `sync-service.takeover.test.ts:495`       |
//! | writes nothing while sync has not pulled, or is off                    | `sync-service.takeover.test.ts:515`       |
//! | a token Readwise refuses leaves the claim alone                        | `sync-service.takeover.test.ts:527`       |
//! | a claim the server never gets stores no token                          | `pull-gate.ts:143-152`                    |
//! | the first run adopts every note and adds the new book                  | `sync-service.takeover.test.ts:296`       |
//! | a restart between the takeover and its first run imports once          | `claim.ts` (no lease, survives a restart) |
//! | a keychain failure after the claim: this device holds it, connect resumes | `connection.ts:138-141` order          |

use memry_desktop::readwise::claim::{Claim, write_claim};
use memry_desktop::readwise::connection::{ConnectFailure, ReadwiseStatus};
use memry_desktop::readwise::pull_gate::PullGateError;
use memry_desktop::readwise::scheduler::ReadwiseRuns;
use memry_desktop::readwise::token::ConnectError;

use super::claim::TOKEN;
use super::gate::settings;
use super::schedule::{Rig, rig};
use super::*;

/// The page calls the takeover from an async command.
fn take_over(runs: &Arc<ReadwiseRuns>, token: &str) -> Result<ReadwiseStatus, ConnectFailure> {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let (runs, token) = (Arc::clone(runs), token.to_owned());
    runtime.block_on(async move { runs.take_over(token).await })
}

/// This device is `dev-b` with no token; `dev-a` ("Desk Mac") holds the claim, which reached
/// this device through memry sync.
fn device_b_sees_the_claim_on_a() -> Rig {
    let r = rig("dev-b", Box::new(|| false));
    let runs = r.service();
    runs.disconnect().unwrap();
    write_claim(&settings(&r.v), "dev-a", Some("Desk Mac")).unwrap();
    r.sync.push();
    r
}

fn claim(r: &Rig) -> Claim {
    Claim::read(&r.v.library.store()).unwrap()
}

fn cloud_holds(r: &Rig, device: &str) -> bool {
    let row = r.sync.cloud.lock().unwrap().clone();
    row.is_some_and(|(_, payload)| payload.contains(device))
}

#[test]
fn a_takeover_claims_and_delivers_before_it_stores_the_token_and_resets_the_run_state() {
    let r = device_b_sees_the_claim_on_a();
    r.v.state().set_cursor("2026-10-01T00:00:00.000Z").unwrap();
    let runs = r.service();
    let before = runs.status_view().unwrap();
    assert!(!before.connected && !before.this_device_pulls);
    assert_eq!(before.pulling_device_name.as_deref(), Some("Desk Mac"));

    let status = take_over(&runs, TOKEN).expect("the takeover");

    assert_eq!(claim(&r).device_id.as_deref(), Some("dev-b"));
    assert_eq!(claim(&r).device_name.as_deref(), Some("Desk Mac"));
    assert!(cloud_holds(&r, "dev-b"), "returned only after the push");
    assert!(r.has_token());
    assert_eq!(r.v.state().cursor().unwrap(), None);
    assert!(status.connected && status.this_device_pulls && !status.has_imported);
    assert_eq!(status.pulling_device_name, None);
    assert_eq!(
        r.files(),
        0,
        "the takeover itself reads nothing from Readwise"
    );
    // After the setup's `readwise_disconnected`.
    assert_eq!(r.runs()[1..], ["success"], "one readwise_connected event");
}

#[test]
fn a_takeover_writes_nothing_while_sync_has_not_pulled_or_is_off() {
    let r = device_b_sees_the_claim_on_a();
    let runs = r.service();
    r.sync.set_env(|env| env.pulled = false);
    let refused = take_over(&runs, TOKEN).unwrap_err();
    assert!(
        matches!(refused, ConnectFailure::Gate(PullGateError::NotReady)),
        "{refused:?}"
    );
    assert_eq!(claim(&r).device_id.as_deref(), Some("dev-a"));
    assert!(!r.has_token());

    r.sync.set_env(|env| env.eligible = false);
    let refused = take_over(&runs, TOKEN).unwrap_err();
    assert!(
        matches!(refused, ConnectFailure::Gate(PullGateError::NeedsSync)),
        "{refused:?}"
    );
    r.sync.set_env(|env| {
        env.eligible = true;
        env.decided = false;
    });
    let refused = take_over(&runs, TOKEN).unwrap_err();
    assert!(
        matches!(refused, ConnectFailure::Gate(PullGateError::NeedsSync)),
        "{refused:?}"
    );
    assert_eq!(claim(&r).device_id.as_deref(), Some("dev-a"));
    assert!(!r.has_token());
    assert_eq!(r.runs()[1..], ["failed", "failed", "failed"]);
}

#[test]
fn a_token_readwise_refuses_leaves_the_claim_and_the_keychain_alone() {
    let r = device_b_sees_the_claim_on_a();
    *r.v.fail.lock().unwrap() = Some(("/api/v2/auth/", 401));
    let runs = r.service();
    let refused = take_over(&runs, "bad").unwrap_err();
    assert!(
        matches!(refused, ConnectFailure::Token(ConnectError::Readwise(_))),
        "{refused:?}"
    );
    assert_eq!(claim(&r).device_id.as_deref(), Some("dev-a"));
    assert!(cloud_holds(&r, "dev-a"));
    assert!(!r.has_token());
}

#[test]
fn a_claim_the_server_never_gets_stores_no_token_and_holds_the_run_back() {
    let r = device_b_sees_the_claim_on_a();
    let runs = r.service();
    r.sync.offline.store(true, Ordering::SeqCst);
    let refused = take_over(&runs, TOKEN).unwrap_err();
    assert!(
        matches!(
            refused,
            ConnectFailure::Gate(PullGateError::ClaimNotDelivered)
        ),
        "{refused:?}"
    );
    assert!(
        !r.has_token(),
        "no token while the old device may still pull"
    );
    assert!(cloud_holds(&r, "dev-a"));

    // Back online, the user pastes the token again; the claim goes out first.
    r.sync.offline.store(false, Ordering::SeqCst);
    take_over(&runs, TOKEN).expect("the takeover once sync is back");
    assert!(cloud_holds(&r, "dev-b"));
    runs.sync_now().expect("the first run");
    assert_eq!(r.files(), 2);
}

#[test]
fn the_first_run_after_a_takeover_adopts_every_note_and_adds_the_new_book() {
    // One vault seen by both devices: dev-a imports, then the vault is on dev-b, which holds
    // dev-a's notes (memry sync) and no token or run state of its own.
    let r = rig("dev-a", Box::new(|| false));
    let runs = r.service();
    runs.sync_now().expect("dev-a's import");
    assert_eq!(r.files(), 2);
    let paths = [1, 2].map(|id| r.v.link(id).unwrap().0);
    let note = r.v.note(1);
    r.sync
        .set_env(|env| env.device_id = Some("dev-b".to_owned()));
    assert!(
        runs.gate()
            .claim_gate()
            .release_if_claimed_elsewhere()
            .unwrap()
    );
    assert!(!r.has_token() && r.v.state().cursor().unwrap().is_none());
    // The user edits an adopted note before the takeover's first run.
    r.v.edit(&note, format!("{}\nUser edit\n", note.content));
    r.v.with_book(1, |book| {
        book["highlights"].as_array_mut().unwrap().push(highlight(
            12,
            "A later idea",
            "2026-10-23T09:00:00.000Z",
        ));
    });
    r.v.books.lock().unwrap().push(book(
        3,
        vec![highlight(31, "Third idea", "2026-10-23T09:05:00.000Z")],
    ));

    take_over(&runs, TOKEN).expect("the takeover");
    let result = runs.sync_now().expect("the takeover's first run");

    assert!(!result.claim_lost && !result.cancelled);
    assert_eq!(r.files(), 3, "no book written twice, the new one added");
    assert_eq!([1, 2].map(|id| r.v.link(id).unwrap().0), paths, "adopted");
    let first = String::from_utf8(r.v.file(&r.v.note(1))).unwrap();
    assert!(first.contains("First idea") && first.contains("A later idea"));
    assert!(
        first.contains("User edit"),
        "the adoption wrote over the edit: {first}"
    );
    assert_eq!(first.matches("First idea").count(), 1, "{first}");
    let third = String::from_utf8(r.v.file(&r.v.note(3))).unwrap();
    assert!(third.contains("Third idea"));
    assert_eq!(claim(&r).device_id.as_deref(), Some("dev-b"));
}

#[test]
fn a_restart_between_the_takeover_and_its_first_run_imports_once() {
    let r = device_b_sees_the_claim_on_a();
    take_over(&r.service(), TOKEN).expect("the takeover");
    // The app quits before the first run; the next launch builds a new service.
    let relaunched = r.service();
    assert!(relaunched.can_pull());
    relaunched
        .sync_now()
        .expect("the first run after the restart");
    assert_eq!(r.files(), 2);
    relaunched.sync_now().expect("the next run");
    assert_eq!(r.files(), 2, "nothing written twice");
    assert_eq!(claim(&r).device_id.as_deref(), Some("dev-b"));
}

#[test]
fn a_keychain_failure_after_the_claim_leaves_this_device_the_holder_and_a_connect_resumes() {
    let r = device_b_sees_the_claim_on_a();
    let runs = r.service();
    r.keychain.1.store(true, Ordering::SeqCst);
    let refused = take_over(&runs, TOKEN).unwrap_err();
    assert!(
        matches!(refused, ConnectFailure::Token(ConnectError::Keychain(_))),
        "{refused:?}"
    );
    // The old device stops (the claim moved); this one has no token, so nobody pulls.
    assert!(cloud_holds(&r, "dev-b"));
    let status = runs.status_view().unwrap();
    assert!(!status.connected && status.this_device_pulls);

    r.keychain.1.store(false, Ordering::SeqCst);
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let connector = Arc::clone(&runs);
    runtime
        .block_on(async move { connector.connect(TOKEN.to_owned()).await })
        .expect("a connect, since this device holds the claim");
    runs.sync_now().expect("the first run");
    assert_eq!(r.files(), 2);
}
