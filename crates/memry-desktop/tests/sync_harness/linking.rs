//! Device linking against the real Worker (`sync/linking-service.ts`, chapter 03): one profile
//! shows the code and approves, a second profile signed in by email code scans it. The approver's
//! master key reaches the new device's keychain only after the key is proven to be the account's,
//! the account's vaults arrive with it, and a removed device is refused by the server.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use memry_core::api::auth::ensure_device_identity;
use memry_core::api::calendar_provider_sync::CalendarGoogleCalendar;
use memry_core::api::errors::{ApiError, AuthError, SecureStoreError};
use memry_core::protocol::linking::LinkingError;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::account::binding::{
    BindingMode, BindingState, StoredBinding, read_binding, write_binding,
};
use memry_desktop::account::session_events::{self, AccountEvent};
use memry_desktop::account::{
    AccountError, AccountService, LinkPoll, VaultChoice, device, dormant_vault_folder_name,
};
use memry_desktop::calendar_providers::credentials::ProviderCredentials;
use memry_desktop::calendar_providers::google::auth::{GoogleAuth, GoogleClientConfig};
use memry_desktop::calendar_providers::google_accounts::GoogleAccounts;
use memry_desktop::calendar_providers::google_sync::{GoogleRunner, GoogleSync};
use memry_desktop::calendar_providers::provider_auth;
use memry_desktop::error::map_core;
use memry_desktop::registry::config::AppConfig;
use memry_desktop::registry::vaults::VaultRegistry;
use memry_desktop::seams::secure_store::GenericSecrets;
use memry_desktop::session::{OpenVault, Session};
use tokio::sync::{broadcast, mpsc};
use zeroize::Zeroizing;

use super::account::{EMAIL, install, sign_in, sign_in_as};
use super::{Server, binding, device_key};

const HOME: &str = "0b9f3c8e-5d4a-4c1e-9a7b-2f6e8d1c3a50";
const WORK: &str = "7e2d1a6c-9b3f-4e8a-8c5d-4a1f0e9b7d21";

/// The approver: a new account, set up and confirmed, with a paid plan and `vaults` on it.
async fn approver(
    server: &mut Server,
    vaults: &[&str],
) -> (tempfile::TempDir, AccountService, Arc<dyn SecureStore>) {
    let store = device_key::with_device_key();
    let (dir, account) = install(server, store.clone());
    let verified = sign_in(server, &account).await;
    assert!(
        !verified.needs_setup && !verified.needs_recovery_input && verified.device_id.is_some(),
        "{verified:?}"
    );
    server.entitle(EMAIL);
    let _phrase = account
        .begin_encryption_setup()
        .expect("begin encryption setup");
    account
        .complete_encryption_setup()
        .await
        .expect("complete encryption setup");
    for (at, id) in vaults.iter().enumerate() {
        account
            .session()
            .register_vault((*id).to_owned(), format!("Vault {at}"))
            .await
            .expect("the vault is on the account");
    }
    (dir, account, store)
}

/// The new device: its own keychain (no device key yet), signed in by email code and asked for the
/// phrase, with a session that has `open` as its vault.
async fn new_device(
    server: &mut Server,
    open: bool,
) -> (
    tempfile::TempDir,
    Arc<AccountService>,
    Arc<dyn SecureStore>,
    Session,
) {
    let store = device_key::without_device_key();
    let (dir, account) = install(server, store.clone());
    let verified = sign_in(server, &account).await;
    assert!(verified.needs_recovery_input, "{verified:?}");
    let registry = VaultRegistry::new(Arc::new(AppConfig::load(dir.path().join("vaults.json"))));
    let session = Session::new(registry);
    if open {
        session
            .create(dir.path(), "Mine")
            .expect("a vault of its own");
    }
    (dir, Arc::new(account), store, session)
}

/// Scans the approver's code, compares the six digits on both sides, approves, and polls until
/// the link is approved. The active receiver then accepts the result or chooses a folder.
async fn link(
    approver: &AccountService,
    approver_open: Option<&OpenVault>,
    device: &Arc<AccountService>,
    session: &Session,
) -> (String, LinkPoll) {
    let (id, poll) = link_with(approver, approver_open, None, device, session).await;
    (id, poll.expect("the approval"))
}

