//! The email-code half of sign-in that needs more than the state: the server's
//! answer, which says whether the account is set up and whether it still lists
//! this device's key (Electron: `ipc/auth-device-handlers.ts:316-339`).

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;

use crate::api::errors::{ApiError, AuthError, SecureStoreError};
use crate::protocol::auth::{AuthRoutes, VerifyOtpRequest, VerifyOtpResponse, random_nonce};
use crate::seams::secure_store::SecureStoreKey;

use super::{AuthEvent, AuthSession, AuthState, PendingSignIn, state_name};

impl AuthSession {
    /// [`Self::request_email_code`] with the code's lifetime in seconds
    /// (`expiresIn`), which the shell's countdown shows. Rust-only.
    pub async fn request_email_code_answer(
        &self,
        email: String,
    ) -> Result<(AuthState, Option<u64>), AuthError> {
        let nonce = random_nonce();
        let next = {
            let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            let next = self.apply(
                AuthEvent::OtpRequested {
                    email: email.clone(),
                },
                "request an email code",
            )?;
            pending.email = Some(email.clone());
            pending.session_nonce = Some(nonce.clone());
            next
        };
        let answer = AuthRoutes::request_otp(&self.http, &email).await;
        let _pending = self.email_attempt(Some(&nonce))?;
        match answer {
            Ok(answer) => Ok((next, answer.expires_in)),
            Err(error) => {
                self.apply(AuthEvent::SignInFailed, "fail a sign-in")?;
                Err(error.into())
            }
        }
    }

    /// [`Self::resend_email_code`] with the new code's lifetime in seconds,
    /// `None` when the server does not say. Rust-only.
    pub async fn resend_email_code_answer(&self) -> Result<Option<u64>, AuthError> {
        let email = self.awaiting_email("resend an email code")?;
        Ok(AuthRoutes::resend_otp(&self.http, &email).await?)
    }

    /// [`Self::verify_email_code`] with the server's answer: `needsSetup`,
    /// `knownDevice` and `isNewUser` decide which screen follows. Rust-only;
    /// the setup token in the answer is already stored and is never returned
    /// to a shell.
    ///
    /// Commits `devicePublicKey`, which is what makes `SetupExpired`
    /// recoverable: without it the grant is a single non-renewable five
    /// minutes (chapter 02 §2.5), and a user hunting for a 24-word phrase
    /// routinely outlasts that.
    pub async fn verify_email_code_answer(
        &self,
        code: String,
    ) -> Result<(AuthState, VerifyOtpResponse), AuthError> {
        let (email, session_nonce) = {
            let pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            (
                self.awaiting_email("verify an email code")?,
                pending.session_nonce.clone(),
            )
        };

        let secret = self.signing_secret_key()?;
        let public = Self::signing_public_key(&secret)?;
        let request = VerifyOtpRequest {
            email,
            code,
            session_nonce,
            device_public_key: Some(BASE64_STANDARD.encode(public)),
        };

        let answer = AuthRoutes::verify_otp(&self.http, &request).await;
        let _pending = self.email_attempt(request.session_nonce.as_deref())?;
        let mut response = match answer {
            Ok(response) => response,
            // A wrong, expired or spent code (`401 AUTH_*_OTP`), or a 429 that
            // judged nothing (#2940), leaves the attempt waiting for a code: a
            // resend and then the right code finish it, as on Electron's code
            // screen. Taking the failure edge here stranded a correct code,
            // which the server spends before `SetupTokenIssued` is refused.
            Err(
                error @ (ApiError::Unauthorized { .. }
                | ApiError::RateLimited { .. }
                | ApiError::Status {
                    status: 400..=499, ..
                }),
            ) => return Err(error.into()),
            Err(error) => {
                self.apply(AuthEvent::SignInFailed, "fail a sign-in")?;
                return Err(error.into());
            }
        };

        let state = self.accept_setup_token(response.setup_token.take().as_deref())?;
        Ok((state, response))
    }

    fn email_attempt(
        &self,
        nonce: Option<&str>,
    ) -> Result<std::sync::MutexGuard<'_, PendingSignIn>, AuthError> {
        let pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        if pending.session_nonce.as_deref() != nonce
            || !matches!(self.state_now(), AuthState::AwaitingOtp { .. })
        {
            return Err(AuthError::InvalidState {
                action: "accept an email answer for an attempt that ended".into(),
                state: state_name(&self.state_now()),
            });
        }
        Ok(pending)
    }

    /// The address of the attempt waiting for its code; any other state is
    /// `InvalidState` with no request, so a code is never sent or spent for an
    /// attempt that already ended.
    fn awaiting_email(&self, action: &str) -> Result<String, AuthError> {
        match self.state_now() {
            AuthState::AwaitingOtp { email } => Ok(email),
            state => Err(AuthError::InvalidState {
                action: action.to_string(),
                state: state_name(&state),
            }),
        }
    }
}

#[uniffi::export]
impl AuthSession {
    /// Drops a first-device setup that has a setup token and no device yet
    /// (`SetupPending` or `SetupExpired`), so the user can sign in again
    /// without a restart. Only the setup token goes: the device key and any
    /// master key stay. It walks the drawn edges, `SetupTokenExpired` then
    /// `SetupNotRenewable`, rather than adding one.
    pub fn abandon_setup(&self) -> Result<AuthState, AuthError> {
        let _operation = self.private_enrollment_guard()?;
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        self.abandon_pending_setup(&mut pending)
    }

