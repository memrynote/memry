//! The OneNote importer's Microsoft sign-in against a fake Microsoft (`onenote-auth.test.ts`): the
//! real `reqwest` client resolves Microsoft's hosts to a local TLS server, the browser is a closure
//! that follows the consent URL back to the loopback, and the keychain is a fake. No real account
//! is used.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use memry_core::api::errors::SecureStoreError;
use memry_desktop::import::onenote::auth::{
    OneNoteAccountInfo, OneNoteAuth, OneNoteAuthStatus, OpenBrowser, SERVICE,
};
use memry_desktop::import::onenote::error::OneNoteError;
use memry_desktop::seams::secure_store::GenericSecrets;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use url::Url;

use crate::caldav_server::dav::Secrets;
use crate::caldav_server::{Harness, Reply, Seen, serve_for};

/// Microsoft's hosts, and one the token must never reach.
const HOSTS: &[&str] = &[
    "login.microsoftonline.com",
    "graph.microsoft.com",
    "evil.example",
];
pub const CLIENT_ID: &str = "onenote-test-client";
const EXCHANGE_PATH: &str = "/common/oauth2/v2.0/token";

pub fn reply(status: u16, body: Value) -> Reply {
    Reply::Ok {
        status,
        headers: vec![("content-type", "application/json".to_owned())],
        body: body.to_string().into_bytes(),
    }
}

pub fn url_of(seen: &Seen) -> Url {
    Url::parse(&format!("https://{}{}", seen.host, seen.target)).unwrap()
}

pub fn form(seen: &Seen) -> Vec<(String, String)> {
    url::form_urlencoded::parse(seen.body.as_bytes())
        .into_owned()
        .collect()
}

fn field(pairs: &[(String, String)], key: &str) -> Option<String> {
    pairs.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone())
}

pub fn key(kind: &str) -> String {
    format!("{kind}-__memry_onenote__")
}

/// A Microsoft that grants `tokens` at the token endpoint and answers `/me` with `me`.
pub fn microsoft(tokens: Value, me: Reply) -> impl Fn(&Seen) -> Reply + Send + Sync + 'static {
    let me = Mutex::new(Some(me));
    move |seen| match url_of(seen).path() {
        EXCHANGE_PATH => reply(200, tokens.clone()),
        "/v1.0/me" => me
            .lock()
            .unwrap()
            .take()
            .unwrap_or_else(|| reply(500, json!({}))),
        _ => reply(404, json!({})),
    }
}

pub struct Fake {
    pub harness: Harness,
    pub secrets: Arc<Secrets>,
    pub auth: Arc<OneNoteAuth>,
}

impl Fake {
    pub async fn new(respond: impl Fn(&Seen) -> Reply + Send + Sync + 'static) -> Self {
        Self::with_ttl(Duration::from_secs(600), respond).await
    }

    pub async fn with_ttl(
        ttl: Duration,
        respond: impl Fn(&Seen) -> Reply + Send + Sync + 'static,
    ) -> Self {
        let harness = serve_for(HOSTS, respond).await;
        let secrets = Arc::new(Secrets::default());
        let http = harness.builder().build().unwrap();
        let auth = OneNoteAuth::new(CLIENT_ID, http, secrets.clone(), None, ttl);
        Self {
            harness,
            secrets,
            auth,
        }
    }

    pub fn secret(&self, kind: &str) -> Option<String> {
        self.secrets
            .get(SERVICE, &key(kind))
            .map(|v| String::from_utf8(v).unwrap())
    }

    pub fn seed(&self, kind: &str, value: &str) {
        self.secrets
            .set_secret(SERVICE, &key(kind), value.as_bytes())
            .unwrap();
    }

    pub fn seen(&self, path: &str) -> Vec<Seen> {
        self.harness
            .seen()
            .into_iter()
            .filter(|s| url_of(s).path() == path)
            .collect()
    }
}

pub type Opened = Arc<Mutex<Vec<String>>>;

