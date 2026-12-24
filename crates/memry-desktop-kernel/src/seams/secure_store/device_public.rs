//! `<profile>/device-id.pub`: the public half of this device's signing key, left by
//! [`super::DeviceIdentityStore`] each time it serves, sets or adopts the key, so a process that cannot read the
//! keychain (the command line, #3552) writes local changes under this device: it builds the
//! core's `LocalDevice` from this file.
//!
//! **Format.** The 32-byte Ed25519 public key as standard base64 (padded), then `\n`. Not a
//! secret (the server and every device of the account hold it), and still mode 0600 like
//! `device-key`: `atomic_write` creates its temp file 0600, and a replaced file keeps its mode. A
//! new file in the profile: builds that do not know it ignore it.
//!
//! **When.** Every time the key is served (from the cache too), set or adopted, under the store's
//! work lock, which a delete holds while it removes the file: a removed file is never written back
//! for the deleted key. The file is read first and written only when it is missing or holds
//! another key, through `atomic_write`. A failed write is logged once per run and never fails the
//! read or the write of the key: the app's own writes need the key, not the file.
//!
//! **Read** ([`read`]) by the command line, which never mints a key. The file is a hint, not
//! proof that the key still exists: a key deleted outside this app leaves it behind.

use std::fs;
use std::io::{ErrorKind, Read};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use memry_core::api::auth::LocalDevice;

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

/// Why [`read`] has no device.
#[derive(Debug, thiserror::Error)]
pub enum DevicePublicError {
    /// No file: the app has not served this device's key on this profile yet.
    #[error("`{DEVICE_PUBLIC_FILE}` is missing")]
    Missing,
    #[error("`{DEVICE_PUBLIC_FILE}` cannot be read: {0}")]
    Unreadable(std::io::Error),
    /// Not one standard-base64 32-byte key.
    #[error("`{DEVICE_PUBLIC_FILE}` does not hold a device key")]
    Malformed,
}

/// The most [`read`] takes from the file.
const MAX_READ: u64 = 256;

/// The device whose public half [`publish`] left in `dir`. Writes nothing.
pub fn read(dir: &Path) -> Result<LocalDevice, DevicePublicError> {
    let mut text = String::new();
    // A key is 45 bytes; more is read only far enough to refuse it.
    let read = fs::File::open(dir.join(DEVICE_PUBLIC_FILE))
        .and_then(|file| file.take(MAX_READ + 1).read_to_string(&mut text));
    match read {
        Ok(len) if len as u64 > MAX_READ => return Err(DevicePublicError::Malformed),
        Ok(_) => {}
        Err(error) if error.kind() == ErrorKind::NotFound => {
            return Err(DevicePublicError::Missing);
        }
        Err(error) if error.kind() == ErrorKind::InvalidData => {
            return Err(DevicePublicError::Malformed);
        }
        Err(error) => return Err(DevicePublicError::Unreadable(error)),
    }
    let public = STANDARD
        .decode(text.trim_end())
        .map_err(|_| DevicePublicError::Malformed)?;
    LocalDevice::from_public_key(&public).map_err(|_| DevicePublicError::Malformed)
}

/// Removes the file with the key it names.
pub(super) fn unpublish(dir: &Path) -> std::io::Result<()> {
    match fs::remove_file(dir.join(DEVICE_PUBLIC_FILE)) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        other => other,
    }
}
