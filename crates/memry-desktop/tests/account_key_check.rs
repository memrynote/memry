//! The master key against the account (#3536 N2), over a real `AccountService`, vault and
//! `memry-config.json` with the server scripted: a confirmed mismatch asks for recovery and signs
//! out the `integrity` way; a match, an unknown verifier and a flow in flight change nothing. Sync
//! attaches (`SyncAttach`) only once the check has a definite answer, never on a mismatch.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use memry_core::api::auth::AuthState;
use memry_core::crypto::keys;
use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use memry_core::seams::secure_store::SecureStoreKey;
use memry_desktop::account::sync_attach::{AttachTrigger, SyncAttach};
use memry_desktop::account::{AccountKeyCheck, VaultRecoveryReason};
use memry_desktop::sync::error_category::SyncErrorCategory;
use memry_desktop::sync::status::SyncStatus;
use serde_json::{Value, json};
use tokio::sync::broadcast;
use tokio::task::JoinHandle;
use tracing::instrument::WithSubscriber as _;

use crate::account_service::MASTER;
use crate::account_teardown::{ALL, Signed, count, relaunch, signed_in};

pub(crate) fn verifier(master: [u8; 32]) -> String {
    keys::account_key_verifier(&master).unwrap()
}

pub(crate) fn set_sync(s: &Signed, sync: Value) {
    s.config
        .update(|c| {
            c.insert("sync".into(), sync);
            Ok::<_, memry_desktop::registry::config::ConfigError>(())
        })
        .unwrap();
}

fn cached_verifier(s: &Signed) -> Option<Value> {
    s.config.read(|c| {
        c.get("sync")
            .and_then(|s| s.get("accountKeyVerifier"))
            .cloned()
    })
}

/// Every reason the listener heard.
pub(crate) fn listen(s: &Signed) -> Arc<Mutex<Vec<VaultRecoveryReason>>> {
    let heard = Arc::new(Mutex::new(Vec::new()));
    let sink = heard.clone();
    s.account
        .on_vault_recovery_needed(Arc::new(move |reason| sink.lock().unwrap().push(reason)));
    heard
}

fn assert_untouched(s: &Signed) {
    for key in ALL {
        assert!(s.keychain.has(key), "{key:?} was deleted");
    }
    assert_eq!(s.account.session().state(), AuthState::Registered);
    assert_eq!(count(&s.open, "outbox"), 2);
}

/// `sync-core-handlers.ts:171-180`: the recovery prompt, then the integrity sign-out that keeps
/// the master key for the phrase to replace, the queue and the history.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cached_verifier_of_another_key_asks_for_recovery_and_signs_out_keeping_the_queue() {
    let s = signed_in();
    set_sync(
        &s,
        json!({ "email": "a@b.c", "deviceId": "server-device", "recoveryPhraseConfirmed": true,
                "accountKeyConfirmed": true, "accountKeyVerifier": verifier([1; 32]) }),
    );
    let heard = listen(&s);

    let check = s.account.check_sync_integrity(&s.session).await.unwrap();

    assert_eq!(check, AccountKeyCheck::Mismatch);
    assert_eq!(
        *heard.lock().unwrap(),
        vec![VaultRecoveryReason::VaultKeyMismatch]
    );
    assert!(s.keychain.has(SecureStoreKey::MasterKey));
    for key in ALL.into_iter().filter(|k| *k != SecureStoreKey::MasterKey) {
        assert!(!s.keychain.has(key), "{key:?} remains");
    }
    assert_eq!(s.account.session().state(), AuthState::SignedOut);
    assert!(!s.script.called("/auth/logout"));
    assert_eq!(count(&s.open, "outbox"), 2, "queued edits stay");
    assert_eq!(count(&s.open, "sync_history"), 1, "history stays");
}

/// No cached verifier: the server's is read, matches, and is cached for offline checks.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_servers_verifier_matching_caches_it_and_changes_nothing() {
    let s = signed_in();
    s.script.answer(
        200,
        json!({ "kdfSalt": "c2FsdA==", "keyVerifier": verifier(MASTER) }),
    );
    let heard = listen(&s);

    let check = s.account.check_sync_integrity(&s.session).await.unwrap();

    assert_eq!(check, AccountKeyCheck::Match);
    assert!(s.script.called("/auth/key-verifier"));
    assert_eq!(cached_verifier(&s), Some(json!(verifier(MASTER))));
    assert!(s.account.is_account_key_confirmed());
    assert!(heard.lock().unwrap().is_empty());
    assert_untouched(&s);
}

