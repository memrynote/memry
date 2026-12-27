//! The bootstrap session client, chapter 10.
//!
//! A bootstrap session is an **elevated-throughput window** a fresh device
//! opens while it pulls a whole vault for the first time (§10.1). It carries
//! no data the ordinary endpoints do not, changes nothing about the pull
//! shape, and only ever widens rate ceilings (§10.7).
//!
//! Everything in this file follows from one sentence, §10.5's fallback rule:
//!
//! > a client treats **any** open failure — including a `404` from a server
//! > that does not mount these routes — as "no bootstrap" and falls back
//! > silently to steady-state pacing.
//!
//! So [`BootstrapClient::open`] **returns no error**. There is nothing a
//! caller could usefully do with one: it must not be surfaced, must not be
//! retried beyond the ordinary transport ladder, and must not block the first
//! sync. A `501 BOOTSTRAP_UNAVAILABLE` is the same non-event as the rest —
//! §10.12 says the deployment simply has no HMAC key, which is a deployment
//! configuration fact and **not a client bug**. The HTTP client already keeps
//! it out of the retryable-5xx branch ([`ApiError::BootstrapUnavailable`]),
//! because a ladder spent on a condition that cannot change inside a
//! deployment is a ladder wasted.
//!
//! Three rules are easy to implement wrongly, and Q10.2 (§10.11) is the one
//! that actually bites on a large vault:
//!
//! - **Renew at the lead, not at the expiry.** [`BOOTSTRAP_RENEW_LEAD_SECONDS`]
//!   before `expiresAt`, so a renewal that has to retry still lands.
//! - **Any renewal failure drops the header and continues.** The session's
//!   absolute lifetime is six hours (§10.10) and a first sync that outlives it
//!   gets `403 BOOTSTRAP_SESSION_EXPIRED` on renewal. That is **an ordinary
//!   rate change, not an error**: no reset, no restart, no failure reported.
//! - **Never open a second session in one run.** An expired session is not
//!   replaced mid-run (§10.11 rule 3). A resumed run is a new client and opens
//!   its own, which the server grants while the device is young enough
//!   (§10.9).
//!
//! Progress reporting survives all of it, because progress is measured against
//! `tailCursor` and the client's own cursor (§10.4), neither of which the
//! session affects.

use std::sync::{Arc, Mutex};

use serde_json::{Value as Json, json};

use crate::api::errors::ApiError;
use crate::protocol::http::{
    ApiRequest, Auth, BOOTSTRAP_TOKEN_HEADER, HttpClient, RetryPolicy, VAULT_ID_HEADER,
};
use crate::seams::diagnostics::{BootstrapOutcome, CoreDiagnostic};

use super::diagnostics::RunDiagnostics;

/// §10.10, `BOOTSTRAP_SESSION_TTL_SECONDS`. The token's own life, renewable.
pub const BOOTSTRAP_SESSION_TTL_SECONDS: i64 = 3_600;
/// §10.10, `BOOTSTRAP_RENEW_LEAD_SECONDS`.
pub const BOOTSTRAP_RENEW_LEAD_SECONDS: i64 = 300;
/// §10.10, `MAX_BOOTSTRAP_SESSION_LIFETIME_SECONDS`. Six hours, **not**
/// renewable: this is where Q10.2's mid-run fallback happens.
pub const MAX_BOOTSTRAP_SESSION_LIFETIME_SECONDS: i64 = 21_600;

/// Maximum times a resumed first sync may re-acquire a bootstrap session on
/// the same client after a transient mid-run failure (never after 501/403/409
/// or mid-run expiry).
pub const MAX_REACQUIRES_ON_RESUME: u32 = 5;

/// A live session's token and the instant it stops being honoured.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootstrapSession {
    /// Sent in `X-Memry-Bootstrap-Token` **verbatim** (§10.3).
    pub token: String,
    /// Epoch **seconds** (§10.4).
    pub expires_at: i64,
}

impl BootstrapSession {
    /// §10.11 rule 1: renew proactively, at the lead rather than at the
    /// expiry.
    pub fn renew_due(&self, now_s: i64) -> bool {
        now_s >= self.expires_at - BOOTSTRAP_RENEW_LEAD_SECONDS
    }

    pub fn expired(&self, now_s: i64) -> bool {
        now_s >= self.expires_at
    }
}

