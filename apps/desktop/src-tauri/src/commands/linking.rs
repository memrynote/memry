//! Device linking (`ipc/auth-device-handlers.ts:376-512`, `sync/linking-service.ts`): this
//! desktop as the approver that shows the code, and as the new device that scans one. Each
//! command calls one `AccountService` method; the renderer wraps the answers into Electron's
//! envelopes (`services/linking-service.ts`).

use std::sync::Arc;

use memry_desktop::account::{AccountError, AccountService, LinkPoll, VaultChoice};
use memry_desktop::calendar_providers::google_sync::GoogleRunner;
use memry_desktop::calendar_providers::provider_auth;
use memry_desktop::i18n::{self, Args};
use memry_desktop::locale::LocaleService;
use memry_desktop::session::Session;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Wry};

use super::error::{CommandError, log_failure};
use crate::events::{SyncLinkingFinalizedEvent, broadcast};
use crate::shell::{dialogs, telemetry_hooks};

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkingQrView {
    pub qr_data: String,
    pub session_id: String,
    /// Epoch seconds, as the server sent it.
    pub expires_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkScannedView {
    pub session_id: String,
    pub verification_code: String,
}

/// One account vault the new device can pull, as the vault picker shows it
/// (`vault-picker-step.tsx:139-142`).
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LinkVaultView {
    pub vault_uuid: String,
    /// The vault's name, opened on this device; `None` when the approver sent none or it did not
    /// open.
    pub name: Option<String>,
    /// `None` when the approver sent the id alone.
    pub item_count: Option<i64>,
    /// Epoch seconds.
    pub created_at: Option<i64>,
}

/// One poll of the new device's link. `waiting`: not approved yet, poll again. `rateLimited`: the
/// server refused the poll for its rate limit, poll again later. `linked`: approved; `vaults`
/// lists the account's vaults when the user picks one (`sync_finalize_vault_choice`), otherwise
/// the receiver continues with `sync_finalize_linking_qr`.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum LinkPollView {
    Waiting,
    RateLimited,
    Linked { vaults: Option<Vec<LinkVaultView>> },
}

fn account(app: &AppHandle<Wry>) -> Arc<AccountService> {
    app.state::<Arc<AccountService>>().inner().clone()
}

/// The Google runner the approver's tokens go to: its keychain stores them and it starts on them.
/// Without calendar providers (`calendar_google::register` logged why) the link still completes,
/// with Google to reconnect.
fn google(app: &AppHandle<Wry>) -> Option<Arc<GoogleRunner>> {
    let runner = app
        .try_state::<Arc<GoogleRunner>>()
        .map(|r| r.inner().clone());
    if runner.is_none() {
        tracing::warn!(
            scope = "DeviceLinking",
            "no Google Calendar runner for the link"
        );
    }
    runner
}

/// The core mapping; an expired setup gets Electron's translated sentence
/// (`errors:auth.setupSessionExpiredLinking`).
fn map_error(app: &AppHandle<Wry>, command: &str, error: &AccountError) -> CommandError {
    let mut mapped = CommandError::from_core(error);
    if matches!(error, AccountError::SetupSessionExpired) {
        let locale = app.state::<Arc<LocaleService>>().get();
        mapped.message = i18n::t(
            locale,
            "errors:auth.setupSessionExpiredLinking",
            &Args::new(),
        );
    }
    log_failure(command, &mapped);
    mapped
}

/// `sync:linking-finalized`. The error is the finalize's message, as Electron sends it.
/// `AccountService::finalize_link` has already updated billing/gate state to `Configured` via the
/// shared observer before returning `Ok(device_id)`.
fn report_finalized(app: &AppHandle<Wry>, session_id: &str, outcome: Result<String, AccountError>) {
    let event = match outcome {
        Ok(device_id) => {
            telemetry_hooks::track_pairing_completed(app, session_id, "complete");
            // QR linking already resolved the destination. Never adopt a different open folder.
            crate::shell::account_sync::attach_if_signed_in(app.clone());
            SyncLinkingFinalizedEvent {
                device_id: Some(device_id),
                error: None,
            }
        }
        Err(error) => {
            super::account::warn_if_reset_pending(app, &error);
            let mapped = CommandError::from_core(&error);
            telemetry_hooks::track_pairing_failed(app, Some(session_id), "complete", &mapped.code);
            SyncLinkingFinalizedEvent {
                device_id: None,
                error: Some(mapped.message),
            }
        }
    };
    broadcast(app, event);
}

/// `sync:generate-linking-qr`. Replaces a pending code.
#[tauri::command]
#[specta::specta]
pub async fn sync_generate_linking_qr(app: AppHandle<Wry>) -> Result<LinkingQrView, CommandError> {
    match account(&app).generate_linking_qr().await {
        Ok(qr) => {
            telemetry_hooks::track_pairing_started(&app, &qr.session_id, "initiate");
            Ok(LinkingQrView {
                qr_data: qr.qr_data,
                session_id: qr.session_id,
                expires_at: qr.expires_at,
            })
        }
        Err(error) => {
            let mapped = map_error(&app, "sync_generate_linking_qr", &error);
            telemetry_hooks::track_pairing_failed(&app, None, "initiate", &mapped.code);
            Err(mapped)
        }
    }
}

/// Retires this device's code and stops its scan watch.
#[tauri::command]
#[specta::specta]
pub async fn sync_cancel_linking_qr(app: AppHandle<Wry>, session_id: String) {
    account(&app).cancel_linking_qr(&session_id).await;
}

