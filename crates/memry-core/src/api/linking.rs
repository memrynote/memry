//! Linking replaces the recovery phrase, not sign-in. A private scanner uses
//! its confirmed session's HTTP client and protected store for both requests.
//! The shell drives polling and compares the six-digit SAS before approval.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use zeroize::Zeroizing;

use crate::api::auth::{AuthSession, AuthState};
use crate::api::errors::{ApiError, AuthError};
use crate::protocol::account::VaultSummary;
use crate::protocol::auth::{DevicePlatform, TokenClaims};
use crate::protocol::http::{Auth, ClientIdentity, HttpClient};
use crate::protocol::linking::provider_auth::{ProviderAuthRefused, open_provider_auth};
use crate::protocol::linking::routes::{self, CompleteOutcome, ScanRequest};
use crate::protocol::linking::transfer::TransferredVault;
use crate::protocol::linking::{
    self, LinkingError, LinkingSubkeys, confirm_mac, linking_proof_message, scan_confirm_message,
    scan_mac,
};
use crate::seams::secure_store::{SecureStore, SecureStoreKey};
use crate::seams::transport::Transport;

/// §3.4: 30 requests per 60 seconds, per **session** rather than per IP, so a
/// network change does not reset it (§3.1).
pub const POLL_BUDGET_REQUESTS: u32 = 30;
/// The window [`POLL_BUDGET_REQUESTS`] is counted over.
pub const POLL_BUDGET_WINDOW_MS: u64 = 60_000;

/// The scan route has a shorter limit than registration.
const DEVICE_NAME_MAX_CHARS: usize = 100;

fn truncate_chars(value: &str, max: usize) -> String {
    value.chars().take(max).collect()
}

/// What a successful scan gives the user to check, §3.6 and §3.4.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct LinkingScan {
    pub session_id: String,
    /// The six-digit short verification code. **Six decimal digits, not
    /// words**, and both devices compute it independently from the raw
    /// scalarmult output, so the user comparing them is comparing the key
    /// agreement itself.
    pub sas_code: String,
    /// The server's `expiresAt`, epoch **seconds** (§3.4). Absolute from
    /// `initiate`, and neither `scan` nor `approve` extends it, so a shell
    /// renders the countdown from this rather than from 300.
    pub expires_at: i64,
}

/// The answer to one poll.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum LinkingPoll {
    /// The desktop has not approved yet. Poll again.
    AwaitingApproval,
    /// The master key is in the secure store. `vaults` is §3.10's transferred
    /// list, and is **empty** when the initiator sent no block — which is not a
    /// failure, and not "this account has no vaults": the client fetches
    /// `GET /sync/vaults` after it registers.
    Linked { vaults: Vec<VaultSummary> },
}

/// What one pending link holds between `scan` and the poll that completes it.
struct Pending {
    session_id: String,
    expires_at_s: u64,
    subkeys: LinkingSubkeys,
    /// One entry per `complete` request, for §3.4's budget.
    polls: VecDeque<Instant>,
}

impl Pending {
    fn subkey_copy(&self) -> LinkingSubkeys {
        LinkingSubkeys {
            encryption: self.subkeys.encryption.clone(),
            mac: self.subkeys.mac.clone(),
            sas: self.subkeys.sas.clone(),
        }
    }

    /// Charges one request against §3.4's budget, or refuses without making
    /// one. Returns how long the caller must wait when it refuses.
    fn charge_poll(&mut self, now: Instant) -> Result<(), LinkingError> {
        let window = std::time::Duration::from_millis(POLL_BUDGET_WINDOW_MS);
        while self.polls.front().is_some_and(|at| now - *at >= window) {
            self.polls.pop_front();
        }
        if self.polls.len() as u32 >= POLL_BUDGET_REQUESTS {
            let oldest = self.polls.front().copied().unwrap_or(now);
            let waited = now - oldest;
            return Err(LinkingError::PollBudgetExhausted {
                retry_in_ms: (window - waited).as_millis() as u64,
            });
        }
        self.polls.push_back(now);
        Ok(())
    }
}

