//! The trusted device initiates, polls and approves after comparing the SAS.
//! Private invitations are scoped to one confirmed server and owner.

use std::sync::{Arc, Mutex, Weak};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use serde_json::{Value as Json, json};
use zeroize::Zeroizing;

use crate::api::auth::{AuthSession, ServerIdentity};
use crate::api::errors::ApiError;
use crate::crypto::sodium;
use crate::protocol::account;
use crate::protocol::auth::TokenClaims;
use crate::protocol::http::{ApiRequest, Auth, HttpClient, RetryPolicy};
use crate::protocol::linking::provider_auth::seal_provider_auth;
use crate::protocol::linking::transfer::{
    TransferredVault, VAULT_TRANSFER_AAD_PREFIX, VAULT_TRANSFER_VERSION,
};
use crate::protocol::linking::{
    self, LinkingError, LinkingSubkeys, confirm_mac, linking_proof_message,
    vault_transfer_confirm_message, verify_confirm_mac,
};
use crate::seams::secure_store::{SecureStore, SecureStoreKey};

const NONCE_BYTES: usize = 24;

/// What the approver's sheet shows.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct LinkingInvite {
    pub session_id: String,
    /// Paste or display this exact payload, including the private prefix when present.
    pub qr_payload: String,
    /// Epoch seconds.
    pub expires_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum ApproverStatus {
    /// No device has scanned yet.
    Waiting,
    /// A device scanned; compare `sas_code` with the one it shows, then approve.
    Scanned {
        sas_code: String,
    },
    /// Approved or completed.
    Done,
    Expired,
}

struct Pending {
    session_id: String,
    expires_at: i64,
    secret: Zeroizing<Vec<u8>>,
    scanned: Option<Arc<str>>,
}

// Only the pending invite owns the scanned key. Cancellation revokes it even
// while the private transport is awaiting the final server identity check.
tokio::task_local! { pub(crate) static PRIVATE_APPROVAL: Weak<str>; }

#[derive(uniffi::Object)]
pub struct DeviceApprover {
    http: Arc<HttpClient>,
    server: Option<ServerIdentity>,
    store: Arc<dyn SecureStore>,
    pending: Mutex<Option<Pending>>,
}

/// §3.9's first step: the new device's `newDeviceConfirm`, verified under the confirm-channel
/// key. The subkeys come back only when it verifies.
pub(crate) fn verified_subkeys(
    session_id: &str,
    my_secret: &[u8],
    device_public_b64: &str,
    device_confirm_b64: &str,
) -> Result<LinkingSubkeys, LinkingError> {
    let device_public = linking::decode_b64("newDevicePublicKey", device_public_b64)?;
    let shared = linking::shared_secret(my_secret, &device_public)?;
    let subkeys = linking::derive_subkeys(&shared)?;
    let proof = linking_proof_message(session_id, device_public_b64)?;
    verify_confirm_mac(&proof, device_confirm_b64, &subkeys.mac)?;
    Ok(subkeys)
}