/// The system browser: records the consent URL and, with `answer`, sends the loopback back
/// `?<answer>&state=<state>`.
pub fn browser(opened: &Opened, answer: Option<&'static str>) -> Box<OpenBrowser> {
    let opened = opened.clone();
    Box::new(move |consent: &str| {
        opened.lock().unwrap().push(consent.to_owned());
        let url = Url::parse(consent).unwrap();
        let pairs: Vec<(String, String)> = url.query_pairs().into_owned().collect();
        let (redirect, state) = (
            field(&pairs, "redirect_uri").unwrap(),
            field(&pairs, "state").unwrap(),
        );
        if let Some(answer) = answer {
            tokio::spawn(async move {
                let client = memry_desktop::http::builder().no_proxy().build().unwrap();
                let _ = client
                    .get(format!("{redirect}/?{answer}&state={state}"))
                    .send()
                    .await;
            });
        }
        Ok(())
    })
}

fn granted(refresh: Option<&str>, expires_in: u64) -> Value {
    let mut answer =
        json!({"access_token": "acc-1", "expires_in": expires_in, "token_type": "Bearer"});
    if let Some(refresh) = refresh {
        answer["refresh_token"] = json!(refresh);
    }
    answer
}

fn me() -> Reply {
    reply(
        200,
        json!({"displayName": "Ada", "mail": null, "userPrincipalName": "ada@example.com"}),
    )
}

#[tokio::test]
async fn sign_in_runs_pkce_on_localhost_and_stores_tokens_and_profile() {
    let fake = Fake::new(microsoft(granted(Some("ref-1"), 3600), me())).await;
    let opened = Opened::default();
    let account = fake
        .auth
        .connect(&*browser(&opened, Some("code=the-code")))
        .await
        .unwrap();
    assert_eq!(
        account,
        OneNoteAccountInfo {
            name: "Ada".into(),
            email: "ada@example.com".into()
        }
    );

    let consent = Url::parse(&opened.lock().unwrap()[0]).unwrap();
    let pairs: Vec<(String, String)> = consent.query_pairs().into_owned().collect();
    let redirect = field(&pairs, "redirect_uri").unwrap();
    let redirect_url = Url::parse(&redirect).unwrap();
    assert_eq!(redirect_url.host_str(), Some("localhost"));
    assert_eq!(
        redirect,
        format!("http://localhost:{}", redirect_url.port().unwrap())
    );
    assert_eq!(
        field(&pairs, "scope").as_deref(),
        Some("offline_access user.read notes.read")
    );

    let exchange = fake.seen(EXCHANGE_PATH);
    assert_eq!(exchange.len(), 1);
    let sent = form(&exchange[0]);
    assert_eq!(field(&sent, "client_id").as_deref(), Some(CLIENT_ID));
    assert_eq!(
        field(&sent, "grant_type").as_deref(),
        Some("authorization_code")
    );
    assert_eq!(field(&sent, "code").as_deref(), Some("the-code"));
    assert_eq!(field(&sent, "redirect_uri"), Some(redirect));
    let verifier = field(&sent, "code_verifier").unwrap();
    assert_eq!(
        field(&pairs, "code_challenge").unwrap(),
        URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
    );
    assert_eq!(
        fake.seen("/v1.0/me")[0].authorization.as_deref(),
        Some("Bearer acc-1")
    );

    assert_eq!(fake.secret("access-token").as_deref(), Some("acc-1"));
    assert_eq!(fake.secret("refresh-token").as_deref(), Some("ref-1"));
    assert_eq!(
        fake.auth.status().await.unwrap(),
        OneNoteAuthStatus {
            configured: true,
            connected: true,
            account: Some(account)
        }
    );
    // The fresh token is served from memory.
    assert_eq!(
        fake.auth.access_token(None).await.unwrap().as_str(),
        "acc-1"
    );
    assert_eq!(fake.seen(EXCHANGE_PATH).len(), 1);
}

#[tokio::test]
async fn a_failed_profile_still_connects_without_an_account() {
    let fake = Fake::new(microsoft(
        granted(Some("ref-1"), 3600),
        reply(503, json!({})),
    ))
    .await;
    let account = fake
        .auth
        .connect(&*browser(&Opened::default(), Some("code=c")))
        .await
        .unwrap();
    assert_eq!(account, OneNoteAccountInfo::default());
    assert_eq!(fake.secret("profile"), None);
    let status = fake.auth.status().await.unwrap();
    assert!(status.connected && status.account.is_none(), "{status:?}");
}

