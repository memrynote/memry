//! `decrypt-note.ts`: the body of a password-protected ("locked") note. Both layouts derive a
//! key-encrypting key from the Notes password with PBKDF2-HMAC-SHA256, unwrap the content key
//! with RFC 3394 AES key wrap and decrypt with AES-GCM; the plaintext is the gzipped protobuf an
//! unlocked note stores.
//!
//! - Envelope (current macOS and iOS): ZDATA is an NSKeyedArchive of an
//!   `ICCryptoEncryptionObject` (cipher version 2) holding the salt, iteration count, the
//!   wrapped 32-byte key and `ciphertext || IV[32] || tag[16]`; the archive's raw `metadata`
//!   bytes are the GCM additional data.
//! - Legacy: ZDATA is the ciphertext and the salt, iteration count, wrapped key, IV and tag sit
//!   in the ZCRYPTO* columns (AES-128).
//!
//! The password stays in the [`NoteDecryptor`], zeroed when it drops, and is never logged or
//! put in an error.

use std::collections::HashMap;
use std::collections::hash_map::Entry;

use aes::cipher::{Array, BlockCipherDecrypt, KeyInit};
use aes::{Aes128, Aes256};
use aes_gcm::AesGcm;
use aes_gcm::aead::AeadInOut;
use aes_gcm::aead::consts::{U12, U16, U32};
use sha2::Sha256;
use zeroize::Zeroizing;

use super::bplist::{Plist, is_binary_plist, parse_binary_plist, parse_keyed_archive_root};

const KEY_WRAP_IV: [u8; 8] = [0xa6; 8];
const ENVELOPE_CIPHER_VERSION: f64 = 2.0;
const ENVELOPE_IV_BYTES: usize = 32;
const ENVELOPE_TAG_BYTES: usize = 16;
const ENVELOPE_KEY_BYTES: usize = 32;
const LEGACY_KEY_BYTES: usize = 16;

/// The PBKDF2 rounds a note may ask for. Apple Notes uses tens of thousands; Electron ran any
/// count up to 2^31, minutes of work per crafted note that no cancel could stop. A larger
/// count reads as unreadable material.
pub(super) const MAX_ITERATIONS: f64 = 10_000_000.0;

/// The PBKDF2 rounds one decryptor runs over all its notes. A key is derived once per salt, and
/// a library's notes share a few, so this is hundreds of derivations at Apple's counts; a
/// library of crafted notes with distinct salts at [`MAX_ITERATIONS`] stops after one. A note
/// past the budget reads as unreadable material.
pub(super) const MAX_TOTAL_ROUNDS: u64 = 10_000_000;

/// `LockedNoteCrypto`: the legacy ZCRYPTO* columns.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct LegacyCrypto {
    pub salt: Vec<u8>,
    pub iterations: f64,
    pub wrapped_key: Vec<u8>,
    pub iv: Vec<u8>,
    pub tag: Vec<u8>,
}

/// Why a note stays locked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Locked {
    /// The key did not unwrap.
    WrongPassword,
    /// It did, but the body failed to authenticate, or the material is malformed.
    Unreadable,
}

/// `aesKeyUnwrap` (RFC 3394 §2.2.2); `None` when the integrity check fails (a wrong KEK).
pub(super) fn aes_key_unwrap(kek: &[u8], wrapped: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
    if wrapped.len() < 24 || !wrapped.len().is_multiple_of(8) {
        return None;
    }
    match kek.len() {
        16 => unwrap_with(&Aes128::new_from_slice(kek).ok()?, wrapped),
        32 => unwrap_with(&Aes256::new_from_slice(kek).ok()?, wrapped),
        _ => None,
    }
}

