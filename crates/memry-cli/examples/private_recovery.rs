//! In-memory crypto helper for the private protocol driver, never a device profile.

use std::fs::File;
use std::io::{self, Write};
use std::os::fd::AsFd;
use std::os::unix::fs::FileTypeExt;
use std::process::ExitCode;

use memry_core::crypto::{keys, recovery, sodium};
use memry_core::protocol::linking::{self, routes::EncryptedBlock, transfer};
use serde_json::json;

fn run() -> Result<ExitCode, Box<dyn std::error::Error>> {
    let mut output = File::from(io::stdout().as_fd().try_clone_to_owned()?);
    let kind = output.metadata()?.file_type();
    if !kind.is_socket() && !kind.is_fifo() {
        return Err("expected a private pipe".into());
    }

    match std::env::args().nth(1).as_deref() {
        Some("create") => {
            let phrase = recovery::generate_phrase();
            let salt = keys::generate_kdf_salt();
            let seed = recovery::phrase_to_seed(&phrase)?;
            let master = keys::derive_master_key(seed.as_slice(), &salt)?;
            serde_json::to_writer(
                output,
                &json!({
                    "phrase": phrase.as_str(),
                    "kdfSalt": keys::base64_encode(&salt),
                    "keyVerifier": keys::account_key_verifier(&master)?,
                }),
            )?;
        }
        Some("recover") => {
            let [phrase, salt, verifier]: [String; 3] = serde_json::from_reader(io::stdin())?;
            let seed = recovery::phrase_to_seed(&phrase)?;
            let master = keys::derive_master_key(seed.as_slice(), &keys::base64_decode(&salt)?)?;
            let local = keys::account_key_verifier(&master)?;
            if !keys::account_key_verifier_matches(&local, &verifier) {
                return Ok(ExitCode::from(2));
            }
            output.write_all(&keys::derive_vault_key(&master)?)?;
        }
        Some("invite") => {
            let (public, secret) = linking::ephemeral_keypair()?;
            serde_json::to_writer(
                output,
                &[keys::base64_encode(&public), keys::base64_encode(&secret)],
            )?;
        }
        Some("scan") => {
            let [id, initiator, secret]: [String; 3] = serde_json::from_reader(io::stdin())?;
            let (public, private) = linking::ephemeral_keypair()?;
            let shared = linking::shared_secret(&private, &keys::base64_decode(&initiator)?)?;
            let subkeys = linking::derive_subkeys(&shared)?;
            let public = keys::base64_encode(&public);
            let secret = linking::decode_linking_secret(&secret)?;
            let proof = linking::linking_proof_message(&id, &public)?;
            let confirm = linking::scan_confirm_message(&id, &initiator, &public)?;
            serde_json::to_writer(
                output,
                &json!({
                    "secret": keys::base64_encode(&private),
                    "code": linking::sas_code_from_key(&subkeys.sas)?,
                    "scan": {
                        "newDevicePublicKey": public,
                        "newDeviceConfirm": keys::base64_encode(&linking::confirm_mac(&proof, &subkeys.mac)?),
                        "scanConfirm": keys::base64_encode(&linking::scan_mac(&confirm, &secret)?),
                        "scanProof": keys::base64_encode(&linking::scan_mac(&proof, &secret)?)
                    }
                }),
            )?;
        }
        Some("approve") => {
            let [id, private, public, confirm, phrase, salt, vault]: [String; 7] =
                serde_json::from_reader(io::stdin())?;
            let shared = linking::shared_secret(
                &keys::base64_decode(&private)?,
                &keys::base64_decode(&public)?,
            )?;
            let subkeys = linking::derive_subkeys(&shared)?;
            let proof = linking::linking_proof_message(&id, &public)?;
            linking::verify_confirm_mac(&proof, &confirm, &subkeys.mac)?;
            let seed = recovery::phrase_to_seed(&phrase)?;
            let master = keys::derive_master_key(seed.as_slice(), &keys::base64_decode(&salt)?)?;
            let (block, tag) =
                linking::send_master_key(&id, &master, &subkeys, &sodium::random_bytes(24))?;
            let nonce = sodium::random_bytes(24);
            let aad = format!("{}{id}", transfer::VAULT_TRANSFER_AAD_PREFIX);
            let body = json!({"version": transfer::VAULT_TRANSFER_VERSION, "vaults": [{"vaultUuid": vault}]});
            let sealed = keys::base64_encode(&sodium::aead_encrypt(
                body.to_string().as_bytes(),
                Some(aad.as_bytes()),
                &nonce,
                &subkeys.encryption,
            )?);
            let message = linking::vault_transfer_confirm_message(&id, &sealed)?;
            serde_json::to_writer(
                output,
                &json!({
                    "code": linking::sas_code_from_key(&subkeys.sas)?,
                    "approval": {
                        "sessionId": id,
                        "encryptedMasterKey": block.encrypted_master_key_b64,
                        "encryptedKeyNonce": block.encrypted_key_nonce_b64,
                        "keyConfirm": keys::base64_encode(&tag),
                        "encryptedVaultTransfer": sealed,
                        "encryptedVaultTransferNonce": keys::base64_encode(&nonce),
                        "vaultTransferConfirm": keys::base64_encode(&linking::confirm_mac(&message, &subkeys.mac)?),
                        "vaultTransferVersion": transfer::VAULT_TRANSFER_VERSION
                    }
                }),
            )?;
        }
        Some("open") => {
            let [
                id,
                private,
                public,
                key,
                nonce,
                tag,
                vaults,
                vault_nonce,
                vault_tag,
                verifier,
            ]: [String; 10] = serde_json::from_reader(io::stdin())?;
            let shared = linking::shared_secret(
                &keys::base64_decode(&private)?,
                &keys::base64_decode(&public)?,
            )?;
            let subkeys = linking::derive_subkeys(&shared)?;
            let block = linking::MasterKeyBlock {
                encrypted_master_key_b64: key,
                encrypted_key_nonce_b64: nonce,
            };
            let master = linking::receive_master_key(&id, &block, &tag, &subkeys)?;
            if !keys::account_key_verifier_matches(&keys::account_key_verifier(&master)?, &verifier)
            {
                return Ok(ExitCode::from(2));
            }
            let transfer = EncryptedBlock {
                ciphertext_b64: vaults,
                nonce_b64: vault_nonce,
                confirm_b64: vault_tag,
            };
            let opened = linking::open_vault_transfer(&id, &transfer, &subkeys)?;
            serde_json::to_writer(
                output,
                &opened
                    .into_iter()
                    .map(|row| row.summary.id)
                    .collect::<Vec<_>>(),
            )?;
        }
        _ => return Err("unknown operation".into()),
    }
    Ok(ExitCode::SUCCESS)
}

fn main() -> ExitCode {
    run().unwrap_or(ExitCode::FAILURE)
}