/// What `POST /sync/bootstrap` told the client, reduced to the two things a
/// first sync uses.
///
/// The manifest's first page, `attachments` and `packs` are deliberately not
/// here. §10.4 says the manifest is **never the whole vault**, that
/// `attachments.chunkHashes` is **not a complete inventory** and that
/// `packs: []` does **not** mean the vault has no packs — so a first sync that
/// treated any of them as authoritative would be wrong, and a field nobody may
/// trust is a field better not offered.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BootstrapOpen {
    /// `None` when the open failed for any reason at all (§10.5).
    pub session: Option<BootstrapSession>,
    /// `MAX(server_cursor)` at open, so the client can tell when its pull has
    /// caught up (§10.4). `0` when there were no rows, or when the open
    /// failed — an unknown tail is reported as "nothing known", never as an
    /// error.
    pub tail_cursor: i64,
    /// Why there is no session, for a log line. **Never shown to a user**
    /// (§10.5) and never a reason to retry.
    pub fallback_reason: Option<String>,
    /// The wait a `RATE_LIMITED` 429 on the open asked for, in seconds, so a
    /// caller that opens again soon holds back until then (#5247).
    pub rate_limit_s: Option<u64>,
}

impl BootstrapOpen {
    pub fn elevated(&self) -> bool {
        self.session.is_some()
    }
}

/// Where the client is in the session's life. Named so a shell can explain the
/// pacing rather than guess at it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionState {
    /// No open has been attempted yet.
    Unopened,
    /// A token is held and elevation is in force.
    Elevated,
    /// The window is over — it failed to open, the renewal failed, or the six
    /// hours of §10.10 are spent. Steady-state pacing, and **no second
    /// session is ever opened** (§10.11 rule 3).
    SteadyState,
}

/// The session client. One per vault, held for the length of a first sync.
/// How long [`BootstrapClient::close`] waits for the server.
pub const BOOTSTRAP_CLOSE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// See [`BootstrapClient::close_on_drop`].
pub struct CloseOnDrop(Arc<BootstrapClient>);

impl Drop for CloseOnDrop {
    fn drop(&mut self) {
        let Some(session) = self.0.take_session_for_close() else {
            return;
        };
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            eprintln!(
                "memry-core: a dropped run left its bootstrap session open: no runtime to close it"
            );
            return;
        };
        let client = Arc::clone(&self.0);
        runtime.spawn(async move { client.close_session(session).await });
    }
}

pub struct BootstrapClient {
    http: Arc<HttpClient>,
    vault_id: Option<String>,
    diagnostics: Arc<RunDiagnostics>,
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    session: Option<BootstrapSession>,
    /// §10.11 rule 3's latch. Set by the first `open`, cleared only by
    /// [`BootstrapClient::prepare_for_resume`] after a non-permanent end.
    opened_once: bool,
    /// Set the moment the window ends, for whatever reason.
    finished: bool,
    /// Permanent refusal (`501`, `403`, `404`, `409`, `429`, `401`, `402`,
    /// `426`, `NoToken`) or mid-run renewal/expiry fallback. Blocks
    /// [`BootstrapClient::prepare_for_resume`] so rejected servers are never
    /// hammered across retries.
    permanent_fallback: bool,
    /// Number of resume re-acquisitions already granted on this client.
    reacquires: u32,
}

impl BootstrapClient {
    pub fn new(http: Arc<HttpClient>) -> Self {
        Self {
            http,
            vault_id: None,
            diagnostics: RunDiagnostics::silent(),
            inner: Mutex::new(Inner::default()),
        }
    }

    /// Reports how the open answered (#5215).
    pub fn with_diagnostics(mut self, diagnostics: Arc<RunDiagnostics>) -> Self {
        self.diagnostics = diagnostics;
        self
    }

    pub fn with_vault(mut self, vault_id: &str) -> Self {
        self.vault_id = Some(vault_id.to_owned());
        self
    }

    pub fn state(&self) -> SessionState {
        let inner = self.lock();
        match (&inner.session, inner.opened_once) {
            (Some(_), _) => SessionState::Elevated,
            (None, false) => SessionState::Unopened,
            (None, true) => SessionState::SteadyState,
        }
    }

    /// The token held right now, if the window is still open.
    pub fn session(&self) -> Option<BootstrapSession> {
        self.lock().session.clone()
    }

