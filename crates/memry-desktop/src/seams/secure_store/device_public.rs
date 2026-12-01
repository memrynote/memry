//! `<profile>/device-id.pub`: the public half of this device's signing key, left by
//! [`super::DeviceIdentityStore`] each time it serves the key, so a process that cannot read the
//! keychain (the command line, #3552) writes local changes under this device: it builds the
//! core's `LocalDevice` from this file.
//!
//! **Format.** The 32-byte Ed25519 public key as standard base64 (padded), then `\n`. Not a
//! secret (the server and every device of the account hold it), and still mode 0600 like
//! `device-key`: `atomic_write` creates its temp file 0600, and a replaced file keeps its mode. A
//! new file in the profile: builds that do not know it ignore it.
//!
//! **When.** Every time the key is served, from the cache too. The file is read first and written
//! only when it is missing or holds another key, through `atomic_write`. A failed write is logged
//! once per run and never fails the read: the app's own writes need the key, not the file.

use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;

use crate::vault::fs_atomic::atomic_write;

pub const DEVICE_PUBLIC_FILE: &str = "device-id.pub";

/// Leaves the public half of `secret` (a libsodium 64-byte secret key, public half in the tail)
/// in `dir`. `warned` keeps a failing profile from logging on every read.
pub(super) fn publish(dir: &Path, secret: &[u8], warned: &AtomicBool) {
    let Some(public) = secret.get(32..64) else {
        return;
    };
    let text = format!("{}\n", STANDARD.encode(public)).into_bytes();
    let path = dir.join(DEVICE_PUBLIC_FILE);
    if fs::read(&path).is_ok_and(|held| held == text) {
        return;
    }
    if let Err(error) = atomic_write(&path, &text)
        && !warned.swap(true, Ordering::AcqRel)
    {
        tracing::warn!(
            scope = "DeviceIdentity",
            "`{DEVICE_PUBLIC_FILE}` could not be written, so the command line cannot write as \
             this device: {}",
            error.source
        );
    }
}

/// Removes the file with the key it names.
pub(super) fn unpublish(dir: &Path) -> std::io::Result<()> {
    match fs::remove_file(dir.join(DEVICE_PUBLIC_FILE)) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        other => other,
    }
}
