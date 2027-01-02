use std::sync::{Arc, Mutex};
use std::time::Duration;

use memry_core::api::linking_approver::{ApproverStatus, DeviceApprover};
use memry_core::protocol::http::{ApiRequest, Auth, HttpClient, RetryPolicy};
use serde::Deserialize;
use tokio::sync::broadcast;
use tokio::task::AbortHandle;
use tokio::time::{Instant, sleep, sleep_until, timeout_at};
use zeroize::Zeroizing;

use super::binding::bound_server_vault;
use super::linking::{LinkingQr, now_s};
use super::session_events::AccountEvent;
use super::{AccountError, AccountService};
use crate::session::{OpenVault, lock};

const POLL: Duration = Duration::from_secs(3);

struct Invite {
    id: String,
    deadline: Instant,
    announced: bool,
    watch: AbortHandle,
}

impl Drop for Invite {
    fn drop(&mut self) {
        self.watch.abort();
    }
}

pub(super) struct Issuer {
    approver: Arc<DeviceApprover>,
    // Core keeps one ephemeral key. Serialize operations that could use or replace it.
    operation: tokio::sync::Mutex<()>,
    invite: Mutex<Option<Invite>>,
    pub(super) requests: broadcast::Sender<AccountEvent>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScanStatus {
    status: String,
    new_device_name: Option<String>,
    new_device_platform: Option<String>,
}

impl Issuer {
    pub(super) fn new(approver: Arc<DeviceApprover>) -> Self {
        Self {
            approver,
            operation: Default::default(),
            invite: Default::default(),
            requests: broadcast::channel(4).0,
        }
    }

    pub(super) async fn clear(&self) {
        let _operation = self.operation.lock().await;
        lock(&self.invite).take();
        self.approver.cancel();
    }

    pub(super) fn check(&self, id: &str) -> Result<(), AccountError> {
        match lock(&self.invite).as_ref().filter(|p| p.id == id) {
            None => Err(AccountError::NoPendingLink),
            Some(p) if Instant::now() >= p.deadline => Err(AccountError::LinkSessionExpired),
            Some(_) => Ok(()),
        }
    }

    fn retire(&self, id: &str) {
        let mut invite = lock(&self.invite);
        if invite.take_if(|p| p.id == id).is_some() {
            self.approver.cancel();
        }
    }

    /// Socket and HTTP compete for the same live invite; neither may reopen it.
    pub(super) fn announce(&self, id: String, name: String, platform: String) {
        let mut invite = lock(&self.invite);
        if let Some(p) = invite
            .as_mut()
            .filter(|p| p.id == id && !p.announced && Instant::now() < p.deadline)
        {
            p.announced = true;
            let _ = self.requests.send(AccountEvent::LinkingRequest {
                session_id: id,
                new_device_name: name,
                new_device_platform: platform,
            });
        }
    }

