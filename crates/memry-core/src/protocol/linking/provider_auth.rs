//! §3.10's `encryptedProviderAuth` block: the desktop's Google Calendar refresh tokens, sealed
//! for the new device exactly as the Electron desktop seals them
//! (`apps/desktop/src/main/calendar/google/provider-auth-transfer.ts`).
//!
//! **Soft-fail**, unlike the vault transfer: a block that fails here is dropped by the caller and
//! the link completes. The plaintext is opaque to the core; the desktop shell owns its JSON
//! (`{version:1, providers:[{provider:'google', accountId, refreshToken}]}`), because only the
//! desktop's OAuth client can use the tokens.
//!
//! The order of [`open_provider_auth`] is §3.9's: the version, then the confirm tag, and only then
//! the decrypt. The AAD and the tag both name the session, and the subkeys are the session's own
//! ephemeral agreement, so a block replayed into another session fails the tag.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use zeroize::Zeroizing;

use super::routes::EncryptedBlock;
use super::{
    LinkingError, LinkingSubkeys, confirm_mac, decode_b64, provider_auth_confirm_message,
    verify_confirm_mac,
};
use crate::crypto::sodium;

/// `PROVIDER_AUTH_AAD_PREFIX` plus the `:` separator (`provider-auth-transfer.ts:13`, `:41-42`).
pub const PROVIDER_AUTH_AAD_PREFIX: &str = "google-provider-auth-transfer-v1:";

/// `providerAuthVersion`, `z.literal(1)` (`packages/contracts/src/linking-api.ts`).
pub const PROVIDER_AUTH_VERSION: u64 = 1;

/// The block as it arrives on `complete`: all four fields, or none (§3.10).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProviderAuthBlock {
    pub sealed: EncryptedBlock,
    pub version: u64,
}

/// Why a block was not opened. Rust-only: the block is soft-fail, so the reason is logged and
/// never crosses the FFI.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ProviderAuthRefused {
    #[error("provider auth version {0} is not 1")]
    Version(u64),
    #[error(transparent)]
    Linking(#[from] LinkingError),
}

/// Seals `plaintext` for the new device (`encryptGoogleProviderAuthTransfer`).
pub fn seal_provider_auth(
    session_id: &str,
    plaintext: &[u8],
    subkeys: &LinkingSubkeys,
    nonce: &[u8],
) -> Result<ProviderAuthBlock, LinkingError> {
    let aad = format!("{PROVIDER_AUTH_AAD_PREFIX}{session_id}");
    let ciphertext =
        sodium::aead_encrypt(plaintext, Some(aad.as_bytes()), nonce, &subkeys.encryption)?;
    let ciphertext_b64 = BASE64_STANDARD.encode(ciphertext);
    let confirm = confirm_mac(
        &provider_auth_confirm_message(session_id, &ciphertext_b64)?,
        &subkeys.mac,
    )?;
    Ok(ProviderAuthBlock {
        sealed: EncryptedBlock {
            ciphertext_b64,
            nonce_b64: BASE64_STANDARD.encode(nonce),
            confirm_b64: BASE64_STANDARD.encode(confirm),
        },
        version: PROVIDER_AUTH_VERSION,
    })
}

/// Opens a block (`decryptGoogleProviderAuthTransfer`): version, confirm tag, then decrypt.
pub fn open_provider_auth(
    session_id: &str,
    block: &ProviderAuthBlock,
    subkeys: &LinkingSubkeys,
) -> Result<Zeroizing<Vec<u8>>, ProviderAuthRefused> {
    if block.version != PROVIDER_AUTH_VERSION {
        return Err(ProviderAuthRefused::Version(block.version));
    }
    let message = provider_auth_confirm_message(session_id, &block.sealed.ciphertext_b64)?;
    verify_confirm_mac(&message, &block.sealed.confirm_b64, &subkeys.mac)?;
    let ciphertext = decode_b64("encryptedProviderAuth", &block.sealed.ciphertext_b64)?;
    let nonce = decode_b64("encryptedProviderAuthNonce", &block.sealed.nonce_b64)?;
    let aad = format!("{PROVIDER_AUTH_AAD_PREFIX}{session_id}");
    sodium::aead_decrypt(
        &ciphertext,
        Some(aad.as_bytes()),
        &nonce,
        &subkeys.encryption,
    )
    .map_err(|error| LinkingError::from(error).into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SESSION: &str = "3f2a0c1e-0000-4000-8000-000000000001";

    fn subkeys(seed: u8) -> LinkingSubkeys {
        LinkingSubkeys {
            encryption: Zeroizing::new(vec![seed; 32]),
            mac: Zeroizing::new(vec![seed.wrapping_add(1); 32]),
            sas: Zeroizing::new(vec![0; 32]),
        }
    }

    fn sealed() -> ProviderAuthBlock {
        seal_provider_auth(SESSION, br#"{"version":1}"#, &subkeys(1), &[9u8; 24]).expect("seal")
    }

    #[test]
    fn a_sealed_block_opens_in_its_own_session() {
        let opened = open_provider_auth(SESSION, &sealed(), &subkeys(1)).expect("open");
        assert_eq!(opened.as_slice(), br#"{"version":1}"#);
    }

    /// The tag names the session, so a block replayed into another session is refused before
    /// any decrypt.
    #[test]
    fn a_block_replayed_into_another_session_fails_its_tag() {
        let replayed = open_provider_auth("another-session", &sealed(), &subkeys(1));
        assert_eq!(replayed, Err(LinkingError::ConfirmMacInvalid.into()));
    }

    #[test]
    fn a_tampered_ciphertext_or_other_keys_fail_the_tag() {
        let mut tampered = sealed();
        tampered.sealed.ciphertext_b64 = BASE64_STANDARD.encode([0u8; 40]);
        assert_eq!(
            open_provider_auth(SESSION, &tampered, &subkeys(1)),
            Err(LinkingError::ConfirmMacInvalid.into())
        );
        assert_eq!(
            open_provider_auth(SESSION, &sealed(), &subkeys(7)),
            Err(LinkingError::ConfirmMacInvalid.into())
        );
    }

    #[test]
    fn a_version_other_than_1_is_refused_before_the_tag() {
        let mut block = sealed();
        block.version = 2;
        assert_eq!(
            open_provider_auth(SESSION, &block, &subkeys(1)),
            Err(ProviderAuthRefused::Version(2))
        );
    }
}