fn unwrap_with<C: BlockCipherDecrypt<BlockSize = U16>>(
    cipher: &C,
    wrapped: &[u8],
) -> Option<Zeroizing<Vec<u8>>> {
    let n = wrapped.len() / 8 - 1;
    let mut a: [u8; 8] = wrapped[..8].try_into().ok()?;
    let mut r = Zeroizing::new(wrapped[8..].to_vec());
    for j in (0..=5u64).rev() {
        for i in (1..=n).rev() {
            let t = (n as u64) * j + i as u64;
            let mut block = Array::<u8, U16>::default();
            block[..8].copy_from_slice(&(u64::from_be_bytes(a) ^ t).to_be_bytes());
            block[8..].copy_from_slice(&r[8 * (i - 1)..8 * i]);
            cipher.decrypt_block(&mut block);
            a.copy_from_slice(&block[..8]);
            r[8 * (i - 1)..8 * i].copy_from_slice(&block[8..]);
        }
    }
    (a == KEY_WRAP_IV).then_some(r)
}

/// `Envelope`: a cipher-version-2 `ICCryptoEncryptionObject`.
struct Envelope {
    salt: Vec<u8>,
    iterations: f64,
    wrapped_key: Vec<u8>,
    ciphertext: Vec<u8>,
    iv: Vec<u8>,
    tag: Vec<u8>,
    /// The raw metadata plist, the GCM additional data.
    aad: Vec<u8>,
}

/// `parseEnvelope`: `None` when `zdata` is not a supported envelope.
fn parse_envelope(zdata: &[u8]) -> Option<Envelope> {
    let root = parse_keyed_archive_root(zdata)?;
    let field = |key: &str| {
        root.iter()
            .find(|(held, _)| held == key)
            .and_then(|(_, value)| value.data())
    };
    let metadata = field("metadata")?;
    let unauthenticated = field("unauthenticatedMetadata")?;
    let wrapped_key = field("wrappedEncryptionKey")?;
    let encrypted = field("encryptedData")?;
    let meta = parse_binary_plist(metadata).ok()?;
    let passphrase = parse_binary_plist(unauthenticated).ok()?;
    if !matches!(meta, Plist::Dict(_)) || !matches!(passphrase, Plist::Dict(_)) {
        return None;
    }
    if meta.get("cipherVersion").and_then(Plist::number) != Some(ENVELOPE_CIPHER_VERSION) {
        return None;
    }
    let salt = passphrase.get("passphraseSalt").and_then(Plist::data)?;
    let iterations = passphrase
        .get("passphraseIterationCount")
        .and_then(Plist::number)?;
    let trailer = ENVELOPE_IV_BYTES + ENVELOPE_TAG_BYTES;
    if iterations.is_nan() || iterations <= 0.0 || encrypted.len() < trailer {
        return None;
    }
    let (ciphertext, rest) = encrypted.split_at(encrypted.len() - trailer);
    let (iv, tag) = rest.split_at(ENVELOPE_IV_BYTES);
    Some(Envelope {
        salt: salt.to_vec(),
        iterations,
        wrapped_key: wrapped_key.to_vec(),
        ciphertext: ciphertext.to_vec(),
        iv: iv.to_vec(),
        tag: tag.to_vec(),
        aad: metadata.to_vec(),
    })
}

/// `gcmDecrypt`: AES-128 or AES-256 by the key's length.
fn gcm_decrypt(
    key: &[u8],
    iv: &[u8],
    tag: &[u8],
    ciphertext: &[u8],
    aad: &[u8],
) -> Result<Vec<u8>, Locked> {
    fn open<C: AeadInOut + KeyInit>(
        key: &[u8],
        iv: &[u8],
        tag: &[u8],
        data: &[u8],
        aad: &[u8],
    ) -> Result<Vec<u8>, Locked> {
        let cipher = C::new_from_slice(key).map_err(|_| Locked::Unreadable)?;
        let nonce = iv.try_into().map_err(|_| Locked::Unreadable)?;
        let tag = tag.try_into().map_err(|_| Locked::Unreadable)?;
        let mut buffer = data.to_vec();
        cipher
            .decrypt_inout_detached(nonce, aad, buffer.as_mut_slice().into(), tag)
            .map_err(|_| Locked::Unreadable)?;
        Ok(buffer)
    }
    macro_rules! by_iv {
        ($aes:ty) => {
            match iv.len() {
                12 => open::<AesGcm<$aes, U12>>(key, iv, tag, ciphertext, aad),
                16 => open::<AesGcm<$aes, U16>>(key, iv, tag, ciphertext, aad),
                32 => open::<AesGcm<$aes, U32>>(key, iv, tag, ciphertext, aad),
                _ => Err(Locked::Unreadable),
            }
        };
    }
    match key.len() {
        ENVELOPE_KEY_BYTES => by_iv!(Aes256),
        LEGACY_KEY_BYTES => by_iv!(Aes128),
        _ => Err(Locked::Unreadable),
    }
}

