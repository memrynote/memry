//! In-memory crypto helper for the private protocol driver, never a device profile.

use std::fs::File;
use std::io::{self, Write};
use std::os::fd::AsFd;
use std::os::unix::fs::FileTypeExt;
use std::process::ExitCode;

use memry_core::crypto::{keys, recovery};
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
        _ => return Err("unknown operation".into()),
    }
    Ok(ExitCode::SUCCESS)
}

fn main() -> ExitCode {
    run().unwrap_or(ExitCode::FAILURE)
}
