//! §3.10's `encryptedVaultTransfer` block: verify, then decrypt, then read.
//!
//! **Hard-fail, and that is the whole reason this file exists.** §3.10 makes
//! provider auth soft-fail — present and undecryptable is a warning, and a
//! client MAY ignore the block entirely, as this core does unless a desktop
//! shell opts in ([`super::provider_auth`]) — while a vault
//! transfer that is present and fails its MAC or its decrypt MUST fail the link
//! and clear the session. Absent is not a failure: the client proceeds with an
//! empty vault list.
//!
//! **The AAD asymmetry is real** (§3.10). The master key block carries **no**
//! associated data; this block carries `vault-transfer-v1:<sessionId>`. Getting
//! either one wrong produces a block the peer cannot open, with no other
//! symptom.

use serde_json::Value as Json;

use super::routes::EncryptedBlock;
use super::{
    LinkingError, LinkingSubkeys, decode_b64, vault_transfer_confirm_message, verify_confirm_mac,
};
use crate::crypto::sodium;
use crate::protocol::account::VaultSummary;

/// §3.10, `apps/desktop/src/main/sync/vault-transfer.ts:9`.
pub const VAULT_TRANSFER_AAD_PREFIX: &str = "vault-transfer-v1:";

/// The block's `version` field, `z.literal(1)`.
pub const VAULT_TRANSFER_VERSION: u64 = 1;

/// One row of the block, `{vaultUuid, itemCount?, createdAt?}`
/// (`apps/desktop/src/main/sync/vault-transfer.ts:11-15`): what the vault picker shows
/// (`vault-picker-step.tsx:139-142`). An approver that has no server list sends the id alone
/// (`collectVaultTransfer`, `vault-transfer.ts:43-47`). Not part of the FFI surface.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TransferredVault {
    pub summary: VaultSummary,
    /// `itemCount`, as the server counted it; `None` when the row carries none.
    pub item_count: Option<i64>,
    /// `createdAt`, epoch seconds; `None` when the row carries none.
    pub created_at: Option<i64>,
}

impl TransferredVault {
    /// A row that carries the id alone.
    pub fn id_only(id: String) -> Self {
        Self {
            summary: VaultSummary {
                id,
                name: None,
                encrypted_name: None,
                name_nonce: None,
                encrypted_icon: None,
                icon_nonce: None,
                icon_updated_at: None,
            },
            item_count: None,
            created_at: None,
        }
    }

    /// The row as the block carries it (`buildVaultTransfer`, `vault-transfer.ts:57-66`).
    pub(crate) fn to_json(&self) -> Json {
        let mut row = serde_json::json!({ "vaultUuid": self.summary.id });
        if let Some(count) = self.item_count {
            row["itemCount"] = count.into();
        }
        if let Some(created_at) = self.created_at {
            row["createdAt"] = created_at.into();
        }
        row
    }
}

/// Verifies `vaultTransferConfirm` and decrypts the block, §3.9's ordering.
///
/// The verify is first and there is no path past it, for the same structural
/// reason [`super::receive_master_key`] has none: a rule that must be
/// remembered is a rule that is eventually forgotten in a refactor.
///
/// Each row's summary is the [`VaultSummary`] `AuthSession::vaults` already
/// returns. §3.10 notes the transferred list is a copy of `GET /sync/vaults`,
/// so a shell's vault picker should not have to switch on which of the two
/// paths produced its list; the one thing the transfer adds is the initiator's
/// current vault when the server list is still empty, which is exactly
/// FR-021's first-vault default. `name` is `None` because the transfer carries
/// `vaultUuid`, `itemCount` and `createdAt` and no name at all.
pub fn open_vault_transfer(
    session_id: &str,
    block: &EncryptedBlock,
    subkeys: &LinkingSubkeys,
) -> Result<Vec<TransferredVault>, LinkingError> {
    let message = vault_transfer_confirm_message(session_id, &block.ciphertext_b64)?;
    verify_confirm_mac(&message, &block.confirm_b64, &subkeys.mac)?;

    let ciphertext = decode_b64("encryptedVaultTransfer", &block.ciphertext_b64)?;
    let nonce = decode_b64("encryptedVaultTransferNonce", &block.nonce_b64)?;
    let aad = format!("{VAULT_TRANSFER_AAD_PREFIX}{session_id}");
    let plaintext = sodium::aead_decrypt(
        &ciphertext,
        Some(aad.as_bytes()),
        &nonce,
        &subkeys.encryption,
    )?;

    read_vault_transfer(&plaintext)
}

