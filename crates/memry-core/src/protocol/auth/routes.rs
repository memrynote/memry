//! The `/auth` routes of chapter 02 the sign-in and session flows call, beside
//! [`super::oauth`]'s provider routes. Kept out of `auth.rs` for its line
//! ceiling; the wire shapes and the token lifecycle stay there.

use serde::Deserialize;

use super::{
    DeviceRegisterRequest, DeviceRegisterResponse, RenewSetupTokenRequest, RenewSetupTokenResponse,
    RequestOtpRequest, RequestOtpResponse, VerifyOtpRequest, VerifyOtpResponse,
};
use crate::api::errors::ApiError;
use crate::protocol::http::{ApiRequest, Auth, HttpClient, RetryPolicy};

/// The `/auth` calls this feature makes, as plain functions over a client.
pub struct AuthRoutes;

impl AuthRoutes {
    /// **Never retried on 429.** The person at the keyboard is the retry: a
    /// rate-limited code request has to come back as "too many, wait this
    /// long" so they can decide, not sleep behind a spinner until the window
    /// closes.
    pub async fn request_otp(
        http: &HttpClient,
        email: &str,
    ) -> Result<RequestOtpResponse, ApiError> {
        http.send_json(
            ApiRequest::post("/auth/otp/request")
                .json(&RequestOtpRequest {
                    email: email.to_string(),
                })
                .retry(RetryPolicy::polled()),
        )
        .await
    }

    /// The new code's `expiresIn`, read leniently: an accepted resend never fails on its body.
    pub async fn resend_otp(http: &HttpClient, email: &str) -> Result<Option<u64>, ApiError> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Answer {
            expires_in: Option<u64>,
        }
        let response = http
            .send(
                ApiRequest::post("/auth/otp/resend").json(&RequestOtpRequest {
                    email: email.to_string(),
                }),
            )
            .await?;
        Ok(serde_json::from_slice::<Answer>(&response.body)
            .ok()
            .and_then(|answer| answer.expires_in))
    }

    pub async fn verify_otp(
        http: &HttpClient,
        request: &VerifyOtpRequest,
    ) -> Result<VerifyOtpResponse, ApiError> {
        http.send_json(ApiRequest::post("/auth/otp/verify").json(request))
            .await
    }

    /// `POST /auth/devices`, authorised by the **setup token**.
    pub async fn register_device(
        http: &HttpClient,
        setup_token: &str,
        request: &DeviceRegisterRequest,
    ) -> Result<DeviceRegisterResponse, ApiError> {
        http.send_json(
            ApiRequest::post("/auth/devices")
                .header("X-Memry-Reset-Aware", "1")
                .json(request)
                .auth(Auth::Bearer(setup_token.to_string())),
        )
        .await
    }

    /// `POST /auth/setup-token/renew`. **Not** a bearer operation: chapter 02
    /// §2.5 authorises it by proof of possession of the committed device key,
    /// so an intercepted setup token is worth the same five minutes it was
    /// worth before.
    pub async fn renew_setup_token(
        http: &HttpClient,
        request: &RenewSetupTokenRequest,
    ) -> Result<RenewSetupTokenResponse, ApiError> {
        http.send_json(ApiRequest::post("/auth/setup-token/renew").json(request))
            .await
    }

    pub async fn logout(http: &HttpClient) -> Result<(), ApiError> {
        http.send(ApiRequest::post("/auth/logout").auth(Auth::Session))
            .await
            .map(|_| ())
    }
}
