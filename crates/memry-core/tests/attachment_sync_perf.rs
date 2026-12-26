//! Regression tests for attachment sync concurrency, resumable uploads,
//! single-pass framing, and parallel chunk downloads.
//!
//! All assertions are deterministic counts (requests, tokens, concurrency
//! barriers, bytes, SHA-256 hashes) — never wall-clock upper bounds.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use memry_core::api::errors::{StorageError, TransportError};
use memry_core::crypto::sodium;
use memry_core::domain::notes::{self, NewNote};
use memry_core::protocol::account::DeviceSigner;
use memry_core::protocol::attachments::{AttachmentError, SignerResolver};
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::storage::{Db, open_data};
use memry_core::sync::attachments::download::DownloadTarget;
use memry_core::sync::attachments::outbox::drain_uploads;
use memry_core::sync::attachments::queue::VaultFiles;
use memry_core::sync::attachments::resume;
use memry_core::sync::attachments::store::upload_queue;
use memry_core::sync::attachments::transfer::{AttachmentTransfer, TransferError};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::Barrier;
use zeroize::Zeroizing;

const VAULT_ID: &str = "test-vault";
const DEVICE_ID: &str = "dev-test";
const MIB: usize = 1024 * 1024;

#[derive(Default, Clone)]
struct ServerConfig {
    serve_presign: bool,
    upload_session_limit: Option<usize>,
    drop_once_url_contains: Option<String>,
    /// Once `r2_puts >= N`, drop every subsequent R2 or Worker chunk PUT.
    drop_after_r2_puts: Option<usize>,
    corrupt_response_suffix: Option<String>,
    /// Optional barrier held inside chunk GETs to deterministically prove
    /// N-way concurrent downloads without any sleeps or wall-clock assumptions.
    chunk_get_barrier: Option<Arc<Barrier>>,
}

struct SessionState {
    session_id: String,
    attachment_id: String,
    chunk_hashes: Vec<String>,
    uploaded_chunks: HashSet<u32>,
    cancelled: bool,
}

#[derive(Default)]
struct ServerInner {
    config: ServerConfig,
    next_session_seq: u64,
    upload_session_tokens: usize,
    sessions: HashMap<String, SessionState>,
    chunks: HashMap<String, Vec<u8>>,
    manifests: HashMap<String, Value>,
    by_route: BTreeMap<String, usize>,
    chunk_puts: Vec<u32>,
    chunk_gets: Vec<String>,
    r2_puts: usize,
    dropped_once: bool,
}

struct MockAttachmentServer {
    inner: Mutex<ServerInner>,
    in_flight_gets: AtomicUsize,
    max_in_flight_gets: AtomicUsize,
}

impl MockAttachmentServer {
    fn new(config: ServerConfig) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(ServerInner {
                config,
                next_session_seq: 1,
                ..ServerInner::default()
            }),
            in_flight_gets: AtomicUsize::new(0),
            max_in_flight_gets: AtomicUsize::new(0),
        })
    }

    fn set_config(&self, config: ServerConfig) {
        let mut s = self.inner.lock().unwrap();
        s.config = config;
        s.dropped_once = false;
    }

    fn reset_counts(&self) {
        let mut s = self.inner.lock().unwrap();
        s.by_route.clear();
        s.chunk_puts.clear();
        s.chunk_gets.clear();
        s.r2_puts = 0;
        s.upload_session_tokens = 0;
        self.in_flight_gets.store(0, Ordering::SeqCst);
        self.max_in_flight_gets.store(0, Ordering::SeqCst);
    }

    fn route_count(&self, route: &str) -> usize {
        *self.inner.lock().unwrap().by_route.get(route).unwrap_or(&0)
    }

    fn latest_chunk_hashes(&self) -> Vec<String> {
        let s = self.inner.lock().unwrap();
        s.sessions
            .values()
            .max_by_key(|sess| sess.session_id.clone())
            .map(|sess| sess.chunk_hashes.clone())
            .unwrap_or_default()
    }
}

fn json_resp(status: u16, body: &Value) -> HttpResponse {
    HttpResponse {
        status,
        headers: HashMap::from([("content-type".to_owned(), "application/json".to_owned())]),
        body: serde_json::to_vec(body).unwrap(),
    }
}

