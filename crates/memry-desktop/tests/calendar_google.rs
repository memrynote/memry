//! Google Calendar's OAuth connect and API client against a fake Google (`oauth.test.ts`,
//! `client.test.ts`): the real `reqwest` client resolves Google's hosts to a local TLS server, the
//! browser is a closure that follows the consent URL back to the loopback, and the keychain is a
//! fake. No real account is used.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use memry_desktop::calendar_providers::credentials::ProviderCredentials;
use memry_desktop::calendar_providers::google::auth::{
    GoogleAuth, GoogleClientConfig, REQUEST_TIMEOUT, TEST_CLIENT_ID,
};
use memry_desktop::calendar_providers::google::client::{
    GoogleCalendarClient, ListEvents, MAX_BODY,
};
use memry_desktop::calendar_providers::google::errors::{GoogleError, GoogleMessage};
use memry_desktop::calendar_providers::google::oauth::{GoogleOAuth, OpenBrowser};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use url::Url;

use crate::caldav_server::dav::Secrets;
use crate::caldav_server::{Harness, Reply, Seen, serve_for};

const HOSTS: &[&str] = &[
    "accounts.google.com",
    "oauth2.googleapis.com",
    "www.googleapis.com",
];
pub const SERVICE: &str = "com.memrynote.memry.calendar.google";
pub const EMAIL: &str = "me@example.com";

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

fn form(seen: &Seen) -> Vec<(String, String)> {
    url::form_urlencoded::parse(seen.body.as_bytes())
        .into_owned()
        .collect()
}

fn field(pairs: &[(String, String)], key: &str) -> Option<String> {
    pairs.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone())
}

pub fn tokens(access: &str, refresh: Option<&str>, scope: &str) -> Value {
    let mut answer =
        json!({"access_token": access, "expires_in": 3599, "scope": scope, "token_type": "Bearer"});
    if let Some(refresh) = refresh {
        answer["refresh_token"] = json!(refresh);
    }
    answer
}

pub const GRANTED: &str = "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar";

/// A Google that grants `exchange` for a code and answers the identity and primary calendar.
pub fn google(exchange: Value) -> impl Fn(&Seen) -> Reply + Send + Sync + 'static {
    move |seen| match (seen.method.as_str(), url_of(seen).path()) {
        ("POST", "/token") => reply(200, exchange.clone()),
        ("POST", "/revoke") => reply(200, json!({})),
        ("GET", "/oauth2/v2/userinfo") => reply(
            200,
            json!({"email": EMAIL, "verified_email": true, "name": "Me"}),
        ),
        ("GET", "/calendar/v3/users/me/calendarList/primary") => reply(
            200,
            json!({"id": EMAIL, "summary": "Mine", "timeZone": "Europe/Istanbul", "backgroundColor": "#112233", "primary": true}),
        ),
        _ => reply(404, json!({})),
    }
}

pub struct Fake {
    pub harness: Harness,
    pub secrets: Arc<Secrets>,
    pub auth: Arc<GoogleAuth>,
}

impl Fake {
    pub async fn new(
        secret: Option<&str>,
        respond: impl Fn(&Seen) -> Reply + Send + Sync + 'static,
    ) -> Self {
        let harness = serve_for(HOSTS, respond).await;
        let secrets = Arc::new(Secrets::default());
        let config = GoogleClientConfig {
            client_id: Some("cid.apps.googleusercontent.com".into()),
            client_secret: secret.map(str::to_owned),
        };
        let credentials = Arc::new(ProviderCredentials::new(secrets.clone(), None));
        let auth = GoogleAuth::new(config, harness.builder().build().unwrap(), credentials);
        Self {
            harness,
            secrets,
            auth,
        }
    }

    pub fn secret(&self, key: &str) -> Option<String> {
        self.secrets
            .get(SERVICE, &format!("{key}-{EMAIL}"))
            .map(|v| String::from_utf8(v).unwrap())
    }