/// The server's verifier for another key, fetched rather than cached, is a mismatch too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_servers_verifier_for_another_key_is_a_mismatch() {
    let s = signed_in();
    s.script.answer(
        200,
        json!({ "kdfSalt": "c2FsdA==", "keyVerifier": verifier([1; 32]) }),
    );
    let heard = listen(&s);

    let check = s.account.check_sync_integrity(&s.session).await.unwrap();

    assert_eq!(check, AccountKeyCheck::Mismatch);
    assert_eq!(heard.lock().unwrap().len(), 1);
    assert_eq!(s.account.session().state(), AuthState::SignedOut);
}

/// A server that cannot answer leaves the verifier unreachable: nothing acts on an uncertain read.
#[tokio::test(start_paused = true)]
async fn an_unreachable_verifier_is_held_and_deletes_nothing() {
    let s = signed_in();
    for _ in 0..4 {
        s.script.answer(500, json!({ "error": "INTERNAL" }));
    }
    let heard = listen(&s);

    let check = s.account.check_sync_integrity(&s.session).await.unwrap();

    assert_eq!(check, AccountKeyCheck::VerifierUnreachable);
    assert!(heard.lock().unwrap().is_empty());
    assert_eq!(cached_verifier(&s), None);
    assert_untouched(&s);
}

/// No master key (a device registered before its phrase) is unknown, never a mismatch.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_master_key_is_unknown_and_asks_the_server_nothing() {
    let s = signed_in();
    memry_core::seams::secure_store::SecureStore::delete(
        s.keychain.as_ref(),
        SecureStoreKey::MasterKey,
    )
    .unwrap();

    let check = s.account.check_sync_integrity(&s.session).await.unwrap();

    assert_eq!(check, AccountKeyCheck::Unknown);
    assert!(s.script.requests().is_empty());
    assert_eq!(s.account.session().state(), AuthState::Registered);
}

/// No registered device (`sync.deviceId`): Electron's integrity check returns, its runtime check
/// still runs. A mismatch asks for recovery and signs nothing out.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_registered_device_still_checks_the_key_and_signs_nothing_out() {
    let s = signed_in();
    set_sync(
        &s,
        json!({ "email": "a@b.c", "accountKeyConfirmed": true,
                "accountKeyVerifier": verifier([1; 32]) }),
    );
    let heard = listen(&s);

    let check = s.account.check_sync_integrity(&s.session).await.unwrap();

    assert_eq!(check, AccountKeyCheck::Mismatch);
    assert_eq!(heard.lock().unwrap().len(), 1);
    assert_untouched(&s);
}

/// A key-changing flow in flight is a transition; the integrity check waits for it to end and
/// then reads the final key.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_flow_in_flight_is_a_transition_and_the_integrity_check_waits_for_it() {
    let s = signed_in();
    set_sync(
        &s,
        json!({ "email": "a@b.c", "deviceId": "server-device", "recoveryPhraseConfirmed": true,
                "accountKeyConfirmed": true, "accountKeyVerifier": verifier(MASTER) }),
    );
    let (public, _) = memry_core::crypto::sodium::sign_seed_keypair(&[7; 32]).unwrap();
    let release = s.script.held_answer(
        200,
        json!({ "devices": [{ "id": "server-device", "signingPublicKey": keys::base64_encode(&public), "revokedAt": null }] }),
    );
    let account = s.account.clone();
    let session = s.session.clone();
    let repair = tokio::spawn(async move { account.repair_device_keys(&session).await });
    while !s.script.called("/auth/devices") {
        tokio::task::yield_now().await;
    }

    assert_eq!(
        s.account.check_local_key_against_account().await,
        AccountKeyCheck::Transition
    );

    let account = s.account.clone();
    let session = s.session.clone();
    let integrity = tokio::spawn(async move { account.check_sync_integrity(&session).await });
    release.notify_one();
    repair.await.unwrap().unwrap();
    assert_eq!(
        integrity.await.unwrap().unwrap(),
        AccountKeyCheck::Match,
        "read after the flow"
    );
    assert_eq!(
        s.account.check_local_key_against_account().await,
        AccountKeyCheck::Match
    );
}