fn classify(method: &str, url: &str) -> String {
    if url.starts_with("http://r2.local/") {
        return format!("{method} R2");
    }
    let path = url
        .split_once("://")
        .and_then(|(_, rest)| rest.find('/').map(|i| &rest[i..]))
        .unwrap_or(url);
    if path.starts_with("/sync/attachments/upload/") && path.contains("/chunk/") {
        format!("{method} /upload/:sid/chunk/:i")
    } else if path.starts_with("/sync/attachments/upload/") && path.ends_with("/complete") {
        format!("{method} /upload/:sid/complete")
    } else if path.starts_with("/sync/attachments/upload/") && !path.ends_with("/initiate") {
        format!("{method} /upload/:sid")
    } else if path.starts_with("/sync/attachments/chunks/") {
        format!("{method} /chunks/:hash")
    } else if path.starts_with("/sync/attachments/") && path.ends_with("/manifest") {
        format!("{method} /:id/manifest")
    } else {
        format!("{method} {path}")
    }
}

fn future_expiry() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
        + 86_400
}

#[async_trait]
impl Transport for MockAttachmentServer {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let route = classify(&request.method, &request.url);
        let is_chunk_get = route == "GET R2" || route == "GET /chunks/:hash";
        let (barrier, should_drop) = {
            let mut s = self.inner.lock().unwrap();
            *s.by_route.entry(route.clone()).or_insert(0) += 1;
            let drop_after_r2 = (route == "PUT R2" || route == "PUT /upload/:sid/chunk/:i")
                && s.config.drop_after_r2_puts.is_some_and(|n| s.r2_puts >= n);
            let drop_pat = !s.dropped_once
                && s.config
                    .drop_once_url_contains
                    .as_deref()
                    .is_some_and(|pat| request.url.contains(pat));
            let drop_now = if drop_after_r2 {
                true
            } else if drop_pat {
                s.dropped_once = true;
                true
            } else {
                false
            };
            let barrier = if is_chunk_get {
                s.config.chunk_get_barrier.clone()
            } else {
                None
            };
            (barrier, drop_now)
        };

        if is_chunk_get {
            let cur = self.in_flight_gets.fetch_add(1, Ordering::SeqCst) + 1;
            self.max_in_flight_gets.fetch_max(cur, Ordering::SeqCst);
            if let Some(b) = barrier {
                b.wait().await;
            }
        }

        if should_drop {
            if is_chunk_get {
                self.in_flight_gets.fetch_sub(1, Ordering::SeqCst);
            }
            return Err(TransportError::Cancelled);
        }