    fn seed(&self, access: Option<&str>, refresh: Option<&str>) {
        use memry_desktop::seams::secure_store::GenericSecrets;
        for (key, value) in [("access-token", access), ("refresh-token", refresh)] {
            if let Some(value) = value {
                self.secrets
                    .set_secret(SERVICE, &format!("{key}-{EMAIL}"), value.as_bytes())
                    .unwrap();
            }
        }
    }

    pub fn seen(&self, path: &str) -> Vec<Seen> {
        self.harness
            .seen()
            .into_iter()
            .filter(|s| url_of(s).path() == path)
            .collect()
    }

    fn client(&self) -> GoogleCalendarClient {
        GoogleCalendarClient::new(self.auth.clone(), EMAIL).unwrap()
    }
}

/// The consent URL the browser was opened with.
pub type Opened = Arc<Mutex<Vec<String>>>;

/// A browser that records the URL and, unless `answer` is `None`, sends the loopback
/// `?<answer>&state=<state>`.
pub fn browser(opened: &Opened, answer: Option<&'static str>) -> Box<OpenBrowser> {
    let opened = opened.clone();
    Box::new(move |consent: &str| {
        opened.lock().unwrap().push(consent.to_owned());
        let url = Url::parse(consent).unwrap();
        let param = |k: &str| field(&url.query_pairs().into_owned().collect::<Vec<_>>(), k);
        let (redirect, state) = (param("redirect_uri").unwrap(), param("state").unwrap());
        if let Some(answer) = answer {
            tokio::spawn(async move {
                let client = memry_desktop::http::builder().no_proxy().build().unwrap();
                let _ = client
                    .get(format!("{redirect}?{answer}&state={state}"))
                    .send()
                    .await;
            });
        }
        Ok(())
    })
}

#[tokio::test]
async fn connect_runs_pkce_stores_the_tokens_and_reads_the_primary() {
    let fake = Fake::new(None, google(tokens("acc-1", Some("ref-1"), GRANTED))).await;
    let opened = Opened::default();
    let oauth = GoogleOAuth::new(fake.auth.clone());
    let connection = oauth
        .connect(&*browser(&opened, Some("code=the-code")))
        .await
        .unwrap();

    assert_eq!(connection.account_id, EMAIL);
    assert_eq!(connection.account.title, "Me");
    assert_eq!(connection.account.email, EMAIL);
    assert_eq!(connection.primary_calendar.title, "Mine");
    assert_eq!(
        connection.primary_calendar.timezone.as_deref(),
        Some("Europe/Istanbul")
    );
    assert_eq!(
        connection.primary_calendar.color.as_deref(),
        Some("#112233")
    );
    assert!(connection.primary_calendar.is_primary);

    let consent = Url::parse(&opened.lock().unwrap()[0]).unwrap();
    let consent: Vec<(String, String)> = consent.query_pairs().into_owned().collect();
    assert_eq!(
        field(&consent, "scope").as_deref(),
        Some("openid email profile https://www.googleapis.com/auth/calendar")
    );
    assert_eq!(field(&consent, "access_type").as_deref(), Some("offline"));
    let redirect = field(&consent, "redirect_uri").unwrap();
    assert!(redirect.starts_with("http://127.0.0.1:") && redirect.ends_with("/callback"));

    let exchange = form(&fake.seen("/token")[0]);
    assert_eq!(
        field(&exchange, "grant_type").as_deref(),
        Some("authorization_code")
    );
    assert_eq!(field(&exchange, "code").as_deref(), Some("the-code"));
    assert_eq!(field(&exchange, "redirect_uri"), Some(redirect));
    assert_eq!(field(&exchange, "client_secret"), None);
    let verifier = field(&exchange, "code_verifier").unwrap();
    assert_eq!(
        Some(URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))),
        field(&consent, "code_challenge"),
        "the verifier answers the S256 challenge"
    );

    assert_eq!(fake.secret("access-token").as_deref(), Some("acc-1"));
    assert_eq!(fake.secret("refresh-token").as_deref(), Some("ref-1"));
    for path in [
        "/oauth2/v2/userinfo",
        "/calendar/v3/users/me/calendarList/primary",
    ] {
        assert_eq!(
            fake.seen(path)[0].authorization.as_deref(),
            Some("Bearer acc-1")
        );
    }
    assert!(oauth.has_local_auth(EMAIL).await.unwrap());
}