/// `raise_vault_recovery_needed` tells the listener only for the errors Electron prompts on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_recovery_needed_errors_raise_the_prompt() {
    let s = signed_in();
    let heard = listen(&s);

    assert!(
        s.account
            .raise_vault_recovery_needed("Current master key does not match this vault")
    );
    assert!(s.account.raise_vault_recovery_needed(
        "Master key not found in keychain — cannot create a local vault key while sync credentials exist"
    ));
    assert!(!s.account.raise_vault_recovery_needed(
        "Failed to retrieve key from keychain (master-key): OS keychain did not answer within 5000ms"
    ));
    assert!(!s.account.raise_vault_recovery_needed("network down"));

    assert_eq!(
        *heard.lock().unwrap(),
        vec![
            VaultRecoveryReason::VaultKeyMismatch,
            VaultRecoveryReason::MasterKeyMissing
        ]
    );
}

/// The network seam, online, with its observers called on demand.
#[derive(Default)]
struct Net(Mutex<Vec<Arc<dyn ReachabilityObserver>>>);

impl Reachability for Net {
    fn current(&self) -> Reachable {
        Reachable::Wifi
    }
    fn observe(&self, observer: Arc<dyn ReachabilityObserver>) {
        self.0.lock().unwrap().push(observer);
    }
}

/// The shell's attach step over `s`, counting the attaches it runs.
pub(crate) struct Attach {
    gate: Arc<SyncAttach>,
    recovered: broadcast::Sender<()>,
    /// Keeps `recovered.send` infallible when the gate's own retry ended the hold first.
    _recovered_rx: broadcast::Receiver<()>,
    net: Arc<Net>,
    attaches: Arc<AtomicUsize>,
    statuses: Arc<Mutex<Vec<SyncStatus>>>,
}

impl Attach {
    pub(crate) fn new(s: &Signed) -> Self {
        let recovered = broadcast::Sender::new(4);
        let net = Arc::new(Net::default());
        let statuses = Arc::new(Mutex::new(Vec::new()));
        let sink = statuses.clone();
        Self {
            gate: Arc::new(SyncAttach::new(
                s.account.clone(),
                recovered.clone(),
                net.as_ref(),
                Arc::new(move |status: &SyncStatus| sink.lock().unwrap().push(status.clone())),
            )),
            _recovered_rx: recovered.subscribe(),
            recovered,
            net,
            attaches: Arc::default(),
            statuses,
        }
    }

    pub(crate) fn run(&self, s: &Signed, trigger: AttachTrigger) -> JoinHandle<()> {
        let gate = self.gate.clone();
        let session = s.session.clone();
        let attaches = self.attaches.clone();
        // Under the caller's subscriber, so a test can read what the attach logged.
        tokio::spawn(
            async move {
                gate.run(&session, trigger, move || {
                    attaches.fetch_add(1, Ordering::SeqCst);
                })
                .await;
            }
            .with_current_subscriber(),
        )
    }

    pub(crate) fn attaches(&self) -> usize {
        self.attaches.load(Ordering::SeqCst)
    }

    /// Steps the runtime until `done`, asserting nothing attached meanwhile.
    async fn held_until(&self, done: impl Fn() -> bool) {
        while !done() {
            assert_eq!(
                self.attaches(),
                0,
                "sync attached before the check answered"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(
            self.attaches(),
            0,
            "sync attached before the check answered"
        );
    }

    /// Until the runtime check (`check_sync_start`) found the keychain unreadable and the gate
    /// holds on it: the launch's device-key check and `info()` read the master key first, so a
    /// read count cannot tell. A keychain answering from now on is read by the next check only.
    async fn held_on_the_keychain(&self) {
        self.held_until(|| !self.statuses.lock().unwrap().is_empty())
            .await;
        assert_eq!(
            self.statuses.lock().unwrap()[0].error_category,
            Some(SyncErrorCategory::KeychainUnavailable)
        );
    }
}

/// A confirmed mismatch never attaches sync: at launch it signs out the integrity way.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_mismatch_at_launch_never_attaches_sync() {
    let s = signed_in();
    set_sync(
        &s,
        json!({ "email": "a@b.c", "deviceId": "server-device", "recoveryPhraseConfirmed": true,
                "accountKeyConfirmed": true, "accountKeyVerifier": verifier([1; 32]) }),
    );
    let attach = Attach::new(&s);

    attach.run(&s, AttachTrigger::Launch).await.unwrap();

    assert_eq!(attach.attaches(), 0);
    assert_eq!(s.account.session().state(), AuthState::SignedOut);
}

/// After a sign-in, phrase, link or repair a mismatch asks for recovery and keeps the session, as
/// `startSyncRuntime` does (`sync/runtime.ts:477-483`); only the launch signs out.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_mismatch_after_a_flow_asks_for_recovery_keeps_the_session_and_never_attaches() {
    let s = signed_in();
    set_sync(
        &s,
        json!({ "email": "a@b.c", "deviceId": "server-device", "recoveryPhraseConfirmed": true,
                "accountKeyConfirmed": true, "accountKeyVerifier": verifier([1; 32]) }),
    );
    let heard = listen(&s);
    let attach = Attach::new(&s);

