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
use memry_core::sync::attachments::download::{DownloadTarget, LandingDecision};
use memry_core::sync::attachments::outbox::drain_uploads;
use memry_core::sync::attachments::queue::VaultFiles;
use memry_core::sync::attachments::resume;
use memry_core::sync::attachments::store::upload_queue;
use memry_core::sync::attachments::transfer::{AttachmentTransfer, TransferError};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::{Barrier, Notify};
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
    /// Override response status + error code for `GET /sync/attachments/upload/:sid`.
    status_override: Option<(u16, String)>,
    /// Return HTTP 404 for chunk GETs ending with this suffix (non-resumable error).
    missing_chunk_suffix: Option<String>,
    /// Optional gate the dropped PUT waits on before returning `Cancelled`
    /// (e.g. signaled from `on_progress` once 3 direct chunks are recorded).
    drop_gate: Option<Arc<Notify>>,
    /// Drop every chunk GET whose hash does not match this allowed hash.
    allow_only_chunk_hash: Option<String>,
    /// Optional sticky latch the dropped chunk GET waits on before returning
    /// `Cancelled` (race-free for multiple concurrent waiters).
    drop_until: Option<tokio::sync::watch::Receiver<bool>>,
    /// Run once right before `POST .../complete` succeeds (e.g. simulate same-tick edit).
    on_complete_once: Option<Arc<dyn Fn() + Send + Sync>>,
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
    r2_puts_attempted: usize,
    dropped_once: bool,
}

struct MockAttachmentServer {
    inner: Mutex<ServerInner>,
    in_flight_gets: AtomicUsize,
    max_in_flight_gets: AtomicUsize,
    put_landed: Notify,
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
            put_landed: Notify::new(),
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
        s.r2_puts_attempted = 0;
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
        let (barrier, should_drop, wait_r2_landed, wait_worker_landed, drop_gate, drop_until) = {
            let mut s = self.inner.lock().unwrap();
            *s.by_route.entry(route.clone()).or_insert(0) += 1;
            let drop_after_r2 = if let Some(n) = s.config.drop_after_r2_puts {
                if route == "PUT R2" {
                    s.r2_puts_attempted += 1;
                    s.r2_puts_attempted > n
                } else {
                    route == "PUT /upload/:sid/chunk/:i"
                }
            } else {
                false
            };
            let drop_pat = !s.dropped_once
                && s.config
                    .drop_once_url_contains
                    .as_deref()
                    .is_some_and(|pat| request.url.contains(pat));
            let drop_other_chunk_get = is_chunk_get
                && s.config
                    .allow_only_chunk_hash
                    .as_deref()
                    .is_some_and(|allowed| !request.url.ends_with(allowed));
            let (drop_now, wait_r2, wait_worker, gate, until) = if drop_after_r2 {
                let is_fallback = route == "PUT /upload/:sid/chunk/:i";
                let wait_r2 = is_fallback.then_some(s.config.drop_after_r2_puts.unwrap_or(0));
                let gate = is_fallback.then(|| s.config.drop_gate.clone()).flatten();
                (true, wait_r2, None, gate, None)
            } else if drop_other_chunk_get {
                if let Some(hash) = request.url.rsplit('/').next() {
                    s.chunk_gets.push(hash.to_owned());
                }
                (true, None, None, None, s.config.drop_until.clone())
            } else if drop_pat {
                s.dropped_once = true;
                let wait_worker = (route == "PUT /upload/:sid/chunk/:i").then_some(3usize);
                (true, None, wait_worker, None, None)
            } else {
                (false, None, None, None, None)
            };
            let barrier = if route == "GET R2" {
                s.config.chunk_get_barrier.clone()
            } else {
                None
            };
            (barrier, drop_now, wait_r2, wait_worker, gate, until)
        };

        if is_chunk_get {
            let cur = self.in_flight_gets.fetch_add(1, Ordering::SeqCst) + 1;
            self.max_in_flight_gets.fetch_max(cur, Ordering::SeqCst);
            if let Some(b) = barrier {
                b.wait().await;
            }
        }