#[tokio::test]
async fn a_build_secret_is_sent_with_the_exchange() {
    let fake = Fake::new(Some("shh"), google(tokens("a", Some("r"), GRANTED))).await;
    GoogleOAuth::new(fake.auth.clone())
        .connect(&*browser(&Opened::default(), Some("code=c")))
        .await
        .unwrap();
    let exchange = form(&fake.seen("/token")[0]);
    assert_eq!(field(&exchange, "client_secret").as_deref(), Some("shh"));
}

#[tokio::test]
async fn a_grant_without_the_calendar_scope_stores_nothing() {
    let fake = Fake::new(None, google(tokens("a", Some("r"), "openid email"))).await;
    let error = GoogleOAuth::new(fake.auth.clone())
        .connect(&*browser(&Opened::default(), Some("code=c")))
        .await
        .unwrap_err();
    assert!(
        matches!(error, GoogleError::User(GoogleMessage::ScopeMissing)),
        "{error:?}"
    );
    assert_eq!(fake.secrets.len(), 0);
    assert!(fake.seen("/oauth2/v2/userinfo").is_empty());
}

#[tokio::test]
async fn a_missing_refresh_token_keeps_the_stored_one_or_fails() {
    let fake = Fake::new(None, google(tokens("a", None, GRANTED))).await;
    let oauth = GoogleOAuth::new(fake.auth.clone());
    let error = oauth
        .connect(&*browser(&Opened::default(), Some("code=c")))
        .await
        .unwrap_err();
    assert!(matches!(error, GoogleError::NoRefreshToken), "{error:?}");
    assert_eq!(fake.secrets.len(), 0);

    fake.seed(None, Some("kept"));
    oauth
        .connect(&*browser(&Opened::default(), Some("code=c")))
        .await
        .unwrap();
    assert_eq!(fake.secret("refresh-token").as_deref(), Some("kept"));
    assert_eq!(fake.secret("access-token").as_deref(), Some("a"));
}

#[tokio::test]
async fn a_declined_consent_a_refused_exchange_and_no_client_id_fail() {
    let fake = Fake::new(None, |seen: &Seen| match url_of(seen).path() {
        "/token" => reply(
            400,
            json!({"error": "invalid_grant", "error_description": "Bad code"}),
        ),
        _ => reply(404, json!({})),
    })
    .await;
    let oauth = GoogleOAuth::new(fake.auth.clone());
    let denied = oauth
        .connect(&*browser(&Opened::default(), Some("error=access_denied")))
        .await
        .unwrap_err();
    assert!(matches!(denied, GoogleError::Denied), "{denied:?}");
    assert!(fake.seen("/token").is_empty());

    let refused = oauth
        .connect(&*browser(&Opened::default(), Some("code=c")))
        .await
        .unwrap_err();
    assert!(
        matches!(refused, GoogleError::User(GoogleMessage::ReconnectNeeded)),
        "{refused:?}"
    );
    assert_eq!(
        refused.to_string(),
        "Your Google Calendar connection has expired. Please disconnect and connect again."
    );

    let unconfigured = GoogleAuth::new(
        GoogleClientConfig::default(),
        fake.harness.builder().build().unwrap(),
        Arc::new(ProviderCredentials::new(fake.secrets.clone(), None)),
    );
    let opened = Opened::default();
    let missing = GoogleOAuth::new(unconfigured)
        .connect(&*browser(&opened, Some("code=c")))
        .await
        .unwrap_err();
    assert_eq!(missing.to_string(), "Missing GOOGLE_CALENDAR_CLIENT_ID");
    assert!(opened.lock().unwrap().is_empty());
}