        let resp = {
            let mut s = self.inner.lock().unwrap();
            let url = request.url.as_str();
            let method = request.method.as_str();
            if let Some(hash) = url.strip_prefix("http://r2.local/chunk/") {
                match method {
                    "PUT" => {
                        s.r2_puts += 1;
                        s.chunks
                            .insert(hash.to_owned(), request.body.clone().unwrap_or_default());
                        json_resp(200, &json!({ "ok": true }))
                    }
                    "GET" => {
                        s.chunk_gets.push(hash.to_owned());
                        if let Some(mut bytes) = s.chunks.get(hash).cloned() {
                            if let Some(suf) = &s.config.corrupt_response_suffix
                                && url.ends_with(suf.as_str())
                                && !bytes.is_empty()
                            {
                                let last = bytes.len() - 1;
                                bytes[last] ^= 0xff;
                            }
                            HttpResponse {
                                status: 200,
                                headers: HashMap::new(),
                                body: bytes,
                            }
                        } else {
                            json_resp(404, &json!({ "error": { "code": "NOT_FOUND" } }))
                        }
                    }
                    _ => json_resp(405, &json!({})),
                }
            } else {
                let path = url
                    .split_once("://")
                    .and_then(|(_, rest)| rest.find('/').map(|i| &rest[i..]))
                    .unwrap_or(url);
                let check_limit = |s: &mut ServerInner| -> Option<HttpResponse> {
                    s.upload_session_tokens += 1;
                    if let Some(cap) = s.config.upload_session_limit
                        && s.upload_session_tokens > cap
                    {
                        return Some(HttpResponse {
                            status: 429,
                            headers: HashMap::from([
                                ("content-type".to_owned(), "application/json".to_owned()),
                                ("retry-after".to_owned(), "60".to_owned()),
                            ]),
                            body: serde_json::to_vec(&json!({
                                "error": { "code": "RATE_LIMITED", "message": "upload_session limit" }
                            }))
                            .unwrap(),
                        });
                    }
                    None
                };
                match (method, path) {
                    ("POST", "/sync/attachments/upload/initiate") => {
                        if let Some(r) = check_limit(&mut s) {
                            r
                        } else {
                            let parsed: Value =
                                serde_json::from_slice(request.body.as_deref().unwrap_or(b"{}"))
                                    .unwrap();
                            let att_id = parsed["attachmentId"].as_str().unwrap().to_owned();
                            let hashes: Vec<String> = parsed["chunkHashes"]
                                .as_array()
                                .unwrap()
                                .iter()
                                .map(|v| v.as_str().unwrap().to_owned())
                                .collect();
                            let sid = format!("sess-{}", s.next_session_seq);
                            s.next_session_seq += 1;
                            let chunk_urls: Option<HashMap<String, String>> = if s
                                .config
                                .serve_presign
                            {
                                Some(
                                    hashes
                                        .iter()
                                        .map(|h| (h.clone(), format!("http://r2.local/chunk/{h}")))
                                        .collect(),
                                )
                            } else {
                                None
                            };
                            s.sessions.insert(
                                sid.clone(),
                                SessionState {
                                    session_id: sid.clone(),
                                    attachment_id: att_id,
                                    chunk_hashes: hashes,
                                    uploaded_chunks: HashSet::new(),
                                    cancelled: false,
                                },
                            );
                            json_resp(
                                200,
                                &json!({
                                    "sessionId": sid,
                                    "expiresAt": future_expiry(),
                                    "chunkUrls": chunk_urls,
                                }),
                            )
                        }
                    }
                    ("GET", p) if p.starts_with("/sync/attachments/upload/") => {
                        if let Some(r) = check_limit(&mut s) {
                            r
                        } else {
                            let sid = p.trim_start_matches("/sync/attachments/upload/");
                            if let Some(sess) = s.sessions.get(sid).filter(|sess| !sess.cancelled) {
                                let mut uploaded: Vec<u32> =
                                    sess.uploaded_chunks.iter().copied().collect();
                                uploaded.sort();
                                json_resp(
                                    200,
                                    &json!({
                                        "sessionId": sess.session_id,
                                        "attachmentId": sess.attachment_id,
                                        "chunkCount": sess.chunk_hashes.len(),
                                        "uploadedChunks": uploaded,
                                        "expiresAt": future_expiry(),
                                    }),
                                )
                            } else {
                                json_resp(404, &json!({ "error": { "code": "NOT_FOUND" } }))
                            }
                        }
                    }
                    ("DELETE", p) if p.starts_with("/sync/attachments/upload/") => {
                        if let Some(r) = check_limit(&mut s) {
                            r
                        } else {
                            let sid = p.trim_start_matches("/sync/attachments/upload/");
                            if let Some(sess) = s.sessions.get_mut(sid) {
                                sess.cancelled = true;
                            }
                            json_resp(200, &json!({ "cancelled": true }))
                        }
                    }
                    ("PUT", p)
                        if p.starts_with("/sync/attachments/upload/") && p.contains("/chunk/") =>
                    {
                        let rest = p.trim_start_matches("/sync/attachments/upload/");
                        let (sid, idx_s) = rest.split_once("/chunk/").unwrap();
                        let idx: u32 = idx_s.parse().unwrap();
                        s.chunk_puts.push(idx);
                        let hash_opt = s
                            .sessions
                            .get(sid)
                            .filter(|sess| !sess.cancelled)
                            .and_then(|sess| sess.chunk_hashes.get(idx as usize).cloned());
                        if let Some(hash) = hash_opt {
                            s.chunks
                                .insert(hash, request.body.clone().unwrap_or_default());
                            if let Some(sess) = s.sessions.get_mut(sid) {
                                sess.uploaded_chunks.insert(idx);
                            }
                            json_resp(200, &json!({ "ok": true }))
                        } else {
                            json_resp(404, &json!({ "error": { "code": "NOT_FOUND" } }))
                        }
                    }
                    ("POST", p)
                        if p.starts_with("/sync/attachments/upload/")
                            && p.ends_with("/complete") =>
                    {
                        let sid = p
                            .trim_start_matches("/sync/attachments/upload/")
                            .trim_end_matches("/complete");
                        let parsed: Value =
                            serde_json::from_slice(request.body.as_deref().unwrap_or(b"{}"))
                                .unwrap();
                        if let Some(sess) = s.sessions.get(sid).filter(|sess| !sess.cancelled) {
                            let mut indices = sess.uploaded_chunks.clone();
                            if let Some(direct) = parsed["directChunks"].as_array() {
                                for d in direct {
                                    if let (Some(i), Some(h)) = (d["i"].as_u64(), d["h"].as_str())
                                        && s.chunks.contains_key(h)
                                    {
                                        indices.insert(i as u32);
                                    }
                                }
                            }
                            if indices.len() != sess.chunk_hashes.len() {
                                json_resp(
                                    400,
                                    &json!({ "error": { "code": "UPLOAD_INCOMPLETE", "message": "Missing chunks" } }),
                                )
                            } else {
                                let att_id = sess.attachment_id.clone();
                                s.manifests.insert(att_id, parsed);
                                json_resp(200, &json!({ "ok": true }))
                            }
                        } else {
                            json_resp(404, &json!({ "error": { "code": "NOT_FOUND" } }))
                        }
                    }
                    ("POST", "/sync/attachments/presign-batch") => {
                        if !s.config.serve_presign {
                            json_resp(
                                503,
                                &json!({ "error": { "code": "STORAGE_PRESIGN_UNAVAILABLE", "message": "off" } }),
                            )
                        } else {
                            let parsed: Value =
                                serde_json::from_slice(request.body.as_deref().unwrap_or(b"{}"))
                                    .unwrap();
                            let hashes: Vec<String> = parsed["chunkHashes"]
                                .as_array()
                                .unwrap()
                                .iter()
                                .map(|v| v.as_str().unwrap().to_owned())
                                .collect();
                            let urls: HashMap<String, String> = hashes
                                .into_iter()
                                .map(|h| (h.clone(), format!("http://r2.local/chunk/{h}")))
                                .collect();
                            json_resp(200, &json!({ "urls": urls, "expiresAt": future_expiry() }))
                        }
                    }
                    ("GET", p)
                        if p.starts_with("/sync/attachments/") && p.ends_with("/manifest") =>
                    {
                        let att_id = p
                            .trim_start_matches("/sync/attachments/")
                            .trim_end_matches("/manifest");
                        if let Some(m) = s.manifests.get(att_id).cloned() {
                            json_resp(200, &m)
                        } else {
                            json_resp(404, &json!({ "error": { "code": "NOT_FOUND" } }))
                        }
                    }
                    ("GET", p) if p.starts_with("/sync/attachments/chunks/") => {
                        let hash = p.trim_start_matches("/sync/attachments/chunks/");
                        s.chunk_gets.push(hash.to_owned());
                        if let Some(mut bytes) = s.chunks.get(hash).cloned() {
                            if let Some(suf) = &s.config.corrupt_response_suffix
                                && url.ends_with(suf.as_str())
                                && !bytes.is_empty()
                            {
                                let last = bytes.len() - 1;
                                bytes[last] ^= 0xff;
                            }
                            HttpResponse {
                                status: 200,
                                headers: HashMap::new(),
                                body: bytes,
                            }
                        } else {
                            json_resp(404, &json!({ "error": { "code": "NOT_FOUND" } }))
                        }
                    }
                    _ => json_resp(404, &json!({ "error": { "code": "NOT_FOUND" } })),
                }
            }
        };

