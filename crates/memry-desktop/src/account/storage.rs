//! The account's server storage use (`ipc/sync-core-handlers.ts:318-328`): `GET /sync/storage`,
//! which reports byte totals the server already holds for the account's ciphertext, so nothing
//! about the vault's content leaves the device.

use serde::Serialize;

use super::{AccountError, AccountService};
use crate::billing::entitlement::EntitlementCache;

/// Electron's `StorageBreakdownResult` (`packages/contracts/src/ipc-sync-ops.ts`), in bytes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct StorageBreakdown {
    pub used: i64,
    pub limit: i64,
    pub breakdown: StorageCategories,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct StorageCategories {
    pub notes: i64,
    pub attachments: i64,
    pub crdt: i64,
    pub other: i64,
}

impl AccountService {
    /// `GET_STORAGE_BREAKDOWN`. `None` for a cached plan known to be unpaid (the server answers
    /// 402 there; an unknown plan still asks) and for an install with no usable access token. A
    /// server error is an error, as Electron's `getFromServer` throws.
    pub async fn storage_breakdown(&self) -> Result<Option<StorageBreakdown>, AccountError> {
        let cached = EntitlementCache::new(self.config.clone()).get();
        if cached.is_some_and(|entitlement| !entitlement.is_paid) {
            return Ok(None);
        }
        if self.access_token_if_signed_in().await.is_none() {
            return Ok(None);
        }
        let usage = self.session.storage().await?;
        Ok(Some(StorageBreakdown {
            used: usage.used,
            limit: usage.limit,
            breakdown: StorageCategories {
                notes: usage.notes,
                attachments: usage.attachments,
                crdt: usage.crdt,
                other: usage.other,
            },
        }))
    }
}