#[tokio::test]
async fn an_unanswered_attempt_times_out_and_a_newer_one_replaces_it() {
    let fake = Fake::new(None, google(tokens("a", Some("r"), GRANTED))).await;
    let expired = GoogleOAuth::with_timeout(fake.auth.clone(), Duration::from_millis(200))
        .connect(&*browser(&Opened::default(), None))
        .await
        .unwrap_err();
    assert!(matches!(expired, GoogleError::TimedOut), "{expired:?}");

    let oauth = Arc::new(GoogleOAuth::new(fake.auth.clone()));
    let opened = Opened::default();
    let first = tokio::spawn({
        let (oauth, opened) = (oauth.clone(), opened.clone());
        async move { oauth.connect(&*browser(&opened, None)).await }
    });
    while opened.lock().unwrap().is_empty() {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let second = oauth
        .connect(&*browser(&Opened::default(), Some("code=c")))
        .await;
    assert!(second.is_ok(), "{second:?}");
    let first = first.await.unwrap().unwrap_err();
    assert!(matches!(first, GoogleError::Superseded), "{first:?}");
}

/// No browser opened (#7445): the app offers the consent URL to copy, the loopback keeps
/// waiting, and the connect completes when the user opens the URL by hand.
#[tokio::test]
async fn a_browser_that_does_not_open_leaves_the_attempt_waiting_for_the_copied_url() {
    let fake = Fake::new(None, google(tokens("acc-1", Some("ref-1"), GRANTED))).await;
    let offered = Opened::default();
    let by_hand = browser(&offered, Some("code=the-code"));
    let no_browser = move |consent: &str| {
        by_hand(consent).unwrap();
        Err("open_failed".to_owned())
    };
    let connection = GoogleOAuth::new(fake.auth.clone())
        .connect(&no_browser)
        .await
        .unwrap();
    assert_eq!(connection.account_id, EMAIL);
    assert_eq!(offered.lock().unwrap().len(), 1);
    assert_eq!(fake.seen("/token").len(), 1);
    assert_eq!(fake.secret("refresh-token").as_deref(), Some("ref-1"));
}

#[tokio::test]
async fn disconnect_revokes_and_forgets_even_when_revoke_fails() {
    for status in [200, 500] {
        let fake = Fake::new(None, move |_: &Seen| reply(status, json!({}))).await;
        fake.seed(Some("a"), Some("r"));
        GoogleOAuth::new(fake.auth.clone())
            .disconnect(EMAIL)
            .await
            .unwrap();
        let revoke = form(&fake.seen("/revoke")[0]);
        assert_eq!(field(&revoke, "token").as_deref(), Some("r"));
        assert_eq!(fake.secrets.len(), 0, "{status}");
    }
}

/// A Google whose API takes only `Bearer new` and whose token endpoint hands out `new`.
fn rotating(refreshes: Arc<AtomicUsize>) -> impl Fn(&Seen) -> Reply + Send + Sync + 'static {
    move |seen| {
        if url_of(seen).path() == "/token" {
            refreshes.fetch_add(1, Ordering::SeqCst);
            return reply(200, tokens("new", Some("rotated"), "x"));
        }
        if seen.authorization.as_deref() != Some("Bearer new") {
            return reply(401, json!({"error": {"status": "UNAUTHENTICATED"}}));
        }
        reply(
            200,
            json!({"items": [{"id": "c1", "summary": "One", "primary": true}, {"id": "c2"}]}),
        )
    }
}