    fn watch(
        self: &Arc<Self>,
        http: Arc<HttpClient>,
        id: String,
        deadline: Instant,
    ) -> AbortHandle {
        let issuer = Arc::downgrade(self);
        tokio::spawn(async move {
            let path = format!("/auth/linking/session/{id}");
            let _ = timeout_at(deadline, async {
                loop {
                    sleep(POLL).await;
                    let Some(issuer) = issuer.upgrade() else {
                        return;
                    };
                    let waiting = lock(&issuer.invite)
                        .as_ref()
                        .is_some_and(|p| p.id == id && !p.announced);
                    if !waiting {
                        break;
                    }
                    let request = ApiRequest::get(&path)
                        .auth(Auth::Session)
                        .retry(RetryPolicy::never());
                    match http.send_json::<ScanStatus>(request).await {
                        Ok(scan) if scan.status == "scanned" => {
                            issuer.announce(
                                id.clone(),
                                scan.new_device_name.unwrap_or_default(),
                                scan.new_device_platform.unwrap_or_default(),
                            );
                            break;
                        }
                        Ok(scan) if scan.status == "pending" => {}
                        Ok(_) => return,
                        Err(error) => tracing::warn!(
                            scope = "DeviceLinking",
                            code = crate::error::CoreError::kind_and_code(&error).1,
                            "linking scan status unavailable"
                        ),
                    }
                }
                sleep_until(deadline).await;
            })
            .await;
            if let Some(issuer) = issuer.upgrade() {
                let _operation = issuer.operation.lock().await;
                issuer.retire(&id);
            }
        })
        .abort_handle()
    }
}

impl AccountService {
    /// `GENERATE_LINKING_QR`: replace a pending code and start the socket-independent watch.
    pub async fn generate_linking_qr(&self) -> Result<LinkingQr, AccountError> {
        let term = self.term().ok_or(AccountError::LinkSessionExpired)?;
        let issuer = &self.linking.issuer;
        let _operation = issuer.operation.lock().await;
        self.write_in_term(term, || lock(&issuer.invite).take())
            .ok_or(AccountError::LinkSessionExpired)?;
        let invite = issuer.approver.initiate().await?;
        let expires_in = u64::try_from(invite.expires_at.saturating_sub(now_s())).unwrap_or(0);
        let Some(deadline) = Instant::now().checked_add(Duration::from_secs(expires_in)) else {
            issuer.approver.cancel();
            return Err(AccountError::LinkSessionExpired);
        };
        if uuid::Uuid::parse_str(&invite.session_id).is_err() {
            issuer.approver.cancel();
            return Err(AccountError::NoPendingLink);
        }
        let installed = self.write_in_term(term, || {
            let mut active = lock(&issuer.invite);
            *active = Some(Invite {
                watch: issuer.watch(self.session.http(), invite.session_id.clone(), deadline),
                id: invite.session_id.clone(),
                deadline,
                announced: false,
            });
        });
        if installed.is_none() {
            issuer.approver.cancel();
            return Err(AccountError::LinkSessionExpired);
        }
        Ok(LinkingQr {
            qr_data: invite.qr_payload,
            session_id: invite.session_id,
            expires_at: invite.expires_at,
        })
    }

    pub async fn cancel_linking_qr(&self, session_id: &str) {
        self.linking.abandon(session_id).await;
        let issuer = &self.linking.issuer;
        let _operation = issuer.operation.lock().await;
        issuer.retire(session_id);
    }

    /// `GET_LINKING_SAS`: the six digits the approver compares after the scan.
    pub async fn linking_sas(&self, session_id: &str) -> Result<String, AccountError> {
        let issuer = &self.linking.issuer;
        let _operation = issuer.operation.lock().await;
        let term = self.term().ok_or(AccountError::LinkSessionExpired)?;
        issuer.check(session_id)?;
        let status = issuer.approver.status().await?;
        if self.term() != Some(term) {
            return Err(AccountError::LinkSessionExpired);
        }
        match status {
            ApproverStatus::Scanned { sas_code } => Ok(sas_code),
            ApproverStatus::Waiting | ApproverStatus::Done => Err(AccountError::LinkNotScanned),
            ApproverStatus::Expired => Err(AccountError::LinkSessionExpired),
        }
    }

    /// Core verifies the scanner's confirm tag before reading the master key and sealing the
    /// key, vault list and optional Google tokens for the new device.
    pub async fn approve_linking(
        &self,
        session_id: &str,
        open: Option<&OpenVault>,
        provider_auth: Option<Zeroizing<Vec<u8>>>,
    ) -> Result<(), AccountError> {
        let issuer = &self.linking.issuer;
        let _operation = issuer.operation.lock().await;
        self.term().ok_or(AccountError::LinkSessionExpired)?;
        issuer.check(session_id)?;
        // Consume the local invitation before awaiting approval. Core drops the ephemeral key
        // when the approval returns, including a refusal.
        lock(&issuer.invite).take();
        let fallback = match (open, self.session.account_user_id()) {
            (Some(open), Some(owner)) => {
                let vault = open.vault.clone();
                match tokio::task::spawn_blocking(move || bound_server_vault(&vault, &owner)).await
                {
                    Ok(Ok(id)) => id.into_iter().collect(),
                    _ => {
                        tracing::warn!(
                            scope = "DeviceLinking",
                            "could not read the open vault binding"
                        );
                        Vec::new()
                    }
                }
            }
            _ => Vec::new(),
        };
        issuer
            .approver
            .approve_with_fallback(fallback, provider_auth)
            .await
            .map_err(super::linking_refusal::on_approver)?;
        tracing::info!(scope = "DeviceLinking", "device linking approved");
        Ok(())
    }
}
