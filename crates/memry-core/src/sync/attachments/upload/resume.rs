//! Resumable upload session store, in memory and optionally encrypted on disk.
//!
//! When an upload fails on a transient network error (transport, 429, 5xx),
//! keeping `(session_id, attachment_id, file_key, nonces, summary, chunk_urls,
//! direct_chunks)` lets the next retry query `GET /sync/attachments/upload/:id`
//! and send only the missing chunks instead of cancelling and restarting from
//! chunk 0.
//!
//! On disk, every sidecar is `nonce(24) ‖ XChaCha20-Poly1305(vault_key, json)`
//! with `0o600` permissions, written atomically via temp file + sync + rename.
//! No plaintext file key, nonce, filename, or chunk hash ever reaches disk.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File, Metadata};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use zeroize::{Zeroize, Zeroizing};

use super::super::resume::private_file;
use super::super::transfer::TransferError;
use crate::crypto::sodium;
use crate::protocol::attachment_stream::FramerSummary;
use crate::protocol::attachment_upload::DirectChunk;
use crate::protocol::attachments::hex_sha256;

const RESUME_VERSION: u32 = 1;
const NONCE_LEN: usize = 24;
const MAX_CACHED_SESSIONS: usize = 64;
/// Server upload session TTL (24h): disk sidecars older than this are swept.
const SIDECAR_TTL: Duration = Duration::from_secs(24 * 60 * 60);
/// Orphaned temp files older than 1h are swept.
const TMP_TTL: Duration = Duration::from_secs(60 * 60);
/// Safety margin before server expiry so a retry never races expiry.
pub(super) const EXPIRY_MARGIN_SECS: i64 = 60;

/// Everything needed to resume an interrupted upload session.
#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ResumableUpload {
    pub(super) version: u32,
    pub(super) vault_id: String,
    pub(super) filename: String,
    pub(super) file_stamp: Option<String>,
    pub(super) file_size: u64,
    pub(super) session_id: String,
    pub(super) attachment_id: String,
    pub(super) expires_at: i64,
    pub(super) file_key_hex: String,
    pub(super) nonces_hex: Vec<String>,
    pub(super) summary: FramerSummary,
    pub(super) chunk_urls: HashMap<String, String>,
    pub(super) direct_chunks: Vec<DirectChunk>,
}

impl Drop for ResumableUpload {
    fn drop(&mut self) {
        self.file_key_hex.zeroize();
        for nonce in &mut self.nonces_hex {
            nonce.zeroize();
        }
    }
}

pub(super) struct DecodedKeys {
    pub(super) file_key: Zeroizing<Vec<u8>>,
    pub(super) nonces: Vec<Vec<u8>>,
}

impl ResumableUpload {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn new(
        vault_id: String,
        filename: String,
        file_stamp: Option<String>,
        session_id: String,
        attachment_id: String,
        expires_at: i64,
        file_key: &[u8],
        nonces: &[Vec<u8>],
        summary: FramerSummary,
        chunk_urls: HashMap<String, String>,
        direct_chunks: Vec<DirectChunk>,
    ) -> Self {
        Self {
            version: RESUME_VERSION,
            vault_id,
            filename,
            file_stamp,
            file_size: summary.size,
            session_id,
            attachment_id,
            expires_at,
            file_key_hex: hex::encode(file_key),
            nonces_hex: nonces.iter().map(hex::encode).collect(),
            summary,
            chunk_urls,
            direct_chunks,
        }
    }

    pub(super) fn decode_keys(&self) -> Option<DecodedKeys> {
        let file_key = Zeroizing::new(hex::decode(&self.file_key_hex).ok()?);
        if file_key.len() != 32 {
            return None;
        }
        let nonces = self
            .nonces_hex
            .iter()
            .map(|h| {
                let bytes = hex::decode(h).ok()?;
                (bytes.len() == NONCE_LEN).then_some(bytes)
            })
            .collect::<Option<Vec<_>>>()?;
        if nonces.len() != self.summary.chunks.len() {
            return None;
        }
        Some(DecodedKeys { file_key, nonces })
    }

    pub(super) fn is_expired(&self, now_secs: i64) -> bool {
        now_secs >= self.expires_at.saturating_sub(EXPIRY_MARGIN_SECS)
    }
}

/// Process-local + optional on-disk encrypted store of interrupted upload sessions.
#[derive(Default)]
pub(crate) struct UploadResumeStore {
    sessions: Mutex<HashMap<String, ResumableUpload>>,
    dir: Option<PathBuf>,
}

impl UploadResumeStore {
    pub(crate) fn set_dir(&mut self, dir: PathBuf) {
        self.dir = Some(dir);
    }

    pub(super) fn load(&self, key: &str, vault_key: &[u8]) -> Option<ResumableUpload> {
        if let Some(found) = self
            .sessions
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(key)
            .cloned()
        {
            return Some(found);
        }
        let dir = self.dir.as_ref()?;
        let path = sidecar_path(dir, key);
        let raw = fs::read(&path).ok()?;
        if raw.len() <= NONCE_LEN {
            let _ = fs::remove_file(&path);
            return None;
        }
        let (nonce, ciphertext) = raw.split_at(NONCE_LEN);
        let aad = sidecar_aad(key);
        let plaintext = match sodium::aead_decrypt(ciphertext, Some(&aad), nonce, vault_key) {
            Ok(bytes) => bytes,
            Err(_) => {
                let _ = fs::remove_file(&path);
                return None;
            }
        };
        let parsed: ResumableUpload = match serde_json::from_slice(&plaintext) {
            Ok(entry) => entry,
            Err(_) => {
                let _ = fs::remove_file(&path);
                return None;
            }
        };
        if parsed.version != RESUME_VERSION {
            let _ = fs::remove_file(&path);
            return None;
        }
        Some(parsed)
    }