#[tokio::test]
async fn a_401_refreshes_once_for_concurrent_calls_and_rotates_the_refresh_token() {
    let refreshes = Arc::new(AtomicUsize::new(0));
    let fake = Fake::new(None, rotating(refreshes.clone())).await;
    fake.seed(Some("old"), Some("r"));
    let (a, b) = (fake.client(), fake.client());
    let (a, b) = tokio::join!(a.list_calendars(), b.list_calendars());
    let calendars = a.unwrap();
    assert_eq!(b.unwrap(), calendars);
    assert_eq!(calendars.len(), 2);
    assert_eq!(
        (calendars[0].title.as_str(), calendars[0].is_primary),
        ("One", true)
    );
    assert_eq!(
        (calendars[1].title.as_str(), calendars[1].is_primary),
        ("c2", false)
    );
    assert_eq!(refreshes.load(Ordering::SeqCst), 1);
    let refresh = form(&fake.seen("/token")[0]);
    assert_eq!(
        field(&refresh, "grant_type").as_deref(),
        Some("refresh_token")
    );
    assert_eq!(field(&refresh, "refresh_token").as_deref(), Some("r"));
    assert_eq!(fake.secret("access-token").as_deref(), Some("new"));
    assert_eq!(fake.secret("refresh-token").as_deref(), Some("rotated"));
}

#[tokio::test]
async fn a_revoked_grant_clears_the_tokens_and_none_means_not_connected() {
    let fake = Fake::new(None, |seen: &Seen| match url_of(seen).path() {
        "/token" => reply(400, json!({"error": "invalid_grant"})),
        _ => reply(401, json!({})),
    })
    .await;
    fake.seed(Some("old"), Some("r"));
    let error = fake.client().list_calendars().await.unwrap_err();
    assert!(
        matches!(error, GoogleError::User(GoogleMessage::ReconnectNeeded)),
        "{error:?}"
    );
    assert_eq!(fake.secrets.len(), 0);

    let error = fake.client().list_calendars().await.unwrap_err();
    assert!(matches!(error, GoogleError::NotConnected), "{error:?}");
    assert_eq!(
        fake.seen("/token").len(),
        1,
        "no refresh without a refresh token"
    );
}

fn events_path(seen: &Seen) -> bool {
    url_of(seen).path() == "/calendar/v3/calendars/me%40example.com/events"
}

fn query(seen: &Seen) -> Vec<(String, String)> {
    url_of(seen).query_pairs().into_owned().collect()
}

