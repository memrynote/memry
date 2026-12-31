//! Device linking's **new-device half**: the phone scans the desktop's code
//! (chapter 03, spec-defect 114).
//!
//! The phone registers before linking. Its AuthSession authenticates the scan
//! and verifies the approved key before it reaches the keychain. Linking
//! replaces the recovery phrase, not sign-in.
//!
//! ## No key crosses the FFI
//!
//! The master key arrives sealed. Only a verified link reaches the
//! [`SecureStore`] seam under [`SecureStoreKey::MasterKey`]. It is never in a
//! return type. The **SAS is the deliberate exception** and is a `String`: six
//! decimal digits that exist to be read aloud (§3.6). It is not key material —
//! it is a 19.93-bit fingerprint of a shared secret that is itself discarded.

mod confirmation;

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use zeroize::Zeroizing;

use self::confirmation::confirm_link;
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

/// `deviceName`'s ceiling on `POST /auth/linking/scan`
/// (`apps/sync-server/src/routes/linking.ts:57`). **Not** `POST /auth/devices`'
/// 255 (chapter 02 §2.3): the two fields are different fields on different
/// routes, and only the registration one is sanitised server-side.
const DEVICE_NAME_MAX_CHARS: usize = 100;

/// The first `max` characters, cut on a character boundary so the result is
/// still UTF-8 and still counts as at most `max` to the server's `z.string()`,
/// which measures code points rather than bytes.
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

#[derive(Default)]
struct ScanState {
    generation: u64,
    pending: Option<Pending>,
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

/// The new device's side of chapter 03.
///
/// The shell owns the poll timer. Each poll makes one completion request.
/// On approval, a signed-in phone checks the account key and cancels any
/// pending reset before storing the key.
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
    scans: Mutex<ScanState>,
    /// Whether the shell can use §3.10's provider-auth block: only a desktop can, because the
    /// tokens are bound to its OAuth client. Off unless [`DeviceLink::accept_provider_auth`].
    accepts_provider_auth: AtomicBool,
    /// The opened block of the last link, or why it was refused, until
    /// [`DeviceLink::take_provider_auth`].
    provider_auth: Mutex<Option<ProviderAuthOutcome>>,
}

/// §3.10's provider-auth block as the link left it: the plaintext, or why it was dropped.
pub type ProviderAuthOutcome = Result<Zeroizing<Vec<u8>>, ProviderAuthRefused>;

#[uniffi::export(async_runtime = "tokio")]
impl DeviceLink {
    /// Builds the linking client over the shell's seams.
    ///
    /// The `HttpClient` carries **no token provider**, deliberately: both
    /// routes are unauthenticated (§3.1) and the phone has no session to
    /// refresh. A client with one would spend a refresh on every poll of a
    /// device whose whole problem is that it is not yet a device.
    ///
    /// **`device_platform` is chapter 02 §2.12's registration enumeration and
    /// `client_platform` is `CLIENT_PLATFORMS`, and they are two parameters on
    /// purpose** (spec-defect 140). On a phone both read `ios`, which is
    /// exactly why reusing one for the other would never be caught here: a
    /// desktop built on this same core registers as `macos`, identifies itself
    /// as `desktop`, and sends `macos` on `scan`
    /// (`apps/desktop/src/main/sync/linking-service.ts:276`) — a value
    /// `CLIENT_PLATFORMS` does not contain. The server's own field is a free
    /// `z.string().min(1).max(50)`, so nothing on the wire would reject the
    /// mistake either; taking the typed enum is what refuses it.
    ///
    /// **An empty `device_name` is refused rather than sent.** The route's
    /// `min(1)` would answer a bare `400 VALIDATION_ERROR` — the one sentence
    /// that cost six rounds to read — and a shell that cannot name its device
    /// has a bug worth surfacing where it happened. A name longer than the
    /// route's 100 characters is **truncated on a character boundary**, not
    /// refused: it is a label a human reads, never an identifier, and refusing
    /// to link a computer with a long hostname would be the worse failure.
    ///
    /// **`session` is the new device's sign-in, when it has one** (#6319).
    /// `scan` then names its account: a registered phone sends its access
    /// token through the session's own client, never a second token manager,
    /// and a desktop that registers only after linking (`SetupPending`) sends
    /// its setup token. A code shown by another account is refused with
    /// `403 LINKING_ACCOUNT_MISMATCH` instead of linking this device to a key
    /// its account cannot use. `complete` stays unauthenticated.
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
        let identity = ClientIdentity::new(&client_platform, &app_version)?;
        if device_name.is_empty() {
            return Err(ApiError::InvalidClientIdentity {
                what: "deviceName must be 1 to 100 characters, got an empty string".to_string(),
            });
        }
        let http = Arc::new(HttpClient::new(transport, &base_url, identity));
        Ok(Self {
            session,
            http,
            store: secure_store,
            device_name: truncate_chars(&device_name, DEVICE_NAME_MAX_CHARS),
            device_platform,
            scans: Mutex::default(),
            accepts_provider_auth: AtomicBool::new(false),
            provider_auth: Mutex::new(None),
        })
    }

    /// Scans the desktop's QR payload and posts `POST /auth/linking/scan`.
    ///
    /// The order is §3.8's and it is load-bearing: parse and **refuse an
    /// expired session before doing any crypto**, because an X25519 agreement
    /// against a dead session spends a phone's battery to produce a code the
    /// user would then compare for nothing.
    ///
    /// One request. §3.7's three tags all ride in that one body — `scanProof`
    /// and `scanConfirm` on the scan channel under the decoded `linkingSecret`,
    /// and `newDeviceConfirm` on the confirm channel under `memrymac` — and
    /// `scanProof` and `newDeviceConfirm` cover **identical** CBOR bytes.
    pub async fn scan(&self, qr_payload: String) -> Result<LinkingScan, LinkingError> {
        let generation = {
            let mut scans = self.scans.lock().unwrap_or_else(|e| e.into_inner());
            let pending = &mut scans.pending;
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
            scans.generation += 1;
            scans.generation
        };

        // A block an earlier link left behind is not this link's.
        self.take_provider_auth();
        let invitation = linking::parse_invitation(&qr_payload)?;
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
            // Required by the route and by nothing the core can derive
            // (spec-defect 140). They reach the approving desktop as the label
            // a human approves, and they are held rather than passed in per
            // scan because a device does not change its name mid-link.
            device_name: self.device_name.clone(),
            device_platform: self.device_platform,
        };
        let (http, auth) = self.scan_auth()?;
        routes::scan(&http, auth, &request).await?;

        let scanned = LinkingScan {
            session_id: invitation.session_id.clone(),
            sas_code,
            expires_at: invitation.expires_at_s as i64,
        };
        let mut scans = self.scans.lock().unwrap_or_else(|e| e.into_inner());
        if scans.generation != generation {
            return Err(LinkingError::NotScanned);
        }
        scans.pending = Some(Pending {
            session_id: invitation.session_id,
            expires_at_s: invitation.expires_at_s,
            subkeys,
            polls: VecDeque::new(),
        });
        Ok(scanned)
    }

    /// Poll once. Only an approved link needs the account checks.
    ///
    /// Three things happen before a request is sent, in this order: there must
    /// be a pending session, §3.4's window must still be open against the
    /// server's own `expiresAt`, and §3.4's 30-per-60-s budget must have room.
    /// Each refusal is its own variant and costs no request.
    ///
    /// On approval, §3.9's ordering is enforced structurally rather than
    /// remembered: `keyConfirm` is verified **before** the master key is
    /// decrypted, and §3.10's vault transfer is verified and decrypted before
    /// anything is stored. A failure of either wipes the subkeys and clears the
    /// session, so the next poll says [`LinkingError::NotScanned`] rather than
    /// retrying against a secret that did not agree.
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
        let mut scans = self.scans.lock().unwrap_or_else(|e| e.into_inner());
        scans.generation += 1;
        scans.pending = None;
    }

    /// Whether a scanned session is still pending. Blocking.
    pub fn is_pending(&self) -> bool {
        self.scans
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pending
            .is_some()
    }
}