fn read_vault_transfer(plaintext: &[u8]) -> Result<Vec<TransferredVault>, LinkingError> {
    let json: Json =
        serde_json::from_slice(plaintext).map_err(|_| LinkingError::InvalidVaultTransfer {
            what: "plaintext is not JSON".into(),
        })?;
    if json.get("version").and_then(Json::as_u64) != Some(VAULT_TRANSFER_VERSION) {
        return Err(LinkingError::InvalidVaultTransfer {
            what: "not version 1".into(),
        });
    }
    let rows = json.get("vaults").and_then(Json::as_array).ok_or_else(|| {
        LinkingError::InvalidVaultTransfer {
            what: "no vaults array".into(),
        }
    })?;

    rows.iter()
        .map(|row| {
            // A row whose id cannot be read fails the whole block, exactly as
            // `protocol::account::read_vaults` does: an unreadable row reported
            // as a shorter list is the failure that told an account holding
            // four vaults it had none.
            let id = row.get("vaultUuid").and_then(Json::as_str).ok_or_else(|| {
                LinkingError::InvalidVaultTransfer {
                    what: "a vault row carries no vaultUuid".into(),
                }
            })?;
            // The two counts only label the picker's rows: one that is not a
            // non-negative integer (`vault-transfer.ts:13-14`) reads as absent
            // and never fails the link.
            let count = |key: &str| row.get(key).and_then(Json::as_i64).filter(|n| *n >= 0);
            Ok(TransferredVault {
                item_count: count("itemCount"),
                created_at: count("createdAt"),
                ..TransferredVault::id_only(id.to_string())
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_rows_of_a_version_1_block_are_read() {
        let plaintext = br#"{"version":1,"vaults":[
            {"vaultUuid":"v1","itemCount":3,"createdAt":1700000000},
            {"vaultUuid":"v2"}
        ]}"#;
        assert_eq!(
            read_vault_transfer(plaintext).expect("rows"),
            vec![
                TransferredVault {
                    item_count: Some(3),
                    created_at: Some(1_700_000_000),
                    ..TransferredVault::id_only("v1".into())
                },
                TransferredVault::id_only("v2".into()),
            ]
        );
    }

    /// The counts label rows and nothing else: a count that is not one reads as
    /// absent, and the row still links.
    #[test]
    fn a_count_that_is_not_one_reads_as_absent() {
        let plaintext = br#"{"version":1,"vaults":[
            {"vaultUuid":"v1","itemCount":-1,"createdAt":"yesterday"},
            {"vaultUuid":"v2","itemCount":1.5,"createdAt":null}
        ]}"#;
        assert_eq!(
            read_vault_transfer(plaintext).expect("rows"),
            vec![
                TransferredVault::id_only("v1".into()),
                TransferredVault::id_only("v2".into()),
            ]
        );
    }

    /// What the Rust approver seals reads back unchanged, ids alone included.
    #[test]
    fn a_row_reads_back_as_it_was_written() {
        let rows = vec![
            TransferredVault {
                item_count: Some(0),
                created_at: Some(1_700_000_000),
                ..TransferredVault::id_only("v1".into())
            },
            TransferredVault::id_only("v2".into()),
        ];
        let plaintext = serde_json::json!({
            "version": VAULT_TRANSFER_VERSION,
            "vaults": rows.iter().map(TransferredVault::to_json).collect::<Vec<_>>(),
        })
        .to_string();
        assert_eq!(
            read_vault_transfer(plaintext.as_bytes()).expect("rows"),
            rows
        );
    }

    /// The three ways the plaintext can be wrong are three refusals, and none
    /// of them is an empty vault list.
    #[test]
    fn a_block_that_cannot_be_read_is_never_an_empty_vault_list() {
        for plaintext in [
            &b"{"[..],
            &br#"{"version":2,"vaults":[]}"#[..],
            &br#"{"version":1}"#[..],
            &br#"{"version":1,"vaults":[{"itemCount":3}]}"#[..],
        ] {
            assert!(
                matches!(
                    read_vault_transfer(plaintext),
                    Err(LinkingError::InvalidVaultTransfer { .. })
                ),
                "{plaintext:?} must not read as an empty list"
            );
        }
    }
}
