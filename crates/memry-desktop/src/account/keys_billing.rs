//! Live key-verifier check invoked by `BillingService` before releasing `SyncStartGate` on a
//! paid account whose local `MasterKey` has not yet been confirmed against a confirmed server key.

use std::sync::Arc;

use memry_core::crypto::keys;
use memry_core::seams::secure_store::SecureStoreKey;
use serde_json::Value;
use zeroize::Zeroizing;

use super::AccountService;
use super::keys::LiveVerifier;
use crate::billing::entitlement::ACCOUNT_KEY_CONFIRMED;

/// Result of a live key-verifier check run before `BillingService` releases a gate on a paid
/// account whose local `MasterKey` has not yet been confirmed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LocalKeyVerification {
    /// No local master key is stored, the key was already confirmed, or the live server verifier
    /// matched (and `accountKeyConfirmed = true` + `accountKeyVerifier` were stamped).
    Confirmed,
    /// Server reported no configured key (`400` or `encryptionKeyState == "unconfigured"`).
    Unconfigured,
    /// Local key did NOT match the confirmed server key: stale `MasterKey` deleted, cached
    /// verifier/confirmation/phrase flags cleared, and `AtRestKeys` cleared.
    MismatchPurged,
    /// Server or keychain unreachable, or account term ended mid-check.
    Unreachable,
}

impl AccountService {
    /// Whether the keychain currently holds a `MasterKey`. Off the async workers.
    pub(crate) async fn has_local_master_key(&self) -> Result<bool, ()> {
        let store = Arc::clone(&self.store);
        tokio::task::spawn_blocking(move || {
            store
                .get(SecureStoreKey::MasterKey)
                .map(|key| key.map(Zeroizing::new).is_some())
                .map_err(|_| ())
        })
        .await
        .unwrap_or(Err(()))
    }

    /// Live key-verifier check invoked by `BillingService` before releasing `SyncStartGate` on a
    /// paid account with an unconfirmed local `MasterKey`. Prevents a legacy free install whose
    /// forgotten key was replaced on another device from ever syncing under the stale key.
    pub(crate) async fn verify_local_key_for_billing(&self, term: u64) -> LocalKeyVerification {
        if self.is_account_key_confirmed() {
            return LocalKeyVerification::Confirmed;
        }
        let _op = self.key_op.lock().await;
        if self.is_account_key_confirmed() {
            return LocalKeyVerification::Confirmed;
        }
        if self.term() != Some(term) {
            return LocalKeyVerification::Unreachable;
        }
        let store = Arc::clone(&self.store);
        let local = tokio::task::spawn_blocking(move || {
            let key = store.get(SecureStoreKey::MasterKey).map_err(|_| ())?;
            match key {
                None => Ok(None),
                Some(bytes) => keys::account_key_verifier(&Zeroizing::new(bytes))
                    .map(Some)
                    .map_err(|_| ()),
            }
        })
        .await;
        let local = match local {
            Ok(Ok(Some(local))) => local,
            Ok(Ok(None)) => return LocalKeyVerification::Confirmed,
            Ok(Err(())) | Err(_) => return LocalKeyVerification::Unreachable,
        };
        match self.fetch_live_key_verifier(term, false).await {
            LiveVerifier::Known(server_verifier) => {
                if self.term() != Some(term) {
                    return LocalKeyVerification::Unreachable;
                }
                if keys::account_key_verifier_matches(&local, &server_verifier) {
                    let written = self.write_in_term(term, || {
                        self.write_sync(|sync| {
                            sync.insert(
                                "accountKeyVerifier".into(),
                                Value::from(server_verifier.as_str()),
                            );
                            sync.insert(ACCOUNT_KEY_CONFIRMED.into(), Value::Bool(true));
                        })
                    });
                    match written {
                        None => LocalKeyVerification::Unreachable,
                        Some(Err(error)) => {
                            tracing::warn!(
                                scope = "Account",
                                "could not persist accountKeyConfirmed: {error}"
                            );
                            LocalKeyVerification::Confirmed
                        }
                        Some(Ok(())) => LocalKeyVerification::Confirmed,
                    }
                } else {
                    tracing::warn!(
                        scope = "Account",
                        "local master key does not match confirmed server key; purging stale key"
                    );
                    let store = Arc::clone(&self.store);
                    match tokio::task::spawn_blocking(move || {
                        store.delete(SecureStoreKey::MasterKey)
                    })
                    .await
                    {
                        Ok(Ok(())) => {}
                        Ok(Err(error)) => tracing::error!(
                            scope = "Account",
                            "could not delete stale master key after mismatch: {error}"
                        ),
                        Err(error) => tracing::error!(
                            scope = "Account",
                            "stale master key delete task failed: {error}"
                        ),
                    }
                    let _ = self.write_in_term(term, || {
                        self.write_sync(|sync| {
                            sync.remove("accountKeyVerifier");
                            sync.remove(ACCOUNT_KEY_CONFIRMED);
                            sync.remove("recoveryPhraseConfirmed");
                        })
                    });
                    self.at_rest_keys.clear();
                    LocalKeyVerification::MismatchPurged
                }
            }
            LiveVerifier::Unconfigured => LocalKeyVerification::Unconfigured,
            LiveVerifier::NoSession | LiveVerifier::Unreachable => {
                LocalKeyVerification::Unreachable
            }
        }
    }
}