#[tokio::test]
async fn sign_in_without_a_refresh_token_stores_nothing() {
    let fake = Fake::new(microsoft(granted(None, 3600), me())).await;
    let error = fake
        .auth
        .connect(&*browser(&Opened::default(), Some("code=c")))
        .await
        .unwrap_err();
    assert!(matches!(error, OneNoteError::NoRefreshToken), "{error:?}");
    assert_eq!(fake.secrets.len(), 0);
}

#[tokio::test]
async fn a_refused_exchange_carries_microsofts_sentence() {
    let refusal = || {
        let calls = Mutex::new(0);
        move |seen: &Seen| {
            if url_of(seen).path() != EXCHANGE_PATH {
                return reply(404, json!({}));
            }
            let mut n = calls.lock().unwrap();
            *n += 1;
            match *n {
                1 => reply(
                    400,
                    json!({"error": "invalid_grant", "error_description": "AADSTS70000: bad code"}),
                ),
                2 => reply(400, json!({"error": "invalid_request"})),
                _ => Reply::Ok {
                    status: 502,
                    headers: vec![("content-type", "text/html".to_owned())],
                    body: b"<html>bad gateway</html>".to_vec(),
                },
            }
        }
    };
    let fake = Fake::new(refusal()).await;
    let mut sentences = Vec::new();
    for _ in 0..3 {
        let error = fake
            .auth
            .connect(&*browser(&Opened::default(), Some("code=c")))
            .await
            .unwrap_err();
        sentences.push(error.to_string());
    }
    assert_eq!(
        sentences,
        [
            "AADSTS70000: bad code",
            "invalid_request",
            "Microsoft sign-in failed (HTTP 502)"
        ]
    );
    assert_eq!(fake.secrets.len(), 0);
}

#[tokio::test]
async fn a_declined_consent_a_silent_browser_and_a_newer_sign_in_end_the_attempt() {
    let fake = Fake::new(microsoft(granted(Some("r"), 3600), me())).await;
    let declined = fake
        .auth
        .connect(&*browser(&Opened::default(), Some("error=access_denied")))
        .await
        .unwrap_err();
    assert!(matches!(declined, OneNoteError::Denied), "{declined:?}");

    let silent = browser(&Opened::default(), None);
    let first = fake.auth.connect(&*silent);
    let second = async {
        tokio::task::yield_now().await;
        fake.auth
            .connect(&*browser(&Opened::default(), Some("code=c")))
            .await
    };
    let (first, second) = tokio::join!(first, second);
    assert!(matches!(first, Err(OneNoteError::Superseded)), "{first:?}");
    assert!(second.is_ok(), "{second:?}");

    let quick = Fake::with_ttl(
        Duration::from_millis(200),
        microsoft(granted(Some("r"), 3600), me()),
    )
    .await;
    let expired = quick
        .auth
        .connect(&*browser(&Opened::default(), None))
        .await
        .unwrap_err();
    assert!(matches!(expired, OneNoteError::TimedOut), "{expired:?}");
    assert_eq!(quick.seen(EXCHANGE_PATH).len(), 0);
}

/// No browser (#7445): the desktop's launcher finds no handler after the `open` crate's 250 ms
/// check, so the app offers the URL to copy. The loopback keeps waiting, and the sign-in ends
/// normally when the user opens the copied URL in a browser by hand.
#[cfg(unix)]
#[tokio::test]
async fn a_launcher_that_finds_no_browser_offers_the_url_and_the_sign_in_still_completes() {
    use memry_desktop::import::onenote::auth::AUTHORIZE_URL;
    use memry_desktop::shell::os_open::launch;
    let fake = Fake::new(microsoft(granted(Some("ref-1"), 3600), me())).await;
    let offered = Opened::default();
    let by_hand = browser(&Opened::default(), Some("code=c"));
    let no_browser = {
        let offered = offered.clone();
        move |consent: &str| {
            let mut xdg_open = std::process::Command::new("sh");
            xdg_open.args(["-c", "sleep 0.4; exit 4"]);
            let verdict = launch(vec![xdg_open], vec![], Duration::from_secs(600))
                .map_err(|error| error.to_string())?;
            let launched = verdict.recv().map_err(|error| error.to_string())?;
            launched.map_err(|error| {
                offered.lock().unwrap().push(consent.to_owned());
                by_hand(consent).unwrap();
                error.to_string()
            })
        }
    };
    let account = fake.auth.connect(&no_browser).await.unwrap();
    assert_eq!(account.email, "ada@example.com");
    let offered = offered.lock().unwrap().clone();
    assert_eq!(offered.len(), 1);
    assert!(offered[0].starts_with(AUTHORIZE_URL));
    assert_eq!(fake.seen(EXCHANGE_PATH).len(), 1);
    assert_eq!(fake.secret("refresh-token").as_deref(), Some("ref-1"));
}