        if is_chunk_get {
            self.in_flight_gets.fetch_sub(1, Ordering::SeqCst);
        }
        Ok(resp)
    }

    fn open_socket(
        &self,
        _request: SocketRequest,
        _listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        unreachable!()
    }
}

struct SingleSigner {
    device_id: String,
    pubkey: Vec<u8>,
}

impl SignerResolver for SingleSigner {
    fn public_key(&self, device_id: &str) -> Option<Vec<u8>> {
        (device_id == self.device_id).then(|| self.pubkey.clone())
    }
}

fn make_transfer(
    server: &Arc<MockAttachmentServer>,
    resume_dir: Option<std::path::PathBuf>,
) -> AttachmentTransfer {
    let (pubkey, secret) = sodium::sign_seed_keypair(&[55u8; 32]).unwrap();
    let http = HttpClient::new(
        Arc::clone(server) as Arc<dyn Transport>,
        "http://sync.local",
        ClientIdentity::new("desktop", "1.0.0").unwrap(),
    );
    let transfer = AttachmentTransfer::new(
        Arc::new(http),
        VAULT_ID,
        Zeroizing::new(vec![9u8; 32]),
        DeviceSigner::new(DEVICE_ID, secret.to_vec()).unwrap(),
        Arc::new(SingleSigner {
            device_id: DEVICE_ID.to_owned(),
            pubkey,
        }),
        |name| name.to_owned(),
    );
    match resume_dir {
        Some(dir) => transfer.with_resume_dir(dir),
        None => transfer,
    }
}

