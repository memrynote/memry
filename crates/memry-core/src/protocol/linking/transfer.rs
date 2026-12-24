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
use crate::crypto::vault_name::{self, VaultText};
use crate::crypto::{keys, sodium};
use crate::protocol::account::VaultSummary;

/// §3.10, `apps/desktop/src/main/sync/vault-transfer.ts:9`.
pub const VAULT_TRANSFER_AAD_PREFIX: &str = "vault-transfer-v1:";

/// The block's `version` field, `z.literal(1)`.
pub const VAULT_TRANSFER_VERSION: u64 = 1;

/// The longest `encryptedName` and `nameNonce` a row may carry: the server's own caps on
/// `POST /sync/vaults` (`apps/sync-server/src/routes/sync.ts:104-105`). A longer one reads as
/// no name.
const MAX_ENCRYPTED_NAME_CHARS: usize = 2048;
const MAX_NAME_NONCE_CHARS: usize = 128;

/// One row of the block, `{vaultUuid, itemCount?, createdAt?, encryptedName?, nameNonce?}`
/// (`apps/desktop/src/main/sync/vault-transfer.ts`): what the vault picker shows. The name
/// travels as the server holds it, sealed under the vault key (chapter 04 §4.15), and
/// [`open_names`] opens it on the new device. An approver that has no server list sends the id
/// alone (`collectVaultTransfer`). Not part of the FFI surface.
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
        if let (Some(sealed), Some(nonce)) =
            (&self.summary.encrypted_name, &self.summary.name_nonce)
        {
            row["encryptedName"] = sealed.as_str().into();
            row["nameNonce"] = nonce.as_str().into();
        }
        row
    }
}

/// Opens each row's sealed name with the account's master key, which the new device holds once
/// §3.9 is done, into `summary.name`. A name that does not open stays `None`, the row keeps its
/// count and id label, and the link goes on. Returns the ids of the rows whose name did not
/// open, for the caller's log; a name itself never reaches a log.
pub fn open_names(rows: &mut [TransferredVault], master_key: &[u8]) -> Vec<String> {
    let vault_key = keys::derive_vault_key(master_key).ok();
    let mut unreadable = Vec::new();
    for row in rows {
        let summary = &mut row.summary;
        let (Some(sealed), Some(nonce)) = (&summary.encrypted_name, &summary.name_nonce) else {
            continue;
        };
        summary.name = vault_key
            .as_ref()
            .and_then(|key| vault_name::open(VaultText::Name, key, &summary.id, sealed, nonce));
        if summary.name.is_none() {
            unreadable.push(summary.id.clone());
        }
    }
    unreadable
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
/// FR-021's first-vault default. `name` is `None`: the row carries the name
/// sealed, and [`open_names`] opens it.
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
            // The sealed name is optional too: an older approver sends none, and
            // one that is not a string within the server's caps reads as absent.
            let text = |key: &str, max: usize| {
                row.get(key)
                    .and_then(Json::as_str)
                    .filter(|s| !s.is_empty() && s.len() <= max)
                    .map(str::to_owned)
            };
            let sealed = text("encryptedName", MAX_ENCRYPTED_NAME_CHARS)
                .zip(text("nameNonce", MAX_NAME_NONCE_CHARS));
            let mut vault = TransferredVault {
                item_count: count("itemCount"),
                created_at: count("createdAt"),
                ..TransferredVault::id_only(id.to_string())
            };
            (vault.summary.encrypted_name, vault.summary.name_nonce) = sealed.unzip();
            Ok(vault)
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

    const MASTER: [u8; 32] = [9u8; 32];

    /// A row whose name the approver sealed for `id` under [`MASTER`].
    fn named(id: &str, name: &str) -> TransferredVault {
        let sealed = crate::api::crypto::encrypt_vault_name(&MASTER, id, name).expect("seal");
        let mut row = TransferredVault::id_only(id.into());
        row.summary.encrypted_name = Some(sealed.ciphertext);
        row.summary.name_nonce = Some(sealed.nonce);
        row
    }

    fn sealed_block(rows: &[TransferredVault]) -> String {
        serde_json::json!({
            "version": VAULT_TRANSFER_VERSION,
            "vaults": rows.iter().map(TransferredVault::to_json).collect::<Vec<_>>(),
        })
        .to_string()
    }

    /// The names the approver sealed open on the new device under the account's key.
    #[test]
    fn a_sealed_name_crosses_and_opens_with_the_master_key() {
        let block = sealed_block(&[named("v1", "Work"), named("v2", "Ev 🏠")]);
        let mut rows = read_vault_transfer(block.as_bytes()).expect("rows");
        assert!(
            rows.iter().all(|r| r.summary.name.is_none()),
            "sealed until opened"
        );
        assert!(open_names(&mut rows, &MASTER).is_empty());
        let names: Vec<_> = rows.iter().map(|r| r.summary.name.as_deref()).collect();
        assert_eq!(names, [Some("Work"), Some("Ev 🏠")]);
    }

    /// An approver from before names sends none: the rows read and stay unnamed.
    #[test]
    fn an_approver_that_sends_no_names_leaves_the_rows_unnamed() {
        let plaintext = br#"{"version":1,"vaults":[
            {"vaultUuid":"v1","itemCount":3,"createdAt":1700000000},
            {"vaultUuid":"v2"}
        ]}"#;
        let mut rows = read_vault_transfer(plaintext).expect("rows");
        assert!(open_names(&mut rows, &MASTER).is_empty());
        assert!(rows.iter().all(|r| r.summary.name.is_none()));
        assert_eq!(rows[0].item_count, Some(3));
    }

    /// A name sealed for another vault, under another key, or not a name at all
    /// reads as no name; the block still reads and the other rows keep theirs.
    #[test]
    fn a_name_that_does_not_open_falls_back_without_failing_the_block() {
        let mut swapped = named("v1", "Work");
        swapped.summary.id = "v2".into();
        let mut garbage = TransferredVault::id_only("v3".into());
        garbage.summary.encrypted_name = Some("not base64!".into());
        garbage.summary.name_nonce = Some("AAAA".into());
        let block = sealed_block(&[swapped, garbage, named("v4", "Home")]);
        let mut rows = read_vault_transfer(block.as_bytes()).expect("the block reads");
        assert_eq!(open_names(&mut rows, &MASTER), ["v2", "v3"]);
        let names: Vec<_> = rows.iter().map(|r| r.summary.name.as_deref()).collect();
        assert_eq!(names, [None, None, Some("Home")]);

        let mut rows = read_vault_transfer(block.as_bytes()).expect("the block reads");
        assert_eq!(
            open_names(&mut rows, &[1u8; 32]).len(),
            3,
            "another account's key"
        );
    }

    /// A sealed name past the server's caps, or half of a pair, is no name.
    #[test]
    fn a_sealed_name_over_the_caps_or_without_its_nonce_is_dropped() {
        let long = "A".repeat(MAX_ENCRYPTED_NAME_CHARS + 1);
        let plaintext = serde_json::json!({"version": 1, "vaults": [
            {"vaultUuid": "v1", "encryptedName": long, "nameNonce": "AAAA"},
            {"vaultUuid": "v2", "encryptedName": "AAAA"},
            {"vaultUuid": "v3", "encryptedName": 7, "nameNonce": "AAAA"},
        ]})
        .to_string();
        let rows = read_vault_transfer(plaintext.as_bytes()).expect("rows");
        assert!(
            rows.iter()
                .all(|r| r.summary.encrypted_name.is_none() && r.summary.name_nonce.is_none())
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