async fn link_with(
    approver: &AccountService,
    approver_open: Option<&OpenVault>,
    tokens: Option<Zeroizing<Vec<u8>>>,
    device: &Arc<AccountService>,
    session: &Session,
) -> (String, Result<LinkPoll, AccountError>) {
    let qr = approver.generate_linking_qr().await.expect("a code");
    let scan = device.link_via_qr(qr.qr_data).await.expect("the scan");
    assert_eq!(scan.session_id, qr.session_id);
    let sas = approver
        .linking_sas(&qr.session_id)
        .await
        .expect("the approver's code");
    assert_eq!(sas, scan.verification_code, "both sides show one code");
    approver
        .approve_linking(&qr.session_id, approver_open, tokens)
        .await
        .expect("the approval");

    for _ in 0..40 {
        match device.complete_linking_qr(session, &qr.session_id).await {
            Ok(LinkPoll::Waiting | LinkPoll::RateLimited) => {
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            result => return (qr.session_id, result),
        }
    }
    panic!("the link was never approved");
}

fn master(store: &Arc<dyn SecureStore>) -> Option<Vec<u8>> {
    store
        .get(SecureStoreKey::MasterKey)
        .expect("a readable store")
}

fn bound(session: &Session) -> Option<String> {
    let open = session.current().expect("an open vault");
    open.vault.server_vault_id().expect("the binding")
}

#[tokio::test(flavor = "multi_thread")]
async fn linking_one_cloud_vault_does_not_adopt_a_populated_local_folder() {
    let mut server = Server::start();
    let (_a_dir, a, _) = approver(&mut server, &[HOME]).await;
    let (b_dir, b, store, session) = new_device(&mut server, true).await;
    let note = session.current().unwrap().path.join("private.md");
    std::fs::write(&note, "local only").unwrap();
    let (session_id, poll) = link(&a, None, &b, &session).await;
    assert!(matches!(poll, LinkPoll::Linked { vaults: Some(rows) } if rows.len() == 1));
    assert_eq!(bound(&session), None);
    assert!(master(&store).is_none());
    assert_eq!(std::fs::read_to_string(note).unwrap(), "local only");

    let base = dormant_vault_folder_name(HOME);
    let taken = b_dir.path().join(&base);
    std::fs::create_dir(&taken).unwrap();
    std::fs::write(taken.join("unrelated.md"), "private").unwrap();
    b.finalize_vault_choice(
        &session,
        VaultChoice {
            session_id,
            parent_folder: b_dir.path().to_string_lossy().into_owned(),
            selected: vec![HOME.to_owned()],
            primary: HOME.to_owned(),
        },
        None,
    )
    .await
    .expect("the picker accepts the parent")
    .expect("the device registers");
    let linked = session.current().unwrap();
    assert_eq!(linked.path, b_dir.path().join(format!("{base}-2")));
    assert_eq!(bound(&session).as_deref(), Some(HOME));
    assert!(!linked.path.join("unrelated.md").exists());
    assert!(!taken.join(".memry").exists());
    assert_eq!(
        std::fs::read_to_string(taken.join("unrelated.md")).unwrap(),
        "private"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_scanned_code_brings_the_accounts_key_and_vault_and_a_removed_device_is_refused() {
    let mut server = Server::start();
    let (_a_dir, a, a_store) = approver(&mut server, &[HOME]).await;
    let (b_dir, b, b_store, session) = new_device(&mut server, true).await;
    let local = session.current().unwrap();
    let (session_id, poll) = link(&a, None, &b, &session).await;
    let capture = local.path.join("capture.md");
    std::fs::write(&capture, "private").unwrap();
    assert!(matches!(poll, LinkPoll::Linked { vaults: Some(rows) } if rows.len() == 1));
    let device_id = tokio::time::timeout(
        Duration::from_secs(30),
        b.finalize_vault_choice(
            &session,
            VaultChoice {
                session_id,
                parent_folder: b_dir.path().to_string_lossy().into_owned(),
                selected: vec![HOME.into()],
                primary: HOME.into(),
            },
            None,
        ),
    )
    .await
    .expect("the finalize ends")
    .expect("the choice")
    .expect("the device registers");
    assert_eq!(local.vault.server_vault_id().unwrap(), None);
    assert_eq!(std::fs::read_to_string(capture).unwrap(), "private");
    assert!(!session.current().unwrap().path.join("capture.md").exists());
    assert_eq!(master(&b_store), master(&a_store), "the account's key");
    assert_eq!(bound(&session).as_deref(), Some(HOME), "the open vault");
    let info = b.info();
    assert!(info.signed_in, "{info:?}");
    assert_eq!(info.device_id.as_deref(), Some(device_id.as_str()));
    let listed = a.devices().await;
    assert!(
        listed.devices.iter().any(|d| d.id == device_id),
        "{listed:?}"
    );

    let error = b.remove_device(device_id.clone()).await.unwrap_err();
    assert!(
        matches!(error, AccountError::CannotRemoveCurrentDevice),
        "{error:?}"
    );
    a.remove_device(device_id.clone())
        .await
        .expect("the approver removes it");

    let refused = b.session().devices().await.unwrap_err();
    assert!(
        matches!(
            refused,
            AuthError::Api {
                source: ApiError::DeviceRevoked { .. }
            }
        ),
        "{refused:?}"
    );
}

/// The approver holds a key that is not the account's (its verifier does not match the server's).
/// The new device registers nothing and keeps no key: the SAS proves the channel, not the key.
#[tokio::test(flavor = "multi_thread")]
async fn a_key_that_is_not_the_accounts_is_refused_and_nothing_is_registered() {
    let mut server = Server::start();
    let (_a_dir, a, a_store) = approver(&mut server, &[]).await;
    a_store
        .set(SecureStoreKey::MasterKey, vec![3u8; 32])
        .unwrap();
    let (_b_dir, b, b_store, session) = new_device(&mut server, false).await;

    let (_, poll) = link_with(&a, None, None, &b, &session).await;
    let error = poll.unwrap_err();
    assert!(
        matches!(error, AccountError::LinkedKeyMismatch),
        "{error:?}"
    );
    assert_eq!(master(&b_store), None, "no key is kept");
    let info = b.info();
    assert!(!info.signed_in && info.device_id.is_none(), "{info:?}");
    assert!(b.session().registered_device_id().is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_missing_vault_transfer_preserves_another_accounts_local_binding() {
    let mut server = Server::start();
    let (_a_dir, a, _) = approver(&mut server, &[]).await;
    let (_b_dir, b, store, session) = new_device(&mut server, true).await;
    let local = session.current().unwrap();
    let owner = StoredBinding {
        user_id: "previous-account".into(),
        mode: BindingMode::Local,
    };
    write_binding(&local, session.registry(), &owner, None).unwrap();

    let (id, poll) = link(&a, None, &b, &session).await;
    assert_eq!(poll, LinkPoll::Linked { vaults: None });
    b.finalize_linking_qr(&id, None).await.unwrap();
    assert!(master(&store).is_some());
    a.session()
        .register_vault(HOME.to_owned(), "Home".to_owned())
        .await
        .unwrap();
    assert_eq!(b.adopt_account_vault_if_absent(&local).await.unwrap(), None);
    let (wiring, changes) = binding::wiring(&b, &store, &session);
    binding::attach(&session, &wiring).await;
    binding::wait_for_binding(&changes, &BindingState::Foreign).await;
    binding::detach(&session).await;
    assert_eq!(read_binding(&local.vault).unwrap(), Some(owner));
    assert_eq!(bound(&session), None);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_missing_vault_transfer_keeps_an_import_without_a_server_id_local() {
    let mut server = Server::start();
    let (_a_dir, a, _) = approver(&mut server, &[]).await;
    let (_b_dir, b, store, session) = new_device(&mut server, true).await;
    let local = session.current().unwrap();
    let owner = StoredBinding {
        user_id: a.session().account_user_id().unwrap(),
        mode: BindingMode::Sync,
    };
    write_binding(&local, session.registry(), &owner, None).unwrap();

    let (id, poll) = link(&a, None, &b, &session).await;
    assert_eq!(poll, LinkPoll::Linked { vaults: None });
    b.finalize_linking_qr(&id, None).await.unwrap();
    let (wiring, changes) = binding::wiring(&b, &store, &session);
    binding::attach(&session, &wiring).await;
    binding::wait_for_binding(&changes, &BindingState::LocalOnly).await;
    binding::detach(&session).await;
    assert_eq!(bound(&session), None);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_missing_vault_transfer_cannot_adopt_an_unbound_folder() {
    let mut server = Server::start();
    let (a_dir, a, _) = approver(&mut server, &[]).await;
    let a_session = Session::new(VaultRegistry::new(Arc::new(AppConfig::load(
        a_dir.path().join("vaults.json"),
    ))));
    a_session.create(a_dir.path(), "Local").unwrap();
    let a_open = a_session.current().unwrap();
    let (_b_dir, b, store, session) = new_device(&mut server, true).await;
    let local = session.current().unwrap();

    let (id, poll) = link(&a, Some(&a_open), &b, &session).await;
    assert_eq!(poll, LinkPoll::Linked { vaults: None });
    a.session()
        .register_vault(HOME.to_owned(), "Home".to_owned())
        .await
        .unwrap();
    b.finalize_linking_qr(&id, None).await.unwrap();
    assert!(master(&store).is_some());
    let capture = local.path.join("capture.md");
    std::fs::write(&capture, "local only").unwrap();
    let (wiring, changes) = binding::wiring(&b, &store, &session);
    binding::attach(&session, &wiring).await;
    binding::wait_for_binding(&changes, &BindingState::LocalOnly).await;
    binding::detach(&session).await;
    assert_eq!(bound(&session), None);
    assert_eq!(std::fs::read_to_string(capture).unwrap(), "local only");
}

/// An account that lists no vault: the approver sends its open vault's server id instead
/// (`collectVaultTransfer`), and the new device downloads it separately.
#[tokio::test(flavor = "multi_thread")]
async fn an_account_with_no_vault_listed_sends_the_approvers_open_vault() {
    let mut server = Server::start();
    let (a_dir, a, _a_store) = approver(&mut server, &[]).await;
    let a_session = Session::new(VaultRegistry::new(Arc::new(AppConfig::load(
        a_dir.path().join("vaults.json"),
    ))));
    a_session.create(a_dir.path(), "Approver").expect("a vault");
    let a_open = a_session.current().unwrap();
    a_open.vault.bind_server_vault(WORK).unwrap();
    let owner = StoredBinding {
        user_id: a.session().account_user_id().unwrap(),
        mode: BindingMode::Sync,
    };
    write_binding(&a_open, a_session.registry(), &owner, Some(WORK)).unwrap();
    let (b_dir, b, _b_store, session) = new_device(&mut server, true).await;

    let (session_id, poll) = link(&a, Some(&a_open), &b, &session).await;
    assert!(matches!(poll, LinkPoll::Linked { vaults: Some(rows) } if rows.len() == 1));
    tokio::time::timeout(
        Duration::from_secs(30),
        b.finalize_vault_choice(
            &session,
            VaultChoice {
                session_id,
                parent_folder: b_dir.path().to_string_lossy().into_owned(),
                selected: vec![WORK.into()],
                primary: WORK.into(),
            },
            None,
        ),
    )
    .await
    .expect("the finalize ends")
    .expect("the choice")
    .expect("the device registers");
    assert_eq!(bound(&session).as_deref(), Some(WORK));
}

/// A keychain in memory, for the Google tokens of one instance.
#[derive(Default)]
struct Keychain(Mutex<HashMap<(String, String), Vec<u8>>>);

impl GenericSecrets for Keychain {
    fn get_secret(
        &self,
        service: &str,
        account: &str,
    ) -> Result<Option<Vec<u8>>, SecureStoreError> {
        let entries = self.0.lock().unwrap();
        Ok(entries
            .get(&(service.to_owned(), account.to_owned()))
            .cloned())
    }

    fn set_secret(
        &self,
        service: &str,
        account: &str,
        value: &[u8],
    ) -> Result<(), SecureStoreError> {
        let mut entries = self.0.lock().unwrap();
        entries.insert((service.to_owned(), account.to_owned()), value.to_vec());
        Ok(())
    }

    fn delete_secret(&self, service: &str, account: &str) -> Result<(), SecureStoreError> {
        self.0
            .lock()
            .unwrap()
            .remove(&(service.to_owned(), account.to_owned()));
        Ok(())
    }
}

/// One instance's Google auth over its own keychain. Nothing here talks to Google: a token the
/// new device holds after the link came through the link, not a consent.
fn google_auth() -> Arc<GoogleAuth> {
    let config = GoogleClientConfig {
        client_id: Some("cid.apps.googleusercontent.com".into()),
        client_secret: None,
    };
    GoogleAuth::new(config, memry_desktop::http::client(), credentials())
}

fn credentials() -> Arc<ProviderCredentials> {
    Arc::new(ProviderCredentials::new(
        Arc::new(Keychain::default()),
        None,
    ))
}

/// The new device's Google runner on `session`, as `calendar_google::register` builds it. Its
/// Google is a closed local port, so a pass fails at once and never leaves the machine.
fn google_runner(
    session: &Session,
    store: Arc<dyn SecureStore>,
) -> (Arc<GoogleAuth>, Arc<GoogleRunner>) {
    let closed = url::Url::parse("http://127.0.0.1:9/").unwrap();
    let auth = GoogleAuth::for_test_origin(&closed, credentials());
    let accounts = Arc::new(GoogleAccounts::new(auth.clone(), store));
    let runner = GoogleRunner::new(
        GoogleSync::new(accounts, Arc::new(|_| {})),
        session.clone(),
        tokio::runtime::Handle::current(),
        Duration::from_secs(3600),
    );
    (auth, runner)
}

/// Waits for `done`; fails after many short sleeps.
async fn eventually(mut done: impl FnMut() -> bool) {
    for _ in 0..400 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("never got there");
}

const GOOGLE: &str = "calendar-owner@example.com";

/// The Google account rows the approver wrote, in `open`'s vault.
fn write_google_account(open: &OpenVault, store: Arc<dyn SecureStore>) {
    ensure_device_identity(store.clone()).expect("an identity");
    open.vault
        .calendar(store)
        .expect("the calendar")
        .google_connect(
            GOOGLE.to_owned(),
            Some("Owner".to_owned()),
            CalendarGoogleCalendar {
                id: GOOGLE.to_owned(),
                title: "Owner".to_owned(),
                timezone: Some("Europe/Istanbul".to_owned()),
                color: None,
                is_primary: true,
                access_role: None,
            },
            Vec::new(),
            "Europe/Istanbul".to_owned(),
        )
        .expect("a connected Google account");
}

/// Device linking moves the approver's Google Calendar refresh token to the new device
/// (`provider-auth-transfer.ts`, `linking-service.ts:537`): the second instance holds it, and no
/// access token, once the finalize reports, with no consent of its own. Its Google runner, which
/// found no token at the vault's open and ended, starts on the imported one without a restart
/// (#7378).
#[tokio::test(flavor = "multi_thread")]
async fn a_linked_device_holds_the_approvers_google_account_without_a_consent() {
    let mut server = Server::start();
    let (a_dir, a, a_store) = approver(&mut server, &[HOME]).await;
    let a_session = Session::new(VaultRegistry::new(Arc::new(AppConfig::load(
        a_dir.path().join("vaults.json"),
    ))));
    a_session.create(a_dir.path(), "Approver").expect("a vault");
    let a_open = a_session.current().unwrap();
    write_google_account(&a_open, a_store.clone());
    let a_auth = google_auth();
    a_auth
        .store(GOOGLE, "approver-access", " 1//approver-refresh ")
        .await
        .unwrap();
    let a_google = GoogleAccounts::new(a_auth, a_store.clone());
    let tokens = provider_auth::export(&a_google, &a_open).await;
    assert!(
        tokens.is_some(),
        "the approver has a Google account to send"
    );

    let (_b_dir, b, b_store, session) = new_device(&mut server, true).await;
    // The account's rows are in the new device's vault (synced, or written by an earlier link).
    let b_open = session.current().unwrap();
    b_open.vault.bind_server_vault(HOME).unwrap();
    write_google_account(&b_open, b_store.clone());
    let (b_auth, b_runner) = google_runner(&session, b_store);
    assert!(!b_auth.has_local_auth(GOOGLE).await.unwrap());
    // The vault's open hook: no token here, so the task ends at once.
    b_runner.start(&b_open);
    eventually(|| !b_runner.is_running()).await;

    let (session_id, poll) = link_with(&a, Some(&a_open), tokens, &b, &session).await;
    let poll = poll.expect("the approval");
    assert_eq!(poll, LinkPoll::Linked { vaults: None });
    tokio::time::timeout(
        Duration::from_secs(30),
        b.finalize_linking_qr(&session_id, Some(b_runner.clone())),
    )
    .await
    .expect("the finalize ends")
    .expect("the device registers");
    let held = b_auth.tokens(GOOGLE).await.unwrap();
    assert_eq!(
        held.refresh.as_deref().map(String::as_str),
        Some("1//approver-refresh"),
        "the approver's refresh token, trimmed"
    );
    assert!(held.access.is_none(), "no access token crosses the link");
    // A whole pass ran (against the closed port) and the task waits for the next one.
    eventually(|| b_runner.is_idle()).await;
}

/// An approver with no Google account sends no block, and the new device stores nothing.
#[tokio::test(flavor = "multi_thread")]
async fn an_approver_without_google_sends_no_tokens() {
    let mut server = Server::start();
    let (a_dir, a, a_store) = approver(&mut server, &[HOME]).await;
    let a_session = Session::new(VaultRegistry::new(Arc::new(AppConfig::load(
        a_dir.path().join("vaults.json"),
    ))));
    a_session.create(a_dir.path(), "Approver").expect("a vault");
    let a_open = a_session.current().unwrap();
    let a_google = GoogleAccounts::new(google_auth(), a_store.clone());
    let tokens = provider_auth::export(&a_google, &a_open).await;
    assert!(tokens.is_none(), "nothing to send");

    let (_b_dir, b, b_store, session) = new_device(&mut server, true).await;
    session
        .current()
        .unwrap()
        .vault
        .bind_server_vault(HOME)
        .unwrap();
    let (b_auth, b_runner) = google_runner(&session, b_store);
    let (session_id, poll) = link_with(&a, Some(&a_open), tokens, &b, &session).await;
    let poll = poll.expect("the approval");
    assert_eq!(poll, LinkPoll::Linked { vaults: None });
    tokio::time::timeout(
        Duration::from_secs(30),
        b.finalize_linking_qr(&session_id, Some(b_runner)),
    )
    .await
    .expect("the finalize ends")
    .expect("the device registers");
    assert!(!b_auth.has_local_auth(GOOGLE).await.unwrap());
}

/// Two account vaults: the key waits for the user's pick. A pick whose primary is not among the
/// selected keeps the choice; the next pick provisions the primary beside the open vault, opens
/// it bound to the account's vault, and registers the device.
#[tokio::test(flavor = "multi_thread")]
async fn a_vault_choice_waits_for_a_valid_pick_and_opens_the_primary_bound() {
    let mut server = Server::start();
    let (_a_dir, a, a_store) = approver(&mut server, &[HOME, WORK]).await;
    let (b_dir, b, b_store, session) = new_device(&mut server, true).await;
    let mine = session.current().expect("its own vault").path;

    let (session_id, poll) = link(&a, None, &b, &session).await;

    let LinkPoll::Linked { vaults: Some(rows) } = poll else {
        panic!("a choice: {poll:?}");
    };
    // The picker's "N items · date" (`vault-picker-step.tsx:139-142`) reaches the new device.
    for row in &rows {
        assert!(
            row.item_count.is_some() && row.created_at.is_some(),
            "{row:?} carries its item count and creation time"
        );
    }
    // The names the approver registered (`Vault <n>`, sealed under the vault key) open on the
    // new device (§3.10).
    let mut names: Vec<(String, Option<String>)> = rows
        .iter()
        .map(|row| (row.summary.id.clone(), row.summary.name.clone()))
        .collect();
    names.sort();
    let mut expected_names = vec![
        (HOME.to_owned(), Some("Vault 0".to_owned())),
        (WORK.to_owned(), Some("Vault 1".to_owned())),
    ];
    expected_names.sort();
    assert_eq!(names, expected_names);
    let mut vaults: Vec<String> = rows.into_iter().map(|row| row.summary.id).collect();
    vaults.sort();
    let mut expected = vec![HOME.to_owned(), WORK.to_owned()];
    expected.sort();
    assert_eq!(vaults, expected);
    assert_eq!(master(&b_store), None, "the key waits in memory");
    let parent = b_dir.path().join("linked");
    let choice = |selected: &[&str], primary: &str| VaultChoice {
        session_id: session_id.clone(),
        parent_folder: parent.to_string_lossy().into_owned(),
        selected: selected.iter().map(|id| (*id).to_owned()).collect(),
        primary: primary.to_owned(),
    };

    let refused = b
        .finalize_vault_choice(&session, choice(&[HOME], WORK), None)
        .await
        .unwrap_err();
    assert!(
        matches!(refused, AccountError::VaultChoice(_)),
        "{refused:?}"
    );
    assert!(!parent.exists(), "nothing provisioned");

    let device_id = b
        .finalize_vault_choice(&session, choice(&[WORK, HOME], WORK), None)
        .await
        .expect("the kept choice")
        .expect("the device registers");

    let opened = session.current().expect("the primary is open");
    assert_eq!(opened.path, parent.join(dormant_vault_folder_name(WORK)));
    assert_eq!(bound(&session).as_deref(), Some(WORK));
    assert!(
        Path::new(&mine).join(".memry").exists(),
        "its own vault stays"
    );
    assert_eq!(master(&b_store), master(&a_store));
    assert_eq!(b.info().device_id.as_deref(), Some(device_id.as_str()));
}

/// #7435: linking makes the primary vault's folder `memry-vault-<id>` and registers it locally
/// under that folder name. Opening it, binding it and refreshing the directory adopts the account
/// name "iPhone" (an entry with no agreed name, #7434) and never pushes the folder name.
#[tokio::test(flavor = "multi_thread")]
async fn a_linked_vault_keeps_its_account_name_when_its_folder_name_differs() {
    let mut server = Server::start();
    let (_a_dir, a, _a_store) = approver(&mut server, &[HOME, WORK]).await;
    a.session()
        .register_vault(WORK.to_owned(), "iPhone".to_owned())
        .await
        .expect("named on the account");
    let (b_dir, b, b_store, session) = new_device(&mut server, true).await;
    let (session_id, _poll) = link(&a, None, &b, &session).await;
    let parent = b_dir.path().join("linked");
    b.finalize_vault_choice(
        &session,
        VaultChoice {
            session_id,
            parent_folder: parent.to_string_lossy().into_owned(),
            selected: vec![WORK.to_owned()],
            primary: WORK.to_owned(),
        },
        None,
    )
    .await
    .expect("the choice")
    .expect("the device registers");
    let folder = dormant_vault_folder_name(WORK);
    let path = parent.join(&folder).to_string_lossy().into_owned();
    let registered = session.registry().get(&path).expect("registered");
    assert_eq!(registered.name, folder, "registered under its folder name");

    let (wiring, changes) = binding::wiring(&b, &b_store, &session);
    binding::attach(&session, &wiring).await;
    binding::wait_for_binding(&changes, &BindingState::Bound).await;
    binding::detach(&session).await;
    b.refresh_vault_directory(session.registry(), true).await;

    let entry = session.registry().get(&path).unwrap();
    assert_eq!(entry.name, "iPhone");
    assert_eq!(entry.account_name.as_deref(), Some("iPhone"));
    // The account kept its name: the next list still reads "iPhone", not the folder name.
    b.refresh_vault_directory(session.registry(), true).await;
    let listed = b.list_account_vaults(session.registry(), &parent);
    let work = listed
        .iter()
        .find(|v| v.vault_uuid == WORK)
        .expect("listed");
    assert_eq!(work.name.as_deref(), Some("iPhone"));
}

/// A key that is not the account's, with a vault open and two account vaults: the key is checked
/// before the choice, so no vault is offered, provisioned, opened or registered.
#[tokio::test(flavor = "multi_thread")]
async fn a_wrong_key_never_reaches_the_vault_choice() {
    let mut server = Server::start();
    let (_a_dir, a, a_store) = approver(&mut server, &[HOME, WORK]).await;
    a_store
        .set(SecureStoreKey::MasterKey, vec![3u8; 32])
        .unwrap();
    let (b_dir, b, b_store, session) = new_device(&mut server, true).await;
    let mine = session.current().expect("its own vault").path;

    let (session_id, poll) = link_with(&a, None, None, &b, &session).await;
    let error = poll.unwrap_err();
    assert!(
        matches!(error, AccountError::LinkedKeyMismatch),
        "{error:?}"
    );
    let parent = b_dir.path().join("linked");
    let refused = b
        .finalize_vault_choice(
            &session,
            VaultChoice {
                session_id,
                parent_folder: parent.to_string_lossy().into_owned(),
                selected: vec![HOME.to_owned()],
                primary: HOME.to_owned(),
            },
            None,
        )
        .await
        .unwrap_err();
    assert!(
        matches!(refused, AccountError::NoPendingLink),
        "{refused:?}"
    );
    assert!(!parent.exists(), "nothing provisioned");
    assert_eq!(session.current().expect("still open").path, mine);
    assert_eq!(master(&b_store), None, "no key is kept");
    assert!(b.info().device_id.is_none());
}

/// A vault id the server chose to climb out of the picked folder is refused before anything is
/// created; the choice stays for a valid pick.
#[tokio::test(flavor = "multi_thread")]
async fn a_vault_id_that_leaves_the_picked_folder_is_refused() {
    const CLIMB: &str = "../../..";
    let mut server = Server::start();
    let (_a_dir, a, _a_store) = approver(&mut server, &[HOME, WORK]).await;
    server.rename_vault(WORK, CLIMB);
    let (b_dir, b, _b_store, session) = new_device(&mut server, true).await;
    let mine = session.current().expect("its own vault").path;

    let (session_id, poll) = link(&a, None, &b, &session).await;

    assert!(
        matches!(poll, LinkPoll::Linked { vaults: Some(_) }),
        "{poll:?}"
    );
    let parent = b_dir.path().join("linked");
    let choice = |primary: &str| VaultChoice {
        session_id: session_id.clone(),
        parent_folder: parent.to_string_lossy().into_owned(),
        selected: vec![primary.to_owned()],
        primary: primary.to_owned(),
    };
    let refused = b
        .finalize_vault_choice(&session, choice(CLIMB), None)
        .await
        .unwrap_err();
    assert!(
        matches!(refused, AccountError::VaultChoice(_)),
        "{refused:?}"
    );
    assert!(!parent.exists(), "nothing created under the picked folder");
    assert!(
        !b_dir.path().join(".memry").exists(),
        "nothing written above it"
    );
    assert_eq!(session.current().expect("still open").path, mine);

    b.finalize_vault_choice(&session, choice(HOME), None)
        .await
        .expect("the kept choice")
        .expect("the device registers");
    assert_eq!(
        session.current().expect("the primary").path,
        parent.join(dormant_vault_folder_name(HOME))
    );
}

/// #7296: an approver with no sync socket learns that its linking QR was scanned by polling
/// `GET /auth/linking/session/:id`, and receives the scanning device's name and platform stored
/// on `POST /auth/linking/scan` (migration 0028).
#[tokio::test(flavor = "multi_thread")]
async fn a_socket_free_qr_issuer_receives_the_scanning_devices_label() {
    let mut server = Server::start();
    let (a_dir, a, _a_store) = approver(&mut server, &[HOME]).await;
    let a = Arc::new(a);
    let a_session = Session::new(VaultRegistry::new(Arc::new(AppConfig::load(
        a_dir.path().join("vaults.json"),
    ))));
    let (_b_dir, b, _b_store, _b_session) = new_device(&mut server, false).await;

    let (tx, mut events) = mpsc::unbounded_channel();
    let (_socket, signals) = broadcast::channel(4);
    let listener = session_events::listen(
        &tokio::runtime::Handle::current(),
        a.clone(),
        a_session,
        signals,
        move |event| {
            let _ = tx.send(event);
        },
    );

    let qr = a.generate_linking_qr().await.expect("a code");
    let scan = b.link_via_qr(qr.qr_data).await.expect("the scan");
    assert_eq!(scan.session_id, qr.session_id);

    let expected = device::descriptor("1.0.0");
    let expected_platform = serde_json::to_value(expected.platform)
        .expect("platform serializes")
        .as_str()
        .expect("platform string")
        .to_owned();

    let event = tokio::time::timeout(Duration::from_secs(15), events.recv())
        .await
        .expect("the socket-free poll announces the scan")
        .expect("an account event");
    assert_eq!(
        event,
        AccountEvent::LinkingRequest {
            session_id: qr.session_id,
            new_device_name: expected.name,
            new_device_platform: expected_platform,
        }
    );

    listener.abort();
}

/// #6319: a setup-pending desktop signed in to another account is refused at `POST /auth/linking/scan`
/// with `403 LINKING_ACCOUNT_MISMATCH`, leaves no pending link, and keeps the approver's session
/// open so the right account can still scan it.
#[tokio::test(flavor = "multi_thread")]
async fn a_scan_from_another_account_is_refused_and_keeps_the_session_open() {
    let mut server = Server::start();
    let (_a_dir, a, _a_store) = approver(&mut server, &[HOME]).await;
    let (_other_dir, other) = install(&server, device_key::without_device_key());
    let verified = sign_in_as(&mut server, &other, "other-harness@example.com").await;
    assert!(
        !verified.needs_setup && !verified.needs_recovery_input && verified.device_id.is_some(),
        "{verified:?}"
    );
    let (_b_dir, b, _b_store, _b_session) = new_device(&mut server, false).await;

    let qr = a.generate_linking_qr().await.expect("a code");
    let refused = other.link_via_qr(qr.qr_data.clone()).await.unwrap_err();
    assert!(
        matches!(
            refused,
            AccountError::Linking(LinkingError::Api {
                source: ApiError::Status {
                    status: 403,
                    ref code,
                    ..
                }
            }) if code.as_deref() == Some("LINKING_ACCOUNT_MISMATCH")
        ),
        "{refused:?}"
    );
    assert_eq!(map_core(&refused).code, "linking_account_mismatch");

    // The session stays pending for the right account.
    let scanned = b
        .link_via_qr(qr.qr_data)
        .await
        .expect("the right account still scans the same code");
    assert_eq!(scanned.session_id, qr.session_id);
}