/// One scanner. Cancellation retires a pending link, including in-flight replies.
#[derive(uniffi::Object)]
pub struct DeviceLink {
    http: Arc<HttpClient>,
    /// The new device's sign-in, so `scan` can name its account and the
    /// server can refuse a code from another one (§3.1, #6319).
    session: Option<Arc<AuthSession>>,
    store: Arc<dyn SecureStore>,
    /// §3.1's `scan` body carries the label the approving desktop shows before
    /// a human presses Approve. See [`DeviceLink::new`] for why it is not the
    /// `client_platform` the `HttpClient` already holds.
    device_name: String,
    device_platform: DevicePlatform,
    pending: Mutex<Option<Pending>>,
    epoch: AtomicU64,
    /// Whether the shell can use §3.10's provider-auth block: only a desktop can, because the
    /// tokens are bound to its OAuth client. Off unless [`DeviceLink::accept_provider_auth`].
    accepts_provider_auth: AtomicBool,
    /// The opened block of the last link, or why it was refused, until
    /// [`DeviceLink::take_provider_auth`].
    provider_auth: Mutex<Option<ProviderAuthOutcome>>,
}

/// §3.10's provider-auth block as the link left it: the plaintext, or why it was dropped.
pub type ProviderAuthOutcome = Result<Zeroizing<Vec<u8>>, ProviderAuthRefused>;

#[uniffi::export]
impl DeviceLink {
    /// Cloud only. Private callers use PrivateOwnerSession::device_link.
    #[allow(clippy::too_many_arguments)]
    #[uniffi::constructor]
    pub fn new(
        transport: Arc<dyn Transport>,
        secure_store: Arc<dyn SecureStore>,
        base_url: String,
        client_platform: String,
        app_version: String,
        device_name: String,
        device_platform: DevicePlatform,
        session: Option<Arc<AuthSession>>,
    ) -> Result<Self, ApiError> {
        if let Some(auth) = &session {
            auth.cloud_http()?;
        }
        let identity = ClientIdentity::new(&client_platform, &app_version)?;
        let http = Arc::new(HttpClient::new(transport, &base_url, identity));
        Self::build(http, secure_store, device_name, device_platform, session)
    }
}

impl DeviceLink {
    pub(crate) fn from_session(
        session: Arc<AuthSession>,
        name: String,
        platform: DevicePlatform,
    ) -> Result<Self, ApiError> {
        Self::build(
            session.http(),
            session.store.clone(),
            name,
            platform,
            Some(session),
        )
    }

    fn build(
        http: Arc<HttpClient>,
        secure_store: Arc<dyn SecureStore>,
        device_name: String,
        device_platform: DevicePlatform,
        session: Option<Arc<AuthSession>>,
    ) -> Result<Self, ApiError> {
        if device_name.is_empty() {
            return Err(ApiError::InvalidClientIdentity {
                what: "deviceName must be 1 to 100 characters, got an empty string".to_string(),
            });
        }
        Ok(Self {
            epoch: AtomicU64::new(0),
            session,
            http,
            store: secure_store,
            device_name: truncate_chars(&device_name, DEVICE_NAME_MAX_CHARS),
            device_platform,
            pending: Mutex::new(None),
            accepts_provider_auth: AtomicBool::new(false),
            provider_auth: Mutex::new(None),
        })
    }

    fn private_session(&self) -> Option<&AuthSession> {
        self.session
            .as_deref()
            .filter(|s| s.private_server().is_some())
    }
}

