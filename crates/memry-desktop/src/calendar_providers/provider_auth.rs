//! The Google Calendar tokens a device sends when it approves a link, and the new device's import
//! (`calendar/google/provider-auth-transfer.ts`). The core seals and opens the block under the
//! linking keys (`protocol::linking::provider_auth`); this module owns its plaintext,
//! `{version:1, providers:[{provider:'google', accountId, refreshToken}]}`, and the keychain.
//!
//! Tokens are never logged; logs carry counts only.

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use super::google::auth::{GoogleAuth, PROVIDER};
use super::google_accounts::GoogleAccounts;
use crate::session::OpenVault;

const SCOPE: &str = "calendar_google";

/// `PROVIDER_AUTH_TRANSFER_VERSION`.
pub const TRANSFER_VERSION: u64 = 1;

/// The largest plaintext [`decode`] parses. A peer's block: a refresh token is about 100 bytes,
/// so this holds hundreds of accounts and bounds the parse.
pub const MAX_PLAINTEXT: usize = 64 * 1024;

/// One Google account's refresh token.
pub struct GoogleToken {
    pub account_id: String,
    pub refresh_token: Zeroizing<String>,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum DecodeError {
    #[error("the provider auth plaintext is {0} bytes, over the cap")]
    TooLarge(usize),
    /// Electron's zod schema refused it: not JSON, not version 1, a provider other than Google,
    /// or an empty account id or token. One bad entry refuses the whole block, as `parse` does.
    #[error("the provider auth plaintext is not a version 1 Google transfer: {0}")]
    Invalid(&'static str),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EntryOut<'a> {
    provider: &'static str,
    account_id: &'a str,
    refresh_token: &'a str,
}

#[derive(Serialize)]
struct TransferOut<'a> {
    version: u64,
    providers: Vec<EntryOut<'a>>,
}

/// Unknown keys are ignored, as zod's `z.object` does.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EntryIn {
    provider: String,
    account_id: String,
    refresh_token: String,
}

#[derive(Deserialize)]
struct TransferIn {
    version: u64,
    providers: Vec<EntryIn>,
}

/// The plaintext for `tokens`, or none when there are none (`collectGoogleProviderAuthTransfer`
/// returns `null`, and the approval then sends no block).
pub fn encode(tokens: &[GoogleToken]) -> Option<Zeroizing<Vec<u8>>> {
    if tokens.is_empty() {
        return None;
    }
    let transfer = TransferOut {
        version: TRANSFER_VERSION,
        providers: tokens
            .iter()
            .map(|t| EntryOut {
                provider: PROVIDER,
                account_id: &t.account_id,
                refresh_token: &t.refresh_token,
            })
            .collect(),
    };
    // Serialising borrowed strings into a Vec cannot fail.
    serde_json::to_vec(&transfer).ok().map(Zeroizing::new)
}

/// Reads a plaintext the core opened (`GoogleProviderAuthTransferSchema.parse`).
pub fn decode(plaintext: &[u8]) -> Result<Vec<GoogleToken>, DecodeError> {
    if plaintext.len() > MAX_PLAINTEXT {
        return Err(DecodeError::TooLarge(plaintext.len()));
    }
    let transfer: TransferIn =
        serde_json::from_slice(plaintext).map_err(|_| DecodeError::Invalid("not the schema"))?;
    if transfer.version != TRANSFER_VERSION {
        return Err(DecodeError::Invalid("version is not 1"));
    }
    transfer
        .providers
        .into_iter()
        .map(|entry| {
            if entry.provider != PROVIDER {
                return Err(DecodeError::Invalid("a provider is not google"));
            }
            if entry.account_id.is_empty() || entry.refresh_token.is_empty() {
                return Err(DecodeError::Invalid("an empty account id or token"));
            }
            Ok(GoogleToken {
                account_id: entry.account_id,
                refresh_token: Zeroizing::new(entry.refresh_token),
            })
        })
        .collect()
}

/// The approver's plaintext (`collectGoogleProviderAuthTransfer`): each live Google account of
/// the open vault with a non-blank refresh token on this device, trimmed. A row or token that
/// cannot be read is logged and left out: the link itself never waits on Google.
pub async fn export(accounts: &GoogleAccounts, open: &OpenVault) -> Option<Zeroizing<Vec<u8>>> {
    let ids = match accounts.live_account_ids(open).await {
        Ok(ids) => ids,
        Err(error) => {
            tracing::warn!(
                scope = SCOPE,
                "could not list the Google accounts for the link; none sent: {error}"
            );
            return None;
        }
    };
    let auth = accounts.auth();
    let mut tokens = Vec::new();
    for account_id in ids {
        match auth.tokens(&account_id).await {
            Ok(stored) => {
                if let Some(refresh) = stored.refresh.filter(|t| !t.trim().is_empty()) {
                    tokens.push(GoogleToken {
                        refresh_token: Zeroizing::new(refresh.trim().to_owned()),
                        account_id,
                    });
                }
            }
            Err(error) => tracing::warn!(
                scope = SCOPE,
                "could not read a Google token for the link; that account is not sent: {error}"
            ),
        }
    }
    tracing::info!(
        scope = SCOPE,
        accounts = tokens.len(),
        "Google Calendar accounts sent with the link"
    );
    encode(&tokens)
}

/// What [`import`] stored.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ImportReport {
    pub imported: usize,
    pub failed: usize,
}

/// The new device's import (`persistImportedGoogleProviderAuth`): each account's refresh token
/// under `com.memrynote.memry.calendar.google`, its access token forgotten. One account that
/// fails is logged and the others still import; such an account shows Reconnect.
pub async fn import(auth: &GoogleAuth, plaintext: &[u8]) -> ImportReport {
    let tokens = match decode(plaintext) {
        Ok(tokens) => tokens,
        Err(error) => {
            tracing::warn!(
                scope = SCOPE,
                "Google Calendar auth could not be restored during linking: {error}"
            );
            return ImportReport {
                imported: 0,
                failed: 0,
            };
        }
    };
    let mut report = ImportReport {
        imported: 0,
        failed: 0,
    };
    for token in &tokens {
        match auth
            .store_refresh(&token.account_id, &token.refresh_token)
            .await
        {
            Ok(()) => report.imported += 1,
            Err(error) => {
                report.failed += 1;
                tracing::warn!(
                    scope = SCOPE,
                    "a Google Calendar account needs reconnect on this device: {error}"
                );
            }
        }
    }
    tracing::info!(
        scope = SCOPE,
        imported = report.imported,
        failed = report.failed,
        "Google Calendar auth restored from the link"
    );
    report
}