impl DeviceLink {
    /// [`Self::poll_once`] with §3.10's rows whole, their item count and creation time included,
    /// for the desktop's vault picker: `None` until the approval. Rust-only, so the FFI record
    /// stays as iOS reads it.
    pub async fn poll_transfer(&self) -> Result<Option<Vec<TransferredVault>>, LinkingError> {
        let (session_id, subkeys) = {
            let mut guard = self.scans.lock().unwrap_or_else(|e| e.into_inner());
            let pending = guard.pending.as_mut().ok_or(LinkingError::NotScanned)?;
            if linking::assert_not_expired(pending.expires_at_s, now_epoch_s()).is_err() {
                // The window is gone and no poll will ever complete. Dropping
                // the pending session here zeroes all three subkeys.
                guard.pending = None;
                return Err(LinkingError::SessionExpired);
            }
            pending.charge_poll(Instant::now())?;
            (pending.session_id.clone(), pending.subkey_copy())
        };

        let outcome = match routes::complete(&self.http, &session_id).await {
            Ok(outcome) => outcome,
            Err(error) => {
                if is_terminal(&error) {
                    // §3.11.3: on `LINKING_IP_MISMATCH` a client MUST zero the
                    // linking subkeys and MUST NOT retry. The same holds for
                    // every other permanent refusal — §3.12's 403, 404 and 410
                    // all mean this session is over — and only a rate limit or
                    // a transport failure is worth polling through. Describing
                    // a permanent refusal as transient is what burns the rest
                    // of a 300 s window on a session the server has forgotten.
                    self.scans
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .pending
                        .take_if(|p| p.session_id == session_id);
                }
                return Err(error);
            }
        };

        let CompleteOutcome::Approved(link) = outcome else {
            return Ok(None);
        };

        // Everything below fails the link rather than half-completing it, so
        // the session is cleared on the way out either way.
        let result = self.open_approval(&session_id, &link, &subkeys).await;
        let mut scans = self.scans.lock().unwrap_or_else(|e| e.into_inner());
        let pending = &mut scans.pending;
        if pending.as_ref().is_none_or(|p| p.session_id != session_id) {
            return Err(LinkingError::NotScanned);
        }
        *pending = None;
        let (key, vaults) = result?;
        self.store.set(SecureStoreKey::MasterKey, key.to_vec())?;
        Ok(Some(vaults))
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
    async fn open_approval(
        &self,
        session_id: &str,
        link: &routes::ApprovedLink,
        subkeys: &LinkingSubkeys,
    ) -> Result<(Zeroizing<Vec<u8>>, Vec<TransferredVault>), LinkingError> {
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
        if self.accepts_provider_auth.load(Ordering::Relaxed)
            && let Some(block) = &link.provider_auth
        {
            *self.provider_auth.lock().unwrap_or_else(|e| e.into_inner()) =
                Some(open_provider_auth(session_id, block, subkeys));
        }

        // Desktop uses an in-memory store and verifies the key in finalize_link.
        if matches!(
            self.device_platform,
            DevicePlatform::Ios | DevicePlatform::Android
        ) && let Some(session) = &self.session
        {
            confirm_link(self, session_id, session, &master_key).await?;
        }
        Ok((master_key, vaults))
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