/// The `approve` body, sealed under [`verified_subkeys`], built offline so it can be tested
/// without a server. `provider_auth` is the desktop's plaintext for §3.10's soft-fail block
/// (`linking-service.ts:719-728`); none sends none of its four fields.
pub(crate) fn approval_body(
    session_id: &str,
    subkeys: &LinkingSubkeys,
    master_key: &[u8],
    vaults: &[TransferredVault],
    provider_auth: Option<&[u8]>,
) -> Result<Json, LinkingError> {
    let nonce = sodium::random_bytes(NONCE_BYTES);
    let (block, key_confirm) = linking::send_master_key(session_id, master_key, subkeys, &nonce)?;
    let mut body = json!({
        "sessionId": session_id,
        "encryptedMasterKey": block.encrypted_master_key_b64,
        "encryptedKeyNonce": block.encrypted_key_nonce_b64,
        "keyConfirm": B64.encode(key_confirm),
    });
    if let Some(plaintext) = provider_auth {
        let nonce = sodium::random_bytes(NONCE_BYTES);
        let block = seal_provider_auth(session_id, plaintext, subkeys, &nonce)?;
        body["encryptedProviderAuth"] = json!(block.sealed.ciphertext_b64);
        body["encryptedProviderAuthNonce"] = json!(block.sealed.nonce_b64);
        body["providerAuthConfirm"] = json!(block.sealed.confirm_b64);
        body["providerAuthVersion"] = json!(block.version);
    }
    if !vaults.is_empty() {
        let plaintext = json!({
            "version": VAULT_TRANSFER_VERSION,
            "vaults": vaults.iter().map(TransferredVault::to_json).collect::<Vec<_>>(),
        })
        .to_string();
        let nonce = sodium::random_bytes(NONCE_BYTES);
        let aad = format!("{VAULT_TRANSFER_AAD_PREFIX}{session_id}");
        let ciphertext = sodium::aead_encrypt(
            plaintext.as_bytes(),
            Some(aad.as_bytes()),
            &nonce,
            &subkeys.encryption,
        )?;
        let ciphertext_b64 = B64.encode(ciphertext);
        let confirm = confirm_mac(
            &vault_transfer_confirm_message(session_id, &ciphertext_b64)?,
            &subkeys.mac,
        )?;
        body["encryptedVaultTransfer"] = json!(ciphertext_b64);
        body["encryptedVaultTransferNonce"] = json!(B64.encode(nonce));
        body["vaultTransferConfirm"] = json!(B64.encode(confirm));
        body["vaultTransferVersion"] = json!(VAULT_TRANSFER_VERSION);
    }
    Ok(body)
}

fn now_s() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or_default()
}

fn malformed(path: &str, what: &str) -> LinkingError {
    LinkingError::Api {
        source: ApiError::MalformedResponse {
            path: path.into(),
            what: what.into(),
        },
    }
}

#[uniffi::export]
impl AuthSession {
    /// The approver half of linking over this session.
    pub fn device_approver(&self) -> Arc<DeviceApprover> {
        Arc::new(DeviceApprover {
            http: self.http(),
            server: self.private_server().cloned(),
            store: self.store.clone(),
            pending: Mutex::new(None),
        })
    }
}

#[uniffi::export(async_runtime = "tokio")]
impl DeviceApprover {
    /// `POST /auth/linking/initiate`. Replaces any pending invite.
    pub async fn initiate(&self) -> Result<LinkingInvite, LinkingError> {
        self.cancel();
        let owner = if self.server.is_some() {
            self.private_master().await?;
            let access = self
                .store
                .get(SecureStoreKey::AccessToken)?
                .ok_or(ApiError::NoMasterKey)?;
            Some(
                std::str::from_utf8(&access)
                    .ok()
                    .and_then(|jwt| TokenClaims::parse(jwt).ok())
                    .map(|claims| claims.sub)
                    .filter(|id| !id.is_empty())
                    .ok_or(ApiError::NoMasterKey)?,
            )
        } else {
            None
        };
        let (public, secret) = linking::ephemeral_keypair()?;
        let public_b64 = B64.encode(&public);
        let path = "/auth/linking/initiate";
        let body: Json = self
            .http
            .send_json(
                self.post(path)
                    .json(&json!({ "ephemeralPublicKey": public_b64 })),
            )
            .await
            .map_err(|error| {
                if self.server.is_some() {
                    error
                } else {
                    plan_refusal(error)
                }
            })?;
        let session_id = body["sessionId"]
            .as_str()
            .ok_or_else(|| malformed(path, "no sessionId"))?
            .to_owned();
        let expires_at = body["expiresAt"]
            .as_i64()
            .ok_or_else(|| malformed(path, "no expiresAt"))?;
        let linking_secret = body["linkingSecret"]
            .as_str()
            .ok_or_else(|| malformed(path, "no linkingSecret"))?;
        let qr_payload = if let (Some(server), Some(owner)) = (&self.server, owner) {
            let invitation = linking::LinkingInvitation {
                session_id: session_id.clone(),
                initiator_public_key_b64: public_b64,
                linking_secret_b64: linking_secret.into(),
                expires_at_s: expires_at
                    .try_into()
                    .map_err(|_| LinkingError::SessionExpired)?,
            };
            linking::qr::private_payload(server, owner, invitation)
        } else {
            json!({
                "sessionId": session_id,
                "ephemeralPublicKey": public_b64,
                "linkingSecret": linking_secret,
                "expiresAt": expires_at,
            })
            .to_string()
        };
        *self.pending.lock().unwrap_or_else(|e| e.into_inner()) = Some(Pending {
            session_id: session_id.clone(),
            expires_at,
            secret,
            scanned: None,
        });
        Ok(LinkingInvite {
            session_id,
            qr_payload,
            expires_at,
        })
    }

