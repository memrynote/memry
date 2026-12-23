//! `AccountService` against the real Worker: email sign-in, first-device setup with the phrase,
//! the known-device sign-in (`sync/device-registration.ts:285-327`), the phrase after a sign-out
//! (`ipc/auth-device-handlers.ts:427-489`), a wrong code followed by the right one, and a setup
//! another device finished first.

use std::sync::Arc;

use memry_core::api::auth::AuthState;
use memry_core::api::errors::{ApiError, AuthError};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::account::{
    AccountError, AccountService, EncryptionState, FirstDevice, OAuthEvent, OtpVerified, device,
};
use memry_desktop::billing::entitlement::EntitlementCache;
use memry_desktop::registry::config::AppConfig;
use memry_desktop::seams::transport::{NoRedirect, app_transport, app_transports};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;

use super::{NoPins, Server, device_key};

pub(super) const EMAIL: &str = "Harness-Account@Example.com";
pub(super) const CODE: &str = "424242";

/// A fresh install's config over `store`.
pub(super) fn install(
    server: &Server,
    store: Arc<dyn SecureStore>,
) -> (tempfile::TempDir, AccountService) {
    let (dir, service, _config) = install_with_config(server, store);
    (dir, service)
}

fn install_with_config(
    server: &Server,
    store: Arc<dyn SecureStore>,
) -> (tempfile::TempDir, AccountService, Arc<AppConfig>) {
    let dir = tempfile::tempdir().unwrap();
    let config = Arc::new(AppConfig::load(dir.path().join("memry-config.json")));
    let service = AccountService::new(
        app_transport(&["127.0.0.1".to_owned()], Arc::new(NoPins)),
        store,
        server.url.clone(),
        device::descriptor("1.0.0"),
        config.clone(),
    )
    .unwrap();
    (dir, service, config)
}

async fn refresh_billing(account: &AccountService, config: &Arc<AppConfig>) {
    let snapshot = account
        .session()
        .billing_snapshot()
        .await
        .expect("billing snapshot");
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    EntitlementCache::new(config.clone())
        .set_from_snapshot(&snapshot, now_ms)
        .expect("cache billing snapshot");
}

pub(super) async fn sign_in(server: &mut Server, account: &AccountService) -> OtpVerified {
    sign_in_as(server, account, EMAIL).await
}

pub(super) async fn sign_in_as(
    server: &mut Server,
    account: &AccountService,
    email: &str,
) -> OtpVerified {
    account.request_otp(email.into()).await.expect("a code");
    server.otp(email, CODE);
    account
        .verify_otp(CODE.into())
        .await
        .expect("a verified code")
}

#[tokio::test(flavor = "multi_thread")]
async fn an_email_sign_in_sets_up_signs_back_in_known_and_asks_for_the_phrase_after_sign_out() {
    let mut server = Server::start();
    let store = device_key::with_device_key();

    // A new free account registers without recovery setup, then configures keys once entitled.
    let (_first_dir, first, first_config) = install_with_config(&server, store.clone());
    let verified = sign_in(&mut server, &first).await;
    assert!(
        !verified.needs_setup
            && !verified.needs_recovery_input
            && verified.encryption_state == EncryptionState::NotRequired,
        "{verified:?}"
    );
    let device_id = verified.device_id.expect("free sign-in registers device");
    server.entitle(EMAIL);
    refresh_billing(&first, &first_config).await;
    assert_eq!(first.info().encryption_state, EncryptionState::SetupNeeded);
    let phrase = first.begin_encryption_setup().expect("begin setup");
    assert_eq!(first.recovery_phrase().as_deref(), Some(&phrase));
    assert_eq!(
        first.complete_encryption_setup().await.expect("complete"),
        device_id
    );
    assert!(first.recovery_phrase().is_none());
    let info = first.info();
    assert!(
        info.signed_in
            && !info.needs_recovery_confirmation
            && info.encryption_state == EncryptionState::Ready,
        "{info:?}"
    );
    assert_eq!(info.device_id.as_deref(), Some(device_id.as_str()));

    // A fresh config over a keychain that kept the device's keys and lost its tokens: back in
    // without the phrase, as the same server device.
    let kept = device_key::with_device_key();
    let master = store
        .get(SecureStoreKey::MasterKey)
        .unwrap()
        .expect("a master key");
    kept.set(SecureStoreKey::MasterKey, master).unwrap();
    let (_second_dir, second) = install(&server, kept.clone());
    let verified = sign_in(&mut server, &second).await;
    assert!(
        !verified.needs_setup && !verified.needs_recovery_input,
        "{verified:?}"
    );
    assert_eq!(verified.device_id.as_deref(), Some(device_id.as_str()));
    assert_eq!(second.info().device_id.as_deref(), Some(device_id.as_str()));

    // A sign-out clears the keys: the next sign-in needs the phrase, which brings the account's
    // key back.
    second.session().sign_out().await.expect("sign out");
    let verified = sign_in(&mut server, &second).await;
    assert!(
        verified.needs_recovery_input && verified.device_id.is_none(),
        "{verified:?}"
    );
    second
        .link_via_recovery(phrase.to_string())
        .await
        .expect("the phrase links the device");
    assert!(second.info().signed_in);
}