/// `sync:get-linking-sas`: the six digits the approver compares, once the code was scanned.
#[tauri::command]
#[specta::specta]
pub async fn sync_get_linking_sas(
    app: AppHandle<Wry>,
    session_id: String,
) -> Result<String, CommandError> {
    account(&app)
        .linking_sas(&session_id)
        .await
        .map_err(|e| map_error(&app, "sync_get_linking_sas", &e))
}

/// `sync:approve-linking`: sends the master key, the account's vault list and this device's
/// Google Calendar tokens to the device.
#[tauri::command]
#[specta::specta]
pub async fn sync_approve_linking(
    app: AppHandle<Wry>,
    session_id: String,
) -> Result<(), CommandError> {
    let open = app.state::<Session>().current();
    let tokens = match (&open, super::calendar_google::accounts(&app)) {
        (Some(open), Ok(accounts)) => provider_auth::export(&accounts, open).await,
        _ => None,
    };
    match account(&app)
        .approve_linking(&session_id, open.as_ref(), tokens)
        .await
    {
        Ok(()) => {
            telemetry_hooks::track_pairing_completed(&app, &session_id, "approve");
            Ok(())
        }
        Err(error) => {
            let mapped = map_error(&app, "sync_approve_linking", &error);
            telemetry_hooks::track_pairing_failed(&app, Some(&session_id), "approve", &mapped.code);
            Err(mapped)
        }
    }
}

/// `sync:link-via-qr`: the new device scans (or pastes) the approver's code.
#[tauri::command]
#[specta::specta]
pub async fn sync_link_via_qr(
    app: AppHandle<Wry>,
    qr_data: String,
) -> Result<LinkScannedView, CommandError> {
    match account(&app).link_via_qr(qr_data).await {
        Ok(scan) => {
            telemetry_hooks::track_pairing_started(&app, &scan.session_id, "scan");
            Ok(LinkScannedView {
                session_id: scan.session_id,
                verification_code: scan.verification_code,
            })
        }
        Err(error) => {
            let mapped = map_error(&app, "sync_link_via_qr", &error);
            telemetry_hooks::track_pairing_failed(&app, None, "scan", &mapped.code);
            Err(mapped)
        }
    }
}

/// `sync:complete-linking-qr`, one poll (the renderer polls every 3 s).
#[tauri::command]
#[specta::specta]
pub async fn sync_complete_linking_qr(
    app: AppHandle<Wry>,
    session_id: String,
) -> Result<LinkPollView, CommandError> {
    let session = app.state::<Session>().inner().clone();
    let poll = account(&app)
        .complete_linking_qr(&session, &session_id)
        .await
        .map_err(|e| {
            let mapped = map_error(&app, "sync_complete_linking_qr", &e);
            telemetry_hooks::track_pairing_failed(
                &app,
                Some(&session_id),
                "complete",
                &mapped.code,
            );
            mapped
        })?;
    Ok(match poll {
        LinkPoll::Waiting => LinkPollView::Waiting,
        LinkPoll::RateLimited => LinkPollView::RateLimited,
        LinkPoll::Linked { vaults } => LinkPollView::Linked {
            vaults: vaults.map(|rows| {
                rows.into_iter()
                    .map(|row| LinkVaultView {
                        name: row.summary.name,
                        vault_uuid: row.summary.id,
                        item_count: row.item_count,
                        created_at: row.created_at,
                    })
                    .collect()
            }),
        },
    })
}

#[tauri::command]
#[specta::specta]
pub async fn sync_finalize_linking_qr(app: AppHandle<Wry>, session_id: String) {
    let outcome = account(&app)
        .finalize_linking_qr(&session_id, google(&app))
        .await;
    report_finalized(&app, &session_id, outcome);
}

/// `sync:finalize-vault-choice`: opens the picked account vault, then registers the device. A
/// failure before the registration throws and keeps the choice; the registration's outcome goes
/// out as `SyncLinkingFinalizedEvent`.
#[tauri::command]
#[specta::specta]
pub async fn sync_finalize_vault_choice(
    app: AppHandle<Wry>,
    session_id: String,
    parent_folder_path: String,
    selected_vault_uuids: Vec<String>,
    primary_vault_uuid: String,
) -> Result<(), CommandError> {
    let session = app.state::<Session>().inner().clone();
    let tracked_session = session_id.clone();
    let choice = VaultChoice {
        session_id,
        parent_folder: parent_folder_path,
        selected: selected_vault_uuids,
        primary: primary_vault_uuid,
    };
    let outcome = account(&app)
        .finalize_vault_choice(&session, choice, google(&app))
        .await
        .map_err(|e| {
            let mapped = map_error(&app, "sync_finalize_vault_choice", &e);
            telemetry_hooks::track_pairing_failed(
                &app,
                Some(&tracked_session),
                "complete",
                &mapped.code,
            );
            mapped
        })?;
    report_finalized(&app, &tracked_session, outcome);
    Ok(())
}

/// `sync:pick-vault-folder`: the parent folder for a linked vault, `None` when cancelled.
#[tauri::command]
#[specta::specta]
pub async fn sync_pick_vault_folder(app: AppHandle<Wry>) -> Result<Option<String>, CommandError> {
    super::blocking("sync_pick_vault_folder", move || {
        let title = super::vault::picker_title(&app);
        Ok(
            dialogs::pick_folder(&app, &title, None)
                .map(|path| path.to_string_lossy().into_owned()),
        )
    })
    .await
}