    /// One `GET /auth/linking/session/:id`.
    pub async fn status(&self) -> Result<ApproverStatus, LinkingError> {
        let (session_id, secret) = self.current()?;
        if now_s() > self.expiry() {
            self.cancel();
            return Ok(ApproverStatus::Expired);
        }
        let session = self.session(&session_id).await?;
        let status = session["status"].as_str().unwrap_or_default();
        match status {
            "approved" | "completed" => Ok(ApproverStatus::Done),
            "expired" => Ok(ApproverStatus::Expired),
            _ => match session["newDevicePublicKey"].as_str() {
                Some(public_b64) => {
                    let public = linking::decode_b64("newDevicePublicKey", public_b64)?;
                    let shared = linking::shared_secret(&secret, &public)?;
                    let mut guard = self.pending.lock().unwrap_or_else(|e| e.into_inner());
                    let active = guard
                        .as_mut()
                        .filter(|p| p.session_id == session_id)
                        .ok_or(LinkingError::NotScanned)?;
                    if active.scanned.as_deref() != Some(public_b64) {
                        active.scanned = Some(public_b64.into());
                    }
                    Ok(ApproverStatus::Scanned {
                        sas_code: linking::short_verification_code(&shared)?,
                    })
                }
                None => Ok(ApproverStatus::Waiting),
            },
        }
    }

    /// Verifies the scanning device, seals the master key and the account's
    /// vault list, and posts `POST /auth/linking/approve`. The invite is
    /// cleared either way.
    pub async fn approve(&self) -> Result<(), LinkingError> {
        self.approve_with_fallback(Vec::new(), None).await
    }