        if let Some(mut watch) = drop_until {
            let _ = watch.wait_for(|released| *released).await;
        } else if let Some(gate) = drop_gate {
            gate.notified().await;
        } else if let Some(target_r2) = wait_r2_landed {
            loop {
                let notified = self.put_landed.notified();
                if self.inner.lock().unwrap().r2_puts >= target_r2 {
                    break;
                }
                notified.await;
            }
            tokio::task::yield_now().await;
        }
        if let Some(target_worker) = wait_worker_landed {
            loop {
                let notified = self.put_landed.notified();
                if self.inner.lock().unwrap().chunk_puts.len() >= target_worker {
                    break;
                }
                notified.await;
            }
            tokio::task::yield_now().await;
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
                        self.put_landed.notify_waiters();
                        json_resp(200, &json!({ "ok": true }))
                    }
                    "GET" => {
                        s.chunk_gets.push(hash.to_owned());
                        if let Some(suf) = &s.config.missing_chunk_suffix
                            && url.ends_with(suf.as_str())
                        {
                            json_resp(404, &json!({ "error": { "code": "NOT_FOUND" } }))
                        } else if let Some(mut bytes) = s.chunks.get(hash).cloned() {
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
                        if let Some((code, err_code)) = s.config.status_override.clone() {
                            json_resp(
                                code,
                                &json!({ "error": { "code": err_code, "message": "override" } }),
                            )
                        } else if let Some(r) = check_limit(&mut s) {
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
                            self.put_landed.notify_waiters();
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
                                if let Some(hook) = s.config.on_complete_once.take() {
                                    hook();
                                }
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
                        if let Some(suf) = &s.config.missing_chunk_suffix
                            && url.ends_with(suf.as_str())
                        {
                            json_resp(404, &json!({ "error": { "code": "NOT_FOUND" } }))
                        } else if let Some(mut bytes) = s.chunks.get(hash).cloned() {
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
    let drop_gate = Arc::new(Notify::new());
    let server = MockAttachmentServer::new(ServerConfig {
        serve_presign: true,
        drop_after_r2_puts: Some(3),
        drop_gate: Some(Arc::clone(&drop_gate)),
        ..ServerConfig::default()
    });
    let xfer1 = make_transfer(&server, Some(resume_dir.clone()));
    let gate_for_cb = Arc::clone(&drop_gate);
    let on_progress: memry_core::sync::attachments::upload::OnProgress = Arc::new(move |step| {
        if step.phase == memry_core::sync::attachments::upload::TransferPhase::Uploading
            && step.chunks_completed >= 3
        {
            gate_for_cb.notify_one();
        }
    });
    let err = xfer1
        .upload_file(
            File::open(&path).unwrap(),
            "direct32.bin",
            &[],
            Some(on_progress),
        )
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
    // Back-date mtime past the 2.5 s coarse-mtime window so the stamp fast path exercises cleanly.
    std::fs::OpenOptions::new()
        .write(true)
        .open(vault_root.join(rel))
        .unwrap()
        .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(5))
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
        conn.execute("UPDATE notes SET file_type = 'image' WHERE id = 'n-tiny'", [])
            .map_err(|e| StorageError::Failed {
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

#[tokio::test(flavor = "multi_thread")]
async fn same_tick_own_file_edit_is_caught_via_sha256_fallback() {
    let tmp = tempfile::tempdir().unwrap();
    let db: Db = open_data(&tmp.path().join("data.db")).unwrap();
    let vault_root = tmp.path().join("vault");
    std::fs::create_dir_all(&vault_root).unwrap();
    let rel = "fresh.png";
    let full = vault_root.join(rel);
    let _old_sha = write_png_bytes(&full, 1024, 11);
    let orig_mtime = std::fs::metadata(&full).unwrap().modified().unwrap();

    db.call_blocking(move |conn| {
        let new = NewNote {
            id: "n-fresh",
            title: "Fresh",
            folder_path: None,
            content: "",
            tags: &[],
            properties: None,
            emoji: None,
        };
        notes::create(conn, &new, DEVICE_ID, 1_000).map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        conn.execute("UPDATE notes SET file_type = 'image' WHERE id = 'n-fresh'", [])
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })?;
        conn.execute(
            "INSERT INTO note_files (note_id, path, file_type, indexed_at) VALUES ('n-fresh', ?1, 'png', 0)",
            [rel],
        )
        .map_err(|e| StorageError::Failed { what: e.to_string() })?;
        upload_queue::enqueue(conn, "n-fresh", rel, 1_000)
    })
    .unwrap();

    // Simulate a coarse-mtime filesystem edit during `/complete`: overwrite with
    // same size and restore exact original mtime so `stamp` matches! Because the
    // file was written within 2.5 s of `started_at`, `outbox` must still hash and
    // catch `FileChanged`, then upload the newer bytes.
    let expected_new_sha = Arc::new(Mutex::new(String::new()));
    let hook_sha = Arc::clone(&expected_new_sha);
    let hook_path = full.clone();
    let server = MockAttachmentServer::new(ServerConfig {
        serve_presign: true,
        on_complete_once: Some(Arc::new(move || {
            let new_sha = write_png_bytes(&hook_path, 1024, 99);
            std::fs::OpenOptions::new()
                .write(true)
                .open(&hook_path)
                .unwrap()
                .set_modified(orig_mtime)
                .unwrap();
            *hook_sha.lock().unwrap() = new_sha;
        })),
        ..ServerConfig::default()
    });
    let xfer = Arc::new(make_transfer(&server, None));
    let vault = Arc::new(TestVault(vault_root));

    let drain = drain_uploads(db.clone(), Arc::clone(&xfer), vault, DEVICE_ID.into(), None)
        .await
        .unwrap();
    assert_eq!(drain.uploaded, 1);
    assert_eq!(
        server.route_count("POST /sync/attachments/upload/initiate"),
        2,
        "same-tick edit must trigger SHA-256 fallback and re-upload newer bytes"
    );
    let att_id: String = db
        .call_blocking(|conn| {
            conn.query_row(
                "SELECT attachment_id FROM attachment_files WHERE note_id = 'n-fresh'",
                [],
                |r| r.get(0),
            )
            .map_err(|e| StorageError::Failed {
                what: e.to_string(),
            })
        })
        .unwrap();
    let dst = tmp.path().join("fresh_out.png");
    xfer.download_to_file(&att_id, DownloadTarget::Path(dst.clone()))
        .await
        .unwrap();
    assert_eq!(sha256_file(&dst), *expected_new_sha.lock().unwrap());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn multi_chunk_v2_and_failed_lands_sidecar_skips_refetch_on_retry() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("land24.bin");
    let expected_sha = write_png_bytes(&path, 24 * MIB, 12);

    let server = MockAttachmentServer::new(ServerConfig {
        serve_presign: true,
        ..ServerConfig::default()
    });
    let xfer = make_transfer(&server, None);
    let uploaded = xfer
        .upload_file(File::open(&path).unwrap(), "land24.bin", &[], None)
        .await
        .unwrap();

    // Multi-chunk `build_state` always writes V2 even for a contiguous prefix `[0]`.
    let chunks = resume::ordered_chunks(&uploaded.manifest);
    let prefix_state = resume::build_state(
        &uploaded.manifest,
        &chunks,
        &std::collections::BTreeSet::from([0u32]),
        chunks[0].size,
        Some(chunks[0].size),
    );
    assert!(
        matches!(prefix_state, resume::ResumeState::V2(_)),
        "multi-chunk downloads must always write V2 sidecar"
    );

    // First download fails inside `lands()` after all chunks verified on disk:
    // completed sidecar must be persisted so retry fetches 0 chunks and renames.
    let dst = tmp.path().join("land_retry.bin");
    server.reset_counts();
    let err = xfer
        .download_landing(
            &uploaded.attachment_id,
            DownloadTarget::Path(dst.clone()),
            || async { Err(TransferError::Io(io::Error::other("transient landing err"))) },
            None,
        )
        .await
        .expect_err("lands failed");
    assert!(matches!(err, TransferError::Io(_)));
    let (partial, sidecar) = resume::partial_paths(&dst, &uploaded.attachment_id, |s| s.to_owned());
    assert!(
        partial.exists() && sidecar.exists(),
        "verified partial + sidecar kept"
    );

    server.reset_counts();
    xfer.download_landing(
        &uploaded.attachment_id,
        DownloadTarget::Path(dst.clone()),
        || async { Ok(LandingDecision::Land) },
        None,
    )
    .await
    .expect("retry lands without re-fetching chunks");
    assert!(
        server.inner.lock().unwrap().chunk_gets.is_empty(),
        "retry after failed lands() must fetch 0 chunks"
    );
    assert_eq!(sha256_file(&dst), expected_sha);
    assert!(!partial.exists() && !sidecar.exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn parallel_download_non_resumable_error_drains_writes_and_discards_cleanly() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("drain32.bin");
    let expected_sha = write_png_bytes(&path, 32 * MIB, 13);

    let server = MockAttachmentServer::new(ServerConfig {
        serve_presign: true,
        ..ServerConfig::default()
    });
    let xfer = make_transfer(&server, None);
    let uploaded = xfer
        .upload_file(File::open(&path).unwrap(), "drain32.bin", &[], None)
        .await
        .unwrap();
    let hashes = server.latest_chunk_hashes();

    // All 4 chunks start together; chunk 1 returns non-resumable 404 while
    // chunks 0, 2, 3 return 200 and enter `decode_and_write`. Download must
    // drain blocking writers before discarding partial/sidecar.
    server.set_config(ServerConfig {
        serve_presign: true,
        missing_chunk_suffix: Some(hashes[1].clone()),
        chunk_get_barrier: Some(Arc::new(Barrier::new(4))),
        ..ServerConfig::default()
    });
    let dst = tmp.path().join("drain_dl.bin");
    let err = xfer
        .download_to_file(&uploaded.attachment_id, DownloadTarget::Path(dst.clone()))
        .await
        .expect_err("404 chunk must fail");
    assert!(!err.is_resumable(), "{err}");
    let (partial, sidecar) = resume::partial_paths(&dst, &uploaded.attachment_id, |s| s.to_owned());
    assert!(
        !partial.exists() && !sidecar.exists() && !dst.exists(),
        "partial, sidecar, and dest must all be absent after non-resumable error"
    );

    // Subsequent clean download succeeds cleanly.
    server.set_config(ServerConfig {
        serve_presign: true,
        ..ServerConfig::default()
    });
    xfer.download_to_file(&uploaded.attachment_id, DownloadTarget::Path(dst.clone()))
        .await
        .expect("clean retry succeeds");
    assert_eq!(sha256_file(&dst), expected_sha);
}

#[tokio::test(flavor = "multi_thread")]
async fn auth_error_on_resume_preserves_sidecar_and_aad_and_disk_gc_work() {
    let tmp = tempfile::tempdir().unwrap();
    let resume_dir = tmp.path().join("upload-resume");
    let path = tmp.path().join("auth32.bin");
    let expected_sha = write_png_bytes(&path, 32 * MIB, 14);

    // Seed an expired `.mryup` file (>24h old) to verify disk GC sweeps it on save.
    std::fs::create_dir_all(&resume_dir).unwrap();
    let stale_file = resume_dir.join("0000stale.mryup");
    std::fs::write(&stale_file, b"stale").unwrap();
    std::fs::OpenOptions::new()
        .write(true)
        .open(&stale_file)
        .unwrap()
        .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(25 * 3600))
        .unwrap();

    let server = MockAttachmentServer::new(ServerConfig {
        serve_presign: false,
        drop_once_url_contains: Some("/chunk/3".to_owned()),
        ..ServerConfig::default()
    });
    let xfer = make_transfer(&server, Some(resume_dir.clone()));
    xfer.upload_file(File::open(&path).unwrap(), "auth32.bin", &[], None)
        .await
        .expect_err("chunk 3 dropped");

    assert!(
        !stale_file.exists(),
        "expired .mryup sidecar must be swept on save"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&resume_dir).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o700, "upload-resume dir must be 0o700 on Unix");
    }

    // 401 / DeviceRevoked on `GET /upload/:sid` must propagate immediately WITHOUT
    // deleting the valid sidecar or re-initiating a fresh upload!
    server.reset_counts();
    server.set_config(ServerConfig {
        serve_presign: false,
        status_override: Some((401, "DEVICE_REVOKED".to_owned())),
        ..ServerConfig::default()
    });
    let err = xfer
        .upload_file(File::open(&path).unwrap(), "auth32.bin", &[], None)
        .await
        .expect_err("401 must propagate");
    assert!(!err.is_resumable(), "{err}");
    assert_eq!(
        server.route_count("POST /sync/attachments/upload/initiate"),
        0,
        "401 on resume must not fall through to fresh initiate"
    );
    let sidecars: Vec<_> = std::fs::read_dir(&resume_dir)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    assert_eq!(
        sidecars.len(),
        1,
        "valid sidecar must be preserved across 401"
    );

    // Verify AEAD AAD mismatch rejection: copying the sidecar to another slot
    // filename under a fresh transfer must fail decryption and discard the swapped file.
    let other_path = tmp.path().join("other32.bin");
    let _ = write_png_bytes(&other_path, 32 * MIB, 14);
    let other_meta = std::fs::metadata(&other_path).unwrap();
    #[cfg(unix)]
    let other_id = std::os::unix::fs::MetadataExt::ino(&other_meta).to_string();
    #[cfg(not(unix))]
    let other_id = other_meta
        .created()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos().to_string())
        .unwrap_or_default();
    let other_slot = format!("{VAULT_ID}\0other32.bin\0{other_id}");
    let swapped_sidecar = resume_dir.join(format!(
        "{}.mryup",
        memry_core::protocol::attachments::hex_sha256(other_slot.as_bytes())
    ));
    std::fs::copy(&sidecars[0], &swapped_sidecar).unwrap();
    server.set_config(ServerConfig {
        serve_presign: false,
        ..ServerConfig::default()
    });
    server.reset_counts();
    let xfer_fresh = make_transfer(&server, Some(resume_dir.clone()));
    xfer_fresh
        .upload_file(File::open(&other_path).unwrap(), "other32.bin", &[], None)
        .await
        .expect("AAD mismatch falls back cleanly to fresh upload");
    assert_eq!(
        server.route_count("POST /sync/attachments/upload/initiate"),
        1,
        "swapped sidecar must be rejected by AAD and start fresh"
    );
    assert!(
        !swapped_sidecar.exists(),
        "rejected swapped sidecar removed"
    );

    // Original file still resumes cleanly once auth recovers, uploading ONLY chunk 3!
    server.reset_counts();
    let uploaded = xfer
        .upload_file(File::open(&path).unwrap(), "auth32.bin", &[], None)
        .await
        .expect("original upload resumes after auth recovers");
    assert_eq!(
        server.route_count("POST /sync/attachments/upload/initiate"),
        0
    );
    assert_eq!(server.inner.lock().unwrap().chunk_puts, vec![3]);

    let dst = tmp.path().join("auth32_out.bin");
    xfer.download_to_file(&uploaded.attachment_id, DownloadTarget::Path(dst.clone()))
        .await
        .unwrap();
    assert_eq!(sha256_file(&dst), expected_sha);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn interrupted_three_chunk_proxied_download_persists_v2_partial_and_resumes_any_chunk() {
    use memry_core::sync::attachments::upload::{OnProgress, TransferPhase};

    let tmp = tempfile::tempdir().unwrap();
    let chunk_bytes = 8 * MIB;
    let tail_bytes = 512 * 1024;
    let file_bytes = chunk_bytes * 2 + tail_bytes;
    let path = tmp.path().join("three_chunks.bin");
    let expected_sha = write_png_bytes(&path, file_bytes, 21);

    let server = MockAttachmentServer::new(ServerConfig {
        serve_presign: false,
        ..ServerConfig::default()
    });
    let xfer = make_transfer(&server, None);
    let uploaded = xfer
        .upload_file(File::open(&path).unwrap(), "three_chunks.bin", &[], None)
        .await
        .unwrap();
    let hashes = server.latest_chunk_hashes();
    assert_eq!(hashes.len(), 3);

    // Exercise both chunk 0 (contiguous prefix) and chunk 2 (non-zero tail offset):
    // either chunk can win the parallel race when a transport fault cuts all others.
    for (allowed_idx, expected_written, expected_partial_len) in [
        (0u32, chunk_bytes as u64, chunk_bytes as u64),
        (2u32, tail_bytes as u64, file_bytes as u64),
    ] {
        let dst = tmp.path().join(format!("resumed_{allowed_idx}.bin"));
        let (partial, sidecar) =
            resume::partial_paths(&dst, &uploaded.attachment_id, |s| s.to_owned());
        let allowed_hash = hashes[allowed_idx as usize].clone();

        // Call 1: allow only `allowed_idx` through; hold the other two chunks on a sticky
        // latch until `allowed_idx` lands on disk, then cut them with a resumable transport error.
        let (release_tx, release_rx) = tokio::sync::watch::channel(false);
        let on_progress: OnProgress = Arc::new(move |step| {
            if step.phase == TransferPhase::Decrypting && step.chunks_completed >= 1 {
                let _ = release_tx.send(true);
            }
        });
        server.reset_counts();
        server.set_config(ServerConfig {
            serve_presign: false,
            allow_only_chunk_hash: Some(allowed_hash.clone()),
            drop_until: Some(release_rx),
            ..ServerConfig::default()
        });
        let err = xfer
            .download_landing(
                &uploaded.attachment_id,
                DownloadTarget::Path(dst.clone()),
                || async { Ok(LandingDecision::Land) },
                Some(on_progress),
            )
            .await
            .expect_err("cut chunks must fail call 1");
        assert!(err.is_resumable(), "{err}");

        assert!(
            partial.exists() && sidecar.exists(),
            "partial and sidecar stay next to dest for chunk {allowed_idx}"
        );
        assert_eq!(
            std::fs::metadata(&partial).unwrap().len(),
            expected_partial_len
        );
        let sidecar_json: Value =
            serde_json::from_str(&std::fs::read_to_string(&sidecar).unwrap()).unwrap();
        assert_eq!(sidecar_json["version"], 2);
        assert_eq!(sidecar_json["chunkCount"], 3);
        assert_eq!(sidecar_json["completedChunks"], json!([allowed_idx]));
        assert_eq!(sidecar_json["bytesWritten"], expected_written);

        // Call 2 (re-drive while cut still stands): must skip `allowed_idx` and keep the sidecar.
        server.reset_counts();
        server.set_config(ServerConfig {
            serve_presign: false,
            allow_only_chunk_hash: Some(allowed_hash.clone()),
            ..ServerConfig::default()
        });
        let err = xfer
            .download_to_file(&uploaded.attachment_id, DownloadTarget::Path(dst.clone()))
            .await
            .expect_err("cut chunks still fail call 2");
        assert!(err.is_resumable(), "{err}");
        assert!(
            !server
                .inner
                .lock()
                .unwrap()
                .chunk_gets
                .contains(&allowed_hash),
            "call 2 must not re-request already-landed chunk {allowed_idx}"
        );
        let sidecar_after: Value =
            serde_json::from_str(&std::fs::read_to_string(&sidecar).unwrap()).unwrap();
        assert_eq!(sidecar_after, sidecar_json);
        assert_eq!(
            std::fs::metadata(&partial).unwrap().len(),
            expected_partial_len
        );

        // Call 3 (fault cleared): fetches only the two missing chunks and lands byte-identical.
        server.reset_counts();
        server.set_config(ServerConfig {
            serve_presign: false,
            ..ServerConfig::default()
        });
        xfer.download_to_file(&uploaded.attachment_id, DownloadTarget::Path(dst.clone()))
            .await
            .expect("resumed download completes");
        let mut fetched = server.inner.lock().unwrap().chunk_gets.clone();
        fetched.sort();
        let mut expected_missing: Vec<String> = hashes
            .iter()
            .enumerate()
            .filter(|(idx, _)| *idx != allowed_idx as usize)
            .map(|(_, h)| h.clone())
            .collect();
        expected_missing.sort();
        assert_eq!(
            fetched, expected_missing,
            "resumed download must fetch only missing chunks for chunk {allowed_idx}"
        );
        assert_eq!(sha256_file(&dst), expected_sha);
        assert!(!partial.exists() && !sidecar.exists());
    }
}