/// The Worker answers a wrong code `401 AUTH_INVALID_OTP` and counts it; the attempt stays on the
/// code, a resend works, and the right code still reaches setup and the phrase.
#[tokio::test(flavor = "multi_thread")]
async fn a_wrong_code_keeps_the_attempt_and_the_right_code_sets_up() {
    let mut server = Server::start();
    let (_dir, account) = install(&server, device_key::with_device_key());
    account.request_otp(EMAIL.into()).await.expect("a code");
    server.otp(EMAIL, CODE);

    let error = account.verify_otp("000000".into()).await.unwrap_err();

    assert!(
        matches!(
            error,
            AccountError::Auth(AuthError::Api {
                source: ApiError::Unauthorized { .. }
            })
        ),
        "{error:?}"
    );
    assert!(matches!(
        account.session().state(),
        AuthState::AwaitingOtp { .. }
    ));
    account.resend_otp().await.expect("a resend");
    server.otp(EMAIL, CODE);
    let verified = account
        .verify_otp(CODE.into())
        .await
        .expect("the right code");
    assert!(
        !verified.needs_setup && verified.device_id.is_some(),
        "{verified:?}"
    );
    server.entitle(EMAIL);
    let _phrase = account.begin_encryption_setup().expect("begin setup");
    assert!(account.recovery_phrase().is_some());
    account
        .complete_encryption_setup()
        .await
        .expect("complete setup");
    assert!(account.recovery_phrase().is_none());
}

/// Two devices sign in to a new account and race to confirm a recovery key after upgrading; the
/// second to publish gets the Worker's `409`, transitions to `UnlockNeeded`, and unlocks with the
/// first device's phrase as the device it registered.
#[tokio::test(flavor = "multi_thread")]
async fn a_setup_another_device_finished_first_links_with_its_phrase() {
    let mut server = Server::start();
    let (_first_dir, first, first_config) =
        install_with_config(&server, device_key::with_device_key());
    let (_second_dir, second, second_config) =
        install_with_config(&server, device_key::without_device_key());
    assert!(sign_in(&mut server, &first).await.device_id.is_some());
    assert!(sign_in(&mut server, &second).await.device_id.is_some());
    server.entitle(EMAIL);
    refresh_billing(&first, &first_config).await;
    refresh_billing(&second, &second_config).await;
    let phrase = first.begin_encryption_setup().expect("the first phrase");
    first
        .complete_encryption_setup()
        .await
        .expect("the first setup");

    second.begin_encryption_setup().expect("the second phrase");
    let error = second.complete_encryption_setup().await.unwrap_err();

    assert!(matches!(error, AccountError::SetupConflict), "{error:?}");
    assert!(second.recovery_phrase().is_none());
    assert_eq!(
        second.info().encryption_state,
        EncryptionState::UnlockNeeded
    );
    let device_id = second
        .link_via_recovery(phrase)
        .await
        .expect("the account's phrase links it");
    let info = second.info();
    assert!(info.signed_in, "{info:?}");
    assert_eq!(info.encryption_state, EncryptionState::Ready);
    assert_eq!(info.device_id.as_deref(), Some(device_id.as_str()));
    assert_eq!(second.session().registered_device_id().unwrap(), device_id);
}