    /// Opens the window. **Cannot fail** (§10.5), and cannot be called twice
    /// to any effect (§10.11 rule 3).
    pub async fn open(&self, now_s: i64) -> BootstrapOpen {
        if self.lock().opened_once {
            return BootstrapOpen {
                session: None,
                tail_cursor: 0,
                fallback_reason: Some("one bootstrap session per run (§10.11 rule 3)".to_owned()),
                rate_limit_s: None,
            };
        }
        self.lock().opened_once = true;

        let request = self
            .request("POST", "/sync/bootstrap")
            // §10.5: no retry beyond the ordinary transport ladder. A 429 here
            // is `BOOTSTRAP_SESSION_LIMIT`, which is the concurrency cap and
            // will not clear inside one ladder.
            .retry(RetryPolicy::polled())
            .json(&json!({}));

        let body: Json = match self.http.send_json(request).await {
            Ok(body) => body,
            Err(error) => {
                let transient = is_transient_open_error(&error);
                {
                    let mut inner = self.lock();
                    inner.finished = true;
                    if !transient {
                        inner.permanent_fallback = true;
                    }
                }
                let (outcome, status) = open_failure(&error);
                self.opened(outcome, status);
                return BootstrapOpen {
                    session: None,
                    tail_cursor: 0,
                    // §10.12: a 501 lands here like everything else. It is a
                    // deployment gap and this string is the whole of the
                    // client's reaction to it.
                    fallback_reason: Some(error.to_string()),
                    rate_limit_s: error.rate_limit_wait_s(),
                };
            }
        };

        let tail_cursor = read_tail_cursor(&body);
        let Some(session) = read_session(&body, now_s) else {
            {
                let mut inner = self.lock();
                inner.finished = true;
                inner.permanent_fallback = true;
            }
            self.opened(BootstrapOutcome::NoToken, 200);
            return BootstrapOpen {
                session: None,
                tail_cursor,
                fallback_reason: Some("the open response carried no session token".to_owned()),
                rate_limit_s: None,
            };
        };

        self.lock().session = Some(session.clone());
        self.opened(BootstrapOutcome::Granted, 200);
        BootstrapOpen {
            session: Some(session),
            tail_cursor,
            fallback_reason: None,
            rate_limit_s: None,
        }
    }

    /// Re-arms [`Self::open`] for a resumed first sync after a transient
    /// mid-run drop or cancellation. Never re-arms after a permanent server
    /// refusal (`501`, `403`, `404`, `409`, `429`, missing token) or after a
    /// mid-run renewal/expiry fallback (§10.11 rule 3), and caps re-acquires
    /// at [`MAX_REACQUIRES_ON_RESUME`].
    pub fn prepare_for_resume(&self) -> bool {
        let mut inner = self.lock();
        if !inner.opened_once
            || inner.session.is_some()
            || inner.permanent_fallback
            || inner.reacquires >= MAX_REACQUIRES_ON_RESUME
        {
            return false;
        }
        inner.opened_once = false;
        inner.finished = false;
        inner.reacquires += 1;
        true
    }

    /// §10.11's transition, run before each elevated request or on a timer.
    ///
    /// Renews when the lead has been reached, and on **any** failure drops the
    /// token and continues at steady-state pacing. Returns whether elevation
    /// is still in force afterwards.
    pub async fn renew_if_due(&self, now_s: i64) -> bool {
        let Some(session) = self.session() else {
            return false;
        };
        if !session.renew_due(now_s) {
            return true;
        }

        let request = self
            .request("POST", "/sync/bootstrap/renew")
            .header(BOOTSTRAP_TOKEN_HEADER, &session.token)
            .retry(RetryPolicy::polled())
            .json(&json!({}));

        match self.http.send_json::<Json>(request).await {
            Ok(body) => match read_session(&body, now_s) {
                Some(renewed) => {
                    let mut inner = self.lock();
                    // A close that ran while this renewal was in flight ended
                    // the window; writing the token back would reopen it.
                    if inner.finished {
                        return false;
                    }
                    inner.session = Some(renewed);
                    true
                }
                None => {
                    eprintln!(
                        "memry-core: bootstrap renewal response carried no session, continuing at steady-state pacing"
                    );
                    self.fall_back();
                    false
                }
            },
            // §10.11 rule 2: **any** renewal failure. `403
            // BOOTSTRAP_SESSION_EXPIRED` — the six-hour absolute lifetime
            // spent mid-run — is the expected one and is not distinguished,
            // because the reaction is identical for all of them.
            Err(error) => {
                eprintln!(
                    "memry-core: bootstrap renewal failed, continuing at steady-state pacing: {error}"
                );
                self.fall_back();
                false
            }
        }
    }