#[tokio::test]
async fn the_access_token_refreshes_near_expiry_and_keeps_an_unrotated_refresh_token() {
    let answers = Mutex::new(vec![
        json!({"access_token": "acc-3", "expires_in": 3600}),
        json!({"access_token": "acc-2", "refresh_token": "ref-2", "expires_in": 60}),
    ]);
    let fake = Fake::new(move |seen: &Seen| match url_of(seen).path() {
        EXCHANGE_PATH => reply(200, answers.lock().unwrap().pop().unwrap()),
        _ => reply(404, json!({})),
    })
    .await;
    let missing = fake.auth.access_token(None).await.unwrap_err();
    assert!(matches!(missing, OneNoteError::NotConnected), "{missing:?}");
    assert_eq!(fake.seen(EXCHANGE_PATH).len(), 0);

    fake.seed("refresh-token", "ref-1");
    // `expires_in: 60` is inside the minute's margin: the next call refreshes again.
    assert_eq!(
        fake.auth.access_token(None).await.unwrap().as_str(),
        "acc-2"
    );
    assert_eq!(fake.secret("refresh-token").as_deref(), Some("ref-2"));
    assert_eq!(
        fake.auth.access_token(None).await.unwrap().as_str(),
        "acc-3"
    );
    assert_eq!(
        fake.secret("refresh-token").as_deref(),
        Some("ref-2"),
        "kept"
    );
    assert_eq!(fake.secret("access-token").as_deref(), Some("acc-3"));
    assert_eq!(
        fake.auth.access_token(None).await.unwrap().as_str(),
        "acc-3"
    );

    let sent: Vec<_> = fake.seen(EXCHANGE_PATH).iter().map(form).collect();
    assert_eq!(sent.len(), 2);
    assert_eq!(
        field(&sent[0], "grant_type").as_deref(),
        Some("refresh_token")
    );
    assert_eq!(field(&sent[0], "refresh_token").as_deref(), Some("ref-1"));
    assert_eq!(field(&sent[1], "refresh_token").as_deref(), Some("ref-2"));
    assert_eq!(
        field(&sent[0], "scope").as_deref(),
        Some("offline_access user.read notes.read")
    );
}

#[tokio::test]
async fn disconnect_forgets_tokens_and_profile() {
    let fake = Fake::new(microsoft(granted(Some("ref-1"), 3600), me())).await;
    fake.auth
        .connect(&*browser(&Opened::default(), Some("code=c")))
        .await
        .unwrap();
    assert_eq!(fake.secrets.len(), 3);
    fake.auth.disconnect().await.unwrap();
    assert_eq!(fake.secrets.len(), 0);
    let status = fake.auth.status().await.unwrap();
    assert!(!status.connected && status.account.is_none());
    let error = fake.auth.access_token(None).await.unwrap_err();
    assert!(
        matches!(error, OneNoteError::NotConnected),
        "the cache is gone too"
    );
}

/// A Microsoft whose refresh-grant answer waits for `gate` (minting `acc-old`, rotating to
/// `ref-old-2`), and whose code exchange answers at once (`acc-new`, `ref-new`).
fn held_refresh(gate: Arc<tokio::sync::Notify>) -> impl Fn(&Seen) -> Reply + Send + Sync + 'static {
    move |seen| match url_of(seen).path() {
        EXCHANGE_PATH if seen.body.contains("grant_type=refresh_token") => Reply::Gated {
            gate: gate.clone(),
            then: Box::new(reply(
                200,
                json!({"access_token": "acc-old", "refresh_token": "ref-old-2", "expires_in": 3600}),
            )),
        },
        EXCHANGE_PATH => reply(200, granted(Some("ref-new"), 3600)),
        "/v1.0/me" => me(),
        _ => reply(404, json!({})),
    }
}