#[uniffi::export(async_runtime = "tokio")]
impl DeviceLink {
    /// Validate the invitation locally before deriving keys or sending the scan.
    pub async fn scan(&self, qr_payload: String) -> Result<LinkingScan, LinkingError> {
        {
            let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            // A session whose window closed can never complete (§3.4), so a
            // new code replaces it. Refusing here stranded a phone whose poll
            // stopped before the window closed: nothing else ever cleared it,
            // and every later code was refused without reaching the server.
            if pending.as_ref().is_some_and(|p| {
                linking::assert_not_expired(p.expires_at_s, now_epoch_s()).is_err()
            }) {
                *pending = None;
            }
            if pending.is_some() {
                return Err(LinkingError::AlreadyScanned);
            }
        }

        // A block an earlier link left behind is not this link's.
        self.take_provider_auth();
        let epoch = self.epoch.load(Ordering::Acquire);
        let (invitation, http, auth) = if let Some(session) = self.private_session() {
            let (owner, token) = session.private_link_grant()?;
            let invitation = linking::qr::parse_private(
                &qr_payload,
                session.private_server().unwrap(),
                &owner,
                now_epoch_s(),
            )?;
            (invitation, self.http.clone(), Auth::Bearer(token))
        } else {
            let invitation = linking::parse_invitation(&qr_payload)?;
            let (http, auth) = self.scan_auth()?;
            (invitation, http, auth)
        };
        linking::assert_not_expired(invitation.expires_at_s, now_epoch_s())?;

        let secret = Zeroizing::new(linking::decode_linking_secret(
            &invitation.linking_secret_b64,
        )?);
        let initiator_public = BASE64_STANDARD
            .decode(&invitation.initiator_public_key_b64)
            .map_err(|_| LinkingError::InvalidBase64 {
                what: "ephemeralPublicKey".into(),
            })?;

        let (device_public, device_secret) = linking::ephemeral_keypair()?;
        let shared = linking::shared_secret(&device_secret, &initiator_public)?;
        let subkeys = linking::derive_subkeys(&shared)?;
        let sas_code = linking::sas_code_from_key(&subkeys.sas)?;
        let device_public_b64 = BASE64_STANDARD.encode(&device_public);

        let proof = linking_proof_message(&invitation.session_id, &device_public_b64)?;
        let confirm = scan_confirm_message(
            &invitation.session_id,
            &invitation.initiator_public_key_b64,
            &device_public_b64,
        )?;

        let request = ScanRequest {
            session_id: invitation.session_id.clone(),
            new_device_public_key: device_public_b64,
            new_device_confirm: BASE64_STANDARD.encode(confirm_mac(&proof, &subkeys.mac)?),
            // §3.3: echoed byte-exact. The server stores
            // `hex(SHA-256(utf8(string)))` and re-hashes what it is sent.
            linking_secret: invitation.linking_secret_b64.clone(),
            scan_confirm: BASE64_STANDARD.encode(scan_mac(&confirm, &secret)?),
            scan_proof: BASE64_STANDARD.encode(scan_mac(&proof, &secret)?),
            device_name: self.device_name.clone(),
            device_platform: self.device_platform,
        };
        routes::scan(&http, auth, &request, self.private_session().is_some()).await?;

        let scanned = LinkingScan {
            session_id: invitation.session_id.clone(),
            sas_code,
            expires_at: invitation.expires_at_s as i64,
        };
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        if self.epoch.load(Ordering::Acquire) != epoch {
            return Err(LinkingError::NotScanned);
        }
        *pending = Some(Pending {
            session_id: invitation.session_id,
            expires_at_s: invitation.expires_at_s,
            subkeys,
            polls: VecDeque::new(),
        });
        Ok(scanned)
    }

    /// One poll. Only adopt verified keys, and discard the session on a permanent refusal.
    pub async fn poll_once(&self) -> Result<LinkingPoll, LinkingError> {
        Ok(match self.poll_transfer().await? {
            None => LinkingPoll::AwaitingApproval,
            Some(rows) => LinkingPoll::Linked {
                vaults: rows.into_iter().map(|row| row.summary).collect(),
            },
        })
    }

    /// Abandons a pending link, zeroing the shared secret's three subkeys.
    ///
    /// Blocking, and safe to call with nothing pending: a user who backs out of
    /// the screen is not an error.
    pub fn cancel(&self) {
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        self.epoch.fetch_add(1, Ordering::Release);
        *pending = None;
    }

    /// Whether a scanned session is still pending. Blocking.
    pub fn is_pending(&self) -> bool {
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_some()
    }
}