    /// The header to add to an elevated request, or `None` at steady state.
    ///
    /// §10.7: every elevated bucket is pull-only, so this belongs on
    /// `/sync/changes`, `/sync/pull`, `/sync/manifest` and the CRDT pull
    /// routes, and **not** on `/sync/push`.
    pub fn header(&self, now_s: i64) -> Option<(&'static str, String)> {
        let mut inner = self.lock();
        let session = inner.session.as_ref()?;
        if session.expired(now_s) {
            // A dead token elevates nothing and is not worth a round trip to
            // discover; dropping it locally is §10.5's fallback taken early.
            inner.session = None;
            inner.finished = true;
            inner.permanent_fallback = true;
            return None;
        }
        Some((BOOTSTRAP_TOKEN_HEADER, session.token.clone()))
    }

    /// Adds the header when the window is open. The one call site a caller
    /// needs; forgetting it costs throughput and nothing else.
    pub fn elevate(&self, request: ApiRequest, now_s: i64) -> ApiRequest {
        match self.header(now_s) {
            Some((name, value)) => request.header(name, &value),
            None => request,
        }
    }

    /// Synchronously detaches the held session so a dropped run cannot race
    /// with an immediate [`Self::prepare_for_resume`] before the spawned
    /// `/sync/bootstrap/close` request runs.
    pub fn take_session_for_close(&self) -> Option<BootstrapSession> {
        let mut inner = self.lock();
        let session = inner.session.take()?;
        inner.finished = true;
        Some(session)
    }

    /// Sends best-effort `POST /sync/bootstrap/close` for a detached session.
    pub async fn close_session(&self, session: BootstrapSession) {
        // The server finds the session to delete through this header alone.
        let request = self
            .request("POST", "/sync/bootstrap/close")
            .header(BOOTSTRAP_TOKEN_HEADER, &session.token)
            .retry(RetryPolicy::never())
            .json(&json!({}));
        // Bounded: a stalled network must not hold a failed run's caller for
        // the transport's whole timeout over a courtesy.
        let sent = tokio::time::timeout(
            BOOTSTRAP_CLOSE_TIMEOUT,
            self.http.send_json::<Json>(request),
        );
        let failure = match sent.await {
            Ok(Ok(_)) => return,
            Ok(Err(error)) => error.to_string(),
            Err(_) => format!("no answer in {}s", BOOTSTRAP_CLOSE_TIMEOUT.as_secs()),
        };
        eprintln!(
            "memry-core: bootstrap session close failed, its slot frees at expiry {}: {failure}",
            session.expires_at
        );
    }

    /// `POST /sync/bootstrap/close`, which §10.2 says is **idempotent**.
    ///
    /// Best effort and deliberately unexamined: §10.8 records that elevation
    /// is stateless, so a closed session's token keeps elevating from its own
    /// device until its `exp` regardless. Closing is a courtesy to the
    /// concurrency cap, not a security boundary.
    pub async fn close(&self) {
        if let Some(session) = self.take_session_for_close() {
            self.close_session(session).await;
        }
    }

    /// A guard that closes the session when dropped, for a run that is
    /// dropped or cancelled before its own [`Self::close`]. Without it the
    /// slot stays taken until the session expires, up to an hour.
    pub fn close_on_drop(self: &Arc<Self>) -> CloseOnDrop {
        CloseOnDrop(Arc::clone(self))
    }

    fn opened(&self, outcome: BootstrapOutcome, status: u16) {
        self.diagnostics
            .emit(CoreDiagnostic::BootstrapOpened { outcome, status });
    }

    fn fall_back(&self) {
        let mut inner = self.lock();
        inner.session = None;
        inner.finished = true;
        inner.permanent_fallback = true;
    }