    /// Drops the pending invite and its ephemeral secret. Blocking, no I/O.
    pub fn cancel(&self) {
        *self.pending.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

impl DeviceApprover {
    /// Only Cloud uses the desktop vault fallback and sealed provider credentials.
    pub async fn approve_with_fallback(
        &self,
        fallback: Vec<String>,
        provider_auth: Option<Zeroizing<Vec<u8>>>,
    ) -> Result<(), LinkingError> {
        let (session_id, secret) = self.current()?;
        let result = async {
            let session = self.session(&session_id).await?;
            let path = "/auth/linking/session";
            let public = session["newDevicePublicKey"]
                .as_str()
                .ok_or(LinkingError::NotScanned)?;
            let confirm = session["newDeviceConfirm"]
                .as_str()
                .ok_or_else(|| malformed(path, "no newDeviceConfirm"))?;
            let subkeys = verified_subkeys(&session_id, &secret, public, confirm)?;
            let private = self.server.is_some();
            let master_key = if private {
                self.private_master().await?
            } else {
                Zeroizing::new(self.store.get(SecureStoreKey::MasterKey)?.ok_or(
                    LinkingError::InvalidLength {
                        what: "master key".into(),
                        expected: 32,
                        actual: 0,
                    },
                )?)
            };
            let rows = account::vault_directory(&self.http).await;
            let rows = if private {
                rows?
            } else {
                rows.unwrap_or_default()
            };
            let vaults: Vec<_> = if rows.is_empty() && !private {
                fallback
                    .into_iter()
                    .map(TransferredVault::id_only)
                    .collect()
            } else {
                rows.into_iter()
                    .map(|row| TransferredVault {
                        summary: row.summary,
                        item_count: Some(row.item_count),
                        created_at: row.created_at,
                    })
                    .collect()
            };
            let body = approval_body(
                &session_id,
                &subkeys,
                &master_key,
                &vaults,
                if private {
                    None
                } else {
                    provider_auth.as_deref().map(Vec::as_slice)
                },
            )?;
            let request = self.post("/auth/linking/approve").json(&body);
            let send = self.http.send_json::<Json>(request);
            if private {
                let consent = {
                    let pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
                    let scanned = pending
                        .as_ref()
                        .filter(|p| p.session_id == session_id)
                        .and_then(|p| p.scanned.as_ref())
                        .filter(|key| key.as_ref() == public)
                        .ok_or(LinkingError::NotScanned)?;
                    Arc::downgrade(scanned)
                };
                PRIVATE_APPROVAL.scope(consent, send).await?;
            } else {
                send.await?;
            }
            Ok(())
        }
        .await;
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        pending.take_if(|p| p.session_id == session_id);
        result
    }
}

impl DeviceApprover {
    fn post(&self, path: &str) -> ApiRequest {
        let request = ApiRequest::post(path).auth(Auth::Session);
        if self.server.is_some() {
            request.retry(RetryPolicy::never())
        } else {
            request
        }
    }

    async fn private_master(&self) -> Result<Zeroizing<Vec<u8>>, LinkingError> {
        let master = Zeroizing::new(
            self.store
                .get(SecureStoreKey::MasterKey)?
                .ok_or(ApiError::NoMasterKey)?,
        );
        let material = account::key_material(&self.http).await?;
        let local = crate::crypto::keys::account_key_verifier(&master)?;
        if !crate::crypto::keys::account_key_verifier_matches(&local, &material.key_verifier) {
            return Err(ApiError::NoMasterKey.into());
        }
        Ok(master)
    }

    fn current(&self) -> Result<(String, Zeroizing<Vec<u8>>), LinkingError> {
        let guard = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        let pending = guard.as_ref().ok_or(LinkingError::NotScanned)?;
        Ok((pending.session_id.clone(), pending.secret.clone()))
    }

    fn expiry(&self) -> i64 {
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .map(|p| p.expires_at)
            .unwrap_or(0)
    }

    async fn session(&self, session_id: &str) -> Result<Json, LinkingError> {
        if !session_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err(malformed("/auth/linking/session", "bad session id"));
        }
        Ok(self
            .http
            .send_json(
                ApiRequest::get(&format!("/auth/linking/session/{session_id}")).auth(Auth::Session),
            )
            .await?)
    }
}

/// Chapter 03 §3.1: `initiate` answers 402 without a paid sync plan, which the
/// shell renders as "sync needs a plan" rather than a refused request.
fn plan_refusal(error: ApiError) -> ApiError {
    match error {
        ApiError::Status {
            status: 402,
            code,
            message,
        } => ApiError::PaymentRequired { code, message },
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_402_on_initiate_reads_as_needing_a_plan() {
        let refused = plan_refusal(ApiError::Status {
            status: 402,
            code: Some("SYNC_PAYMENT_REQUIRED".into()),
            message: "plan".into(),
        });
        assert!(matches!(
            refused,
            ApiError::PaymentRequired { code: Some(ref c), .. } if c == "SYNC_PAYMENT_REQUIRED"
        ));
        let other = plan_refusal(ApiError::Status {
            status: 429,
            code: None,
            message: "slow".into(),
        });
        assert!(matches!(other, ApiError::Status { status: 429, .. }));
    }
    use crate::protocol::linking::MasterKeyBlock;
    use crate::protocol::linking::provider_auth::{ProviderAuthBlock, open_provider_auth};
    use crate::protocol::linking::routes::EncryptedBlock;
    use crate::protocol::linking::transfer::open_vault_transfer;

    /// The approver's body opens on the new device's side with the new
    /// device's own code (`receive_master_key`, `open_vault_transfer`).
    #[test]
    fn an_approval_round_trips_through_the_new_device_half() {
        let session = "3f2a0c1e-0000-4000-8000-000000000001";
        let (approver_public, approver_secret) = linking::ephemeral_keypair().expect("a");
        let (device_public, device_secret) = linking::ephemeral_keypair().expect("d");
        let device_public_b64 = B64.encode(&device_public);

        // The new device's view of the agreement, and its newDeviceConfirm.
        let shared = linking::shared_secret(&device_secret, &approver_public).expect("s");
        let device_keys = linking::derive_subkeys(&shared).expect("k");
        let proof = linking_proof_message(session, &device_public_b64).expect("p");
        let device_confirm = B64.encode(confirm_mac(&proof, &device_keys.mac).expect("m"));

        let master = vec![7u8; 32];
        let subkeys = verified_subkeys(
            session,
            &approver_secret,
            &device_public_b64,
            &device_confirm,
        )
        .expect("verified");
        let body = approval_body(
            session,
            &subkeys,
            &master,
            &[TransferredVault {
                item_count: Some(12),
                created_at: Some(1_700_000_000),
                ..TransferredVault::id_only("vault-1".into())
            }],
            Some(br#"{"version":1,"providers":[]}"#),
        )
        .expect("body");

        let block = MasterKeyBlock {
            encrypted_master_key_b64: body["encryptedMasterKey"].as_str().expect("k").into(),
            encrypted_key_nonce_b64: body["encryptedKeyNonce"].as_str().expect("n").into(),
        };
        let opened = linking::receive_master_key(
            session,
            &block,
            body["keyConfirm"].as_str().expect("c"),
            &device_keys,
        )
        .expect("open");
        assert_eq!(opened.to_vec(), master);

        let vaults = open_vault_transfer(
            session,
            &EncryptedBlock {
                ciphertext_b64: body["encryptedVaultTransfer"].as_str().expect("v").into(),
                nonce_b64: body["encryptedVaultTransferNonce"]
                    .as_str()
                    .expect("v")
                    .into(),
                confirm_b64: body["vaultTransferConfirm"].as_str().expect("v").into(),
            },
            &device_keys,
        )
        .expect("transfer");
        assert_eq!(
            (
                vaults[0].summary.id.as_str(),
                vaults[0].item_count,
                vaults[0].created_at
            ),
            ("vault-1", Some(12), Some(1_700_000_000))
        );

        let tokens = open_provider_auth(
            session,
            &ProviderAuthBlock {
                sealed: EncryptedBlock {
                    ciphertext_b64: body["encryptedProviderAuth"].as_str().expect("p").into(),
                    nonce_b64: body["encryptedProviderAuthNonce"]
                        .as_str()
                        .expect("p")
                        .into(),
                    confirm_b64: body["providerAuthConfirm"].as_str().expect("p").into(),
                },
                version: body["providerAuthVersion"].as_u64().expect("p"),
            },
            &device_keys,
        )
        .expect("provider auth");
        assert_eq!(tokens.as_slice(), br#"{"version":1,"providers":[]}"#);
    }

    /// An approver with no Google account sends none of the block's four fields.
    #[test]
    fn no_provider_auth_sends_no_block() {
        let keys = LinkingSubkeys {
            encryption: Zeroizing::new(vec![1u8; 32]),
            mac: Zeroizing::new(vec![2u8; 32]),
            sas: Zeroizing::new(vec![3u8; 32]),
        };
        let body = approval_body("s", &keys, &[7u8; 32], &[], None).expect("body");
        for field in [
            "encryptedProviderAuth",
            "encryptedProviderAuthNonce",
            "providerAuthConfirm",
            "providerAuthVersion",
        ] {
            assert!(body.get(field).is_none(), "{field} was sent");
        }
    }

    #[test]
    fn a_device_confirm_that_does_not_verify_is_refused_before_sealing() {
        let (_, approver_secret) = linking::ephemeral_keypair().expect("a");
        let (device_public, _) = linking::ephemeral_keypair().expect("d");
        let refused = verified_subkeys(
            "s",
            &approver_secret,
            &B64.encode(device_public),
            &B64.encode([0u8; 32]),
        );
        assert!(matches!(refused, Err(LinkingError::ConfirmMacInvalid)));
    }
}