impl DeviceLink {
    /// [`Self::poll_once`] with §3.10's rows whole, their item count and creation time included,
    /// for the desktop's vault picker: `None` until the approval. Rust-only, so the FFI record
    /// stays as iOS reads it.
    pub async fn poll_transfer(&self) -> Result<Option<Vec<TransferredVault>>, LinkingError> {
        let (session_id, subkeys) = {
            let mut guard = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            let pending = guard.as_mut().ok_or(LinkingError::NotScanned)?;
            if linking::assert_not_expired(pending.expires_at_s, now_epoch_s()).is_err() {
                // The window is gone and no poll will ever complete. Dropping
                // the pending session here zeroes all three subkeys.
                *guard = None;
                return Err(LinkingError::SessionExpired);
            }
            pending.charge_poll(Instant::now())?;
            (pending.session_id.clone(), pending.subkey_copy())
        };

        let auth = match self.private_session() {
            Some(session) => match session.private_link_grant() {
                Ok((_, token)) => Auth::Bearer(token),
                Err(error) => {
                    self.cancel();
                    return Err(error);
                }
            },
            None => Auth::None,
        };
        let outcome = match routes::complete(&self.http, &session_id, auth).await {
            Ok(outcome) => outcome,
            Err(error) => {
                if is_terminal(&error)
                    || self.private_session().is_some()
                        && matches!(
                            error,
                            LinkingError::Api {
                                source: ApiError::Transport { .. }
                            }
                        )
                {
                    self.retire(&session_id);
                }
                return Err(error);
            }
        };

        let CompleteOutcome::Approved(link) = outcome else {
            return Ok(None);
        };

        // Everything below fails the link rather than half-completing it, so
        // the session is cleared on the way out either way.
        let verifier = if let Some(session) = self.private_session() {
            let (_, token) = session.private_link_grant()?;
            match crate::protocol::account::recovery_info(&self.http, &token).await {
                Ok(material) => Some(material.key_verifier),
                Err(error) => {
                    self.retire(&session_id);
                    return Err(error.into());
                }
            }
        } else {
            None
        };
        let mut guard = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        if !guard.as_ref().is_some_and(|p| p.session_id == session_id) {
            return Err(LinkingError::NotScanned);
        }
        *guard = None;
        self.adopt(&session_id, &link, &subkeys, verifier.as_deref())
            .map(Some)
    }

    fn retire(&self, session_id: &str) {
        let mut guard = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        guard.take_if(|p| p.session_id == session_id);
    }

    /// Opens §3.10's provider-auth block on the next approval. Rust-only: the desktop shell uses
    /// the Google tokens, and no token crosses the FFI.
    pub fn accept_provider_auth(&self) {
        self.accepts_provider_auth.store(true, Ordering::Relaxed);
    }

    /// The provider-auth block the last approval carried: its plaintext, or why it was dropped.
    /// `None` when there was none or the shell never accepted it. Rust-only.
    pub fn take_provider_auth(&self) -> Option<ProviderAuthOutcome> {
        self.provider_auth
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
    }

    /// Which client and credential name this device's account on `scan`.
    fn scan_auth(&self) -> Result<(Arc<HttpClient>, Auth), LinkingError> {
        let Some(session) = &self.session else {
            return Ok((self.http.clone(), Auth::None));
        };
        if session.state() != AuthState::SetupPending {
            return Ok((session.http(), Auth::Session));
        }
        // A setup token that is expired (chapter 02 §2.10's margin included)
        // or unreadable would turn a scan that links into a `401`. The scan
        // goes unnamed instead, as before #6319, and the registration after
        // the link meets the same token and reports it as `SetupExpired` or
        // `MalformedToken`, which the shell already renews or re-signs-in on.
        let live = |token: &str| {
            TokenClaims::parse(token).is_ok_and(|claims| !claims.is_expired(now_epoch_s()))
        };
        match session.tokens.setup_token() {
            Ok(Some(token)) if live(&token) => Ok((self.http.clone(), Auth::Bearer(token))),
            Ok(_) => Ok((self.http.clone(), Auth::None)),
            Err(AuthError::SecureStore { source }) => Err(source.into()),
            Err(_) => Ok((self.http.clone(), Auth::None)),
        }
    }