/// A key and what it opens.
enum Sealed<'a> {
    Envelope(Envelope),
    Legacy(&'a LegacyCrypto, &'a [u8]),
}

/// `createNoteDecryptor`: the Notes password and the key-encrypting keys derived so far (notes
/// of one account usually share a salt, so PBKDF2 runs once per salt).
pub(super) struct NoteDecryptor {
    password: Zeroizing<String>,
    keks: HashMap<(usize, u32, Vec<u8>), Zeroizing<Vec<u8>>>,
    /// What is left of [`MAX_TOTAL_ROUNDS`].
    rounds_left: u64,
}

impl NoteDecryptor {
    pub(super) fn new(password: &str) -> Self {
        Self {
            password: Zeroizing::new(password.to_owned()),
            keks: HashMap::new(),
            rounds_left: MAX_TOTAL_ROUNDS,
        }
    }

    fn kek(&mut self, salt: &[u8], iterations: f64, len: usize) -> Option<&[u8]> {
        if iterations.fract() != 0.0 || !(1.0..=MAX_ITERATIONS).contains(&iterations) {
            return None;
        }
        let rounds = iterations as u32;
        let kek = match self.keks.entry((len, rounds, salt.to_vec())) {
            Entry::Occupied(known) => known.into_mut(),
            Entry::Vacant(slot) => {
                self.rounds_left = self.rounds_left.checked_sub(u64::from(rounds))?;
                let mut kek = Zeroizing::new(vec![0; len]);
                pbkdf2::pbkdf2_hmac::<Sha256>(self.password.as_bytes(), salt, rounds, &mut kek);
                slot.insert(kek)
            }
        };
        Some(kek.as_slice())
    }

    /// The content key, or why there is none.
    fn open<'a>(
        &mut self,
        zdata: &'a [u8],
        legacy: Option<&'a LegacyCrypto>,
    ) -> Result<(Zeroizing<Vec<u8>>, Sealed<'a>), Locked> {
        if is_binary_plist(zdata) {
            let envelope = parse_envelope(zdata).ok_or(Locked::Unreadable)?;
            let kek = self
                .kek(&envelope.salt, envelope.iterations, ENVELOPE_KEY_BYTES)
                .ok_or(Locked::Unreadable)?;
            let key = aes_key_unwrap(kek, &envelope.wrapped_key).ok_or(Locked::WrongPassword)?;
            return Ok((key, Sealed::Envelope(envelope)));
        }
        let legacy = legacy.ok_or(Locked::Unreadable)?;
        let kek = self
            .kek(&legacy.salt, legacy.iterations, LEGACY_KEY_BYTES)
            .ok_or(Locked::Unreadable)?;
        let key = aes_key_unwrap(kek, &legacy.wrapped_key).ok_or(Locked::WrongPassword)?;
        Ok((key, Sealed::Legacy(legacy, zdata)))
    }

    /// `canUnlock`: whether the key unwraps; no body is decrypted.
    pub(super) fn can_unlock(&mut self, zdata: &[u8], legacy: Option<&LegacyCrypto>) -> bool {
        self.open(zdata, legacy).is_ok()
    }

    /// `decrypt`: the gzipped body.
    pub(super) fn decrypt(
        &mut self,
        zdata: &[u8],
        legacy: Option<&LegacyCrypto>,
    ) -> Result<Vec<u8>, Locked> {
        let (key, sealed) = self.open(zdata, legacy)?;
        match sealed {
            Sealed::Envelope(envelope) => gcm_decrypt(
                &key,
                &envelope.iv,
                &envelope.tag,
                &envelope.ciphertext,
                &envelope.aad,
            ),
            Sealed::Legacy(legacy, ciphertext) => {
                gcm_decrypt(&key, &legacy.iv, &legacy.tag, ciphertext, &[])
            }
        }
    }
}