    /// The code screen stays open through setup. Back discards the email attempt, not
    /// the device keys or a provider's setup. A failed attempt may already have ended.
    pub fn abandon_email_sign_in(&self) -> Result<AuthState, AuthError> {
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        match self.state_now() {
            AuthState::AwaitingOtp { .. } => {
                *pending = PendingSignIn::default();
                self.apply(AuthEvent::SignInFailed, "abandon an email sign-in")
            }
            AuthState::SetupPending | AuthState::SetupExpired if pending.email.is_some() => {
                self.abandon_pending_setup(&mut pending)
            }
            state @ (AuthState::SignedOut | AuthState::SessionExpired) => Ok(state),
            state => Err(AuthError::InvalidState {
                action: "abandon an email sign-in".to_string(),
                state: state_name(&state),
            }),
        }
    }
}

impl AuthSession {
    fn abandon_pending_setup(&self, pending: &mut PendingSignIn) -> Result<AuthState, AuthError> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let expired = match *state {
            AuthState::SetupPending => super::transition(&state, &AuthEvent::SetupTokenExpired),
            AuthState::SetupExpired => Some(AuthState::SetupExpired),
            _ => None,
        };
        let Some(next) =
            expired.and_then(|expired| self.next_state(&expired, &AuthEvent::SetupNotRenewable))
        else {
            return Err(AuthError::InvalidState {
                action: "abandon a setup".to_string(),
                state: state_name(&state),
            });
        };
        self.store.delete(SecureStoreKey::SetupToken)?;
        *pending = PendingSignIn::default();
        *state = next.clone();
        Ok(next)
    }

    /// The edge is checked before anything is cleared. An attempt still waiting
    /// for its code or provider answer ends on its own failure edge, as
    /// [`Self::abandon_provider_sign_in`] ends it. Any other state with no
    /// `SignedOutByUser` edge (`SetupPending`, `SetupExpired`, `Refreshing`,
    /// `SignedOut`) is `InvalidState` and leaves the store, the attempt and the
    /// state as they were. Pending, then state, the order of every edge out of
    /// an attempt, held through the clear so a provider answer lands before it
    /// or finds its attempt ended. A store that fails to clear still takes the
    /// edge and then returns its error: the user asked to be signed out, and a
    /// session left over half-deleted secrets would refuse the next sign-in.
    /// The caller reports what remains, and [`Self::restore`] does not bring it
    /// back.
    pub(super) fn clear_and_sign_out(&self) -> Result<AuthState, AuthError> {
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let event = match *state {
            AuthState::AwaitingOtp { .. } | AuthState::AwaitingProviderToken { .. } => {
                AuthEvent::SignInFailed
            }
            _ => AuthEvent::SignedOutByUser,
        };
        let Some(next) = super::transition(&state, &event) else {
            return Err(AuthError::InvalidState {
                action: "sign out".to_string(),
                state: state_name(&state),
            });
        };
        self.sign_out_marker.set();
        let cleared = self.tokens.clear();
        if cleared.is_ok() {
            self.sign_out_marker.store_cleared();
        } else {
            self.sign_out_marker.store_kept();
        }
        *pending = PendingSignIn::default();
        self.manifest_not_found.clear();
        *state = next.clone();
        cleared?;
        Ok(next)
    }

    /// A shell's sign-out from a state with no `SignedOutByUser` edge: clears
    /// the store with no edge, and [`Self::restore`] does not bring back what a
    /// refused delete left. Rust-only.
    pub fn clear_without_edge(&self) -> Result<(), AuthError> {
        self.sign_out_marker.set();
        if let Err(error) = self.tokens.clear() {
            self.sign_out_marker.store_kept();
            return Err(error);
        }
        self.sign_out_marker.store_cleared();
        Ok(())
    }

    /// The `integrity` sign-out (`session-teardown.ts:83-93`): the device key and the three
    /// tokens go, the master key stays (it is the one secret a sign-in cannot issue again), and
    /// no server call is made. Takes the sign-out edge where the state has one, else none, and
    /// latches the sign-out marker as [`Self::clear_and_sign_out`] does. Every entry is tried;
    /// the ones that stayed come back with their errors. The refresh latch resets at the next
    /// sign-in's `store_session`. Rust-only.
    pub fn sign_out_keeping_master_key(&self) -> Vec<(SecureStoreKey, SecureStoreError)> {
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let event = match *state {
            AuthState::AwaitingOtp { .. } | AuthState::AwaitingProviderToken { .. } => {
                AuthEvent::SignInFailed
            }
            _ => AuthEvent::SignedOutByUser,
        };
        self.sign_out_marker.set();
        let kept: Vec<_> = self.tokens.end_session(|| {
            [
                SecureStoreKey::AccessToken,
                SecureStoreKey::RefreshToken,
                SecureStoreKey::SetupToken,
                SecureStoreKey::DeviceSigningKey,
            ]
            .into_iter()
            .filter_map(|key| self.store.delete(key).err().map(|error| (key, error)))
            .collect()
        });
        if kept.is_empty() {
            self.sign_out_marker.store_cleared();
        } else {
            self.sign_out_marker.store_kept();
        }
        *pending = PendingSignIn::default();
        if let Some(next) = super::transition(&state, &event) {
            *state = next;
        }
        kept
    }
}