    fn request(&self, method: &str, path: &str) -> ApiRequest {
        let mut request = ApiRequest::new(method, path).auth(Auth::Session);
        if let Some(vault_id) = &self.vault_id {
            request = request.header(VAULT_ID_HEADER, vault_id);
        }
        request
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// Only transport failures or retryable 5xx (never 501/4xx) allow a resumed
/// run to re-attempt `/sync/bootstrap`.
fn is_transient_open_error(error: &ApiError) -> bool {
    match error {
        ApiError::Transport { .. } => true,
        ApiError::Status { status, .. } => *status >= 500 && *status != 501,
        _ => false,
    }
}

/// What a failed open tells a log: the closed outcome, and the HTTP status, 0
/// when no answer came back. The server's code is mapped here and never
/// passed on as text.
fn open_failure(error: &ApiError) -> (BootstrapOutcome, u16) {
    match error {
        ApiError::Status {
            status: 409,
            code: Some(code),
            ..
        } if code == "BOOTSTRAP_NOT_ELIGIBLE" => (BootstrapOutcome::NotEligible, 409),
        ApiError::Status {
            status: 429,
            code: Some(code),
            ..
        } if code == "BOOTSTRAP_SESSION_LIMIT" => (BootstrapOutcome::SessionLimit, 429),
        ApiError::BootstrapUnavailable => (BootstrapOutcome::NotImplemented, 501),
        ApiError::Status { status: 501, .. } => (BootstrapOutcome::NotImplemented, 501),
        ApiError::Status { status, .. } => (BootstrapOutcome::Failed, *status),
        ApiError::RateLimited { .. } => (BootstrapOutcome::Failed, 429),
        ApiError::Unauthorized { .. } => (BootstrapOutcome::Failed, 401),
        ApiError::PaymentRequired { .. } => (BootstrapOutcome::Failed, 402),
        ApiError::UpgradeRequired { .. } => (BootstrapOutcome::Failed, 426),
        _ => (BootstrapOutcome::Failed, 0),
    }
}

/// §10.4's `session` object. `ttlSeconds` mirrors `exp - iat`, so a response
/// that carried only it still names an expiry.
fn read_session(body: &Json, now_s: i64) -> Option<BootstrapSession> {
    let session = body.get("session")?;
    let token = session.get("token").and_then(Json::as_str)?.to_owned();
    if token.is_empty() {
        return None;
    }
    let expires_at = session
        .get("expiresAt")
        .and_then(Json::as_i64)
        .or_else(|| {
            session
                .get("ttlSeconds")
                .and_then(Json::as_i64)
                .map(|ttl| now_s + ttl)
        })
        .unwrap_or(now_s + BOOTSTRAP_SESSION_TTL_SECONDS);
    Some(BootstrapSession { token, expires_at })
}

/// §10.4: absent rows give `0`, and an absent field means the same thing.
fn read_tail_cursor(body: &Json) -> i64 {
    match body.get("tailCursor") {
        Some(Json::Number(number)) => number.as_i64().unwrap_or(0),
        // The record cursor is a decimal string on the wire elsewhere
        // (chapter 05 §5.11); a server that spells the tail the same way means
        // the same number.
        Some(Json::String(text)) => text.parse().unwrap_or(0),
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_constants_are_the_chapter_table() {
        assert_eq!(BOOTSTRAP_SESSION_TTL_SECONDS, 3_600);
        assert_eq!(BOOTSTRAP_RENEW_LEAD_SECONDS, 300);
        assert_eq!(MAX_BOOTSTRAP_SESSION_LIFETIME_SECONDS, 21_600);
    }

    #[test]
    fn renewal_is_due_a_whole_lead_before_the_expiry() {
        let session = BootstrapSession {
            token: "t".into(),
            expires_at: 10_000,
        };
        assert!(!session.renew_due(10_000 - BOOTSTRAP_RENEW_LEAD_SECONDS - 1));
        assert!(session.renew_due(10_000 - BOOTSTRAP_RENEW_LEAD_SECONDS));
        assert!(session.renew_due(9_999));
        assert!(!session.expired(9_999));
        assert!(session.expired(10_000));
    }

    #[test]
    fn a_session_without_an_expiry_falls_back_to_the_ttl() {
        let from_ttl = read_session(&json!({"session":{"token":"t","ttlSeconds":600}}), 1_000);
        assert_eq!(from_ttl.map(|s| s.expires_at), Some(1_600));

        let neither = read_session(&json!({"session":{"token":"t"}}), 1_000);
        assert_eq!(
            neither.map(|s| s.expires_at),
            Some(1_000 + BOOTSTRAP_SESSION_TTL_SECONDS)
        );

        assert_eq!(read_session(&json!({"session":{"token":""}}), 0), None);
        assert_eq!(read_session(&json!({}), 0), None);
    }

    #[test]
    fn an_absent_tail_cursor_reads_as_zero_rather_than_as_a_failure() {
        assert_eq!(read_tail_cursor(&json!({"tailCursor": 41})), 41);
        assert_eq!(read_tail_cursor(&json!({"tailCursor": "41"})), 41);
        assert_eq!(read_tail_cursor(&json!({})), 0);
    }
}
