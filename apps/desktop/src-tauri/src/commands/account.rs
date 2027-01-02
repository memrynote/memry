//! Email sign-in, first-device setup, the recovery phrase and the account summary
//! (`electron-final:src/main/ipc/auth-device-handlers.ts`, `auth-oauth-handlers.ts`). Each command
//! calls one `AccountService` method; the renderer wraps the answers into Electron's
//! `{ success, error, errorCode }` envelopes (`services/auth-service.ts`).

use std::sync::Arc;

use memry_desktop::account::otp_clipboard::OtpClipboardWatch;
use memry_desktop::account::{
    AccountError, AccountService, CloudResetStatus, EncryptionState, OAuthEvent,
};
use memry_desktop::i18n::{self, Args};
use memry_desktop::locale::LocaleService;
use memry_desktop::seams::transport::NoRedirectTransport;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_clipboard_manager::ClipboardExt;

use super::error::{CommandError, ErrorKind, log_failure};
use crate::events::{
    AuthOauthCallbackEvent, AuthOauthErrorEvent, AuthOtpDetectedEvent, AuthSessionRefreshedEvent,
    SyncLinkingFinalizedEvent, broadcast,
};
use crate::shell::account_sync::{after_sign_in, attach_if_signed_in};
use crate::shell::external::open_url_confirmed;

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AuthOtpSent {
    /// Seconds the code lives, when the server says.
    pub expires_in: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AuthOtpVerified {
    pub is_new_user: bool,
    pub needs_setup: bool,
    pub needs_recovery_input: bool,
    /// Set when the device signed back in as a known device, or registered without encryption
    /// setup (free account or paid account awaiting recovery key setup).
    pub device_id: Option<String>,
    /// Whether the account currently holds an active paid entitlement; `None` from older servers.
    pub is_paid: Option<bool>,
    pub encryption_state: EncryptionState,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AuthRefreshResult {
    pub success: bool,
    /// True only when the server refused the session and a new sign-in is needed.
    pub session_ended: bool,
}

#[derive(Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AuthOAuthStarted {
    pub state: String,
    /// Shown for copying when the browser did not open.
    pub authorization_url: String,
    pub browser_opened: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AuthOAuthRetried {
    pub browser_opened: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AuthFirstDevice {
    pub needs_recovery_setup: bool,
    pub needs_recovery_input: bool,
    /// Set when this device is registered (free, paid awaiting setup, or known device).
    pub device_id: Option<String>,
    /// Whether the account currently holds an active paid entitlement; `None` from older servers.
    pub is_paid: Option<bool>,
    pub encryption_state: EncryptionState,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountDevice {
    pub device_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct EncryptionSetupPhrase {
    pub phrase: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountInfoView {
    pub signed_in: bool,
    pub email: Option<String>,
    pub device_id: Option<String>,
    pub needs_recovery_confirmation: bool,
    pub encryption_state: EncryptionState,
    pub plan: Option<String>,
}

fn account(app: &AppHandle<Wry>) -> Arc<AccountService> {
    app.state::<Arc<AccountService>>().inner().clone()
}

/// The core mapping, with Electron's translated sentence for the failures the user acts on
/// (`errors:auth.*`), and the command's own sentence for the rest of the Google sign-in
/// (`auth-oauth-handlers.ts:205,217,274`). The message never carries the phrase:
/// `InvalidPhrase` drops the word.
fn map_error(app: &AppHandle<Wry>, command: &str, error: &AccountError) -> CommandError {
    let mut mapped = CommandError::from_core(error);
    let key = match error {
        AccountError::SetupSessionExpired => Some("errors:auth.setupSessionExpired"),
        AccountError::PhraseMismatch => Some("errors:auth.recoveryPhraseMismatch"),
        AccountError::InvalidPhrase => Some("errors:auth.invalidRecoveryPhraseFormat"),
        AccountError::OAuthExpired => Some("errors:auth.oauthExpired"),
        AccountError::OAuthInvalidResponse => Some("errors:auth.oauthInvalidResponse"),
        _ => match command {
            "auth_init_oauth" => Some("errors:auth.initiateOAuthFailed"),
            "auth_retry_oauth" => Some("errors:auth.retryOAuthFailed"),
            "sync_setup_first_device" => Some("errors:auth.setupFirstDeviceOAuthFailed"),
            _ => None,
        },
    };
    if let Some(key) = key {
        mapped.message = translated(app, key);
    }
    log_failure(command, &mapped);
    mapped
}

/// Electron reads the clipboard from the code request until the code is verified
/// (`auth-device-handlers.ts:254-262`). Off the main thread: the watch runs on the async runtime.
fn watch_clipboard(app: &AppHandle<Wry>) {
    let reader = app.clone();
    let emitter = app.clone();
    app.state::<OtpClipboardWatch>().start(
        move || reader.clipboard().read_text().ok(),
        move |code| broadcast(&emitter, AuthOtpDetectedEvent { code }),
    );
}

fn translated(app: &AppHandle<Wry>, key: &str) -> String {
    i18n::t(app.state::<Arc<LocaleService>>().get(), key, &Args::new())
}

/// Electron's `openOAuthBrowser`: the platform error may carry the URL and its state, so only
/// the fact is logged.
fn open_browser(app: &AppHandle<Wry>, url: &str) -> bool {
    let opened = open_url_confirmed(app, url).is_ok();
    if !opened {
        tracing::warn!(scope = "Account", "could not open the sign-in browser");
    }
    opened
}

fn seconds(expires_in: Option<u64>) -> AuthOtpSent {
    AuthOtpSent {
        expires_in: expires_in.map(|s| u32::try_from(s).unwrap_or(u32::MAX)),
    }
}

/// `sync:auth-request-otp`.
#[tauri::command]
#[specta::specta]
pub async fn auth_request_otp(
    app: AppHandle<Wry>,
    email: String,
) -> Result<AuthOtpSent, CommandError> {
    watch_clipboard(&app);
    account(&app)
        .request_otp(email)
        .await
        .map(seconds)
        .map_err(|e| map_error(&app, "auth_request_otp", &e))
}

#[tauri::command]
#[specta::specta]
pub async fn auth_cancel_otp(app: AppHandle<Wry>) -> Result<(), CommandError> {
    account(&app)
        .cancel_otp()
        .map_err(|e| map_error(&app, "auth_cancel_otp", &e))?;
    app.state::<OtpClipboardWatch>().stop();
    Ok(())
}

/// `sync:auth-resend-otp`, to the address of the pending request.
#[tauri::command]
#[specta::specta]
pub async fn auth_resend_otp(app: AppHandle<Wry>) -> Result<AuthOtpSent, CommandError> {
    watch_clipboard(&app);
    account(&app)
        .resend_otp()
        .await
        .map(seconds)
        .map_err(|e| map_error(&app, "auth_resend_otp", &e))
}

/// `sync:auth-verify-otp`, then the known-device path.
#[tauri::command]
#[specta::specta]
pub async fn auth_verify_otp(
    app: AppHandle<Wry>,
    code: String,
) -> Result<AuthOtpVerified, CommandError> {
    let verified = account(&app)
        .verify_otp(code)
        .await
        .map_err(|e| map_error(&app, "auth_verify_otp", &e))?;
    app.state::<OtpClipboardWatch>().stop();
    if verified.device_id.is_some() {
        after_sign_in(app.clone());
    }
    Ok(AuthOtpVerified {
        is_new_user: verified.is_new_user,
        needs_setup: verified.needs_setup,
        needs_recovery_input: verified.needs_recovery_input,
        device_id: verified.device_id,
        is_paid: verified.is_paid,
        encryption_state: verified.encryption_state,
    })
}

/// `sync:auth-refresh-token`.
#[tauri::command]
#[specta::specta]
pub async fn auth_refresh_token(app: AppHandle<Wry>) -> Result<AuthRefreshResult, CommandError> {
    let outcome = account(&app).refresh().await;
    if outcome.success {
        broadcast(&app, AuthSessionRefreshedEvent {});
    }
    Ok(AuthRefreshResult {
        success: outcome.success,
        session_ended: outcome.session_ended,
    })
}

/// Step 1 of delayed paid-time encryption setup: generates a 24-word recovery phrase in memory
/// only without touching the keychain or server.
#[tauri::command]
#[specta::specta]
pub async fn sync_begin_encryption_setup(
    app: AppHandle<Wry>,
) -> Result<EncryptionSetupPhrase, CommandError> {
    account(&app)
        .begin_encryption_setup()
        .map(|phrase| EncryptionSetupPhrase { phrase })
        .map_err(|e| map_error(&app, "sync_begin_encryption_setup", &e))
}

/// Step 2 of delayed paid-time encryption setup: publishes the account key to the server first,
/// persists the master key locally on success, flips billing's key-setup gate to `Configured`,
/// and attaches sync.
#[tauri::command]
#[specta::specta]
pub async fn sync_complete_encryption_setup(
    app: AppHandle<Wry>,
) -> Result<AccountDevice, CommandError> {
    let device_id = account(&app)
        .complete_encryption_setup()
        .await
        .map_err(|e| map_error(&app, "sync_complete_encryption_setup", &e))?;
    after_sign_in(app);
    Ok(AccountDevice { device_id })
}

/// Cancels an in-progress delayed encryption setup and drops the unpersisted phrase from memory.
#[tauri::command]
#[specta::specta]
pub async fn sync_cancel_encryption_setup(app: AppHandle<Wry>) -> Result<(), CommandError> {
    account(&app).cancel_encryption_setup();
    Ok(())
}

/// `sync:setup-new-account`. The phrase waits for `sync_get_recovery_phrase`.
#[tauri::command]
#[specta::specta]
pub async fn sync_setup_new_account(app: AppHandle<Wry>) -> Result<AccountDevice, CommandError> {
    account(&app)
        .setup_new_account()
        .await
        .map(|device_id| AccountDevice { device_id })
        .map_err(|e| map_error(&app, "sync_setup_new_account", &e))
}

#[derive(Serialize, specta::Type)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ResetView {
    None,
    Scheduled { request_id: String, delete_at: i64 },
    Deleting,
    Completed,
    NeedsVault,
}

impl From<CloudResetStatus> for ResetView {
    fn from(status: CloudResetStatus) -> Self {
        match status {
            CloudResetStatus::None => Self::None,
            CloudResetStatus::Scheduled {
                request_id,
                delete_at,
            } => Self::Scheduled {
                request_id,
                delete_at,
            },
            CloudResetStatus::Deleting => Self::Deleting,
            CloudResetStatus::Completed => Self::Completed,
            CloudResetStatus::NeedsVault => Self::NeedsVault,
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn cloud_reset_status(app: AppHandle<Wry>) -> Result<ResetView, CommandError> {
    resolve_cloud_reset(app, None, "cloud_reset_status").await
}

#[tauri::command]
#[specta::specta]
pub async fn create_fresh_vault(app: AppHandle<Wry>) -> Result<String, CommandError> {
    let id = account(&app)
        .session()
        .create_fresh_vault()
        .await
        .map_err(|error| map_error(&app, "create_fresh_vault", &AccountError::Auth(error)))?;
    super::vault_account::refresh(&app, true).await;
    Ok(id)
}

#[tauri::command]
#[specta::specta]
pub async fn request_cloud_reset_code(app: AppHandle<Wry>) -> Result<String, CommandError> {
    account(&app)
        .session()
        .request_cloud_reset_code()
        .await
        .map(|challenge| challenge.challenge_id)
        .map_err(|error| map_error(&app, "request_cloud_reset_code", &AccountError::Auth(error)))
}

#[tauri::command]
#[specta::specta]
pub async fn schedule_cloud_reset(
    app: AppHandle<Wry>,
    challenge_id: String,
    code: String,
    confirmation: String,
) -> Result<ResetView, CommandError> {
    account(&app)
        .session()
        .schedule_cloud_reset(challenge_id, code, confirmation)
        .await
        .map(ResetView::from)
        .map_err(|error| map_error(&app, "schedule_cloud_reset", &AccountError::Auth(error)))
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_cloud_reset(
    app: AppHandle<Wry>,
    request_id: String,
) -> Result<ResetView, CommandError> {
    resolve_cloud_reset(app, Some(request_id), "cancel_cloud_reset").await
}

async fn resolve_cloud_reset(
    app: AppHandle<Wry>,
    request: Option<String>,
    command: &str,
) -> Result<ResetView, CommandError> {
    let (status, recovered) = account(&app)
        .resolve_cloud_reset(request)
        .await
        .map_err(|error| map_error(&app, command, &error))?;
    if let Some(device_id) = recovered {
        // The user may have switched folders since the original recovery.
        attach_if_signed_in(app.clone());
        broadcast(
            &app,
            SyncLinkingFinalizedEvent {
                device_id: Some(device_id),
                error: None,
            },
        );
    }
    Ok(status.into())
}

/// `sync:get-recovery-phrase`: the phrase of the setup, until it is confirmed.
#[tauri::command]
#[specta::specta]
pub async fn sync_get_recovery_phrase(app: AppHandle<Wry>) -> Result<Option<String>, CommandError> {
    Ok(account(&app)
        .recovery_phrase()
        .map(|phrase| phrase.as_str().to_owned()))
}

/// `sync:confirm-recovery-phrase`.
#[tauri::command]
#[specta::specta]
pub async fn sync_confirm_recovery_phrase(
    app: AppHandle<Wry>,
    confirmed: bool,
) -> Result<(), CommandError> {
    account(&app)
        .confirm_recovery_phrase(confirmed)
        .map_err(|e| map_error(&app, "sync_confirm_recovery_phrase", &e))?;
    attach_if_signed_in(app);
    Ok(())
}

pub(super) fn warn_if_reset_pending(app: &AppHandle<Wry>, error: &AccountError) {
    if matches!(error, AccountError::ResetCancellationUnconfirmed) {
        broadcast(
            app,
            crate::events::ResetCancellationUnconfirmedEvent {
                message: error.to_string(),
            },
        );
    }
}

/// `sync:link-via-recovery`.
#[tauri::command]
#[specta::specta]
pub async fn sync_link_via_recovery(
    app: AppHandle<Wry>,
    recovery_phrase: String,
) -> Result<AccountDevice, CommandError> {
    let device_id = account(&app)
        .link_via_recovery(recovery_phrase)
        .await
        .map_err(|e| {
            warn_if_reset_pending(&app, &e);
            map_error(&app, "sync_link_via_recovery", &e)
        })?;
    after_sign_in(app);
    Ok(AccountDevice { device_id })
}

/// The account as the renderer shows it at launch, from the keychain and `memry-config.json`
/// alone: offline or waiting on a refresh still reads as signed in.
#[tauri::command]
#[specta::specta]
pub async fn account_get_info(app: AppHandle<Wry>) -> Result<AccountInfoView, CommandError> {
    let service = account(&app);
    let info = tauri::async_runtime::spawn_blocking(move || service.info())
        .await
        .map_err(|e| {
            let error = CommandError::new(
                super::error::ErrorKind::Internal,
                "account_info",
                e.to_string(),
            );
            log_failure("account_get_info", &error);
            error
        })?;
    Ok(AccountInfoView {
        signed_in: info.signed_in,
        email: info.email,
        device_id: info.device_id,
        needs_recovery_confirmation: info.needs_recovery_confirmation,
        encryption_state: info.encryption_state,
        plan: info.plan,
    })
}

/// `sync:auth-init-oauth`: the loopback waits, the browser opens on Google's page, and the
/// loopback's one answer arrives as an event.
#[tauri::command]
#[specta::specta]
pub async fn auth_init_oauth(app: AppHandle<Wry>) -> Result<AuthOAuthStarted, CommandError> {
    let probe = app.state::<NoRedirectTransport>().inner().clone();
    let emitter = app.clone();
    let account = account(&app);
    let started = account
        .init_oauth(probe.as_ref(), move |event| match event {
            OAuthEvent::Callback { code, state } => {
                broadcast(&emitter, AuthOauthCallbackEvent { code, state });
            }
            OAuthEvent::Cancelled => broadcast(
                &emitter,
                AuthOauthErrorEvent {
                    error: translated(&emitter, "errors:auth.oauthCancelled"),
                },
            ),
            OAuthEvent::Expired => broadcast(
                &emitter,
                AuthOauthErrorEvent {
                    error: translated(&emitter, "errors:auth.oauthExpired"),
                },
            ),
        })
        .await
        .map_err(|e| map_error(&app, "auth_init_oauth", &e))?;
    // A Cancel during the start ended this attempt, or will once the start lets it run.
    let browser_opened =
        account.oauth_attempt_live(&started) && open_browser(&app, &started.authorization_url);
    Ok(AuthOAuthStarted {
        state: started.state,
        authorization_url: started.authorization_url,
        browser_opened,
    })
}

/// `sync:auth-retry-oauth`: reopens the browser of the attempt still waiting.
#[tauri::command]
#[specta::specta]
pub async fn auth_retry_oauth(
    app: AppHandle<Wry>,
    state: String,
) -> Result<AuthOAuthRetried, CommandError> {
    let url = account(&app)
        .oauth_retry_url(&state)
        .map_err(|e| map_error(&app, "auth_retry_oauth", &e))?;
    Ok(AuthOAuthRetried {
        browser_opened: open_browser(&app, &url),
    })
}

/// The wizard's Cancel: the loopback closes and the session signs out, so a consent the user
/// still finishes in the browser finds nothing waiting.
#[tauri::command]
#[specta::specta]
pub async fn auth_cancel_oauth(app: AppHandle<Wry>) -> Result<(), CommandError> {
    account(&app)
        .cancel_oauth()
        .await
        .map_err(|e| map_error(&app, "auth_cancel_oauth", &e))
}

/// `sync:setup-first-device`: the browser's code, exchanged once.
#[tauri::command]
#[specta::specta]
pub async fn sync_setup_first_device(
    app: AppHandle<Wry>,
    provider: String,
    oauth_token: String,
    state: String,
) -> Result<AuthFirstDevice, CommandError> {
    if provider != "google" {
        let error = CommandError::new(
            ErrorKind::Invalid,
            "unknown_provider",
            "only Google sign-in is supported",
        );
        log_failure("sync_setup_first_device", &error);
        return Err(error);
    }
    let first = account(&app)
        .setup_first_device(oauth_token, state)
        .await
        .map_err(|e| map_error(&app, "sync_setup_first_device", &e))?;
    if first.device_id.is_some() {
        after_sign_in(app);
    }
    Ok(AuthFirstDevice {
        needs_recovery_setup: first.needs_recovery_setup,
        needs_recovery_input: first.needs_recovery_input,
        device_id: first.device_id,
        is_paid: first.is_paid,
        encryption_state: first.encryption_state,
    })
}