/// What a browser does after Google's consent: follows the provider's redirect back to the
/// loopback with the stub's code for `email` (`tests/sync-harness/src/google-stub.ts`).
async fn google_consent(authorization_url: &str, email: &str) -> u16 {
    let url = url::Url::parse(authorization_url).expect("the provider URL");
    assert_eq!(url.host_str(), Some("accounts.google.com"));
    let query: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(query["client_id"], "harness-google-client");
    let redirect_uri = &query["redirect_uri"];
    assert!(
        redirect_uri.starts_with("http://127.0.0.1:"),
        "{redirect_uri}"
    );
    let mut callback = url::Url::parse(redirect_uri).unwrap();
    callback
        .query_pairs_mut()
        .append_pair("code", &format!("harness-google:{email}"))
        .append_pair("state", &query["state"]);
    let address = format!("127.0.0.1:{}", callback.port().expect("the loopback port"));
    let mut stream = tokio::net::TcpStream::connect(&address).await.unwrap();
    let request = format!(
        "GET {}?{} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n",
        callback.path(),
        callback.query().unwrap()
    );
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut reply = String::new();
    stream.read_to_string(&mut reply).await.unwrap();
    reply.split(' ').nth(1).unwrap().parse().unwrap()
}

/// Google through the loopback, as far as an agent can go without a Google account (decision
/// D5): the real Worker answers the init with Google's URL for the loopback, the browser's
/// callback reaches the service once, the Worker exchanges the code with the stubbed Google, and
/// the account is set up; the same Google account on a reinstall that kept the keychain signs
/// back in as the same device without the phrase.
#[tokio::test(flavor = "multi_thread")]
async fn a_google_sign_in_over_the_loopback_sets_up_then_signs_a_known_device_back_in() {
    const GOOGLE_EMAIL: &str = "harness-google@example.com";
    let mut server = Server::start();
    let server_url = server.url.clone();
    let store = device_key::with_device_key();

    let google = |store: Arc<dyn SecureStore>| {
        let (transport, no_redirect) = app_transports(&["127.0.0.1".to_owned()], Arc::new(NoPins));
        let dir = tempfile::tempdir().unwrap();
        let config = Arc::new(AppConfig::load(dir.path().join("memry-config.json")));
        let service = AccountService::new(
            transport,
            store,
            server_url.clone(),
            device::descriptor("1.0.0"),
            config.clone(),
        )
        .unwrap();
        (dir, Arc::new(service), no_redirect, config)
    };
    async fn sign_in(account: &Arc<AccountService>, no_redirect: &dyn NoRedirect) -> FirstDevice {
        let (sender, mut events) = mpsc::unbounded_channel();
        let started = account
            .init_oauth(no_redirect, move |event| {
                let _ = sender.send(event);
            })
            .await
            .expect("the Worker's provider URL");
        assert!(matches!(
            account.session().state(),
            AuthState::AwaitingProviderToken { .. }
        ));
        assert_eq!(
            google_consent(&started.authorization_url, GOOGLE_EMAIL).await,
            200
        );
        let OAuthEvent::Callback { code, state } = events.recv().await.unwrap() else {
            panic!("no callback");
        };
        assert_eq!(state, started.state);
        let first = account
            .setup_first_device(code.clone(), state.clone())
            .await
            .expect("the code exchanged");
        assert!(
            account.setup_first_device(code, state).await.is_err(),
            "a code is exchanged once"
        );
        first
    }

    let (_first_dir, first, no_redirect, first_config) = google(store.clone());
    let set_up = sign_in(&first, no_redirect.as_ref()).await;
    assert!(
        !set_up.needs_recovery_setup
            && !set_up.needs_recovery_input
            && set_up.is_paid == Some(false)
            && set_up.encryption_state == EncryptionState::NotRequired,
        "{set_up:?}"
    );
    let device_id = set_up.device_id.expect("a registered device");
    assert!(first.recovery_phrase().is_none());
    server.entitle(GOOGLE_EMAIL);
    refresh_billing(&first, &first_config).await;
    assert_eq!(first.info().encryption_state, EncryptionState::SetupNeeded);
    let phrase = first.begin_encryption_setup().expect("phrase");
    assert_eq!(phrase.split_whitespace().count(), 24);
    assert_eq!(
        first.complete_encryption_setup().await.expect("complete"),
        device_id
    );
    assert!(first.info().signed_in);
    assert_eq!(first.info().encryption_state, EncryptionState::Ready);

    let kept = device_key::with_device_key();
    let master = store.get(SecureStoreKey::MasterKey).unwrap().unwrap();
    kept.set(SecureStoreKey::MasterKey, master).unwrap();
    let (_second_dir, second, no_redirect, _second_config) = google(kept);
    let known = sign_in(&second, no_redirect.as_ref()).await;
    assert_eq!(
        known,
        FirstDevice {
            needs_recovery_setup: false,
            needs_recovery_input: false,
            device_id: Some(device_id.clone()),
            is_paid: Some(true),
            encryption_state: EncryptionState::Ready,
        }
    );
    assert_eq!(second.info().device_id.as_deref(), Some(device_id.as_str()));
}