    pub(super) fn save(&self, key: String, entry: ResumableUpload, vault_key: &[u8]) {
        let now = now_secs();
        let mut evicted = Vec::new();
        {
            let mut guard = self.sessions.lock().unwrap_or_else(PoisonError::into_inner);
            guard.retain(|k, v| {
                if v.is_expired(now) {
                    evicted.push(k.clone());
                    false
                } else {
                    true
                }
            });
            if guard.len() >= MAX_CACHED_SESSIONS
                && !guard.contains_key(&key)
                && let Some(oldest) = guard
                    .iter()
                    .min_by_key(|(_, v)| v.expires_at)
                    .map(|(k, _)| k.clone())
            {
                guard.remove(&oldest);
                evicted.push(oldest);
            }
            guard.insert(key.clone(), entry.clone());
        }
        if let Some(dir) = &self.dir {
            for old_key in evicted {
                let _ = fs::remove_file(sidecar_path(dir, &old_key));
            }
            sweep_expired_dir(dir);
            let _ = write_encrypted(dir, &key, &entry, vault_key);
        }
    }

    pub(super) fn remove(&self, key: &str) {
        self.sessions
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(key);
        if let Some(dir) = &self.dir {
            let _ = fs::remove_file(sidecar_path(dir, key));
        }
    }
}

/// Stable per-file slot key distinguishing concurrent uploads of same-named
/// files in different vault folders while still matching an in-place rewrite
/// of the same file.
pub(super) fn slot_key(vault_id: &str, filename: &str, metadata: &Metadata) -> String {
    #[cfg(unix)]
    let id = std::os::unix::fs::MetadataExt::ino(metadata).to_string();
    #[cfg(not(unix))]
    let id = metadata
        .created()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos().to_string())
        .unwrap_or_default();
    format!("{vault_id}\0{filename}\0{id}")
}

/// Merges direct-to-R2 chunk receipts from prior and current attempts without
/// duplicates, sorted by chunk index.
pub(super) fn merge_direct_chunks(
    existing: &[DirectChunk],
    added: Vec<DirectChunk>,
) -> Vec<DirectChunk> {
    let mut by_index: BTreeMap<u32, DirectChunk> = existing
        .iter()
        .cloned()
        .map(|chunk| (chunk.i, chunk))
        .collect();
    for chunk in added {
        by_index.insert(chunk.i, chunk);
    }
    by_index.into_values().collect()
}

/// Verifies on disk that the file's total length and every already-uploaded
/// chunk's plaintext SHA-256 still match `summary`, without re-encrypting.
/// Catches modifications even on filesystems with coarse mtime granularity.
pub(super) fn verify_landed_chunks(
    file: &File,
    summary: &FramerSummary,
    landed: &HashSet<u32>,
) -> Result<bool, TransferError> {
    if file.metadata()?.len() != summary.size {
        return Ok(false);
    }
    let mut indices: Vec<u32> = landed.iter().copied().collect();
    indices.sort_unstable();
    let mut reader = file;
    let mut buf = Vec::new();
    for index in indices {
        let Some(chunk) = summary.chunks.get(index as usize) else {
            return Ok(false);
        };
        let last = index as usize + 1 == summary.chunks.len();
        let wanted = chunk.size + u64::from(last);
        reader.seek(SeekFrom::Start(u64::from(index) * summary.chunk_size))?;
        buf.clear();
        buf.reserve(wanted as usize);
        reader.take(wanted).read_to_end(&mut buf)?;
        if buf.len() as u64 != chunk.size || hex_sha256(&buf) != chunk.hash {
            return Ok(false);
        }
    }
    Ok(true)
}

pub(super) fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

fn sidecar_path(dir: &Path, key: &str) -> PathBuf {
    dir.join(format!("{}.mryup", hex_sha256(key.as_bytes())))
}

/// Domain-separated AEAD AAD binding each sidecar ciphertext to its slot key.
fn sidecar_aad(key: &str) -> Vec<u8> {
    format!(
        "memry:upload-resume:v{RESUME_VERSION}:{}",
        hex_sha256(key.as_bytes())
    )
    .into_bytes()
}

fn sweep_expired_dir(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let ttl = if name.ends_with(".mryup") {
            SIDECAR_TTL
        } else if name.ends_with(".tmp") {
            TMP_TTL
        } else {
            continue;
        };
        let stale = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age >= ttl);
        if stale {
            let _ = fs::remove_file(&path);
        }
    }
}

fn write_encrypted(
    dir: &Path,
    key: &str,
    entry: &ResumableUpload,
    vault_key: &[u8],
) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    let path = sidecar_path(dir, key);
    let json = Zeroizing::new(serde_json::to_vec(entry).map_err(io::Error::other)?);
    let nonce = sodium::random_bytes(NONCE_LEN);
    let aad = sidecar_aad(key);
    let ciphertext = sodium::aead_encrypt(&json, Some(&aad), &nonce, vault_key)
        .map_err(|e| io::Error::other(e.to_string()))?;
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(format!(".{}.tmp", hex::encode(sodium::random_bytes(8))));
    let tmp = PathBuf::from(tmp);
    let result = (|| -> io::Result<()> {
        let mut file = private_file(&tmp, false)?;
        file.write_all(&nonce)?;
        file.write_all(&ciphertext)?;
        file.sync_all()
    })()
    .and_then(|()| fs::rename(&tmp, &path));
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}