/// Waits until the fake has seen `n` requests to the token endpoint.
async fn token_requests(fake: &Fake, n: usize) {
    while fake.seen(EXCHANGE_PATH).len() < n {
        tokio::task::yield_now().await;
    }
}

#[tokio::test]
async fn a_disconnect_during_a_refresh_leaves_no_token_behind() {
    let gate = Arc::new(tokio::sync::Notify::new());
    let fake = Fake::new(held_refresh(gate.clone())).await;
    fake.seed("refresh-token", "ref-old");
    let auth = fake.auth.clone();
    let refresh = tokio::spawn(async move { auth.access_token(None).await });
    token_requests(&fake, 1).await;

    let auth = fake.auth.clone();
    let disconnect = tokio::spawn(async move { auth.disconnect().await });
    // Let the disconnect reach its deletes (without the lock) before the refresh answers.
    tokio::time::sleep(Duration::from_millis(300)).await;
    gate.notify_one();
    refresh.await.unwrap().unwrap();
    disconnect.await.unwrap().unwrap();

    assert_eq!(fake.secrets.len(), 0);
    assert!(!fake.auth.status().await.unwrap().connected);
}

#[tokio::test]
async fn a_sign_in_during_a_refresh_keeps_the_new_accounts_tokens() {
    let gate = Arc::new(tokio::sync::Notify::new());
    let fake = Fake::new(held_refresh(gate.clone())).await;
    fake.seed("refresh-token", "ref-old");
    let auth = fake.auth.clone();
    let refresh = tokio::spawn(async move { auth.access_token(None).await });
    token_requests(&fake, 1).await;

    let auth = fake.auth.clone();
    let connect = tokio::spawn(async move {
        auth.connect(&*browser(&Opened::default(), Some("code=c")))
            .await
    });
    token_requests(&fake, 2).await;
    // Let the sign-in reach its store (without the lock) before the refresh answers.
    tokio::time::sleep(Duration::from_millis(300)).await;
    gate.notify_one();
    refresh.await.unwrap().unwrap();
    connect.await.unwrap().unwrap();

    assert_eq!(fake.secret("refresh-token").as_deref(), Some("ref-new"));
    assert_eq!(fake.secret("access-token").as_deref(), Some("acc-1"));
    assert_eq!(
        fake.auth.access_token(None).await.unwrap().as_str(),
        "acc-1"
    );
}

/// A keychain that answers every read with `Locked`.
struct LockedKeychain;

impl GenericSecrets for LockedKeychain {
    fn get_secret(&self, _: &str, _: &str) -> Result<Option<Vec<u8>>, SecureStoreError> {
        Err(SecureStoreError::Locked)
    }
    fn set_secret(&self, _: &str, _: &str, _: &[u8]) -> Result<(), SecureStoreError> {
        Ok(())
    }
    fn delete_secret(&self, _: &str, _: &str) -> Result<(), SecureStoreError> {
        Ok(())
    }
}

#[tokio::test]
async fn an_unreadable_entry_reads_as_signed_out_and_the_device_names_the_account() {
    let http = memry_desktop::http::builder().no_proxy().build().unwrap();
    let locked = OneNoteAuth::new(
        CLIENT_ID,
        http.clone(),
        Arc::new(LockedKeychain),
        None,
        Duration::from_secs(1),
    );
    assert!(!locked.status().await.unwrap().connected);

    let secrets = Arc::new(Secrets::default());
    secrets
        .set_secret(SERVICE, &key("refresh-token"), b"other-device")
        .unwrap();
    let device = OneNoteAuth::new(
        CLIENT_ID,
        http,
        secrets.clone(),
        Some("b".into()),
        Duration::from_secs(1),
    );
    assert!(
        !device.status().await.unwrap().connected,
        "another device's entry"
    );
    secrets
        .set_secret(SERVICE, "refresh-token-__memry_onenote__-b", b"r")
        .unwrap();
    secrets
        .set_secret(
            SERVICE,
            "profile-__memry_onenote__-b",
            br#"{"name":"B","email":7}"#,
        )
        .unwrap();
    assert_eq!(
        device.status().await.unwrap().account,
        Some(OneNoteAccountInfo {
            name: "B".into(),
            email: String::new()
        })
    );
}