    /// §3.9 and §3.10, in the one order that never touches unverified material.
    fn adopt(
        &self,
        session_id: &str,
        link: &routes::ApprovedLink,
        subkeys: &LinkingSubkeys,
        verifier: Option<&str>,
    ) -> Result<Vec<TransferredVault>, LinkingError> {
        let master_key = linking::receive_master_key(
            session_id,
            &link.master_key,
            &link.key_confirm_b64,
            subkeys,
        )?;

        // §3.10: vault transfer is **hard-fail**; provider auth is soft. A shell
        // that cannot use the tokens (iOS) never opens the block, which that
        // section permits — the refresh tokens transited the server as
        // ciphertext either way, so the only effect is that Google Calendar is
        // not pre-connected. A block that fails to open never fails the link.
        let vaults = match &link.vault_transfer {
            Some(block) => linking::open_vault_transfer(session_id, block, subkeys)?,
            None => Vec::new(),
        };
        if let Some(expected) = verifier {
            let actual = crate::crypto::keys::account_key_verifier(&master_key)?;
            if !crate::crypto::keys::account_key_verifier_matches(&actual, expected)
                || link.provider_auth.is_some()
            {
                return Err(LinkingError::ConfirmMacInvalid);
            }
        } else if self.accepts_provider_auth.load(Ordering::Relaxed)
            && let Some(block) = &link.provider_auth
        {
            *self.provider_auth.lock().unwrap_or_else(|e| e.into_inner()) =
                Some(open_provider_auth(session_id, block, subkeys));
        }

        // The last step, and the only one that leaves a trace: a key stored
        // before the transfer was checked would survive a link that failed.
        self.store
            .set(SecureStoreKey::MasterKey, master_key.to_vec())?;
        Ok(vaults)
    }
}

/// §3.12, read as "what must the client do": a 429 waits and a transport
/// failure is the next poll's problem, and everything else is over.
fn is_terminal(error: &LinkingError) -> bool {
    !matches!(
        error,
        LinkingError::Api {
            source: ApiError::RateLimited { .. } | ApiError::Transport { .. }
        }
    )
}

fn now_epoch_s() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pending() -> Pending {
        Pending {
            session_id: "s".into(),
            expires_at_s: 0,
            subkeys: LinkingSubkeys {
                encryption: Zeroizing::new(vec![0u8; 32]),
                mac: Zeroizing::new(vec![0u8; 32]),
                sas: Zeroizing::new(vec![0u8; 32]),
            },
            polls: VecDeque::new(),
        }
    }

    /// §3.4's budget, at its edge: the thirtieth request is inside it and the
    /// thirty-first is not.
    #[test]
    fn the_thirty_first_poll_in_a_window_is_refused() {
        let mut pending = pending();
        let now = Instant::now();
        for _ in 0..POLL_BUDGET_REQUESTS {
            pending.charge_poll(now).expect("inside the budget");
        }
        assert!(matches!(
            pending.charge_poll(now),
            Err(LinkingError::PollBudgetExhausted { retry_in_ms })
                if retry_in_ms == POLL_BUDGET_WINDOW_MS
        ));
    }

    /// The window slides; it does not latch. A session that spent its budget
    /// must be pollable again a minute later, because §3.4's 300 s window
    /// outlives five of these.
    #[test]
    fn the_budget_window_slides() {
        let mut pending = pending();
        let start = Instant::now();
        for _ in 0..POLL_BUDGET_REQUESTS {
            pending.charge_poll(start).expect("inside the budget");
        }
        let later = start + std::time::Duration::from_millis(POLL_BUDGET_WINDOW_MS);
        assert_eq!(pending.charge_poll(later), Ok(()));
    }

    /// A rate limit and a dropped connection are the only two answers worth
    /// polling through; §3.12's permanent refusals are not.
    #[test]
    fn only_a_rate_limit_or_a_transport_failure_keeps_the_session() {
        use crate::api::errors::TransportError;
        assert!(!is_terminal(&LinkingError::Api {
            source: ApiError::RateLimited {
                retry_after_s: Some(2),
                message: String::new()
            }
        }));
        assert!(!is_terminal(&LinkingError::Api {
            source: ApiError::Transport {
                source: TransportError::Offline
            }
        }));
        // §3.11.3, and §3.12's 404 and 410.
        assert!(is_terminal(&LinkingError::Api {
            source: ApiError::Status {
                status: 403,
                code: Some("LINKING_IP_MISMATCH".into()),
                message: String::new()
            }
        }));
        assert!(is_terminal(&LinkingError::ConfirmMacInvalid));
    }
}