#[tokio::test]
async fn list_events_walks_every_page_and_keeps_only_valid_events() {
    let fake = Fake::new(None, |seen: &Seen| {
        if !events_path(seen) {
            return reply(404, json!({}));
        }
        if field(&query(seen), "pageToken").is_none() {
            return reply(200, json!({"nextPageToken": "p2", "items": [
                {"id": "good", "start": {"dateTime": "2026-01-01T10:00:00Z"}},
                {"id": "bad", "start": "nope"},
                {"id": "gone", "status": "cancelled", "start": 7},
            ]}));
        }
        reply(200, json!({"nextSyncToken": "sync-1", "items": [{"id": "late", "start": {"date": "2026-01-02"}}]}))
    })
    .await;
    fake.seed(Some("t"), Some("r"));
    let page = fake
        .client()
        .list_events(&ListEvents {
            calendar_id: EMAIL.into(),
            time_min: Some("2026-01-01T00:00:00Z".into()),
            time_max: Some("2027-01-01T00:00:00Z".into()),
            ..ListEvents::default()
        })
        .await
        .unwrap();
    let ids: Vec<&str> = page
        .events
        .iter()
        .map(|e| e["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["good", "gone", "late"]);
    assert_eq!(page.events[0]["status"], "confirmed");
    assert_eq!(
        page.events[1],
        json!({"id": "gone", "status": "cancelled", "start": {"date": "1970-01-01"}})
    );
    assert_eq!(page.next_sync_cursor.as_deref(), Some("sync-1"));
    assert!(!page.cursor_gone);

    let calls = fake.harness.seen();
    let first = query(&calls[0]);
    let want = |pairs: &[(&str, &str)]| -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect()
    };
    assert_eq!(
        first,
        want(&[
            ("showDeleted", "true"),
            ("singleEvents", "true"),
            ("timeMin", "2026-01-01T00:00:00Z"),
            ("timeMax", "2027-01-01T00:00:00Z"),
            ("maxResults", "250"),
        ])
    );
    assert_eq!(field(&query(&calls[1]), "pageToken").as_deref(), Some("p2"));
}

#[tokio::test]
async fn a_410_drops_the_pages_and_the_page_cap_stops_the_walk() {
    let fake = Fake::new(None, |seen: &Seen| match field(&query(seen), "pageToken") {
        None => reply(
            200,
            json!({"nextPageToken": "p2", "items": [{"id": "x", "start": {}}]}),
        ),
        Some(_) => reply(410, json!({})),
    })
    .await;
    fake.seed(Some("t"), Some("r"));
    let page = fake
        .client()
        .list_events(&ListEvents {
            calendar_id: EMAIL.into(),
            sync_cursor: Some("old-sync".into()),
            time_min: Some("ignored".into()),
            ..ListEvents::default()
        })
        .await
        .unwrap();
    assert!(page.cursor_gone && page.events.is_empty() && page.next_sync_cursor.is_none());
    let first = query(&fake.harness.seen()[0]);
    assert_eq!(field(&first, "syncToken").as_deref(), Some("old-sync"));
    assert_eq!(field(&first, "timeMin"), None);

    let endless = Fake::new(None, |_: &Seen| {
        reply(
            200,
            json!({"nextPageToken": "more", "nextSyncToken": "s", "items": []}),
        )
    })
    .await;
    endless.seed(Some("t"), Some("r"));
    let page = endless
        .client()
        .list_events(&ListEvents {
            calendar_id: "c".into(),
            ..ListEvents::default()
        })
        .await
        .unwrap();
    assert_eq!(endless.harness.seen().len(), 100);
    assert!(page.next_sync_cursor.is_none() && !page.cursor_gone);
}

#[tokio::test]
async fn writes_patch_with_if_match_post_new_and_map_failures() {
    let fake = Fake::new(None, |seen: &Seen| {
        let path = url_of(seen).path().to_owned();
        match (seen.method.as_str(), path.as_str()) {
            ("PATCH", _) | ("POST", "/calendar/v3/calendars/c/events") => {
                let mut body: Value = serde_json::from_str(&seen.body).unwrap();
                body["id"] = json!("e1");
                // Google answers a cleared colour by leaving it out.
                body.as_object_mut().unwrap().remove("colorId");
                if body["summary"] == "reject" {
                    return reply(400, json!({"error": {"status": "INVALID_ARGUMENT", "errors": [{"reason": "timeRangeEmpty"}]}}));
                }
                reply(200, body)
            }
            ("DELETE", "/calendar/v3/calendars/c/events/missing") => reply(404, json!({})),
            ("DELETE", _) => reply(503, json!({})),
            ("POST", "/calendar/v3/calendars/c/events/watch") => {
                reply(200, json!({"id": "ch", "resourceId": "res", "expiration": "1800000000000"}))
            }
            ("POST", "/calendar/v3/channels/stop") => reply(404, json!({})),
            _ => reply(418, json!({})),
        }
    })
    .await;
    fake.seed(Some("t"), Some("r"));
    let client = fake.client();
    let body = json!({"summary": "s", "start": {"dateTime": "2026-01-01T10:00:00Z"}});

    client
        .upsert_event("c", Some("e1"), Some("\"etag-1\""), body.clone())
        .await
        .unwrap();
    let patch = &fake.harness.seen()[0];
    assert_eq!(patch.method, "PATCH");
    assert_eq!(url_of(patch).path(), "/calendar/v3/calendars/c/events/e1");
    assert_eq!(patch.if_match.as_deref(), Some("\"etag-1\""));
    assert_eq!(
        serde_json::from_str::<Value>(&patch.body).unwrap()["colorId"],
        Value::Null
    );
    assert!(patch.body.contains("\"colorId\":null"));

    let created = client
        .upsert_event("c", None, None, body.clone())
        .await
        .unwrap();
    assert_eq!(
        (created["id"].as_str(), created["status"].as_str()),
        (Some("e1"), Some("confirmed"))
    );
    let post = &fake.harness.seen()[1];
    assert_eq!(
        (post.method.as_str(), post.if_match.as_deref()),
        ("POST", None)
    );
    assert!(!post.body.contains("colorId"));

    let mut rejected = body.clone();
    rejected["summary"] = json!("reject");
    let error = client
        .upsert_event("c", None, None, rejected)
        .await
        .unwrap_err();
    match error {
        GoogleError::Api {
            message,
            status,
            api_status,
            api_reason,
        } => {
            assert_eq!((message, status), (GoogleMessage::RequestRejected, 400));
            assert_eq!(api_status.as_deref(), Some("INVALID_ARGUMENT"));
            assert_eq!(api_reason.as_deref(), Some("timeRangeEmpty"));
        }
        other => panic!("{other:?}"),
    }

    client.delete_event("c", "missing").await.unwrap();
    let error = client.delete_event("c", "e1").await.unwrap_err();
    assert_eq!(error.status(), Some(503));

    let channel = client
        .watch_calendar(
            "c",
            "ch",
            "tok",
            "https://sync.example/webhooks/google-calendar",
            604_800,
        )
        .await
        .unwrap();
    assert_eq!(
        (channel.resource_id.as_str(), channel.expiration),
        ("res", 1_800_000_000_000)
    );
    let watch: Value = serde_json::from_str(&fake.harness.seen().last().unwrap().body).unwrap();
    assert_eq!(watch["type"], "web_hook");
    assert_eq!(
        watch["address"],
        "https://sync.example/webhooks/google-calendar"
    );
    client.stop_channel("ch", "res").await.unwrap();
}

#[tokio::test]
async fn an_answer_is_bounded_in_time_size_and_depth() {
    let fake = Fake::new(None, |seen: &Seen| match url_of(seen).path() {
        "/calendar/v3/calendars/stall/events" => Reply::Stall,
        "/calendar/v3/calendars/huge/events" => Reply::Ok {
            status: 200,
            headers: Vec::new(),
            body: {
                // Valid JSON past the cap: refused by size alone.
                let mut body = br#"{"items":[]}"#.to_vec();
                body.resize(MAX_BODY + 1, b' ');
                body
            },
        },
        _ => Reply::Ok {
            status: 200,
            headers: Vec::new(),
            body: format!("{{\"items\":{}{}}}", "[".repeat(10_000), "]".repeat(10_000))
                .into_bytes(),
        },
    })
    .await;
    fake.seed(Some("t"), Some("r"));
    let client_with = |timeout: Duration| {
        let auth = GoogleAuth::with_timeout(
            GoogleClientConfig::default(),
            fake.harness.builder().build().unwrap(),
            Arc::new(ProviderCredentials::new(fake.secrets.clone(), None)),
            timeout,
        );
        GoogleCalendarClient::new(auth, EMAIL).unwrap()
    };
    let list = |calendar_id: &str| ListEvents {
        calendar_id: calendar_id.into(),
        ..ListEvents::default()
    };
    // Only the stall is decided by the deadline, so only it gets a short one. The size and depth
    // answers carry 32 MiB or a deep tree: on a loaded runner they can take longer than 300 ms to
    // arrive, and a deadline that fires first hides the bound the case asserts.
    let stalled = client_with(Duration::from_millis(300))
        .list_events(&list("stall"))
        .await
        .unwrap_err();
    assert!(
        matches!(&stalled, GoogleError::Network(e) if e.is_timeout()),
        "{stalled:?}"
    );
    let client = client_with(REQUEST_TIMEOUT);
    let huge = client.list_events(&list("huge")).await.unwrap_err();
    assert!(matches!(huge, GoogleError::InvalidResponse), "{huge:?}");
    let deep = client.list_calendars().await.unwrap_err();
    assert!(matches!(deep, GoogleError::InvalidResponse), "{deep:?}");
}

#[tokio::test]
async fn a_network_error_never_shows_the_calendar_id_or_cursor() {
    let fake = Fake::new(None, |_: &Seen| Reply::Stall).await;
    fake.seed(Some("t"), Some("r"));
    let auth = GoogleAuth::with_timeout(
        GoogleClientConfig::default(),
        fake.harness.builder().build().unwrap(),
        Arc::new(ProviderCredentials::new(fake.secrets.clone(), None)),
        Duration::from_millis(300),
    );
    let client = GoogleCalendarClient::new(auth, EMAIL).unwrap();
    let error = client
        .list_events(&ListEvents {
            calendar_id: EMAIL.into(),
            sync_cursor: Some("secretSyncCursor".into()),
            ..ListEvents::default()
        })
        .await
        .unwrap_err();
    assert!(matches!(&error, GoogleError::Network(_)), "{error:?}");
    let mut text = format!("{error} {error:?}");
    let mut source = std::error::Error::source(&error);
    while let Some(inner) = source {
        text.push_str(&format!(" {inner} {inner:?}"));
        source = inner.source();
    }
    for secret in ["example.com", "syncToken", "secretSyncCursor"] {
        assert!(!text.contains(secret), "{secret} leaked: {text}");
    }
}

/// The e2e suite's fake Google (`MEMRY_TEST_GOOGLE_ORIGIN`): the consent, the token exchange,
/// the identity, the API and the revoke all go to the one origin, on Google's paths, with the
/// e2e client and never the build's id or secret.
#[tokio::test]
async fn a_test_origin_takes_every_google_endpoint_and_the_e2e_client() {
    const FAKE_HOST: &[&str] = &["google.test"];
    let harness = serve_for(FAKE_HOST, google(tokens("acc-1", Some("ref-1"), GRANTED))).await;
    let origin = format!("https://google.test:{}", harness.port());
    let credentials = Arc::new(ProviderCredentials::new(Arc::new(Secrets::default()), None));
    let auth = GoogleAuth::at_origin(
        &Url::parse(&format!("{origin}/a/path?q=1")).unwrap(),
        harness.builder().build().unwrap(),
        credentials,
    );
    let oauth = GoogleOAuth::new(auth);
    let opened = Opened::default();

    let connection = oauth
        .connect(&*browser(&opened, Some("code=the-code")))
        .await
        .unwrap();
    oauth.disconnect(EMAIL).await.unwrap();

    assert_eq!(connection.account_id, EMAIL);
    assert_eq!(connection.primary_calendar.title, "Mine");
    let consent = Url::parse(&opened.lock().unwrap()[0]).unwrap();
    assert_eq!(
        consent.as_str().split('?').next(),
        Some(format!("{origin}/o/oauth2/v2/auth").as_str())
    );
    let consent: Vec<(String, String)> = consent.query_pairs().into_owned().collect();
    assert_eq!(
        field(&consent, "client_id").as_deref(),
        Some(TEST_CLIENT_ID)
    );
    let seen = harness.seen();
    let paths: Vec<(String, String)> = seen
        .iter()
        .map(|s| (s.host.clone(), url_of(s).path().to_owned()))
        .collect();
    let at_fake = |path: &str| ("google.test".to_owned(), path.to_owned());
    assert_eq!(
        paths,
        vec![
            at_fake("/token"),
            at_fake("/oauth2/v2/userinfo"),
            at_fake("/calendar/v3/users/me/calendarList/primary"),
            at_fake("/revoke"),
        ]
    );
    let exchange = form(&seen[0]);
    assert_eq!(
        field(&exchange, "client_id").as_deref(),
        Some(TEST_CLIENT_ID)
    );
    assert_eq!(field(&exchange, "client_secret"), None);
}