fn write_png_bytes(path: &Path, size: usize, seed: u8) -> String {
    let mut f = File::create(path).unwrap();
    let mut hasher = Sha256::new();
    let header = [0x89u8, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    let mut buf = vec![0u8; MIB.min(size.max(8))];
    let mut rem = size;
    let mut block = 0u64;
    while rem > 0 {
        let n = rem.min(buf.len());
        for (i, b) in buf[..n].iter_mut().enumerate() {
            *b = ((i as u64)
                .wrapping_mul(37)
                .wrapping_add(block * 19)
                .wrapping_add(seed as u64)
                % 251) as u8;
        }
        if block == 0 {
            let hlen = n.min(header.len());
            buf[..hlen].copy_from_slice(&header[..hlen]);
        }
        f.write_all(&buf[..n]).unwrap();
        hasher.update(&buf[..n]);
        rem -= n;
        block += 1;
    }
    hex::encode(hasher.finalize())
}

fn sha256_file(path: &Path) -> String {
    let mut f = File::open(path).unwrap();
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; MIB];
    loop {
        let n = f.read(&mut buf).unwrap();
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    hex::encode(hasher.finalize())
}

#[tokio::test(flavor = "multi_thread")]
async fn fresh_upload_skips_redundant_status_get_and_doubles_burst_headroom() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("img.png");
    let _sha = write_png_bytes(&path, 100 * 1024, 1);

    let server = MockAttachmentServer::new(ServerConfig {
        serve_presign: true,
        upload_session_limit: Some(20),
        ..ServerConfig::default()
    });
    let xfer = make_transfer(&server, None);

    let mut succeeded = 0usize;
    let mut first_429_at = None;
    for i in 1..=25 {
        let f = File::open(&path).unwrap();
        match xfer
            .upload_file(f, &format!("img_{i}.png"), &[], None)
            .await
        {
            Ok(_) => succeeded += 1,
            Err(_) => {
                first_429_at = Some(i);
                break;
            }
        }
    }

    assert_eq!(succeeded, 20, "20/min bucket must allow 20 fresh uploads");
    assert_eq!(first_429_at, Some(21));
    assert_eq!(
        server.route_count("GET /upload/:sid"),
        0,
        "fresh uploads must not probe GET /upload/:sid"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn interrupted_proxied_upload_resumes_only_missing_chunk_without_cancel() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("big32.bin");
    let expected_sha = write_png_bytes(&path, 32 * MIB, 2);

    let server = MockAttachmentServer::new(ServerConfig {
        serve_presign: false,
        drop_once_url_contains: Some("/chunk/3".to_owned()),
        ..ServerConfig::default()
    });
    let xfer = make_transfer(&server, None);

    let err = xfer
        .upload_file(File::open(&path).unwrap(), "big32.bin", &[], None)
        .await
        .expect_err("chunk 3 dropped");
    assert!(err.is_resumable(), "{err}");
    assert_eq!(
        server.route_count("DELETE /upload/:sid"),
        0,
        "transient error must not burn a DELETE cancel token"
    );

    server.set_config(ServerConfig {
        serve_presign: false,
        ..ServerConfig::default()
    });
    server.reset_counts();
    let uploaded = xfer
        .upload_file(File::open(&path).unwrap(), "big32.bin", &[], None)
        .await
        .expect("resumed upload succeeds");

    assert_eq!(
        server.route_count("POST /sync/attachments/upload/initiate"),
        0,
        "resumed upload must not call initiate again"
    );
    assert_eq!(
        server.route_count("GET /upload/:sid"),
        1,
        "resumed upload queries status once"
    );
    assert_eq!(
        server.inner.lock().unwrap().chunk_puts,
        vec![3],
        "retry must upload ONLY missing chunk 3"
    );

    let dst = tmp.path().join("verified.bin");
    xfer.download_to_file(&uploaded.attachment_id, DownloadTarget::Path(dst.clone()))
        .await
        .unwrap();
    assert_eq!(sha256_file(&dst), expected_sha);
}

#[tokio::test(flavor = "multi_thread")]
async fn interrupted_presigned_upload_resumes_across_restart_with_encrypted_sidecar() {
    let tmp = tempfile::tempdir().unwrap();
    let resume_dir = tmp.path().join("upload-resume");
    let path = tmp.path().join("direct32.bin");
    let expected_sha = write_png_bytes(&path, 32 * MIB, 3);

    // Presigned direct-to-R2 upload drops after 3 chunks land directly in R2:
    // the 3 direct chunk receipts are encrypted in the resume sidecar on disk,
    // and a brand-new AttachmentTransfer (restart) uploads ONLY the 1 missing
    // chunk and sends all 4 `directChunks` on `complete`.
    let server = MockAttachmentServer::new(ServerConfig {
        serve_presign: true,
        drop_after_r2_puts: Some(3),
        ..ServerConfig::default()
    });
    let xfer1 = make_transfer(&server, Some(resume_dir.clone()));
    let err = xfer1
        .upload_file(File::open(&path).unwrap(), "direct32.bin", &[], None)
        .await
        .expect_err("chunk 3 dropped");
    assert!(err.is_resumable());

    // Sidecar exists on disk and contains NO plaintext filename or session id.
    let files: Vec<_> = std::fs::read_dir(&resume_dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    assert_eq!(files.len(), 1, "one encrypted resume sidecar on disk");
    let raw_sidecar = std::fs::read(&files[0]).unwrap();
    assert!(
        !raw_sidecar
            .windows("direct32.bin".len())
            .any(|w| w == b"direct32.bin"),
        "sidecar on disk must be encrypted under vault_key"
    );
    assert!(
        !raw_sidecar.windows(b"sess-1".len()).any(|w| w == b"sess-1"),
        "session id must not appear in plaintext on disk"
    );

    // Brand-new AttachmentTransfer (simulating process restart) resumes from encrypted sidecar.
    server.set_config(ServerConfig {
        serve_presign: true,
        ..ServerConfig::default()
    });
    server.reset_counts();
    let xfer2 = make_transfer(&server, Some(resume_dir.clone()));
    let uploaded = xfer2
        .upload_file(File::open(&path).unwrap(), "direct32.bin", &[], None)
        .await
        .expect("resumed across restart");

    assert_eq!(
        server.route_count("POST /sync/attachments/upload/initiate"),
        0
    );
    assert_eq!(
        server.inner.lock().unwrap().r2_puts,
        1,
        "retry must upload ONLY the 1 missing presigned R2 chunk"
    );
    assert!(
        std::fs::read_dir(&resume_dir).unwrap().next().is_none(),
        "sidecar cleaned up after completion"
    );

    let dst = tmp.path().join("restarted.bin");
    xfer2
        .download_to_file(&uploaded.attachment_id, DownloadTarget::Path(dst.clone()))
        .await
        .unwrap();
    assert_eq!(sha256_file(&dst), expected_sha);
}

#[tokio::test(flavor = "multi_thread")]
async fn file_modified_on_disk_invalidates_persisted_upload_session() {
    let tmp = tempfile::tempdir().unwrap();
    let resume_dir = tmp.path().join("upload-resume");
    let path = tmp.path().join("mutated32.bin");
    let _old_sha = write_png_bytes(&path, 32 * MIB, 4);

    let server = MockAttachmentServer::new(ServerConfig {
        serve_presign: false,
        drop_once_url_contains: Some("/chunk/3".to_owned()),
        ..ServerConfig::default()
    });
    let xfer = make_transfer(&server, Some(resume_dir.clone()));
    xfer.upload_file(File::open(&path).unwrap(), "mutated32.bin", &[], None)
        .await
        .expect_err("chunk 3 dropped");

    // Modify byte 0 (inside already-uploaded chunk 0) while preserving exact file size.
    let new_sha = write_png_bytes(&path, 32 * MIB, 99);
    server.set_config(ServerConfig {
        serve_presign: false,
        ..ServerConfig::default()
    });
    server.reset_counts();
    let uploaded = xfer
        .upload_file(File::open(&path).unwrap(), "mutated32.bin", &[], None)
        .await
        .expect("fresh upload after modification");

    assert_eq!(
        server.route_count("DELETE /upload/:sid"),
        1,
        "stale session cancelled when file changed on disk"
    );
    assert_eq!(
        server.route_count("POST /sync/attachments/upload/initiate"),
        1,
        "new session initiated for modified file"
    );
    assert_eq!(
        server.inner.lock().unwrap().chunk_puts.len(),
        4,
        "all 4 chunks of the new file uploaded"
    );

    let dst = tmp.path().join("mutated_out.bin");
    xfer.download_to_file(&uploaded.attachment_id, DownloadTarget::Path(dst.clone()))
        .await
        .unwrap();
    assert_eq!(sha256_file(&dst), new_sha);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn parallel_download_fetches_four_chunks_concurrently() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("par32.bin");
    let expected_sha = write_png_bytes(&path, 32 * MIB, 5);

    let server = MockAttachmentServer::new(ServerConfig {
        serve_presign: true,
        ..ServerConfig::default()
    });
    let xfer = make_transfer(&server, None);
    let uploaded = xfer
        .upload_file(File::open(&path).unwrap(), "par32.bin", &[], None)
        .await
        .unwrap();

    // A 4-party barrier inside chunk GETs only resolves if 4 chunk GETs are
    // genuinely in flight at the same instant! Sequential download would deadlock.
    server.reset_counts();
    server.set_config(ServerConfig {
        serve_presign: true,
        chunk_get_barrier: Some(Arc::new(Barrier::new(4))),
        ..ServerConfig::default()
    });
    let dst = tmp.path().join("par32_dl.bin");
    xfer.download_to_file(&uploaded.attachment_id, DownloadTarget::Path(dst.clone()))
        .await
        .expect("4-way parallel download succeeds");

    assert_eq!(
        server.max_in_flight_gets.load(Ordering::SeqCst),
        4,
        "must execute 4 concurrent chunk fetches"
    );
    assert_eq!(
        server.route_count("POST /sync/attachments/presign-batch"),
        1,
        "single presign batch arms all missing chunks"
    );
    assert_eq!(sha256_file(&dst), expected_sha);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn interrupted_parallel_download_resumes_sparse_chunks_via_v2_sidecar() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("sparse32.bin");
    let expected_sha = write_png_bytes(&path, 32 * MIB, 6);

    let server = MockAttachmentServer::new(ServerConfig {
        serve_presign: true,
        ..ServerConfig::default()
    });
    let xfer = make_transfer(&server, None);
    let uploaded = xfer
        .upload_file(File::open(&path).unwrap(), "sparse32.bin", &[], None)
        .await
        .unwrap();
    let hashes = server.latest_chunk_hashes();
    assert_eq!(hashes.len(), 4);

    // Pre-populate a sparse v2 partial holding chunks 0, 2, and 3 at fixed offsets
    // (simulating an interrupted parallel download where chunk 1 dropped), then verify
    // resume fetches ONLY chunk 1 and lands byte-identical output.
    let dst = tmp.path().join("sparse_dl.bin");
    let (partial, sidecar) = resume::partial_paths(&dst, &uploaded.attachment_id, |s| s.to_owned());
    let src_bytes = std::fs::read(&path).unwrap();
    let chunk_size = 8 * MIB;
    {
        let f = resume::private_random_access_file(&partial, false).unwrap();
        resume::write_all_at(&f, &src_bytes[0..chunk_size], 0).unwrap();
        resume::write_all_at(
            &f,
            &src_bytes[2 * chunk_size..3 * chunk_size],
            (2 * chunk_size) as u64,
        )
        .unwrap();
        resume::write_all_at(
            &f,
            &src_bytes[3 * chunk_size..4 * chunk_size],
            (3 * chunk_size) as u64,
        )
        .unwrap();
        f.sync_all().unwrap();
    }
    let completed = std::collections::BTreeSet::from([0u32, 2, 3]);
    let chunks = resume::ordered_chunks(&uploaded.manifest);
    let state = resume::build_state(
        &uploaded.manifest,
        &chunks,
        &completed,
        (3 * chunk_size) as u64,
        Some(src_bytes.len() as u64),
    );
    assert!(matches!(state, resume::ResumeState::V2(_)));
    resume::persist(&sidecar, &state).unwrap();

    server.reset_counts();
    server.set_config(ServerConfig {
        serve_presign: true,
        ..ServerConfig::default()
    });
    xfer.download_to_file(&uploaded.attachment_id, DownloadTarget::Path(dst.clone()))
        .await
        .expect("resumed download completes");
    let retried_gets = server.inner.lock().unwrap().chunk_gets.clone();
    assert_eq!(
        retried_gets,
        vec![hashes[1].clone()],
        "sparse v2 resume must fetch ONLY missing chunk 1"
    );
    assert_eq!(sha256_file(&dst), expected_sha);
    assert!(!partial.exists() && !sidecar.exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn corrupted_chunk_fails_loudly_and_never_lands() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("small.bin");
    let _sha = write_png_bytes(&path, 1024, 7);

    let server = MockAttachmentServer::new(ServerConfig {
        serve_presign: true,
        ..ServerConfig::default()
    });
    let xfer = make_transfer(&server, None);
    let uploaded = xfer
        .upload_file(File::open(&path).unwrap(), "small.bin", &[], None)
        .await
        .unwrap();
    let hashes = server.latest_chunk_hashes();

    server.set_config(ServerConfig {
        serve_presign: true,
        corrupt_response_suffix: Some(hashes[0].clone()),
        ..ServerConfig::default()
    });
    let dst = tmp.path().join("never_land.bin");
    let err = xfer
        .download_to_file(&uploaded.attachment_id, DownloadTarget::Path(dst.clone()))
        .await
        .expect_err("corrupted ciphertext must fail AEAD auth");
    assert!(
        matches!(
            err,
            TransferError::Attachment(AttachmentError::Undecryptable)
        ),
        "got {err:?}"
    );
    assert!(!dst.exists(), "corrupt file must never land");
}

struct TestVault(std::path::PathBuf);
impl VaultFiles for TestVault {
    fn root(&self) -> &Path {
        &self.0
    }
    fn open(&self, rel: &str) -> io::Result<File> {
        File::open(self.0.join(rel))
    }
    fn is_reachable(&self) -> bool {
        true
    }
    fn list_files(&self, _rel_dir: &str) -> io::Result<Vec<String>> {
        Ok(Vec::new())
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn small_file_roundtrip_and_own_file_outbox_drain() {
    let tmp = tempfile::tempdir().unwrap();
    let db: Db = open_data(&tmp.path().join("data.db")).unwrap();
    let vault_root = tmp.path().join("vault");
    std::fs::create_dir_all(&vault_root).unwrap();
    let rel = "tiny.png";
    let expected_sha = write_png_bytes(&vault_root.join(rel), 1024, 8);
    // Back-date mtime past coarse tick so the stamp fast path exercises cleanly.
    std::fs::OpenOptions::new()
        .write(true)
        .open(vault_root.join(rel))
        .unwrap()
        .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(2))
        .unwrap();

    db.call_blocking(move |conn| {
        let new = NewNote {
            id: "n-tiny",
            title: "Tiny",
            folder_path: None,
            content: "",
            tags: &[],
            properties: None,
            emoji: None,
        };
        notes::create(conn, &new, DEVICE_ID, 1_000).map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        conn.execute(
            "INSERT INTO note_files (note_id, path, file_type, indexed_at) VALUES ('n-tiny', ?1, 'png', 0)",
            [rel],
        )
        .map_err(|e| StorageError::Failed { what: e.to_string() })?;
        upload_queue::enqueue(conn, "n-tiny", rel, 1_000)
    })
    .unwrap();

    let server = MockAttachmentServer::new(ServerConfig {
        serve_presign: true,
        ..ServerConfig::default()
    });
    let xfer = Arc::new(make_transfer(&server, None));
    let vault = Arc::new(TestVault(vault_root));

    let drain = drain_uploads(db.clone(), Arc::clone(&xfer), vault, DEVICE_ID.into(), None)
        .await
        .unwrap();
    assert_eq!(drain.uploaded, 1);
    assert_eq!(server.route_count("GET /upload/:sid"), 0);

    let att_id: String = db
        .call_blocking(|conn| {
            conn.query_row(
                "SELECT attachment_id FROM attachment_files WHERE note_id = 'n-tiny'",
                [],
                |r| r.get(0),
            )
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })
        })
        .unwrap();
    let dst = tmp.path().join("tiny_out.png");
    xfer.download_to_file(&att_id, DownloadTarget::Path(dst.clone()))
        .await
        .unwrap();
    assert_eq!(sha256_file(&dst), expected_sha);
}