    attach.run(&s, AttachTrigger::Flow).await.unwrap();

    assert_eq!(attach.attaches(), 0);
    assert_eq!(
        *heard.lock().unwrap(),
        vec![VaultRecoveryReason::VaultKeyMismatch]
    );
    assert_untouched(&s);
}

/// A match attaches once.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_match_attaches_sync() {
    let s = signed_in();
    set_sync(
        &s,
        json!({ "email": "a@b.c", "deviceId": "server-device", "accountKeyConfirmed": true,
                "accountKeyVerifier": verifier(MASTER) }),
    );
    let attach = Attach::new(&s);

    attach.run(&s, AttachTrigger::Launch).await.unwrap();

    assert_eq!(attach.attaches(), 1);
}

/// A keychain that does not answer at launch holds the attach (Electron's `pauseForKeychain`,
/// `sync/runtime.ts:457`); when it answers, the runtime check runs before anything attaches and a
/// wrong key asks for recovery instead.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unreadable_keychain_holds_sync_until_it_answers_then_a_wrong_key_never_attaches() {
    let s = signed_in();
    set_sync(
        &s,
        json!({ "email": "a@b.c", "deviceId": "server-device", "recoveryPhraseConfirmed": true,
                "accountKeyConfirmed": true, "accountKeyVerifier": verifier([1; 32]) }),
    );
    let heard = listen(&s);
    s.keychain.master_unreadable.store(true, Ordering::SeqCst);
    let attach = Attach::new(&s);

    let run = attach.run(&s, AttachTrigger::Launch);
    attach.held_on_the_keychain().await;
    assert!(heard.lock().unwrap().is_empty());
    s.keychain.master_unreadable.store(false, Ordering::SeqCst);
    attach.recovered.send(()).unwrap();
    run.await.unwrap();

    assert_eq!(attach.attaches(), 0);
    assert_eq!(
        *heard.lock().unwrap(),
        vec![VaultRecoveryReason::VaultKeyMismatch]
    );
}

/// The same hold with the right key attaches once the keychain answers.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unreadable_keychain_with_the_right_key_attaches_once_it_answers() {
    let s = signed_in();
    set_sync(
        &s,
        json!({ "email": "a@b.c", "deviceId": "server-device", "accountKeyConfirmed": true,
                "accountKeyVerifier": verifier(MASTER) }),
    );
    s.keychain.master_unreadable.store(true, Ordering::SeqCst);
    let attach = Attach::new(&s);

    let run = attach.run(&s, AttachTrigger::Launch);
    attach.held_on_the_keychain().await;
    s.keychain.master_unreadable.store(false, Ordering::SeqCst);
    attach.recovered.send(()).unwrap();
    run.await.unwrap();

    assert_eq!(attach.attaches(), 1);
}

/// Offline with no cached verifier holds the attach; when the network returns the verifier is
/// read before anything attaches, and a wrong key asks for recovery instead.
#[tokio::test(start_paused = true)]
async fn an_unreachable_verifier_holds_sync_until_the_network_returns_then_a_wrong_key_never_attaches()
 {
    let s = signed_in();
    for _ in 0..4 {
        s.script.answer(500, json!({ "error": "INTERNAL" }));
    }
    let release = s.script.held_answer(
        200,
        json!({ "kdfSalt": "c2FsdA==", "keyVerifier": verifier([1; 32]) }),
    );
    let heard = listen(&s);
    let attach = Attach::new(&s);

    let run = attach.run(&s, AttachTrigger::Flow);
    attach
        .held_until(|| s.script.count("/auth/key-verifier") >= 4)
        .await;
    for observer in attach.net.0.lock().unwrap().iter() {
        observer.on_change(Reachable::Wifi);
    }
    attach
        .held_until(|| s.script.count("/auth/key-verifier") >= 5)
        .await;
    release.notify_one();
    run.await.unwrap();

    assert_eq!(attach.attaches(), 0);
    assert_eq!(
        *heard.lock().unwrap(),
        vec![VaultRecoveryReason::VaultKeyMismatch]
    );
    assert_eq!(cached_verifier(&s), Some(json!(verifier([1; 32]))));
}

/// Nothing else reads the keychain and no recovered signal comes: the hold shows the
/// `keychain_unavailable` status and its own retry ladder reads the key again
/// (`keychain-retry.ts:93-104`), so sync attaches once the keychain answers.
#[tokio::test(start_paused = true)]
async fn a_held_keychain_is_retried_on_its_own_timer_and_shows_the_status() {
    let s = signed_in();
    set_sync(
        &s,
        json!({ "email": "a@b.c", "deviceId": "server-device", "accountKeyConfirmed": true,
                "accountKeyVerifier": verifier(MASTER) }),
    );
    s.keychain.master_unreadable.store(true, Ordering::SeqCst);
    let attach = Attach::new(&s);

    let run = attach.run(&s, AttachTrigger::Launch);
    attach
        .held_until(|| !attach.statuses.lock().unwrap().is_empty())
        .await;
    let held = attach.statuses.lock().unwrap()[0].clone();
    assert_eq!(
        held.error_category,
        Some(SyncErrorCategory::KeychainUnavailable)
    );
    s.keychain.master_unreadable.store(false, Ordering::SeqCst);
    // Virtual time: the bound is past the whole ladder, never a wall-clock limit.
    tokio::time::timeout(Duration::from_secs(3600), run)
        .await
        .expect("the hold never retried the keychain")
        .unwrap();

    assert_eq!(attach.attaches(), 1);
}

/// #7112: no Secret Service at launch (every keychain read errs) is not a signed-out device. The
/// account still reads as signed in, the attach holds with the `keychain_unavailable` status, and
/// once the keychain answers the session is restored and sync attaches, with nothing deleted.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_keychain_at_launch_keeps_the_account_shows_the_status_and_attaches_once_it_answers() {
    let mut s = signed_in();
    set_sync(
        &s,
        json!({ "email": "a@b.c", "deviceId": "server-device", "accountKeyConfirmed": true,
                "accountKeyVerifier": verifier(MASTER) }),
    );
    s.keychain.all_unreadable.store(true, Ordering::SeqCst);
    s.account = Arc::new(relaunch(&s.script, &s.keychain, &s.config));
    let info = s.account.info();
    assert!(info.signed_in, "account_get_info answered signed out");
    assert_eq!(info.email.as_deref(), Some("a@b.c"));
    let attach = Attach::new(&s);

    let run = attach.run(&s, AttachTrigger::Launch);
    while attach.statuses.lock().unwrap().is_empty() && !run.is_finished() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let held = attach.statuses.lock().unwrap().first().cloned();
    assert_eq!(
        held.and_then(|status| status.error_category),
        Some(SyncErrorCategory::KeychainUnavailable),
        "the keychain message never showed"
    );
    assert_eq!(attach.attaches(), 0);
    s.keychain.all_unreadable.store(false, Ordering::SeqCst);
    attach.recovered.send(()).unwrap();
    run.await.unwrap();

    assert_eq!(attach.attaches(), 1);
    assert_eq!(s.account.session().state(), AuthState::Registered);
    for key in ALL {
        assert!(s.keychain.has(key), "{key:?} was deleted");
    }
}

/// A logout empties `memry-config.json` `sync`: with no keychain at the next launch the device
/// still reads as signed out and nothing attaches.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn no_keychain_after_a_logout_still_reads_signed_out() {
    let mut s = signed_in();
    set_sync(&s, json!({}));
    s.keychain.all_unreadable.store(true, Ordering::SeqCst);
    s.account = Arc::new(relaunch(&s.script, &s.keychain, &s.config));
    assert!(!s.account.info().signed_in);
    let attach = Attach::new(&s);

    attach.run(&s, AttachTrigger::Launch).await.unwrap();

    assert_eq!(attach.attaches(), 0);
    assert!(attach.statuses.lock().unwrap().is_empty());
}
